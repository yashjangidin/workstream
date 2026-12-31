import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { changed, companyOf } from "./cache.js";
import { config } from "./config.js";
import { db } from "./firebase.js";
import { digest, fail, verifySecret } from "./repository.js";
import { id, scheduleOf } from "./schemas.js";
import { closeSilentSession, endSession, idleQuery, isProvisional, isSilent, reopenSession, sessionRef } from "./sessions.js";

/** The Windows app disconnects itself only on these codes, never on a plain 401. */
const refuse = (code: "DEVICE_REVOKED" | "CREDENTIAL_INVALID" | "EMPLOYEE_DELETED" | "EMPLOYEE_DEACTIVATED"): never => fail(401, {
  DEVICE_REVOKED: "This computer was removed by your employer.", CREDENTIAL_INVALID: "This computer is no longer connected.",
  EMPLOYEE_DELETED: "Your profile was removed by your employer.", EMPLOYEE_DEACTIVATED: "Your profile is not active.",
}[code], code);

export async function requireDevice(request: FastifyRequest) {
  const [, deviceId, credential] = request.headers.authorization?.match(/^Device ([\w-]+)\.([\w-]+)$/) ?? [];
  if (!deviceId) fail(401, "Device sign-in required.");
  const ref = db.collection("devices").doc(deviceId), data = (await ref.get()).data();
  if (!data || data.credentialHash !== digest(credential)) return refuse("CREDENTIAL_INVALID");
  const employeeRef = db.collection("employees").doc(data.employeeId), employee = (await employeeRef.get()).data();
  if (!employee || employee.status === "DELETED") return refuse("EMPLOYEE_DELETED");
  if (employee.status !== "ACTIVE" || employee.companyId !== data.companyId) return refuse("EMPLOYEE_DEACTIVATED");
  if (data.status === "REVOKED") return refuse("DEVICE_REVOKED");
  return { ref, data, employeeRef, employee, deviceId, employeeId: data.employeeId as string, companyId: data.companyId as string };
}
type Device = Awaited<ReturnType<typeof requireDevice>>;

async function configuration(d: Device, running: boolean) {
  const company = await companyOf(d.companyId);
  // With the timer off there is nothing to protect, so the PC reports half as often.
  return { ...scheduleOf(d.employee), employeeName: d.employee.fullName, companyName: company.name, timezone: company.timezone, heartbeatSeconds: config.HEARTBEAT_INTERVAL * (running ? 1 : 2) };
}

// A PC clock can be ahead. A refused event would block everything queued behind it, so the time is capped instead.
const moment = z.number().int().positive().transform(value => Math.min(value, Date.now()));
const event = z.object({ operationId: id, sessionId: id, at: moment });
const stopReason = z.enum(["MANUAL", "INACTIVITY", "SCHEDULE"]);
const closedByApp = (reason?: string | null) => reason === "INACTIVITY" ? "AGENT_INACTIVITY_AUTO_STOP" : reason === "SCHEDULE" ? "SCHEDULE_AUTO_STOP" : "MANUAL";

/** A timer left open on a removed or silent PC must not block this one. */
async function releaseSilentTimer(d: Device, sessionId: string) {
  const open = d.employee.activeSessionId;
  if (!open || open === sessionId) return;
  const other = (await sessionRef(open).get()).data();
  if (other && other.deviceId !== d.deviceId && isSilent((await db.collection("devices").doc(other.deviceId).get()).data())) await closeSilentSession(open, 0, "REPLACED_BY_OTHER_DEVICE");
}

export async function deviceRoutes(app: FastifyInstance) {
  app.post("/v1/device/enroll", async request => {
    const body = z.object({ setupCode: z.string().trim().toUpperCase().min(8).max(100), installationId: id, credential: z.string().min(40).max(100), name: z.string().min(1).max(120), agentVersion: z.string().max(30), recoversTime: z.boolean().optional() }).parse(request.body);
    const key = digest(body.setupCode);
    const paired = await db.runTransaction(async tx => {
      const link = (await tx.get(db.collection("setup_codes").doc(key))).data();
      if (!link) fail(401, "This setup code is not right. Check it, or ask your employer for a new one.");
      const employee = (await tx.get(db.collection("employees").doc(link.employeeId))).data();
      if (!employee || employee.status !== "ACTIVE" || employee.setupCodeKey !== key || !verifySecret(body.setupCode, employee.setupCodeHash)) fail(401, "This setup code was replaced. Ask your employer for the new one.");
      const deviceId = digest(link.employeeId + ":" + body.installationId), ref = db.collection("devices").doc(deviceId), known = (await tx.get(ref)).data();
      if (known?.status === "REVOKED") fail(403, "This computer was removed. Ask your employer for a new setup code.");
      if (known && known.credentialHash !== digest(body.credential)) fail(409, "This computer is already connected.");
      if (!known) tx.create(ref, { companyId: employee.companyId, employeeId: link.employeeId, name: body.name, platform: "Windows", agentVersion: body.agentVersion, recoversTime: body.recoversTime ?? false, credentialHash: digest(body.credential), status: "ACTIVE", createdAt: Date.now(), lastHeartbeatAt: Date.now() });
      return { deviceId, employeeId: link.employeeId as string, employeeName: employee.fullName as string };
    });
    return { ...paired, heartbeatSeconds: config.HEARTBEAT_INTERVAL };
  });

  app.delete("/v1/device/self", async request => {
    const d = await requireDevice(request);
    if (d.employee.activeSessionId && (await sessionRef(d.employee.activeSessionId).get()).data()?.deviceId === d.deviceId) fail(409, "Stop the timer before removing Workstream.");
    await d.ref.delete();
    return { removed: true };
  });

  // Versions before 1.0 ask here once a minute; newer ones get the same in the heartbeat reply.
  app.get("/v1/device/config", async request => ({ ...await configuration(await requireDevice(request), true), monitoringMode: "SIMPLE_TIMER", screenshotSeconds: 0 }));

  app.post("/v1/device/heartbeat", async request => {
    const d = await requireDevice(request);
    const body = z.object({ agentVersion: z.string().max(30), timerState: z.enum(["RUNNING", "STOPPED"]), sessionId: id.nullish(), timerStateAt: moment.optional(), stopReason: stopReason.nullish(), recoversTime: z.boolean().default(false) }).parse(request.body);
    const running = body.timerState === "RUNNING" && Boolean(body.sessionId), now = Date.now();
    const sign = { lastHeartbeatAt: now, agentVersion: body.agentVersion, timerState: body.timerState, recoversTime: body.recoversTime };
    let active = d.employee.activeSessionId as string | null | undefined, forceStop: { at: number; reason: string } | null = null;
    // Older versions cannot tell work from sleep after a silence, so their timer ends at the limit.
    if (running && !body.recoversTime && active === body.sessionId && now - Number(d.data.lastHeartbeatAt) >= scheduleOf(d.employee).autoStopIdleSeconds * 1000) {
      await closeSilentSession(active!, scheduleOf(d.employee).autoStopIdleSeconds, "STALE_HEARTBEAT_AUTO_STOP");
      active = null;
    }
    if (running ? active === body.sessionId : !active) await d.ref.update(sign); // the usual case: 2 reads, 1 write
    else {
      if (running) await releaseSilentTimer(d, body.sessionId!);
      const result = await reconcile(d, body, running, sign);
      forceStop = result.forceStop;
      changed(d.companyId, result.since);
    }
    return { received: true, forceStop, serverTime: Date.now(), config: await configuration(d, running && !forceStop) };
  });

  /** The PC and the server disagree about what is running. */
  const reconcile = (d: Device, body: { sessionId?: string | null; timerStateAt?: number; stopReason?: string | null; recoversTime: boolean }, running: boolean, sign: object) => db.runTransaction(async tx => {
    const now = Date.now(), at = body.timerStateAt ?? now;
    const activeId = (await tx.get(d.employeeRef)).data()?.activeSessionId as string | null | undefined;
    const read = async (key: string | null | undefined) => key ? { doc: await tx.get(sessionRef(key)), idle: await tx.get(idleQuery(key)) } : null;
    const active = await read(activeId), mine = running && body.sessionId !== activeId ? await read(body.sessionId) : null;
    const since = Math.min(now, ...[active, mine].map(item => Number(item?.doc.data()?.startedAt ?? now)));
    const finish = (forceStop: { at: number; reason: string } | null) => { tx.update(d.ref, { ...sign, ...(forceStop ? { timerState: "STOPPED" } : {}) }); return { forceStop, since }; };

    const activeIsHere = active?.doc.data()?.deviceId === d.deviceId && active.doc.data()?.status === "ACTIVE";
    if (!running) { // its stop never arrived
      if (activeIsHere) { endSession(tx, active.doc, active.idle, at, closedByApp(body.stopReason)); tx.update(d.employeeRef, { activeSessionId: null }); }
      else if (active?.doc.data()?.status !== "ACTIVE") tx.update(d.employeeRef, { activeSessionId: null });
      return finish(null);
    }
    const session = mine?.doc.data();
    if (!mine || !session || session.deviceId !== d.deviceId) return finish(null);
    if (active && active.doc.data()?.status === "ACTIVE" && !activeIsHere) { // really running on another computer
      const stoppedAt = session.status === "ACTIVE" ? now : Number(session.stoppedAt);
      if (session.status === "ACTIVE") endSession(tx, mine.doc, mine.idle, now, "SESSION_RECONCILIATION");
      return finish({ at: stoppedAt, reason: "RUNNING_ELSEWHERE" });
    }
    if (session.status !== "ACTIVE" && !(body.recoversTime && isProvisional(session.closedBy))) return finish({ at: Number(session.stoppedAt), reason: String(session.closedBy ?? "SERVER_RECONCILIATION") });
    if (activeIsHere) endSession(tx, active.doc, active.idle, at, "SESSION_RECONCILIATION");
    if (session.status !== "ACTIVE") reopenSession(tx, mine.doc, mine.idle);
    tx.update(d.employeeRef, { activeSessionId: body.sessionId });
    return finish(null);
  });

  app.post("/v1/device/sessions/start", async request => {
    const d = await requireDevice(request), body = event.parse(request.body), ref = sessionRef(body.sessionId);
    if (body.at < Date.now() - 60 * 86400000) fail(400, "This time is too old.");
    await releaseSilentTimer(d, body.sessionId);
    const since = await db.runTransaction(async tx => {
      const [known, employee] = await Promise.all([tx.get(ref), tx.get(d.employeeRef)]);
      if (known.exists) { if (known.data()?.deviceId !== d.deviceId) fail(409, "Session ID unavailable."); return body.at; }
      const activeId = employee.data()?.activeSessionId, active = activeId ? await tx.get(sessionRef(activeId)) : null;
      const open = active?.data()?.status === "ACTIVE" ? active : null, openHere = open?.data()?.deviceId === d.deviceId;
      // A newer app may be sending work it did offline. Keep it; its next heartbeat learns about the other computer.
      if (open && !openHere && !d.data.recoversTime) fail(409, "The timer is already running on another computer.");
      const idle = openHere ? await tx.get(idleQuery(open!.id)) : null;
      if (idle) endSession(tx, open!, idle, body.at, "SESSION_RECONCILIATION");
      tx.create(ref, { id: body.sessionId, companyId: d.companyId, employeeId: d.employeeId, deviceId: d.deviceId, startedAt: body.at, stoppedAt: null, status: "ACTIVE", createdAt: Date.now() });
      if (!open || openHere) tx.update(d.employeeRef, { activeSessionId: body.sessionId });
      tx.update(d.ref, { timerState: "RUNNING" });
      return Math.min(body.at, Number(openHere ? open!.data()!.startedAt : body.at));
    });
    changed(d.companyId, since);
    return { sessionId: body.sessionId };
  });

  app.post("/v1/device/idle", async request => {
    const d = await requireDevice(request), body = event.extend({ idleId: id, endedAt: moment.nullable() }).parse(request.body);
    const ref = db.collection("idle_intervals").doc(body.idleId);
    await db.runTransaction(async tx => {
      const [session, idle] = await Promise.all([tx.get(sessionRef(body.sessionId)), tx.get(ref)]), s = session.data(), known = idle.data();
      if (!s || s.deviceId !== d.deviceId) fail(404, "Session not found.");
      if (known && known.sessionId !== body.sessionId) fail(409, "Idle ID unavailable.");
      if (known?.endedAt && !known.closedBy) return; // sent twice
      if (known && body.endedAt === null) return;
      const startedAt = Math.max(body.at, Number(s.startedAt));
      let endedAt = body.endedAt === null ? null : Math.max(startedAt, body.endedAt);
      if (s.stoppedAt && !(d.data.recoversTime && isProvisional(s.closedBy))) { // the end is final
        if (endedAt === null || startedAt > s.stoppedAt) return;
        endedAt = Math.min(endedAt, s.stoppedAt);
      }
      tx.set(ref, { companyId: d.companyId, employeeId: d.employeeId, deviceId: d.deviceId, sessionId: body.sessionId, startedAt, endedAt });
    });
    changed(d.companyId, body.at);
    return { saved: true };
  });

  app.post("/v1/device/sessions/stop", async request => {
    const d = await requireDevice(request), body = event.extend({ stopReason: stopReason.default("MANUAL") }).parse(request.body);
    const since = await db.runTransaction(async tx => {
      const [session, employee, idle] = await Promise.all([tx.get(sessionRef(body.sessionId)), tx.get(d.employeeRef), tx.get(idleQuery(body.sessionId))]), s = session.data();
      if (!s || s.deviceId !== d.deviceId) fail(404, "Session not found.");
      if (s.status !== "ACTIVE" && !(d.data.recoversTime && isProvisional(s.closedBy))) return Number(s.startedAt);
      endSession(tx, session, idle, body.at, closedByApp(body.stopReason));
      if (employee.data()?.activeSessionId === body.sessionId) tx.update(d.employeeRef, { activeSessionId: null });
      tx.update(d.ref, { timerState: "STOPPED" });
      return Number(s.startedAt);
    });
    changed(d.companyId, since);
    return { sessionId: body.sessionId };
  });
}

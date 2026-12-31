import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { dayBounds, localDate, milliseconds, timeBetween } from "@workstream/domain";
import { changed, companyOf, remember } from "./cache.js";
import { config } from "./config.js";
import { db } from "./firebase.js";
import { decrypt, deliver, emailRecord, encrypt } from "./notifications.js";
import { daySummary, deviceSummary, liveStatus, loadRange } from "./operational-data.js";
import { auditRecord, clean, digest, fail, hashSecret, newCode, owned } from "./repository.js";
import { dateInput, employeeInput, id, scheduleOf } from "./schemas.js";
import { closeSilentSession } from "./sessions.js";
import { requireEmployer } from "./security.js";

const invitation = (name: string, company: string, code: string) => `Hello ${name},

${company} uses Workstream to record work time.

1. Download and install it: ${config.AGENT_DOWNLOAD_URL ?? "ask your employer for WorkstreamSetup.exe"}
2. Open Workstream and enter this setup code: ${code}

It records when you start and stop the timer and when the mouse and keyboard are not used. It does not record your screen, what you type, or the apps and websites you use.
Privacy: ${config.APP_BASE_URL}/privacy.html`;

/** The company rules, which people without their own rules follow. */
export const companySchedule = (companyId: string) => remember(companyId, "schedule", 10, async () => scheduleOf((await db.collection("companies").doc(companyId).collection("settings").doc("defaults").get()).data()));
const profile = ({ schedule, ...person }: z.infer<typeof employeeInput>, company: ReturnType<typeof scheduleOf>) => ({ ...person, ...(schedule ?? company), customSchedule: Boolean(schedule) });

export async function employeeRoutes(app: FastifyInstance) {
  app.get("/downloads/WorkstreamSetup.exe/status", async () => ({ available: Boolean(config.AGENT_DOWNLOAD_URL), url: config.AGENT_DOWNLOAD_URL ?? null }));
  app.get("/downloads/WorkstreamSetup.exe", async (_request, reply) => config.AGENT_DOWNLOAD_URL ? reply.redirect(config.AGENT_DOWNLOAD_URL) : fail(404, "The Windows app is not available yet."));

  const employeeId = (request: { params: unknown }) => id.parse((request.params as { id: string }).id);

  /** One person on one day: profile, times, sessions, pauses and computers. */
  app.get("/v1/employees/:id", async request => {
    const { companyId } = await requireEmployer(request), key = employeeId(request);
    const { timezone } = await companyOf(companyId), query = z.object({ date: dateInput.optional() }).parse(request.query);
    const date = query.date ?? localDate(Date.now(), timezone), range = await loadRange(companyId, date, date), { start, end } = dayBounds(date, timezone);
    const person = range.employees.find(item => item.id === key) ?? fail(404, "Employee not found.");
    const idle = range.of(range.idle, key);
    const sessions = range.of(range.sessions, key).filter(s => s.startedAt < end && (s.stoppedAt ?? range.now) > start).sort((a, b) => b.startedAt - a.startedAt).map(s => ({
      id: s.id, startedAt: s.startedAt, stoppedAt: s.stoppedAt, status: s.status, closedBy: s.closedBy, corrected: Boolean(s.corrected),
      ...timeBetween([s], idle, s.startedAt, s.stoppedAt ?? range.now, range.now),
      idle: idle.filter(pause => pause.sessionId === s.id).map(pause => ({ startedAt: Math.max(s.startedAt, milliseconds(pause.startedAt)), endedAt: pause.endedAt ? milliseconds(pause.endedAt) : s.stoppedAt })).sort((a, b) => a.startedAt - b.startedAt),
    }));
    return clean({
      employee: { ...person, ...liveStatus(range, person) }, day: daySummary(range, person, date), sessions, timezone, date,
      devices: range.of(range.devices, key).filter(device => device.status !== "REVOKED").map(deviceSummary),
    });
  });

  app.post("/v1/employees", async (request, reply) => {
    const { uid, companyId } = await requireEmployer(request), value = employeeInput.parse(request.body);
    const company = await companyOf(companyId), employee = db.collection("employees").doc(), code = newCode(), key = digest(code), email = db.collection("notification_jobs").doc();
    const text = invitation(value.fullName, company.name, code), rules = await companySchedule(companyId);
    await db.runTransaction(async tx => {
      const claim = db.collection("email_claims").doc(value.email);
      if ((await tx.get(claim)).exists) fail(409, "This email is already in use.");
      tx.create(claim, { companyId, employeeId: employee.id, createdAt: Date.now() });
      tx.create(employee, { ...profile(value, rules), companyId, status: "ACTIVE", setupCodeHash: hashSecret(code), setupCodeKey: key, setupCodeEncrypted: encrypt(code), createdAt: Date.now(), updatedAt: Date.now() });
      tx.create(db.collection("setup_codes").doc(key), { employeeId: employee.id, companyId });
      tx.create(email, emailRecord(companyId, { recipient: value.email, subject: `${company.name} invites you to Workstream`, text }, { employeeId: employee.id }));
      tx.create(db.collection("audit_logs").doc(), auditRecord(companyId, uid, "EMPLOYEE_ADDED", employee.id, { name: value.fullName }));
    });
    changed(companyId);
    return reply.code(201).send({ employeeId: employee.id, setupCode: code, invitation: text, emailStatus: await deliver(email) });
  });

  app.patch("/v1/employees/:id", async request => {
    const { uid, companyId } = await requireEmployer(request), value = employeeInput.parse(request.body), record = await owned("employees", employeeId(request), companyId);
    const rules = await companySchedule(companyId);
    await db.runTransaction(async tx => {
      const current = (await tx.get(record.ref)).data()!, claim = db.collection("email_claims").doc(value.email);
      if (value.email !== current.email) {
        if ((await tx.get(claim)).exists) fail(409, "This email is already in use.");
        tx.delete(db.collection("email_claims").doc(current.email));
        tx.create(claim, { companyId, employeeId: record.id, createdAt: Date.now() });
      }
      const next = profile(value, rules), before = Object.fromEntries(Object.entries(next).filter(([name, item]) => JSON.stringify(item) !== JSON.stringify(current[name])).map(([name]) => [name, current[name] ?? null]));
      tx.update(record.ref, { ...next, updatedAt: Date.now() });
      tx.create(db.collection("audit_logs").doc(), auditRecord(companyId, uid, "EMPLOYEE_EDITED", record.id, { name: value.fullName, before }));
    });
    changed(companyId);
    return { saved: true };
  });

  app.post("/v1/employees/:id/setup-code", async request => {
    const { uid, companyId } = await requireEmployer(request), record = await owned("employees", employeeId(request), companyId), code = newCode(), key = digest(code);
    await db.runTransaction(async tx => {
      const current = (await tx.get(record.ref)).data()!;
      if (current.setupCodeKey) tx.delete(db.collection("setup_codes").doc(current.setupCodeKey));
      tx.create(db.collection("setup_codes").doc(key), { employeeId: record.id, companyId });
      tx.update(record.ref, { setupCodeHash: hashSecret(code), setupCodeKey: key, setupCodeEncrypted: encrypt(code), updatedAt: Date.now() });
      tx.create(db.collection("audit_logs").doc(), auditRecord(companyId, uid, "SETUP_CODE_REPLACED", record.id, { name: current.fullName }));
    });
    changed(companyId);
    return { setupCode: code, invitation: invitation(record.data.fullName, (await companyOf(companyId)).name, code) };
  });

  app.post("/v1/employees/:id/invitation", async request => {
    const { companyId } = await requireEmployer(request), { data, id: key } = await owned("employees", employeeId(request), companyId);
    if (!data.setupCodeEncrypted) fail(409, "Make a new setup code first.");
    const company = await companyOf(companyId), ref = db.collection("notification_jobs").doc();
    await ref.create(emailRecord(companyId, { recipient: data.email, subject: `${company.name} invites you to Workstream`, text: invitation(data.fullName, company.name, decrypt(data.setupCodeEncrypted)) }, { employeeId: key }));
    return { emailStatus: await deliver(ref) };
  });

  /** The person leaves: their computers disconnect, their recorded time stays in the reports. */
  app.delete("/v1/employees/:id", async (request, reply) => {
    const { uid, companyId } = await requireEmployer(request), record = await owned("employees", employeeId(request), companyId);
    if (record.data.activeSessionId) await closeSilentSession(record.data.activeSessionId, 0, "EMPLOYEE_REMOVED");
    await db.runTransaction(async tx => {
      const [employee, devices] = await Promise.all([tx.get(record.ref), tx.get(db.collection("devices").where("employeeId", "==", record.id))]), current = employee.data()!;
      tx.update(record.ref, { status: "DELETED", setupCodeHash: null, setupCodeKey: null, setupCodeEncrypted: null, deletedAt: Date.now() });
      if (current.setupCodeKey) tx.delete(db.collection("setup_codes").doc(current.setupCodeKey));
      for (const device of devices.docs) tx.update(device.ref, { status: "REVOKED", revokedAt: Date.now() });
      tx.delete(db.collection("email_claims").doc(current.email));
      tx.create(db.collection("audit_logs").doc(), auditRecord(companyId, uid, "EMPLOYEE_REMOVED", record.id, { name: current.fullName }));
    });
    changed(companyId);
    return reply.code(204).send();
  });

  app.post("/v1/devices/:id/revoke", async request => {
    const { uid, companyId } = await requireEmployer(request), record = await owned("devices", employeeId(request), companyId), batch = db.batch();
    batch.update(record.ref, { status: "REVOKED", revokedAt: Date.now() });
    batch.create(db.collection("audit_logs").doc(), auditRecord(companyId, uid, "COMPUTER_REMOVED", record.data.employeeId, { name: record.data.name }));
    await batch.commit();
    return { revoked: true };
  });
}

// Needs emulators: FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST (npm run test:full starts them); skipped otherwise.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const offline = !process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST;
test("work time from the PC to the reports", { skip: offline && "emulators are not running" }, async t => {
  const { buildApp } = await import("../src/app.js"), { db } = await import("../src/firebase.js"), { closeSilentSessions } = await import("../src/jobs.js");
  const app = await buildApp(), id = () => randomBytes(12).toString("hex"), minute = 60000, now = Date.now(), credential = "c".repeat(43);
  t.after(() => app.close());
  type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  let boss = "";
  const call = async (method: Method, url: string, payload?: object, authorization = boss) => {
    const response = await app.inject({ method, url, payload, headers: authorization ? { authorization } : {} });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };
  const company = async (name: string) => {
    const login = { email: `t${id()}@example.test`, password: "practice-test" };
    assert.equal((await call("POST", "/v1/signup", { companyName: name, ownerName: "Test Owner", timezone: "UTC", ...login }, "")).status, 201);
    const answer = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=x`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...login, returnSecureToken: true }) });
    return "Bearer " + (await answer.json() as { idToken: string }).idToken;
  };
  boss = await company("Test Co");
  const enroll = async (setupCode: string, recoversTime = true) => {
    const { status, body } = await call("POST", "/v1/device/enroll", { setupCode, installationId: id(), credential, name: "PC", agentVersion: "test", recoversTime }, "");
    assert.equal(status, 200, JSON.stringify(body));
    return { deviceId: body.deviceId as string, key: `Device ${body.deviceId}.${credential}`, recoversTime };
  };
  type PC = Awaited<ReturnType<typeof enroll>>;
  const person = (fullName: string) => ({ fullName, email: `${id()}@example.test` });
  const hire = async (fullName: string, recoversTime = true) => {
    const { status, body } = await call("POST", "/v1/employees", person(fullName));
    assert.equal(status, 201, JSON.stringify(body));
    return { fullName, employeeId: body.employeeId as string, ...await enroll(body.setupCode, recoversTime) };
  };
  const beat = async (pc: PC, sessionId: string | null = null) => (await call("POST", "/v1/device/heartbeat", { agentVersion: "test", timerState: sessionId ? "RUNNING" : "STOPPED", sessionId, recoversTime: pc.recoversTime }, pc.key)).body;
  const start = async (pc: PC, at: number) => { const sessionId = id(); return { sessionId, status: (await call("POST", "/v1/device/sessions/start", { operationId: id(), sessionId, at }, pc.key)).status }; };
  const pause = (pc: PC, sessionId: string, at: number, endedAt: number | null, idleId = id()) => call("POST", "/v1/device/idle", { operationId: id(), sessionId, idleId, at, endedAt }, pc.key);
  const stop = (pc: PC, sessionId: string, at: number) => call("POST", "/v1/device/sessions/stop", { operationId: id(), sessionId, at }, pc.key);
  const silentSince = (pc: PC, at: number) => db.collection("devices").doc(pc.deviceId).update({ lastHeartbeatAt: at });
  const companyId = async (employeeId: string) => (await db.collection("employees").doc(employeeId).get()).data()!.companyId as string;
  // Expected minutes are cut at midnight, so the test also holds shortly after it.
  const today = new Date(now).toISOString().slice(0, 10), midnight = Date.parse(today + "T00:00:00Z"), since = (from: number, to = 0) => Math.max(0, Math.floor((now - to * minute - Math.max(midnight, now - from * minute)) / minute));
  /** The overview, the report and the person's page must always agree. */
  const look = async (e: { fullName: string; employeeId: string }) => {
    const [overview, report, page] = await Promise.all([call("GET", "/v1/app/overview"), call("GET", `/v1/reports?from=${today}&to=${today}`), call("GET", `/v1/employees/${e.employeeId}`)]);
    const live = overview.body.employees.find((row: { id: string }) => row.id === e.employeeId), row = report.body.people.find((item: { id: string }) => item.id === e.employeeId);
    const brief = (time: { timerSeconds: number; idleSeconds: number }) => ({ timer: Math.floor(time.timerSeconds / 60), idle: Math.floor(time.idleSeconds / 60) });
    assert.deepEqual(brief(live.today), brief(row)); assert.deepEqual(brief(live.today), brief(page.body.day));
    return { status: live.liveStatus as string, ...brief(row), page: page.body };
  };

  await t.test("a new computer shows as ready, with no time", async () => { const e = await hire("Fresh Pair"); const view = await look(e); assert.equal(view.timer, 0); assert.equal(view.status, "OFF"); });
  await t.test("a session is counted once, and the open dashboard sees the change at once", async () => {
    const e = await hire("Counted Once"), s = await start(e, now - 60 * minute);
    assert.equal((await look(e)).status, "WORKING");
    await stop(e, s.sessionId, now);
    const view = await look(e); assert.equal(view.timer, since(60)); assert.equal(view.status, "OFF");
  });
  await t.test("idle stays idle after a heartbeat", async () => {
    const e = await hire("Idle Person"), s = await start(e, now - 20 * minute);
    await pause(e, s.sessionId, now - 5 * minute, null); await beat(e, s.sessionId);
    const view = await look(e); assert.equal(view.status, "IDLE"); assert.equal(view.idle, since(5));
  });
  await t.test("a PC without internet is not counted yet, and looking does not end its session", async () => {
    const e = await hire("Silent Person"), s = await start(e, now - 50 * minute); await silentSince(e, now - 20 * minute);
    const view = await look(e); assert.equal(view.status, "NO_CONNECTION"); assert.equal(view.timer, since(50, 20));
    assert.equal((await beat(e, s.sessionId)).forceStop, null); assert.equal((await look(e)).timer, since(50));
  });
  await t.test("offline longer than the auto-stop: the timer goes on and all work is kept", async () => {
    const e = await hire("Long Offline"), s = await start(e, now - 120 * minute); await silentSince(e, now - 110 * minute);
    await closeSilentSessions(await companyId(e.employeeId));
    assert.equal((await db.collection("work_sessions").doc(s.sessionId).get()).data()!.status, "COMPLETED");
    await pause(e, s.sessionId, now - 60 * minute, now - 50 * minute); // queued on the PC while offline
    assert.equal((await beat(e, s.sessionId)).forceStop, null);
    const view = await look(e); assert.deepEqual([view.status, view.timer, view.idle], ["WORKING", since(120), since(60, 50)]);
  });
  await t.test("stopped while offline: the real stop time wins over the server's guess", async () => {
    const e = await hire("Offline Stop"), s = await start(e, now - 120 * minute), idleId = id();
    await pause(e, s.sessionId, now - 111 * minute, null, idleId); await silentSince(e, now - 110 * minute);
    await closeSilentSessions(await companyId(e.employeeId));
    await pause(e, s.sessionId, now - 111 * minute, now - 105 * minute, idleId); await stop(e, s.sessionId, now - 5 * minute);
    const view = await look(e); assert.deepEqual([view.status, view.timer, view.idle], ["OFF", since(120, 5), since(111, 105)]);
  });
  await t.test("an older app is stopped at the limit after a silent night", async () => {
    const e = await hire("Old App", false), s = await start(e, now - 600 * minute); await silentSince(e, now - 540 * minute);
    const { forceStop } = await beat(e, s.sessionId); assert.equal(forceStop.reason, "STALE_HEARTBEAT_AUTO_STOP"); assert.equal(forceStop.at, now - 510 * minute);
    assert.equal((await db.collection("work_sessions").doc(s.sessionId).get()).data()!.effectiveSeconds, 3600);
  });
  await t.test("yesterday's late upload is not added to today", async () => {
    const e = await hire("Late Upload"), at = midnight - 60 * minute, s = await start(e, at); await stop(e, s.sessionId, at + 30 * minute);
    assert.equal((await look(e)).timer, 0);
    const { body } = await call("GET", `/v1/employees/${e.employeeId}?date=${new Date(at).toISOString().slice(0, 10)}`); assert.equal(body.day.timerSeconds, 1800);
  });
  await t.test("two computers: only one runs, offline work of the other is kept, a silent one gives way", async () => {
    const e = await hire("Two Computers"), first = await start(e, now - 30 * minute);
    const second = await enroll((await call("POST", `/v1/employees/${e.employeeId}/setup-code`)).body.setupCode);
    const older = await enroll((await call("POST", `/v1/employees/${e.employeeId}/setup-code`)).body.setupCode, false);
    assert.equal((await start(older, now - minute)).status, 409);
    const missed = await start(second, now - 50 * minute); await stop(second, missed.sessionId, now - 40 * minute);
    assert.equal((await look(e)).timer, since(50, 40) + since(30));
    const live = await start(second, now - minute); assert.equal((await beat(second, live.sessionId)).forceStop.reason, "RUNNING_ELSEWHERE");
    assert.equal((await beat(e, first.sessionId)).forceStop, null);
    await silentSince(e, now - 10 * minute);
    const taken = await start(second, now - minute); assert.equal((await beat(second, taken.sessionId)).forceStop, null);
    assert.equal((await db.collection("work_sessions").doc(first.sessionId).get()).data()!.status, "COMPLETED");
  });
  await t.test("a lost stop does not block the next start on the same computer", async () => {
    const e = await hire("Lost Stop"); await start(e, now - 30 * minute); const next = await start(e, now - 10 * minute);
    assert.equal(next.status, 200); assert.equal((await beat(e, next.sessionId)).forceStop, null); assert.equal((await look(e)).timer, since(30));
  });
  await t.test("a wrong PC clock cannot block the queue", async () => {
    const e = await hire("Clock Jump"), s = await start(e, now + 90 * minute); assert.equal(s.status, 200);
    assert.equal((await pause(e, s.sessionId, now - 9 * minute, now - 8 * minute)).status, 200); assert.equal((await stop(e, s.sessionId, now - 5 * minute)).status, 200);
  });
  await t.test("company rules reach everyone except people with their own rules", async () => {
    const follower = await hire("Follows Company"), own = await hire("Own Rules"), settings = (await call("GET", "/v1/settings")).body;
    assert.equal((await call("PATCH", `/v1/employees/${own.employeeId}`, { ...person("Own Rules"), schedule: { ...settings.schedule, idleThresholdSeconds: 600 } })).status, 200);
    assert.equal((await call("PUT", "/v1/settings/schedule", { ...settings.schedule, idleThresholdSeconds: 120, autoStopIdleSeconds: 900, stopTime: "19:00" })).status, 200);
    const [a, b] = [(await beat(follower)).config, (await beat(own)).config];
    assert.deepEqual([a.idleThresholdSeconds, a.autoStopIdleSeconds, a.stopTime, a.companyName], [120, 900, "19:00", "Test Co"]); assert.deepEqual([b.idleThresholdSeconds, b.autoStopIdleSeconds], [600, 1800]);
    await call("PUT", "/v1/settings/schedule", settings.schedule);
  });
  await t.test("a correction waits for the boss, then changes the time everywhere", async () => {
    const e = await hire("Corrected Person");
    const ask = (from: number, to: number) => call("POST", "/v1/device/corrections", { operationId: id(), sessionId: null, startedAt: from, stoppedAt: to, reason: "Forgot the timer" }, e.key);
    assert.equal((await ask(now, now - minute)).status, 400);
    const at = Math.max(midnight, now - 30 * minute); await ask(at, now - minute);
    const [request] = (await call("GET", "/v1/corrections")).body.corrections; assert.equal(request.employeeName, "Corrected Person");
    assert.equal((await call("GET", "/v1/app/overview")).body.pendingCorrections, 1); assert.equal((await look(e)).timer, 0);
    assert.equal((await call("POST", `/v1/corrections/${request.id}/review`, { decision: "REJECTED" })).status, 400);
    assert.equal((await call("POST", `/v1/corrections/${request.id}/review`, { decision: "APPROVED" })).status, 200);
    assert.equal((await look(e)).timer, Math.floor((now - minute - at) / minute)); assert.equal((await call("GET", "/v1/app/overview")).body.pendingCorrections, 0);
    assert.equal((await call("GET", "/v1/device/corrections", undefined, e.key)).body.corrections[0].status, "APPROVED");
  });
  await t.test("a removed computer is told why, and bad input is a 400", async () => {
    const e = await hire("Removed Person"); assert.equal((await call("POST", `/v1/devices/${e.deviceId}/revoke`)).status, 200);
    const refused = await call("POST", "/v1/device/heartbeat", { agentVersion: "test", timerState: "STOPPED" }, e.key); assert.equal(refused.status, 401); assert.equal(refused.body.code, "DEVICE_REVOKED");
    assert.equal((await call("POST", "/v1/employees", {})).status, 400);
  });
  await t.test("time of someone who left stays in the reports", async () => {
    const e = await hire("Left Company"), s = await start(e, now - 30 * minute); await stop(e, s.sessionId, now);
    assert.equal((await call("DELETE", `/v1/employees/${e.employeeId}`)).status, 204);
    const row = (await call("GET", `/v1/reports?from=${today}&to=${today}`)).body.people.find((item: { id: string }) => item.id === e.employeeId); assert.equal(row.left, true); assert.equal(Math.floor(row.timerSeconds / 60), since(30));
    assert.ok((await call("GET", "/v1/history")).body.entries.some((entry: { action: string; name: string }) => entry.action === "EMPLOYEE_REMOVED" && entry.name === "Left Company"));
  });
  await t.test("companies are apart; export holds no secrets; deleting removes everything", async () => {
    const mine = await hire("Mine"), other = await company("Other Co");
    assert.equal((await call("GET", `/v1/employees/${mine.employeeId}`, undefined, other)).status, 404); assert.equal((await call("GET", "/v1/app/overview", undefined, other)).body.employees.length, 0);
    const copy = JSON.stringify((await call("GET", "/v1/company/export")).body); assert.ok(copy.includes("Mine")); assert.doesNotMatch(copy, /credentialHash|setupCode/);
    const key = await companyId(mine.employeeId); assert.equal((await call("DELETE", "/v1/company", { name: "Wrong" })).status, 400); assert.equal((await call("DELETE", "/v1/company", { name: "Test Co" })).status, 200);
    for (const collection of ["employees", "devices", "work_sessions", "idle_intervals", "audit_logs", "email_claims", "setup_codes", "memberships"]) assert.equal((await db.collection(collection).where("companyId", "==", key).get()).size, 0, collection);
    assert.equal((await db.collection("companies").doc(key).get()).exists, false); assert.equal((await call("GET", "/v1/app/overview", undefined, other)).status, 200);
  });
});

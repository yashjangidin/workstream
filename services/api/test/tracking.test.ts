// Needs the practice emulators (npm run practice) and FIRESTORE_EMULATOR_HOST + FIREBASE_AUTH_EMULATOR_HOST; skipped otherwise.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const live = !process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST;
test("time tracking gives the dashboard and the reports the same, correct numbers", { skip: live && "emulators are not running" }, async t => {
  const { buildApp } = await import("../src/app.js"), { db } = await import("../src/firebase.js");
  const app = await buildApp(), id = () => randomBytes(12).toString("hex"), minute = 60000, now = Date.now(), secret = "c".repeat(43);
  t.after(() => app.close());
  const call = async (method: "GET" | "POST", url: string, payload?: object, authorization?: string) => {
    const response = await app.inject({ method, url, payload, headers: authorization ? { authorization } : {} });
    return { status: response.statusCode, body: response.json() };
  };
  const owner = { email: `t${now}@example.test`, password: "practice-test" };
  await call("POST", "/v1/signup", { companyName: "Test Co", ownerName: "Test Owner", timezone: "UTC", ...owner });
  const login = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=x`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...owner, returnSecureToken: true }) });
  const boss = "Bearer " + (await login.json() as { idToken: string }).idToken;
  const enroll = async (setupCode: string) => {
    const { body } = await call("POST", "/v1/device/enroll", { setupCode, installationId: id(), credential: secret, name: "PC", agentVersion: "test" });
    return { deviceId: body.deviceId as string, key: `Device ${body.deviceId}.${secret}` };
  };
  const hire = async (fullName: string) => {
    const { body } = await call("POST", "/v1/employees", { fullName, email: id() + "@example.test", timezone: "UTC", requiredDailySeconds: 28800, workdays: [0, 1, 2, 3, 4, 5, 6], idleThresholdSeconds: 30, autoStopIdleSeconds: 1800 }, boss);
    return { fullName, employeeId: body.employeeId as string, ...await enroll(body.setupCode) };
  };
  const beat = (key: string, sessionId: string | null = null) => call("POST", "/v1/device/heartbeat", { agentVersion: "test", timerState: sessionId ? "RUNNING" : "STOPPED", sessionId }, key);
  const start = async (key: string, at: number) => { const sessionId = id(), { status } = await call("POST", "/v1/device/sessions/start", { operationId: id(), sessionId, at }, key); return { sessionId, status }; };
  const stop = (key: string, sessionId: string, at: number) => call("POST", "/v1/device/sessions/stop", { operationId: id(), sessionId, at }, key);
  // Expected minutes are clipped at midnight, so the test also holds shortly after it.
  const today = Math.floor((now - now % 86400000) / minute), since = (minutes: number) => Math.min(minutes, Math.floor(now / minute) - today);
  const look = async (name: string) => {
    const views = await Promise.all([call("GET", "/v1/app/overview", undefined, boss), call("GET", "/v1/reports?date=" + new Date(now).toISOString().slice(0, 10), undefined, boss)]);
    const [dashboard, report] = views.map(view => { const row = (view.body.employees ?? view.body.rows).find((e: { fullName: string }) => e.fullName === name); return { status: row.workStatus, timer: Math.floor(row.timerSeconds / 60), idle: Math.floor(row.idleSeconds / 60) }; });
    assert.deepEqual(dashboard, report); return dashboard;
  };

  await t.test("a paired PC that never reported does not break the dashboard", async () => { await hire("Fresh Pair"); assert.equal((await look("Fresh Pair")).timer, 0); });
  await t.test("a session is counted once, even when the dashboard was open", async () => {
    const e = await hire("Counted Once"); await beat(e.key); const s = await start(e.key, now - 60 * minute); await look("Counted Once"); await stop(e.key, s.sessionId, now);
    assert.equal((await look("Counted Once")).timer, since(60));
  });
  await t.test("idle stays idle after a heartbeat", async () => {
    const e = await hire("Idle Person"); await beat(e.key); const s = await start(e.key, now - 20 * minute);
    await call("POST", "/v1/device/idle", { operationId: id(), sessionId: s.sessionId, idleId: id(), at: now - 5 * minute, endedAt: null }, e.key); await beat(e.key, s.sessionId);
    const view = await look("Idle Person"); assert.equal(view.status, "IDLE"); assert.equal(view.idle, since(5));
  });
  await t.test("a silent PC is offline, is not counted, and looking does not end its session", async () => {
    const e = await hire("Silent Person"); await beat(e.key); const s = await start(e.key, now - 50 * minute);
    await db.collection("devices").doc(e.deviceId).update({ lastHeartbeatAt: now - 20 * minute });
    const view = await look("Silent Person"); assert.equal(view.status, "OFFLINE"); assert.ok(view.timer <= 30);
    assert.equal((await beat(e.key, s.sessionId)).body.forceStop, null); assert.equal((await look("Silent Person")).status, "WORKING");
  });
  await t.test("a PC silent for longer than the auto-stop limit has its timer ended at the limit", async () => {
    const e = await hire("Night Person"); await beat(e.key); const s = await start(e.key, now - 600 * minute);
    await db.collection("devices").doc(e.deviceId).update({ lastHeartbeatAt: now - 540 * minute });
    const { forceStop } = (await beat(e.key, s.sessionId)).body; assert.equal(forceStop.reason, "STALE_HEARTBEAT_AUTO_STOP"); assert.equal(forceStop.at, now - 510 * minute);
    const saved = (await db.collection("work_sessions").doc(s.sessionId).get()).data()!; assert.equal(saved.effectiveSeconds, 3600);
  });
  await t.test("yesterday's late upload is not added to today", async () => {
    const e = await hire("Late Upload"); await beat(e.key); const at = now - now % 86400000 - 60 * minute, s = await start(e.key, at); await stop(e.key, s.sessionId, at + 30 * minute);
    assert.equal((await look("Late Upload")).timer, 0);
  });
  await t.test("a second PC is refused while the first works, and allowed once the first is silent", async () => {
    const e = await hire("Two Computers"); await beat(e.key); const first = await start(e.key, now - 30 * minute);
    const code = (await call("POST", `/v1/employees/${e.employeeId}/setup-code`, undefined, boss)).body.setupCode, second = await enroll(code); await beat(second.key);
    const firstDevice = db.collection("devices").doc(e.deviceId);
    if ((await firstDevice.get()).data()?.status !== "REVOKED") assert.equal((await start(second.key, now - minute)).status, 409);
    await firstDevice.update({ lastHeartbeatAt: now - 10 * minute });
    assert.equal((await start(second.key, now - minute)).status, 200);
    assert.equal((await db.collection("work_sessions").doc(first.sessionId).get()).data()?.status, "COMPLETED");
  });
  await t.test("a clock that jumped back cannot get stuck", async () => {
    const e = await hire("Clock Jump"); await beat(e.key); const s = await start(e.key, now - minute);
    assert.equal((await call("POST", "/v1/device/idle", { operationId: id(), sessionId: s.sessionId, idleId: id(), at: now - 9 * minute, endedAt: now - 8 * minute }, e.key)).status, 200);
    assert.equal((await stop(e.key, s.sessionId, now - 5 * minute)).status, 200);
  });
  await t.test("a removed PC is told why, and bad input is a 400", async () => {
    const e = await hire("Removed Person"); await db.collection("devices").doc(e.deviceId).update({ status: "REVOKED" });
    const refused = await beat(e.key); assert.equal(refused.status, 401); assert.equal(refused.body.code, "DEVICE_REVOKED");
    assert.equal((await call("POST", "/v1/employees", {}, boss)).status, 400);
  });
  await t.test("an old screenshot without storage does not stop the scheduler", async () => {
    const companyId = (await db.collection("employees").where("fullName", "==", "Counted Once").orderBy("createdAt", "desc").limit(1).get()).docs[0].data().companyId;
    const { retainScreenshots } = await import("../src/jobs.js"), old = db.collection("screenshots").doc(id());
    await old.set({ companyId, storagePath: companyId + "/x.png", uploadStatus: "PENDING", timestamp: now - 40 * 86400000 }); await retainScreenshots(companyId);
    assert.equal((await old.get()).exists, false);
  });
});

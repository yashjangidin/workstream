// Practice setup: local Firebase emulators, a made-up company, the API and the website.
//   npm run practice      then open http://127.0.0.1:5173
//   npm run test:full     every server test, including the ones that need a database
// PRACTICE_SHIFT=100 moves every port, to run a second copy next to the first.
// Nothing here can reach the live project: demo-* projects have no cloud side, and the API
// ignores .env while the emulators are on (services/api/src/config.ts).
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const shift = Number(process.env.PRACTICE_SHIFT ?? 0) + (process.argv[2] === "test" ? 500 : 0);
const PROJECT = "demo-workstream", API_PORT = 8090 + shift, WEB_PORT = 5173 + shift, API = "http://127.0.0.1:" + API_PORT, WEB = "http://127.0.0.1:" + WEB_PORT;
// These logins exist only on this PC's emulators.
const OWNER = { companyName: "Practice Agency", ownerName: "Asha Boss", email: "boss@example.test", password: "practice-boss", timezone: "Asia/Kolkata" };
const root = fileURLToPath(new URL("..", import.meta.url));

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  // First run: start the emulators, which run this same file again inside.
  const env = { ...process.env }, jdk = "D:/Claude Code/tools/jdk-21.0.13.1+2";
  if (existsSync(jdk)) {
    const key = Object.keys(env).find(name => name.toLowerCase() === "path") ?? "PATH";
    env.JAVA_HOME = jdk;
    env[key] = join(jdk, "bin") + delimiter + env[key];
  }
  // Its own settings file: firebase.json is only for the live rules and indexes.
  const config = join(root, `.practice-${shift}.json`), port = base => ({ port: base + shift });
  writeFileSync(config, JSON.stringify({ firestore: { rules: "infrastructure/firestore/firestore.rules" }, emulators: { auth: port(9097), firestore: port(8087), hub: port(4401), logging: port(4501), ui: { enabled: false } } }));
  const run = process.argv[2] === "test" ? "npm test" : "node tools/practice.mjs";
  spawn(`firebase emulators:exec --config "${config}" --only auth,firestore --project ${PROJECT} "${run}"`, { shell: true, stdio: "inherit", env, cwd: root })
    .on("exit", code => process.exit(code ?? 1));
} else {
  if (process.env.GCLOUD_PROJECT !== PROJECT) throw new Error("Practice must run on " + PROJECT);
  await practice();
}

async function practice() {
  const env = {
    ...process.env, NODE_ENV: "development", PORT: String(API_PORT), APP_BASE_URL: WEB, FIREBASE_PROJECT_ID: PROJECT,
    NOTIFICATION_ENCRYPTION_KEY: randomBytes(32).toString("base64"), SCHEDULER_SECRET: "practice-only-scheduler-secret-0000",
    VITE_API_URL: API, VITE_AUTH_EMULATOR_URL: "http://" + process.env.FIREBASE_AUTH_EMULATOR_HOST,
    VITE_FIREBASE_API_KEY: "practice", VITE_FIREBASE_AUTH_DOMAIN: "localhost", VITE_FIREBASE_PROJECT_ID: PROJECT,
  };
  for (const name of ["GOOGLE_APPLICATION_CREDENTIALS", "FIREBASE_ADMIN_CONFIG", "RESEND_API_KEY", "EMAIL_FROM", "AGENT_DOWNLOAD_URL"]) delete env[name];
  const start = (args, cwd) => {
    const child = spawn(process.execPath, args, { stdio: "inherit", env, cwd: join(root, cwd) });
    child.on("exit", code => { console.error(`${args.join(" ")} stopped (${code}).`); process.exit(1); });
    process.on("exit", () => child.kill());
  };
  start(["--import", "tsx", "src/server.ts"], "services/api");
  for (let tries = 0; !(await fetch(API + "/healthz").catch(() => null))?.ok; tries++) {
    if (tries > 60) throw new Error("The API did not start.");
    await new Promise(done => setTimeout(done, 500));
  }
  const code = await seed();
  start([join(root, "node_modules/vite/bin/vite.js"), "--host", "127.0.0.1", "--port", String(WEB_PORT), "--strictPort"], "apps/employer-web");
  console.log(`\nPractice is ready: ${WEB}\nLogin: see OWNER in tools/practice.mjs\nWindows app: npm run practice:agent, setup code ${code}\nCtrl+C stops everything; the data is made fresh each time.\n`);
}

async function call(path, body, authorization, method = "POST") {
  const response = await fetch(API + path, { method, headers: { "Content-Type": "application/json", ...(authorization ? { authorization } : {}) }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

/** Seeds through the real API, so the made-up data always has the shape the app writes. */
async function seed() {
  const id = () => randomBytes(12).toString("hex"), minute = 60000, day = 1440 * minute, now = Date.now();
  await call("/v1/signup", OWNER);
  const { idToken } = await signIn();
  const boss = "Bearer " + idToken;
  const { schedule } = await call("/v1/settings", undefined, boss, "GET");
  await call("/v1/settings/schedule", { ...schedule, officeStart: "09:30", officeEnd: "18:30", startReminderMinutes: 10 }, boss, "PUT");
  const hire = (fullName, designation, department) => call("/v1/employees", { fullName, designation, department, email: fullName.split(" ")[0].toLowerCase() + "@example.test" }, boss);
  const pair = async (setupCode, name) => {
    const credential = randomBytes(32).toString("base64url");
    const { deviceId } = await call("/v1/device/enroll", { setupCode, installationId: id(), credential, name, agentVersion: "practice", recoversTime: true });
    return `Device ${deviceId}.${credential}`;
  };
  const work = async (device, from, to, idle = []) => {
    const sessionId = id();
    await call("/v1/device/sessions/start", { operationId: id(), sessionId, at: from }, device);
    for (const [at, endedAt] of idle) await call("/v1/device/idle", { operationId: id(), sessionId, idleId: id(), at, endedAt }, device);
    if (to) await call("/v1/device/sessions/stop", { operationId: id(), sessionId, at: to }, device);
    return sessionId;
  };
  const online = [];
  for (const [index, person] of [["Meera Worker", "Designer", "Studio"], ["Rohan Second", "Writer", "Studio"], ["Kabir Away", "Support", "Operations"]].entries()) {
    const { setupCode } = await hire(...person), device = await pair(setupCode, "PRACTICE-PC-" + (index + 1));
    const morning = now - now % day + 4 * 60 * minute; // 09:30 in India
    for (let back = 7; back > 0; back--) {
      const from = morning - back * day + index * 20 * minute;
      if (![0, 6].includes(new Date(from).getUTCDay())) await work(device, from, from + (490 - index * 45) * minute, [[from + 90 * minute, from + (100 + index * 15) * minute]]);
    }
    const from = now - (120 - index * 30) * minute;
    if (index === 0) online.push([device, await work(device, from, null, [[from + 20 * minute, from + 32 * minute]])]);
    if (index === 1) online.push([device, await work(device, from, null, [[now - 5 * minute, null]])]);
    if (index === 2) {
      await work(device, from, now - 10 * minute);
      await call("/v1/device/corrections", { operationId: id(), sessionId: null, startedAt: morning - day, stoppedAt: morning - day + 45 * minute, reason: "Client call away from my desk" }, device);
    }
  }
  const beat = () => Promise.all(online.map(([device, sessionId]) => call("/v1/device/heartbeat", { agentVersion: "practice", timerState: "RUNNING", sessionId, recoversTime: true }, device)))
    .catch(error => console.error("Practice heartbeat:", error.message));
  setInterval(beat, 60000);
  return (await hire("Isha Newcomer", "Intern", "Operations")).setupCode;
}

async function signIn() {
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=practice`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...OWNER, returnSecureToken: true }),
  });
  if (!response.ok) throw new Error("Practice sign-in failed: " + await response.text());
  return response.json();
}

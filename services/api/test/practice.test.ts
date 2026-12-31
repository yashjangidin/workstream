import test from "node:test";
import assert from "node:assert/strict";
test("a run on the emulators never picks up live settings from .env", async () => {
  const names = ["FIREBASE_PROJECT_ID", "GOOGLE_APPLICATION_CREDENTIALS", "FIREBASE_ADMIN_CONFIG"];
  for (const name of names) delete process.env[name];
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:1";
  await import("../src/config.js");
  for (const name of names) assert.equal(process.env[name], undefined);
});

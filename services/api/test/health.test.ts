import test from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "../src/app.js";

test("the service answers with security headers", async t => {
  const app = await buildApp(); t.after(() => app.close());
  assert.deepEqual((await app.inject("/")).json(), { service: "Workstream API", status: "ok", health: "/healthz" });
  const health = await app.inject("/healthz");
  assert.deepEqual(health.json(), { status: "ok" });
  assert.equal(health.headers["x-frame-options"], "DENY");
  assert.equal(health.headers["cache-control"], "no-store");
});
test("the website may save settings from the browser", async t => {
  const app = await buildApp(); t.after(() => app.close());
  const response = await app.inject({ method: "OPTIONS", url: "/v1/settings/schedule", headers: { origin: "http://localhost:5173", "access-control-request-method": "PUT", "access-control-request-headers": "authorization,content-type" } });
  assert.equal(response.statusCode, 204);
  assert.match(String(response.headers["access-control-allow-methods"]), /\bPUT\b/);
});
test("a full office behind one address is not blocked, one runaway computer is", async t => {
  const app = await buildApp(); t.after(() => app.close());
  const ask = async (computer: string) => (await app.inject({ url: "/healthz", headers: { "cf-connecting-ip": "203.0.113.7", authorization: "Device " + computer } })).statusCode;
  for (let person = 0; person < 100; person++) for (let beat = 0; beat < 5; beat++) assert.equal(await ask("pc" + person), 200);
  let last = 200;
  for (let i = 0; i <= 300; i++) last = await ask("runaway");
  assert.equal(last, 429);
  assert.equal(await ask("pc1"), 200);
});

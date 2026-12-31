import test from "node:test";
import assert from "node:assert/strict";
import { defaultSchedule, schedule, scheduleOf } from "../src/schemas.js";

test("timer rules have sensible defaults and limits", () => {
  assert.equal(defaultSchedule.autoStopIdleSeconds, 1800);
  assert.equal(defaultSchedule.idleThresholdSeconds, 300);
  assert.throws(() => schedule.parse({ autoStopIdleSeconds: 30 }));
  assert.throws(() => schedule.parse({ stopTime: "25:00" }));
  assert.equal(schedule.parse({ stopTime: "" }).stopTime, null);
});
test("an old record without the newer rules gets the defaults", () => {
  const rules = scheduleOf({ idleThresholdSeconds: 30, officeStart: null });
  assert.equal(rules.idleThresholdSeconds, 30);
  assert.equal(rules.startReminderMinutes, 0);
  assert.equal(rules.officeStart, null);
});

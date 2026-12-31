import test from "node:test";
import assert from "node:assert/strict";
import { dayBounds, localDate, localMinutes, nextDate, timeBetween, weekday } from "../src/index.js";

test("local days are right with daylight saving and half-hour zones", () => {
  const spring = dayBounds("2026-03-08", "America/New_York"), autumn = dayBounds("2026-11-01", "America/New_York");
  assert.equal(spring.end - spring.start, 23 * 3600000);
  assert.equal(autumn.end - autumn.start, 25 * 3600000);
  assert.equal(new Date(dayBounds("2026-09-10", "Asia/Kolkata").start).toISOString(), "2026-09-09T18:30:00.000Z");
  const night = Date.parse("2026-09-09T20:05:00Z");
  assert.equal(localDate(night, "Asia/Kolkata"), "2026-09-10");
  assert.equal(localMinutes(night, "Asia/Kolkata"), 95);
  assert.equal(nextDate("2026-12-31"), "2027-01-01");
  assert.equal(weekday("2026-12-31"), 4);
});
test("a day is cut at midnight; overlapping sessions and pauses count once; a pause without its session is ignored", () => {
  const sessions = [{ id: "a", startedAt: 1000, stoppedAt: 11000 }, { id: "b", startedAt: 5000, stoppedAt: 15000 }];
  const idle = [{ sessionId: "a", startedAt: 3000, endedAt: 7000 }, { sessionId: "b", startedAt: 6000, endedAt: 9000 }, { sessionId: "missing", startedAt: 0, endedAt: 99999 }];
  assert.deepEqual(timeBetween(sessions, idle, 2000, 12000, 20000), { timerSeconds: 10, idleSeconds: 6, effectiveSeconds: 4 });
});
test("what is still running counts until now", () => {
  assert.deepEqual(timeBetween([{ id: "a", startedAt: 1000 }], [{ sessionId: "a", startedAt: 3000 }], 0, 10000, 6000), { timerSeconds: 5, idleSeconds: 3, effectiveSeconds: 2 });
});

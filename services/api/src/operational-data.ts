import { clockMinutes, dayBounds, localDate, localMinutes, milliseconds, nextDate, timeBetween, weekday, type RecordedIdle, type TimeTotals } from "@workstream/domain";
import { companyOf, recordsBetween, remember, runningSessions } from "./cache.js";
import { db } from "./firebase.js";
import { companyRecords, type StoredRecord } from "./repository.js";
import { scheduleOf, type Schedule } from "./schemas.js";
import { isSilent } from "./sessions.js";

const DAY = 86400000;
export type Employee = StoredRecord & { fullName: string; email: string; status: string; schedule: Schedule };
export type WorkSession = StoredRecord & { employeeId: string; deviceId: string; startedAt: number; stoppedAt: number | null; status: string };
export type DaySummary = TimeTotals & { date: string; requiredSeconds: number; firstStart: number | null; lastStop: number | null; late: boolean };

/** Everything needed to work out any day from `from` to `to`. One reading serves all screens, reports and emails. */
export async function loadRange(companyId: string, from: string, to: string) {
  const company = await companyOf(companyId), now = Date.now(), today = localDate(now, company.timezone);
  // shortcut: a finished session longer than two days is missed at its later end; the auto-stop makes that unrealistic.
  const start = dayBounds(from, company.timezone).start - 2 * DAY, end = dayBounds(to, company.timezone).end, midnight = dayBounds(today, company.timezone).start;
  // Finished days are remembered apart from today, so only today is read again when someone starts or stops.
  const between = async (collection: string) => (start < midnight && midnight < end
    ? await Promise.all([recordsBetween(collection, companyId, start, midnight), recordsBetween(collection, companyId, midnight, end)])
    : [await recordsBetween(collection, companyId, start, end)]).flat();
  const [staff, devices, adjustments, sessionsInRange, running, idle] = await Promise.all([
    remember(companyId, "employees", 10, () => companyRecords("employees", companyId)), companyRecords("devices", companyId),
    remember(companyId, "adjustments", 60, () => companyRecords("time_adjustments", companyId)),
    between("work_sessions"), runningSessions(companyId), between("idle_intervals"),
  ]);
  const deviceById = new Map(devices.map(device => [device.id, device])), correctionOf = new Map(adjustments.map(item => [item.sessionId, item]));
  const recorded = [...new Map([...sessionsInRange, ...running].map(session => [session.id, session])).values()] as WorkSession[];
  const sessions: WorkSession[] = recorded.map(session => {
    const correction = correctionOf.get(session.id);
    if (correction) return { ...session, startedAt: correction.startedAt, stoppedAt: correction.stoppedAt, corrected: true };
    const device = deviceById.get(session.deviceId);
    if (session.status !== "ACTIVE" || !isSilent(device, now)) return session;
    // A silent PC proves no work after its last sign. Looking must not end its session: it may only be offline.
    return { ...session, status: "SILENT", stoppedAt: Math.max(session.startedAt, milliseconds(device?.lastHeartbeatAt) || 0) };
  });
  // Added time has no session. A correction of a session outside this range must not appear twice either.
  for (const item of adjustments) if (!item.sessionId) sessions.push({ ...item, id: item.id, deviceId: "", status: "COMPLETED", corrected: true } as unknown as WorkSession);
  const of = <T extends StoredRecord>(rows: T[], employeeId: string) => rows.filter(row => row.employeeId === employeeId);
  return {
    company, now, today, sessions, idle: idle as (StoredRecord & RecordedIdle)[], of,
    employees: staff.map(person => ({ ...person, schedule: scheduleOf(person) }) as Employee),
    devices: devices.sort((a, b) => milliseconds(b.lastHeartbeatAt) - milliseconds(a.lastHeartbeatAt)),
  };
}
export type Range = Awaited<ReturnType<typeof loadRange>>;

export function daySummary(range: Range, person: Employee, date: string): DaySummary {
  const { timezone } = range.company, { start, end } = dayBounds(date, timezone), { schedule } = person;
  const own = range.of(range.sessions, person.id).filter(s => s.startedAt < end && (s.stoppedAt ?? range.now) > start);
  const starts = own.filter(s => s.startedAt >= start).map(s => s.startedAt), stops = own.map(s => Math.min(end, s.stoppedAt ?? range.now));
  const employed = localDate(milliseconds(person.createdAt) || 0, timezone) <= date && person.status === "ACTIVE" && date <= range.today;
  const firstStart = starts.length ? Math.min(...starts) : null;
  return {
    date, ...timeBetween(own, range.of(range.idle, person.id), start, end, range.now),
    requiredSeconds: employed && schedule.workdays.includes(weekday(date)) ? schedule.requiredDailySeconds : 0,
    firstStart, lastStop: stops.length ? Math.max(...stops) : null,
    late: Boolean(firstStart && schedule.officeStart && schedule.workdays.includes(weekday(date)) && localMinutes(firstStart, timezone) > clockMinutes(schedule.officeStart) + schedule.lateStartDelaySeconds / 60),
  };
}

export const datesBetween = (from: string, to: string) => { const dates = []; for (let date = from; date <= to; date = nextDate(date)) dates.push(date); return dates; };
export const total = (days: DaySummary[], key: "timerSeconds" | "idleSeconds" | "effectiveSeconds" | "requiredSeconds") => days.reduce((sum, day) => sum + day[key], 0);

export type LiveStatus = "WORKING" | "IDLE" | "NO_CONNECTION" | "OFF" | "NOT_CONNECTED";
export function liveStatus(range: Range, person: Employee) {
  const own = range.of(range.sessions, person.id), devices = range.of(range.devices, person.id).filter(device => device.status !== "REVOKED");
  const active = own.find(s => s.status === "ACTIVE"), silent = own.find(s => s.status === "SILENT");
  const device = devices.find(item => item.id === (active ?? silent)?.deviceId) ?? devices[0];
  const pause = active && range.of(range.idle, person.id).find(item => item.sessionId === active.id && !item.endedAt);
  const status: LiveStatus = active ? pause ? "IDLE" : "WORKING" : silent ? "NO_CONNECTION" : device ? "OFF" : "NOT_CONNECTED";
  return { liveStatus: status, since: (pause ? milliseconds(pause.startedAt) : active?.startedAt) ?? null, lastSeenAt: milliseconds(device?.lastHeartbeatAt) || null };
}
export const deviceSummary = (device: StoredRecord) => ({ id: device.id, name: device.name, agentVersion: device.agentVersion, lastSeenAt: milliseconds(device.lastHeartbeatAt) || null, online: !isSilent(device) });

/** Requests waiting for an answer. */
export const pendingCorrections = (companyId: string) => remember(companyId, "corrections", 10, async () => {
  const page = await db.collection("time_corrections").where("companyId", "==", companyId).where("status", "==", "PENDING").get();
  return page.docs.map(doc => ({ ...doc.data(), id: doc.id }) as StoredRecord).sort((a, b) => b.createdAt - a.createdAt);
});

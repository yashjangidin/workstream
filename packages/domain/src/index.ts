/** All time arithmetic lives here, without a database, so every number on every screen has one source. */
export interface Interval { startedAt: number; endedAt: number }
export interface TimeTotals { timerSeconds: number; idleSeconds: number; effectiveSeconds: number }

/** Old records hold numbers, dates or Firestore timestamps. */
export const milliseconds = (value: unknown): number => {
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return Date.parse(value);
  if (value && typeof value === "object" && "toMillis" in value) return (value as { toMillis(): number }).toMillis();
  return NaN;
};

const formats = new Map<string, Intl.DateTimeFormat>(); // making one is slow
function parts(at: number, timezone: string) {
  let format = formats.get(timezone);
  if (!format) formats.set(timezone, format = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
  return Object.fromEntries(format.formatToParts(at).map(part => [part.type, part.value]));
}
export function localDate(at: number, timezone: string) { const p = parts(at, timezone); return `${p.year}-${p.month}-${p.day}`; }
/** Minutes since local midnight. */
export function localMinutes(at: number, timezone: string) { const p = parts(at, timezone); return Number(p.hour) * 60 + Number(p.minute); }
export const clockMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
export const nextDate = (date: string, days = 1) => new Date(Date.parse(date + "T12:00:00Z") + days * 86400000).toISOString().slice(0, 10);
/** 0 = Sunday. */
export const weekday = (date: string) => new Date(date + "T12:00:00Z").getUTCDay();

/** Local midnight to local midnight, found by comparing dates, so daylight saving and half-hour zones are right. */
export function dayBounds(date: string, timezone: string) {
  const midnight = (day: string) => {
    let low = Date.parse(day + "T00:00:00Z") - 36 * 3600000, high = low + 72 * 3600000;
    while (high - low > 1) { const middle = Math.floor((low + high) / 2); if (localDate(middle, timezone) < day) low = middle; else high = middle; }
    return high;
  };
  return { start: midnight(date), end: midnight(nextDate(date)) };
}

/** Length of the union: overlapping pieces count once. */
function covered(items: Interval[]) {
  let total = 0, until = -Infinity;
  for (const { startedAt, endedAt } of [...items].sort((a, b) => a.startedAt - b.startedAt)) {
    total += Math.max(0, endedAt - Math.max(until, startedAt));
    until = Math.max(until, endedAt);
  }
  return Math.floor(total / 1000);
}

export type RecordedSession = { id: string; startedAt: unknown; stoppedAt?: unknown };
export type RecordedIdle = { sessionId: string; startedAt: unknown; endedAt?: unknown };
/** Timer, idle and effective time between start and end. Something still running counts until now. */
export function timeBetween(sessions: RecordedSession[], idle: RecordedIdle[], start: number, end: number, now: number): TimeTotals {
  const work: Interval[] = [], rest: Interval[] = [];
  for (const session of sessions) {
    const from = Math.max(start, milliseconds(session.startedAt));
    const to = Math.min(end, now, session.stoppedAt ? milliseconds(session.stoppedAt) : now);
    if (!(to > from)) continue;
    work.push({ startedAt: from, endedAt: to });
    for (const pause of idle) {
      if (pause.sessionId !== session.id) continue;
      const a = Math.max(from, milliseconds(pause.startedAt)), b = Math.min(to, pause.endedAt ? milliseconds(pause.endedAt) : to);
      if (b > a) rest.push({ startedAt: a, endedAt: b });
    }
  }
  const timerSeconds = covered(work), idleSeconds = Math.min(timerSeconds, covered(rest));
  return { timerSeconds, idleSeconds, effectiveSeconds: timerSeconds - idleSeconds };
}

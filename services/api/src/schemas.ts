import { z } from "zod";

export const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
export const timezone = z.string().max(64).refine(value => { try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; } }, "Choose a valid time zone.");
export const dateInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Write a time like 09:30.");
const optionalClock = z.union([z.literal("").transform(() => null), clock]).nullable().default(null);

/** Every rule of the timer. A company has one set; an employee can have their own. */
export const schedule = z.object({
  requiredDailySeconds: z.number().int().min(60).max(86400).default(28800),
  workdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).transform(days => [...new Set(days)].sort()).default([1, 2, 3, 4, 5]),
  idleThresholdSeconds: z.number().int().min(30).max(7200).default(300),
  autoStopIdleSeconds: z.number().int().min(60).max(86400).default(1800),
  stopTime: optionalClock,
  officeStart: optionalClock,
  officeEnd: optionalClock,
  lateStartDelaySeconds: z.number().int().min(0).max(43200).default(900),
  startReminderMinutes: z.number().int().min(0).max(240).default(0),
});
export type Schedule = z.infer<typeof schedule>;
export const defaultSchedule = schedule.parse({});
export const scheduleOf = (record: Record<string, unknown> | undefined): Schedule =>
  Object.fromEntries(Object.entries(defaultSchedule).map(([key, fallback]) => [key, record?.[key] ?? fallback])) as Schedule;

const optionalText = (length: number) => z.string().trim().max(length).default("");
export const email = z.string().trim().toLowerCase().email().max(254).refine(value => !value.includes("/"));
export const employeeInput = z.object({
  fullName: z.string().trim().min(2).max(120), email,
  phone: optionalText(40), designation: optionalText(120), department: optionalText(120), employeeCode: optionalText(80),
  /** null = follow the company settings. */
  schedule: schedule.nullable().default(null),
});

export const reportSettings = z.object({
  dailyOwner: z.boolean().default(false), dailyStaff: z.boolean().default(false), dailyTime: clock.default("09:00"),
  weeklyOwner: z.boolean().default(false), weeklyStaff: z.boolean().default(false), weeklyDay: z.number().int().min(0).max(6).default(1), weeklyTime: clock.default("09:00"),
  /** Empty = the owner's sign-in email. */
  email: z.union([z.literal(""), email]).default(""),
});

export const hours = (seconds: number) => `${Math.floor(seconds / 3600)}h ${String(Math.floor(seconds % 3600 / 60)).padStart(2, "0")}m`;
export const clock = (at: number, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(at);
export const dateIn = (at: number, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
const noon = (date: string) => Date.parse(date + "T12:00:00Z");
export const addDays = (date: string, days: number) => new Date(noon(date) + days * 86400000).toISOString().slice(0, 10);
export const weekday = (date: string) => new Date(noon(date)).getUTCDay();
export const day = (date: string, options: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" }) => new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(noon(date));
export const moment = (at: number, timeZone: string) => `${day(dateIn(at, timeZone), { day: "numeric", month: "short" })}, ${clock(at, timeZone)}`;
export function ago(at: number | null) {
  if (!at) return "never";
  const minutes = Math.floor((Date.now() - at) / 60000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / 1440)} days ago`;
}
export const plural = (count: number, one: string, many = one + "s") => `${count} ${count === 1 ? one : many}`;
export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

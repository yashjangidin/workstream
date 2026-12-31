import { useCallback, useEffect, useRef, useState } from "react";
import { firebaseAuth } from "./firebase";

const API = import.meta.env.VITE_API_URL ?? "http://127.0.0.1:8080";
// Straight to the file: the free server sleeps and would keep an employee waiting up to a minute.
export const DOWNLOAD_URL = "https://github.com/yashjangidin/workstream/releases/latest/download/WorkstreamSetup.exe";

export class ApiError extends Error { constructor(message: string, public status: number, public code?: string) { super(message); } }

export async function request<T>(path: string, method = "GET", body?: unknown, signedIn = true): Promise<T> {
  const token = signedIn ? await firebaseAuth.currentUser?.getIdToken() : undefined;
  let response: Response;
  try {
    // A free server that slept needs about a minute to wake up.
    response = await fetch(API + path, { method, signal: AbortSignal.timeout(90000), headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch { throw new ApiError(navigator.onLine ? "The server did not answer. Please try again." : "You are offline. Check your internet connection.", 0); }
  if (response.status === 204) return undefined as T;
  const answer = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(answer?.message ?? "Something went wrong. Please try again.", response.status, answer?.code);
  return answer;
}

const last = new Map<string, unknown>(); // shown at once when a page is opened again, while the new data loads
export const forgetAll = () => last.clear();
/** Loads a page's data and, with `every` seconds, keeps it fresh while the page is in view. */
export function useLoad<T>(path: string, every = 0) {
  const [state, setState] = useState<{ path: string; data?: T; error: string }>({ path, data: last.get(path) as T, error: "" });
  const current = useRef(path);
  current.current = path;
  const reload = useCallback(async () => {
    try { const data = await request<T>(path); last.set(path, data); if (current.current === path) setState({ path, data, error: "" }); }
    catch (error) { if (current.current === path) setState(old => ({ path, data: old.path === path ? old.data : last.get(path) as T, error: (error as Error).message })); }
  }, [path]);
  useEffect(() => {
    void reload();
    if (!every) return;
    const refresh = () => { if (document.visibilityState === "visible") void reload(); };
    const timer = setInterval(refresh, every * 1000);
    document.addEventListener("visibilitychange", refresh);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [reload, every]);
  return state.path === path ? { ...state, reload } : { path, data: last.get(path) as T | undefined, error: "", reload };
}

export type Schedule = { requiredDailySeconds: number; workdays: number[]; idleThresholdSeconds: number; autoStopIdleSeconds: number; stopTime: string | null; officeStart: string | null; officeEnd: string | null; lateStartDelaySeconds: number; startReminderMinutes: number };
export type Day = { date: string; timerSeconds: number; idleSeconds: number; effectiveSeconds: number; requiredSeconds: number; firstStart: number | null; lastStop: number | null; late: boolean };
export type Status = "WORKING" | "IDLE" | "NO_CONNECTION" | "OFF" | "NOT_CONNECTED";
export type Person = { id: string; fullName: string; email: string; phone?: string; designation?: string; department?: string; employeeCode?: string; status: string; customSchedule?: boolean; schedule: Schedule; liveStatus: Status; since: number | null; lastSeenAt: number | null };
export type Overview = { company: { name: string; timezone: string }; date: string; generatedAt: number; pendingCorrections: number; employees: (Person & { today: Day })[]; week: { date: string; effectiveSeconds: number; idleSeconds: number; requiredSeconds: number }[] };
export type Session = { id: string; startedAt: number; stoppedAt: number | null; status: string; closedBy: string | null; corrected: boolean; timerSeconds: number; idleSeconds: number; effectiveSeconds: number; idle: { startedAt: number; endedAt: number | null }[] };
export type PersonDay = { employee: Person; day: Day; sessions: Session[]; date: string; timezone: string; devices: { id: string; name: string; agentVersion: string; lastSeenAt: number | null; online: boolean }[] };
export type ReportPerson = Omit<Day, "date" | "firstStart" | "lastStop" | "late"> & { id: string; fullName: string; email: string; department?: string; designation?: string; employeeCode?: string; left: boolean; days: Day[]; daysWorked: number; daysLate: number };
export type Report = { from: string; to: string; timezone: string; people: ReportPerson[] };
export type Correction = { id: string; employeeId: string; employeeName: string; sessionId: string | null; requested: { startedAt: number; stoppedAt: number }; original: { startedAt: number; stoppedAt: number } | null; reason: string; status: "PENDING" | "APPROVED" | "REJECTED"; reviewReason?: string; createdAt: number; reviewedAt?: number };
export type ReportSettings = { dailyOwner: boolean; dailyStaff: boolean; dailyTime: string; weeklyOwner: boolean; weeklyStaff: boolean; weeklyDay: number; weeklyTime: string; email: string };
export type Settings = { company: { name: string; timezone: string }; schedule: Schedule; reports: ReportSettings; emailConfigured: boolean };

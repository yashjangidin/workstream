import { db } from "./firebase.js";
import type { StoredRecord } from "./repository.js";

// The free database plan allows 50,000 reads a day. An open dashboard asks for the same records every
// minute, so they stay in memory until one of them changes.
// shortcut: correct for one server process, which is what the free host gives; use a shared cache before running two.
type Entry = { value: Promise<unknown>; until: number; to?: number };
const companies = new Map<string, Map<string, Entry>>();

export function remember<T>(companyId: string, key: string, minutes: number, load: () => Promise<T>, to?: number): Promise<T> {
  let entries = companies.get(companyId);
  if (!entries) companies.set(companyId, entries = new Map());
  const now = Date.now(), known = entries.get(key);
  if (known && known.until > now) return known.value as Promise<T>;
  for (const [name, entry] of entries) if (entry.until <= now) entries.delete(name);
  const value = load();
  entries.set(key, { value, until: now + minutes * 60000, to });
  value.catch(() => entries.delete(key));
  return value;
}

/** Call after every write. `since` = work time changed from that moment on; without it, anything may have. */
export function changed(companyId: string, since?: number) {
  const entries = companies.get(companyId);
  if (since === undefined) entries?.clear();
  else for (const [name, entry] of entries ?? []) if (name === "running" || (entry.to ?? 0) > since) entries!.delete(name);
}

/** Records whose startedAt falls in [from, to). Needs the companyId + startedAt index. */
export const recordsBetween = (collection: string, companyId: string, from: number, to: number): Promise<StoredRecord[]> =>
  remember(companyId, `${collection}:${from}:${to}`, 10, async () => {
    const page = await db.collection(collection).where("companyId", "==", companyId).where("startedAt", ">=", from).where("startedAt", "<", to).get();
    return page.docs.map(doc => ({ ...doc.data(), id: doc.id }));
  }, to);

export type Company = { id: string; name: string; timezone: string; ownerUserId: string };
export const companyOf = (companyId: string): Promise<Company> => remember(companyId, "company", 10, async () => {
  const data = (await db.collection("companies").doc(companyId).get()).data();
  return { id: companyId, name: data?.name ?? "", timezone: data?.timezone || "UTC", ownerUserId: data?.ownerUserId ?? "" };
});

export const runningSessions = (companyId: string): Promise<StoredRecord[]> => remember(companyId, "running", 10, async () => {
  const page = await db.collection("work_sessions").where("companyId", "==", companyId).where("status", "==", "ACTIVE").get();
  return page.docs.map(doc => ({ ...doc.data(), id: doc.id }));
});

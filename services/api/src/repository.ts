import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { DocumentData } from "firebase-admin/firestore";
import { db } from "./firebase.js";

export interface StoredRecord extends DocumentData { id: string }

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export const newCode = () => "WS-" + randomBytes(12).toString("hex").toUpperCase().match(/.{1,4}/g)!.join("-");
export const hashSecret = (plain: string) => { const salt = randomBytes(32).toString("base64url"); return salt + ":" + scryptSync(plain, salt, 32).toString("base64url"); };
export function verifySecret(plain: string, stored: string) {
  const [salt, encoded] = stored.split(":");
  if (!salt || !encoded) return false;
  const expected = Buffer.from(encoded, "base64url");
  return expected.length === 32 && timingSafeEqual(scryptSync(plain, salt, 32), expected);
}

export function fail(statusCode: number, message: string, code?: string): never { throw Object.assign(new Error(message), { statusCode, publicCode: code }); }

/** Makes a record safe for a browser: plain dates and no secrets. */
export function clean(value: unknown): unknown {
  if (value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === "object" && "toMillis" in value) return (value as { toMillis(): number }).toMillis();
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => !/hash|credential|encrypted|secret|token|codekey/i.test(key)).map(([key, item]) => [key, clean(item)]));
  return value;
}

/** One record, only if it belongs to this company. */
export async function owned(collection: string, key: string, companyId: string) {
  const ref = db.collection(collection).doc(key), data = (await ref.get()).data();
  if (!data || data.companyId !== companyId || data.status === "DELETED") fail(404, "Record not found.");
  return { ref, data, id: key };
}

export async function companyRecords(collection: string, companyId: string): Promise<StoredRecord[]> {
  const rows: StoredRecord[] = [];
  for (let cursor: string | undefined; ;) {
    let query = db.collection(collection).where("companyId", "==", companyId).orderBy("__name__").limit(500);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    rows.push(...page.docs.map(doc => ({ ...doc.data(), id: doc.id })));
    if (page.size < 500) return rows;
    cursor = page.docs.at(-1)!.id;
  }
}

/** What an employer or the system changed, shown to the employer under Settings, History. */
export const auditRecord = (companyId: string, actorUserId: string, action: string, targetId: string, details: Record<string, unknown> = {}) =>
  ({ companyId, actorUserId, action, targetId, ...clean(details) as object, createdAt: Date.now() });

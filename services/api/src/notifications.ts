import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { DocumentReference } from "firebase-admin/firestore";
import { db } from "./firebase.js";

function encryptionKey() { const key = Buffer.from(process.env.NOTIFICATION_ENCRYPTION_KEY ?? "", "base64"); return key.length === 32 ? key : null; }
export const emailConfigured = () => Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM && encryptionKey());

export function encrypt(value: string) {
  const key = encryptionKey();
  if (!key) return null;
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([iv, cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
}
export function decrypt(value: string) {
  const key = encryptionKey();
  if (!key) throw new Error("NOTIFICATION_ENCRYPTION_KEY is not set.");
  const raw = Buffer.from(value, "base64"), decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(-16));
  return Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()]).toString("utf8");
}

type Message = { recipient: string; subject: string; text: string };
/** An email waiting to go out. The text is stored encrypted. */
export const emailRecord = (companyId: string, message: Message, details: object = {}) => ({
  ...details, companyId, encryptedBody: encrypt(JSON.stringify(message)), status: emailConfigured() ? "PENDING" : "NOT_CONFIGURED", attempts: 0, nextAttemptAt: Date.now(), createdAt: Date.now(),
});

async function send(message: Message, key: string) {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST", signal: AbortSignal.timeout(15000),
    headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [message.recipient], subject: message.subject, text: message.text }),
  });
  if (!response.ok) throw new Error("Resend answered " + response.status);
}

/** Sends one email. The lease keeps two runs from sending it twice. Returns its status. */
export async function deliver(ref: DocumentReference): Promise<string> {
  const lease = randomBytes(16).toString("hex"), now = Date.now();
  const job = await db.runTransaction(async tx => {
    const data = (await tx.get(ref)).data();
    if (!data || !["PENDING", "RETRY", "SENDING"].includes(data.status) || data.nextAttemptAt > now || data.leaseUntil > now || !emailConfigured()) return null;
    tx.update(ref, { status: "SENDING", lease, leaseUntil: now + 60000 });
    return data;
  });
  if (!job) return (await ref.get()).data()?.status ?? "NOT_CONFIGURED";
  let result: { status: string } & Record<string, unknown>;
  try { await send(JSON.parse(decrypt(job.encryptedBody)), ref.id); result = { status: "DELIVERED", deliveredAt: Date.now(), encryptedBody: null }; }
  catch (error) {
    const attempts = Number(job.attempts ?? 0) + 1;
    result = { status: attempts >= 5 ? "FAILED" : "RETRY", attempts, nextAttemptAt: Date.now() + Math.min(3600000, 30000 * 2 ** attempts), lastError: String((error as Error).message).slice(0, 200) };
  }
  await db.runTransaction(async tx => { if ((await tx.get(ref)).data()?.lease === lease) tx.update(ref, { ...result, leaseUntil: 0 }); });
  return result.status;
}

export async function deliverWaiting(companyId: string) {
  const waiting = await db.collection("notification_jobs").where("companyId", "==", companyId).where("status", "in", ["PENDING", "RETRY", "SENDING"]).get();
  for (const doc of waiting.docs) await deliver(doc.ref);
}

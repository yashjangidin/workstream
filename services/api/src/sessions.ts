import { FieldValue, type DocumentSnapshot, type QuerySnapshot, type Transaction } from "firebase-admin/firestore";
import { milliseconds, timeBetween, type RecordedIdle } from "@workstream/domain";
import { changed } from "./cache.js";
import { config } from "./config.js";
import { db } from "./firebase.js";
import { digest } from "./repository.js";

export const sessionRef = (sessionId: string) => db.collection("work_sessions").doc(sessionId);
export const idleQuery = (sessionId: string) => db.collection("idle_intervals").where("sessionId", "==", sessionId);
const gapRef = (sessionId: string) => db.collection("idle_intervals").doc(digest("stale-idle:" + sessionId));

export const isSilent = (device: Record<string, unknown> | undefined, now = Date.now()) =>
  !device || device.status === "REVOKED" || !(now - milliseconds(device.lastHeartbeatAt) <= config.OFFLINE_TIMEOUT * 1000);

/** Closed by the server because the PC was silent. If the PC was only offline, its own record replaces this end. */
export const isProvisional = (closedBy: unknown) => closedBy === "STALE_HEARTBEAT_AUTO_STOP" || closedBy === "REPLACED_BY_OTHER_DEVICE";

function save(tx: Transaction, session: DocumentSnapshot, idle: RecordedIdle[], stoppedAt: number, closedBy: string) {
  const startedAt = Number(session.data()!.startedAt);
  tx.update(session.ref, { stoppedAt, status: "COMPLETED", closedBy, updatedAt: Date.now(), ...timeBetween([{ id: session.id, startedAt, stoppedAt }], idle, startedAt, stoppedAt, stoppedAt) });
}

/** The PC reported the real end. Every read of the transaction must come before this. */
export function endSession(tx: Transaction, session: DocumentSnapshot, idle: QuerySnapshot, at: number, closedBy: string) {
  const stoppedAt = Math.max(at, Number(session.data()!.startedAt)), rows: RecordedIdle[] = [];
  for (const doc of idle.docs) {
    const data = doc.data();
    if (doc.id === gapRef(session.id).id) { tx.delete(doc.ref); continue; }
    if (!data.endedAt || data.closedBy) { data.endedAt = stoppedAt; tx.update(doc.ref, { endedAt: stoppedAt, closedBy: FieldValue.delete() }); }
    rows.push(data as RecordedIdle);
  }
  save(tx, session, rows, stoppedAt, closedBy);
}

/** The PC was only offline and its timer is still running. */
export function reopenSession(tx: Transaction, session: DocumentSnapshot, idle: QuerySnapshot) {
  for (const doc of idle.docs) {
    if (doc.id === gapRef(session.id).id) tx.delete(doc.ref);
    else if (doc.data().closedBy) tx.update(doc.ref, { endedAt: null, closedBy: FieldValue.delete() });
  }
  tx.update(session.ref, { status: "ACTIVE", stoppedAt: null, closedBy: FieldValue.delete(), updatedAt: Date.now() });
}

/** Ends a session its PC never finished. Time after the last sign of life counts as idle, never as work. */
export async function closeSilentSession(sessionId: string, secondsAfterLastSign: number, closedBy: string) {
  const closed = await db.runTransaction(async tx => {
    const session = await tx.get(sessionRef(sessionId)), data = session.data();
    if (!data || data.status !== "ACTIVE") return null;
    const deviceRef = db.collection("devices").doc(data.deviceId), employeeRef = db.collection("employees").doc(data.employeeId);
    const [device, employee, idle] = await Promise.all([tx.get(deviceRef), tx.get(employeeRef), tx.get(idleQuery(sessionId))]);
    const lastSign = Math.max(Number(data.startedAt), milliseconds(device.data()?.lastHeartbeatAt) || 0), stoppedAt = lastSign + secondsAfterLastSign * 1000;
    const rows = idle.docs.map(doc => ({ ...doc.data(), endedAt: doc.data().endedAt ?? stoppedAt }) as RecordedIdle);
    for (const doc of idle.docs) if (!doc.data().endedAt) tx.update(doc.ref, { endedAt: stoppedAt, closedBy });
    if (stoppedAt > lastSign && idle.docs.every(doc => doc.data().endedAt)) {
      const gap = { companyId: data.companyId, employeeId: data.employeeId, deviceId: data.deviceId, sessionId, startedAt: lastSign, endedAt: stoppedAt, closedBy };
      tx.set(gapRef(sessionId), gap);
      rows.push(gap);
    }
    save(tx, session, rows, stoppedAt, closedBy);
    if (employee.data()?.activeSessionId === sessionId) tx.update(employeeRef, { activeSessionId: null });
    if (device.exists) tx.update(deviceRef, { timerState: "STOPPED" });
    return data;
  });
  if (closed) changed(closed.companyId, Number(closed.startedAt));
}

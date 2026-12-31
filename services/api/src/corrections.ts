import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { changed, companyOf } from "./cache.js";
import { requireDevice } from "./device-api.js";
import { db } from "./firebase.js";
import { auditRecord, clean, digest, fail, owned } from "./repository.js";
import { id } from "./schemas.js";
import { requireEmployer } from "./security.js";

const list = async (field: "companyId" | "employeeId", value: string) =>
  (await db.collection("time_corrections").where(field, "==", value).get()).docs.map(doc => ({ ...doc.data(), id: doc.id }) as Record<string, any>).sort((a, b) => b.createdAt - a.createdAt);

export async function correctionRoutes(app: FastifyInstance) {
  app.post("/v1/device/corrections", async request => {
    const d = await requireDevice(request);
    const body = z.object({ operationId: id, sessionId: id.nullable(), startedAt: z.number().int().positive(), stoppedAt: z.number().int().positive(), reason: z.string().trim().min(3).max(2000) }).parse(request.body);
    if (body.stoppedAt <= body.startedAt || body.stoppedAt > Date.now() + 60000 || body.stoppedAt - body.startedAt > 86400000) fail(400, "Choose a past time of 24 hours or less.");
    const ref = db.collection("time_corrections").doc(body.operationId), requestHash = digest(JSON.stringify(body));
    await db.runTransaction(async tx => {
      const known = (await tx.get(ref)).data(), session = body.sessionId ? (await tx.get(db.collection("work_sessions").doc(body.sessionId))).data() : null;
      if (known) { if (known.deviceId !== d.deviceId || known.requestHash !== requestHash) fail(409, "Correction ID conflict."); return; }
      if (body.sessionId && session?.employeeId !== d.employeeId) fail(404, "Session not found.");
      if (session?.status === "ACTIVE") fail(409, "Stop the timer before you correct this session.");
      tx.create(ref, { companyId: d.companyId, employeeId: d.employeeId, deviceId: d.deviceId, sessionId: body.sessionId, requested: { startedAt: body.startedAt, stoppedAt: body.stoppedAt }, original: session ? { startedAt: session.startedAt, stoppedAt: session.stoppedAt } : null, reason: body.reason, status: "PENDING", requestHash, createdAt: Date.now() });
    });
    changed(d.companyId);
    return { requested: true };
  });
  app.get("/v1/device/corrections", async request => {
    const d = await requireDevice(request);
    return { corrections: (await list("employeeId", d.employeeId)).slice(0, 10).map(c => ({ startedAt: c.requested.startedAt, stoppedAt: c.requested.stoppedAt, status: c.status, answer: c.reviewReason ?? "" })) };
  });

  app.get("/v1/corrections", async request => {
    const { companyId } = await requireEmployer(request), names = new Map((await db.collection("employees").where("companyId", "==", companyId).select("fullName").get()).docs.map(doc => [doc.id, doc.data().fullName]));
    return clean({ timezone: (await companyOf(companyId)).timezone, corrections: (await list("companyId", companyId)).slice(0, 200).map(c => ({ ...c, employeeName: names.get(c.employeeId) ?? "Former employee" })) });
  });
  app.post("/v1/corrections/:id/review", async request => {
    const { uid, companyId } = await requireEmployer(request), record = await owned("time_corrections", id.parse((request.params as { id: string }).id), companyId);
    const body = z.object({ decision: z.enum(["APPROVED", "REJECTED"]), reason: z.string().trim().max(2000).default("") }).refine(b => b.decision === "APPROVED" || b.reason.length >= 3, { path: ["reason"], message: "Write a reason." }).parse(request.body);
    await db.runTransaction(async tx => {
      const correction = (await tx.get(record.ref)).data()!, target = db.collection("time_adjustments").doc(correction.sessionId ?? record.id), previous = (await tx.get(target)).data();
      if (correction.status !== "PENDING") { if (correction.status === body.decision) return; fail(409, "This request was already answered."); }
      tx.update(record.ref, { status: body.decision, reviewer: uid, reviewReason: body.reason, reviewedAt: Date.now() });
      if (body.decision === "APPROVED") tx.set(target, { companyId, employeeId: correction.employeeId, sessionId: correction.sessionId, correctionId: record.id, ...correction.requested, reviewedAt: Date.now() });
      tx.create(db.collection("audit_logs").doc(), auditRecord(companyId, uid, "CORRECTION_" + body.decision, correction.employeeId, { previousAdjustment: previous ?? null, requested: correction.requested, reason: body.reason }));
    });
    changed(companyId);
    return { reviewed: true };
  });
}

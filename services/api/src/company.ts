import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { localDate, nextDate } from "@workstream/domain";
import { changed, companyOf } from "./cache.js";
import { companySchedule } from "./employees.js";
import { auth, db } from "./firebase.js";
import { emailConfigured } from "./notifications.js";
import { datesBetween, daySummary, liveStatus, loadRange, pendingCorrections, total } from "./operational-data.js";
import { auditRecord, clean, companyRecords, fail } from "./repository.js";
import { dateInput, reportSettings, schedule, scheduleOf, timezone, type Schedule } from "./schemas.js";
import { forgetMember, requireEmployer } from "./security.js";

export const reportSettingsOf = async (companyId: string) => reportSettings.parse((await db.collection("companies").doc(companyId).collection("settings").doc("reports").get()).data() ?? {});

// Everything that belongs to one company. The first four are left from features that no longer exist.
const COLLECTIONS = ["activity_events", "screenshots", "monitoring_rules", "alerts", "invitations", "notification_channels", "idle_intervals", "work_sessions", "time_adjustments", "time_corrections", "report_runs", "notification_jobs", "audit_logs", "devices", "setup_codes", "email_claims", "employees"];
const PRIVATE = ["setup_codes", "notification_jobs", "invitations", "email_claims", "notification_channels", "report_runs"];

async function deleteAll(collection: string, companyId: string) {
  for (;;) {
    const page = await db.collection(collection).where("companyId", "==", companyId).limit(400).get();
    if (page.empty) return;
    const batch = db.batch();
    for (const doc of page.docs) batch.delete(doc.ref);
    await batch.commit();
  }
}

export async function companyRoutes(app: FastifyInstance) {
  app.get("/v1/app/overview", async request => {
    const { companyId } = await requireEmployer(request), { timezone: zone } = await companyOf(companyId);
    const today = localDate(Date.now(), zone), range = await loadRange(companyId, nextDate(today, -6), today), dates = datesBetween(nextDate(today, -6), today);
    const employees = range.employees.filter(person => person.status === "ACTIVE").map(person => ({ ...person, ...liveStatus(range, person), today: daySummary(range, person, today) }));
    const week = dates.map(date => { const days = range.employees.map(person => daySummary(range, person, date)); return { date, effectiveSeconds: total(days, "effectiveSeconds"), idleSeconds: total(days, "idleSeconds"), requiredSeconds: total(days, "requiredSeconds") }; });
    return clean({ company: range.company, date: today, generatedAt: range.now, employees, week, pendingCorrections: (await pendingCorrections(companyId)).length });
  });

  app.get("/v1/reports", async request => {
    const { companyId } = await requireEmployer(request), { timezone: zone } = await companyOf(companyId);
    const { from, to } = z.object({ from: dateInput, to: dateInput }).refine(q => q.from <= q.to && q.to <= nextDate(q.from, 30), "Choose 31 days or less.").parse(request.query);
    const range = await loadRange(companyId, from, to), dates = datesBetween(from, to);
    const people = range.employees.map(person => {
      const days = dates.map(date => daySummary(range, person, date));
      return {
        id: person.id, fullName: person.fullName, email: person.email, department: person.department, designation: person.designation, employeeCode: person.employeeCode, left: person.status !== "ACTIVE", days,
        timerSeconds: total(days, "timerSeconds"), idleSeconds: total(days, "idleSeconds"), effectiveSeconds: total(days, "effectiveSeconds"), requiredSeconds: total(days, "requiredSeconds"),
        daysWorked: days.filter(day => day.timerSeconds > 0).length, daysLate: days.filter(day => day.late).length,
      };
    }).filter(person => !person.left || person.timerSeconds > 0);
    return clean({ from, to, timezone: zone, people });
  });

  app.get("/v1/settings", async request => {
    const { companyId } = await requireEmployer(request), company = await companyOf(companyId);
    return { company: { name: company.name, timezone: company.timezone }, schedule: await companySchedule(companyId), reports: await reportSettingsOf(companyId), emailConfigured: emailConfigured() };
  });
  app.put("/v1/settings/company", async request => {
    const { uid, companyId } = await requireEmployer(request), value = z.object({ name: z.string().trim().min(2).max(120), timezone }).parse(request.body), before = await companyOf(companyId), batch = db.batch();
    batch.update(db.collection("companies").doc(companyId), { ...value, updatedAt: Date.now() });
    batch.create(db.collection("audit_logs").doc(), auditRecord(companyId, uid, "COMPANY_EDITED", companyId, { before: { name: before.name, timezone: before.timezone } }));
    await batch.commit();
    changed(companyId);
    return { saved: true };
  });
  app.put("/v1/settings/schedule", async request => {
    const { uid, companyId } = await requireEmployer(request), value = schedule.parse(request.body), ref = db.collection("companies").doc(companyId).collection("settings").doc("defaults");
    await db.runTransaction(async tx => {
      const [saved, staff] = await Promise.all([tx.get(ref), tx.get(db.collection("employees").where("companyId", "==", companyId).where("status", "==", "ACTIVE"))]), before = scheduleOf(saved.data());
      const differs = (person: Record<string, unknown>) => (["requiredDailySeconds", "workdays"] as (keyof Schedule)[]).some(key => person[key] !== undefined && JSON.stringify(person[key]) !== JSON.stringify(before[key]));
      tx.set(ref, value);
      for (const person of staff.docs) {
        // People set up before own rules existed: keep hours that were set for them alone.
        const custom = person.data().customSchedule ?? differs(person.data());
        tx.update(person.ref, custom ? { customSchedule: true } : { ...value, customSchedule: false, updatedAt: Date.now() });
      }
      tx.create(db.collection("audit_logs").doc(), auditRecord(companyId, uid, "TIMER_RULES_EDITED", companyId, { before }));
    });
    changed(companyId);
    return { saved: true };
  });
  app.put("/v1/settings/reports", async request => {
    const { uid, companyId } = await requireEmployer(request), value = reportSettings.parse(request.body), batch = db.batch();
    batch.set(db.collection("companies").doc(companyId).collection("settings").doc("reports"), value);
    batch.create(db.collection("audit_logs").doc(), auditRecord(companyId, uid, "EMAIL_REPORTS_EDITED", companyId));
    await batch.commit();
    return { saved: true };
  });

  app.get("/v1/history", async request => {
    const { companyId } = await requireEmployer(request);
    const page = await db.collection("audit_logs").where("companyId", "==", companyId).orderBy("createdAt", "desc").limit(100).get();
    return clean({ entries: page.docs.map(doc => ({ ...doc.data(), id: doc.id })) });
  });

  /** A full copy for the owner, without codes and keys. */
  app.get("/v1/company/export", async (request, reply) => {
    const { companyId } = await requireEmployer(request), company = await companyOf(companyId), data: Record<string, unknown> = { company, schedule: await companySchedule(companyId) };
    // shortcut: the whole file is built in memory; stream it once a company has years of data.
    for (const name of COLLECTIONS) if (!PRIVATE.includes(name)) data[name] = clean(await companyRecords(name, companyId));
    return reply.header("Content-Disposition", "attachment; filename=workstream-export.json").send(data);
  });

  /** Deletes the company, its people, all recorded time and the login. There is no way back. */
  app.delete("/v1/company", async request => {
    const { uid, companyId, signedInAt } = await requireEmployer(request), company = await companyOf(companyId), { name } = z.object({ name: z.string() }).parse(request.body);
    if (company.ownerUserId !== uid) fail(403, "Only the owner can delete the company.");
    if (name.trim() !== company.name) fail(400, "The company name does not match.");
    if (Date.now() - signedInAt > 600000) fail(401, "Sign in again to delete the company.", "SIGN_IN_AGAIN");
    const ref = db.collection("companies").doc(companyId);
    await ref.update({ status: "DELETING" }); // the login goes last, so a broken run can be started again
    for (const collection of COLLECTIONS) await deleteAll(collection, companyId);
    for (const doc of (await ref.collection("settings").get()).docs) await doc.ref.delete();
    for (const member of (await db.collection("memberships").where("companyId", "==", companyId).get()).docs) {
      await auth.deleteUser(member.id).catch(error => { if ((error as { code?: string }).code !== "auth/user-not-found") throw error; });
      await member.ref.delete();
      forgetMember(member.id);
    }
    await ref.delete();
    changed(companyId);
    return { deleted: true };
  });
}

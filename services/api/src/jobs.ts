import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { clockMinutes, localDate, localMinutes, milliseconds, nextDate, weekday } from "@workstream/domain";
import { companyOf } from "./cache.js";
import { reportSettingsOf } from "./company.js";
import { auth, db } from "./firebase.js";
import { deliverWaiting, emailConfigured, emailRecord } from "./notifications.js";
import { datesBetween, daySummary, loadRange, total } from "./operational-data.js";
import { digest, fail } from "./repository.js";
import { scheduleOf } from "./schemas.js";
import { closeSilentSession } from "./sessions.js";

const duration = (seconds: number) => `${Math.floor(seconds / 3600)}h ${String(Math.floor(seconds % 3600 / 60)).padStart(2, "0")}m`;

export async function closeSilentSessions(companyId: string) {
  const active = await db.collection("work_sessions").where("companyId", "==", companyId).where("status", "==", "ACTIVE").get();
  for (const session of active.docs) {
    const [device, employee] = await Promise.all([db.collection("devices").doc(session.data().deviceId).get(), db.collection("employees").doc(session.data().employeeId).get()]);
    const limit = scheduleOf(employee.data()).autoStopIdleSeconds, lastSign = milliseconds(device.data()?.lastHeartbeatAt) || Number(session.data().startedAt);
    if (Date.now() >= lastSign + limit * 1000) await closeSilentSession(session.id, limit, "STALE_HEARTBEAT_AUTO_STOP");
  }
}

/** Puts the report emails that are due in the queue, each exactly once. */
export async function queueReports(companyId: string) {
  if (!emailConfigured()) return;
  const settings = await reportSettingsOf(companyId), company = await companyOf(companyId), now = Date.now();
  const today = localDate(now, company.timezone), minutes = localMinutes(now, company.timezone), yesterday = nextDate(today, -1);
  const plans = [
    { name: "daily", from: yesterday, owner: settings.dailyOwner, staff: settings.dailyStaff, due: minutes >= clockMinutes(settings.dailyTime) },
    { name: "weekly", from: nextDate(today, -7), owner: settings.weeklyOwner, staff: settings.weeklyStaff, due: weekday(today) === settings.weeklyDay && minutes >= clockMinutes(settings.weeklyTime) },
  ];
  for (const plan of plans) {
    if (!plan.due || !plan.owner && !plan.staff) continue;
    const run = db.collection("report_runs").doc(digest([companyId, plan.name, plan.from, plan.owner, plan.staff].join(":")));
    if ((await run.get()).exists) continue; // do not read a week of data every few minutes
    const range = await loadRange(companyId, plan.from, yesterday), dates = datesBetween(plan.from, yesterday), title = `Workstream ${plan.name} report, ${plan.from === yesterday ? yesterday : `${plan.from} to ${yesterday}`}`;
    const lines = range.employees.filter(person => person.status === "ACTIVE").map(person => {
      const days = dates.map(date => daySummary(range, person, date)), late = days.filter(day => day.late).length;
      return { person, text: `${person.fullName}: worked ${duration(total(days, "effectiveSeconds"))} of ${duration(total(days, "requiredSeconds"))}, idle ${duration(total(days, "idleSeconds"))}${late ? `, late ${late === 1 ? "once" : late + " times"}` : ""}` };
    });
    const owner = settings.email || (await auth.getUser(company.ownerUserId).catch(() => null))?.email, messages = [
      ...(plan.owner && owner && lines.length ? [{ to: "owner", recipient: owner, text: `${company.name}\n\n${lines.map(line => line.text).join("\n")}` }] : []),
      ...(plan.staff ? lines.map(({ person, text }) => ({ to: person.id, recipient: person.email, text })) : []),
    ];
    for (const { to, recipient, text } of messages) {
      const email = db.collection("notification_jobs").doc(digest([companyId, plan.name, plan.from, to].join(":")));
      await email.create(emailRecord(companyId, { recipient, subject: title, text })).catch(error => { if ((error as { code?: number }).code !== 6) throw error; }); // 6 = already queued
    }
    await run.set({ companyId, period: plan.name, from: plan.from, to: yesterday, createdAt: now });
  }
}

export async function jobsRoutes(app: FastifyInstance) {
  app.post("/v1/jobs/run", async request => {
    const given = request.headers.authorization?.replace(/^Bearer /, "") ?? "", secret = process.env.SCHEDULER_SECRET ?? "";
    if (secret.length < 32 || !timingSafeEqual(Buffer.from(digest(given)), Buffer.from(digest(secret)))) fail(401, "Scheduler authorization required.");
    const companies = await db.collection("companies").where("status", "==", "ACTIVE").get();
    let failed = 0;
    for (const { id } of companies.docs) try { await closeSilentSessions(id); await queueReports(id); await deliverWaiting(id); } catch (error) { failed++; request.log.error({ err: error, companyId: id }, "Company jobs failed"); }
    // Every company gets its turn; the run still ends red so a failure is noticed.
    if (failed) fail(500, `${failed} of ${companies.size} companies failed.`);
    return { completed: true, companies: companies.size };
  });
}

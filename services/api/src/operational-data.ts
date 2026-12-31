import { db } from "./firebase.js";
import { companyRecords, recordsBetween, type StoredRecord } from "./repository.js";
import { isSilent } from "./sessions.js";
import { calculateTimeTotals, dailyTime, dayBounds, localDate, operationalStatus, targetStatus, milliseconds, type RecordedSession, type RecordedIdle } from "@workstream/domain";
import { config } from "./config.js";

export async function operationalData(companyId: string, date?: string) {
  const company = (await db.collection("companies").doc(companyId).get()).data()!;
  const timezone = company.timezone || "UTC", now = Date.now(), selected = date || localDate(now,timezone);
  const {start,end} = dayBounds(selected,timezone);
  // shortcut: a finished session longer than two days is missed; the inactivity auto-stop makes that unrealistic.
  const from=start-2*86400000;
  const [employees,devices,adjustments,recent,running,idle,activity] = await Promise.all([
    companyRecords("employees",companyId),companyRecords("devices",companyId),companyRecords("time_adjustments",companyId),
    recordsBetween("work_sessions",companyId,from,end),
    db.collection("work_sessions").where("companyId","==",companyId).where("status","==","ACTIVE").get(),
    recordsBetween("idle_intervals",companyId,from,end),recordsBetween("activity_events",companyId,from,end)
  ]);
  const sessions=[...new Map([...recent,...running.docs.map(d=>({...d.data(),id:d.id} as StoredRecord))].map(s=>[s.id,s])).values()];
  // A silent PC proves no work after its last heartbeat. Looking must not end its session: it may only be offline.
  const devicesById=new Map(devices.map(device=>[device.id,device]));
  const reportingSessions=sessions.map(session=>{const device=devicesById.get(session.deviceId);return session.status==="ACTIVE"&&isSilent(device,now)?{...session,status:"COMPLETED",stoppedAt:Math.max(milliseconds(session.startedAt),milliseconds(device?.lastHeartbeatAt)||0)}:session;});
  const rows = employees.filter(e=>e.status !== "DELETED").map(employee => {
    const ownSessions = reportingSessions.filter(s=>s.employeeId===employee.id).map(s=>{const adjustment=adjustments.find(a=>a.sessionId===s.id);return adjustment?{...s,startedAt:adjustment.startedAt,stoppedAt:adjustment.stoppedAt}:s;});
    for(const a of adjustments.filter(a=>a.employeeId===employee.id&&!sessions.some(s=>s.id===a.sessionId)))ownSessions.push({...a,status:'COMPLETED',deviceId:'MANUAL',id:a.id});
    const ownIdle = idle.filter(i=>i.employeeId===employee.id);
    const active = ownSessions.find(s=>s.status==="ACTIVE");
    const paired = devices.filter(d=>d.employeeId===employee.id).sort((a,b)=>milliseconds(b.lastHeartbeatAt)-milliseconds(a.lastHeartbeatAt));
    const device = paired.find(d=>d.id===active?.deviceId) ?? paired.find(d=>d.status!=="REVOKED") ?? paired[0];
    const time = dailyTime(ownSessions as RecordedSession[],ownIdle as RecordedIdle[],start,end,now);
    const weekday = new Date(selected+"T12:00:00Z").getUTCDay();
    const requiredSeconds = employee.workdays.includes(weekday) ? employee.requiredDailySeconds : 0;
    const productivity = { PRODUCTIVE:0, NEUTRAL:0, NON_PRODUCTIVE:0 };
    const intervals = activity.filter(a=>a.employeeId===employee.id).sort((a,b)=>milliseconds(a.startedAt)-milliseconds(b.startedAt));
    // Activity is recorded as non-overlapping intervals; clip to the report day.
    let coveredUntil = start;
    for (const a of intervals) { const from=Math.max(start,coveredUntil,milliseconds(a.startedAt)), to=Math.min(end,now,milliseconds(a.endedAt)); if(to>from){ productivity[a.classification as keyof typeof productivity] += Math.floor((to-from)/1000); coveredUntil=to; } }
    // Never return the device credential hash to an employer browser.
    const deviceSummary=device?{id:device.id,name:device.name,platform:device.platform,status:device.status,lastHeartbeatAt:device.lastHeartbeatAt,lastSyncAt:device.lastSyncAt,timerState:device.timerState,agentVersion:device.agentVersion}:null;
    const activeIdle=ownIdle.find(i=>i.sessionId===active?.id&&!i.endedAt);
    const sessionCount=ownSessions.filter(session=>milliseconds(session.startedAt)<end&&milliseconds(session.stoppedAt??now)>=start).length;
    const firstStart=ownSessions.filter(session=>milliseconds(session.startedAt)>=start&&milliseconds(session.startedAt)<end).map(session=>milliseconds(session.startedAt)).sort((a,b)=>a-b)[0];
    const firstParts=firstStart?new Intl.DateTimeFormat("en-GB",{timeZone:timezone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(firstStart).split(":").map(Number):null,office=employee.officeStart?String(employee.officeStart).split(":").map(Number):null;
    const lateStart=Boolean(firstParts&&office&&firstParts[0]*60+firstParts[1]>office[0]*60+office[1]+Number(employee.lateStartDelaySeconds??0)/60);
    return { ...employee, ...time, ...operationalStatus(device as {status:string;lastHeartbeatAt?:unknown},!!active,!!activeIdle,now,config.OFFLINE_TIMEOUT), device:deviceSummary, activeSessionStartedAt:active?.startedAt??null, activeIdleStartedAt:activeIdle?.startedAt??null, requiredSeconds, remainingSeconds:Math.max(0,requiredSeconds-time.effectiveSeconds), targetStatus:targetStatus(time.timerSeconds,time.effectiveSeconds,requiredSeconds,end,now), productivity, sessionCount, lateStart, alertCount:0 };
  });
  return { company:{id:companyId,name:company.name,timezone}, date:selected, generatedAt:now, employees:rows,
    totals:{employees:rows.length, working:rows.filter(r=>r.workStatus==="WORKING").length,idle:rows.filter(r=>r.workStatus==="IDLE").length,notWorking:rows.filter(r=>r.workStatus==="NOT_WORKING").length,offline:rows.filter(r=>r.deviceStatus==="OFFLINE").length,belowTarget:rows.filter(r=>r.targetStatus!=="COMPLETED").length,alerts:0,timerSeconds:rows.reduce((s,r)=>s+r.timerSeconds,0),idleSeconds:rows.reduce((s,r)=>s+r.idleSeconds,0),effectiveSeconds:rows.reduce((s,r)=>s+r.effectiveSeconds,0)},
    alerts:[] };
}

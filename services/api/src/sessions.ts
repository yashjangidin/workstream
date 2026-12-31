import { db } from "./firebase.js";
import { digest } from "./repository.js";
import { config } from "./config.js";
import { calculateTimeTotals, milliseconds } from "@workstream/domain";

export const isSilent=(device:{status?:unknown;lastHeartbeatAt?:unknown}|undefined,now=Date.now())=>
  !device||device.status==="REVOKED"||!(now-milliseconds(device.lastHeartbeatAt)<=config.OFFLINE_TIMEOUT*1000);

/** Ends a session its PC never finished. Time after the last heartbeat counts as idle, never as work. */
export async function closeSession(sessionId:string,stopAfterHeartbeatSeconds:number,closedBy:string) {
  const sessionRef=db.collection("work_sessions").doc(sessionId),gapRef=db.collection("idle_intervals").doc(digest("stale-idle:"+sessionId));
  await db.runTransaction(async tx=>{
    const session=(await tx.get(sessionRef)).data();
    if(!session||session.status!=="ACTIVE")return;
    const deviceRef=db.collection("devices").doc(session.deviceId),employeeRef=db.collection("employees").doc(session.employeeId);
    const [device,employee,idle]=await Promise.all([tx.get(deviceRef),tx.get(employeeRef),tx.get(db.collection("idle_intervals").where("sessionId","==",sessionId))]);
    const startedAt=Number(session.startedAt),lastSeen=Math.max(startedAt,milliseconds(device.data()?.lastHeartbeatAt)||0),stoppedAt=lastSeen+stopAfterHeartbeatSeconds*1000;
    const intervals=idle.docs.map(doc=>{const value=doc.data();return {startedAt:new Date(value.startedAt),endedAt:new Date(value.endedAt??stoppedAt)};});
    for(const doc of idle.docs)if(!doc.data().endedAt)tx.update(doc.ref,{endedAt:stoppedAt,closedBy});
    if(stoppedAt>lastSeen&&idle.docs.every(doc=>doc.data().endedAt)){
      intervals.push({startedAt:new Date(lastSeen),endedAt:new Date(stoppedAt)});
      tx.set(gapRef,{companyId:session.companyId,employeeId:session.employeeId,deviceId:session.deviceId,sessionId,startedAt:lastSeen,endedAt:stoppedAt,closedBy});
    }
    tx.update(sessionRef,{stoppedAt,status:"COMPLETED",...calculateTimeTotals({startedAt:new Date(startedAt),endedAt:new Date(stoppedAt)},intervals),updatedAt:Date.now(),closedBy});
    if(employee.data()?.activeSessionId===sessionId)tx.update(employeeRef,{activeSessionId:null});
    if(device.exists)tx.update(deviceRef,{timerState:"STOPPED"});
  });
}

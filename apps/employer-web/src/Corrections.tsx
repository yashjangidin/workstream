import { useState } from "react";
import { request, useLoad, type Correction } from "./api";
import { ago, clock, dateIn, hours, moment, plural } from "./format";
import { Avatar, Loading, Modal, useSave, useToast } from "./ui";

export function Corrections({ onAnswered }: { onAnswered: () => void }) {
  const page = useLoad<{ timezone: string; corrections: Correction[] }>("/v1/corrections", 60), toast = useToast(), [refusing, setRefusing] = useState<Correction | null>(null), { data } = page;
  const answer = async (item: Correction, decision: "APPROVED" | "REJECTED", reason = "") => { await request(`/v1/corrections/${item.id}/review`, "POST", { decision, reason }); toast(decision === "APPROVED" ? "Approved. The time is changed." : "Refused"); await page.reload(); onAnswered(); };
  const approving = useSave(async form => answer(waiting.find(item => item.id === form.get("id"))!, "APPROVED"));
  if (!data) return <><div className="page-head"><h2>Corrections</h2></div><Loading error={page.error} retry={page.reload} /></>;
  const span = ({ startedAt, stoppedAt }: { startedAt: number; stoppedAt: number }) => `${moment(startedAt, data.timezone)} to ${dateIn(startedAt, data.timezone) === dateIn(stoppedAt, data.timezone) ? clock(stoppedAt, data.timezone) : moment(stoppedAt, data.timezone)} (${hours((stoppedAt - startedAt) / 1000)})`;
  const what = (item: Correction) => item.original ? <>Change {span(item.original)}<br />to {span(item.requested)}</> : <>Add {span(item.requested)}</>;
  const waiting = data.corrections.filter(item => item.status === "PENDING"), answered = data.corrections.filter(item => item.status !== "PENDING");
  return <>
    <div className="page-head"><div><h2>Corrections</h2><p>{waiting.length ? plural(waiting.length, "request") + " waiting for you" : "Nothing is waiting for you"}</p></div></div>
    {approving.error}
    {waiting.length === 0 ? <div className="empty-state">All answered<p>When someone forgets the timer, they ask for a correction in the Windows app. It shows up here.</p></div> : <section className="card"><ul className="rows">{waiting.map(item => <li key={item.id}><Avatar id={item.employeeId} name={item.employeeName} /><span className="grow"><strong>{item.employeeName}</strong><br />{what(item)}<small>“{item.reason}”, asked {ago(item.createdAt)}</small></span><button className="secondary-button" type="button" onClick={() => setRefusing(item)}>Refuse</button><button className="good-button" type="button" disabled={approving.busy} onClick={() => { const form = new FormData(); form.set("id", item.id); void approving.run(form); }}>Approve</button></li>)}</ul></section>}
    {answered.length > 0 && <section className="card"><h3>Answered</h3><ul className="rows">{answered.slice(0, 50).map(item => <li key={item.id}><span className="grow"><strong>{item.employeeName}</strong><br />{what(item)}<small>“{item.reason}”{item.reviewReason && `, your answer: “${item.reviewReason}”`}</small></span><span className={`chip ${item.status === "APPROVED" ? "working" : "lost"}`}>{item.status === "APPROVED" ? "Approved" : "Refused"}</span></li>)}</ul></section>}
    {refusing && <Refuse item={refusing} onClose={() => setRefusing(null)} onRefuse={reason => answer(refusing, "REJECTED", reason)} />}
  </>;
}
function Refuse({ item, onClose, onRefuse }: { item: Correction; onClose: () => void; onRefuse: (reason: string) => Promise<void> }) {
  const { busy, error, onSubmit } = useSave(async form => { await onRefuse(String(form.get("reason"))); onClose(); });
  return <Modal title="Refuse this correction" onClose={onClose}><form className="stack" onSubmit={onSubmit}><label className="field"><span>Reason</span><textarea name="reason" minLength={3} maxLength={500} rows={3} required /><small>{item.employeeName} sees this in the Windows app.</small></label>{error}<div className="form-foot"><button className="secondary-button" type="button" onClick={onClose}>Cancel</button><button className="danger-button" type="submit" disabled={busy}>Refuse</button></div></form></Modal>;
}

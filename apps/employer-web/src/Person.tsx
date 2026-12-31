import { ArrowLeft, ChevronLeft, ChevronRight, KeyRound, Pencil } from "lucide-react";
import { useState } from "react";
import { request, useLoad, type PersonDay, type Session } from "./api";
import { addDays, ago, clock, dateIn, day, DAYS, hours } from "./format";
import { EditPerson, Invitation } from "./PersonForm";
import { Avatar, Confirm, Legend, Loading, Modal, Stats, StatusChip, useSave, useToast } from "./ui";

const ENDED: Record<string, string> = {
  AGENT_INACTIVITY_AUTO_STOP: "Stopped by itself, no activity", SCHEDULE_AUTO_STOP: "Daily stop time", STALE_HEARTBEAT_AUTO_STOP: "Computer went silent", REPLACED_BY_OTHER_DEVICE: "Went on at another computer", SESSION_RECONCILIATION: "Went on in a new session", EMPLOYEE_REMOVED: "Person was removed",
};
const how = (session: Session) => session.corrected ? "Corrected" : session.status === "ACTIVE" ? "Running" : session.status === "SILENT" ? "No connection right now" : ENDED[session.closedBy ?? ""] ?? "Stopped";

/** The day from left to right: green = worked, purple = idle. */
function DayLine({ data }: { data: PersonDay }) {
  const { timezone, sessions } = data, now = Date.now(), inDay = sessions.map(s => ({ from: s.startedAt, to: s.stoppedAt ?? now, idle: s.idle }));
  const hour = 3600000, first = Math.min(...inDay.map(s => s.from));
  // Full hours of the company's clock; India for one is half an hour off the world clock.
  const from = first - first % 60000 - Number(clock(first, timezone).slice(3)) * 60000, to = from + Math.max(4, Math.ceil((Math.max(...inDay.map(s => s.to)) - from) / hour / 4) * 4) * hour;
  const place = (a: number, b: number) => ({ left: `${(a - from) / (to - from) * 100}%`, width: `${Math.max(0, b - a) / (to - from) * 100}%` }), label = (a: number, b: number) => `${clock(a, timezone)} to ${clock(b, timezone)}`;
  const marks = [0, 0.25, 0.5, 0.75, 1].map(part => from + (to - from) * part);
  return <>
    <div className="dayline" role="img" aria-label={"Worked " + inDay.map(s => label(s.from, s.to)).join(", ")}>
      {inDay.map(s => <span style={place(s.from, s.to)} key={s.from}><span className="tip">Worked<br />{label(s.from, s.to)}</span></span>)}
      {inDay.flatMap(s => s.idle.map(pause => <span className="idle" style={place(pause.startedAt, Math.min(s.to, pause.endedAt ?? s.to))} key={pause.startedAt}><span className="tip">Idle<br />{label(pause.startedAt, pause.endedAt ?? s.to)}</span></span>))}
    </div>
    <div className="hours" aria-hidden="true">{marks.map(at => <span key={at}>{clock(at, timezone)}</span>)}</div>
  </>;
}

function SetupCode({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const [made, setMade] = useState<{ setupCode: string; invitation: string } | null>(null), { busy, error, run } = useSave(async () => setMade(await request(`/v1/employees/${id}/setup-code`, "POST")));
  return <Modal title="New setup code" onClose={onClose}>{made ? <Invitation code={made.setupCode} text={made.invitation} note={`Send this message to ${name}:`} /> : <div className="stack"><p>Use this for a new computer, or if the code got lost. The old code stops working. Computers that are already connected stay connected.</p>{error}<div className="form-foot"><button className="secondary-button" type="button" onClick={onClose}>Cancel</button><button className="primary-button" type="button" disabled={busy} onClick={() => run()}>{busy ? "Making" : "Make a new code"}</button></div></div>}</Modal>;
}

export function Person({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [date, setDate] = useState(""), page = useLoad<PersonDay>(`/v1/employees/${encodeURIComponent(id)}${date ? "?date=" + date : ""}`, date ? 0 : 60), [dialog, setDialog] = useState<"edit" | "code" | "remove" | null>(null), [computer, setComputer] = useState<{ id: string; name: string } | null>(null), toast = useToast(), { data } = page;
  const back = <a className="link-button crumb" href="#/team"><ArrowLeft size={14} /> Team</a>;
  if (!data) return <>{back}<Loading error={page.error} retry={page.reload} /></>;
  const { employee: person, timezone, sessions } = data, rules = person.schedule, today = dateIn(Date.now(), timezone), shown = data.day;
  const changed = () => { void page.reload(); onChanged(); };
  const go = (next: string) => { if (next && next <= today) setDate(next === today ? "" : next); };
  return <>
    <div>{back}</div>
    <div className="page-head"><div className="person-cell"><Avatar id={person.id} name={person.fullName} large /><span><h2>{person.fullName}</h2><p>{[person.designation, person.department].filter(Boolean).join(", ") || person.email}</p></span></div>
      <div className="page-actions"><StatusChip status={person.liveStatus} /><button className="secondary-button" type="button" onClick={() => setDialog("code")}><KeyRound size={16} />Setup code</button><button className="secondary-button" type="button" onClick={() => setDialog("edit")}><Pencil size={16} />Edit</button></div></div>
    <div className="filter-bar"><button className="icon-button" type="button" aria-label="Day before" onClick={() => go(addDays(data.date, -1))}><ChevronLeft size={18} /></button><input type="date" aria-label="Day" value={data.date} max={today} onChange={event => go(event.target.value)} /><button className="icon-button" type="button" aria-label="Day after" disabled={data.date >= today} onClick={() => go(addDays(data.date, 1))}><ChevronRight size={18} /></button><strong>{data.date === today ? "Today" : day(data.date, { weekday: "long", day: "numeric", month: "long" })}</strong></div>
    <Stats items={[["Worked", hours(shown.effectiveSeconds)], ["Idle", hours(shown.idleSeconds)], ["Goal", shown.requiredSeconds ? hours(shown.requiredSeconds) : "No goal"], [shown.late ? "Started late" : "Started", shown.firstStart ? clock(shown.firstStart, timezone) : "Not yet", shown.late], ["Last stop", shown.lastStop ? person.liveStatus !== "OFF" && data.date === today && sessions.some(s => s.status === "ACTIVE") ? "Running" : clock(shown.lastStop, timezone) : "None"]]} />
    <section className="card"><div className="card-head"><h3>The day</h3>{sessions.length > 0 && <Legend />}</div>
      {sessions.length === 0 ? <p className="muted">No time recorded on this day.</p> : <><DayLine data={data} /><div className="table-wrap" style={{ marginTop: 18 }}><table className="data-table"><thead><tr><th>Start</th><th>Stop</th><th className="number">Worked</th><th className="number">Idle</th><th>How it ended</th></tr></thead><tbody>{sessions.map(s => <tr key={s.id}><td>{clock(s.startedAt, timezone)}</td><td data-label="Stop">{s.stoppedAt ? clock(s.stoppedAt, timezone) : "Running"}</td><td className="number" data-label="Worked">{hours(s.effectiveSeconds)}</td><td className="number" data-label="Idle">{hours(s.idleSeconds)}</td><td data-label="How it ended">{how(s)}</td></tr>)}</tbody></table></div></>}
    </section>
    <div className="two-columns">
      <section className="card"><h3>Computers</h3>{data.devices.length === 0 ? <p className="muted">No computer connected. Send the setup code.</p> : <ul className="rows">{data.devices.map(device => <li key={device.id}><span><strong>{device.name}</strong><small>Version {device.agentVersion}, seen {ago(device.lastSeenAt)}</small></span><button className="link-button danger" type="button" onClick={() => setComputer(device)}>Remove</button></li>)}</ul>}</section>
      <section className="card"><h3>{person.customSchedule ? "Own timer rules" : "Company timer rules"}</h3><dl className="facts"><dt>Working days</dt><dd>{rules.workdays.map(number => DAYS[number]).join(", ")}</dd><dt>Office hours</dt><dd>{rules.officeStart ? `${rules.officeStart} to ${rules.officeEnd ?? "open end"}` : "Not set"}</dd><dt>Idle after</dt><dd>{rules.idleThresholdSeconds / 60} min</dd><dt>Forgotten timer</dt><dd>Stops after {rules.autoStopIdleSeconds / 60} min idle</dd><dt>Daily stop</dt><dd>{rules.stopTime ?? "Never"}</dd></dl></section>
      <section className="card"><h3>Contact</h3><dl className="facts"><dt>Email</dt><dd><a href={"mailto:" + person.email}>{person.email}</a></dd>{person.phone && <><dt>Phone</dt><dd><a href={"tel:" + person.phone}>{person.phone}</a></dd></>}{person.employeeCode && <><dt>Employee number</dt><dd>{person.employeeCode}</dd></>}</dl></section>
      <section className="card"><h3>Leaving the company?</h3><p className="muted">Their computers disconnect. Recorded time stays in the reports.</p><button className="link-button danger" type="button" onClick={() => setDialog("remove")}>Remove {person.fullName}</button></section>
    </div>
    {dialog === "edit" && <EditPerson person={person} onClose={() => setDialog(null)} onSaved={changed} />}
    {dialog === "code" && <SetupCode id={person.id} name={person.fullName} onClose={() => setDialog(null)} />}
    {dialog === "remove" && <Confirm title={`Remove ${person.fullName}?`} text="Their computers disconnect and they can no longer record time. Their past time stays in the reports. This cannot be undone; you would add them again as a new person." action="Remove" onClose={() => setDialog(null)} onConfirm={async () => { await request("/v1/employees/" + person.id, "DELETE"); toast(person.fullName + " is removed"); onChanged(); location.hash = "/team"; }} />}
    {computer && <Confirm title={`Remove ${computer.name}?`} text="This computer stops recording. To use it again, it needs a new setup code. Recorded time stays." action="Remove" onClose={() => setComputer(null)} onConfirm={async () => { await request(`/v1/devices/${computer.id}/revoke`, "POST"); toast("Computer removed"); changed(); }} />}
  </>;
}

import { UserPlus } from "lucide-react";
import { useState } from "react";
import type { Overview as Data, Status } from "./api";
import { ago, clock, day, hours, plural } from "./format";
import { AddPerson } from "./PersonForm";
import { Avatar, DayColumns, Goal, Legend, Squiggle, Stats, StatusChip } from "./ui";

const ORDER: Status[] = ["WORKING", "IDLE", "NO_CONNECTION", "OFF", "NOT_CONNECTED"];

export function Overview({ data, name, onChanged }: { data: Data; name: string; onChanged: () => void }) {
  const [adding, setAdding] = useState(false), { timezone } = data.company, people = data.employees, count = (status: Status) => people.filter(person => person.liveStatus === status).length;
  const hour = Number(clock(Date.now(), timezone).slice(0, 2)), sum = (key: "effectiveSeconds" | "idleSeconds") => people.reduce((total, person) => total + person.today[key], 0);
  const lost = people.filter(person => person.liveStatus === "NO_CONNECTION"), fresh = people.filter(person => person.liveStatus === "NOT_CONNECTED"), late = people.filter(person => person.today.late);
  const missing = people.filter(person => person.today.requiredSeconds > 0 && !person.today.firstStart && person.today.timerSeconds === 0 && person.schedule.officeStart && person.liveStatus === "OFF" && clock(Date.now(), timezone) > person.schedule.officeStart);
  const needs: [text: string, detail: string, href: string, action: string][] = [
    ...(data.pendingCorrections ? [[plural(data.pendingCorrections, "time correction") + " to answer", "Someone asks you to change their recorded time.", "#/corrections", "Answer"] as [string, string, string, string]] : []),
    ...lost.map(person => [`${person.fullName}'s computer lost connection`, `Last seen ${ago(person.lastSeenAt)}. The timer goes on there; the time arrives when it is back online.`, "#/person/" + person.id, "Open"] as [string, string, string, string]),
    ...(missing.length ? [[plural(missing.length, "person has", "people have") + " not started today", missing.map(person => person.fullName).join(", "), "#/team", "Open team"] as [string, string, string, string]] : []),
    ...fresh.map(person => [`${person.fullName} has no computer connected`, "Send the setup code again if they need it.", "#/person/" + person.id, "Open"] as [string, string, string, string]),
  ];
  return <>
    <div className="page-head home">
      <div><p>{day(data.date, { weekday: "long", day: "numeric", month: "long" })}</p><h2>{hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"}, {name.split(/[\s@]/)[0]}</h2><Squiggle /></div>
      <div className="page-actions"><button className="primary-button" type="button" onClick={() => setAdding(true)}><UserPlus size={16} />Add person</button></div>
    </div>
    {people.length === 0 ? (
      <section className="card"><h3>Start here</h3><ol className="steps">
        <li><span><strong>Add your first person.</strong> You get a setup code to send them.</span></li>
        <li><span><strong>They install the Windows app</strong> and type the code. That is all they need.</span></li>
        <li><span><strong>Set your rules</strong> for idle time, office hours and the daily goal under <a href="#/settings">Settings</a>.</span></li>
      </ol></section>
    ) : <>
      <Stats items={[["Working now", count("WORKING")], ["Idle now", count("IDLE")], ["Timer off", count("OFF") + count("NOT_CONNECTED")], ["Worked today", hours(sum("effectiveSeconds"))], ["Idle today", hours(sum("idleSeconds"))], ["Started late", late.length, late.length > 0]]} />
      {needs.length > 0 && <section className="card"><h3>Needs you</h3><ul className="rows">{needs.slice(0, 6).map(([text, detail, href, action]) => <li key={text}><span><strong>{text}</strong><small>{detail}</small></span><a className="secondary-button" href={href}>{action}</a></li>)}</ul>{needs.length > 6 && <p className="muted">And {needs.length - 6} more on the team page.</p>}</section>}
      <section className="card">
        <div className="card-head"><h3>Team today</h3><a className="link-button" href={"#/reports"}>Earlier days</a></div>
        <ul className="rows">{[...people].sort((a, b) => ORDER.indexOf(a.liveStatus) - ORDER.indexOf(b.liveStatus) || b.today.effectiveSeconds - a.today.effectiveSeconds).slice(0, 12).map(person => <li key={person.id}>
          <a className="person-cell" href={"#/person/" + person.id}><Avatar id={person.id} name={person.fullName} /><span>{person.fullName}<small className={person.today.late ? "bad" : ""}>{person.today.firstStart ? `Started ${clock(person.today.firstStart, timezone)}${person.today.late ? ", late" : ""}` : person.designation || person.department || "Not started today"}</small></span></a>
          <StatusChip status={person.liveStatus} /><Goal worked={person.today.effectiveSeconds} required={person.today.requiredSeconds} />
        </li>)}</ul>
        {people.length > 12 && <a className="link-button" href="#/team">All {people.length} people</a>}
      </section>
      <section className="card">
        <div className="card-head"><h3>Last 7 days</h3><Legend goal /></div>
        <DayColumns days={data.week.map(item => ({ ...item, label: item.date === data.date ? "Today" : day(item.date, { weekday: "short" }), title: day(item.date) }))} />
      </section>
    </>}
    {adding && <AddPerson onClose={() => setAdding(false)} onAdded={onChanged} />}
  </>;
}

import { Download, Printer } from "lucide-react";
import { Fragment, useState } from "react";
import { useLoad, type Report } from "./api";
import { addDays, clock, dateIn, day, hours, weekday } from "./format";
import { DayColumns, download, Legend, Loading, Stats } from "./ui";

function periods(today: string): Record<string, [from: string, to: string]> {
  const monday = addDays(today, -((weekday(today) + 6) % 7)), first = today.slice(0, 8) + "01", lastMonth = addDays(first, -1);
  return { "Today": [today, today], "Yesterday": [addDays(today, -1), addDays(today, -1)], "This week": [monday, today], "Last week": [addDays(monday, -7), addDays(monday, -1)], "This month": [first, today], "Last month": [lastMonth.slice(0, 8) + "01", lastMonth] };
}
// A spreadsheet runs a cell that starts with these signs as a formula.
const cell = (value: string | number) => { const text = String(value); return `"${(/^[=+\-@\t\r]/.test(text) && typeof value === "string" ? "'" + text : text).replaceAll('"', '""')}"`; };

export function Reports() {
  const today = dateIn(Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone), choices = periods(today);
  const [[from, to], setRange] = useState(choices["This week"]), [person, setPerson] = useState(""), [department, setDepartment] = useState(""), [open, setOpen] = useState("");
  const report = useLoad<Report>(`/v1/reports?from=${from}&to=${to}`), { data } = report;
  const pick = (a: string, b: string) => { if (!a || !b) return; const end = b < a ? a : b; setRange([a, end > addDays(a, 30) ? addDays(a, 30) : end]); };
  const people = (data?.people ?? []).filter(row => (!person || row.id === person) && (!department || row.department === department)).sort((a, b) => a.fullName.localeCompare(b.fullName));
  const sum = (key: "effectiveSeconds" | "idleSeconds" | "requiredSeconds" | "daysLate") => people.reduce((total, row) => total + row[key], 0);
  const departments = [...new Set((data?.people ?? []).map(row => row.department).filter(Boolean))].sort() as string[];
  const days = (data?.people[0]?.days ?? []).map(({ date }, index) => { const own = people.map(row => row.days[index]), add = (key: "effectiveSeconds" | "idleSeconds" | "requiredSeconds") => own.reduce((total, item) => total + item[key], 0); return { date, label: day(date, { weekday: "short", day: "numeric" }), title: day(date), effectiveSeconds: add("effectiveSeconds"), idleSeconds: add("idleSeconds"), requiredSeconds: add("requiredSeconds") }; });
  const save = () => {
    const zone = data!.timezone, decimal = (seconds: number) => (seconds / 3600).toFixed(2), at = (value: number | null) => value ? clock(value, zone) : "";
    const lines = [["Date", "Name", "Employee number", "Department", "First start", "Last stop", "Timer hours", "Idle hours", "Worked hours", "Goal hours", "Late"], ...people.flatMap(row => row.days.map(item => [item.date, row.fullName, row.employeeCode ?? "", row.department ?? "", at(item.firstStart), at(item.lastStop), decimal(item.timerSeconds), decimal(item.idleSeconds), decimal(item.effectiveSeconds), decimal(item.requiredSeconds), item.late ? "yes" : ""]))];
    download(`workstream-${from}-to-${to}.csv`, "text/csv;charset=utf-8", "\ufeff" + lines.map(line => line.map(cell).join(",")).join("\r\n"));
  };
  return <>
    <div className="page-head"><div><h2>Reports</h2><p>{from === to ? day(from, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : `${day(from)} to ${day(to)} ${to.slice(0, 4)}`}</p></div><div className="page-actions"><button className="secondary-button" type="button" disabled={!people.length} onClick={() => window.print()}><Printer size={16} />Print or PDF</button><button className="primary-button" type="button" disabled={!people.length} onClick={save}><Download size={16} />Excel (CSV)</button></div></div>
    <div className="filter-bar">
      <div className="chips">{Object.entries(choices).map(([label, [a, b]]) => <button type="button" className={a === from && b === to ? "active" : ""} aria-pressed={a === from && b === to} key={label} onClick={() => setRange([a, b])}>{label}</button>)}</div>
      <input type="date" aria-label="From" value={from} max={today} onChange={event => pick(event.target.value, to)} /><input type="date" aria-label="To, 31 days at most" value={to} max={today} onChange={event => pick(event.target.value < from ? event.target.value : from, event.target.value)} />
      {(data?.people.length ?? 0) > 1 && <select aria-label="Person" value={person} onChange={event => setPerson(event.target.value)}><option value="">Everyone</option>{data!.people.map(row => <option value={row.id} key={row.id}>{row.fullName}</option>)}</select>}
      {departments.length > 1 && <select aria-label="Department" value={department} onChange={event => setDepartment(event.target.value)}><option value="">All departments</option>{departments.map(name => <option key={name}>{name}</option>)}</select>}
    </div>
    {!data || report.error ? <Loading error={report.error} retry={report.reload} /> : people.length === 0 ? <div className="empty-state">Nobody to show<p>Add people on the team page, or change the filters.</p></div> : <>
      <Stats items={[["Worked", hours(sum("effectiveSeconds"))], ["Goal", hours(sum("requiredSeconds"))], ["Goal reached", sum("requiredSeconds") ? Math.round(sum("effectiveSeconds") / sum("requiredSeconds") * 100) + "%" : "No goal"], ["Idle", hours(sum("idleSeconds"))], ["Late starts", sum("daysLate"), sum("daysLate") > 0]]} />
      {days.length > 1 && <section className="card"><div className="card-head"><h3>Day by day</h3><Legend goal /></div><DayColumns days={days} /></section>}
      <div className="table-wrap"><table className="data-table"><thead><tr><th>Name</th><th className="number">Worked</th><th className="number">Goal</th><th className="number">Idle</th><th className="number">Days worked</th><th className="number">Late</th>{days.length > 1 && <th><span className="sr">Days</span></th>}</tr></thead><tbody>
        {people.map(row => <Fragment key={row.id}>
          <tr><td><a className="person-cell" href={row.left ? undefined : "#/person/" + row.id}><span>{row.fullName}<small>{row.left ? "Left the company" : row.designation || row.department}</small></span></a></td><td className="number" data-label="Worked"><strong>{hours(row.effectiveSeconds)}</strong></td><td className="number" data-label="Goal">{hours(row.requiredSeconds)}</td><td className="number" data-label="Idle">{hours(row.idleSeconds)}</td><td className="number" data-label="Days worked">{row.daysWorked}</td><td className="number" data-label="Late">{row.daysLate}</td>{days.length > 1 && <td className="number"><button className="link-button" type="button" aria-expanded={open === row.id} onClick={() => setOpen(open === row.id ? "" : row.id)}>{open === row.id ? "Hide days" : "Show days"}</button></td>}</tr>
          {open === row.id && row.days.map(item => <tr key={item.date}><td>{day(item.date)}{item.late && <> <span className="chip late">Late</span></>}</td><td className="number" data-label="Worked">{hours(item.effectiveSeconds)}</td><td className="number" data-label="Goal">{hours(item.requiredSeconds)}</td><td className="number" data-label="Idle">{hours(item.idleSeconds)}</td><td className="number" data-label="From, to" colSpan={3}>{item.firstStart ? `${clock(item.firstStart, data.timezone)} to ${clock(item.lastStop!, data.timezone)}` : "No time"}</td></tr>)}
        </Fragment>)}
      </tbody></table></div>
    </>}
  </>;
}

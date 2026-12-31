import { UserPlus } from "lucide-react";
import { useState } from "react";
import type { Overview } from "./api";
import { ago, hours, plural } from "./format";
import { AddPerson } from "./PersonForm";
import { Avatar, Goal, StatusChip } from "./ui";

export function Team({ data, onChanged }: { data: Overview; onChanged: () => void }) {
  const [adding, setAdding] = useState(false), [search, setSearch] = useState(""), [department, setDepartment] = useState("");
  const departments = [...new Set(data.employees.map(person => person.department).filter(Boolean))].sort() as string[];
  const rows = data.employees.filter(person => (!department || person.department === department) && [person.fullName, person.email, person.designation, person.department, person.employeeCode].join(" ").toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => a.fullName.localeCompare(b.fullName));
  return <>
    <div className="page-head"><div><h2>Team</h2><p>{plural(data.employees.length, "person", "people")}</p></div><div className="page-actions"><button className="primary-button" type="button" onClick={() => setAdding(true)}><UserPlus size={16} />Add person</button></div></div>
    {data.employees.length > 0 && <div className="filter-bar"><input type="search" placeholder="Search name, email or role" aria-label="Search the team" value={search} onChange={event => setSearch(event.target.value)} />{departments.length > 1 && <select aria-label="Department" value={department} onChange={event => setDepartment(event.target.value)}><option value="">All departments</option>{departments.map(name => <option key={name}>{name}</option>)}</select>}</div>}
    {rows.length === 0 ? <div className="empty-state">{data.employees.length ? "Nobody matches this search" : "Nobody here yet"}{!data.employees.length && <p>Add a person and send them the setup code.</p>}</div> : (
      <div className="table-wrap"><table className="data-table"><thead><tr><th>Name</th><th>Now</th><th>Today</th><th>Department</th><th>Rules</th><th>Computer last seen</th></tr></thead><tbody>
        {rows.map(person => <tr key={person.id} data-href="" onClick={() => { location.hash = "/person/" + person.id; }}>
          <td><a className="person-cell" href={"#/person/" + person.id}><Avatar id={person.id} name={person.fullName} /><span>{person.fullName}<small>{person.designation || person.email}</small></span></a></td>
          <td data-label="Now"><StatusChip status={person.liveStatus} /></td><td data-label="Today"><Goal worked={person.today.effectiveSeconds} required={person.today.requiredSeconds} /></td>
          <td data-label="Department">{person.department || "None"}</td><td data-label="Rules">{person.customSchedule ? "Own, " + hours(person.schedule.requiredDailySeconds) : "Company"}</td><td data-label="Last seen">{ago(person.lastSeenAt)}</td>
        </tr>)}
      </tbody></table></div>
    )}
    {adding && <AddPerson onClose={() => setAdding(false)} onAdded={onChanged} />}
  </>;
}

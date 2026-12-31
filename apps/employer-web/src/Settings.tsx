import { EmailAuthProvider, reauthenticateWithCredential, sendEmailVerification, sendPasswordResetEmail, signOut, type User } from "firebase/auth";
import { Download } from "lucide-react";
import { useState } from "react";
import { request, useLoad, type ReportSettings, type Settings as Data } from "./api";
import { authError } from "./AuthPage";
import { firebaseAuth } from "./firebase";
import { DAYS, moment } from "./format";
import { readSchedule, ScheduleFields } from "./ScheduleFields";
import { download, Loading, Modal, useSave, useToast } from "./ui";

const SECTIONS = [["timer", "Timer rules"], ["company", "Company"], ["emails", "Email reports"], ["history", "History"], ["account", "Account and data"]] as const;

export function Settings({ section, user, onChanged }: { section: string; user: User; onChanged: () => void }) {
  const active = SECTIONS.some(([key]) => key === section) ? section : "timer", settings = useLoad<Data>("/v1/settings"), { data } = settings;
  const saved = () => { void settings.reload(); onChanged(); };
  return <>
    <div className="page-head"><div><h2>Settings</h2></div></div>
    <nav className="chips filter-bar" aria-label="Settings">{SECTIONS.map(([key, label]) => <button type="button" className={active === key ? "active" : ""} aria-current={active === key ? "page" : undefined} key={key} onClick={() => { location.hash = "/settings/" + key; }}>{label}</button>)}</nav>
    {active === "history" ? <History /> : !data ? <Loading error={settings.error} retry={settings.reload} /> : active === "timer" ? <TimerRules data={data} onSaved={saved} /> : active === "company" ? <Company data={data} onSaved={saved} /> : active === "emails" ? <Emails data={data} email={user.email ?? ""} onSaved={settings.reload} /> : <Account user={user} company={data.company.name} />}
  </>;
}
const Foot = ({ busy }: { busy: boolean }) => <div className="form-foot"><button className="primary-button" type="submit" disabled={busy}>{busy ? "Saving" : "Save"}</button></div>;
type Part = { data: Data; onSaved: () => void };

function TimerRules({ data, onSaved }: Part) {
  const toast = useToast(), { busy, error, onSubmit } = useSave(async form => { await request("/v1/settings/schedule", "PUT", readSchedule(form)); toast("Saved. Every computer gets the new rules within two minutes."); onSaved(); });
  return <form className="card stack" onSubmit={onSubmit}><p className="muted">These rules apply to everyone, except people with their own rules. Change one person under Team, Edit.</p><ScheduleFields value={data.schedule} />{error}<Foot busy={busy} /></form>;
}
function Company({ data, onSaved }: Part) {
  const toast = useToast(), zones = [...new Set([data.company.timezone, ...Intl.supportedValuesOf("timeZone")])].sort();
  const { busy, error, onSubmit } = useSave(async form => { await request("/v1/settings/company", "PUT", { name: form.get("name"), timezone: form.get("timezone") }); toast("Saved"); onSaved(); });
  return <form className="card stack" onSubmit={onSubmit}><div className="fields"><label className="field"><span>Company name</span><input name="name" defaultValue={data.company.name} minLength={2} maxLength={120} required /></label><label className="field"><span>Time zone</span><select name="timezone" defaultValue={data.company.timezone}>{zones.map(zone => <option value={zone} key={zone}>{zone.replaceAll("_", " ")}</option>)}</select><small>Days, office hours and reports use this time.</small></label></div>{error}<Foot busy={busy} /></form>;
}
function Emails({ data, email, onSaved }: Part & { email: string }) {
  const toast = useToast(), value = data.reports, box = (name: keyof ReportSettings, label: string) => <label className="check"><input type="checkbox" name={name} defaultChecked={Boolean(value[name])} /><span>{label}</span></label>;
  const { busy, error, onSubmit } = useSave(async form => { await request("/v1/settings/reports", "PUT", { dailyOwner: form.has("dailyOwner"), dailyStaff: form.has("dailyStaff"), weeklyOwner: form.has("weeklyOwner"), weeklyStaff: form.has("weeklyStaff"), dailyTime: form.get("dailyTime"), weeklyTime: form.get("weeklyTime"), weeklyDay: Number(form.get("weeklyDay")), email: form.get("email") }); toast("Saved"); onSaved(); });
  return <form className="card stack" onSubmit={onSubmit}>
    {!data.emailConfigured && <div className="banner"><span>Emails are not switched on for this server yet, so nothing is sent. Your choices are saved for later.</span></div>}
    <fieldset><legend>Every day, about the day before</legend>{box("dailyOwner", "Send me the whole team")}{box("dailyStaff", "Send each person their own time")}<label className="field"><span>At</span><input type="time" name="dailyTime" defaultValue={value.dailyTime} required style={{ width: 140 }} /></label></fieldset>
    <fieldset><legend>Every week, about the last 7 days</legend>{box("weeklyOwner", "Send me the whole team")}{box("weeklyStaff", "Send each person their own time")}<div className="unit"><label className="field"><span>On</span><select name="weeklyDay" defaultValue={value.weeklyDay}>{DAYS.map((name, index) => <option value={index} key={name}>{name}</option>)}</select></label><label className="field"><span>At</span><input type="time" name="weeklyTime" defaultValue={value.weeklyTime} required style={{ width: 140 }} /></label></div></fieldset>
    <label className="field"><span>Send my reports to</span><input type="email" name="email" placeholder={email} defaultValue={value.email} maxLength={254} /><small>Empty = your sign-in email</small></label>{error}<Foot busy={busy} />
  </form>;
}

const ACTIONS: Record<string, string> = {
  COMPANY_CREATED: "Company created", COMPANY_EDITED: "Company details changed", TIMER_RULES_EDITED: "Timer rules changed", EMAIL_REPORTS_EDITED: "Email reports changed", SETTINGS_UPDATED: "Settings changed",
  EMPLOYEE_ADDED: "Added", EMPLOYEE_CREATED: "Person added", EMPLOYEE_EDITED: "Changed", EMPLOYEE_REMOVED: "Removed", EMPLOYEE_DELETED: "Person removed", SETUP_CODE_REPLACED: "New setup code for", SETUP_CODE_REGENERATED: "New setup code", COMPUTER_REMOVED: "Computer removed:", DEVICE_REVOKED: "Computer removed",
  CORRECTION_APPROVED: "Time correction approved", CORRECTION_REJECTED: "Time correction refused",
};
function History() {
  const page = useLoad<{ entries: { id: string; action: string; name?: string; reason?: string; createdAt: number }[] }>("/v1/history"), zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!page.data) return <Loading error={page.error} retry={page.reload} />;
  return <section className="card"><p className="muted">The last 100 changes made in this company.</p><ul className="rows">{page.data.entries.map(entry => <li key={entry.id}><span><strong>{ACTIONS[entry.action] ?? entry.action.toLowerCase().replaceAll("_", " ")}{entry.name ? " " + entry.name : ""}</strong>{entry.reason && <small>{entry.reason}</small>}</span><small>{moment(entry.createdAt, zone)}</small></li>)}</ul></section>;
}

function Account({ user, company }: { user: User; company: string }) {
  const toast = useToast(), [deleting, setDeleting] = useState(false);
  const send = (work: Promise<void>, done: string) => work.then(() => toast(done), reason => toast(authError(reason).message, true));
  const copy = useSave(async () => download("workstream-export.json", "application/json", JSON.stringify(await request("/v1/company/export"), null, 2)));
  return <>
    <section className="card"><h3>Sign-in</h3><ul className="rows">
      <li><span><strong>{user.email}</strong><small>{user.emailVerified ? "Confirmed" : "Not confirmed yet"}</small></span>{!user.emailVerified && <button className="secondary-button" type="button" onClick={() => void send(sendEmailVerification(user), "Email sent. Check Spam too.")}>Confirm email</button>}</li>
      <li><span><strong>Password</strong><small>You get a link by email.</small></span><button className="secondary-button" type="button" onClick={() => void send(sendPasswordResetEmail(firebaseAuth, user.email!), "Email sent. Check Spam too.")}>Change password</button></li>
    </ul></section>
    <section className="card"><h3>Your data</h3><ul className="rows">
      <li><span><strong>Download everything</strong><small>People, sessions, idle time, corrections and history as one file.</small></span><button className="secondary-button" type="button" disabled={copy.busy} onClick={() => copy.run()}><Download size={16} />{copy.busy ? "Preparing" : "Download"}</button></li>
      <li><span><strong>Delete the company</strong><small>Removes all people, all recorded time and your login, for good.</small></span><button className="danger-button" type="button" onClick={() => setDeleting(true)}>Delete</button></li>
    </ul>{copy.error}<nav className="legal-links" aria-label="Legal"><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a><a href="/refunds.html">Refunds</a><a href="/delete-data.html">Delete data</a></nav></section>
    {deleting && <DeleteCompany user={user} company={company} onClose={() => setDeleting(false)} />}
  </>;
}
function DeleteCompany({ user, company, onClose }: { user: User; company: string; onClose: () => void }) {
  const { busy, error, onSubmit } = useSave(async form => {
    try { await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email!, String(form.get("password")))); } catch (reason) { throw authError(reason); }
    await user.getIdToken(true);
    await request("/v1/company", "DELETE", { name: form.get("name") });
    await signOut(firebaseAuth);
  });
  return <Modal title="Delete the company" onClose={onClose}><form className="stack" onSubmit={onSubmit}><p>This deletes <strong>{company}</strong>, everyone in it, all recorded time and your login. It cannot be undone. Download your data first if you may need it.</p><label className="field"><span>Type the company name</span><input name="name" autoComplete="off" required /></label><label className="field"><span>Your password</span><input name="password" type="password" autoComplete="current-password" required /></label>{error}<div className="form-foot"><button className="secondary-button" type="button" onClick={onClose}>Keep it</button><button className="danger-button" type="submit" disabled={busy}>{busy ? "Deleting" : "Delete for good"}</button></div></form></Modal>;
}

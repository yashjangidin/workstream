import { Copy } from "lucide-react";
import { useState } from "react";
import { request, useLoad, type Person, type Settings } from "./api";
import { readSchedule, ScheduleFields } from "./ScheduleFields";
import { Loading, Modal, useSave, useToast } from "./ui";

function PersonFields({ person }: { person?: Person }) {
  const settings = useLoad<Settings>("/v1/settings"), [own, setOwn] = useState(Boolean(person?.customSchedule));
  const text = (name: keyof Person, label: string, extra: object = {}) => <label className="field"><span>{label}</span><input name={name} defaultValue={String(person?.[name] ?? "")} maxLength={120} {...extra} /></label>;
  return <>
    <div className="fields">{text("fullName", "Name", { required: true, minLength: 2 })}{text("email", "Email", { type: "email", required: true, maxLength: 254 })}{text("designation", "Role")}{text("department", "Department")}{text("phone", "Phone", { type: "tel", maxLength: 40 })}{text("employeeCode", "Employee number", { maxLength: 80 })}</div>
    <label className="check"><input type="checkbox" name="own" checked={own} onChange={event => setOwn(event.target.checked)} /><span>Own timer rules<small>Otherwise the company rules from Settings apply.</small></span></label>
    {own && (settings.data ? <ScheduleFields value={person?.schedule ?? settings.data.schedule} /> : <Loading error={settings.error} retry={settings.reload} />)}
  </>;
}
const read = (form: FormData) => ({ ...Object.fromEntries(["fullName", "email", "designation", "department", "phone", "employeeCode"].map(name => [name, form.get(name)])), schedule: form.get("own") ? readSchedule(form) : null });

/** The setup code with a message that is ready to send. */
export function Invitation({ code, text, note }: { code: string; text: string; note?: string }) {
  const toast = useToast(), copy = (value: string, what: string) => navigator.clipboard.writeText(value).then(() => toast(what + " copied"), () => toast("Copy did not work. Select the text and copy it.", true));
  return <div className="stack">
    {note && <p>{note}</p>}
    <div className="copy-box code">{code}</div>
    <div className="copy-box">{text}</div>
    <div className="form-foot"><button className="secondary-button" type="button" onClick={() => copy(code, "Code")}><Copy size={16} />Copy code</button><button className="primary-button" type="button" onClick={() => copy(text, "Message")}><Copy size={16} />Copy message</button></div>
  </div>;
}

export function AddPerson({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const [done, setDone] = useState<{ name: string; setupCode: string; invitation: string; emailStatus: string } | null>(null);
  const { busy, error, onSubmit } = useSave(async form => { const value = read(form); setDone({ name: String(form.get("fullName")), ...await request<{ setupCode: string; invitation: string; emailStatus: string }>("/v1/employees", "POST", value) }); onAdded(); });
  if (done) return <Modal title={`${done.name} is added`} key="done" onClose={onClose}><Invitation code={done.setupCode} text={done.invitation} note={done.emailStatus === "DELIVERED" ? "The invitation email is sent. You can also send this message yourself:" : "Send this message to them, for example on WhatsApp:"} /></Modal>;
  return <Modal title="Add a person" wide onClose={onClose}><form className="stack" onSubmit={onSubmit}><PersonFields />{error}<div className="form-foot"><button className="secondary-button" type="button" onClick={onClose}>Cancel</button><button className="primary-button" type="submit" disabled={busy}>{busy ? "Adding" : "Add person"}</button></div></form></Modal>;
}
export function EditPerson({ person, onClose, onSaved }: { person: Person; onClose: () => void; onSaved: () => void }) {
  const toast = useToast(), { busy, error, onSubmit } = useSave(async form => { await request("/v1/employees/" + person.id, "PATCH", read(form)); toast("Saved"); onSaved(); onClose(); });
  return <Modal title={"Edit " + person.fullName} wide onClose={onClose}><form className="stack" onSubmit={onSubmit}><PersonFields person={person} />{error}<div className="form-foot"><button className="secondary-button" type="button" onClick={onClose}>Cancel</button><button className="primary-button" type="submit" disabled={busy}>{busy ? "Saving" : "Save"}</button></div></form></Modal>;
}

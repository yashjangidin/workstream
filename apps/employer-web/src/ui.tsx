import { X } from "lucide-react";
import { Component, createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Status } from "./api";
import { hours } from "./format";

export const Logo = ({ size = 36 }: { size?: number }) => (
  <svg className="logo" width={size} height={size} viewBox="0 0 32 32" fill="none" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="16" cy="16" r="16" /><path d="M22.8 10.7A8.6 8.6 0 1 0 24.6 16" /><path className="logo-tick" d="M16 11v5.4l5.5 3.2" />
  </svg>
);
export const Squiggle = () => <svg className="squiggle" width="84" height="10" viewBox="0 0 84 10" aria-hidden="true"><path d="M2 5q5-7 10 0t10 0 10 0 10 0 10 0 10 0 10 0 10 0" /></svg>;

// The same person always gets the same colour.
const tone = (id: string) => [...id].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 0) % 5;
export const Avatar = ({ id, name, large }: { id: string; name: string; large?: boolean }) => (
  <span className={`avatar tone-${tone(id)}${large ? " large" : ""}`} aria-hidden="true">{name.split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase()}</span>
);

const STATUS: Record<Status, [string, string]> = { WORKING: ["Working", "working"], IDLE: ["Idle", "idle"], NO_CONNECTION: ["No connection", "lost"], OFF: ["Timer off", "off"], NOT_CONNECTED: ["No computer yet", ""] };
export const StatusChip = ({ status }: { status: Status }) => <span className={`chip ${STATUS[status][1]}`.trim()}>{STATUS[status][0]}</span>;
export const Goal = ({ worked, required }: { worked: number; required: number }) => (
  <span className="goal"><strong>{hours(worked)}</strong>{required > 0 ? <span className="meter"><i style={{ width: `${Math.min(100, worked / required * 100)}%` }} /></span> : <span />}<small>{required > 0 ? "of " + hours(required) : "No goal"}</small></span>
);
export const Stats = ({ items }: { items: [label: string, value: ReactNode, bad?: boolean][] }) => (
  <dl className="stats">{items.map(([label, value, bad]) => <div key={label}><dt>{label}</dt><dd className={bad ? "bad" : ""}>{value}</dd></div>)}</dl>
);

export function Loading({ error, retry }: { error?: string; retry?: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setSlow(true), 5000); return () => clearTimeout(timer); }, []);
  if (error) return <div className="banner error" role="alert"><span>{error}</span>{retry && <button className="secondary-button" type="button" onClick={retry}>Try again</button>}</div>;
  return <div className="loading" role="status"><span className="spinner" />{slow ? "The server is waking up. This can take a minute." : <span className="sr">Loading</span>}</div>;
}

const ToastContext = createContext<(text: string, bad?: boolean) => void>(() => undefined);
export const useToast = () => useContext(ToastContext);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ text: string; bad: boolean } | null>(null), timer = useRef(0);
  const show = useRef((text: string, bad = false) => { setToast({ text, bad }); clearTimeout(timer.current); timer.current = window.setTimeout(() => setToast(null), bad ? 7000 : 3500); }).current;
  return <ToastContext.Provider value={show}>{children}<div className="toast" role="status">{toast && <span className={toast.bad ? "bad" : ""}>{toast.text}</span>}</div></ToastContext.Provider>;
}

/** Closes with Escape, the X or a press outside, but never throws away typed text without asking. */
export function Modal({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  const card = useRef<HTMLElement>(null), typed = useRef(false), close = useRef(onClose);
  close.current = () => { if (!typed.current || window.confirm("Close without saving what you typed?")) onClose(); };
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null, box = card.current!;
    if (!box.contains(document.activeElement)) (box.querySelector<HTMLElement>("input, textarea, select") ?? box).focus();
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
      if (event.key !== "Tab") return;
      const stops = [...box.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), input:not(:disabled), textarea, select")], edge = event.shiftKey ? stops[0] : stops.at(-1);
      if (document.activeElement !== edge && box.contains(document.activeElement)) return;
      event.preventDefault();
      (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
    };
    document.addEventListener("keydown", keys);
    return () => { document.removeEventListener("keydown", keys); before?.focus(); };
  }, []);
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && event.clientX < event.currentTarget.clientWidth) close.current(); }}>
      <section className={`modal-card${wide ? " wide" : ""}`} role="dialog" aria-modal="true" aria-label={title} ref={card} tabIndex={-1} onInput={() => { typed.current = true; }}>
        <div className="modal-head"><h2>{title}</h2><button className="icon-button" type="button" aria-label="Close" onClick={() => close.current()}><X size={18} /></button></div>
        {children}
      </section>
    </div>
  );
}

/** Runs a save once at a time and shows why it failed next to the button. */
export function useSave(save: (form: FormData) => Promise<unknown>) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), running = useRef(false);
  const run = async (form = new FormData()) => {
    if (running.current) return;
    running.current = true; setBusy(true); setError("");
    try { await save(form); } catch (reason) { setError((reason as Error).message); } finally { running.current = false; setBusy(false); }
  };
  return { busy, run, clear: () => setError(""), error: error && <div className="banner error" role="alert">{error}</div>, onSubmit: (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void run(new FormData(event.currentTarget)); } };
}

export function Confirm({ title, text, action, onConfirm, onClose }: { title: string; text: string; action: string; onConfirm: () => Promise<unknown>; onClose: () => void }) {
  const { busy, error, run } = useSave(async () => { await onConfirm(); onClose(); });
  return <Modal title={title} onClose={onClose}><div className="stack"><p>{text}</p>{error}<div className="form-foot"><button className="secondary-button" type="button" onClick={onClose}>Cancel</button><button className="danger-button" type="button" disabled={busy} onClick={() => run()}>{busy ? "Please wait" : action}</button></div></div></Modal>;
}

export const Legend = ({ goal }: { goal?: boolean }) => <div className="legend"><span><i />Worked</span><span><i className="idle" />Idle</span>{goal && <span><i className="goal-line" />Goal</span>}</div>;
/** Worked and idle hours per day, with the goal as a dashed line. */
export function DayColumns({ days }: { days: { date: string; label: string; title: string; effectiveSeconds: number; idleSeconds: number; requiredSeconds: number }[] }) {
  const top = Math.max(3600, ...days.map(item => Math.max(item.effectiveSeconds + item.idleSeconds, item.requiredSeconds))), height = (seconds: number) => `${seconds / top * 100}%`;
  return (
    <ul className={`columns${days.length > 10 ? " many" : ""}`}>
      {days.map(item => (
        <li key={item.date} tabIndex={0} aria-label={`${item.title}: worked ${hours(item.effectiveSeconds)}, idle ${hours(item.idleSeconds)}, goal ${hours(item.requiredSeconds)}`}>
          <span className="plot">{days.length <= 10 && item.effectiveSeconds > 0 && <strong>{Math.round(item.effectiveSeconds / 360) / 10}h</strong>}{item.idleSeconds > 0 && <i className="idle" style={{ height: height(item.idleSeconds) }} />}<i style={{ height: height(item.effectiveSeconds) }} />{item.requiredSeconds > 0 && <b style={{ bottom: height(item.requiredSeconds) }} />}</span>
          <small>{item.label}</small>
          <span className="tip"><b>{item.title}</b><br />Worked {hours(item.effectiveSeconds)}<br />Idle {hours(item.idleSeconds)}<br />Goal {hours(item.requiredSeconds)}</span>
        </li>
      ))}
    </ul>
  );
}

export function download(name: string, type: string, text: string) {
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** One broken screen shows a message instead of a blank page; another page gets out of it. */
export class ErrorBoundary extends Component<{ children: ReactNode; at: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(before: { at: string }) { if (this.state.failed && before.at !== this.props.at) this.setState({ failed: false }); }
  render() { return this.state.failed ? <div className="empty-state">This page could not be shown.<p>Your data is safe. Reload to try again.</p><button className="primary-button" type="button" onClick={() => location.reload()}>Reload</button></div> : this.props.children; }
}

import type { Schedule } from "./api";
import { DAYS } from "./format";

const Unit = ({ name, label, value, unit, min, max, step = 1, note }: { name: string; label: string; value: number; unit: string; min: number; max: number; step?: number; note?: string }) => (
  <label className="field"><span>{label}</span><span className="unit"><input name={name} type="number" inputMode="decimal" defaultValue={value} min={min} max={max} step={step} required />{unit}</span>{note && <small>{note}</small>}</label>
);
const Time = ({ name, label, value, note }: { name: string; label: string; value: string | null; note?: string }) => <label className="field"><span>{label}</span><input name={name} type="time" defaultValue={value ?? ""} />{note && <small>{note}</small>}</label>;

/** Every rule of the timer, for the company or for one person. */
export function ScheduleFields({ value }: { value: Schedule }) {
  return <>
    <fieldset><legend>Working days</legend><div className="chips">{[1, 2, 3, 4, 5, 6, 0].map(number => <label key={number}><input type="checkbox" name="workdays" value={number} defaultChecked={value.workdays.includes(number)} />{DAYS[number]}</label>)}</div></fieldset>
    <div className="fields">
      <Unit name="goal" label="Daily goal" value={value.requiredDailySeconds / 3600} unit="hours" min={0.25} max={24} step={0.25} note="Worked time without idle" />
      <Time name="officeStart" label="Office starts" value={value.officeStart} note="Empty = nobody is late" />
      <Time name="officeEnd" label="Office ends" value={value.officeEnd} />
      <Unit name="late" label="Late after" value={value.lateStartDelaySeconds / 60} unit="minutes" min={0} max={720} note="After the office starts" />
    </div>
    <div className="fields">
      <Unit name="idle" label="Idle after" value={value.idleThresholdSeconds / 60} unit="minutes" min={0.5} max={120} step={0.5} note="Without mouse or keyboard. Idle time does not count as worked." />
      <Unit name="autoStop" label="Stop a forgotten timer after" value={value.autoStopIdleSeconds / 60} unit="minutes idle" min={1} max={1440} note="The timer stops by itself. The idle minutes are not counted." />
      <Time name="stopTime" label="Stop every timer at" value={value.stopTime} note="Empty = never. People can start again." />
      <Unit name="reminder" label="Remind to start after" value={value.startReminderMinutes} unit="minutes" min={0} max={240} note="When someone works in office hours without the timer. 0 = off." />
    </div>
  </>;
}
export function readSchedule(form: FormData): Schedule {
  const number = (name: string, factor = 1) => Math.round(Number(form.get(name)) * factor), time = (name: string) => String(form.get(name) ?? "").slice(0, 5) || null;
  const workdays = form.getAll("workdays").map(Number);
  if (!workdays.length) throw new Error("Choose one working day or more.");
  return { requiredDailySeconds: number("goal", 3600), workdays, officeStart: time("officeStart"), officeEnd: time("officeEnd"), lateStartDelaySeconds: number("late", 60), idleThresholdSeconds: number("idle", 60), autoStopIdleSeconds: number("autoStop", 60), stopTime: time("stopTime"), startReminderMinutes: number("reminder") };
}

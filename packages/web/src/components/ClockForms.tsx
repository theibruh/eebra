import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { reasonNeeded } from "@eebra/core/clock-inbox";
import {
  CORRECTED_BREAK_CEILING,
  historyLines,
  kindInForce,
  planTimes,
  type AddedBy,
  type ClockTimes,
  type TimeCorrection,
  type TypedTimes,
} from "@eebra/core/clock-corrections";
import { workOfTimes } from "@eebra/core/clock-pay";
import { type BreakKind } from "@eebra/core/clock-times";
import { localMomentIn, type StoreTimeZone } from "@eebra/core/kiosk";
import { addDays, isCalendarDate } from "@eebra/core/roster-week";
import { formatDuration } from "@eebra/core/shift-math";
import { answerClockQuestion, ApiRejection, type ClockAnswerChoice, type ClockDecisionKind, type ClockRecordPlace } from "../api-client";
import { stampLabel } from "../dates";
import { FormField } from "./FormField";
import "./request-parts.css";
import "./clock-forms.css";

// The forms that correct clock times, shared by the Clock times page and the inbox. They open inside the row they are
// about. Nothing here changes what the kiosk saved: every save is a new item kept beside it, with who, when and why.

const REASON_LIMIT = 200;

function failureWords(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

// Someone else got there first, or the question is no longer asked: the page should show what is saved now
function isStale(caught: unknown): boolean {
  return caught instanceof ApiRejection && (caught.statusCode === 409 || caught.statusCode === 404);
}

function FormBox({ title, children }: { title: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  // Opening a form moves the keyboard and screen reader into it
  useEffect(() => box.current?.focus(), []);
  return (
    <div className="requestForm requestInlineForm clockForm" ref={box} tabIndex={-1} role="group" aria-label={title}>
      <p className="clockFormTitle">{title}</p>
      {children}
    </div>
  );
}

function ReasonField({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange: (next: string) => void }) {
  const id = useId();
  return (
    <div>
      <label className="fieldLabel" htmlFor={id}>
        {label}
      </label>
      <textarea id={id} className="textField" rows={2} maxLength={REASON_LIMIT} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}

function FormButtons({ save, working, disabled, onSave, onCancel }: { save: string; working: boolean; disabled?: boolean; onSave: () => void; onCancel: () => void }) {
  return (
    <div className="requestActions">
      <button type="button" className="primaryButton" disabled={working || disabled} onClick={onSave}>
        {working ? "Saving" : save}
      </button>
      <button type="button" className="secondaryButton" disabled={working} onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- times and breaks

// What the form starts with: the times in force. A finish or break end nobody knows yet starts empty.
export function typedTimesOf(zone: StoreTimeZone, times: ClockTimes): TypedTimes {
  const start = localMomentIn(zone, Date.parse(times.inAt));
  const finish = times.outAt === null ? null : localMomentIn(zone, Date.parse(times.outAt));
  return {
    startDate: start.date,
    startTime: start.time,
    finishDate: finish?.date ?? start.date,
    finishTime: finish?.time ?? "",
    breaks: times.breaks.map((piece) => ({
      kind: kindInForce(piece, times.outAt),
      startTime: localMomentIn(zone, Date.parse(piece.startAt)).time,
      endTime: piece.endAt ? localMomentIn(zone, Date.parse(piece.endAt)).time : (finish?.time ?? ""),
    })),
  };
}

// "7h 30m of work: 8h from start to finish, minus 30m of unpaid meal break"
function summaryWords(times: ClockTimes): string {
  const { spanMinutes, unpaidMinutes, workMinutes } = workOfTimes({ ...times, outAt: times.outAt! });
  const span = `${formatDuration(spanMinutes)} from start to finish`;
  return unpaidMinutes === 0 ? span : `${formatDuration(workMinutes)} of work: ${span}, minus ${formatDuration(unpaidMinutes)} of unpaid meal break`;
}

interface ClockTimesFormProps {
  title: string;
  hint?: ReactNode;
  zone: StoreTimeZone;
  initial: TypedTimes;
  // The times in force, or null when adding a record
  current: ClockTimes | null;
  // A record marked as not worked may be brought back with the same times
  sameAllowed?: boolean;
  // Set when the record changed on the server after this form opened
  changedSince?: boolean;
  onStartAgain?: () => void;
  children?: ReactNode;
  saveLabel: string;
  // Extra check before saving, in words, or null when fine
  problemBefore?: () => string | null;
  save: (times: TypedTimes, reason: string) => Promise<unknown>;
  onSaved: () => void;
  onCancel: () => void;
  onRefused: () => void;
}

export function ClockTimesForm(props: ClockTimesFormProps) {
  const { zone, current } = props;
  const [typed, setTyped] = useState<TypedTimes>(props.initial);
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState("");
  const [working, setWorking] = useState(false);
  const fieldId = useId();

  function change(next: Partial<TypedTimes>) {
    setProblem("");
    setTyped((now) => ({ ...now, ...next }));
  }

  // Moving the start to another day takes the finish with it, so an overnight shift stays overnight
  function changeStartDate(startDate: string) {
    const overnight = typed.finishDate !== typed.startDate;
    change({ startDate, ...(isCalendarDate(startDate) ? { finishDate: overnight ? addDays(startDate, 1) : startDate } : {}) });
  }

  function changeBreak(index: number, next: Partial<TypedTimes["breaks"][number]>) {
    change({ breaks: typed.breaks.map((piece, at) => (at === index ? { ...piece, ...next } : piece)) });
  }

  const complete =
    typed.startDate !== "" && typed.startTime !== "" && typed.finishDate !== "" && typed.finishTime !== "" && typed.breaks.every((piece) => piece.startTime !== "" && piece.endTime !== "");
  // Only the server knows whether a time is in the future, so a tablet with a wrong clock never blocks a real one
  const plan = complete ? planTimes(zone, typed, props.sameAllowed ? null : current, Infinity) : null;

  async function save() {
    const trimmed = reason.trim();
    const first = props.problemBefore?.() ?? (!complete ? "Fill in every time, or remove a break you don't need" : plan && !plan.ok ? plan.message : trimmed === "" ? "Say why, so there is a record of what was wrong" : null);
    if (first) {
      setProblem(first);
      return;
    }
    setWorking(true);
    setProblem("");
    try {
      await props.save(typed, trimmed);
      props.onSaved();
    } catch (caught) {
      setProblem(failureWords(caught));
      setWorking(false);
      if (isStale(caught)) props.onRefused();
    }
  }

  return (
    <FormBox title={props.title}>
      {props.hint && <p className="fieldHint">{props.hint}</p>}
      {props.children}
      <div className="clockFormTimes">
        <FormField fieldId={`${fieldId}-startDate`} label="Start day" inputType="date" value={typed.startDate} onChange={changeStartDate} />
        <FormField fieldId={`${fieldId}-startTime`} label="Start time" inputType="time" value={typed.startTime} onChange={(startTime) => change({ startTime })} />
        <FormField fieldId={`${fieldId}-finishDate`} label="Finish day" inputType="date" value={typed.finishDate} onChange={(finishDate) => change({ finishDate })} />
        <FormField fieldId={`${fieldId}-finishTime`} label="Finish time" inputType="time" value={typed.finishTime} onChange={(finishTime) => change({ finishTime })} />
      </div>
      {typed.breaks.length > 0 && (
        <ul className="clockFormBreaks" aria-label="Breaks">
          {typed.breaks.map((piece, index) => (
            <li key={index} className="clockFormBreak">
              <div className="clockFormBreakKind">
                <label className="fieldLabel" htmlFor={`${fieldId}-kind-${index}`}>
                  Break {index + 1}
                </label>
                <select id={`${fieldId}-kind-${index}`} className="textField pickerSelect" value={piece.kind} onChange={(event) => changeBreak(index, { kind: event.target.value as BreakKind })}>
                  <option value="meal">Meal break, unpaid</option>
                  <option value="rest">Rest break, paid</option>
                </select>
              </div>
              <FormField fieldId={`${fieldId}-from-${index}`} label="From" inputType="time" value={piece.startTime} onChange={(startTime) => changeBreak(index, { startTime })} />
              <FormField fieldId={`${fieldId}-to-${index}`} label="To" inputType="time" value={piece.endTime} onChange={(endTime) => changeBreak(index, { endTime })} />
              <button type="button" className="linkButton" aria-label={`Remove break ${index + 1}`} onClick={() => change({ breaks: typed.breaks.filter((_, at) => at !== index) })}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {typed.breaks.length < CORRECTED_BREAK_CEILING && (
        <div>
          <button type="button" className="secondaryButton" onClick={() => change({ breaks: [...typed.breaks, { kind: "meal", startTime: "", endTime: "" }] })}>
            Add a break
          </button>
        </div>
      )}
      {plan?.ok && <p className="clockFormSummary">{summaryWords(plan.times)}</p>}
      <ReasonField label="Reason (needed, kept on record)" value={reason} disabled={working} onChange={setReason} />
      {props.changedSince && (
        <div className="bannerProblem" role="alert">
          <p>These times changed since you opened them. The latest are shown above.</p>
          <button type="button" className="secondaryButton" onClick={props.onStartAgain}>
            Start again from the latest times
          </button>
        </div>
      )}
      {problem && !props.changedSince && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
      <FormButtons save={props.saveLabel} working={working} disabled={props.changedSince} onSave={() => void save()} onCancel={props.onCancel} />
    </FormBox>
  );
}

// ---------------------------------------------------------------- not worked

interface NotWorkedFormProps {
  name: string;
  save: (reason: string) => Promise<unknown>;
  onSaved: () => void;
  onCancel: () => void;
  onStale: (message: string) => void;
}

export function NotWorkedForm({ name, save, onSaved, onCancel, onStale }: NotWorkedFormProps) {
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState("");
  const [working, setWorking] = useState(false);

  async function submit() {
    if (reason.trim() === "") {
      setProblem("Say why, so there is a record of what was wrong");
      return;
    }
    setWorking(true);
    setProblem("");
    try {
      await save(reason.trim());
      onSaved();
    } catch (caught) {
      if (isStale(caught)) onStale(failureWords(caught));
      else setProblem(failureWords(caught));
      setWorking(false);
    }
  }

  return (
    <FormBox title={`Mark this as not worked by ${name}?`}>
      <p className="fieldHint">Only for a clock in by mistake. Hours they worked must be paid. The times stay in History and nothing is paid for them.</p>
      <ReasonField label="Reason (needed, kept on record)" value={reason} disabled={working} onChange={setReason} />
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
      <FormButtons save="Yes, not worked" working={working} onSave={() => void submit()} onCancel={onCancel} />
    </FormBox>
  );
}

// ---------------------------------------------------------------- answering a question

interface ClockAnswerFormProps {
  place: ClockRecordPlace;
  kind: ClockDecisionKind;
  choice: ClockAnswerChoice;
  label: string;
  // The person's first name
  name: string;
  timeZone: StoreTimeZone;
  inAt: string | null;
  // The number of the answer this changes, or null for a first answer
  replaces: number | null;
  // The latest time shown, for times a tablet kept
  seenAt?: string | null;
  onSaved: () => void;
  onCancel: () => void;
  // Someone answered it first: the page reloads and shows the message
  onStale: (message: string) => void;
}

export function ClockAnswerForm({ place, kind, choice, label, name, timeZone, inAt, replaces, seenAt, onSaved, onCancel, onStale }: ClockAnswerFormProps) {
  const [reason, setReason] = useState("");
  const [finishDate, setFinishDate] = useState(() => (inAt ? localMomentIn(timeZone, Date.parse(inAt)).date : ""));
  const [finishTime, setFinishTime] = useState("");
  const [breakStart, setBreakStart] = useState("");
  const [breakEnd, setBreakEnd] = useState("");
  const [problem, setProblem] = useState("");
  const [working, setWorking] = useState(false);
  const fieldId = useId();
  // Changing an answer always says why. A first one does when it pays less than the clock, or sets a time.
  const needsReason = replaces !== null || (choice !== "hadBreak" && reasonNeeded(choice));

  async function submit() {
    const trimmed = reason.trim();
    if (choice === "setFinish" && (!finishDate || !finishTime)) return setProblem("Pick the day and time they finished");
    if (choice === "hadBreak" && (!breakStart || !breakEnd)) return setProblem("Fill in when their meal break started and ended");
    if (needsReason && trimmed === "") return setProblem("Write a reason. It is kept on record with your name");
    setWorking(true);
    setProblem("");
    try {
      await answerClockQuestion(place, {
        kind,
        choice,
        ...(trimmed ? { reason: trimmed } : {}),
        ...(choice === "setFinish" ? { finishDate, finishTime } : {}),
        ...(choice === "hadBreak" ? { breakStart, breakEnd } : {}),
        ...(replaces !== null ? { replaces } : {}),
        ...(seenAt ? { seenAt } : {}),
      });
      onSaved();
    } catch (caught) {
      if (isStale(caught)) onStale(failureWords(caught));
      else setProblem(failureWords(caught));
      setWorking(false);
    }
  }

  const title = choice === "setFinish" ? `When did ${name} finish?` : choice === "hadBreak" ? `When was ${name}'s meal break?` : `${label}?`;
  return (
    <FormBox title={title}>
      <p className="fieldHint">
        {choice === "hadBreak" ? "The break is added to their clock times. What the kiosk saved is kept in History." : "This is saved with your name. You can change it later on the Clock times page, and every answer is kept."}
      </p>
      {choice === "setFinish" && (
        <div className="clockFormTimes">
          <FormField fieldId={`${fieldId}-date`} label="Day" inputType="date" value={finishDate} onChange={setFinishDate} />
          <FormField fieldId={`${fieldId}-time`} label="Finish time" inputType="time" value={finishTime} onChange={setFinishTime} />
        </div>
      )}
      {choice === "hadBreak" && (
        <div className="clockFormTimes">
          <FormField fieldId={`${fieldId}-from`} label="Break started" inputType="time" value={breakStart} onChange={setBreakStart} />
          <FormField fieldId={`${fieldId}-to`} label="Break ended" inputType="time" value={breakEnd} onChange={setBreakEnd} />
        </div>
      )}
      <ReasonField label={needsReason ? "Reason (needed, kept on record)" : "Note (optional, kept on record)"} value={reason} disabled={working} onChange={setReason} />
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
      <FormButtons save="Yes, save" working={working} onSave={() => void submit()} onCancel={onCancel} />
    </FormBox>
  );
}

// ---------------------------------------------------------------- history

type HistoryAnswers = Parameters<typeof historyLines>[3];

export function ClockHistory({ zone, original, addedBy, corrections, answers }: { zone: StoreTimeZone; original: ClockTimes; addedBy: AddedBy | null; corrections: Omit<TimeCorrection, "timeId">[]; answers: HistoryAnswers }) {
  const lines = historyLines(zone, { original, addedBy }, corrections.map((one) => ({ ...one, timeId: "" })), answers);
  return (
    <ol className="clockHistory" aria-label="History, oldest first">
      {lines.map((line, index) => (
        <li key={index}>
          <p>{line.what}</p>
          {line.reason && <p>Reason: {line.reason}</p>}
          <p className="clockHistoryWho">{line.byEmail ? `${line.byEmail}, ${stampLabel(line.at)}` : "Saved by the kiosk, never changed"}</p>
        </li>
      ))}
    </ol>
  );
}

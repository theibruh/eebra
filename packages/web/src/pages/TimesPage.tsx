import { breakWords, kioskSettingsOf, longRestBreakMinutes, oddMealBreaks } from "@eebra/core/clock-times";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { decidedWords, noteWords, timeWords } from "@eebra/core/clock-inbox";
import { finishInForce, mealBreakExtraFrom, type ClockTimes, type TypedTimes } from "@eebra/core/clock-corrections";
import { clockedShiftCostOf, costClockedWeek, mealBreakExtraOf, mealBreakExtraWords, recordPay, shiftsWithNoClockIn, workedBreakOf, workedBreakWords, type ClockedProblem, type PayClockRecord, type PayDecision, type RecordPay } from "@eebra/core/clock-pay";
import { localMomentIn, type StoreTimeZone } from "@eebra/core/kiosk";
import { costRosterWeek } from "@eebra/core/roster-cost";
import { addDays, isCalendarDate, isWithinWeek, weekDates, weekStartFor } from "@eebra/core/roster-week";
import { ABSENCE_REASON_LABELS, isWorkedShift } from "@eebra/core/shift-absence";
import { rosterUsedWords, type RosteredShift } from "@eebra/core/rostered-side";
import { formatClockTime, formatDuration, measureShift } from "@eebra/core/shift-math";
import { AppFrame } from "../components/AppFrame";
import { ClockAnswerForm, ClockHistory, ClockTimesForm, NotWorkedForm, typedTimesOf } from "../components/ClockForms";
import { OwnerContact } from "../components/OwnerContact";
import { StorePicker } from "../components/StorePicker";
import { useOwnerStores } from "../hooks/use-owner-stores";
import { dayLabel, formatDay, localToday } from "../dates";
import {
  addClockTimes,
  announceInboxChange,
  correctClockTime,
  fetchClockTimes,
  fetchShiftTemplates,
  fetchStaff,
  type ClockAnswerChoice,
  type ClockDecisionKind,
  type ClockTimeDecisionView,
  type ClockTimeRecordView,
  type ClockTimesWeekView,
  type ShiftTemplateView,
  type StaffView,
} from "../api-client";
import "./stores-page.css";
import "./roster-page.css";
import { OWNER_DECIDES_WORDS } from "@eebra/core/manager-access";
import { ownerDecidesFor } from "../own-items";
import "./times-page.css";

// Clock times for a store's week: each person's rostered shift (as published, or the draft until then) against what they clocked, the flags and decisions
// on each record, the hours paid once decisions are applied, and the week costed from clocked times next to the
// roster's estimate. Worked out in the browser; nothing about money is stored.

type LoadPhase = "loading" | "ready" | "failed";

interface WeekLoad {
  key: string;
  phase: LoadPhase;
  failure: string;
  staff: StaffView[];
  templates: ShiftTemplateView[];
  times: ClockTimesWeekView | null;
}

const NO_LOAD: WeekLoad = { key: "", phase: "loading", failure: "", staff: [], templates: [], times: null };

const MONEY = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
function formatCents(cents: number): string {
  return MONEY.format(cents / 100);
}

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function weeksBetween(fromWeekStart: string, toWeekStart: string): number {
  return Math.round((Date.parse(`${toWeekStart}T00:00:00Z`) - Date.parse(`${fromWeekStart}T00:00:00Z`)) / (7 * 86400000));
}

const PROBLEM_WORDS: Record<ClockedProblem["kind"], string> = {
  rosterDayDiffers: "clocked in before midnight for a shift starting after it, so time outside the roster isn't costed as overtime",
  tooLong: "has clock times longer than a day, which can't be costed. Use Edit times to fix them",
  otherWeek: "has a shift that started in the week next to this one, so it is costed in that week",
  clocksChanged: "worked across a daylight saving change, so this estimate may be out by up to an hour",
};

// The short form for a row, beside a chip that says the rest
const WAITING_SHORT: Record<Exclude<RecordPay["status"], "paid">, string> = {
  stillIn: "Still in",
  waitingApproval: "Not yet",
  notApproved: "Nothing",
  waitingFinish: "Not yet",
  notWorked: "Nothing",
};

const WAITING_WORDS: Record<Exclude<RecordPay["status"], "paid">, string> = {
  stillIn: "Still clocked in",
  waitingApproval: "No shift: waiting for approval, not paid yet",
  notApproved: "Not approved, not paid",
  waitingFinish: "No clock out: waiting for a finish time, not paid yet",
  notWorked: "Marked as not worked, not paid",
};

function toPayRecord(record: ClockTimeRecordView): PayClockRecord {
  return {
    date: record.date,
    staffId: record.staffId,
    timeId: record.timeId,
    inAt: record.inAt,
    breaks: record.breaks,
    outAt: record.outAt,
    status: record.status,
    rostered: record.rostered,
    needsDecision: record.needsDecision,
    notWorked: record.notWorked,
    added: record.added,
  };
}

// "8:51am to 1:04pm"
function clockedSpan(zone: StoreTimeZone, record: ClockTimeRecordView): string {
  const finish = record.outAt ? timeWords(zone, record.outAt) : record.status === "open" && !record.forgotten ? "now" : "no clock out";
  return `${timeWords(zone, record.inAt)} to ${finish}`;
}

// "8:51am to 1:04pm, meal break 12:00pm to 12:30pm"
function clockedWords(zone: StoreTimeZone, record: ClockTimeRecordView): string {
  const breaks = record.breaks.map((piece) => `${breakWords(piece.kind)} ${timeWords(zone, piece.startAt)} to ${piece.endAt ? timeWords(zone, piece.endAt) : "now"}`);
  return [clockedSpan(zone, record), ...breaks].join(", ");
}

// "9am to 5pm (7h 30m)"
function shiftWords(shift: RosteredShift): string {
  const { paidMinutes } = measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes);
  return `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)} (${formatDuration(paidMinutes)})`;
}

interface Flag {
  text: string;
  tone: "amber" | "red" | "teal";
}

function flagsOf(record: ClockTimeRecordView, decisions: ClockTimeDecisionView[]): Flag[] {
  const decided = new Set(decisions.filter((decision) => decision.timeId === record.timeId).map((decision) => decision.kind));
  const flags: Flag[] = [];
  if (record.added) flags.push({ text: "Added by a manager", tone: "teal" });
  if (record.notWorked) return [...flags, { text: "Not worked", tone: "teal" }];
  if (record.corrections.length > 0) flags.push({ text: "Times corrected", tone: "teal" });
  const waiting = (kind: ClockTimeRecordView["needsDecision"][number]) => record.needsDecision.includes(kind) && !decided.has(kind);
  if (record.rostered === null && !record.added) flags.push({ text: waiting("unrostered") ? "No shift, to approve" : "No shift", tone: waiting("unrostered") ? "red" : "teal" });
  if ((record.earlyStartMinutes ?? 0) > 0) {
    flags.push({ text: `${formatDuration(record.earlyStartMinutes!)} early`, tone: waiting("earlyStart") ? "amber" : "teal" });
  }
  if ((record.lateFinishMinutes ?? 0) > 0) {
    flags.push({ text: `${formatDuration(record.lateFinishMinutes!)} late finish`, tone: waiting("lateFinish") ? "amber" : "teal" });
  }
  // A break nobody ended before a forgotten clock out has no length yet: the finish a manager sets decides it
  const breaks = record.status === "open" && !record.forgotten ? record.breaks : record.breaks.filter((piece) => piece.endAt !== null);
  // Paid in full, but perhaps the wrong slot was tapped for a meal break
  for (const minutes of longRestBreakMinutes(breaks, Date.now())) flags.push({ text: `${formatDuration(minutes)} rest break, paid`, tone: "amber" });
  // Unpaid, but the length says the wrong slot was tapped or the break was never ended
  for (const odd of oddMealBreaks(breaks, Date.now())) flags.push({ text: `${formatDuration(odd.minutes)} meal break, unpaid`, tone: "amber" });
  if (record.status === "noClockOut" || record.forgotten) flags.push({ text: "No clock out", tone: waiting("missingClockOut") || record.forgotten ? "red" : "teal" });
  if (waiting("noMealBreak")) flags.push({ text: "No meal break", tone: "amber" });
  if (record.overstayMinutesNow !== null) flags.push({ text: `${formatDuration(record.overstayMinutesNow)} past their finish`, tone: "red" });
  return flags;
}

// The one form open on the page. key is a clock record's id, or "date|staffId" for times being added.
type OpenForm =
  | { kind: "edit"; key: string; version: number }
  | { kind: "notWorked"; key: string; version: number }
  | { kind: "answer"; key: string; question: ClockDecisionKind; choice: ClockAnswerChoice; label: string; replaces: number | null }
  | { kind: "add"; key: string }
  | null;

const ANY_PERSON = "anyone";

// The times in force on a record: a set finish counts as its finish
function timesInForce(record: ClockTimeRecordView, decisions: ClockTimeDecisionView[]): ClockTimes {
  return { inAt: record.inAt, outAt: finishInForce(toPayRecord(record), decisions), breaks: record.breaks };
}

// The times that counted at a moment, so an old answer in History reads with the times it was about
function timesAt(record: ClockTimeRecordView, moment: string): ClockTimes {
  const earlier = record.corrections.filter((one) => one.at <= moment);
  const last = earlier[earlier.length - 1];
  return last ? (last.after ?? last.before) : record.original;
}

function answerWords(zone: StoreTimeZone, record: ClockTimeRecordView, decision: ClockTimeDecisionView): string {
  const times = timesAt(record, decision.decidedAt);
  return decidedWords(
    { kind: decision.kind, timeZone: zone, inAt: times.inAt, outAt: times.outAt, rosteredStartAt: record.rostered?.startAt ?? null, rosteredEndAt: record.rostered?.endAt ?? null },
    decision.choice,
    decision.finishAt,
  );
}

export function TimesPage() {
  const { phase, failure, profile, isOwner, canManage, stores, selectedStoreId, pickStore, retry } = useOwnerStores();
  const chosenStore = stores.find((option) => option.storeId === selectedStoreId);
  const [weekOffset, setWeekOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<WeekLoad>(NO_LOAD);
  const [searchParams, setSearchParams] = useSearchParams();

  const [open, setOpen] = useState<OpenForm>(null);
  // Counts up to start an edit form again from the latest times
  const [formRound, setFormRound] = useState(0);
  // Rows opened for their details, by clock record id
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set());
  // Said after an answer, because the record leaves the list at the top and joins its day
  // The record from "Needs an answer" that was just saved, and the week as it was before that
  const [savedRecord, setSavedRecord] = useState<{ timeId: string; fullName: string; date: string; before: ClockTimesWeekView | null } | null>(null);
  const [historyOf, setHistoryOf] = useState<ReadonlySet<string>>(new Set());
  // Someone answered first: said beside the record, or at the top when the record isn't shown any more
  const [staleWords, setStaleWords] = useState("");
  const [addPersonId, setAddPersonId] = useState("");
  // Read by the tab return listener, which must never reload under a form being filled in
  const formOpen = useRef(false);
  formOpen.current = open !== null;

  const today = localToday();
  const weekStartDay = chosenStore?.weekStartDay ?? 1;
  const thisWeekStart = weekStartFor(today, weekStartDay);
  const weekStart = addDays(thisWeekStart, weekOffset * 7);
  const days = weekDates(weekStart);
  const key = `${selectedStoreId}|${weekStart}`;

  // A link such as /times?store=ID&week=2026-12-21 (from the Roster page) opens on that store and week once
  useEffect(() => {
    if (phase !== "ready") return;
    const linkStoreId = searchParams.get("store");
    if (!linkStoreId) return;
    const linkWeek = searchParams.get("week");
    const linkStore = stores.find((option) => option.storeId === linkStoreId);
    if (linkStore && linkWeek && isCalendarDate(linkWeek)) {
      pickStore(linkStore.storeId);
      setWeekOffset(weeksBetween(weekStartFor(localToday(), linkStore.weekStartDay), weekStartFor(linkWeek, linkStore.weekStartDay)));
    }
    setSearchParams({}, { replace: true });
  }, [phase, stores, searchParams, pickStore, setSearchParams]);

  // Another store or week closes whatever was open
  useEffect(() => {
    setOpen(null);
    setHistoryOf(new Set());
    setOpenRows(new Set());
    setSavedRecord(null);
    setStaleWords("");
  }, [key]);

  useEffect(() => {
    if (!selectedStoreId) return;
    let abandoned = false;
    // A reload of the week on screen keeps it showing until the new answer lands
    setLoad((current) => (current.key === key && current.phase === "ready" ? current : { ...NO_LOAD, key }));
    Promise.all([fetchStaff(selectedStoreId), fetchShiftTemplates(selectedStoreId), fetchClockTimes(selectedStoreId, weekStart)])
      .then(([staff, templates, times]) => {
        if (abandoned) return;
        setLoad({ key, phase: "ready", failure: "", staff: [...staff].sort((left, right) => left.fullName.localeCompare(right.fullName)), templates, times });
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        // A failed background reload keeps what is on screen
        setLoad((current) => (current.key === key && current.phase === "ready" ? current : { ...NO_LOAD, key, phase: "failed", failure: describeFailure(caught) }));
      });
    return () => {
      abandoned = true;
    };
  }, [selectedStoreId, weekStart, key, attempt]);

  // Coming back to the tab reloads, so times clocked meanwhile show (never on a timer)
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && !formOpen.current) setAttempt((count) => count + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  const ready = load.key === key && load.phase === "ready" && load.times !== null;
  const zone = load.times?.timeZone ?? null;

  const estimates = useMemo(() => {
    if (!ready || !chosenStore || !zone || !load.times) return null;
    const templatePaidMinutes = new Map(load.templates.map((template) => [template.templateId, template.paidMinutes]));
    const { shifts, notPublished } = load.times;
    const base = { store: chosenStore, weekStart, people: load.staff, shifts, templatePaidMinutes };
    const nowMillis = Date.parse(load.times.serverTime);
    const rostered = costRosterWeek(base);
    const clockedInput = {
      ...base,
      zone,
      records: load.times.records.map(toPayRecord),
      decisions: load.times.decisions,
      rosterTicks: [...shifts, ...notPublished],
      today: localMomentIn(zone, nowMillis).date,
      nowMillis,
    };
    const clocked = costClockedWeek(clockedInput);
    // What saying yes to a clock in with no shift would add, since even a minute is paid as the award's shortest shift
    const approvalCents = new Map<string, number>();
    for (const record of clockedInput.records) {
      if (!isWithinWeek(record.date, weekStart) || recordPay(record, clockedInput.decisions, nowMillis).status !== "waitingApproval") continue;
      const approved: PayDecision = { timeId: record.timeId, kind: "unrostered", choice: "approve", finishAt: null };
      approvalCents.set(record.timeId, costClockedWeek({ ...clockedInput, decisions: [...clockedInput.decisions, approved] }).cost.weekCents - clocked.cost.weekCents);
    }
    return { rostered, clocked, nowMillis, approvalCents };
  }, [ready, chosenStore, zone, load, weekStart]);

  const storeCostable = !!chosenStore && chosenStore.awardCode !== null && chosenStore.jurisdiction !== null;
  const nameOf = new Map(load.staff.map((member) => [member.staffId, member.fullName]));
  const records = ready ? load.times!.records : [];
  const decisions = ready ? load.times!.decisions : [];
  const rosterShifts = ready ? load.times!.shifts.filter((shift) => days.includes(shift.date)) : [];
  const rosterWeek = ready ? load.times!.rosterWeek : null;
  const rosterWords = rosterWeek ? rosterUsedWords([{ ...rosterWeek, hasShifts: rosterShifts.length > 0 }]) : "";
  const missing = ready && zone && estimates ? shiftsWithNoClockIn(zone, rosterShifts, records.map(toPayRecord), estimates.nowMillis) : [];
  // The questions this person can answer. Only this week's days: the records either side are read for the estimate
  const waitingKindsOf = (record: ClockTimeRecordView) =>
    record.notWorked || !days.includes(record.date) || ownerDecidesFor(profile, selectedStoreId, record.staffId)
      ? []
      : record.needsDecision.filter((kind) => !decisions.some((decision) => decision.timeId === record.timeId && decision.kind === kind));
  const toAnswer = records
    .filter((record) => waitingKindsOf(record).length > 0)
    .sort((left, right) => left.inAt.localeCompare(right.inAt));
  // Counted like the Dashboard and the Inbox: one clock in can ask two things
  const questionCount = toAnswer.reduce((sum, record) => sum + waitingKindsOf(record).length, 0);
  // Only the ones someone here can add times for: not a person since removed, nor one with a clock in that day
  // (marked as not worked, or from before the shift was added)
  const missingToAdd = missing.filter(
    (gap) =>
      nameOf.has(gap.staffId) &&
      !ownerDecidesFor(profile, selectedStoreId, gap.staffId) &&
      !records.some((record) => record.staffId === gap.staffId && record.date === gap.date),
  ).length;

  // What the green line says after a save. "Saved" until the week has been read again, then where that record is now
  function savedWords(): string | null {
    if (!savedRecord) return null;
    if (load.times === savedRecord.before) return "Saved";
    const left = toAnswer.find((record) => record.timeId === savedRecord.timeId);
    if (!left) return `Saved. ${savedRecord.fullName} is under ${dayLabel(savedRecord.date)} if you need to change it.`;
    const count = waitingKindsOf(left).length;
    return `Saved. ${savedRecord.fullName} still has ${count === 1 ? "1 question" : `${count} questions`} to answer below.`;
  }

  function openForm(form: OpenForm) {
    setStaleWords("");
    setSavedRecord(null);
    setOpen(form);
  }

  function reload() {
    announceInboxChange();
    setAttempt((count) => count + 1);
  }

  // Closes the form that saved, never one opened for someone else while the save was on its way
  function closeForm(form: OpenForm) {
    setOpen((current) => (current === form ? null : current));
  }

  function saved() {
    const record = open?.kind === "add" ? undefined : toAnswer.find((one) => one.timeId === open?.key);
    if (record) setSavedRecord({ timeId: record.timeId, fullName: record.fullName, date: record.date, before: load.times });
    closeForm(open);
    reload();
  }

  function answeredMeanwhile(message: string) {
    closeForm(open);
    setStaleWords(message);
    reload();
  }

  // The first day of this week that has started, for a time added with no shift to go by
  const firstAddDay = days.includes(today) ? today : weekStart;
  const canAddTimes = weekStart <= today;
  const addablePeople = load.staff.filter((member) => !ownerDecidesFor(profile, selectedStoreId, member.staffId));

  function renderAddForm(formKey: string, date: string, staffId: string | null, name: string | null, shift: RosteredShift | undefined) {
    if (!zone) return null;
    const overnight = shift ? shift.endTime <= shift.startTime : false;
    const initial: TypedTimes = {
      startDate: date,
      startTime: shift?.startTime ?? "",
      finishDate: overnight ? addDays(date, 1) : date,
      finishTime: shift?.endTime ?? "",
      breaks: [],
    };
    const plannedBreak = shift && shift.unpaidBreakMinutes > 0 ? ` They were rostered a ${formatDuration(shift.unpaidBreakMinutes)} meal break, so add it if they took it.` : "";
    return (
      <ClockTimesForm
        key={formKey}
        title={name ? `Add missing times for ${name}` : "Add missing times"}
        hint={`${shift ? "These are the rostered times. Change them to what was really worked." : "For someone who forgot to clock in. Enter what was really worked."}${plannedBreak} Shown as added by a manager, with your name`}
        zone={zone}
        initial={initial}
        current={null}
        saveLabel="Add times"
        problemBefore={() => (staffId === null && !addPersonId ? "Pick a person" : null)}
        save={(times, reason) => addClockTimes(selectedStoreId, staffId ?? addPersonId, reason, times)}
        onSaved={saved}
        onCancel={() => setOpen(null)}
        onRefused={reload}
      >
        {staffId === null && (
          <div>
            <label className="fieldLabel" htmlFor="timesAddPerson">
              Person
            </label>
            <select id="timesAddPerson" className="textField" value={addPersonId} onChange={(event) => setAddPersonId(event.target.value)}>
              <option value="">Pick a person</option>
              {addablePeople.map((member) => (
                <option key={member.staffId} value={member.staffId}>
                  {member.fullName}
                </option>
              ))}
            </select>
          </div>
        )}
      </ClockTimesForm>
    );
  }

  // Everything a manager can do with one record: answer what it asks, change an answer, edit its times, see its history
  function renderRecordActions(record: ClockTimeRecordView) {
    if (!zone || !load.times) return null;
    const made = decisions.filter((decision) => decision.timeId === record.timeId);
    const mine = open !== null && open.key === record.timeId ? open : null;
    const name = record.fullName.trim().split(/\s+/)[0] || "them";
    const ownerOnly = ownerDecidesFor(profile, selectedStoreId, record.staffId);
    // Someone still working ends their shift on the kiosk first
    const editable = !ownerOnly && (record.status !== "open" || record.forgotten);
    const place = { storeId: selectedStoreId, date: record.date, staffId: record.staffId, timeId: record.timeId };
    const inForce = timesInForce(record, decisions);
    // From the paid start, the way the estimate counts it
    const pay = recordPay(toPayRecord(record), decisions, Date.parse(load.times.serverTime));
    const extraFrom = pay.paidStartAt && pay.paidEndAt ? mealBreakExtraFrom(chosenStore?.awardCode ?? null, pay.paidStartAt, pay.paidEndAt) : null;
    const wordsFor = (kind: ClockDecisionKind) =>
      noteWords({
        kind,
        fullName: record.fullName,
        timeZone: zone,
        inAt: record.inAt,
        outAt: inForce.outAt,
        rosteredStartAt: record.rostered?.startAt ?? null,
        rosteredEndAt: record.rostered?.endAt ?? null,
        minutes: kind === "earlyStart" ? record.earlyStartMinutes : record.lateFinishMinutes,
        createdAt: record.inAt,
        extraFromAt: extraFrom?.at ?? null,
        extraPercent: extraFrom?.percent ?? null,
      });
    const waitingKinds = record.notWorked ? [] : record.needsDecision.filter((kind) => !made.some((decision) => decision.kind === kind));
    const startEdit = () => openForm({ kind: "edit", key: record.timeId, version: record.version });
    return (
      <>
        {made.map((decision) => {
          const changing = mine?.kind === "answer" && mine.question === decision.kind && mine.replaces !== null ? mine : null;
          const others = wordsFor(decision.kind).choices.filter((option) => option.choice !== decision.choice || option.choice === "setFinish");
          const canChange = !ownerOnly && !record.notWorked;
          return (
            <div key={decision.kind}>
              <p className="timesDecision">
                {answerWords(zone, record, decision)}. Answered by {decision.decidedByEmail}
                {decision.reason ? `, who said: ${decision.reason}` : ""}
              </p>
              {canChange && changing === null && (
                <div className="requestActions">
                  {others.map((option) => (
                    <button
                      key={option.choice}
                      type="button"
                      className="linkButton timesLink"
                      onClick={() => openForm({ kind: "answer", key: record.timeId, question: decision.kind, choice: option.choice, label: option.label, replaces: decision.number })}
                    >
                      Change to: {option.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {!ownerOnly &&
          waitingKinds.map((kind) => {
            if (mine?.kind === "answer" && mine.question === kind) return null;
            const words = wordsFor(kind);
            return (
              <div key={kind} className="timesQuestion">
                <p className="timesQuestionText">{words.question}</p>
                {words.hint && <p className="fieldHint">{words.hint}</p>}
                {kind === "unrostered" && (estimates?.approvalCents.get(record.timeId) ?? 0) > 0 && storeCostable && (
                  <p className="fieldHint">Approving adds about {formatCents(estimates!.approvalCents.get(record.timeId)!)} to this week's wages</p>
                )}
                <div className="requestActions">
                  {words.choices.map((option) => (
                    <button
                      key={option.choice}
                      type="button"
                      className="secondaryButton"
                      onClick={() => openForm({ kind: "answer", key: record.timeId, question: kind, choice: option.choice, label: option.label, replaces: null })}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        {waitingKinds.length > 0 && ownerOnly && <p className="timesDecision">{OWNER_DECIDES_WORDS}</p>}
        {mine?.kind === "answer" && (
          <ClockAnswerForm
            key={`${mine.question}|${mine.choice}`}
            place={place}
            kind={mine.question}
            choice={mine.choice}
            label={mine.label}
            name={name}
            timeZone={zone}
            inAt={record.inAt}
            replaces={mine.replaces}
            onSaved={saved}
            onCancel={() => setOpen(null)}
            onStale={answeredMeanwhile}
          />
        )}
        {mine?.kind === "edit" && (
          <ClockTimesForm
            key={formRound}
            title={record.notWorked ? `What did ${name} work?` : `Edit times for ${name}`}
            hint={`What the kiosk saved is kept in History, and ${name} sees that the times were changed.${pastWeek ? " If this week has already been paid, tell whoever runs your payroll." : ""}`}
            zone={zone}
            initial={typedTimesOf(zone, inForce)}
            current={inForce}
            sameAllowed={record.notWorked}
            changedSince={record.version !== mine.version}
            onStartAgain={() => {
              setFormRound((count) => count + 1);
              startEdit();
            }}
            saveLabel="Save times"
            save={(times, reason) => correctClockTime(place, mine.version, reason, times)}
            onSaved={saved}
            onCancel={() => setOpen(null)}
            onRefused={reload}
          />
        )}
        {mine?.kind === "notWorked" && (
          <NotWorkedForm
            name={name}
            save={(reason) => correctClockTime(place, mine.version, reason, { notWorked: true })}
            onSaved={saved}
            onCancel={() => setOpen(null)}
            onStale={answeredMeanwhile}
          />
        )}
        <div className="requestActions timesActions">
          {editable && mine?.kind !== "edit" && (
            <button type="button" className="linkButton timesLink" onClick={startEdit}>
              Edit times
            </button>
          )}
          {editable && !record.notWorked && mine?.kind !== "notWorked" && (
            <button type="button" className="linkButton timesLink" onClick={() => openForm({ kind: "notWorked", key: record.timeId, version: record.version })}>
              Mark as not worked
            </button>
          )}
          <button
            type="button"
            className="linkButton timesLink"
            aria-expanded={historyOf.has(record.timeId)}
            onClick={() =>
              setHistoryOf((current) => {
                const next = new Set(current);
                if (!next.delete(record.timeId)) next.add(record.timeId);
                return next;
              })
            }
          >
            {historyOf.has(record.timeId) ? "Hide history" : "History"}
          </button>
        </div>
        {historyOf.has(record.timeId) && (
          <ClockHistory
            zone={zone}
            original={record.original}
            addedBy={record.addedBy}
            corrections={record.corrections}
            answers={[...made, ...load.times.pastDecisions.filter((decision) => decision.timeId === record.timeId)].map((decision) => ({ ...decision, words: answerWords(zone, record, decision) }))}
          />
        )}
      </>
    );
  }

  const pastWeek = addDays(weekStart, 6) < today;

  // What a row and its details both show about one clock record
  function factsOf(record: ClockTimeRecordView) {
    const pay = recordPay(toPayRecord(record), decisions, estimates!.nowMillis);
    const flags = flagsOf(record, decisions);
    const extra = storeCostable ? mealBreakExtraOf(estimates!.clocked, record.timeId) : null;
    const shiftCost = clockedShiftCostOf(estimates!.clocked, record.timeId);
    const broken = storeCostable ? workedBreakOf(estimates!.clocked, record.timeId) : null;
    // A few minutes are paid the same way but only said in words. Past the store's own window it stands out.
    const askingBreak = record.needsDecision.includes("noMealBreak") && !decisions.some((made) => made.timeId === record.timeId && made.kind === "noMealBreak");
    if (broken && !askingBreak && broken.overtimeMinutes > kioskSettingsOf(chosenStore!).earlyLateWindowMinutes) {
      flags.push({ text: broken.minutes >= broken.plannedMinutes && !broken.confirmed ? "No unpaid break clocked" : `Worked ${formatDuration(broken.minutes)} of their break`, tone: "amber" });
    }
    const topUp = storeCostable ? (shiftCost?.minimumEngagementHours ?? 0) : 0;
    const paidAs = topUp > 0 ? formatDuration(Math.round((shiftCost!.ordinaryHours + shiftCost!.overtimeHours + topUp) * 60)) : null;
    return { pay, flags, extra, broken, paidAs };
  }

  function renderFlags(flags: Flag[]) {
    if (flags.length === 0) return null;
    return (
      <span className="timesFlags">
        {flags.map((flag, index) => (
          <span key={`${index}|${flag.text}`} className={`timesFlag timesFlag-${flag.tone}`}>
            {flag.text}
          </span>
        ))}
      </span>
    );
  }

  // The full story of one record: every time clocked, how the paid hours came about, and what can be done
  function renderRecordDetails(record: ClockTimeRecordView) {
    if (!zone || !estimates) return null;
    const { pay, extra, broken, paidAs } = factsOf(record);
    return (
      <>
        <div className="timesRow">
          <span className="timesLabel">Clocked</span>
          <span>{clockedWords(zone, record)}</span>
        </div>
        <div className="timesRow">
          <span className="timesLabel">Paid</span>
          <span className={pay.status === "paid" ? "timesPaid" : "timesWaiting"}>
            {pay.status === "paid"
              ? `${formatDuration(pay.paidMinutes)}${pay.unpaidBreakMinutes > 0 ? ` (${formatDuration(pay.unpaidBreakMinutes)} unpaid break taken off)` : ""}${pay.undecided.length > 0 ? " (from the clock until you decide)" : ""}`
              : WAITING_WORDS[pay.status]}
          </span>
        </div>
        {paidAs && (
          <div className="timesRow">
            <span className="timesLabel">Shortest shift</span>
            <span>Paid as {paidAs}, the shortest the award lets you pay</span>
          </div>
        )}
        {broken && (
          <div className="timesRow">
            <span className="timesLabel">Unpaid break</span>
            <span>{workedBreakWords(broken)}</span>
          </div>
        )}
        {extra && (
          <div className="timesRow">
            <span className="timesLabel">Meal break extra</span>
            <span>
              {mealBreakExtraWords(extra)}, {formatCents(extra.cents)}, included in the estimate
            </span>
          </div>
        )}
        {renderRecordActions(record)}
      </>
    );
  }

  function rosteredWords(date: string, staffId: string): string {
    const shift = rosterShifts.find((candidate) => candidate.date === date && candidate.staffId === staffId);
    if (shift) return isWorkedShift(shift) ? shiftWords(shift) : `Away: ${ABSENCE_REASON_LABELS[shift.absence!.reason]}`;
    const addedSince = load.times!.notPublished.find((candidate) => candidate.staffId === staffId && candidate.date === date);
    return addedSince ? `Not on the published roster. Added since: ${shiftWords(addedSince)}` : "Not rostered";
  }

  // Everything waiting for an answer, together at the top whatever day it was
  function renderToAnswer() {
    if (!zone || !estimates || toAnswer.length === 0) return null;
    return (
      <section className="readCard timesDay timesToAnswer" aria-labelledby="timesToAnswerTitle">
        <h2 id="timesToAnswerTitle" className="cardTitle">
          Needs an answer
        </h2>
        <ul className="timesList">
          {toAnswer.map((record) => (
            <li key={record.timeId} id={`answer-${record.timeId}`} className="timesPerson" tabIndex={-1}>
              <p className="timesName">
                {record.fullName} <span className="timesWhen">{dayLabel(record.date)}</span>
              </p>
              {renderFlags(factsOf(record).flags)}
              <div className="timesRow">
                <span className="timesLabel">Rostered</span>
                <span>{rosteredWords(record.date, record.staffId)}</span>
              </div>
              {renderRecordDetails(record)}
            </li>
          ))}
        </ul>
      </section>
    );
  }

  // One clock record as a line that opens. A record waiting for an answer is in full at the top, so its line links there.
  function renderRecordRow(record: ClockTimeRecordView, name: string, removed: boolean, rosteredText: string) {
    if (!zone) return null;
    const { pay, flags, extra, paidAs } = factsOf(record);
    const waiting = toAnswer.includes(record);
    const isOpen = !waiting && openRows.has(record.timeId);
    const cells = (
      <>
        <span className="timesCellName">
          {name}
          {removed && <span className="timesRemoved"> (removed from the Staff list, not in the estimate)</span>}
        </span>
        <span className="timesCell">
          <span className="timesCellLabel">Rostered </span>
          {rosteredText}
        </span>
        <span className="timesCell">
          <span className="timesCellLabel">Clocked </span>
          {clockedSpan(zone, record)}
        </span>
        <span className="timesCell timesCellPaid">
          <span className={`timesCellLabel${pay.status === "paid" ? " timesCellLabelPaid" : ""}`}>Paid </span>
          {pay.status === "paid" ? (paidAs ?? formatDuration(pay.paidMinutes)) : WAITING_SHORT[pay.status]}
          {paidAs && <small>the shortest shift</small>}
        </span>
      </>
    );
    const chips = renderFlags(extra ? [...flags, { text: `Meal break extra ${formatCents(extra.cents)}`, tone: "amber" }] : flags);
    if (waiting) {
      return (
        <li key={record.timeId} className="timesLine">
          <a
            className="timesLineMain"
            href={`#answer-${record.timeId}`}
            onClick={(event) => {
              event.preventDefault();
              const target = document.getElementById(`answer-${record.timeId}`);
              target?.scrollIntoView({ block: "center" });
              target?.focus({ preventScroll: true });
            }}
          >
            {cells}
            <span className="timesLineEnd timesLineEndWords">Answer above</span>
          </a>
        </li>
      );
    }
    return (
      <li key={record.timeId} className="timesLine">
        <button
          type="button"
          className="timesLineMain"
          aria-expanded={isOpen}
          onClick={() => {
            // A form in a row being closed goes with it
            if (isOpen && open?.key === record.timeId) setOpen(null);
            setOpenRows((current) => {
              const next = new Set(current);
              if (!next.delete(record.timeId)) next.add(record.timeId);
              return next;
            });
          }}
        >
          {cells}
          {chips}
          <span className="timesLineEnd timesLineArrow" aria-hidden="true" />
        </button>
        {isOpen && <div className="timesLineDetails">{renderRecordDetails(record)}</div>}
      </li>
    );
  }

  function renderDay(date: string) {
    if (!zone || !estimates) return null;
    const dayRecords = records.filter((record) => record.date === date);
    const dayShifts = rosterShifts.filter((shift) => shift.date === date);
    const people = [...new Set([...dayShifts.map((shift) => shift.staffId), ...dayRecords.map((record) => record.staffId)])];
    const sortedPeople = people
      .map((staffId) => ({ staffId, name: nameOf.get(staffId) ?? dayRecords.find((record) => record.staffId === staffId)?.fullName ?? "Someone", removed: !nameOf.has(staffId) }))
      .sort((left, right) => left.name.localeCompare(right.name));
    return (
      <section key={date} className="timesDay timesDayList" aria-label={dayLabel(date)}>
        <div className="timesDayHead">
          <h2>{dayLabel(date)}</h2>
          {sortedPeople.length === 0 ? (
            <span className="timesDayNone">Nobody rostered or clocked in</span>
          ) : (
            <>
              <span className="timesColumn" aria-hidden="true">Rostered</span>
              <span className="timesColumn" aria-hidden="true">Clocked</span>
              <span className="timesColumn" aria-hidden="true">Paid</span>
            </>
          )}
        </div>
        <ul className="timesList">
          {sortedPeople.flatMap((entry) => {
            const rosteredText = rosteredWords(date, entry.staffId);
            const mine = dayRecords.filter((record) => record.staffId === entry.staffId).sort((left, right) => left.inAt.localeCompare(right.inAt));
            if (mine.length > 0) return mine.map((record) => renderRecordRow(record, entry.name, entry.removed, rosteredText));
            const noClockIn = missing.some((gap) => gap.staffId === entry.staffId && gap.date === date);
            const shift = dayShifts.find((candidate) => candidate.staffId === entry.staffId);
            const away = shift !== undefined && !isWorkedShift(shift);
            const canAdd = noClockIn && !entry.removed && !ownerDecidesFor(profile, selectedStoreId, entry.staffId);
            const formKey = `${date}|${entry.staffId}`;
            const adding = canAdd && open?.kind === "add" && open.key === formKey;
            return [
              <li key={entry.staffId} className="timesLine">
                <div className="timesLineMain">
                  <span className="timesCellName">
                    {entry.name}
                    {entry.removed && <span className="timesRemoved"> (removed from the Staff list, not in the estimate)</span>}
                  </span>
                  <span className="timesCell">
                    <span className="timesCellLabel">Rostered </span>
                    {rosteredText}
                  </span>
                  <span className="timesCell">
                    {!away && <span className="timesCellLabel">Clocked </span>}
                    {noClockIn ? <span className="timesFlag timesFlag-red">No clock in</span> : away ? "" : "Not yet"}
                  </span>
                  {canAdd && !adding && (
                    <button type="button" className="linkButton timesLink timesLineEnd" onClick={() => openForm({ kind: "add", key: formKey })}>
                      Add times<span className="visuallyHidden"> for {entry.name}, {dayLabel(date)}</span>
                    </button>
                  )}
                </div>
                {adding && <div className="timesLineDetails">{renderAddForm(formKey, date, entry.staffId, entry.name.split(" ")[0]!, shift)}</div>}
              </li>,
            ];
          })}
        </ul>
      </section>
    );
  }

  const clockedPeople = estimates?.clocked.cost;
  const difference = estimates ? estimates.clocked.cost.weekCents - estimates.rostered.weekCents : 0;
  const rosterName = rosterWeek?.source === "published" ? "the published roster" : "the draft roster";
  const bandAside =
    ready && storeCostable && estimates ? (
      <div className="rosterCostCard" aria-live="polite">
        <p className="rosterCostCardLabel">Estimated wage cost from clocked times</p>
        <p className="rosterCostCardTotal">{formatCents(estimates.clocked.cost.weekCents)}</p>
        <p className="rosterCostCardSuper">Plus super {formatCents(estimates.clocked.cost.superCents)}</p>
        <p className="rosterCostCardSuper">
          {difference === 0 ? "The same as" : `${formatCents(Math.abs(difference))} ${difference > 0 ? "more" : "less"} than`} {rosterName} ({formatCents(estimates.rostered.weekCents)})
        </p>
        {estimates.clocked.usesRosterForLaterDays && <p className="rosterCostCardSuper">Shifts still to come are counted as rostered</p>}
      </div>
    ) : undefined;

  let subtitle = "";
  if (phase === "ready" && stores.length === 0) subtitle = "No stores yet";
  else if (phase === "ready" && chosenStore && ready) subtitle = `Clock times at ${chosenStore.name}`;

  return (
    <AppFrame activeLabel="Clock times" title="Clock times" subtitle={subtitle} profile={profile} bandAside={bandAside}>
      {phase === "loading" && <p>Loading your clock times</p>}

      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load clock times</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}

      {phase === "ready" && !canManage && (
        <section className="readCard">
          <h2 className="cardTitle">Not available</h2>
          <p>Only owners and managers can see clock times.</p>
        </section>
      )}

      {phase === "ready" && canManage && stores.length === 0 && (
        <section className="readCard">
          <h2 className="cardTitle">No stores yet</h2>
          <p>
            {isOwner ? (
              <>
                Add a store first. <Link to="/stores">Go to stores</Link>
              </>
            ) : (
              <>
                The owner hasn't given you any stores to manage. <OwnerContact ownerEmail={profile?.ownerEmail} task="to add you to a store" />.
              </>
            )}
          </p>
        </section>
      )}

      {phase === "ready" && canManage && stores.length > 0 && (
        <>
          <div className="pageToolbar">
            <StorePicker fieldId="timesStoreSelect" stores={stores} value={selectedStoreId} onChange={pickStore} />

            <div className="rosterWeekBar">
              <button type="button" className="secondaryButton" aria-label="Previous week" onClick={() => setWeekOffset((current) => current - 1)}>
                {"\u2039"}
              </button>
              <p className="rosterWeekLabel" aria-live="polite">
                {formatDay(weekStart, { day: "numeric", month: "short" })} to {formatDay(addDays(weekStart, 6), { day: "numeric", month: "short", year: "numeric" })}
              </p>
              <button type="button" className="secondaryButton" aria-label="Next week" onClick={() => setWeekOffset((current) => current + 1)}>
                {"\u203a"}
              </button>
              {weekOffset !== 0 && (
                <button type="button" className="secondaryButton rosterThisWeek" onClick={() => setWeekOffset(0)}>
                  This week
                </button>
              )}
              <Link className="linkButton" to={`/roster?store=${selectedStoreId}&week=${weekStart}`}>
                Open roster
              </Link>
            </div>
          </div>

          {load.key === key && load.phase === "failed" && (
            <section className="readCard problemCard" role="alert">
              <h2 className="cardTitle">Could not load this week</h2>
              <p>{load.failure}</p>
              <button type="button" className="secondaryButton" onClick={() => setAttempt((count) => count + 1)}>
                Try again
              </button>
            </section>
          )}
          {!ready && !(load.key === key && load.phase === "failed") && <p>Loading your clock times</p>}

          {ready && !zone && (
            <p className="bannerNotice">This store has no state set, so it has no clock times yet. Set its state on the Stores page.</p>
          )}

          {ready && zone && (
            <>
              {staleWords && (
                <p className="bannerProblem" role="alert">
                  {staleWords}
                </p>
              )}
              {savedWords() && (
                <p className="bannerNotice timesSaved" role="status">
                  {savedWords()}
                </p>
              )}
              <div className="weekStrip">
                {toAnswer.length > 0 && (
                  <p className="timesStripWords">
                    <span className="weekStripDot weekStripDot-amber" aria-hidden="true" />
                    {questionCount === 1 ? "1 question to answer" : `${questionCount} questions to answer`}
                  </p>
                )}
                {missingToAdd > 0 && (
                  <p className="timesStripWords">
                    <span className="weekStripDot weekStripDot-red" aria-hidden="true" />
                    {missingToAdd === 1 ? "1 shift has no clock in" : `${missingToAdd} shifts have no clock in`}
                  </p>
                )}
                {toAnswer.length === 0 && missingToAdd === 0 && (
                  <p className="weekStripGood">
                    <span className="weekStripDot weekStripDotGood" aria-hidden="true" />
                    Nothing needs an answer
                  </p>
                )}
                {canAddTimes && addablePeople.length > 0 && !(open?.kind === "add" && open.key === ANY_PERSON) && (
                  <div className="weekStripActions">
                    <button
                      type="button"
                      className="secondaryButton"
                      onClick={() => {
                        setAddPersonId("");
                        openForm({ kind: "add", key: ANY_PERSON });
                      }}
                    >
                      Add missing times
                    </button>
                  </div>
                )}
              </div>
              {open?.kind === "add" && open.key === ANY_PERSON && <div className="timesAddAny">{renderAddForm(ANY_PERSON, firstAddDay, null, null, undefined)}</div>}
              {storeCostable && clockedPeople && clockedPeople.uncostedCount > 0 && (
                <p className="bannerNotice">
                  {clockedPeople.uncostedCount === 1 ? "1 person isn't" : `${clockedPeople.uncostedCount} people aren't`} costed. Check their pay details on the Staff page.
                </p>
              )}
              {storeCostable &&
                estimates?.clocked.problems.map((problem) => (
                  <p key={`${problem.staffId}|${problem.date}|${problem.kind}`} className="bannerNotice">
                    {nameOf.get(problem.staffId) ?? "Someone"} {PROBLEM_WORDS[problem.kind]} ({dayLabel(problem.date)})
                  </p>
                ))}
              {!storeCostable && <p className="bannerNotice">Set this store's award and state on the Stores page to see wage estimates.</p>}
              {renderToAnswer()}
              {days.map((date) => renderDay(date))}
              <details className="howBlock">
                <summary>How these are worked out</summary>
                <ul>
                  {rosterWords !== "" && <li>{rosterWords}</li>}
                  {load.times?.rosterLocked && <li>This week's roster is locked. Clock times can still be corrected, and every change is kept in History.</li>}
                  <li>People are paid from the real clock times unless you chose otherwise. Meal breaks are unpaid and rest breaks are paid.</li>
                  <li>Part minutes go in the person's favour, so a finish shown as 5:31pm can be paid up to 5:32pm.</li>
                  <li>A clock in with no shift costs nothing until you approve it, and a missing clock out costs nothing until you set the finish.</li>
                  {storeCostable && estimates?.clocked.usesRosterForLaterDays && <li>Today and later days use the roster until people clock in.</li>}
                </ul>
              </details>
            </>
          )}
        </>
      )}
    </AppFrame>
  );
}

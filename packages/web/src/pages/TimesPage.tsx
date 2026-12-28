import { kioskSettingsOf } from "@eebra/core/clock-times";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { noteWords } from "@eebra/core/clock-inbox";
import { mealBreakExtraFrom, type TypedTimes } from "@eebra/core/clock-corrections";
import {
  clockedShiftCostOf,
  costClockedWeek,
  mealBreakExtraOf,
  mealBreakExtraWords,
  notCountedYetWords,
  recordPay,
  shiftsWithNoClockIn,
  workedBreakOf,
  workedBreakWords,
  type PayDecision,
} from "@eebra/core/clock-pay";
import { localMomentIn } from "@eebra/core/kiosk";
import { addedOnOf, costRosterWeek, peopleInWeek } from "@eebra/core/roster-cost";
import { addDays, isCalendarDate, isWithinWeek, weekDates, weekStartFor } from "@eebra/core/roster-week";
import { ABSENCE_REASON_LABELS, isWorkedShift } from "@eebra/core/shift-absence";
import { rosterUsedWords, type RosteredShift } from "@eebra/core/rostered-side";
import { formatDuration } from "@eebra/core/shift-math";
import { AppFrame } from "../components/AppFrame";
import { NoStoresYet } from "../components/NoStoresYet";
import { ClockAnswerForm, ClockHistory, ClockTimesForm, NotWorkedForm, typedTimesOf } from "../components/ClockForms";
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
  type ClockDecisionKind,
  type ClockTimeRecordView,
  type ClockTimesWeekView,
  type ShiftTemplateView,
  type StaffView,
} from "../api-client";
import { OWNER_DECIDES_WORDS } from "@eebra/core/manager-access";
import { ownerDecidesFor } from "../own-items";
import { formatCents, describeFailure, weeksBetween, PROBLEM_WORDS, WAITING_SHORT, WAITING_WORDS, toPayRecord, clockedSpan, clockedWords, shiftWords, type Flag, flagsOf, ANY_PERSON, timesInForce, answerWords, type OpenForm } from "../components/times/times-words";
import "./stores-page.css";
import "./roster-page.css";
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
    const people = peopleInWeek(load.staff, weekStart, [...shifts, ...load.times.records], addedOnOf(load.staff, zone));
    const base = { store: chosenStore, weekStart, people, shifts, templatePaidMinutes };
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
  const hasDayOff = (staffId: string, date: string) => (load.times?.approvedLeave ?? []).some((one) => one.staffId === staffId && one.startDate <= date && one.endDate >= date);
  const missingToAdd = missing.filter(
    (gap) =>
      nameOf.has(gap.staffId) &&
      !hasDayOff(gap.staffId, gap.date) &&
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
            // They may have come in anyway, so times can still be added
            const dayOff = !away && hasDayOff(entry.staffId, date);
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
                    {!away && !dayOff && <span className="timesCellLabel">Clocked </span>}
                    {dayOff ? "Approved day off" : noClockIn ? <span className="timesFlag timesFlag-red">No clock in</span> : away ? "" : "Not yet"}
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
  const notCounted = estimates ? notCountedYetWords(estimates.clocked.notCountedYet) : null;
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
        {notCounted && <p className="rosterCostCardSuper">{notCounted}</p>}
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

      {phase === "ready" && canManage && stores.length === 0 && <NoStoresYet isOwner={isOwner} ownerEmail={profile?.ownerEmail} why="Clock times come from the staff at a store." />}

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
              <p className="timesRoundingNote">Paid can be a minute or two over the times shown. Part minutes are rounded in the person's favour.</p>
              <details className="howBlock">
                <summary>How these are worked out</summary>
                <ul>
                  {rosterWords !== "" && <li>{rosterWords}</li>}
                  {load.times?.rosterLocked && <li>This week's roster is locked. Clock times can still be corrected, and every change is kept in History.</li>}
                  <li>People are paid from the real clock times unless you chose otherwise. Meal breaks are unpaid and rest breaks are paid.</li>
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

import { breakWords, longRestBreakMinutes, oddMealBreaks } from "@eebra/core/clock-times";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { decidedWords, timeWords } from "@eebra/core/clock-inbox";
import { costClockedWeek, recordPay, shiftsWithNoClockIn, type ClockedProblem, type PayClockRecord, type RecordPay } from "@eebra/core/clock-pay";
import { localMomentIn, type StoreTimeZone } from "@eebra/core/kiosk";
import { costRosterWeek } from "@eebra/core/roster-cost";
import { addDays, isCalendarDate, weekDates, weekStartFor } from "@eebra/core/roster-week";
import { ABSENCE_REASON_LABELS, isWorkedShift } from "@eebra/core/shift-absence";
import { rosterUsedWords, type RosteredShift } from "@eebra/core/rostered-side";
import { formatClockTime, formatDuration, measureShift } from "@eebra/core/shift-math";
import { AppFrame } from "../components/AppFrame";
import { OwnerContact } from "../components/OwnerContact";
import { StorePicker } from "../components/StorePicker";
import { useOwnerStores } from "../hooks/use-owner-stores";
import { dayLabel, formatDay, localToday } from "../dates";
import {
  fetchClockTimes,
  fetchShiftTemplates,
  fetchStaff,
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
  tooLong: "has clock times longer than a day, which can't be costed. Check the times in the inbox",
  otherWeek: "has a shift that started in the week next to this one, so it is costed in that week",
  clocksChanged: "worked across a daylight saving change, so this estimate may be out by up to an hour",
};

const WAITING_WORDS: Record<Exclude<RecordPay["status"], "paid">, string> = {
  stillIn: "Still clocked in",
  waitingApproval: "No shift: waiting for approval, not paid yet",
  notApproved: "Not approved, not paid",
  waitingFinish: "No clock out: waiting for a finish time, not paid yet",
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
  };
}

// "8:51am to 1:04pm, meal break 12:00pm to 12:30pm"
function clockedWords(zone: StoreTimeZone, record: ClockTimeRecordView): string {
  const finish = record.outAt ? timeWords(zone, record.outAt) : record.status === "open" && !record.forgotten ? "now" : "no clock out";
  const breaks = record.breaks.map((piece) => `${breakWords(piece.kind)} ${timeWords(zone, piece.startAt)} to ${piece.endAt ? timeWords(zone, piece.endAt) : "now"}`);
  return [`${timeWords(zone, record.inAt)} to ${finish}`, ...breaks].join(", ");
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
  const waiting = (kind: ClockTimeRecordView["needsDecision"][number]) => record.needsDecision.includes(kind) && !decided.has(kind);
  if (record.rostered === null) flags.push({ text: waiting("unrostered") ? "No shift, to approve" : "No shift", tone: waiting("unrostered") ? "red" : "teal" });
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
  if (record.overstayMinutesNow !== null) flags.push({ text: `${formatDuration(record.overstayMinutesNow)} past their finish`, tone: "red" });
  return flags;
}

export function TimesPage() {
  const { phase, failure, profile, isOwner, canManage, stores, selectedStoreId, pickStore, retry } = useOwnerStores();
  const chosenStore = stores.find((option) => option.storeId === selectedStoreId);
  const [weekOffset, setWeekOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<WeekLoad>(NO_LOAD);
  const [searchParams, setSearchParams] = useSearchParams();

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
      if (document.visibilityState === "visible") setAttempt((count) => count + 1);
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
    const clocked = costClockedWeek({
      ...base,
      zone,
      records: load.times.records.map(toPayRecord),
      decisions: load.times.decisions,
      rosterTicks: [...shifts, ...notPublished],
      today: localMomentIn(zone, nowMillis).date,
      nowMillis,
    });
    return { rostered, clocked, nowMillis };
  }, [ready, chosenStore, zone, load, weekStart]);

  const storeCostable = !!chosenStore && chosenStore.awardCode !== null && chosenStore.jurisdiction !== null;
  const nameOf = new Map(load.staff.map((member) => [member.staffId, member.fullName]));
  const records = ready ? load.times!.records : [];
  const decisions = ready ? load.times!.decisions : [];
  const rosterShifts = ready ? load.times!.shifts.filter((shift) => days.includes(shift.date)) : [];
  const rosterWeek = ready ? load.times!.rosterWeek : null;
  const rosterWords = rosterWeek ? rosterUsedWords([{ ...rosterWeek, hasShifts: rosterShifts.length > 0 }]) : "";
  const missing = ready && zone && estimates ? shiftsWithNoClockIn(zone, rosterShifts, records.map(toPayRecord), estimates.nowMillis) : [];
  // Only this week's days: the records either side are read for the estimate
  const waitingCount = records.filter((record) => days.includes(record.date) && !ownerDecidesFor(profile, selectedStoreId, record.staffId)).reduce(
    (sum, record) => sum + record.needsDecision.filter((kind) => !decisions.some((decision) => decision.timeId === record.timeId && decision.kind === kind)).length,
    0,
  );

  function renderDay(date: string) {
    if (!zone || !estimates) return null;
    const dayRecords = records.filter((record) => record.date === date);
    const dayShifts = rosterShifts.filter((shift) => shift.date === date);
    const people = [...new Set([...dayShifts.map((shift) => shift.staffId), ...dayRecords.map((record) => record.staffId)])];
    const sortedPeople = people
      .map((staffId) => ({ staffId, name: nameOf.get(staffId) ?? dayRecords.find((record) => record.staffId === staffId)?.fullName ?? "Someone", removed: !nameOf.has(staffId) }))
      .sort((left, right) => left.name.localeCompare(right.name));
    return (
      <section key={date} className="readCard timesDay">
        <h2 className="cardTitle">{dayLabel(date)}</h2>
        {sortedPeople.length === 0 && <p className="timesQuiet">Nobody rostered or clocked in</p>}
        <ul className="timesList">
          {sortedPeople.map((entry) => {
            const shift = dayShifts.find((candidate) => candidate.staffId === entry.staffId);
            const mine = dayRecords.filter((record) => record.staffId === entry.staffId).sort((left, right) => left.inAt.localeCompare(right.inAt));
            const noClockIn = missing.some((gap) => gap.staffId === entry.staffId && gap.date === date);
            const addedSince = load.times!.notPublished.find((candidate) => candidate.staffId === entry.staffId && candidate.date === date);
            let rosteredText = addedSince ? `Not on the published roster. Added since: ${shiftWords(addedSince)}` : "Not rostered";
            if (shift && !isWorkedShift(shift)) rosteredText = `Away: ${ABSENCE_REASON_LABELS[shift.absence!.reason]}`;
            else if (shift) rosteredText = shiftWords(shift);
            return (
              <li key={entry.staffId} className="timesPerson">
                <p className="timesName">
                  {entry.name}
                  {entry.removed && <span className="timesRemoved"> (removed from the Staff list, not in the estimate)</span>}
                </p>
                <div className="timesRow">
                  <span className="timesLabel">Rostered</span>
                  <span>{rosteredText}</span>
                </div>
                {mine.length === 0 && (
                  <div className="timesRow">
                    <span className="timesLabel">Clocked</span>
                    <span>{noClockIn ? <span className="timesFlag timesFlag-red">No clock in</span> : "Not yet"}</span>
                  </div>
                )}
                {mine.map((record) => {
                  const pay = recordPay(toPayRecord(record), decisions, estimates.nowMillis);
                  const flags = flagsOf(record, decisions);
                  const made = decisions.filter((decision) => decision.timeId === record.timeId);
                  return (
                    <div key={record.timeId} className="timesRecord">
                      <div className="timesRow">
                        <span className="timesLabel">Clocked</span>
                        <span>{clockedWords(zone, record)}</span>
                      </div>
                      {flags.length > 0 && (
                        <p className="timesFlags">
                          {flags.map((flag) => (
                            <span key={flag.text} className={`timesFlag timesFlag-${flag.tone}`}>
                              {flag.text}
                            </span>
                          ))}
                        </p>
                      )}
                      {made.length < record.needsDecision.length && ownerDecidesFor(profile, selectedStoreId, record.staffId) && (
                        <p className="timesDecision">{OWNER_DECIDES_WORDS}</p>
                      )}
                      {made.map((decision) => (
                        <p key={decision.kind} className="timesDecision">
                          {decidedWords(
                            { kind: decision.kind, timeZone: zone, inAt: record.inAt, outAt: record.outAt, rosteredStartAt: record.rostered?.startAt ?? null, rosteredEndAt: record.rostered?.endAt ?? null },
                            decision.choice,
                            decision.finishAt,
                          )}{" "}
                          by {decision.decidedByEmail}
                          {decision.reason ? `: ${decision.reason}` : ""}
                        </p>
                      ))}
                      <div className="timesRow">
                        <span className="timesLabel">Paid</span>
                        <span className={pay.status === "paid" ? "timesPaid" : "timesWaiting"}>
                          {pay.status === "paid"
                            ? `${formatDuration(pay.paidMinutes)}${pay.unpaidBreakMinutes > 0 ? `, less ${formatDuration(pay.unpaidBreakMinutes)} unpaid break` : ""}${pay.undecided.length > 0 ? " (from the clock until you decide)" : ""}`
                            : WAITING_WORDS[pay.status]}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </li>
            );
          })}
        </ul>
      </section>
    );
  }

  const clockedPeople = estimates?.clocked.cost;
  const difference = estimates ? estimates.clocked.cost.weekCents - estimates.rostered.weekCents : 0;
  const bandAside =
    ready && storeCostable && estimates ? (
      <div className="timesCostCard" aria-live="polite">
        <p className="timesCostLabel">Estimated wage cost from clocked times</p>
        <p className="timesCostValue">{formatCents(estimates.clocked.cost.weekCents)}</p>
        <p className="timesCostLine">Plus super {formatCents(estimates.clocked.cost.superCents)}</p>
        <p className="timesCostLine">
          {rosterWeek?.source === "published" ? "Published roster" : "Draft roster"} estimate {formatCents(estimates.rostered.weekCents)}, difference {difference >= 0 ? "+" : "\u2212"}
          {formatCents(Math.abs(difference))}
        </p>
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
              <button type="button" className="secondaryButton" onClick={() => setWeekOffset(0)}>
                This week
              </button>
            )}
            <Link className="linkButton" to={`/roster?store=${selectedStoreId}&week=${weekStart}`}>
              Open roster
            </Link>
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
              {waitingCount > 0 && (
                <p className="bannerNotice">
                  {waitingCount === 1 ? "1 clock time needs" : `${waitingCount} clock times need`} a decision.{" "}
                  <Link to="/inbox">Open the inbox</Link>
                </p>
              )}
              {rosterWords !== "" && <p className="timesQuiet">{rosterWords}</p>}
              {storeCostable && estimates && (
                <div className="timesNotes">
                  {estimates.clocked.usesRosterForLaterDays && (
                    <p className="timesQuiet">Today and later days use the roster until people clock in, so the two estimates only differ by what has happened so far.</p>
                  )}
                  <p className="timesQuiet">
                    Paid from the real clock times unless you chose otherwise in the inbox. Meal breaks are unpaid and rest breaks are paid. Clock ins with no
                    shift cost nothing until approved, and a missing clock out until you set the finish.
                  </p>
                  {clockedPeople && clockedPeople.uncostedCount > 0 && (
                    <p className="bannerNotice">
                      {clockedPeople.uncostedCount === 1 ? "1 person isn't" : `${clockedPeople.uncostedCount} people aren't`} costed. Check their pay details on the Staff page.
                    </p>
                  )}
                  {estimates.clocked.problems.map((problem) => (
                    <p key={`${problem.staffId}|${problem.date}|${problem.kind}`} className="bannerNotice">
                      {nameOf.get(problem.staffId) ?? "Someone"} {PROBLEM_WORDS[problem.kind]} ({dayLabel(problem.date)})
                    </p>
                  ))}
                </div>
              )}
              {!storeCostable && <p className="bannerNotice">Set this store's award and state on the Stores page to see wage estimates.</p>}
              {days.map((date) => renderDay(date))}
            </>
          )}
        </>
      )}
    </AppFrame>
  );
}

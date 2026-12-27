import { AWARDS } from "./awards/base-rate.ts";
import type { DecisionChoice } from "./clock-inbox.ts";
import { PAID_BREAK_UNDER_MINUTES, isStaleOpen, isUnpaidBreak, type ClockBreak, type DecisionKind } from "./clock-times.ts";
import { localMomentIn, type StoreTimeZone } from "./kiosk.ts";
import { costRosterWeek, type RosterCost, type RosterCostInput, type RosterCostShift } from "./roster-cost.ts";
import { isWithinWeek } from "./roster-week.ts";
import { isWorkedShift } from "./shift-absence.ts";
import { formatClockTime, formatDuration } from "./shift-math.ts";
import type { MealBreakPenalty, WeekShiftCost } from "./awards/week-cost.ts";

// Clocked times into pay: which part of each clock record is paid once a manager's decisions are applied, and
// the wage engine inputs built from them, so a week can be costed from what people actually worked with the same
// engine as the roster. Pure, so the API and the website share it. Nothing here changes a saved time.
//
// The rules (sources.md "Clock times", and the inbox decisions):
// 1. Pay from the real clock in and to the real clock out unless a manager chose the rostered start or finish.
//    A decision not made yet pays the real times, which never understates.
// 2. A clock in with no rostered shift costs nothing until a manager approves it. Not approved stays on record at $0.
// 3. A record closed with no clock out costs nothing until a manager sets the finish. A break still going then
//    ends at that finish.
// 4. Someone still clocked in costs nothing yet.
// 5. Times are to the minute, always in the person's favour: the start rounds down, the finish rounds up and an
//    unpaid break rounds down.
// 6. A meal break comes off whatever its length and a rest break is paid whatever its length, since the person said
//    which it was on the kiosk. A long rest break is only shown to a manager (longRestBreakMinutes), never cut.
//    A break saved before breaks had a kind is counted as a paid rest break when shorter than 30 minutes, since
//    every award's unpaid meal break is at least that long. That may overstate but never understates.
// 7. Records of one rostered shift with gaps of an hour or less between them (clocked out for a meal and back in)
//    are one shift for the engine, a gap of 30 minutes or more an unpaid break. A longer gap starts a separate
//    shift, so the minimum shift length, split shift and separate block overtime rules see it.
// 8. A clock in with no rostered shift is outside the roster, so for awards that pay work outside the roster as
//    overtime the whole shift is overtime once approved (Fast Food 20.2, 20.3, Restaurant 23.1(a), 10.13(b)(iii),
//    Hospitality 10.13(b)(iii); the award data says who).
// 9. The engine is given the roster's start and finish as saved on the record at clock in, so awards that pay work
//    before the rostered start or after the rostered finish as overtime do so (Fast Food, Restaurant and
//    Hospitality; the award data says who). A later roster change never moves that.
// 10. Working through part of the roster's unpaid break is told to the engine too, which pays it as overtime once it
//    takes a full or part timer past their rostered (or agreed) paid hours. No award gives a few minutes' grace, so
//    every whole minute counts. Seconds don't: a break of 29 minutes 40 on the clock is a full 30 minute break.

export { PAID_BREAK_UNDER_MINUTES };
// Records of one rostered shift further apart than this are separate shifts (the longest meal break any award allows)
export const SAME_SHIFT_GAP_MINUTES = 60;
// The engine reads a shift as at most a day long
const LONGEST_SHIFT_MINUTES = 24 * 60;
const MINUTE = 60000;

export interface PayClockRecord {
  // The day of the rostered shift, or the store date at clock in when unrostered
  date: string;
  staffId: string;
  timeId: string;
  inAt: string;
  breaks: ClockBreak[];
  outAt: string | null;
  status: "open" | "closed" | "noClockOut";
  rostered: { date: string; startTime: string; endTime: string; unpaidBreakMinutes: number; startAt: string; endAt: string } | null;
  // What the record says a manager has to decide
  needsDecision: DecisionKind[];
  // A manager marked it as not worked (clocked or added by mistake): kept on record, costs nothing
  notWorked?: boolean;
  // A manager added it, so there is nothing to approve when it has no rostered shift
  added?: boolean;
}

export interface PayDecision {
  timeId: string;
  kind: DecisionKind;
  choice: DecisionChoice;
  finishAt: string | null;
}

// paid: costed. stillIn: clocked in now. waitingApproval: no rostered shift and not approved yet.
// notApproved: a manager chose not to approve it. waitingFinish: no clock out and no finish set yet.
// notWorked: a manager marked it as clocked or added by mistake.
export type RecordPayStatus = "paid" | "stillIn" | "waitingApproval" | "notApproved" | "waitingFinish" | "notWorked";

export interface RecordPay {
  status: RecordPayStatus;
  // Rounded to the minute in the person's favour; null unless paid
  paidStartAt: string | null;
  paidEndAt: string | null;
  unpaidBreakMinutes: number;
  paidMinutes: number;
  // Where the paid start and finish came from
  startFrom: "clockIn" | "rostered";
  endFrom: "clockOut" | "rostered" | "setFinish" | null;
  // Early starts, late finishes and times a tablet kept that no manager has decided yet, paid from the saved times meanwhile
  undecided: DecisionKind[];
}

function floorMinute(millis: number): number {
  return Math.floor(millis / MINUTE) * MINUTE;
}

function ceilMinute(millis: number): number {
  return Math.ceil(millis / MINUTE) * MINUTE;
}

// Unpaid break time inside [start, end], in milliseconds. Which breaks come off: isUnpaidBreak.
function unpaidBreakMillis(breaks: readonly ClockBreak[], breakEndFallback: number, start: number, end: number): number {
  let total = 0;
  for (const piece of breaks) {
    const from = Date.parse(piece.startAt);
    const to = piece.endAt ? Date.parse(piece.endAt) : breakEndFallback;
    if (!(to > from)) continue;
    if (!isUnpaidBreak(piece, to)) continue;
    // Rounded in the person's favour: the break starts on the next minute and ends on the last one
    const clippedFrom = Math.max(ceilMinute(from), start);
    const clippedTo = Math.min(floorMinute(to), end);
    if (clippedTo > clippedFrom) total += clippedTo - clippedFrom;
  }
  return total;
}

// How long finished times come to, rounded the way recordPay rounds them, so a form shows the same minutes Clock times will
export function workOfTimes(times: { inAt: string; outAt: string; breaks: readonly ClockBreak[] }): { spanMinutes: number; unpaidMinutes: number; workMinutes: number } {
  const out = Date.parse(times.outAt);
  const start = floorMinute(Date.parse(times.inAt));
  const end = Math.max(start, ceilMinute(out));
  const spanMinutes = (end - start) / MINUTE;
  const unpaidMinutes = Math.min(spanMinutes, Math.floor(unpaidBreakMillis(times.breaks, out, start, end) / MINUTE));
  return { spanMinutes, unpaidMinutes, workMinutes: spanMinutes - unpaidMinutes };
}

const NOT_PAID = { paidStartAt: null, paidEndAt: null, unpaidBreakMinutes: 0, paidMinutes: 0, undecided: [] as DecisionKind[] };

// What one clock record pays once the decisions made on it are applied. decisions may hold other records' too.
// Both must be the ones in force (clock-corrections.ts): the record with any correction applied, and only the latest
// answer of each kind that is still about those times.
export function recordPay(record: PayClockRecord, decisions: readonly PayDecision[], nowMillis: number): RecordPay {
  const mine = new Map<DecisionKind, PayDecision>();
  for (const decision of decisions) {
    if (decision.timeId === record.timeId) mine.set(decision.kind, decision);
  }
  const early = mine.get("earlyStart");
  const late = mine.get("lateFinish");
  const startFrom = early?.choice === "rostered" && record.rostered ? "rostered" : "clockIn";

  if (record.notWorked) return { ...NOT_PAID, status: "notWorked", startFrom, endFrom: null };
  if (record.status === "open" && !isStaleOpen(record, nowMillis)) {
    return { ...NOT_PAID, status: "stillIn", startFrom, endFrom: null };
  }
  if (record.rostered === null && !record.added) {
    const approval = mine.get("unrostered");
    if (approval?.choice === "reject") return { ...NOT_PAID, status: "notApproved", startFrom, endFrom: null };
    if (approval?.choice !== "approve") return { ...NOT_PAID, status: "waitingApproval", startFrom, endFrom: null };
  }

  let endAt: number;
  let endFrom: RecordPay["endFrom"];
  if (record.outAt !== null) {
    const toRoster = late?.choice === "rostered" && record.rostered !== null;
    endAt = toRoster ? Date.parse(record.rostered!.endAt) : Date.parse(record.outAt);
    endFrom = toRoster ? "rostered" : "clockOut";
  } else {
    const finish = mine.get("missingClockOut");
    if (finish?.choice !== "setFinish" || !finish.finishAt) return { ...NOT_PAID, status: "waitingFinish", startFrom, endFrom: null };
    endAt = Date.parse(finish.finishAt);
    endFrom = "setFinish";
  }
  const realEnd = record.outAt !== null ? Date.parse(record.outAt) : endAt;
  const rawStart = startFrom === "rostered" ? Date.parse(record.rostered!.startAt) : Date.parse(record.inAt);

  const start = floorMinute(rawStart);
  const end = Math.max(start, ceilMinute(endAt));
  const unpaid = Math.floor(unpaidBreakMillis(record.breaks, realEnd, start, end) / MINUTE);
  const spanMinutes = (end - start) / MINUTE;
  const undecided: DecisionKind[] = [];
  if (record.rostered && !early && isAsked(record, "earlyStart")) undecided.push("earlyStart");
  if (record.rostered && !late && isAsked(record, "lateFinish")) undecided.push("lateFinish");
  if (!mine.has("tabletTime") && isAsked(record, "tabletTime")) undecided.push("tabletTime");
  return {
    status: "paid",
    paidStartAt: new Date(start).toISOString(),
    paidEndAt: new Date(end).toISOString(),
    unpaidBreakMinutes: Math.min(unpaid, spanMinutes),
    paidMinutes: Math.max(0, spanMinutes - unpaid),
    startFrom,
    endFrom,
    undecided,
  };
}

function isAsked(record: PayClockRecord, kind: DecisionKind): boolean {
  return record.needsDecision.includes(kind);
}


// Something about clocked times the engine could not be told exactly, in plain terms for the page
export interface ClockedProblem {
  staffId: string;
  date: string;
  kind:
    // Started the day before the rostered day (just before midnight), so work outside the roster isn't costed as overtime
    | "rosterDayDiffers"
    // Longer than a day, which the engine can't cost
    | "tooLong"
    // Starts in a different week, so it is costed in that week
    | "otherWeek"
    // Worked across a daylight saving change, so the estimate may be out by up to an hour
    | "clocksChanged";
}

export interface ClockedShift extends RosterCostShift {
  // The clock records it was made from
  timeIds: string[];
  clockedPaidMinutes: number;
  // The rostered day the records belong to (the shift itself is dated by when it started)
  recordDate: string;
}

// Roster ticks the clocked shift keeps (extra hours agreed, no school, day off moved): from the roster shift that day
export type RosterTicks = Pick<RosterCostShift, "staffId" | "date" | "extraHoursAgreed" | "noSchoolToday" | "dayOffMoved" | "absence">;

// A one minute roster window away from the shift, so the engine reads every minute of an unrostered shift as outside
// the roster. Starts on the shift's own day at midnight, or at 11:59pm for a shift starting at midnight.
function noRosterWindow(startTime: string): { rosteredStartTime: string; rosteredEndTime: string } {
  return startTime === "00:00" ? { rosteredStartTime: "23:59", rosteredEndTime: "00:00" } : { rosteredStartTime: "00:00", rosteredEndTime: "00:01" };
}

// Every break taken inside one piece of work, paid or not, for the engine's late or missed meal break extra. Minutes are
// whole ones actually taken (a 29 minute 50 second break is 29), the same as the length shown to a manager.
function breaksTaken(zone: StoreTimeZone, piece: PaidPiece): { startTime: string; minutes: number }[] {
  return piece.record.breaks.flatMap((one) => {
    const from = Date.parse(one.startAt);
    const to = one.endAt ? Date.parse(one.endAt) : piece.end;
    if (from < piece.start || from >= piece.end) return [];
    return [{ startTime: localMomentIn(zone, from).time, minutes: Math.max(0, Math.floor((to - from) / MINUTE)) }];
  });
}

// Time inside one piece they were not working, in milliseconds: unpaid breaks, and a rest break long enough to have
// been their meal break under the wrong button (paid in full, but nobody worked through it)
function offWorkMillis(piece: PaidPiece): number {
  return piece.record.breaks.reduce((sum, one) => {
    const from = Math.max(Date.parse(one.startAt), piece.start);
    const to = Math.min(one.endAt ? Date.parse(one.endAt) : piece.end, piece.end);
    const long = to - from >= PAID_BREAK_UNDER_MINUTES * MINUTE;
    return to > from && (long || isUnpaidBreak(one, to)) ? sum + to - from : sum;
  }, 0);
}

// When a paid piece really started and ended, to the second. Its paid times are rounded to the minute in the person's
// favour, which would make the time between two pieces look up to two minutes shorter than it was. Where the paid time
// is the roster's instead of the clock's, that is the edge.
export function realEdges(record: PayClockRecord, start: number, end: number): { realStart: number; realEnd: number } {
  const inAt = Date.parse(record.inAt);
  const outAt = record.outAt === null ? end : Date.parse(record.outAt);
  return { realStart: floorMinute(inAt) === start ? inAt : start, realEnd: ceilMinute(outAt) === end ? outAt : end };
}

interface PaidPiece {
  record: PayClockRecord;
  start: number;
  end: number;
  unpaidBreakMinutes: number;
}

// The wage engine shifts made from paid clock records. Records of one rostered shift close together become one shift.
export function clockedShifts(
  zone: StoreTimeZone,
  records: readonly PayClockRecord[],
  decisions: readonly PayDecision[],
  rosterTicks: readonly RosterTicks[],
  nowMillis: number,
): { shifts: ClockedShift[]; problems: ClockedProblem[] } {
  const groups = new Map<string, PaidPiece[]>();
  for (const record of records) {
    const pay = recordPay(record, decisions, nowMillis);
    if (pay.status !== "paid" || pay.paidMinutes <= 0) continue;
    const key = record.rostered
      ? `${record.staffId}|${record.rostered.date}|${record.rostered.startAt}`
      : `${record.staffId}|unrostered|${record.timeId}`;
    const group = groups.get(key) ?? [];
    group.push({ record, start: Date.parse(pay.paidStartAt!), end: Date.parse(pay.paidEndAt!), unpaidBreakMinutes: pay.unpaidBreakMinutes });
    groups.set(key, group);
  }

  // Pieces of one rostered shift close enough together to be one shift, with the gaps as breaks
  const runs: PaidPiece[][] = [];
  for (const group of groups.values()) {
    group.sort((left, right) => left.start - right.start);
    let run: PaidPiece[] = [];
    let runEnd = 0;
    for (const piece of group) {
      if (run.length > 0 && piece.start - runEnd > SAME_SHIFT_GAP_MINUTES * MINUTE) {
        runs.push(run);
        run = [];
      }
      run.push(piece);
      runEnd = run.length === 1 ? piece.end : Math.max(runEnd, piece.end);
    }
    if (run.length > 0) runs.push(run);
  }

  // A rostered shift worked in pieces too far apart to be one shift had its break in between
  const runsOf = new Map<string, number>();
  const rosteredKey = (record: PayClockRecord) => `${record.staffId}|${record.rostered?.startAt}`;
  for (const run of runs) runsOf.set(rosteredKey(run[0]!.record), (runsOf.get(rosteredKey(run[0]!.record)) ?? 0) + 1);

  const shifts: ClockedShift[] = [];
  const problems: ClockedProblem[] = [];
  for (const run of runs) {
    const first = run[0]!;
    const start = first.start;
    let end = start;
    let unpaid = 0;
    let realEnd = realEdges(first.record, first.start, first.end).realEnd;
    let awayMillis = 0;
    const gaps: { startTime: string; minutes: number }[] = [];
    for (const piece of run) {
      // The time between two records is a break: unpaid from 30 minutes, like a clocked break. Records never overlap
      // (one open record a person), and the span only ever grows, so no time is counted twice.
      // How long they were really away decides whether it counts, as for a clocked break; what comes off is whole minutes.
      const gap = (piece.start - end) / MINUTE;
      const edges = realEdges(piece.record, piece.start, piece.end);
      const away = Math.max(0, edges.realStart - realEnd);
      if (gap > 0 && away >= PAID_BREAK_UNDER_MINUTES * MINUTE) unpaid += gap;
      if (gap > 0) gaps.push({ startTime: localMomentIn(zone, end).time, minutes: Math.floor(away / MINUTE) });
      awayMillis += away;
      realEnd = Math.max(realEnd, edges.realEnd);
      unpaid += piece.unpaidBreakMinutes;
      end = Math.max(end, piece.end);
    }
    const { staffId } = first.record;
    const rostered = first.record.rostered;
    const startLocal = localMomentIn(zone, start);
    const endLocal = localMomentIn(zone, end);
    const spanMinutes = (end - start) / MINUTE;
    if (spanMinutes > LONGEST_SHIFT_MINUTES) {
      problems.push({ staffId, date: first.record.date, kind: "tooLong" });
      continue;
    }
    if (spanMinutes - unpaid <= 0) continue;
    if (startLocal.offsetMinutes !== endLocal.offsetMinutes) problems.push({ staffId, date: first.record.date, kind: "clocksChanged" });
    const shift: ClockedShift = {
      staffId,
      date: startLocal.date,
      startTime: startLocal.time,
      endTime: endLocal.time,
      unpaidBreakMinutes: unpaid,
      clockedPaidMinutes: spanMinutes - unpaid,
      timeIds: run.map((piece) => piece.record.timeId),
      recordDate: first.record.date,
      // What was really taken, so awards that pay extra for a late or missed meal break can cost it. The time between
      // two records of one shift is a break too. A break offered and declined is only ever a manager's word.
      mealBreaks: {
        taken: [...run.flatMap((piece) => breaksTaken(zone, piece)), ...gaps],
        ...(run.some((piece) => decisions.some((made) => made.timeId === piece.record.timeId && made.kind === "noMealBreak" && made.choice === "declined"))
          ? { offeredAndDeclined: true }
          : {}),
      },
    };
    if (!rostered) {
      Object.assign(shift, noRosterWindow(shift.startTime));
    } else {
      if (startLocal.date === rostered.date) {
        shift.rosteredStartTime = rostered.startTime;
        shift.rosteredEndTime = rostered.endTime;
      } else {
        problems.push({ staffId, date: first.record.date, kind: "rosterDayDiffers" });
      }
      // Real minutes, not the clock face's: the shift itself is costed that way on the nights the clocks change
      const rosteredPaid = Math.max(0, (Date.parse(rostered.endAt) - Date.parse(rostered.startAt)) / MINUTE - rostered.unpaidBreakMinutes);
      const ticks = rosterTicks.find((entry) => entry.staffId === staffId && entry.date === rostered.date && !entry.absence);
      if (ticks?.extraHoursAgreed) {
        shift.extraHoursAgreed = true;
        // What was agreed in writing is the rostered shift, never whatever was clocked
        shift.agreedPaidMinutes = rosteredPaid;
      }
      const planned = rostered.unpaidBreakMinutes;
      const offWork = (run.reduce((sum, piece) => sum + offWorkMillis(piece), 0) + awayMillis) / MINUTE;
      const worked = planned - Math.ceil(offWork);
      if (worked > 0 && runsOf.get(rosteredKey(first.record)) === 1) {
        const confirmed = run.some((piece) => decisions.some((made) => made.timeId === piece.record.timeId && made.kind === "noMealBreak"));
        shift.workedBreak = { minutes: worked, plannedMinutes: planned, rosteredPaidMinutes: rosteredPaid, confirmed };
      }
      if (ticks?.noSchoolToday) shift.noSchoolToday = true;
      if (ticks?.dayOffMoved) shift.dayOffMoved = true;
    }
    shifts.push(shift);
  }
  shifts.sort((left, right) => left.date.localeCompare(right.date) || left.startTime.localeCompare(right.startTime));
  return { shifts, problems };
}

export interface ClockedWeekInput extends RosterCostInput {
  zone: StoreTimeZone;
  // Clock records with a record date from the day before the week to the day after it: a record's shift can start
  // the day before its rostered day (clocked in just before midnight) or the day after (clocked in late past midnight)
  records: readonly PayClockRecord[];
  decisions: readonly PayDecision[];
  // Where a clocked shift's ticks come from, when that is more than `shifts`: a clock in can belong to a shift added
  // after the week was published, which isn't on the rostered side yet (see rostered-side.ts). Left out: `shifts`.
  rosterTicks?: readonly RosterTicks[];
  // The store's own date today. Later days use the roster. A rostered shift today or earlier is replaced by its clock
  // records, except one nobody has clocked in for yet today, or one someone is still clocked in for: those stay as
  // rostered until they clock out.
  today: string;
  nowMillis: number;
}

export interface ClockedWeekCost {
  cost: RosterCost;
  // The clocked shifts costed this week
  shifts: ClockedShift[];
  problems: ClockedProblem[];
  // True when some shifts still use the roster (later days, or today's not finished yet)
  usesRosterForLaterDays: boolean;
  // Clock ins that add nothing to the cost yet, so a page can say why it looks low: people still in whose
  // rostered shift isn't counted for them (no shift, or part of it already worked), and records waiting for a manager's answer
  // The day of each one. People Eebra can't cost aren't here, since nothing would ever be added for them.
  notCountedYet: { stillIn: string[]; waiting: string[] };
  // Roster shifts kept for someone still clocked in on them, as staffId|date
  standingIn: ReadonlySet<string>;
  // Every worked roster shift of this week counted in the cost, for someone still in or a shift still to come
  rosterKept: readonly RosterCostShift[];
}

// The week costed from clocked times with the same engine as the roster. Shifts someone didn't work (sick calls)
// are costed as on the roster. Other weeks around it (for rest breaks, the 6th day and roster cycles) stay as rostered.
export function costClockedWeek(input: ClockedWeekInput): ClockedWeekCost {
  const { weekStart, today } = input;
  const clocked = clockedShifts(input.zone, input.records, input.decisions, input.rosterTicks ?? input.shifts, input.nowMillis);
  const inWeek = (date: string) => isWithinWeek(date, weekStart);
  // Per rostered day and person: whether any record exists, and whether one is still open
  const recordState = new Map<string, "closed" | "stillIn">();
  // The rostered shift each open record is for, and the finished, paid parts to compare it with
  const openOn = new Map<string, NonNullable<PayClockRecord["rostered"]>>();
  // A finish a manager set for a forgotten clock out counts like a clocked one. A part that pays nothing isn't one, so
  // the roster still stands in.
  const finished = input.records.flatMap((record) => {
    const pay = recordPay(record, input.decisions, input.nowMillis);
    return pay.status === "paid" && pay.paidMinutes > 0 ? [{ record, inAt: Date.parse(record.inAt), outAt: Date.parse(record.outAt ?? pay.paidEndAt!) }] : [];
  });
  for (const record of input.records) {
    // One marked as not worked says nothing about the shift: they may still clock in for it today
    if (!record.rostered || record.notWorked) continue;
    const key = `${record.staffId}|${record.rostered.date}`;
    const stillIn = recordPay(record, input.decisions, input.nowMillis).status === "stillIn";
    if (stillIn) openOn.set(key, record.rostered);
    if (stillIn || !recordState.has(key)) recordState.set(key, stillIn ? "stillIn" : "closed");
  }
  // They clocked out and came back on the same shift: the part they worked is counted from the clock, so the roster
  // must not be counted on top of it. The rest is added when they clock out. A part that overlaps the shift counts
  // too, since a manager may have changed its times in between. A separate shift that was due to end before this one
  // starts doesn't, even when they stayed a few minutes over.
  const cameBack = (shift: RosterCostShift) => {
    const open = openOn.get(`${shift.staffId}|${shift.date}`);
    if (!open) return false;
    return finished.some(
      ({ record: part, inAt, outAt }) =>
        part.staffId === shift.staffId &&
        (part.rostered?.startAt === open.startAt || ((!part.rostered || Date.parse(part.rostered.endAt) > Date.parse(open.startAt)) && inAt < Date.parse(open.endAt) && outAt > Date.parse(open.startAt))),
    );
  };
  const usesRoster = (shift: RosterCostShift) => {
    if (cameBack(shift)) return false;
    if (shift.date > today) return true;
    const state = recordState.get(`${shift.staffId}|${shift.date}`);
    if (state === "stillIn") return true;
    return state === undefined && shift.date === today;
  };

  const shifts: RosterCostShift[] = [];
  let usesRosterForLaterDays = false;
  const standingIn = new Set<string>();
  const rosterKept: RosterCostShift[] = [];
  for (const shift of input.shifts) {
    if (!inWeek(shift.date) || !isWorkedShift(shift)) {
      shifts.push(shift);
      continue;
    }
    if (usesRoster(shift)) {
      shifts.push(shift);
      rosterKept.push(shift);
      usesRosterForLaterDays = true;
      const key = `${shift.staffId}|${shift.date}`;
      if (recordState.get(key) === "stillIn") standingIn.add(key);
    }
  }
  const shiftworkBreaksPaid = AWARDS.find((award) => award.code === input.store.awardCode)?.shiftwork?.breaksArePaid === true;
  const paidBreaks = new Set(input.people.filter((person) => shiftworkBreaksPaid && person.isShiftworker).map((person) => person.staffId));
  const weekClocked: ClockedShift[] = [];
  const problems = [...clocked.problems];
  for (const shift of clocked.shifts) {
    // A shift is costed in the week it started. One whose records belong to this week but started in the week
    // next to it is costed there (that week reads the records a day either side too).
    if (!inWeek(shift.date)) {
      if (inWeek(shift.recordDate)) problems.push({ staffId: shift.staffId, date: shift.recordDate, kind: "otherWeek" });
      continue;
    }
    // A shiftworker whose award pays their breaks has no unpaid break to work through
    if (shift.workedBreak && paidBreaks.has(shift.staffId)) delete shift.workedBreak;
    weekClocked.push(shift);
    shifts.push(shift);
  }
  const cost = costRosterWeek({ ...input, shifts });
  const costed = new Set(cost.people.filter((person) => person.status === "costed").map((person) => person.staffId));
  const notCountedYet: ClockedWeekCost["notCountedYet"] = { stillIn: [], waiting: [] };
  for (const record of input.records) {
    if (record.notWorked || !inWeek(record.date) || !costed.has(record.staffId)) continue;
    const { status } = recordPay(record, input.decisions, input.nowMillis);
    if (status === "stillIn" && !(record.rostered && standingIn.has(`${record.staffId}|${record.rostered.date}`))) notCountedYet.stillIn.push(record.date);
    else if (status === "waitingApproval" || status === "waitingFinish") notCountedYet.waiting.push(record.date);
  }
  return { cost, shifts: weekClocked, problems: problems.filter((problem) => inWeek(problem.date)), usesRosterForLaterDays, notCountedYet, standingIn, rosterKept };
}

// What the shift a clock record belongs to costs, or null when it costs nothing or the person can't be costed. A shift
// made of two records has it on the last one, so it is never read as two amounts.
export function clockedShiftCostOf(week: ClockedWeekCost, timeId: string): WeekShiftCost | null {
  const shift = week.shifts.find((candidate) => candidate.timeIds[candidate.timeIds.length - 1] === timeId);
  if (!shift) return null;
  const person = week.cost.people.find((candidate) => candidate.staffId === shift.staffId);
  if (person?.status !== "costed") return null;
  return person.result.shifts.find((cost) => cost.shift.shiftDate === shift.date && cost.shift.startTime === shift.startTime) ?? null;
}

// The late or missed meal break extra on that shift, or null
export function mealBreakExtraOf(week: ClockedWeekCost, timeId: string): MealBreakPenalty | null {
  return clockedShiftCostOf(week, timeId)?.mealBreakPenalty ?? null;
}

// "No meal break: 50% extra from 3:00pm to 5:30pm (2h 30m)"
export function mealBreakExtraWords(extra: Pick<MealBreakPenalty, "reason" | "percent" | "fromTime" | "toTime" | "minutes">): string {
  const why = { late: "Meal break came late", notTaken: "No meal break", tooShort: "No meal break of 30 minutes or more", tooEarly: "The meal break was too early in the shift to count" }[extra.reason];
  return `${why}: ${extra.percent}% extra from ${formatClockTime(extra.fromTime)} to ${formatClockTime(extra.toTime)} (${formatDuration(extra.minutes)})`;
}

export interface WorkedBreak {
  // How much of the roster's unpaid break they worked, how long it was, and how much of it is paid as overtime
  minutes: number;
  plannedMinutes: number;
  overtimeMinutes: number;
  // A manager answered that they had none. Otherwise it only wasn't clocked.
  confirmed: boolean;
}

// "3 people's time since they last clocked in and 1 clock time waiting for an answer aren't counted yet". Null when everything is counted.
export function notCountedYetWords(notCounted: ClockedWeekCost["notCountedYet"]): string | null {
  const [stillIn, waiting] = [notCounted.stillIn.length, notCounted.waiting.length];
  const parts = [
    stillIn > 0 && `${stillIn} ${stillIn === 1 ? "person's" : "people's"} time since they last clocked in`,
    waiting > 0 && `${waiting} ${waiting === 1 ? "clock time" : "clock times"} waiting for an answer`,
  ].filter((part) => part !== false);
  if (parts.length === 0) return null;
  return `${parts.join(" and ")} ${parts.length === 2 || waiting > 1 ? "aren't" : "isn't"} counted yet`;
}

// The roster's unpaid break they worked through on that shift. Null when they took it, can't be costed, or worked no
// more than the rostered paid hours (gone home before the break was due, or their afternoon isn't in yet).
export function workedBreakOf(week: ClockedWeekCost, timeId: string): WorkedBreak | null {
  const shift = week.shifts.find((candidate) => candidate.timeIds[candidate.timeIds.length - 1] === timeId);
  const cost = clockedShiftCostOf(week, timeId);
  if (!shift?.workedBreak || !cost) return null;
  const { minutes, plannedMinutes, rosteredPaidMinutes, confirmed } = shift.workedBreak;
  const overtimeMinutes = Math.round(cost.workedBreakOvertimeHours * 60);
  if (overtimeMinutes <= 0 && shift.clockedPaidMinutes <= rosteredPaidMinutes) return null;
  return { minutes, plannedMinutes, overtimeMinutes, confirmed };
}

// "Worked through their 30m unpaid break. Those minutes are paid as overtime". Until a manager has said they had none,
// it only says that none was clocked.
export function workedBreakWords(broken: WorkedBreak): string {
  const { minutes, plannedMinutes, overtimeMinutes, confirmed } = broken;
  const what = minutes < plannedMinutes
    ? `Took ${formatDuration(plannedMinutes - minutes)} of their ${formatDuration(plannedMinutes)} unpaid break and worked the other ${formatDuration(minutes)}`
    : confirmed
    ? `Worked through their ${formatDuration(plannedMinutes)} unpaid break`
    : `Their ${formatDuration(plannedMinutes)} unpaid break wasn't clocked`;
  if (overtimeMinutes <= 0) return `${what}. Those minutes are paid as normal hours`;
  if (overtimeMinutes >= minutes) return `${what}. Those minutes are paid as overtime`;
  return `${what}. ${formatDuration(overtimeMinutes)} of that is paid as overtime`;
}

// Rostered shifts on days already past (or today, already started) that nobody clocked in for
export function shiftsWithNoClockIn(
  zone: StoreTimeZone,
  rosterShifts: readonly RosterCostShift[],
  records: readonly PayClockRecord[],
  nowMillis: number,
): { staffId: string; date: string }[] {
  const today = localMomentIn(zone, nowMillis);
  return rosterShifts.flatMap((shift) => {
    if (!isWorkedShift(shift)) return [];
    if (shift.date > today.date) return [];
    if (shift.date === today.date && shift.startTime > today.time) return [];
    const found = records.some((record) => !record.notWorked && record.staffId === shift.staffId && record.rostered?.date === shift.date);
    return found ? [] : [{ staffId: shift.staffId, date: shift.date }];
  });
}
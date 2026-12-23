import type { DecisionChoice } from "./clock-inbox.ts";
import { isStaleOpen, type ClockBreak, type DecisionKind } from "./clock-times.ts";
import { localMomentIn, type StoreTimeZone } from "./kiosk.ts";
import { costRosterWeek, type RosterCost, type RosterCostInput, type RosterCostShift } from "./roster-cost.ts";
import { isWithinWeek } from "./roster-week.ts";
import { isWorkedShift } from "./shift-absence.ts";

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
// 6. A clocked break shorter than 20 minutes is counted as a paid rest break (the awards' rest breaks are 10
//    minutes and paid), so only longer breaks come off as unpaid meal breaks.
// 7. Several records for one rostered shift (clocked out mid shift and back in) are one shift for the engine,
//    the time between them an unpaid break, so minimum engagement and split shift rules aren't applied twice.
// 8. The engine is given the roster's start and finish as saved on the record at clock in, so awards that pay work
//    before the rostered start or after the rostered finish as overtime do so (Fast Food, Restaurant and
//    Hospitality; the award data says who). A later roster change never moves that.

export const PAID_BREAK_UNDER_MINUTES = 20;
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
  rostered: { date: string; startTime: string; endTime: string; startAt: string; endAt: string } | null;
  // What the record says a manager has to decide
  needsDecision: DecisionKind[];
}

export interface PayDecision {
  timeId: string;
  kind: DecisionKind;
  choice: DecisionChoice;
  finishAt: string | null;
}

// paid: costed. stillIn: clocked in now. waitingApproval: no rostered shift and not approved yet.
// notApproved: a manager chose not to approve it. waitingFinish: no clock out and no finish set yet.
export type RecordPayStatus = "paid" | "stillIn" | "waitingApproval" | "notApproved" | "waitingFinish";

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
  // Early starts or late finishes no manager has decided yet, paid from the real times meanwhile
  undecided: DecisionKind[];
}

function floorMinute(millis: number): number {
  return Math.floor(millis / MINUTE) * MINUTE;
}

function ceilMinute(millis: number): number {
  return Math.ceil(millis / MINUTE) * MINUTE;
}

// Unpaid break time inside [start, end], in milliseconds. Breaks under 20 minutes (as clocked) are paid rest breaks.
function unpaidBreakMillis(breaks: readonly ClockBreak[], breakEndFallback: number, start: number, end: number): number {
  let total = 0;
  for (const piece of breaks) {
    const from = Date.parse(piece.startAt);
    const to = piece.endAt ? Date.parse(piece.endAt) : breakEndFallback;
    if (!(to > from)) continue;
    if (to - from < PAID_BREAK_UNDER_MINUTES * MINUTE) continue;
    // Rounded in the person's favour: the break starts on the next minute and ends on the last one
    const clippedFrom = Math.max(ceilMinute(from), start);
    const clippedTo = Math.min(floorMinute(to), end);
    if (clippedTo > clippedFrom) total += clippedTo - clippedFrom;
  }
  return total;
}

const NOT_PAID = { paidStartAt: null, paidEndAt: null, unpaidBreakMinutes: 0, paidMinutes: 0, undecided: [] as DecisionKind[] };

// What one clock record pays once the decisions made on it are applied. decisions may hold other records' too.
export function recordPay(record: PayClockRecord, decisions: readonly PayDecision[], nowMillis: number): RecordPay {
  const mine = new Map<DecisionKind, PayDecision>();
  for (const decision of decisions) {
    if (decision.timeId === record.timeId) mine.set(decision.kind, decision);
  }
  const early = mine.get("earlyStart");
  const late = mine.get("lateFinish");
  const startFrom = early?.choice === "rostered" && record.rostered ? "rostered" : "clockIn";

  if (record.status === "open" && !isStaleOpen(record, nowMillis)) {
    return { ...NOT_PAID, status: "stillIn", startFrom, endFrom: null };
  }
  if (record.rostered === null) {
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
  if (record.rostered && !early && earlyOrLateWaiting(record, "earlyStart")) undecided.push("earlyStart");
  if (record.rostered && !late && earlyOrLateWaiting(record, "lateFinish")) undecided.push("lateFinish");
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

function earlyOrLateWaiting(record: PayClockRecord, kind: DecisionKind): boolean {
  return record.needsDecision.includes(kind);
}


// Something about clocked times the engine could not be told, in plain terms for the page
export interface ClockedProblem {
  staffId: string;
  date: string;
  kind:
    // Started the day before the rostered day (just before midnight), so work outside the roster isn't costed as overtime
    | "rosterDayDiffers"
    // Longer than a day, which the engine can't cost
    | "tooLong"
    // Starts in a different week, so it is costed in that week
    | "otherWeek";
}

export interface ClockedShift extends RosterCostShift {
  // The clock records it was made from
  timeIds: string[];
}

// Roster ticks the clocked shift keeps (extra hours agreed, no school, day off moved): from the roster shift that day
export type RosterTicks = Pick<RosterCostShift, "staffId" | "date" | "extraHoursAgreed" | "noSchoolToday" | "dayOffMoved" | "absence">;

// The wage engine shifts made from paid clock records. Records of one rostered shift become one shift.
export function clockedShifts(
  zone: StoreTimeZone,
  records: readonly PayClockRecord[],
  decisions: readonly PayDecision[],
  rosterTicks: readonly RosterTicks[],
  nowMillis: number,
): { shifts: ClockedShift[]; problems: ClockedProblem[] } {
  const groups = new Map<string, { record: PayClockRecord; pay: RecordPay }[]>();
  for (const record of records) {
    const pay = recordPay(record, decisions, nowMillis);
    if (pay.status !== "paid" || pay.paidMinutes <= 0) continue;
    const key = record.rostered
      ? `${record.staffId}|${record.rostered.date}|${record.rostered.startAt}`
      : `${record.staffId}|unrostered|${record.timeId}`;
    const group = groups.get(key) ?? [];
    group.push({ record, pay });
    groups.set(key, group);
  }

  const shifts: ClockedShift[] = [];
  const problems: ClockedProblem[] = [];
  for (const group of groups.values()) {
    group.sort((left, right) => Date.parse(left.pay.paidStartAt!) - Date.parse(right.pay.paidStartAt!));
    const first = group[0]!;
    const start = Date.parse(first.pay.paidStartAt!);
    let end = start;
    let unpaid = 0;
    for (const { pay } of group) {
      const pieceStart = Date.parse(pay.paidStartAt!);
      const pieceEnd = Date.parse(pay.paidEndAt!);
      // The time between two records of one shift is an unpaid break. Records never overlap (one open record
      // a person), and the span below only ever grows, so no time is counted twice.
      if (pieceStart > end) unpaid += (pieceStart - end) / MINUTE;
      unpaid += pay.unpaidBreakMinutes;
      end = Math.max(end, pieceEnd);
    }
    const { staffId } = first.record;
    const rostered = first.record.rostered;
    const startLocal = localMomentIn(zone, start);
    const spanMinutes = (end - start) / MINUTE;
    if (spanMinutes > LONGEST_SHIFT_MINUTES) {
      problems.push({ staffId, date: first.record.date, kind: "tooLong" });
      continue;
    }
    if (spanMinutes - unpaid <= 0) continue;
    const shift: ClockedShift = {
      staffId,
      date: startLocal.date,
      startTime: startLocal.time,
      endTime: localMomentIn(zone, end).time,
      unpaidBreakMinutes: unpaid,
      timeIds: group.map((entry) => entry.record.timeId),
    };
    if (rostered) {
      if (startLocal.date === rostered.date) {
        shift.rosteredStartTime = rostered.startTime;
        shift.rosteredEndTime = rostered.endTime;
      } else {
        problems.push({ staffId, date: first.record.date, kind: "rosterDayDiffers" });
      }
      const ticks = rosterTicks.find((entry) => entry.staffId === staffId && entry.date === rostered.date && !entry.absence);
      if (ticks?.extraHoursAgreed) shift.extraHoursAgreed = true;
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
  // Clock records with a record date from the day before the week to its last day
  records: readonly PayClockRecord[];
  decisions: readonly PayDecision[];
  // The store's own date today: days before it use clocked times, later days the roster, and today uses the
  // clocked times for anyone who has clocked in today and the roster for everyone else
  today: string;
  nowMillis: number;
}

export interface ClockedWeekCost {
  cost: RosterCost;
  // The clocked shifts costed this week
  shifts: ClockedShift[];
  problems: ClockedProblem[];
  // True when some days still use the roster (today or later)
  usesRosterForLaterDays: boolean;
}

// The week costed from clocked times with the same engine as the roster. Shifts someone didn't work (sick calls)
// are costed as on the roster. Other weeks around it (for rest breaks, the 6th day and roster cycles) stay as rostered.
export function costClockedWeek(input: ClockedWeekInput): ClockedWeekCost {
  const { weekStart, today } = input;
  const clocked = clockedShifts(input.zone, input.records, input.decisions, input.shifts, input.nowMillis);
  const inWeek = (date: string) => isWithinWeek(date, weekStart);
  const clockedToday = new Set([
    ...input.records.filter((record) => record.date === today).map((record) => record.staffId),
    ...clocked.shifts.filter((shift) => shift.date === today).map((shift) => shift.staffId),
  ]);
  const usesRoster = (shift: RosterCostShift) => shift.date > today || (shift.date === today && !clockedToday.has(shift.staffId));

  const shifts: RosterCostShift[] = [];
  let usesRosterForLaterDays = false;
  for (const shift of input.shifts) {
    if (!inWeek(shift.date) || !isWorkedShift(shift)) {
      shifts.push(shift);
      continue;
    }
    if (usesRoster(shift)) {
      shifts.push(shift);
      usesRosterForLaterDays = true;
    }
  }
  const weekClocked: ClockedShift[] = [];
  const problems = [...clocked.problems];
  for (const shift of clocked.shifts) {
    // A record of this week that started in another week is costed there; one of another week isn't ours
    if (!inWeek(shift.date)) {
      const record = input.records.find((entry) => entry.timeId === shift.timeIds[0]);
      if (record && inWeek(record.date)) problems.push({ staffId: shift.staffId, date: record.date, kind: "otherWeek" });
      continue;
    }
    // Days the roster stands for (later days) never take clocked shifts, so nothing is costed twice
    if (shift.date > today) continue;
    weekClocked.push(shift);
    shifts.push(shift);
  }
  const cost = costRosterWeek({ ...input, shifts });
  return { cost, shifts: weekClocked, problems, usesRosterForLaterDays };
}

// Rostered shifts on days already past (or today, already started) that nobody clocked in for
export function shiftsWithNoClockIn(
  zone: StoreTimeZone,
  rosterShifts: readonly (RosterCostShift & { startAt?: string })[],
  records: readonly PayClockRecord[],
  nowMillis: number,
): { staffId: string; date: string }[] {
  const today = localMomentIn(zone, nowMillis);
  return rosterShifts.flatMap((shift) => {
    if (!isWorkedShift(shift)) return [];
    if (shift.date > today.date) return [];
    if (shift.date === today.date && shift.startTime > today.time) return [];
    const found = records.some((record) => record.staffId === shift.staffId && record.rostered?.date === shift.date);
    return found ? [] : [{ staffId: shift.staffId, date: shift.date }];
  });
}

// Wage cost reports and the worked hours export for payroll (Ticket 10 steps 1 and 2). Pure, so it runs in the
// browser on the Reports page with the same engine as the roster: nothing about money is stored.
//
// A report covers whole roster weeks (a week is the pay period the engine costs), then keeps only the days inside
// the period asked for, so a month is the weeks that touch it cut to the month's days. Amounts that belong to a
// whole week (an allowance paid by the week, guaranteed hours not rostered) go to the period holding the week's
// last day, the day a payroll run would see them. Super is paid on a week's ordinary earnings, so a week cut by a
// month boundary has its super shared by the share of its wages inside the month.
//
// The export is worked hours only: clock times after a manager's decisions, never roster hours. A week goes in
// only once it is over in the store's own time, nobody is still clocked in, and it has clock times. Each costed
// shift is split by pay type exactly as the engine paid it (ordinary, each penalty, each overtime rate, public
// holiday, rostered day off, rest breach, minimum engagement top ups as extra hours), allowances go as amounts,
// and people Eebra can't cost go as plain hours with the reason. The same rows are what a later Xero export sends.

import type { WeekShiftCost } from "./awards/week-cost.ts";
import { costClockedWeek, mealBreakExtraWords, recordPay, workedBreakOf, workedBreakWords, type ClockedWeekCost, type PayClockRecord, type PayDecision, type RecordPayStatus, type RosterTicks, type WorkedBreak } from "./clock-pay.ts";
import { localMomentIn, type StoreTimeZone } from "./kiosk.ts";
import { costRosterWeek, peopleInWeek, realPaidMinutes, type PersonCost, type RosterCost, type RosterCostInput, type RosterCostShift } from "./roster-cost.ts";
import { addDays, isCalendarDate, isWithinWeek, weekStartFor } from "./roster-week.ts";
import { rosterUsedWords, type RosterSource, type RosteredWeekInfo } from "./rostered-side.ts";
import { isWorkedShift } from "./shift-absence.ts";
import { formatClockTime, formatDuration } from "./shift-math.ts";
import { writeXlsx, type XlsxCell, type XlsxColumn } from "./xlsx.ts";

// The longest range one report reads: a calendar month touches at most 6 roster weeks
export const REPORT_MAX_WEEKS = 6;

export interface ReportRange {
  from: string;
  to: string;
}

// The first and last day of a month given as YYYY-MM, or null when it isn't one
export function monthRange(month: string): ReportRange | null {
  if (!/^\d{4}-\d{2}$/.test(month)) return null;
  const from = `${month}-01`;
  if (!isCalendarDate(from)) return null;
  const [year, monthNumber] = month.split("-").map(Number) as [number, number];
  const nextMonth = monthNumber === 12 ? `${year + 1}-01-01` : `${year}-${String(monthNumber + 1).padStart(2, "0")}-01`;
  return { from, to: addDays(nextMonth, -1) };
}

// The start of every roster week that touches the range, oldest first
export function weeksCovering(range: ReportRange, weekStartDay: number): string[] {
  const weeks: string[] = [];
  for (let weekStart = weekStartFor(range.from, weekStartDay); weekStart <= range.to; weekStart = addDays(weekStart, 7)) {
    weeks.push(weekStart);
  }
  return weeks;
}

export interface ReportInput extends Omit<RosterCostInput, "weekStart"> {
  // Null when the store has no state yet: then nothing can be costed from clock times
  zone: StoreTimeZone | null;
  // Every clock record and decision with a record date from the day before the first week to the day after the last
  records: readonly PayClockRecord[];
  decisions: readonly PayDecision[];
  // Where clocked shifts' ticks come from, when that is more than `shifts` (see costClockedWeek)
  rosterTicks?: readonly RosterTicks[];
  // Which roster each week's shifts came from. A week left out reads as a draft.
  rosterWeeks?: readonly RosteredWeekInfo[];
  nowMillis: number;
  // The day each person was added to the Staff list, for those with no start date saved
  addedOn?: ReadonlyMap<string, string>;
  // Roster week starts to cost, each on the store's week start day
  weekStarts: readonly string[];
}

export interface ReportWeek {
  weekStart: string;
  weekEnd: string;
  // The published copy once published, the draft until then
  rosterSource: RosterSource;
  // Edits since publishing that the rostered side leaves out
  changesNotCounted: number;
  rostered: RosterCost;
  jurisdiction: ReportInput["store"]["jurisdiction"];
  // This week's roster shifts, worked or not, for the hours of people who can't be costed
  rosterShifts: RosterCostShift[];
  // Null when the week has no clock records (or the store has no state)
  clocked: ClockedWeekCost | null;
  // The store's own date now, null with no state
  today: string | null;
  // The week is over in the store's own time and nobody is still clocked in for it
  finished: boolean;
  // Clock records this week that cost nothing yet: waiting for approval (no shift) or for a finish time. The day of each one, so
  // a month counts only its own.
  waitingRecords: readonly string[];
  // Early starts or late finishes no manager has decided yet (paid from the real times meanwhile), by day too
  undecidedRecords: readonly string[];
  // People with a rostered shift this week that nobody clocked in for
  noClockIn: ReadonlySet<string>;
}

export function costReportWeeks(input: ReportInput): ReportWeek[] {
  const today = input.zone ? localMomentIn(input.zone, input.nowMillis).date : null;
  return input.weekStarts.map((weekStart) => {
    const weekEnd = addDays(weekStart, 6);
    const people = peopleInWeek(input.people, weekStart, [...input.shifts, ...input.records], input.addedOn);
    const base: RosterCostInput = { ...input, people, weekStart };
    const rostered = costRosterWeek(base);
    const weekRecords = input.records.filter((record) => !record.notWorked && isWithinWeek(record.date, weekStart));
    let clocked: ClockedWeekCost | null = null;
    const waitingRecords: string[] = [];
    const undecidedRecords: string[] = [];
    if (input.zone && today && weekRecords.length > 0) {
      clocked = costClockedWeek({ ...base, zone: input.zone, records: input.records, decisions: input.decisions, rosterTicks: input.rosterTicks, today, nowMillis: input.nowMillis });
      for (const record of weekRecords) {
        const pay = recordPay(record, input.decisions, input.nowMillis);
        if (pay.status === "waitingApproval" || pay.status === "waitingFinish") waitingRecords.push(record.date);
        if (pay.undecided.length > 0) undecidedRecords.push(record.date);
      }
    }
    // Someone still clocked in on a record of this week, or of the day after it (a shift that started on the
    // week's last night), may still add hours to this week
    const stillIn = input.records.some(
      (record) =>
        record.date >= weekStart &&
        record.date <= addDays(weekEnd, 1) &&
        recordPay(record, input.decisions, input.nowMillis).status === "stillIn",
    );
    const finished = today !== null && weekEnd < today && !stillIn && !(clocked?.usesRosterForLaterDays ?? false);
    const rosterShifts = input.shifts.filter((shift) => isWithinWeek(shift.date, weekStart));
    // Rostered days (person and date) with a clock record, so a rostered shift nobody clocked in for can be told apart
    const clockedDays = new Set(input.records.flatMap((record) => (record.rostered && !record.notWorked ? [`${record.staffId}|${record.rostered.date}`] : [])));
    const noClockIn = new Set(
      rosterShifts.filter((shift) => isWorkedShift(shift) && !clockedDays.has(`${shift.staffId}|${shift.date}`)).map((shift) => shift.staffId),
    );
    const info = input.rosterWeeks?.find((week) => week.weekStart === weekStart);
    return { weekStart, weekEnd, rosterSource: info?.source ?? "draft", changesNotCounted: info?.changesNotCounted ?? 0, today, rostered, jurisdiction: input.store.jurisdiction, rosterShifts, clocked, finished, waitingRecords, undecidedRecords, noClockIn };
  });
}

// One person's cost from one week, cut to a range
interface Slice {
  hours: number;
  cents: number;
  superCents: number;
  // The part of cents that is the extra for a late or missed meal break (clocked times only, never a roster)
  mealBreakCents: number;
}

function emptySlice(): Slice {
  return { hours: 0, cents: 0, superCents: 0, mealBreakCents: 0 };
}

// What a costed person's week puts inside the range: shifts and leave by their date, allowances by their date (or
// the week's last day), guaranteed hours not rostered on the week's last day, super by the share of wages inside
function personSlice(cost: RosterCost, person: PersonCost & { status: "costed" }, weekEnd: string, range: ReportRange): Slice {
  const inRange = (date: string) => date >= range.from && date <= range.to;
  const slice = emptySlice();
  let datedCents = 0;
  for (const [key, shift] of cost.shifts) {
    const [date, staffId] = key.split("|") as [string, string];
    if (staffId !== person.staffId) continue;
    datedCents += shift.totalCents;
    if (!inRange(date)) continue;
    slice.cents += shift.totalCents;
    slice.hours += shift.ordinaryHours + shift.overtimeHours;
  }
  // Already inside each shift's total: counted again here only to be shown
  for (const shift of person.result.shifts) {
    if (inRange(shift.shift.shiftDate)) slice.mealBreakCents += shift.mealBreakPenalty?.cents ?? 0;
  }
  for (const [key, absence] of cost.absences) {
    const [date, staffId] = key.split("|") as [string, string];
    if (staffId !== person.staffId) continue;
    datedCents += absence.leaveCents;
    if (inRange(date)) slice.cents += absence.leaveCents;
  }
  for (const allowance of person.result.allowances) {
    if (allowance.date === undefined) continue;
    datedCents += allowance.cents;
    if (inRange(allowance.date)) slice.cents += allowance.cents;
  }
  // Whatever is left belongs to the whole week: weekly allowances and guaranteed hours not rostered
  if (inRange(weekEnd)) slice.cents += person.totalCents - datedCents;
  slice.superCents = person.totalCents > 0 ? Math.round((person.superCents * slice.cents) / person.totalCents) : 0;
  return slice;
}

// Paid hours of the worked shifts given, inside the range, for people Eebra can't cost
function plainHours(shifts: readonly RosterCostShift[], staffId: string, range: ReportRange, jurisdiction: ReportWeek["jurisdiction"]): number {
  let minutes = 0;
  for (const shift of shifts) {
    if (shift.staffId !== staffId || shift.date < range.from || shift.date > range.to) continue;
    if (!isWorkedShift(shift)) continue;
    minutes += realPaidMinutes(shift, jurisdiction);
  }
  return minutes / 60;
}

function uncostedReason(person: PersonCost | undefined): string {
  if (!person) return "Removed from the Staff list";
  if (person.status === "missing") return `Missing ${person.missing.join(", ")}`;
  if (person.status === "notCosted") return person.reason;
  if (person.status === "failed") return person.message;
  return "";
}

export interface PersonPeriodCost {
  staffId: string;
  // False: Eebra can't cost them, so only their hours count, with the reason in plain words
  costed: boolean;
  reason: string | null;
  rostered: Slice;
  // Null when no week in the range has clock times
  clocked: Slice | null;
  // The rostered cost of only the weeks that have clock times, so the difference compares like with like
  rosteredClockedWeeks: Slice;
}

export interface PeriodCost {
  range: ReportRange;
  people: PersonPeriodCost[];
  // Costed people only. Hours of people who can't be costed are on their own lines.
  rostered: Slice;
  clocked: Slice | null;
  rosteredClockedWeeks: Slice;
  // How many of the weeks touching the range have clock times, out of how many weeks
  weeksWithClockTimes: number;
  weekCount: number;
  // Some clocked days still use the roster (later days, today, or someone still clocked in)
  clockedUsesRoster: boolean;
  waitingRecords: number;
  // People still clocked in whose time since then isn't counted: no rostered shift, or back on one they already part worked
  stillInNotCounted: number;
  undecidedRecords: number;
  // Which roster the rostered figures come from, in plain words. Empty when nothing is rostered.
  rosterUsed: string;
}

function addSlice(into: Slice, more: Slice): void {
  into.hours += more.hours;
  into.cents += more.cents;
  into.superCents += more.superCents;
  into.mealBreakCents += more.mealBreakCents;
}

// The weeks' costs cut to the range, per person and for the store, rostered and clocked side by side
export function summarisePeriod(weeks: readonly ReportWeek[], range: ReportRange): PeriodCost {
  const people = new Map<string, PersonPeriodCost>();
  const entry = (staffId: string): PersonPeriodCost => {
    let found = people.get(staffId);
    if (!found) {
      found = { staffId, costed: true, reason: null, rostered: emptySlice(), clocked: null, rosteredClockedWeeks: emptySlice() };
      people.set(staffId, found);
    }
    return found;
  };
  const touching = weeks.filter((week) => week.weekEnd >= range.from && week.weekStart <= range.to);
  const summary: PeriodCost = {
    range,
    people: [],
    rostered: emptySlice(),
    clocked: null,
    rosteredClockedWeeks: emptySlice(),
    weeksWithClockTimes: 0,
    weekCount: touching.length,
    clockedUsesRoster: false,
    waitingRecords: 0,
    stillInNotCounted: 0,
    undecidedRecords: 0,
    rosterUsed: rosterUsedWords(touching.map((week) => ({ source: week.rosterSource, changesNotCounted: week.changesNotCounted, hasShifts: week.rosterShifts.some((shift) => shift.date >= range.from && shift.date <= range.to) }))),
  };

  const countInRange = (dates: readonly string[]) => dates.filter((date) => date >= range.from && date <= range.to).length;
  for (const week of touching) {
    const sides: { side: "rostered" | "clocked"; cost: RosterCost; shifts: readonly RosterCostShift[] }[] = [
      { side: "rostered", cost: week.rostered, shifts: week.rosterShifts },
    ];
    if (week.clocked) {
      // Clocked shifts this week plus any roster shift still standing in for a day not clocked yet
      sides.push({ side: "clocked", cost: week.clocked.cost, shifts: clockedSideShifts(week) });
      summary.weeksWithClockTimes += 1;
      summary.clockedUsesRoster ||= week.clocked.usesRosterForLaterDays;
      summary.waitingRecords += countInRange(week.waitingRecords);
      summary.stillInNotCounted += countInRange(week.clocked.notCountedYet.stillIn);
      summary.undecidedRecords += countInRange(week.undecidedRecords);
    }
    for (const { side, cost, shifts } of sides) {
      const byId = new Map(cost.people.map((person) => [person.staffId, person]));
      const withShifts = new Set(shifts.map((shift) => shift.staffId));
      for (const staffId of new Set([...byId.keys(), ...withShifts])) {
        const person = byId.get(staffId);
        let slice: Slice;
        if (person?.status === "costed") {
          slice = personSlice(cost, person, week.weekEnd, range);
        } else {
          slice = { ...emptySlice(), hours: plainHours(shifts, staffId, range, week.jurisdiction) };
          if (slice.hours > 0) {
            const target = entry(staffId);
            target.costed = false;
            target.reason ??= uncostedReason(person);
          }
        }
        if (slice.cents === 0 && slice.hours === 0) continue;
        const target = entry(staffId);
        if (side === "rostered") {
          addSlice(target.rostered, slice);
          if (week.clocked) addSlice(target.rosteredClockedWeeks, slice);
        } else {
          addSlice((target.clocked ??= emptySlice()), slice);
        }
      }
    }
  }
  if (summary.weeksWithClockTimes > 0) summary.clocked = emptySlice();
  for (const person of people.values()) {
    addSlice(summary.rostered, person.rostered);
    addSlice(summary.rosteredClockedWeeks, person.rosteredClockedWeeks);
    if (person.clocked && summary.clocked) addSlice(summary.clocked, person.clocked);
    summary.people.push(person);
  }
  return summary;
}

// What one person's cost is made of

export interface PersonLine {
  // Unique within the person's list
  key: string;
  // Null for the part that belongs to the whole period, not a shift
  date: string | null;
  // "9am to 5pm", or what the line is when it isn't a shift
  title: string;
  // roster: nobody clocked it yet, so the roster stands in. notPaid: a clock in that costs nothing.
  source: "clocked" | "roster" | "notPaid" | "other";
  hours: number | null;
  // Null for someone Eebra can't cost
  cents: number | null;
  // Why it costs what it does, in plain words
  why: string[];
}

const NOT_PAID_WORDS: Partial<Record<RecordPayStatus, string>> = {
  waitingApproval: "No shift on the roster, so it waits for approval",
  notApproved: "A manager didn't approve it",
  waitingFinish: "No clock out, so it waits for a finish time",
  notWorked: "Marked as not worked",
  stillIn: "Still clocked in, so nothing is counted for it yet",
};

// "2.5h" of 2.5, "2 minutes" of a moment
function workedWords(hours: number): string {
  const minutes = Math.round(hours * 60);
  return minutes < 60 ? `${minutes} ${minutes === 1 ? "minute" : "minutes"}` : formatDuration(minutes);
}

const SUNDAY_MINIMUM_BAND = "overtime-sunday-minimum";

const DAY_WORDS: Record<string, string> = { mondayToSaturday: "Monday to Saturday", mondayToFriday: "Monday to Friday", saturday: "Saturday", sunday: "Sunday", publicHoliday: "public holiday" };

// The engine's name for a pay type in words a manager or payroll person can read: "Overtime, mondayToSaturday 3+" is
// "Overtime after the first 3 hours", "Shiftwork, mondayToFriday" is "Shiftwork, Monday to Friday"
export function payTypeWords(label: string): string {
  return label
    .replace(/^Baking, \S+/, "Baking shift")
    .replace(/^(Overtime|Shiftwork), ([a-zA-Z]+)(?: ([\d.]+)\+)?/, (whole, kind: string, day: string, from: string | undefined) => {
      const words = DAY_WORDS[day];
      if (!words) return whole;
      const on = kind === "Overtime" && day === "mondayToSaturday" ? kind : `${kind}, ${words}`;
      return from && Number(from) > 0 ? `${on} after the first ${from} hours` : on;
    });
}

// Time paid but not worked, to bring a short shift up to the award's minimum
function isTopUpBand(bandId: string | null | undefined): boolean {
  return !!bandId?.startsWith("minimum-engagement") || bandId === SUNDAY_MINIMUM_BAND;
}

function whyOf(shift: WeekShiftCost, broken: WorkedBreak | null): string[] {
  const why: string[] = [];
  // Fast Food's Sunday overtime minimum is counted in the overtime hours, the shortest shift top up is not
  const sundayTopUp = shift.segments.reduce((sum, segment) => (segment.bandId === SUNDAY_MINIMUM_BAND ? sum + segment.hours : sum), 0);
  const worked = shift.ordinaryHours + shift.overtimeHours - sundayTopUp;
  const topUp = shift.minimumEngagementHours + sundayTopUp;
  if (topUp > 0) {
    why.push(`Worked ${workedWords(worked)} but paid for ${formatDuration(Math.round((worked + topUp) * 60))}, the shortest the award lets you pay`);
  }
  const rates = new Set<string>();
  for (const segment of shift.segments) {
    // The top up is explained above in words, so it isn't listed as a rate as well
    if (segment.hours > 0 && !isTopUpBand(segment.bandId)) rates.add(`${payTypeWords(segment.bandLabel)} ${segment.percent}%`);
  }
  if (rates.size > 0) why.push([...rates].join(", "));
  if (broken) why.push(workedBreakWords(broken));
  if (shift.mealBreakPenalty && shift.mealBreakPenalty.cents > 0) why.push(mealBreakExtraWords(shift.mealBreakPenalty));
  return why;
}

// One person's side of the report shift by shift: the clocked side where a week has clock times (left out when the
// period has none anywhere) or the rostered one. Every line's cents add up to exactly the total in summarisePeriod.
export function personLines(weeks: readonly ReportWeek[], input: Pick<ReportInput, "zone" | "records" | "decisions" | "nowMillis">, range: ReportRange, person: PersonPeriodCost): PersonLine[] {
  const { staffId } = person;
  const inRange = (date: string) => date >= range.from && date <= range.to;
  const clockedWeeks = weeks.filter((week) => week.clocked !== null);
  const useClocked =
    person.clocked !== null || input.records.some((record) => record.staffId === staffId && inRange(record.date) && clockedWeeks.some((week) => record.date >= week.weekStart && record.date <= week.weekEnd));
  const lines: PersonLine[] = [];
  const spanOf = (shift: { startTime: string; endTime: string }) => `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}`;
  for (const week of weeks) {
    if (useClocked && !week.clocked) continue;
    const cost = useClocked ? week.clocked!.cost : week.rostered;
    const shifts = useClocked ? clockedSideShifts(week) : week.rosterShifts;
    const clocked = new Map((useClocked ? week.clocked!.shifts : []).filter((shift) => shift.staffId === staffId).map((shift) => [`${shift.date}|${shift.startTime}`, shift]));
    // Pay counts a part minute at the finish as a whole one. The words show the minute on the clock, as Clock times does.
    const titleOf = (shift: { startTime: string; endTime: string }, date: string) => {
      const outAt = input.records.find((record) => record.timeId === clocked.get(`${date}|${shift.startTime}`)?.timeIds.at(-1))?.outAt;
      if (!outAt || !input.zone) return spanOf(shift);
      const out = Date.parse(outAt);
      const roundedUp = localMomentIn(input.zone, Math.ceil(out / 60000) * 60000).time;
      return spanOf({ startTime: shift.startTime, endTime: roundedUp === shift.endTime ? localMomentIn(input.zone, out).time : shift.endTime });
    };
    const sourceOf = (date: string, startTime: string): PersonLine["source"] => (clocked.has(`${date}|${startTime}`) ? "clocked" : "roster");
    const brokenOf = (date: string, startTime: string) => {
      const timeId = clocked.get(`${date}|${startTime}`)?.timeIds.at(-1);
      return timeId ? workedBreakOf(week.clocked!, timeId) : null;
    };
    const costed = cost.people.find((candidate) => candidate.staffId === staffId);
    if (costed?.status === "costed") {
      costed.result.shifts.forEach((shift, index) => {
        const { shiftDate, startTime } = shift.shift;
        if (!inRange(shiftDate)) return;
        const source = sourceOf(shiftDate, startTime);
        lines.push({ key: `${week.weekStart}|${index}`, date: shiftDate, title: titleOf(shift.shift, shiftDate), source, hours: shift.ordinaryHours + shift.overtimeHours, cents: shift.totalCents, why: whyOf(shift, brokenOf(shiftDate, startTime)) });
      });
    } else {
      shifts.forEach((shift, index) => {
        if (shift.staffId !== staffId || !inRange(shift.date) || !isWorkedShift(shift)) return;
        const hours = realPaidMinutes(shift, week.jurisdiction) / 60;
        lines.push({ key: `${week.weekStart}|${index}`, date: shift.date, title: titleOf(shift, shift.date), source: sourceOf(shift.date, shift.startTime), hours, cents: null, why: [] });
      });
    }
  }
  if (person.costed) {
    // Allowances, sick leave and guaranteed hours sit beside the shifts, not in one
    const total = (useClocked ? person.clocked?.cents : person.rostered.cents) ?? 0;
    const rest = total - lines.reduce((sum, line) => sum + (line.cents ?? 0), 0);
    if (rest !== 0) lines.push({ key: "other", date: null, title: "Allowances, leave and guaranteed hours", source: "other", hours: null, cents: rest, why: [] });
  }
  if (input.zone) {
    for (const record of input.records) {
      if (record.staffId !== staffId || !inRange(record.date)) continue;
      const { status } = recordPay(record, input.decisions, input.nowMillis);
      const rosterCounts = status === "stillIn" && record.rostered && weeks.some((week) => week.clocked?.standingIn.has(`${staffId}|${record.rostered!.date}`));
      const words = rosterCounts ? "Still clocked in, so it's counted from the roster until they clock out" : NOT_PAID_WORDS[status];
      if (!words) continue;
      const from = localMomentIn(input.zone, Date.parse(record.inAt)).time;
      const to = record.outAt ? formatClockTime(localMomentIn(input.zone, Date.parse(record.outAt)).time) : "no clock out";
      lines.push({ key: record.timeId, date: record.date, title: `${formatClockTime(from)} to ${to}`, source: "notPaid", hours: null, cents: 0, why: [words] });
    }
  }
  return lines.sort((left, right) => (left.date ?? "9999").localeCompare(right.date ?? "9999"));
}

// The shifts a clocked week was costed from: clock records turned into shifts, and roster shifts still used
function clockedSideShifts(week: ReportWeek): RosterCostShift[] {
  return week.clocked ? [...week.clocked.shifts, ...week.clocked.rosterKept] : [];
}

// The worked hours export

export type ExportRowKind = "hours" | "mealBreak" | "adjustment" | "allowance" | "leave" | "guaranteedHours" | "notCosted";

export interface ExportRow {
  weekStart: string;
  // The day worked. Weekly items (an allowance paid by the week, guaranteed hours not worked) carry the week's last day.
  date: string;
  staffId: string;
  kind: ExportRowKind;
  // The engine's own name for the pay type, for example "Saturday" or "Overtime first 3 hours"
  payType: string;
  // Percent of the person's base hourly rate, as the award prints it. Null for allowances and plain hours.
  percent: number | null;
  baseHourlyCents: number | null;
  hours: number | null;
  // The part of hours paid but not worked, when a short shift is topped up to the award's minimum
  topUpHours?: number;
  // Allowances, the meal break extra and adjustments: the amount to pay
  amountCents: number | null;
  // Hours rows only: what Eebra estimates the row pays, so the totals can be checked against payroll
  estimateCents: number | null;
  note: string;
}

export type LeftOutReason = "noState" | "notFinished" | "noClockTimes";

export interface PayrollExport {
  range: ReportRange;
  rows: ExportRow[];
  weeksIncluded: string[];
  weeksLeftOut: { weekStart: string; reason: LeftOutReason }[];
  // Across the included weeks: records not in the export yet, and early or late times paid as clocked until decided
  waitingRecords: number;
  undecidedRecords: number;
  // The same two on the other days of those weeks. Their hours aren't in the range, but answering them can move the
  // week's overtime inside it.
  besideRange?: { waiting: number; undecided: number };
}

const HOURS_EPSILON = 1e-9;

interface PayTypeRow {
  payType: string;
  percent: number;
  hours: number;
  topUpHours?: number;
  cents: number;
}

// One costed shift split by pay type as the engine paid it. The unpaid break comes off the lowest percent rows
// first (where the engine takes it off), each row losing the break hours at its own rate, so every row's estimate is
// its hours at its own percent. The engine takes the whole break off at the lowest percent, so when the break is
// longer than the lowest row (or higher duties pay sits on the shift outside its pieces) the rows add up to a little
// less than the shift's pay: `adjustmentCents` is that difference, exported as its own amount so nothing is lost.
// The extra for a late or missed meal break is not in it: that is its own row.
export function payTypeRows(shift: WeekShiftCost): { rows: PayTypeRow[]; adjustmentCents: number } {
  const groups = new Map<string, PayTypeRow>();
  for (const segment of shift.segments) {
    const key = `${segment.bandLabel}|${segment.percent}`;
    const row = groups.get(key) ?? { payType: payTypeWords(segment.bandLabel), percent: segment.percent, hours: 0, cents: 0 };
    row.hours += segment.hours;
    row.cents += segment.cents;
    if (isTopUpBand(segment.bandId)) row.topUpHours = (row.topUpHours ?? 0) + segment.hours;
    groups.set(key, row);
  }
  const rows = [...groups.values()];
  let breakHours = shift.breakDeductionCents > 0 ? (shift.shift.unpaidBreakMinutes ?? 0) / 60 : 0;
  const lowestFirst = [...rows].sort((left, right) => left.percent - right.percent);
  for (const row of lowestFirst) {
    if (breakHours <= HOURS_EPSILON) break;
    if (row.hours <= HOURS_EPSILON) continue;
    const taken = Math.min(row.hours, breakHours);
    const takenCents = taken >= row.hours - HOURS_EPSILON ? row.cents : Math.round((row.cents * taken) / row.hours);
    row.hours -= taken;
    row.cents -= takenCents;
    breakHours -= taken;
  }
  const kept = rows.filter((row) => row.hours > HOURS_EPSILON);
  const keptCents = kept.reduce((sum, row) => sum + row.cents, 0);
  return { rows: kept, adjustmentCents: shift.totalCents - (shift.mealBreakPenalty?.cents ?? 0) - keptCents };
}

function leftOutReason(week: ReportWeek): LeftOutReason | null {
  if (week.today === null) return "noState";
  if (week.weekEnd >= week.today) return "notFinished";
  if (!week.clocked) return "noClockTimes";
  if (!week.finished) return "notFinished";
  return null;
}

// Worked hours from clock times for every finished week touching the range, cut to the range's days
export function payrollExport(weeks: readonly ReportWeek[], range: ReportRange): PayrollExport {
  const result: PayrollExport = { range, rows: [], weeksIncluded: [], weeksLeftOut: [], waitingRecords: 0, undecidedRecords: 0 };
  const beside = { waiting: 0, undecided: 0 };
  const inRange = (date: string) => date >= range.from && date <= range.to;
  for (const week of weeks) {
    if (week.weekEnd < range.from || week.weekStart > range.to) continue;
    const reason = leftOutReason(week);
    if (reason !== null || !week.clocked) {
      result.weeksLeftOut.push({ weekStart: week.weekStart, reason: reason ?? "noClockTimes" });
      continue;
    }
    result.weeksIncluded.push(week.weekStart);
    result.waitingRecords += week.waitingRecords.filter(inRange).length;
    result.undecidedRecords += week.undecidedRecords.filter(inRange).length;
    beside.waiting += week.waitingRecords.filter((date) => !inRange(date)).length;
    beside.undecided += week.undecidedRecords.filter((date) => !inRange(date)).length;
    if (beside.waiting + beside.undecided > 0) result.besideRange = beside;
    const { cost, shifts: clockedShifts } = week.clocked;
    const base = { weekStart: week.weekStart };
    const costedIds = new Set<string>();

    for (const person of cost.people) {
      if (person.status !== "costed") continue;
      costedIds.add(person.staffId);
      const { staffId, result: weekCost } = person;
      for (const shiftCost of weekCost.shifts) {
        const date = shiftCost.shift.shiftDate;
        if (!inRange(date)) continue;
        const note = `${shiftCost.shift.startTime} to ${shiftCost.shift.endTime}`;
        const split = payTypeRows(shiftCost);
        for (const row of split.rows) {
          result.rows.push({
            ...base,
            date,
            staffId,
            kind: "hours",
            payType: row.payType,
            percent: row.percent,
            baseHourlyCents: shiftCost.base.permanentHourlyCents,
            hours: row.hours,
            ...(row.topUpHours ? { topUpHours: Math.min(row.topUpHours, row.hours) } : {}),
            amountCents: null,
            estimateCents: row.cents,
            note,
          });
        }
        const mealBreak = shiftCost.mealBreakPenalty;
        if (mealBreak && mealBreak.cents !== 0) {
          // An amount, not hours: these minutes are already in the hours rows, and a second lot of hours would make the
          // person look like they worked longer
          result.rows.push({
            ...base,
            date,
            staffId,
            kind: "mealBreak",
            payType: mealBreak.reason === "late" ? "Late meal break extra" : "Missed meal break extra",
            percent: mealBreak.percent,
            baseHourlyCents: shiftCost.base.permanentHourlyCents,
            hours: null,
            amountCents: mealBreak.cents,
            estimateCents: null,
            note: `${note}. ${mealBreakExtraWords(mealBreak)}, on top of the hours`,
          });
        }
        if (split.adjustmentCents !== 0) {
          result.rows.push({
            ...base,
            date,
            staffId,
            kind: "adjustment",
            payType: "Adjustment to Eebra's estimate",
            percent: null,
            baseHourlyCents: null,
            hours: null,
            amountCents: split.adjustmentCents,
            estimateCents: null,
            note: `${note}. The unpaid break taken off at the shift's lowest rate, or higher duties pay. Check against your payroll`,
          });
        }
      }
      for (const allowance of weekCost.allowances) {
        const date = allowance.date ?? week.weekEnd;
        if (!inRange(date) || allowance.cents === 0) continue;
        result.rows.push({
          ...base,
          date,
          staffId,
          kind: "allowance",
          payType: allowance.label,
          percent: null,
          baseHourlyCents: null,
          hours: null,
          amountCents: allowance.cents,
          estimateCents: null,
          note: allowance.date === undefined ? "For the whole week" : "",
        });
      }
      const shortfall = weekCost.guaranteedHoursShortfall;
      if (shortfall && shortfall.hours > HOURS_EPSILON && inRange(week.weekEnd)) {
        // Rostered shifts nobody clocked in for (and no sick call) make a shortfall too: then it is for the payroll
        // person to check, not money owed
        const missed = week.noClockIn.has(staffId);
        result.rows.push({
          ...base,
          date: week.weekEnd,
          staffId,
          kind: "guaranteedHours",
          payType: missed ? "Check: guaranteed hours not worked" : "Guaranteed hours not worked",
          percent: 100,
          baseHourlyCents: null,
          hours: shortfall.hours,
          amountCents: null,
          estimateCents: missed ? null : shortfall.cents,
          note: missed
            ? "For the whole week: under their guaranteed hours, but they missed a rostered shift with no sick call recorded. Decide whether it is paid"
            : "For the whole week: their guaranteed hours are paid even when not rostered",
        });
      }
    }
    for (const [key, absence] of cost.absences) {
      const [date, staffId] = key.split("|") as [string, string];
      if (!absence.paid || absence.leaveHours <= HOURS_EPSILON || !inRange(date)) continue;
      result.rows.push({
        ...base,
        date,
        staffId,
        kind: "leave",
        payType: absence.publicHoliday ? "Public holiday not worked (away sick or caring)" : "Paid personal leave",
        percent: 100,
        baseHourlyCents: null,
        hours: absence.leaveHours,
        amountCents: null,
        estimateCents: absence.leaveCents,
        note: "Not worked: from the sick call on the roster",
      });
    }
    // People Eebra can't cost, and people removed from the Staff list, go as plain hours so nothing is dropped
    const reasons = new Map(cost.people.map((person) => [person.staffId, uncostedReason(person)]));
    for (const shift of clockedShifts) {
      if (costedIds.has(shift.staffId) || !inRange(shift.date)) continue;
      result.rows.push({
        ...base,
        date: shift.date,
        staffId: shift.staffId,
        kind: "notCosted",
        payType: "Hours worked (not costed)",
        percent: null,
        baseHourlyCents: null,
        hours: realPaidMinutes(shift, week.jurisdiction) / 60,
        amountCents: null,
        estimateCents: null,
        note: `${shift.startTime} to ${shift.endTime}. Not costed: ${reasons.get(shift.staffId) || "Removed from the Staff list"}`,
      });
    }
  }
  result.rows.sort((left, right) => left.date.localeCompare(right.date) || left.staffId.localeCompare(right.staffId));
  return result;
}

// CSV

// A cell a spreadsheet can't run as a formula: text starting with = + - @ (or a tab or return) gets a leading quote.
// Numbers are written by us and never prefixed. Commas, quotes and line breaks are quoted.
export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  let text = typeof value === "number" ? String(value) : value;
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows: readonly (readonly (string | number | null)[])[]): string {
  // A byte order mark so Excel reads names with accents correctly, and Windows line endings
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

// Numbers stay numbers, so a negative amount is never treated as text that could be a formula
function dollars(cents: number | null): number | null {
  return cents === null ? null : Math.round(cents) / 100;
}

function hoursText(hours: number | null): number | null {
  return hours === null ? null : Math.round(hours * 10000) / 10000;
}

export const PAYROLL_CSV_HEADER = [
  "Store",
  "Week starting",
  "Date",
  "Staff ID",
  "Person",
  "Pay type",
  "Percent of base rate",
  "Base rate per hour",
  "Hours",
  "Allowance amount",
  "Eebra estimate",
  "Note",
] as const;

export function payrollCsv(exported: PayrollExport, storeName: string, nameOf: (staffId: string) => string): string {
  const rows: (string | number | null)[][] = [[...PAYROLL_CSV_HEADER]];
  for (const row of exported.rows) {
    rows.push([
      storeName,
      row.weekStart,
      row.date,
      row.staffId,
      nameOf(row.staffId),
      row.payType,
      row.percent,
      dollars(row.baseHourlyCents),
      hoursText(row.hours),
      dollars(row.amountCents),
      dollars(row.estimateCents),
      row.note,
    ]);
  }
  return toCsv(rows);
}

export const COST_CSV_HEADER = [
  "Store",
  "From",
  "To",
  "Staff ID",
  "Person",
  "Rostered hours",
  "Rostered estimate",
  "Rostered super",
  "Clocked hours",
  "Clocked estimate",
  "Clocked super",
  "Clocked meal break extra",
  "Note",
] as const;

function clockedWeeksWords(period: PeriodCost): string {
  return period.clocked === null ? "No clock times in this period" : `Clocked: ${period.weeksWithClockTimes} of ${period.weekCount} weeks have clock times`;
}

// The wage cost report as a CSV: one line per person, then the store total
export function costCsv(period: PeriodCost, storeName: string, nameOf: (staffId: string) => string): string {
  const rows: (string | number | null)[][] = [[...COST_CSV_HEADER]];
  const line = (staffId: string, person: string, rostered: Slice, clocked: Slice | null, costed: boolean, note: string) => [
    storeName,
    period.range.from,
    period.range.to,
    staffId,
    person,
    hoursText(rostered.hours),
    costed ? dollars(rostered.cents) : null,
    costed ? dollars(rostered.superCents) : null,
    clocked ? hoursText(clocked.hours) : null,
    clocked && costed ? dollars(clocked.cents) : null,
    clocked && costed ? dollars(clocked.superCents) : null,
    clocked && costed ? dollars(clocked.mealBreakCents) : null,
    note,
  ];
  for (const person of period.people) {
    rows.push(line(person.staffId, nameOf(person.staffId), person.rostered, person.clocked, person.costed, person.costed ? "" : `Not costed: ${person.reason ?? ""}`));
  }
  const clockedNote = clockedWeeksWords(period);
  rows.push(line("", "Total (costed people)", period.rostered, period.clocked, true, ["Estimated wage cost, not payroll.", period.rosterUsed, clockedNote].filter((part) => part !== "").join(" ")));
  return toCsv(rows);
}

// Excel files: the same figures as the CSVs for a person to read, check or print. Names come first and the staff ID
// last, and a second sheet says what the figures are.

const ABOUT_COLUMNS: XlsxColumn[] = [
  { header: "About this file", kind: "text", width: 24 },
  { header: "", kind: "note", width: 90 },
];

// "Mon 8 Mar 2027"
function longDay(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).replace(",", "");
}

const COST_XLSX_COLUMNS: XlsxColumn[] = [
  { header: "Person", kind: "text", width: 28 },
  { header: "From", kind: "date", width: 18 },
  { header: "To", kind: "date", width: 18 },
  { header: "Rostered hours", kind: "hours", width: 12 },
  { header: "Rostered cost", kind: "money", width: 14 },
  { header: "Rostered super", kind: "money", width: 14 },
  { header: "Clocked hours", kind: "hours", width: 12 },
  { header: "Clocked cost", kind: "money", width: 14 },
  { header: "Clocked super", kind: "money", width: 14 },
  { header: "Meal break extra (in clocked cost)", kind: "money", width: 18 },
  { header: "Note", kind: "note", width: 40 },
  { header: "Staff ID", kind: "text", width: 30 },
];

export function costXlsx(period: PeriodCost, storeName: string, nameOf: (staffId: string) => string): Uint8Array<ArrayBuffer> {
  const line = (staffId: string, person: string, rostered: Slice, clocked: Slice | null, costed: boolean, note: string): XlsxCell[] => [
    person,
    period.range.from,
    period.range.to,
    hoursText(rostered.hours),
    costed ? dollars(rostered.cents) : null,
    costed ? dollars(rostered.superCents) : null,
    clocked ? hoursText(clocked.hours) : null,
    clocked && costed ? dollars(clocked.cents) : null,
    clocked && costed ? dollars(clocked.superCents) : null,
    clocked && costed ? dollars(clocked.mealBreakCents) : null,
    note,
    staffId,
  ];
  const people = period.people
    .map((person) => line(person.staffId, nameOf(person.staffId), person.rostered, person.clocked, person.costed, person.costed ? "" : `Not costed: ${person.reason ?? ""}`))
    .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
  const about: XlsxCell[][] = [
    ["Store", storeName],
    ["Period", `${longDay(period.range.from)} to ${longDay(period.range.to)}`],
    ["What this is", "Estimated wage cost, not payroll. The total is for people Eebra can cost."],
  ];
  if (period.rosterUsed !== "") about.push(["Rostered", period.rosterUsed]);
  about.push(["Clocked", `${clockedWeeksWords(period)}.`]);
  return writeXlsx([
    { name: "Wage cost", columns: COST_XLSX_COLUMNS, rows: [...people, line("", "Total (costed people)", period.rostered, period.clocked, true, "")], boldLastRow: true },
    { name: "About", columns: ABOUT_COLUMNS, rows: about },
  ]);
}

const PAYROLL_XLSX_COLUMNS: XlsxColumn[] = [
  { header: "Date", kind: "date", width: 18 },
  { header: "Person", kind: "text", width: 28 },
  { header: "Pay type", kind: "note", width: 34 },
  { header: "Hours", kind: "hours", width: 10 },
  { header: "Percent of base rate", kind: "percent", width: 12 },
  { header: "Base rate per hour", kind: "money", width: 12 },
  { header: "Allowance amount", kind: "money", width: 12 },
  { header: "Eebra estimate", kind: "money", width: 13 },
  { header: "Note", kind: "note", width: 44 },
  { header: "Week starting", kind: "date", width: 18 },
  { header: "Staff ID", kind: "text", width: 30 },
];

export const LEFT_OUT_WORDS: Record<LeftOutReason, string> = {
  noState: "the store has no state set",
  notFinished: "isn't over yet, or someone is still clocked in",
  noClockTimes: "has no clock times",
};

// Questions on days outside the range that share a week with it, or null when there are none
export function besideRangeWords(exported: Pick<PayrollExport, "besideRange">): string | null {
  const open = (exported.besideRange?.waiting ?? 0) + (exported.besideRange?.undecided ?? 0);
  if (open === 0) return null;
  return `${open === 1 ? "1 clock time" : `${open} clock times`} just outside these days ${open === 1 ? "waits" : "wait"} for a decision, in a week that is partly in this file. The answer can change the overtime here, so decide first.`;
}

export function payrollXlsx(exported: PayrollExport, storeName: string, nameOf: (staffId: string) => string): Uint8Array<ArrayBuffer> {
  const about: XlsxCell[][] = [
    ["Store", storeName],
    ["Period", `${longDay(exported.range.from)} to ${longDay(exported.range.to)}`],
    ["What this is", "Worked hours for your payroll provider, not a payslip: clock times after a manager's decisions, never roster hours, split by day and pay type. To load hours into MYOB, use the MYOB file on the Reports page; for other software, the CSV."],
    ["Weeks in this file", exported.weeksIncluded.map(longDay).join(", ") || "None"],
  ];
  for (const week of exported.weeksLeftOut) about.push(["Week left out", `The week of ${longDay(week.weekStart)} ${LEFT_OUT_WORDS[week.reason]}.`]);
  if (exported.waitingRecords > 0) about.push(["Not in this file", `Clock times waiting for a decision: ${exported.waitingRecords}`]);
  if (exported.undecidedRecords > 0) about.push(["At the clock times", `Early starts, late finishes or times a tablet kept, with no decision yet: ${exported.undecidedRecords}`]);
  const beside = besideRangeWords(exported);
  if (beside) about.push(["Could still change", beside]);
  return writeXlsx([
    {
      name: "Worked hours",
      columns: PAYROLL_XLSX_COLUMNS,
      rows: exported.rows.map((row) => [
        row.date,
        nameOf(row.staffId),
        row.payType,
        hoursText(row.hours),
        row.percent,
        dollars(row.baseHourlyCents),
        dollars(row.amountCents),
        dollars(row.estimateCents),
        row.note,
        row.weekStart,
        row.staffId,
      ]),
    },
    { name: "About", columns: ABOUT_COLUMNS, rows: about },
  ]);
}

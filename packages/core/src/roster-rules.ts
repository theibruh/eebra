// Roster rules from the awards that limit how people may be rostered: meal breaks, rest between
// shifts, days off and long days. Warnings only: nothing here changes the wage estimate, which lives
// in roster-cost.ts and awards/week-cost.ts. Pure, so it runs in the browser on the roster page.
//
// Every rule comes from the award text in force on 19 Dec 2026 (Ticket 7 push 4, see the end of
// awards/sources.md). Rules the wage engine already turns into a cost note (Retail rest between shifts,
// minimum shift lengths, Restaurant 8 hours after overtime) are not repeated here.
//
// Severity: "mustFix" is a rule the award says must not be broken. "check" is a rule that can be varied
// by agreement or depends on something Eebra cannot see (a roster changeover, a written request).

import type { AwardCode, CalendarDate } from "./awards/award-types.ts";
import { ageOn } from "./awards/base-rate.ts";
import { addDays, isoWeekday, isWithinWeek, weekDates } from "./roster-week.ts";
import { formatDuration, MINUTES_PER_DAY, measureShift } from "./shift-math.ts";
import { plannedBreakWarnings } from "./break-rules.ts";
import type { PlannedBreak } from "./shift-breaks.ts";
import type { EmploymentType } from "./types.ts";

export type RosterRuleKind =
  | "mealBreak"
  // A planned meal break later, or earlier, than the award allows
  | "mealBreakTime"
  // Fewer paid rest breaks planned than the award gives
  | "restBreak"
  // A planned break that leaves nobody on while the store is open (shift-breaks.ts works it out)
  | "breakCover"
  | "juniorLongShift"
  | "restBetweenShifts"
  | "partTimeTwoDaysOff"
  | "consecutiveDaysOff"
  | "moreThanFiveDays"
  | "tooManyDaysInARow"
  | "sundayWorkerWeekendOff"
  | "eightDaysOffInFourWeeks"
  | "breakAfterLongDays"
  | "tooManyLongDays"
  | "fullTimeDaysOff"
  | "fullTimeDaysInARow"
  // A shift on a day the person has asked for, or been approved for, time off
  | "timeOff"
  // A shift outside the hours the person has said they can work
  | "outsideAvailability";

export type RosterRuleSeverity = "mustFix" | "check";

export interface RosterWarning {
  staffId: string;
  // Null for a note about the whole week
  date: CalendarDate | null;
  kind: RosterRuleKind;
  severity: RosterRuleSeverity;
  text: string;
  // Where the rule comes from, for example "MA000004 15.7(d)"
  clause: string;
}

export interface RosterRulesPerson {
  staffId: string;
  dateOfBirth: CalendarDate;
  employmentType: EmploymentType | null;
  // Retail shiftworkers have paid meal breaks, so a shift without an unpaid break is fine
  isShiftworker: boolean;
}

export interface RosterRulesShift {
  staffId: string;
  date: CalendarDate;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  // The planned breaks with their kinds and times. Missing on shifts saved before breaks had them.
  breaks?: PlannedBreak[] | null;
}

export interface RosterRulesInput {
  awardCode: AwardCode | null;
  weekStart: CalendarDate;
  people: RosterRulesPerson[];
  // Every shift from three weeks before weekStart to the end of the week after it, the same range
  // the roster page loads for the wage estimate
  shifts: RosterRulesShift[];
  // Optional: a run of days in a row is flagged on its first day on or after this date, so the Dashboard
  // (which skips past days) still shows a run that began earlier in the week. The roster page leaves it out.
  fromDate?: CalendarDate;
}

const RETAIL: AwardCode = "MA000004";
const FAST_FOOD: AwardCode = "MA000003";
const RESTAURANT: AwardCode = "MA000119";
const HOSPITALITY: AwardCode = "MA000009";

const LONG_DAY_MINUTES = 600;
const FOUR_WEEKS_DAYS = 28;

interface PlacedShift {
  date: CalendarDate;
  // Minutes from a fixed day, so shifts on different dates compare directly
  startAt: number;
  endAt: number;
  workedMinutes: number;
  unpaidBreakMinutes: number;
  startTime: string;
  endTime: string;
  breaks: PlannedBreak[] | null;
}

function dayNumber(date: CalendarDate): number {
  return Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
}

function place(shift: RosterRulesShift): PlacedShift {
  const span = measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes);
  const base = dayNumber(shift.date) * MINUTES_PER_DAY;
  return {
    date: shift.date,
    startAt: base + span.startMinute,
    endAt: base + span.endMinute,
    workedMinutes: span.paidMinutes,
    unpaidBreakMinutes: shift.unpaidBreakMinutes,
    startTime: shift.startTime,
    endTime: shift.endTime,
    breaks: shift.breaks ?? null,
  };
}

const SHORT_DAY = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

function shortDay(date: CalendarDate): string {
  return SHORT_DAY.format(new Date(`${date}T00:00:00Z`));
}

function hoursText(minutes: number): string {
  return formatDuration(Math.round(minutes));
}

// One person's shifts, with quick answers to "worked that day" and "a full day off"
class PersonDays {
  readonly byDate = new Map<CalendarDate, PlacedShift>();

  constructor(shifts: PlacedShift[]) {
    for (const shift of shifts) {
      // One shift per person per day on the roster; keep the longer if data ever has two
      const existing = this.byDate.get(shift.date);
      if (!existing || shift.workedMinutes > existing.workedMinutes) this.byDate.set(shift.date, shift);
    }
  }

  worked(date: CalendarDate): boolean {
    return this.byDate.has(date);
  }

  // No shift starts that day and none from the day before runs into it
  fullDayOff(date: CalendarDate): boolean {
    if (this.byDate.has(date)) return false;
    const before = this.byDate.get(addDays(date, -1));
    return !before || before.endAt <= (dayNumber(date)) * MINUTES_PER_DAY;
  }

  workedCount(dates: CalendarDate[]): number {
    return dates.filter((date) => this.worked(date)).length;
  }

  hasAnyShift(dates: CalendarDate[]): boolean {
    return dates.some((date) => this.worked(date));
  }

  // Longest run of full days off in a row inside the dates (which must be consecutive)
  longestDaysOffRun(dates: CalendarDate[]): number {
    let best = 0;
    let run = 0;
    for (const date of dates) {
      run = this.fullDayOff(date) ? run + 1 : 0;
      best = Math.max(best, run);
    }
    return best;
  }
}

function datesFrom(start: CalendarDate, count: number): CalendarDate[] {
  return Array.from({ length: count }, (_unused, offset) => addDays(start, offset));
}

export function checkRosterRules(input: RosterRulesInput): RosterWarning[] {
  const { awardCode, weekStart } = input;
  if (awardCode === null) return [];
  const warnings: RosterWarning[] = [];
  const thisWeek = weekDates(weekStart);
  const shiftsByPerson = new Map<string, PlacedShift[]>();
  for (const shift of input.shifts) {
    const list = shiftsByPerson.get(shift.staffId) ?? [];
    list.push(place(shift));
    shiftsByPerson.set(shift.staffId, list);
  }

  for (const person of input.people) {
    const days = new PersonDays(shiftsByPerson.get(person.staffId) ?? []);
    if (!days.hasAnyShift(thisWeek)) continue;
    const add = (warning: Omit<RosterWarning, "staffId">) => warnings.push({ staffId: person.staffId, ...warning });

    for (const date of thisWeek) {
      const shift = days.byDate.get(date);
      if (!shift) continue;
      checkMealBreak(awardCode, person, shift, add);
      checkJuniorLongShift(awardCode, person, shift, add);
      checkRestBetweenShifts(awardCode, person, days, shift, add);
    }

    const fromDate = input.fromDate ?? weekStart;
    if (awardCode === RETAIL) checkRetailDays(days, weekStart, thisWeek, fromDate, add);
    if (awardCode === RESTAURANT || awardCode === HOSPITALITY) {
      checkPartTimeTwoDaysOff(awardCode, person, days, thisWeek, add);
      checkLongDays(awardCode, person, days, weekStart, thisWeek, add);
      if (awardCode === RESTAURANT) checkEightDaysOff(days, weekStart, add);
      if (awardCode === HOSPITALITY && person.employmentType === "fullTime") {
        checkHospitalityFullTimeDays(days, weekStart, fromDate, add);
      }
    }
  }

  return warnings.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
}

type Add = (warning: Omit<RosterWarning, "staffId">) => void;

// Retail Table 3 and 16.5(c): more than 5 hours worked needs a 30 minute unpaid meal break, 10 hours or
// more needs two. Fast Food Table 2 and 14.5(c): 5 hours or more. Restaurant Table 2: 5 hours or more.
// Hospitality Table 2: more than 6 hours. Null when a shift this long needs none.
// The roster warning and the inbox note about a shift worked with no meal break both ask here.
export function mealBreakNeededFor(awardCode: AwardCode, isShiftworker: boolean, workedMinutes: number): { neededMinutes: number; clause: string } | null {
  if (awardCode === RETAIL && isShiftworker) return null;
  const worked = workedMinutes;
  let neededMinutes = 0;
  let clause = "";
  if (awardCode === RETAIL) {
    clause = "MA000004 16.2 Table 3, 16.5(c)";
    if (worked >= 600) neededMinutes = 60;
    else if (worked > 300) neededMinutes = 30;
  } else if (awardCode === FAST_FOOD) {
    clause = "MA000003 14.1 Table 2, 14.5(c)";
    if (worked >= 300) neededMinutes = 30;
  } else if (awardCode === RESTAURANT) {
    clause = "MA000119 16.2 Table 2";
    if (worked >= 300) neededMinutes = 30;
  } else if (awardCode === HOSPITALITY) {
    clause = "MA000009 16.2 Table 2, 16.5";
    if (worked > 360) neededMinutes = 30;
  }
  return neededMinutes === 0 ? null : { neededMinutes, clause };
}

function checkMealBreak(awardCode: AwardCode, person: RosterRulesPerson, shift: PlacedShift, add: Add): void {
  const worked = shift.workedMinutes;
  const needed = mealBreakNeededFor(awardCode, person.isShiftworker, worked);
  for (const warning of plannedBreakWarnings(awardCode, shift, needed !== null)) add({ date: shift.date, severity: "check", ...warning });
  // With the breaks written down, only ones of 30 minutes or more are meal breaks, and an hour in one go is one break
  const mealMinutes = shift.breaks ? shift.breaks.filter((one) => one.kind === "meal" && one.minutes >= 30).length * 30 : shift.unpaidBreakMinutes;
  if (!needed || mealMinutes >= needed.neededMinutes) return;
  const { neededMinutes, clause } = needed;

  let text: string;
  if (neededMinutes === 60) {
    text = `${hoursText(worked)} shift needs two unpaid meal breaks of at least 30 minutes, and ${mealMinutes === 0 ? "none is" : shift.breaks ? "only one is" : `only ${shift.unpaidBreakMinutes} minutes is`} planned`;
  } else if (awardCode === RESTAURANT || awardCode === HOSPITALITY) {
    text = `${hoursText(worked)} shift with no 30 minute meal break planned. If it isn't given, the award adds 50% from ${awardCode === HOSPITALITY ? "the 6 hour mark" : "when it was due"}`;
  } else {
    text = `${hoursText(worked)} shift with no 30 minute meal break planned. Nobody can work more than 5 hours without one`;
  }
  add({ date: shift.date, kind: "mealBreak", severity: "check", text, clause });
}

// Restaurant and Hospitality 13.3: nobody under 18 works more than 10 hours in a shift
function checkJuniorLongShift(awardCode: AwardCode, person: RosterRulesPerson, shift: PlacedShift, add: Add): void {
  if (awardCode !== RESTAURANT && awardCode !== HOSPITALITY) return;
  if (shift.workedMinutes <= LONG_DAY_MINUTES) return;
  if (ageOn(person.dateOfBirth, shift.date) >= 18) return;
  add({
    date: shift.date,
    kind: "juniorLongShift",
    severity: "mustFix",
    text: `Under 18 and rostered ${hoursText(shift.workedMinutes)}. Under 18s can't work more than 10 hours in a shift`,
    clause: `${awardCode} 13.3`,
  });
}

// Restaurant 15.1(e) (not casuals) and Hospitality 15.5(e) (full and part time): 10 hours between finishing
// one day and starting the next, 8 on a changeover of rosters. No pay for a breach, so a warning only.
function checkRestBetweenShifts(
  awardCode: AwardCode,
  person: RosterRulesPerson,
  days: PersonDays,
  shift: PlacedShift,
  add: Add,
): void {
  if (awardCode !== RESTAURANT && awardCode !== HOSPITALITY) return;
  if (person.employmentType !== "fullTime" && person.employmentType !== "partTime") return;
  const before = days.byDate.get(addDays(shift.date, -1));
  if (!before) return;
  const gap = shift.startAt - before.endAt;
  if (gap >= 600) return;
  const clause = awardCode === RESTAURANT ? "MA000119 15.1(e)" : "MA000009 15.5(e)";
  if (gap < 480) {
    add({
      date: shift.date,
      kind: "restBetweenShifts",
      severity: "mustFix",
      text: `Only ${hoursText(Math.max(0, gap))} since yesterday's shift ended. They need at least 10 hours (8 when the roster changes over)`,
      clause,
    });
    return;
  }
  add({
    date: shift.date,
    kind: "restBetweenShifts",
    severity: "check",
    text: `Only ${hoursText(gap)} since yesterday's shift ended. They need 10 hours, or 8 only when their roster is changing over`,
    clause,
  });
}

// Restaurant 10.7(c) and Hospitality 10.7(b): a part timer has 2 days off each week
function checkPartTimeTwoDaysOff(
  awardCode: AwardCode,
  person: RosterRulesPerson,
  days: PersonDays,
  thisWeek: CalendarDate[],
  add: Add,
): void {
  if (person.employmentType !== "partTime") return;
  const daysOff = thisWeek.filter((date) => days.fullDayOff(date)).length;
  if (daysOff >= 2) return;
  add({
    date: null,
    kind: "partTimeTwoDaysOff",
    severity: "mustFix",
    text: `${daysOff === 0 ? "No days off" : "Only 1 day off"} this week. Part timers must have 2 days off each week`,
    clause: `${awardCode} 10.7`,
  });
}

// Retail 15.7 and 15.8. The award says "an employee", so these are checked for every employment type.
function checkRetailDays(
  days: PersonDays,
  weekStart: CalendarDate,
  thisWeek: CalendarDate[],
  fromDate: CalendarDate,
  add: Add,
): void {
  const weekBefore = datesFrom(addDays(weekStart, -7), 7);
  const weekAfter = datesFrom(addDays(weekStart, 7), 7);
  const nextWeekRostered = days.hasAnyShift(weekAfter);

  // 15.7(e): at most 6 days in a row. Flag the first day of this week that is the 7th or later in a run.
  let run = 0;
  let flagged = false;
  for (const date of datesFrom(addDays(weekStart, -21), 35)) {
    run = days.worked(date) ? run + 1 : 0;
    if (!flagged && run > 6 && isWithinWeek(date, weekStart) && date >= fromDate) {
      flagged = true;
      add({
        date,
        kind: "tooManyDaysInARow",
        severity: "mustFix",
        text: `${shortDay(date)} is day ${run} in a row. Nobody can work more than 6 days in a row`,
        clause: "MA000004 15.7(e)",
      });
    }
  }

  // 15.7(b), (c): ordinary hours on at most 5 days a week, or 6 in one week of a fortnight when the
  // other week has 4 or fewer. The fortnight's other week can be the one before or the one after.
  const workedDays = days.workedCount(thisWeek);
  if (workedDays > 5) {
    const otherWeekShort =
      days.workedCount(weekBefore) <= 4 || (nextWeekRostered && days.workedCount(weekAfter) <= 4);
    if (workedDays > 6 || !otherWeekShort) {
      add({
        date: null,
        kind: "moreThanFiveDays",
        severity: "check",
        text: `Works ${workedDays} days this week. Retail allows 5, or 6 when the week before or after has 4 days or fewer`,
        clause: "MA000004 15.7(b), (c)",
      });
    }
  }

  // 15.7(d): 2 days off in a row each week, or 3 in a row over a fortnight, unless the employee asked in
  // writing for something different. A week after with no shifts yet is not counted, so an unrostered
  // week can't hide a problem.
  if (days.longestDaysOffRun(thisWeek) < 2) {
    const withBefore = days.longestDaysOffRun([...weekBefore, ...thisWeek]) >= 3;
    const withAfter = nextWeekRostered && days.longestDaysOffRun([...thisWeek, ...weekAfter]) >= 3;
    if (!withBefore && !withAfter) {
      add({
        date: null,
        kind: "consecutiveDaysOff",
        severity: "check",
        text: "No 2 days off in a row this week, or 3 in a row over the fortnight. Needed unless they asked in writing for a different pattern",
        clause: "MA000004 15.7(d)",
      });
    }
  }

  // 15.8: someone who regularly works Sundays gets 3 days off in a row, including a Saturday and Sunday,
  // every 4 weeks. "Regularly" is read as working at least 3 of the 4 Sundays up to this week.
  const fourWeeks = datesFrom(addDays(weekStart, -21), FOUR_WEEKS_DAYS);
  const sundays = fourWeeks.filter((date) => isoWeekday(date) === 7);
  const sundaysWorked = sundays.filter((date) => days.worked(date)).length;
  const thisSunday = thisWeek.find((date) => isoWeekday(date) === 7);
  if (sundaysWorked >= 3 && thisSunday !== undefined && days.worked(thisSunday)) {
    const hasLongWeekend = sundays.some((sunday) => {
      const saturday = addDays(sunday, -1);
      if (!days.fullDayOff(saturday) || !days.fullDayOff(sunday)) return false;
      return days.fullDayOff(addDays(saturday, -1)) || days.fullDayOff(addDays(sunday, 1));
    });
    if (!hasLongWeekend) {
      add({
        date: null,
        kind: "sundayWorkerWeekendOff",
        severity: "check",
        text: "Works most Sundays but has had no Saturday and Sunday off with a third day in the last 4 weeks. Needed unless they asked in writing for something else",
        clause: "MA000004 15.8",
      });
    }
  }
}

// Restaurant 15.1(c), (d) (every employee) and Hospitality 15.1(c), 15.2(c), (d) (full and part time):
// more than 3 days in a row over 10 ordinary hours needs a 48 hour break after the last of them, and at
// most 8 days over 10 hours in 4 weeks. Worked hours stand in for ordinary hours.
function checkLongDays(
  awardCode: AwardCode,
  person: RosterRulesPerson,
  days: PersonDays,
  weekStart: CalendarDate,
  thisWeek: CalendarDate[],
  add: Add,
): void {
  if (awardCode === HOSPITALITY && person.employmentType !== "fullTime" && person.employmentType !== "partTime") return;
  const isLong = (date: CalendarDate) => (days.byDate.get(date)?.workedMinutes ?? 0) > LONG_DAY_MINUTES;
  const clauseRun = awardCode === RESTAURANT ? "MA000119 15.1(c)" : "MA000009 15.1(c)(iii), 15.2(c)";
  const clauseCount = awardCode === RESTAURANT ? "MA000119 15.1(d)" : "MA000009 15.1(c)(iv), 15.2(d)";

  // A run of 4 or more long days, then the next shift within 48 hours of the last one ending
  const span = datesFrom(addDays(weekStart, -21), 35);
  let run = 0;
  for (const date of span) {
    if (isLong(date)) {
      run += 1;
      continue;
    }
    if (run > 3) {
      const lastLong = days.byDate.get(addDays(date, -1));
      const next = [...days.byDate.values()]
        .filter((shift) => lastLong && shift.startAt >= lastLong.endAt)
        .sort((a, b) => a.startAt - b.startAt)[0];
      if (lastLong && next && next.startAt - lastLong.endAt < 48 * 60 && isWithinWeek(next.date, weekStart)) {
        add({
          date: next.date,
          kind: "breakAfterLongDays",
          severity: "mustFix",
          text: `After ${run} days in a row over 10 hours they need a 48 hour break, but this shift starts ${hoursText(next.startAt - lastLong.endAt)} later`,
          clause: clauseRun,
        });
      }
    }
    run = 0;
  }

  const fourWeeks = datesFrom(addDays(weekStart, -21), FOUR_WEEKS_DAYS);
  const longDays = fourWeeks.filter(isLong).length;
  if (longDays > 8 && thisWeek.some(isLong)) {
    add({
      date: null,
      kind: "tooManyLongDays",
      severity: "mustFix",
      text: `${longDays} days over 10 hours in the last 4 weeks. The most allowed is 8`,
      clause: clauseCount,
    });
  }
}

// Restaurant 15.1(f): at least 8 full days off in a 4 week period, for every employee
function checkEightDaysOff(days: PersonDays, weekStart: CalendarDate, add: Add): void {
  const fourWeeks = datesFrom(addDays(weekStart, -21), FOUR_WEEKS_DAYS);
  const daysOff = fourWeeks.filter((date) => days.fullDayOff(date)).length;
  if (daysOff >= 8) return;
  add({
    date: null,
    kind: "eightDaysOffInFourWeeks",
    severity: "mustFix",
    text: `Only ${daysOff} full ${daysOff === 1 ? "day" : "days"} off in the 4 weeks up to this one. They need at least 8`,
    clause: "MA000119 15.1(f)",
  });
}

// Hospitality 15.1(b): a full timer works 38 hours a week in an agreed arrangement. Eebra doesn't store
// which one, so only what holds for them all is checked, as a "check": every listed arrangement gives at
// least 8 days off in 4 weeks ((i) a 19 day month, (ii) to (iv) 4 or 5 days a week, (v) 4 days off per
// 2 weeks, (vi) and (vii) 8 days off per 4 weeks). The 152 and 160 hour arrangements also cap a run at 10
// days in a row (15.1(d)(i), (e)(i)); a run past 10 is flagged with that named.
function checkHospitalityFullTimeDays(days: PersonDays, weekStart: CalendarDate, fromDate: CalendarDate, add: Add): void {
  const fourWeeks = datesFrom(addDays(weekStart, -21), FOUR_WEEKS_DAYS);
  const daysOff = fourWeeks.filter((date) => days.fullDayOff(date)).length;
  if (daysOff < 8) {
    add({
      date: null,
      kind: "fullTimeDaysOff",
      severity: "check",
      text: `Only ${daysOff} full ${daysOff === 1 ? "day" : "days"} off in the 4 weeks up to this one. Every full time arrangement in this award gives at least 8`,
      clause: "MA000009 15.1(b)",
    });
  }

  let run = 0;
  let flagged = false;
  for (const date of datesFrom(addDays(weekStart, -21), 35)) {
    run = days.worked(date) ? run + 1 : 0;
    if (!flagged && run > 10 && isWithinWeek(date, weekStart) && date >= fromDate) {
      flagged = true;
      add({
        date,
        kind: "fullTimeDaysInARow",
        severity: "check",
        text: `${shortDay(date)} is day ${run} in a row. On a 152 or 160 hour arrangement nobody works more than 10 days in a row without a day off`,
        clause: "MA000009 15.1(d)(i), (e)(i)",
      });
    }
  }
}

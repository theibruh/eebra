// May this person be put on this shift? One set of checks, used by both "Fill from standing shifts"
// (standing-shifts.ts) and "Suggest cheapest roster" (optimiser.ts), so the two never disagree about who can
// work when. Pure, so the API and the browser share it.
//
// A shift is blocked when it lands on the person's rostered day off, on approved time off or time off still
// waiting for an answer, outside their approved availability, over one of their own shifts, takes them past
// their max weekly hours, or brings in a roster rule the award says must not be broken (this week or next, new
// or worse than it already was). A rule that only needs checking never blocks.

import type { AwardCode, CalendarDate } from "./awards/award-types.ts";
import { checkRosterRules, type RosterRulesPerson } from "./roster-rules.ts";
import { addDays, isWithinWeek } from "./roster-week.ts";
import { worksInArea } from "./job-areas.ts";
import { isWorkedShift } from "./shift-absence.ts";
import { MINUTES_PER_DAY, measureShift } from "./shift-math.ts";
import { shiftInsideAvailability, type AvailabilityPattern } from "./staff-availability.ts";
import { timeOffOn, type TimeOffItem } from "./staff-requests.ts";
import { dayOffPatternThatCounts, isDayOffOn, type DayOffPattern } from "./staff-wage-settings.ts";

export interface PlacementPerson extends RosterRulesPerson {
  // The manager's own limit on the person's weekly hours, null for none
  maxWeeklyHours: number | null;
  // Rostered days off as saved. Whether they count depends on the award and the person's type, worked out here.
  dayOffPattern: DayOffPattern | null;
  // The store's areas they can work in, empty for anywhere. Left out where a manager already chose the person (a fill).
  areaIds?: readonly string[];
}

export interface PlacementShift {
  staffId: string;
  date: CalendarDate;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  // Set when they didn't work it, so it counts for nothing here
  absence?: object | null;
  areaId?: string | null;
}

export interface PlacementWeek {
  awardCode: AwardCode | null;
  weekStart: CalendarDate;
  // Approved and waiting requests touching the week or the day after it
  timeOff: readonly TimeOffItem[];
  // Approved availability patterns in force in the week or the morning after it
  availability: readonly AvailabilityPattern[];
}

export type PlacementBlock =
  | { reason: "dayOff" }
  | { reason: "timeOff" }
  | { reason: "timeOffWaiting" }
  | { reason: "outsideAvailability" }
  | { reason: "overlap" }
  | { reason: "otherArea" }
  // The minutes they would reach, and their limit in minutes
  | { reason: "maxHours"; wouldBeMinutes: number; limitMinutes: number };

// Minutes from a fixed day, so shifts on neighbouring days can be compared
function spanOf(shift: PlacementShift): { from: number; to: number } {
  const base = (Date.parse(`${shift.date}T00:00:00Z`) / 86_400_000) * MINUTES_PER_DAY;
  const span = measureShift(shift.startTime, shift.endTime, 0);
  return { from: base + span.startMinute, to: base + span.endMinute };
}

function paidMinutesOf(shift: PlacementShift): number {
  return measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes).paidMinutes;
}

// Everything but the award rules, which cost more to check. ownShifts are the person's shifts this week and in
// the weeks around it, without the shift being placed.
export function placementBlock(
  week: PlacementWeek,
  person: PlacementPerson,
  shift: PlacementShift,
  ownShifts: readonly PlacementShift[],
): PlacementBlock | null {
  if (isDayOffOn(dayOffPatternThatCounts(week.awardCode, person.employmentType, person.dayOffPattern), shift.date)) {
    return { reason: "dayOff" };
  }
  const span = measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes);
  // A shift that runs past midnight also needs the next day free. One that ends right at midnight doesn't.
  const away = [
    timeOffOn(week.timeOff, person.staffId, shift.date),
    span.endMinute > MINUTES_PER_DAY ? timeOffOn(week.timeOff, person.staffId, addDays(shift.date, 1)) : null,
  ].filter((item) => item !== null);
  if (away.length > 0) return { reason: away.some((item) => item.status === "approved") ? "timeOff" : "timeOffWaiting" };
  if (!shiftInsideAvailability({ staffId: person.staffId, date: shift.date, startTime: shift.startTime, endTime: shift.endTime }, week.availability)) {
    return { reason: "outsideAvailability" };
  }
  if (!worksInArea(person.areaIds, shift.areaId)) return { reason: "otherArea" };
  const placed = spanOf(shift);
  let weekMinutes = span.paidMinutes;
  for (const other of ownShifts) {
    if (!isWorkedShift(other)) continue;
    const otherSpan = spanOf(other);
    if (otherSpan.from < placed.to && placed.from < otherSpan.to) return { reason: "overlap" };
    if (isWithinWeek(other.date, week.weekStart)) weekMinutes += paidMinutesOf(other);
  }
  // Rounded: 16.1 hours times 60 isn't a whole number of minutes in floating point
  const limitMinutes = person.maxWeeklyHours === null ? null : Math.round(person.maxWeeklyHours * 60);
  if (limitMinutes !== null && weekMinutes > limitMinutes) {
    return { reason: "maxHours", wouldBeMinutes: weekMinutes, limitMinutes };
  }
  return null;
}

// The award rule warnings one person's shifts give, by a key that changes when a problem gets worse
export interface PersonRules {
  // Key to the warning in plain words
  mustFix: ReadonlyMap<string, string>;
  check: ReadonlySet<string>;
}

export function personRules(week: PlacementWeek, person: RosterRulesPerson, ownShifts: readonly PlacementShift[]): PersonRules {
  const worked = ownShifts.filter(isWorkedShift);
  const mustFix = new Map<string, string>();
  const check = new Set<string>();
  // This week, and next week too, since a late Sunday shift can break a rule on next Monday (rest, days in a row)
  for (const [label, start] of [["this", week.weekStart], ["next", addDays(week.weekStart, 7)]] as const) {
    for (const warning of checkRosterRules({ awardCode: week.awardCode, weekStart: start, people: [person], shifts: worked })) {
      // The text carries the counts ("1 day off", "6 days in a row"), so a rule already broken that gets
      // worse reads as a new warning, even when it has no date or is flagged on a run's first day only
      const key = `${label}|${warning.date ?? "week"}|${warning.kind}|${warning.text}`;
      if (warning.severity === "mustFix") mustFix.set(key, warning.text);
      else check.add(key);
    }
  }
  return { mustFix, check };
}

export interface RulesAdded {
  // A must fix rule newly broken, or broken worse, in plain words. Null for none.
  mustFix: string | null;
  // A new rule that only needs checking
  check: boolean;
}

// What the shift on `date` brings in: the person's rules before it, and their shifts and rules with it
export function rulesAddedBy(
  week: PlacementWeek,
  person: RosterRulesPerson,
  before: PersonRules,
  after: PersonRules,
  shiftsWithIt: readonly PlacementShift[],
  date: CalendarDate,
): RulesAdded {
  const newRule = [...after.mustFix].find(([key]) => !before.mustFix.has(key));
  // A run of too many days in a row is flagged once, on its first day in the week, so a run that was already
  // too long reads the same when it grows. Asking from the new shift's day flags that day if it joins such a run.
  const joinsLongRun = checkRosterRules({
    awardCode: week.awardCode,
    weekStart: week.weekStart,
    people: [person],
    shifts: shiftsWithIt.filter(isWorkedShift),
    fromDate: date,
  }).find((warning) => warning.severity === "mustFix" && warning.kind === "tooManyDaysInARow" && warning.date === date);
  return {
    mustFix: joinsLongRun?.text ?? newRule?.[1] ?? null,
    check: [...after.check].some((key) => !before.check.has(key)),
  };
}

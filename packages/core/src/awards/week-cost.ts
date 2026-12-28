// Costs a whole roster week for one person. Takes every shift, decides which
// hours are ordinary and which are overtime, applies overtime rates, and rolls
// up to a weekly total plus a separate super line.
//
// Overtime triggers covered here:
//   - weekly ordinary cap (38 hours by default, both awards)
//   - daily ordinary cap (Retail 9, Fast Food 11)
//   - Retail long day: up to 11 ordinary hours on one day per week, which
//     the employer may roster without agreement (clause 15.5)
//   - more than 5 days a week for Fast Food full time and part time
//     (clause 20.1(a)(d) with the 20.2(b) 6-days-if-next-week-smaller
//     exemption; pass nextWeekWorkedDays on the input to use it), and for
//     Retail full time as a roster condition (15.7(b) and (c), Table 10(iii),
//     6 days allowed when the week before or after has 4 or fewer)
//   - a separate block of work later the same day, including a recall, for
//     Retail full time (15.3, a roster condition) and Fast Food full and part
//     time (13.6 with 20.2(d) and 20.3(d))
//   - Fast Food Sunday overtime 4 hour minimum (clause 20.5): a Sunday
//     shift that is all overtime and does not touch ordinary hours is
//     topped up to 4 hours at the Sunday overtime rate
//   - part time past their agreed weekly hours (clause 10.6 Retail,
//     clause 10/20.3 Fast Food) via contractedWeeklyHours on the input
//   - part time past their agreed hours for a specific shift
//     via agreedShiftHours on the shift input
//   - rest-between-shifts breach pay (Retail clause 16.6): starting work
//     on a new day with less than the minimum break pays every hour at
//     breachPercent (200%, casuals 225%) until a full minimum break.
//     Fast Food does not set a minimum so no breach applies.
//
// Retail shiftwork (Part 6), only for people flagged isShiftworker: shifts
// starting 6pm to before 5am (bakers midnight to before 6am) are paid at the
// shiftwork or baking rates instead of penalties and outside span overtime,
// every break is paid, and daily and weekly overtime still applies.
//
// Also covered, when the caller passes the inputs:
//   - Fast Food time before the rostered start or after the rostered finish
//     (rosteredStartTime and rosteredEndTime on a shift, once actual hours
//     exist from the kiosk in Ticket 8)
//   - working through a planned unpaid break (workedBreak on a shift, from the
//     kiosk's clock times): full time in every award, and part time in
//     Restaurant and Hospitality, are paid overtime for the break time that
//     took the shift past its rostered paid hours. Retail and Fast Food part
//     timers get the same from their agreed hours, casuals only past a cap.
//   - a short rest from last week's final shift (previousWeekShifts)
//   - 38 hours averaged over a roster cycle (rosterCycle)
// Overtime from the span or rostered times is placed at the hours it covers;
// overtime past a daily or weekly cap is taken from the end of the shift.
// Overtime is then paid day by day, in time order: each hour takes the tier
// for the day it falls on (Monday to Saturday, Sunday, public holiday,
// including part day holidays), and the "first hours" count starts again at
// midnight.
// Late or missed meal break extra (Restaurant and Hospitality 16.5 and 16.6,
// Retail and Fast Food set none): 50 percent of the plain hourly rate on top of
// whatever the time already pays, from when the break was due until it starts
// or the shift ends. Only costed when a shift passes mealBreaks, which says
// what breaks were really taken. A planned roster leaves it out.
//
// Restaurant and Hospitality (push 3B, see sources.md):
//   - Saturday overtime has its own tiers (Restaurant 175% then 200%,
//     Hospitality 200%), from "saturday" tiers in the award data
//   - daily overtime caps differ by employment type (11.5 full and part
//     time, 12 casual); a Hospitality full timer's cap is the day length of
//     their agreed arrangement (fullTimeDailyOrdinaryHours, default 7.6)
//   - part timers: hours on the roster past their guaranteed hours are
//     ordinary, so agreed hours never cap them; guaranteed hours stay a
//     weekly paid floor
//   - Restaurant 23.2(c): a shift starting less than 8 hours after overtime
//     ended is all overtime
//   - flat amounts for weekday late night ordinary hours, per hour or part
//   - full time 6 and part time 3 hour daily minimums, topped up per day, and
//     the public holiday minimum (4 hours, casuals 2)
//   - split shift allowances for full and part time staff
//
// Recall (Retail 19.11): a person recalled to work after finishing their
// roster for the day, or on a day they did not work, is paid for at least 3
// hours or the time from leaving home to getting back, whichever is greater.
// Any employment type. It uses the same top up as minimum engagement.
//
// Higher duties (Retail 17.5): more than 2 hours of a higher classification's
// duties on a day pays that classification's rate for every shift that day;
// 2 hours or less pays it only for the time spent. Every percent (penalty,
// overtime, breach) applies to the higher rate, which is always the adult
// rate (juniors included). Fast Food has no such clause.
//
// Minimum engagement (Retail 10.9, 11.2 and 11.3, Fast Food 10.2 and 11.3):
// a part time or casual shift paid for less than the minimum is topped up to
// it. Each shift is topped up on its own. The missing time is paid as if the
// person kept working past the finish (so evening, Sunday and holiday bands
// carry on), never below the rate of the shift's last piece (so a rest breach,
// shiftwork or overtime rate carries on too). Topped up time is paid but not
// worked, so it never counts toward the weekly or agreed hours. See the
// interpretations at the end of sources.md.
//
// Flags only (no pay impact): noMealBreakTaken when a shift past
// maxHoursWithoutMealBreak has no unpaid break, shortMealBreak when a break
// is shorter than mealBreakMinMinutes.
//
// Guaranteed hours: a full timer is paid 38 ordinary hours a week and a part
// timer their agreed hours, whether rostered or not (Retail 9 and 10.5, Fast
// Food 9 and 10.3). Agreed hours a part timer worked count even when they were
// paid as overtime (a 6th day, say); a full timer's overtime does not. Hours not rostered come back as a separate line, at the
// base rate with super, outside the shift totals. Leave and public holidays
// will later explain part of that gap with their own lines. Skipped when a
// roster cycle averages the hours, since one week can't tell.
//
// Super is added as a separate line, 12 percent of qualifying earnings
// (from 1 July 2026, the same as ordinary time earnings for award staff):
// base plus loadings plus penalties plus minimum engagement top ups at
// ordinary rates, plus allowances for a skill, duty or working conditions
// (first aid, liquor licence, cold work, Broken Hill). Not overtime, not
// expense allowances (laundry, car, meals), and not the unworked part of a
// recall, which is a call back payment. Checked by two research agents, see
// sources.md.

import type { EmploymentType, WeekdayKey } from "../types.ts";
import type {
  Allowance,
  AllowanceTable,
  AwardCode,
  AwardData,
  CalendarDate,
  Cents,
  ClockTime,
  LateMealBreakPenalty,
  OvertimeTier,
  ShiftworkRules,
  SpanExceptionId,
} from "./award-types.ts";
import { awardByCode, resolveBaseRate, selectDated } from "./base-rate.ts";
import type { ApprenticeInput, BaseRateResult } from "./base-rate.ts";
import type { Jurisdiction } from "./public-holidays.ts";
import { holidaysOn } from "./public-holidays.ts";
import { addRealHours, realHoursBetween } from "./daylight-saving.ts";
import type { ShiftCostInput, ShiftSegment } from "./shift-cost.ts";
import { costShift } from "./shift-cost.ts";

const MS_PER_HOUR = 3_600_000;
export const SUPER_PERCENT = 12;

// Hour totals to a millionth of an hour, so adding 7.6 five times reads 38
// and not 37.99999999999999
function roundHours(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function roundCents(value: number): number {
  return Math.round(value);
}

export interface WeekShiftInput {
  shiftDate: CalendarDate;
  startTime: ClockTime;
  endTime: ClockTime;
  unpaidBreakMinutes?: number;
  // Part-time only: the hours agreed with the employee for this specific shift
  // (Retail 10.6 / Fast Food 10). Paid hours past this become overtime.
  // Ignored outside partTime employment. Null or missing means no per-shift
  // cap for this shift.
  agreedShiftHours?: number;
  // Allowance triggers for this shift (Retail clause 19, Fast Food clause 17).
  // All optional; absence means the allowance doesn't apply on this shift.
  isColdWork?: boolean;
  isColdWorkBelowZero?: boolean;
  // Km in the employee's own car at the employer's request (any use)
  kilometresDriven?: number;
  // Km delivering to customers in their own car. Fast Food clause 17.8(a)
  // pays these at the lower delivery rate; awards with no delivery rate pay
  // them at the ordinary own car rate.
  kilometresDelivery?: number;
  // Manager asserts the three overtime meal conditions were met (overtime more
  // than 1h past the usual finish, under 24h notice, and the employee could not
  // get home for a meal). The engine does not try to infer these.
  overtimeMealEligible?: boolean;
  // The start and finish on the published roster, when the times above are
  // what was actually worked. Fast Food full and part time pay any time
  // before the rostered start or after the rostered finish as overtime
  // (clauses 20.2(b)(c) and 20.3(b)(c)). A finish at or before the start
  // means the next day. Leave both out when costing the roster itself.
  rosteredStartTime?: ClockTime;
  rosteredEndTime?: ClockTime;
  // Only when the times above were really worked and part of a planned unpaid
  // break was too: how much of it, and the shift's paid hours on the roster.
  // Leave it out when the whole break was taken, or when costing a roster.
  workedBreak?: { rosteredPaidHours: number; hours: number };
  // True when the person must attend school that day. Only read for the
  // Retail school student minimum (clause 11.3). Missing means not known, and
  // the normal 3 hour minimum is used so the cost is never understated.
  onSchoolDay?: boolean;
  // Retail 17.5: duties of a higher classification done on this shift. Leave
  // out the times when the whole shift was at the higher level.
  higherDuties?: { classificationId: string; startTime?: ClockTime; endTime?: ClockTime };
  // Retail 19.11: the person was recalled to work after completing their
  // roster that day, or on a day they did not work. homeToHomeMinutes is the
  // time from leaving home until getting back, when known.
  recall?: { homeToHomeMinutes?: number };
  // Restaurant 23.1(d)(e), Hospitality 28.2(d) to (f): worked on the person's
  // rostered (or accrued) day off. All overtime at 200% or more, at least 4
  // hours. Full and part time only; ignored for other awards.
  rosteredDayOff?: boolean;
  // Restaurant and Hospitality 16.5 and 16.6: the breaks really taken, when the
  // times above are what was worked. The engine works out from them whether the
  // meal break was late or missed. Missing means not known (every roster
  // estimate) and no extra is costed. Other awards ignore it.
  mealBreaks?: MealBreaksInput | null;
}

export interface MealBreaksInput {
  // Every break taken on this shift, paid or not, in any order. An empty list
  // means none was taken. A break under 30 minutes, or one taken before the
  // award's window opens, is not the meal break. A time before the shift's
  // start means the next day.
  taken: { startTime: ClockTime; minutes: number }[];
  // The clock time the meal break was rostered for, or agreed for under
  // Restaurant 16.4. Leave out when only its length was rostered. Restaurant
  // only: Hospitality always counts from the 6 hour mark.
  rosteredStartTime?: ClockTime | null;
  // Restaurant 16.4: an agreement made that day to take it within 6.5 hours
  agreedLaterBreak?: boolean;
  // A manager recorded that the break was offered and the person freely
  // declined it, so no extra is owed. Never set this from a clock record alone.
  offeredAndDeclined?: boolean;
}

// late: a proper meal break came, but after it was due. notTaken: no break at
// all. tooShort and tooEarly: only breaks that do not count as the meal break.
export type MealBreakPenaltyReason = "late" | "notTaken" | "tooShort" | "tooEarly";

// The meal break extra on one shift. Not inside ordinaryCents, overtimeCents or
// the segments: it is its own pay line, and is part of totalCents.
export interface MealBreakPenalty {
  reason: MealBreakPenaltyReason;
  // When the extra was paid, in clock time
  fromDate: CalendarDate;
  fromTime: ClockTime;
  toDate: CalendarDate;
  toTime: ClockTime;
  minutes: number;
  // How many of those minutes were overtime
  overtimeMinutes: number;
  // Percent of the plain hourly rate
  percent: number;
  cents: Cents;
  // The two parts of cents. Super is counted on the ordinary part only.
  ordinaryCents: Cents;
  overtimeCents: Cents;
}

// Each flag pays only if the store's award defines that allowance. Amounts,
// units and clauses come from the award data file.
export interface PersonAllowanceInput {
  // First aid certificate held at the employer's request (Retail only)
  hasFirstAid?: boolean;
  // Launders employer-required clothing (both awards). Weekly for full time,
  // per shift for part time and casual.
  launders?: boolean;
  // Holds a liquor licence the employer requires (Retail only)
  hasLiquorLicence?: boolean;
  // A cook or apprentice cook who must bring their own tools (Restaurant
  // 21.4(a), Hospitality 26.5(a)): per day, up to a weekly maximum
  providesOwnTools?: boolean;
  // Works in Broken Hill (both awards). Retail pays per hour, Fast Food per week.
  inBrokenHillRegion?: boolean;
  // Hospitality 26.6(d)(e): set laundry amounts for a catering employer or a
  // motel. With launders and no arrangement, Hospitality and Restaurant
  // laundry is an agreed amount Eebra cannot know.
  laundryArrangement?: "catering" | "motel" | null;
}

export interface WeekCostInput {
  awardCode: AwardCode;
  classificationId: string;
  payPeriodStart: CalendarDate;
  dateOfBirth: CalendarDate | null;
  startDate: CalendarDate | null;
  employmentType: EmploymentType;
  jurisdiction: Jurisdiction;
  includeRegions?: ReadonlySet<string>;
  shifts: WeekShiftInput[];
  // Days the person works ordinary hours next week and last week, for the 6th
  // day exemption. Fast Food (20.2(b)): a 6th day is ordinary when next week
  // has 4 days or fewer. Retail full time (15.7(c)): a 6th day is ordinary
  // when the other week of the two week cycle, before or after, has 4 days or
  // fewer. Missing means not known, and the 6th day is overtime.
  nextWeekWorkedDays?: number;
  previousWeekWorkedDays?: number;
  // Part-time only. Hours agreed with the employee as their weekly minimum,
  // per Retail clause 10.6 and Fast Food clause 10. Any time past this is
  // overtime (the pastAgreedHours trigger). Ignored outside partTime and
  // when the award has no pastAgreedHours trigger for part time. Must not
  // exceed the award's full-time weekly hours.
  contractedWeeklyHours?: number | null;
  // Retail clause 16.6 allows the 12 hour rest to drop to 10 hours by
  // agreement with the employee. Pass true to use the agreedMinHours instead
  // of minHours for the rest-between-shifts check. Default: false.
  useAgreedRestMinimum?: boolean;
  // Retail clause 15.2: the span of hours can be widened for newsagency,
  // video shop, and late-trading stores. Pass the exception ids that apply
  // to this store. Fast Food has no span, so this is ignored there.
  storeSpanExceptions?: SpanExceptionId[];
  // Allowances tied to the person rather than the shift. The engine pays the
  // applicable amounts once per week.
  personAllowances?: PersonAllowanceInput;
  // The last shifts of the week before (only their dates and times are
  // read). Used for the rest between shifts check, so a short break from
  // last week's final shift into this week's first shift is caught. Shifts
  // dated on or after payPeriodStart are ignored. They are not costed here.
  previousWeekShifts?: WeekShiftInput[];
  // Averaging the 38 ordinary hours over a roster cycle (Retail 15.6(g) for
  // full time and Table 10 for casuals, Fast Food 13.2, 20.2(a)(i), 20.3(a)(i)
  // and 20.4(a)). weeks is the cycle length and ordinaryHoursEarlierInCycle the
  // ordinary hours already worked in the cycle's earlier weeks. This week's
  // cap becomes 38 x weeks less those hours. Fast Food full and part time
  // average over 4 weeks at most. Leave out for a plain 38 hour week.
  rosterCycle?: { weeks: number; ordinaryHoursEarlierInCycle: number };
  // Retail Part 6 (clause 23.1): the person is employed to do shiftwork.
  // Their breaks are paid (clause 26) and shifts that count as shiftwork are
  // paid at the shiftwork rates. Ignored for awards without shiftwork rules.
  isShiftworker?: boolean;
  // Retail clause 24.2: the shiftworker is a baking production employee.
  // Only read when isShiftworker is true.
  isBakingProduction?: boolean;
  // Retail clause 11.3: a casual who is a full time secondary school student,
  // whose parent or guardian approved shifts under 3 hours, and for whom a
  // longer shift is not possible. A shift wholly inside the award's window
  // (3pm to 6:30pm) on a school day then has a 1.5 hour minimum.
  isFullTimeSchoolStudent?: boolean;
  // Retail apprentices (clauses 17.3 and 17.4). Every penalty, overtime and
  // shiftwork percent applies to the apprentice rate (Schedule B.4 and B.5).
  apprentice?: ApprenticeInput | null;
  // Restaurant and Hospitality: juniors who sell, serve or deliver alcohol, or
  // who are trade qualified, are paid the adult rate (see resolveBaseRate)
  servesAlcohol?: boolean;
  tradeQualified?: boolean;
  // Hospitality full time (28.2(a), 15.1(b)): the ordinary hours in a day of
  // their agreed arrangement, for example 7.6 (5 days of 7h36m), 8, 9.5, or
  // 11.5 when the 38 hours are averaged. Missing uses the award default.
  fullTimeDailyOrdinaryHours?: number | null;
}

export type ShiftworkKind = "standard" | "baking";

export interface WeekShiftCost {
  shift: WeekShiftInput;
  base: BaseRateResult;
  // Segments after overtime rules applied
  segments: ShiftSegment[];
  ordinaryHours: number;
  overtimeHours: number;
  ordinaryCents: number;
  overtimeCents: number;
  // Shift total after unpaid break deduction
  totalCents: number;
  breakDeductionCents: number;
  // True when the shift is all overtime and the unpaid break was left out of
  // its pieces, so nothing more comes off for it
  breakInsideOvertime: boolean;
  // Which shiftwork rule paid this shift, or null for a normal shift
  shiftworkKind: ShiftworkKind | null;
  // Paid but unworked hours added to reach the minimum engagement or the
  // recall minimum. Not part
  // of ordinaryHours or overtimeHours. Their pay is inside ordinaryCents, or
  // overtimeCents when the shift ended in overtime.
  minimumEngagementHours: number;
  // Extra pay for higher duties, already inside ordinaryCents and overtimeCents
  higherDutiesCents: number;
  // Hours of a planned unpaid break that were worked and paid as overtime,
  // already inside overtimeHours. Whichever rule made them overtime.
  workedBreakOvertimeHours: number;
  // Part timers: agreed or guaranteed hours paid as overtime, already inside
  // overtimeHours, and only as many as the week's other hours leave missing.
  // They are not owed again, and a sick day still pays them.
  agreedOvertimeHours: number;
  // Late or missed meal break extra, in totalCents but not in ordinaryCents or
  // overtimeCents. Null when none is owed or breaks are not known.
  mealBreakPenalty: MealBreakPenalty | null;
}

export interface WeekCostResult {
  shifts: WeekShiftCost[];
  ordinaryHoursTotal: number;
  overtimeHoursTotal: number;
  minimumEngagementHoursTotal: number;
  // Totals before super
  ordinaryCentsTotal: number;
  overtimeCentsTotal: number;
  // Shift-tied and person-tied allowances applied for the week
  allowanceCentsTotal: number;
  allowances: AllowanceLine[];
  // Late or missed meal break extra for the week, its own line
  mealBreakPenaltyCentsTotal: number;
  // Grand total includes ordinary + overtime + allowances + meal break extra
  grandTotalCents: number;
  // Super at SUPER_PERCENT of ordinary earnings plus the allowances that
  // count for super and the meal break extra on ordinary hours. Not on overtime, expense allowances or recall top ups.
  superCents: number;
  // Guaranteed ordinary hours not covered by this week's shifts. Null when
  // none are missing, for casuals, and when a roster cycle averages the hours.
  guaranteedHoursShortfall: { hours: number; cents: Cents; superCents: Cents } | null;
  flags: WeekFlag[];
}

export interface AllowanceLine {
  id: string;
  label: string;
  cents: Cents;
  // The day this allowance is for; undefined for weekly allowances.
  date?: CalendarDate;
  // The day its shift started, when that isn't the date above: the night money after midnight.
  shiftDate?: CalendarDate;
}

export interface WeekFlag {
  kind:
    | "pastDailyLimit"
    | "pastWeeklyLimit"
    | "longDayUsed"
    | "sundayMinimumOvertime"
    | "pastDaysPerWeek"
    | "separateBlockOvertime"
    | "pastAgreedHours"
    | "restBetweenShiftsBreach"
    | "noMealBreakTaken"
    | "shortMealBreak"
    | "outsideSpan"
    | "outsideRosteredTimes"
    | "shiftworkHolidayHours"
    | "shiftworkMixedWeek"
    | "minimumEngagementTopUp"
    | "splitShiftDay"
    | "higherDuties"
    | "recallMinimum"
    | "guaranteedHoursShortfall"
    | "restAfterOvertime"
    | "publicHolidayMinimum"
    | "rosteredDayOff"
    | "christmasOnWeekend"
    | "mealBreakPenalty"
    | "mealBreakDeclined";
  date?: CalendarDate;
  detail: string;
  // Minimum top ups: the hours paid for, and whether the minimum is for the
  // whole day rather than one shift. For the roster's plain notices.
  minimumHours?: number;
  perDay?: boolean;
  // Meal break extra: the minutes it was paid for, or would have been if the
  // person had not declined the break
  minutes?: number;
}

type DayType = "mondayToSaturday" | "saturday" | "sunday" | "publicHoliday";

function dayTypeFor(date: CalendarDate, jurisdiction: Jurisdiction, includeRegions: ReadonlySet<string>): DayType {
  const holidays = holidaysOn(date, jurisdiction, includeRegions);
  if (holidays.some(h => h.partDay === undefined)) return "publicHoliday";
  const js = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (js === 0) return "sunday";
  if (js === 6) return "saturday";
  return "mondayToSaturday";
}

// Saturday uses its own tiers when the award has them, otherwise the Monday
// to Saturday tiers (Retail, Fast Food)
function pickOvertimeTier(award: AwardData, dayType: DayType, overtimeHoursSoFar: number): OvertimeTier {
  const hasSaturdayTiers = award.overtime.tiers.some(t => t.on === "saturday");
  const on = dayType === "saturday" && !hasSaturdayTiers ? "mondayToSaturday" : dayType;
  const matching = award.overtime.tiers.filter(t => t.on === on);
  for (const tier of matching) {
    if (overtimeHoursSoFar >= tier.fromHour && (tier.toHour == null || overtimeHoursSoFar < tier.toHour)) {
      return tier;
    }
  }
  // Fallback: the last tier (covers past every cap)
  return matching[matching.length - 1]!;
}

// Splits `hours` of overtime into slices, each slice belonging to one tier,
// picking up from `overtimeHoursSoFar` on this day.
function splitOvertimeIntoTiers(
  award: AwardData,
  dayType: DayType,
  overtimeHoursSoFar: number,
  hours: number,
  employmentType: EmploymentType,
): { hours: number; percent: number; tierLabel: string }[] {
  const out: { hours: number; percent: number; tierLabel: string }[] = [];
  let soFar = overtimeHoursSoFar;
  let remaining = hours;
  let safety = 0;
  while (remaining > 0 && safety++ < 20) {
    const tier = pickOvertimeTier(award, dayType, soFar);
    const limit = tier.toHour == null ? Infinity : tier.toHour - soFar;
    const slice = Math.min(remaining, limit);
    const percent = employmentType === "casual" ? tier.casualPercent : tier.permanentPercent;
    const tierLabel = `${tier.on} ${tier.fromHour}+`;
    out.push({ hours: slice, percent, tierLabel });
    remaining -= slice;
    soFar += slice;
  }
  return out;
}

function compareDates(a: CalendarDate, b: CalendarDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function utcFromDateTime(date: CalendarDate, time: ClockTime): Date {
  if (time === "24:00") {
    const next = new Date(`${date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return next;
  }
  return new Date(`${date}T${time}:00Z`);
}

function shiftStartUtc(shift: WeekShiftInput): Date {
  return utcFromDateTime(shift.shiftDate, shift.startTime);
}

function shiftEndUtc(shift: WeekShiftInput): Date {
  const start = shiftStartUtc(shift);
  const end = utcFromDateTime(shift.shiftDate, shift.endTime);
  // endTime at or before startTime means the shift crosses midnight
  if (end.getTime() <= start.getTime()) end.setUTCDate(end.getUTCDate() + 1);
  return end;
}

function weekdayKeyFor(date: CalendarDate): WeekdayKey {
  const jsDay = new Date(`${date}T00:00:00Z`).getUTCDay();
  return (jsDay === 0 ? "7" : String(jsDay)) as WeekdayKey;
}

// Hours of this shift outside the award's span of hours. Fast Food has no
// span, so returns 0 there. Exceptions widen the span. The tradingPast rule
// of the lateTrading exception needs opening hours and is applied here only
// when the store opts in by passing lateTrading in storeSpanExceptions.
// The span of hours on a date, widened by the store's exceptions. Null when
// the award has no span (Fast Food).
function spanFor(
  date: CalendarDate,
  award: AwardData,
  exceptions: SpanExceptionId[],
): { from: ClockTime; to: ClockTime } | null {
  if (award.spanOfHours == null) return null;
  const spanBase = award.spanOfHours.days[weekdayKeyFor(date)];
  let from = spanBase.from;
  let to = spanBase.to;
  for (const excId of exceptions) {
    const exc = award.spanOfHours.exceptions.find(e => e.id === excId);
    if (exc == null) continue;
    if (exc.earliestStart != null && exc.earliestStart < from) from = exc.earliestStart;
    if (exc.latestFinish != null && exc.latestFinish > to) to = exc.latestFinish;
  }
  return { from, to };
}

// A stretch of time in UTC milliseconds
interface MsWindow { from: number; to: number }

// Parts of the shift outside the award's span of hours, where they fall.
// Fast Food has no span, so there are none there.
function outsideSpanWindows(
  shift: WeekShiftInput,
  award: AwardData,
  exceptions: SpanExceptionId[],
): MsWindow[] {
  const span = spanFor(shift.shiftDate, award, exceptions);
  if (span == null) return [];
  const startMs = shiftStartUtc(shift).getTime();
  const endMs = shiftEndUtc(shift).getTime();
  const spanStartMs = utcFromDateTime(shift.shiftDate, span.from).getTime();
  const spanEndMs = utcFromDateTime(shift.shiftDate, span.to).getTime();
  const out: MsWindow[] = [];
  if (startMs < spanStartMs) out.push({ from: startMs, to: Math.min(endMs, spanStartMs) });
  if (endMs > spanEndMs) out.push({ from: Math.max(startMs, spanEndMs), to: endMs });
  return out;
}

// Parts of the shift before the rostered start or after the rostered finish.
function outsideRosterWindows(shift: WeekShiftInput): MsWindow[] {
  if (shift.rosteredStartTime == null || shift.rosteredEndTime == null) return [];
  const rostered: WeekShiftInput = {
    shiftDate: shift.shiftDate,
    startTime: shift.rosteredStartTime,
    endTime: shift.rosteredEndTime,
  };
  const startMs = shiftStartUtc(shift).getTime();
  const endMs = shiftEndUtc(shift).getTime();
  const rStartMs = shiftStartUtc(rostered).getTime();
  const rEndMs = shiftEndUtc(rostered).getTime();
  const out: MsWindow[] = [];
  if (startMs < rStartMs) out.push({ from: startMs, to: Math.min(endMs, rStartMs) });
  if (endMs > rEndMs) out.push({ from: Math.max(startMs, rEndMs), to: endMs });
  return out;
}

// Sorts and joins overlapping or touching windows.
function mergeWindows(windows: MsWindow[]): MsWindow[] {
  const sortedWindows = windows.filter(w => w.to > w.from).sort((a, b) => a.from - b.from);
  const out: MsWindow[] = [];
  for (const w of sortedWindows) {
    const last = out[out.length - 1];
    if (last != null && w.from <= last.to) last.to = Math.max(last.to, w.to);
    else out.push({ ...w });
  }
  return out;
}

function windowsHours(windows: MsWindow[], j: Jurisdiction): number {
  return windows.reduce((sum, w) => sum + realHoursBetween(w.from, w.to, j), 0);
}

// Retail clause 24: which kind of shiftwork a shift is, or null. A baking
// production employee's shift is shiftwork when it starts from midnight to
// before 6am (24.2); anyone else's when it starts from 6pm to before 5am the
// next morning (24.1). A shift that starts and finishes on one day inside the
// span of hours is never shiftwork (24.3).
function shiftworkKindFor(
  shift: WeekShiftInput,
  input: WeekCostInput,
  award: AwardData,
): ShiftworkKind | null {
  const rules = award.shiftwork;
  if (rules == null || input.isShiftworker !== true) return null;
  const start = shift.startTime;
  let kind: ShiftworkKind | null = null;
  if (input.isBakingProduction === true) {
    if (start >= rules.bakingShift.startFrom && start < rules.bakingShift.startBefore) kind = "baking";
  } else if (start >= rules.standardShift.startFrom || start < rules.standardShift.startBeforeNextDay) {
    kind = "standard";
  }
  if (kind == null) return null;
  if (rules.sameDayInsideSpanExcluded) {
    const span = spanFor(shift.shiftDate, award, input.storeSpanExceptions ?? []);
    if (span != null) {
      const startMs = shiftStartUtc(shift).getTime();
      const endMs = shiftEndUtc(shift).getTime();
      const sameDay = endMs <= utcFromDateTime(shift.shiftDate, "24:00").getTime();
      const insideSpan = startMs >= utcFromDateTime(shift.shiftDate, span.from).getTime()
        && endMs <= utcFromDateTime(shift.shiftDate, span.to).getTime();
      if (sameDay && insideSpan) return null;
    }
  }
  return kind;
}

function isPublicHolidayAt(ms: number, jurisdiction: Jurisdiction, regions: ReadonlySet<string>): boolean {
  const date = new Date(ms).toISOString().slice(0, 10);
  for (const h of holidaysOn(date, jurisdiction, regions)) {
    if (h.partDay === undefined) return true;
    const from = utcFromDateTime(date, h.partDay.from).getTime();
    const to = utcFromDateTime(date, h.partDay.to).getTime();
    if (ms >= from && ms < to) return true;
  }
  return false;
}

function segmentStartMs(seg: ShiftSegment): number {
  return utcFromDateTime(seg.fromDate, seg.fromTime).getTime();
}

// Measured from the start and the hours, which are always exact. Hours are
// real hours, so a clock change in between moves the clock end.
function segmentEndMs(seg: ShiftSegment, j: Jurisdiction): number {
  return addRealHours(segmentStartMs(seg), seg.hours, j);
}

function clockOf(ms: number, dayStartMs: number): ClockTime {
  if (ms === dayStartMs + 24 * MS_PER_HOUR) return "24:00";
  return new Date(ms).toISOString().slice(11, 16);
}

// Cuts segments at every midnight, so each piece sits on one calendar day.
function splitAtMidnights(segments: ShiftSegment[], base: BaseRateResult, j: Jurisdiction): ShiftSegment[] {
  const out: ShiftSegment[] = [];
  for (const seg of segments) {
    const fromMs = segmentStartMs(seg);
    const toMs = segmentEndMs(seg, j);
    let cursor = fromMs;
    while (cursor < toMs) {
      const dayStart = utcFromDateTime(new Date(cursor).toISOString().slice(0, 10), "00:00").getTime();
      const nextMidnight = dayStart + 24 * MS_PER_HOUR;
      const pieceEnd = Math.min(toMs, nextMidnight);
      const hours = realHoursBetween(cursor, pieceEnd, j);
      const date = new Date(dayStart).toISOString().slice(0, 10);
      out.push({
        ...seg,
        fromDate: date,
        fromTime: clockOf(cursor, dayStart),
        toDate: date,
        toTime: clockOf(pieceEnd, dayStart),
        hours,
        cents: roundCents(base.permanentHourlyCents * seg.percent * hours / 100),
      });
      cursor = pieceEnd;
    }
  }
  return out;
}

// Cuts segments at the given moments, so no piece straddles one.
function splitAtTimes(segments: ShiftSegment[], cuts: number[], base: BaseRateResult, j: Jurisdiction): ShiftSegment[] {
  const out: ShiftSegment[] = [];
  for (const seg of segments) {
    const fromMs = segmentStartMs(seg);
    const toMs = segmentEndMs(seg, j);
    const inner = [...new Set(cuts.filter(c => c > fromMs && c < toMs))].sort((a, b) => a - b);
    if (inner.length === 0) {
      out.push(seg);
      continue;
    }
    const edges = [fromMs, ...inner, toMs];
    for (let k = 0; k < edges.length - 1; k++) {
      const a = edges[k]!;
      const b = edges[k + 1]!;
      const dayStart = utcFromDateTime(new Date(a).toISOString().slice(0, 10), "00:00").getTime();
      const hours = realHoursBetween(a, b, j);
      out.push({
        ...seg,
        fromDate: new Date(a).toISOString().slice(0, 10),
        fromTime: clockOf(a, dayStart),
        toDate: new Date(b - 1).toISOString().slice(0, 10),
        toTime: clockOf(b, utcFromDateTime(new Date(b - 1).toISOString().slice(0, 10), "00:00").getTime()),
        hours,
        cents: roundCents(base.permanentHourlyCents * seg.percent * hours / 100),
      });
    }
  }
  return out;
}

// Retail clause 25.1 and 25.3: each hour of a standard shiftwork shift is paid
// by the calendar day it falls on (Monday to Friday, Saturday, Sunday). A shift
// that begins on a public holiday is paid at the public holiday rate for all
// its hours (25.3(b)); hours of any other shift that fall on a public holiday
// also get that rate (Table 12 covers all work on a public holiday). The
// normal rate is kept when it is higher.
function applyShiftworkRates(
  segments: ShiftSegment[],
  rules: ShiftworkRules,
  employmentType: EmploymentType,
  base: BaseRateResult,
  beganOnHoliday: boolean,
  jurisdiction: Jurisdiction,
  regions: ReadonlySet<string>,
): { segments: ShiftSegment[]; holidayHoursNotByStart: number } {
  let holidayHoursNotByStart = 0;
  const out = splitAtMidnights(segments, base, jurisdiction).map(seg => {
    const midMs = (segmentStartMs(seg) + segmentEndMs(seg, jurisdiction)) / 2;
    const onHoliday = isPublicHolidayAt(midMs, jurisdiction, regions);
    if (onHoliday && !beganOnHoliday) holidayHoursNotByStart += seg.hours;
    const js = new Date(midMs).getUTCDay();
    const on = beganOnHoliday || onHoliday ? "publicHoliday"
      : js === 6 ? "saturday"
      : js === 0 ? "sunday"
      : "mondayToFriday";
    const rate = rules.rates.find(r => r.on === on)!;
    const ratePercent = employmentType === "casual" ? rate.casualPercent : rate.permanentPercent;
    const percent = Math.max(ratePercent, seg.percent);
    return {
      ...seg,
      bandId: `shiftwork-${on}`,
      bandLabel: `Shiftwork, ${on}`,
      percent,
      cents: roundCents(base.permanentHourlyCents * percent * seg.hours / 100),
    };
  });
  return { segments: out, holidayHoursNotByStart };
}

// Retail clause 25.2: Monday to Friday hours of a baking production shift
// are paid at one rate set by the start time, instead of shiftwork and
// overtime rates (up to the hours in 25.2(c), which the caller enforces).
// Saturday, Sunday and public holiday hours get the same rates as every
// other shiftworker (Schedule B.1.2 and B.2.2 headed "All shiftworkers", and
// the Fair Work Ombudsman's Retail shiftwork page).
function applyBakingRates(
  segments: ShiftSegment[],
  rules: ShiftworkRules,
  startTime: ClockTime,
  employmentType: EmploymentType,
  base: BaseRateResult,
  beganOnHoliday: boolean,
  jurisdiction: Jurisdiction,
  regions: ReadonlySet<string>,
): { segments: ShiftSegment[]; holidayHoursNotByStart: number } {
  const rate = rules.bakingRates.find(r => startTime >= r.startFrom && startTime < r.startBefore)!;
  const ratePercent = employmentType === "casual" ? rate.casualPercent : rate.permanentPercent;
  const shiftwork = applyShiftworkRates(segments, rules, employmentType, base, beganOnHoliday, jurisdiction, regions);
  const out = shiftwork.segments.map(seg => seg.bandId !== "shiftwork-mondayToFriday" ? seg : {
    ...seg,
    bandId: `baking-${rate.id}`,
    bandLabel: `Baking, ${rate.id}`,
    percent: ratePercent,
    cents: roundCents(base.permanentHourlyCents * ratePercent * seg.hours / 100),
  });
  return { segments: out, holidayHoursNotByStart: shiftwork.holidayHoursNotByStart };
}

// Retail clause 16.6(b): every hour of a shift started without the minimum
// rest is paid at breachPercent, unless the segment's own rate is higher
// (public holiday). The unpaid break is then taken off at the lowest rate left
// in the shift, so no part of it ends up paid.
function applyBreachToShift(
  segments: ShiftSegment[],
  breachPercent: number,
  breakHours: number,
  base: BaseRateResult,
): { segments: ShiftSegment[]; ordinaryCents: number; overtimeCents: number; breakDeductionCents: number } {
  const out = segments.map(seg => {
    const percent = Math.max(breachPercent, seg.percent);
    if (percent === seg.percent) return seg;
    return {
      ...seg,
      percent,
      cents: roundCents(base.permanentHourlyCents * percent * seg.hours / 100),
      bandLabel: `${seg.bandLabel} (rest breach)`,
    };
  });
  let ordinaryCents = 0;
  let overtimeCents = 0;
  for (const seg of out) {
    if (seg.bandId != null && seg.bandId.startsWith("overtime-")) overtimeCents += seg.cents;
    else ordinaryCents += seg.cents;
  }
  const lowestPercent = out.length === 0 ? 0 : Math.min(...out.map(s => s.percent));
  const breakDeductionCents = roundCents(base.permanentHourlyCents * lowestPercent * breakHours / 100);
  return { segments: out, ordinaryCents, overtimeCents, breakDeductionCents };
}

function compareShifts(a: WeekShiftInput, b: WeekShiftInput): number {
  const byDate = compareDates(a.shiftDate, b.shiftDate);
  if (byDate !== 0) return byDate;
  return a.startTime < b.startTime ? -1 : a.startTime > b.startTime ? 1 : 0;
}

// The overtime day type at a moment: a public holiday (whole day, or inside a
// part day holiday's hours), a Sunday, or Monday to Saturday.
function dayTypeAtMs(ms: number, j: Jurisdiction, regions: ReadonlySet<string>): DayType {
  if (isPublicHolidayAt(ms, j, regions)) return "publicHoliday";
  const js = new Date(ms).getUTCDay();
  return js === 0 ? "sunday" : js === 6 ? "saturday" : "mondayToSaturday";
}

// The start and end of any part day holiday on a date (Christmas Eve and New
// Year's Eve evenings in some states)
function partDayHolidayEdges(date: CalendarDate, j: Jurisdiction, regions: ReadonlySet<string>): number[] {
  return holidaysOn(date, j, regions).flatMap(h => h.partDay === undefined ? [] : [
    utcFromDateTime(date, h.partDay.from).getTime(),
    utcFromDateTime(date, h.partDay.to).getTime(),
  ]);
}

// What overtime pay needs to know about the person and the week so far.
// overtimeByDate holds the overtime hours already paid on each calendar day,
// and is updated as pieces are paid.
interface OvertimeContext {
  award: AwardData;
  employmentType: EmploymentType;
  base: BaseRateResult;
  j: Jurisdiction;
  regions: ReadonlySet<string>;
  overtimeByDate: Map<CalendarDate, number>;
}

// Pays overtime pieces at tier percents, in time order. Overtime is worked
// out day by day (Retail 21.2(b), Fast Food 20.6(b)), so each piece is cut at
// midnight and at part day holiday edges, takes the tier for the day it falls
// on (Sunday, public holiday, or Monday to Saturday), and the "first hours"
// count starts again each day. Checked by two research agents, see sources.md.
function payOvertimePieces(
  pieces: ShiftSegment[],
  ctx: OvertimeContext,
  floorPercent: (seg: ShiftSegment) => number,
  bandIdFor: (tierLabel: string, idx: number) => string,
  labelFor: (tierLabel: string) => string,
): ShiftSegment[] {
  const { award, employmentType, base, j, regions, overtimeByDate } = ctx;
  const out: ShiftSegment[] = [];
  for (const day of splitAtMidnights(pieces, base, j)) {
    const date = day.fromDate;
    const edges = partDayHolidayEdges(date, j, regions);
    const parts = edges.length === 0 ? [day] : splitAtTimes([day], edges, base, j);
    for (const seg of parts) {
      const startMs = segmentStartMs(seg);
      const soFar = overtimeByDate.get(date) ?? 0;
      const slices = splitOvertimeIntoTiers(award, dayTypeAtMs(startMs, j, regions), soFar, seg.hours, employmentType);
      let cursor = startMs;
      slices.forEach((sl, idx) => {
        const end = addRealHours(cursor, sl.hours, j);
        const dayStart = utcFromDateTime(new Date(cursor).toISOString().slice(0, 10), "00:00").getTime();
        const toDay = new Date(end - 1).toISOString().slice(0, 10);
        const percent = Math.max(sl.percent, floorPercent(seg));
        out.push({
          fromDate: new Date(cursor).toISOString().slice(0, 10),
          fromTime: clockOf(cursor, dayStart),
          toDate: toDay,
          toTime: clockOf(end, utcFromDateTime(toDay, "00:00").getTime()),
          hours: sl.hours,
          bandId: bandIdFor(sl.tierLabel, idx),
          bandLabel: labelFor(sl.tierLabel),
          percent,
          cents: roundCents(base.permanentHourlyCents * percent * sl.hours / 100),
        });
        cursor = end;
      });
      overtimeByDate.set(date, soFar + seg.hours);
    }
  }
  return out;
}

// Turns hours into overtime at tier percents. Hours inside `windows` (outside
// the span or the rostered times) become overtime where they fall, then the
// last of what is left are carved from the end of the shift (hours past a
// daily or weekly cap), so `overtimeHours` in all are overtime. Tiers are then
// handed out in time order. Ordinary hours keep their segments.
function applyOvertimeToShift(
  segmentsIn: ShiftSegment[],
  windows: MsWindow[],
  overtimeHours: number,
  ctx: OvertimeContext,
  keepHigherRate = false,
): { segments: ShiftSegment[]; ordinaryCents: number; overtimeCents: number } {
  const { base, j } = ctx;
  // Window hours first, wherever they fall
  const cuts = windows.flatMap(w => [w.from, w.to]);
  const split = cuts.length === 0 ? segmentsIn : splitAtTimes(segmentsIn, cuts, base, j);
  const marked = split.map(seg => {
    const midMs = (segmentStartMs(seg) + segmentEndMs(seg, j)) / 2;
    return { seg: { ...seg }, overtime: windows.some(w => midMs > w.from && midMs < w.to) };
  });
  let remaining = overtimeHours - marked.filter(m => m.overtime).reduce((sum, m) => sum + m.seg.hours, 0);

  // Then hours past a cap, from the end of the shift
  for (let i = marked.length - 1; i >= 0 && remaining > 1e-9; i--) {
    const m = marked[i]!;
    if (m.overtime) continue;
    if (m.seg.hours <= remaining + 1e-9) {
      m.overtime = true;
      remaining -= m.seg.hours;
    } else {
      const cutMs = addRealHours(segmentStartMs(m.seg), m.seg.hours - remaining, j);
      const [ordinaryPart, overtimePart] = splitAtTimes([m.seg], [cutMs], base, j);
      marked.splice(i, 1, { seg: ordinaryPart!, overtime: false }, { seg: overtimePart!, overtime: true });
      remaining = 0;
    }
  }

  // Tiers in time order. For shiftwork the hour's own rate can be above the
  // overtime tier, so the higher one is paid.
  const newSegs: ShiftSegment[] = [];
  let run: ShiftSegment[] = [];
  const flushRun = () => {
    if (run.length === 0) return;
    newSegs.push(...payOvertimePieces(
      run, ctx,
      seg => keepHigherRate ? seg.percent : 0,
      (tierLabel, idx) => `overtime-${tierLabel.replace(/\s/g, "-")}-${idx}`,
      tierLabel => `Overtime, ${tierLabel}`,
    ));
    run = [];
  };
  for (const m of marked) {
    if (m.overtime) {
      run.push(m.seg);
      continue;
    }
    flushRun();
    newSegs.push(m.seg);
  }
  flushRun();

  let ordinaryCents = 0;
  let overtimeCents = 0;
  for (const seg of newSegs) {
    if (seg.bandId != null && seg.bandId.startsWith("overtime-")) overtimeCents += seg.cents;
    else ordinaryCents += seg.cents;
  }
  return { segments: newSegs, ordinaryCents, overtimeCents };
}

// Finds the award allowance definition by id. Returns null if the award
// doesn't define this allowance (both awards cover different sets).
function findAllowance(table: AllowanceTable, id: string): Allowance | null {
  return table.allowances.find(a => a.id === id) ?? null;
}

function employmentTypeAllowed(allowance: Allowance, type: EmploymentType): boolean {
  if (allowance.employmentTypes == null) return true;
  return allowance.employmentTypes.includes(type);
}

// Computes every shift-tied and person-tied allowance that fires for this
// week. Reimbursement allowances (amountCents null) are skipped: Eebra does
// not know their amount.
function computeAllowances(
  input: WeekCostInput,
  sortedShifts: WeekShiftInput[],
  shiftResults: ShiftCostResultLike[],
): AllowanceLine[] {
  const award = awardByCode(input.awardCode);
  const dated = selectDated(award.allowances, input.payPeriodStart);
  if (dated == null) return [];
  const table = dated.value;
  const lines: AllowanceLine[] = [];
  const type = input.employmentType;
  const person = input.personAllowances ?? {};

  function payable(id: string): (Allowance & { amountCents: Cents }) | null {
    const a = findAllowance(table, id);
    if (a == null || a.amountCents == null) return null;
    if (!employmentTypeAllowed(a, type)) return null;
    return a as Allowance & { amountCents: Cents };
  }

  // Shift-scoped amount: per shift pays once, per hour times paid hours, per
  // km times km. Weekly and per event are handled elsewhere.
  function addForShift(id: string, shiftIdx: number, km = 0) {
    const a = payable(id);
    if (a == null) return;
    const shift = sortedShifts[shiftIdx]!;
    let cents = 0;
    if (a.unit === "perShift") cents = a.amountCents;
    else if (a.unit === "perHour") cents = roundCents(a.amountCents * shiftResults[shiftIdx]!.paidHours);
    else if (a.unit === "perKm") cents = roundCents(a.amountCents * km);
    else return;
    if (cents > 0) lines.push({ id: a.id, label: a.label, cents, date: shift.shiftDate });
  }

  // Person-scoped amount: weekly pays once, anything else pays per shift by
  // its own unit. Only paid in a week with at least one shift. An amount with
  // a weekly maximum is a per day amount (Restaurant and Hospitality tools,
  // Hospitality first aid): paid once a day until the maximum.
  function addForPerson(id: string) {
    if (sortedShifts.length === 0) return;
    const a = payable(id);
    if (a == null) return;
    if (a.unit === "perWeek") {
      lines.push({ id: a.id, label: a.label, cents: a.amountCents });
      return;
    }
    if (a.weeklyCapCents != null || a.perDay === true) {
      const cap = a.weeklyCapCents ?? Infinity;
      let paid = 0;
      const dates = [...new Set(sortedShifts.map(shift => shift.shiftDate))];
      for (const date of dates) {
        const cents = Math.min(a.amountCents, cap - paid);
        if (cents <= 0) break;
        paid += cents;
        lines.push({ id: a.id, label: a.label, cents, date });
      }
      return;
    }
    for (let i = 0; i < sortedShifts.length; i++) addForShift(id, i);
  }

  if (person.hasFirstAid === true) {
    // Hospitality splits first aid by employment type
    if (findAllowance(table, "firstAid") != null) addForPerson("firstAid");
    else addForPerson(type === "fullTime" ? "firstAidFullTime" : "firstAidPartTimeCasual");
  }
  if (person.providesOwnTools === true) addForPerson("tools");
  if (person.hasLiquorLicence === true) addForPerson("liquorLicence");
  if (person.inBrokenHillRegion === true) addForPerson("brokenHill");
  if (person.launders === true) {
    if (person.laundryArrangement === "catering") {
      addForPerson(type === "fullTime" ? "laundryCateringFullTime" : "laundryCateringPartTimeCasual");
    } else if (person.laundryArrangement === "motel") {
      addForPerson("laundryMotel");
    } else {
      addForPerson(type === "fullTime" ? "laundryFullTime" : "laundryPartTimeCasual");
    }
  }

  for (let i = 0; i < sortedShifts.length; i++) {
    const shift = sortedShifts[i]!;
    // Cold work is paid on every paid hour of the shift (partial-shift cold
    // work would need its own hours input).
    if (shift.isColdWork === true) {
      addForShift("coldWork", i);
      if (shift.isColdWorkBelowZero === true) addForShift("coldWorkBelowZero", i);
    }
    if (shift.kilometresDriven != null && shift.kilometresDriven > 0) {
      addForShift("motorVehicle", i, shift.kilometresDriven);
    }
    if (shift.kilometresDelivery != null && shift.kilometresDelivery > 0) {
      const deliveryId = findAllowance(table, "motorVehicleDelivery") != null ? "motorVehicleDelivery" : "motorVehicle";
      addForShift(deliveryId, i, shift.kilometresDelivery);
    }
  }

  return lines;
}

// Overtime meal lines based on each shift's overtime hours. Called after
// overtime has been assigned. Uses award.allowances.overtimeMeal rules.
function computeOvertimeMealLines(
  input: WeekCostInput,
  award: AwardData,
  table: AllowanceTable,
  results: WeekShiftCost[],
): AllowanceLine[] {
  const lines: AllowanceLine[] = [];
  const rules = table.overtimeMeal;
  if (rules == null) return lines;
  const first = findAllowance(table, rules.allowanceId);
  const extra = rules.extraAllowanceId == null ? null : findAllowance(table, rules.extraAllowanceId);
  for (const r of results) {
    if (r.shift.overtimeMealEligible !== true) continue;
    // Only overtime actually worked counts. The Fast Food Sunday minimum top
    // up is paid but not worked, so it never earns a meal.
    const toppedUp = r.segments
      .filter(s => s.bandId === "overtime-sunday-minimum")
      .reduce((sum, s) => sum + s.hours, 0);
    const workedOvertime = r.overtimeHours - toppedUp;
    if (workedOvertime <= rules.overtimeMoreThanHours + 1e-9) continue;
    if (first != null && first.amountCents != null && employmentTypeAllowed(first, input.employmentType)) {
      lines.push({ id: first.id, label: first.label, cents: first.amountCents, date: r.shift.shiftDate });
    }
    if (rules.extraWhenOvertimeMoreThanHours != null
      && workedOvertime > rules.extraWhenOvertimeMoreThanHours + 1e-9
      && extra != null && extra.amountCents != null
      && employmentTypeAllowed(extra, input.employmentType)) {
      lines.push({ id: extra.id, label: extra.label, cents: extra.amountCents, date: r.shift.shiftDate });
    }
  }
  return lines;
}

// Restaurant 24.2 and Hospitality 29.2: a flat amount for each hour or part
// of an hour of ordinary time worked Monday to Friday inside a band. Counted
// per shift, band and day: the time in the band, any part hour rounded up
// (FWO K600139, K600027). Overtime pieces, weekends and public holidays get
// none. Minimum engagement top up time counts, since it is paid as if worked.
// The unpaid break is not taken out, since its place in the shift is not
// known (never understates).
function computeFlatTimeLines(
  award: AwardData,
  table: AllowanceTable,
  results: WeekShiftCost[],
  j: Jurisdiction,
  regions: ReadonlySet<string>,
): AllowanceLine[] {
  const flats = award.flatTimeAmounts ?? [];
  if (flats.length === 0) return [];
  const lines: AllowanceLine[] = [];
  for (const r of results) {
    const ordinaryPieces = r.segments.filter(seg => {
      const id = seg.bandId ?? "";
      return !id.startsWith("overtime-") && id !== "minimum-engagement-overtime" && seg.hours > 0;
    });
    for (const flat of flats) {
      const allowance = findAllowance(table, flat.allowanceId);
      if (allowance == null || allowance.amountCents == null) continue;
      const hoursByDate = new Map<CalendarDate, number>();
      for (const seg of ordinaryPieces) {
        const fromMs = segmentStartMs(seg);
        const toMs = segmentEndMs(seg, j);
        let cursor = fromMs;
        while (cursor < toMs) {
          const date = new Date(cursor).toISOString().slice(0, 10);
          const dayStart = utcFromDateTime(date, "00:00").getTime();
          const dayEnd = Math.min(toMs, dayStart + 24 * MS_PER_HOUR);
          if (flat.days.includes(weekdayKeyFor(date))) {
            const a = Math.max(cursor, utcFromDateTime(date, flat.from).getTime());
            const b = Math.min(dayEnd, utcFromDateTime(date, flat.to).getTime());
            if (b > a && !isPublicHolidayAt((a + b) / 2, j, regions)) {
              hoursByDate.set(date, (hoursByDate.get(date) ?? 0) + realHoursBetween(a, b, j));
            }
          }
          cursor = dayEnd;
        }
      }
      for (const [date, hours] of hoursByDate) {
        const units = Math.ceil(hours - 1e-9);
        if (units <= 0) continue;
        lines.push({ id: allowance.id, label: allowance.label, cents: allowance.amountCents * units, date, ...(date === r.shift.shiftDate ? {} : { shiftDate: r.shift.shiftDate }) });
      }
    }
  }
  return lines;
}

// Split shift allowance for full and part time staff working more than one
// period on a day. Restaurant 21.3: each work period of 2 hours or more.
// Hospitality 26.14: once a day, by the longest gap between periods.
function computeSplitShiftLines(
  award: AwardData,
  table: AllowanceTable,
  results: WeekShiftCost[],
  employmentType: EmploymentType,
  j: Jurisdiction,
): AllowanceLine[] {
  const rules = award.splitShift;
  if (rules == null) return [];
  const lines: AllowanceLine[] = [];
  const byDate = new Map<CalendarDate, WeekShiftCost[]>();
  for (const r of results) byDate.set(r.shift.shiftDate, [...(byDate.get(r.shift.shiftDate) ?? []), r]);
  const pay = (id: string, date: CalendarDate) => {
    const a = findAllowance(table, id);
    if (a == null || a.amountCents == null || !employmentTypeAllowed(a, employmentType)) return;
    lines.push({ id: a.id, label: a.label, cents: a.amountCents, date });
  };
  for (const [date, day] of byDate) {
    if (day.length < 2) continue;
    if (rules.kind === "perWorkPeriod") {
      // Blocks with a gap no longer than the longest meal break are one work
      // period (the gap is the break, not a split)
      const periods: number[] = [];
      let lastEndMs = -Infinity;
      for (const r of day) {
        const startMs = shiftStartUtc(r.shift).getTime();
        const hours = r.ordinaryHours + r.overtimeHours;
        if (periods.length > 0 && (startMs - lastEndMs) / MS_PER_HOUR <= award.breaks.mealBreakMaxMinutes / 60 + 1e-9) {
          periods[periods.length - 1]! += hours;
        } else {
          periods.push(hours);
        }
        lastEndMs = Math.max(lastEndMs, shiftEndUtc(r.shift).getTime());
      }
      if (periods.length < 2) continue;
      for (const hours of periods) {
        if (hours >= rules.minPeriodHours - 1e-9) pay(rules.allowanceId, date);
      }
      continue;
    }
    let longestGap = 0;
    for (let k = 1; k < day.length; k++) {
      const gapStart = shiftEndUtc(day[k - 1]!.shift).getTime();
      const gapEnd = shiftStartUtc(day[k]!.shift).getTime();
      if (gapEnd > gapStart) longestGap = Math.max(longestGap, realHoursBetween(gapStart, gapEnd, j));
    }
    const band = rules.bands.find(b => longestGap >= b.gapFromHours - 1e-9
      && (b.gapToHours == null || longestGap <= b.gapToHours + 1e-9));
    if (band != null) pay(band.allowanceId, date);
  }
  return lines;
}

// Narrow shape we need from ShiftCostResult for the allowances pass.
type ShiftCostResultLike = { paidHours: number };

// Rolls up a week of shifts into one person's cost. Shifts may arrive in any
// order; the engine sorts them before running overtime maths.
export function costWeek(input: WeekCostInput): WeekCostResult {
  const award = awardByCode(input.awardCode);
  const regions = input.includeRegions ?? new Set<string>();
  const fullTimeWeekly = award.ordinaryHours.fullTimeWeeklyHours;
  const longDayRule = award.ordinaryHours.longDay;

  // Part-time weekly cap override: when the person has agreed weekly hours and
  // the award's part-time triggers include pastAgreedHours, cap ordinary at
  // those hours instead of the full-time 38. Guard: never above the full-time
  // weekly hours, never below 0.
  const partTimeAgreedTrigger = input.employmentType === "partTime"
    && input.contractedWeeklyHours != null
    && award.overtime.triggers.partTime.triggers.some(t => t.kind === "pastAgreedHours");
  // Per shift agreed hours cap a part timer only where the award makes time
  // past the agreed hours overtime (Retail, Fast Food). Restaurant and
  // Hospitality part timers may be rostered past their guaranteed hours at
  // ordinary rates (research Q4).
  const agreedShiftCapApplies = input.employmentType === "partTime"
    && award.overtime.triggers.partTime.triggers.some(t => t.kind === "pastAgreedHours");
  // Roster cycle averaging. Allowed when the award averages this employment
  // type's 38 hours (a pastWeeklyHours trigger with averaging, or Retail's
  // full time pastOrdinaryHours under clause 15.6(g)). Fast Food's "four
  // weeks" caps the cycle at 4.
  const typeTriggers = award.overtime.triggers[input.employmentType].triggers;
  // The daily ordinary cap for this employment type: the award's daily
  // trigger (Restaurant and Hospitality casuals 12, others 11.5), the
  // Hospitality full timer's arranged day, or the award's daily maximum
  const dailyTrigger = typeTriggers.find(t => t.kind === "pastDailyHours");
  const arrangedTrigger = typeTriggers.find(t => t.kind === "pastArrangedDailyHours");
  const baseDailyLimit = arrangedTrigger != null
    ? Math.min(arrangedTrigger.maxHours, input.fullTimeDailyOrdinaryHours ?? arrangedTrigger.defaultHours)
    : dailyTrigger != null ? dailyTrigger.dailyHours : award.ordinaryHours.maxDailyHours;
  if (!(baseDailyLimit > 0)) throw new Error(`Daily ordinary hours must be more than 0, got ${baseDailyLimit}`);
  const weeklyTrigger = typeTriggers.find(t => t.kind === "pastWeeklyHours");
  const averagingAllowed = (weeklyTrigger != null && weeklyTrigger.averaged != null)
    || typeTriggers.some(t => t.kind === "pastOrdinaryHours");
  const maxCycleWeeks = weeklyTrigger != null && weeklyTrigger.averaged === "fourWeeks" ? 4 : Infinity;
  let cycleWeeklyHours = fullTimeWeekly;
  if (input.rosterCycle != null && averagingAllowed) {
    const { weeks, ordinaryHoursEarlierInCycle } = input.rosterCycle;
    if (!Number.isInteger(weeks) || weeks < 1) {
      throw new Error(`Roster cycle weeks must be a whole number of 1 or more, got ${weeks}`);
    }
    if (weeks > maxCycleWeeks) {
      throw new Error(`${award.code} averages ordinary hours over ${maxCycleWeeks} weeks at most, got ${weeks}`);
    }
    if (!(ordinaryHoursEarlierInCycle >= 0)) {
      throw new Error(`Ordinary hours earlier in the cycle must be 0 or more, got ${ordinaryHoursEarlierInCycle}`);
    }
    cycleWeeklyHours = Math.max(0, fullTimeWeekly * weeks - ordinaryHoursEarlierInCycle);
  }
  const weeklyLimit = partTimeAgreedTrigger
    ? Math.max(0, Math.min(input.contractedWeeklyHours!, fullTimeWeekly))
    : cycleWeeklyHours;

  // Fast Food full and part time: time outside the rostered start and
  // finish is overtime.
  const rosterTriggerApplies = typeTriggers.some(t => t.kind === "beforeRosteredStart" || t.kind === "afterRosteredFinish");

  // Parts of a shift that are overtime wherever they fall: outside the span
  // (never for shiftwork, Table 10 excludes it) or the rostered times.
  function overtimeWindowsFor(shift: WeekShiftInput, kind: ShiftworkKind | null) {
    const spanWindows = kind != null ? [] : outsideSpanWindows(shift, award, input.storeSpanExceptions ?? []);
    const rosterWindows = rosterTriggerApplies ? outsideRosterWindows(shift) : [];
    // Restaurant and Hospitality: time past the 12 hour spread from the day's
    // first start is overtime (only matters on a split day)
    const spreadRule = award.ordinaryHours.maxSpread ?? null;
    const spreadWindows: MsWindow[] = [];
    const sameDay = input.shifts.filter(other => other.shiftDate === shift.shiftDate);
    if (spreadRule != null && spreadRule.employmentTypes.includes(input.employmentType) && sameDay.length >= 2) {
      const firstStartMs = Math.min(...sameDay.map(other => shiftStartUtc(other).getTime()));
      const spreadEndMs = addRealHours(firstStartMs, spreadRule.hours, input.jurisdiction);
      const endMs = shiftEndUtc(shift).getTime();
      if (endMs > spreadEndMs) {
        spreadWindows.push({ from: Math.max(spreadEndMs, shiftStartUtc(shift).getTime()), to: endMs });
      }
    }
    return {
      spanWindows: [...spanWindows, ...spreadWindows],
      rosterWindows,
      merged: mergeWindows([...spanWindows, ...rosterWindows, ...spreadWindows]),
    };
  }

  const sorted = [...input.shifts].sort(compareShifts);
  const flags: WeekFlag[] = [];

  // Retail Part 6. Shiftworkers' breaks are paid (clause 26), so no break is
  // taken off any of their shifts.
  const shiftworkRules = input.isShiftworker === true ? award.shiftwork : null;
  const breaksPaid = shiftworkRules != null && shiftworkRules.breaksArePaid;
  const kinds = sorted.map(shift => shiftworkKindFor(shift, input, award));
  const effectiveBreakMinutes = (shift: WeekShiftInput) => breaksPaid ? 0 : (shift.unpaidBreakMinutes ?? 0);

  // Pre-cost every shift so we know paid hours per date before picking the
  // long day and running overtime maths.
  const shiftResults = sorted.map((shift, idx) => {
    const costInput: ShiftCostInput = {
      awardCode: input.awardCode,
      classificationId: input.classificationId,
      payPeriodStart: input.payPeriodStart,
      shiftDate: shift.shiftDate,
      startTime: shift.startTime,
      endTime: shift.endTime,
      unpaidBreakMinutes: effectiveBreakMinutes(shift),
      dateOfBirth: input.dateOfBirth,
      startDate: input.startDate,
      employmentType: input.employmentType,
      jurisdiction: input.jurisdiction,
      includeRegions: regions,
      apprentice: input.apprentice ?? null,
      servesAlcohol: input.servesAlcohol,
      tradeQualified: input.tradeQualified,
    };
    const costed = costShift(costInput);
    const kind = kinds[idx] ?? null;
    if (kind == null || shiftworkRules == null) return costed;
    const beganOnHoliday = shiftworkRules.publicHolidayByStartDay
      && isPublicHolidayAt(shiftStartUtc(shift).getTime(), input.jurisdiction, regions);
    const applied = kind === "standard"
      ? applyShiftworkRates(
        costed.segments, shiftworkRules, input.employmentType, costed.base,
        beganOnHoliday, input.jurisdiction, regions,
      )
      : applyBakingRates(
        costed.segments, shiftworkRules, shift.startTime, input.employmentType, costed.base,
        beganOnHoliday, input.jurisdiction, regions,
      );
    const segments = applied.segments;
    if (applied.holidayHoursNotByStart > 1e-9) {
      flags.push({
        kind: "shiftworkHolidayHours",
        date: shift.shiftDate,
        detail: `${applied.holidayHoursNotByStart.toFixed(2)}h of this shift fall on a public holiday it did not start on, paid at the public holiday rate`,
      });
    }
    const grossCents = segments.reduce((sum, seg) => sum + seg.cents, 0);
    return {
      ...costed,
      segments,
      totalCents: grossCents - costed.breakDeductionCents,
    };
  });

  // Clause 27.2: a shiftworker's week is all shiftwork or none of it.
  if (shiftworkRules != null && kinds.some(k => k != null) && kinds.some(k => k == null)) {
    flags.push({
      kind: "shiftworkMixedWeek",
      detail: "This week mixes shiftwork and normal shifts, which clause 27.2 does not allow for a shiftworker",
    });
  }

  const dailyTotalPaid = new Map<string, number>();
  for (let i = 0; i < sorted.length; i++) {
    const shift = sorted[i]!;
    const prev = dailyTotalPaid.get(shift.shiftDate) ?? 0;
    dailyTotalPaid.set(shift.shiftDate, prev + shiftResults[i]!.paidHours);
  }

  // Days rule. Fast Food full and part time (20.2(b), 20.3) work 5 days a
  // week, with a 6th day allowed if next week has 4 days or fewer. Retail full
  // time (15.7(b) and (c), a roster condition under Table 10(iii)) works 5
  // days, with 6 in one week of a two week cycle if the other week has 4 days
  // or fewer; the cycle rolls, so either the week before or the week after
  // can be that other week ([2025] FCA 1092 at [446]). Every hour on a day
  // past the limit is overtime. A 7th day is always overtime.
  const daysPerWeekTrigger = typeTriggers.find(t => t.kind === "pastDaysPerWeek");
  const rosterConditions = typeTriggers.some(t => t.kind === "outsideRosterConditions");
  const retailDays = award.ordinaryHours.maxDaysPerWeek;
  const daysRule: { days: number; sixDaysIfOtherWeekAtMost: number | null; otherWeeks: (number | undefined)[]; clause: string } | null =
    daysPerWeekTrigger != null
      ? {
        days: daysPerWeekTrigger.days,
        sixDaysIfOtherWeekAtMost: daysPerWeekTrigger.sixDaysIfNextWeekAtMost,
        otherWeeks: [input.nextWeekWorkedDays],
        clause: award.overtime.triggers[input.employmentType].ref.clause,
      }
      : rosterConditions && retailDays != null
        ? {
          days: retailDays.days,
          sixDaysIfOtherWeekAtMost: retailDays.sixDaysIfOtherWeekAtMost,
          otherWeeks: [input.previousWeekWorkedDays, input.nextWeekWorkedDays],
          clause: retailDays.ref.clause,
        }
        : null;

  // The 1-indexed ordinal of each worked date in the week
  const distinctDates = [...dailyTotalPaid.keys()].sort(compareDates);
  const dayOrdinalByDate = new Map<CalendarDate, number>();
  distinctDates.forEach((d, idx) => dayOrdinalByDate.set(d, idx + 1));

  // True when every shift on this date is overtime because the person has
  // worked more days in the week than the award allows
  function isAllOvertimeDay(date: CalendarDate): boolean {
    if (daysRule == null) return false;
    const ordinal = dayOrdinalByDate.get(date);
    if (ordinal == null || ordinal <= daysRule.days) return false;
    if (ordinal === daysRule.days + 1 && daysRule.sixDaysIfOtherWeekAtMost != null) {
      const limit = daysRule.sixDaysIfOtherWeekAtMost;
      if (daysRule.otherWeeks.some(n => n != null && n <= limit)) return false;
    }
    return true;
  }

  // Ordinary hours on a day are continuous except for breaks (Retail 15.3,
  // Fast Food 13.6). For Retail full time (a roster condition, Table 10(iii))
  // and Fast Food full and part time (outside the ordinary hours, 20.2(d) and
  // 20.3(d)), a separate block of work later the same day is overtime. That
  // covers a recall after the day's roster too. A gap no longer than the
  // longest meal break counts as a break, so the block carries on. Casuals
  // have no such trigger. Checked by two research agents, see sources.md.
  const continuityTrigger = (rosterConditions || typeTriggers.some(t => t.kind === "outsideOrdinaryHours"))
    && award.ordinaryHours.continuousExceptBreaks;
  const separateBlock = sorted.map((shift, i) => {
    if (!continuityTrigger) return false;
    const startMs = shiftStartUtc(shift).getTime();
    let previousEndMs = -Infinity;
    for (let k = 0; k < i; k++) {
      if (sorted[k]!.shiftDate !== shift.shiftDate) continue;
      previousEndMs = Math.max(previousEndMs, shiftEndUtc(sorted[k]!).getTime());
    }
    if (previousEndMs === -Infinity) return false;
    return startMs - previousEndMs > award.breaks.mealBreakMaxMinutes * 60_000;
  });

  // Hours worked past the shift's rostered paid hours because a planned unpaid
  // break was worked. Time outside the rostered times is left out where the
  // award already pays that as overtime (for being outside them, outside the
  // span or past the spread), so nothing is counted twice. Such time inside
  // the rostered times stays: the rostered paid hours include it. Starting
  // late or leaving early uses the extra up. Whole minutes, so anything under
  // half of one is rounding, never overtime.
  function pastRosteredByBreak(shift: WeekShiftInput, kind: ShiftworkKind | null, paidHours: number): number {
    if (shift.workedBreak == null || breaksPaid) return 0;
    const alreadyOvertime = overtimeWindowsFor(shift, kind).merged;
    const outsideRoster = outsideRosterWindows(shift).flatMap(out => alreadyOvertime
      .map(w => ({ from: Math.max(w.from, out.from), to: Math.min(w.to, out.to) }))
      .filter(w => w.to > w.from));
    const outside = Math.min(windowsHours(outsideRoster, input.jurisdiction), paidHours);
    const past = Math.min(shift.workedBreak.hours, paidHours - outside - shift.workedBreak.rosteredPaidHours);
    return past < 0.5 / 60 ? 0 : past;
  }
  const breakTriggerApplies = typeTriggers.some(t => t.kind === "workedThroughBreak");

  // Retail clause 15.5: the employer may roster up to 11 ordinary hours on one
  // day a week, no agreement needed (Table 10 gives casuals the same). The day
  // where it turns the most hours from overtime into ordinary is that day;
  // ties go to the earliest date.
  // A day with a baking shift keeps the 9 hour cover of clause 25.2(c), so
  // it is never picked as the long day.
  // Only hours that could be ordinary count when choosing it: hours outside
  // the span or the rostered times, separate blocks and days past the days
  // rule are overtime on any day, so they gain nothing from the long day.
  const bakingDates = new Set(sorted.filter((_, i) => kinds[i] === "baking").map(s => s.shiftDate));
  const dailyOrdinaryEligible = new Map<string, number>();
  for (let i = 0; i < sorted.length; i++) {
    const shift = sorted[i]!;
    if (separateBlock[i] || isAllOvertimeDay(shift.shiftDate)) continue;
    const paid = shiftResults[i]!.paidHours;
    const windowHours = Math.min(windowsHours(overtimeWindowsFor(shift, kinds[i] ?? null).merged, input.jurisdiction), paid);
    const breakHours = breakTriggerApplies ? pastRosteredByBreak(shift, kinds[i] ?? null, paid) : 0;
    dailyOrdinaryEligible.set(shift.shiftDate, (dailyOrdinaryEligible.get(shift.shiftDate) ?? 0) + Math.max(0, paid - windowHours - breakHours));
  }
  let longDayDate: CalendarDate | null = null;
  if (longDayRule != null) {
    let bestGain = 0;
    for (const [date, hours] of dailyOrdinaryEligible.entries()) {
      if (bakingDates.has(date)) continue;
      // Hours the long day turns from overtime into ordinary on this date
      const gain = Math.min(hours, longDayRule.hours) - baseDailyLimit;
      if (gain > bestGain + 1e-9) {
        bestGain = gain;
        longDayDate = date;
      }
    }
  }

  function dailyLimitFor(date: CalendarDate): number {
    if (longDayDate != null && date === longDayDate && longDayRule != null) {
      return longDayRule.hours;
    }
    return baseDailyLimit;
  }

  let weeklyOrdinary = 0;
  const dailyOrdinary = new Map<string, number>();
  // Overtime hours paid on each calendar day, for the "first hours" tiers
  const dailyOvertime = new Map<CalendarDate, number>();
  const overtimeContext = (base: BaseRateResult): OvertimeContext => ({
    award, employmentType: input.employmentType, base, j: input.jurisdiction, regions, overtimeByDate: dailyOvertime,
  });

  const results: WeekShiftCost[] = [];
  // Restaurant 23.2(c): when the last overtime of the week so far ended
  const restAfterOvertime = award.overtime.restAfterOvertime ?? null;
  let lastOvertimeEndMs = -Infinity;
  // Overtime late last week counts too: cost last week's shifts on their own
  // (without the week before them) and take the end of their last overtime
  if (restAfterOvertime != null && (input.previousWeekShifts ?? []).length > 0) {
    const previousStart = new Date(Date.parse(`${input.payPeriodStart}T00:00:00Z`) - 7 * 24 * MS_PER_HOUR)
      .toISOString().slice(0, 10);
    const lastWeek = (input.previousWeekShifts ?? []).filter(s =>
      compareDates(s.shiftDate, input.payPeriodStart) < 0 && compareDates(s.shiftDate, previousStart) >= 0);
    if (lastWeek.length > 0) {
      const previous = costWeek({
        ...input,
        payPeriodStart: previousStart,
        shifts: lastWeek,
        // The cycle position belongs to this week, so last week is costed as
        // a plain 38 hour week
        rosterCycle: undefined,
        previousWeekShifts: undefined,
        previousWeekWorkedDays: undefined,
        nextWeekWorkedDays: undefined,
      });
      for (const r of previous.shifts) {
        for (const seg of r.segments) {
          if (!(seg.bandId ?? "").startsWith("overtime-")) continue;
          lastOvertimeEndMs = Math.max(lastOvertimeEndMs, segmentEndMs(seg, input.jurisdiction));
        }
      }
    }
  }
  // Restaurant and Hospitality: a shift on a rostered day off is all overtime
  const rdoRule = award.overtime.rosteredDayOff ?? null;
  const rdoApplies = (shift: WeekShiftInput) => rdoRule != null
    && shift.rosteredDayOff === true
    && rdoRule.employmentTypes.includes(input.employmentType);

  for (let i = 0; i < sorted.length; i++) {
    const shift = sorted[i]!;
    const shiftResult = shiftResults[i]!;
    const kind = kinds[i] ?? null;

    const paidHours = shiftResult.paidHours;
    const shiftStartMs = shiftStartUtc(shift).getTime();
    const shortRestAfterOvertime = restAfterOvertime != null
      && shiftStartMs >= lastOvertimeEndMs
      && realHoursBetween(lastOvertimeEndMs, shiftStartMs, input.jurisdiction) < restAfterOvertime.hours - 1e-9;
    if (shortRestAfterOvertime) {
      flags.push({
        kind: "restAfterOvertime",
        date: shift.shiftDate,
        detail: `Starts less than ${restAfterOvertime!.hours}h after overtime ended, so the whole shift is overtime (clause ${restAfterOvertime!.ref.clause})`,
      });
    }
    const onRdo = rdoApplies(shift);
    const allOvertime = isAllOvertimeDay(shift.shiftDate) || separateBlock[i] === true || shortRestAfterOvertime || onRdo;
    if (separateBlock[i] === true) {
      flags.push({
        kind: "separateBlockOvertime",
        date: shift.shiftDate,
        detail: `Shift starting ${shift.startTime} on ${shift.shiftDate} is a separate block after the day's earlier work. Ordinary hours on a day must be continuous, so it is all overtime`,
      });
    }
    // Hours outside the span or the rostered times are overtime whatever the
    // caps say, at the time they fall. They come off paid hours before the
    // ordinary classification runs, bounded by paid hours so the pool never
    // goes negative (the unpaid break is assumed to sit in the ordinary part).
    // Shiftwork is never outside-span overtime (Table 10 excludes it).
    const { spanWindows, rosterWindows, merged: overtimeWindows } = overtimeWindowsFor(shift, kind);
    const outsideSpanHours = Math.min(windowsHours(spanWindows, input.jurisdiction), paidHours);
    const outsideRosterHours = Math.min(windowsHours(rosterWindows, input.jurisdiction), paidHours);
    const windowPaidHours = Math.min(windowsHours(overtimeWindows, input.jurisdiction), paidHours);
    const insideSpanPaidHours = paidHours - windowPaidHours;
    const breakPastRoster = pastRosteredByBreak(shift, kind, paidHours);
    let ordinaryHours: number;
    if (allOvertime) {
      // Every hour of this shift is overtime: the employee is past the award's
      // weekly days limit (Fast Food clause 20.1(a)(d)).
      ordinaryHours = 0;
    } else if (kind === "baking" && shiftworkRules != null) {
      // Clause 25.2(c): the baking rate covers every hour up to 9 a day and 38
      // a week, whatever the other caps say. Past that is normal overtime.
      const cover = shiftworkRules.bakingCoversUpTo;
      const dayUsed = dailyOrdinary.get(shift.shiftDate) ?? 0;
      ordinaryHours = Math.min(
        paidHours,
        Math.max(0, cover.dailyHours - dayUsed),
        Math.max(0, cover.weeklyHours - weeklyOrdinary),
      );
    } else {
      const dayCap = dailyLimitFor(shift.shiftDate);
      const dayUsed = dailyOrdinary.get(shift.shiftDate) ?? 0;
      const dayRemaining = Math.max(0, dayCap - dayUsed);
      const weekRemaining = Math.max(0, weeklyLimit - weeklyOrdinary);
      // Part-time per-shift cap: hours past the agreed figure for this shift
      // are overtime. Honoured only for partTime; other types ignore it.
      const shiftAgreedCap = agreedShiftCapApplies && shift.agreedShiftHours != null
        ? shift.agreedShiftHours
        : Infinity;
      const breakOvertime = breakTriggerApplies ? breakPastRoster : 0;
      ordinaryHours = Math.min(Math.max(0, insideSpanPaidHours - breakOvertime), dayRemaining, weekRemaining, shiftAgreedCap);
    }
    const overtimeHours = paidHours - ordinaryHours;
    const workedBreakOvertimeHours = Math.max(0, Math.min(breakPastRoster, overtimeHours - (allOvertime ? 0 : windowPaidHours)));

    if (outsideSpanHours > 1e-9) {
      flags.push({
        kind: "outsideSpan",
        date: shift.shiftDate,
        detail: `${outsideSpanHours.toFixed(2)}h of this shift falls outside the span of hours (or past the 12 hour spread of a split day)`,
      });
    }
    if (outsideRosterHours > 1e-9) {
      flags.push({
        kind: "outsideRosteredTimes",
        date: shift.shiftDate,
        detail: `${outsideRosterHours.toFixed(2)}h worked before the rostered start or after the rostered finish, paid as overtime`,
      });
    }

    // Flag the shift agreed-hours breach specifically, so UI can call it out
    // on this shift without searching the triggers list.
    if (
      agreedShiftCapApplies
      && shift.agreedShiftHours != null
      && paidHours > shift.agreedShiftHours + 1e-9
      && !allOvertime
    ) {
      flags.push({
        kind: "pastAgreedHours",
        date: shift.shiftDate,
        detail: `${paidHours.toFixed(2)}h paid on ${shift.shiftDate} past agreed ${shift.agreedShiftHours}h for this shift`,
      });
    }

    dailyOrdinary.set(shift.shiftDate, (dailyOrdinary.get(shift.shiftDate) ?? 0) + ordinaryHours);
    weeklyOrdinary += ordinaryHours;

    let segments = shiftResult.segments;
    let ordinaryCents = segments.reduce((sum, s) => sum + s.cents, 0);
    let overtimeCents = 0;

    let breakDeductionCents = shiftResult.breakDeductionCents;
    let breakInsideOvertime = false;
    if (overtimeHours > 1e-9) {
      const applied = applyOvertimeToShift(
        segments,
        allOvertime || kind === "baking" ? [] : overtimeWindows,
        overtimeHours,
        overtimeContext(shiftResult.base),
        kind != null,
      );
      segments = applied.segments;
      ordinaryCents = applied.ordinaryCents;
      overtimeCents = applied.overtimeCents;

      // A shift with no ordinary hours (a 6th day, or a week already past its
      // cap) still has a break-length ordinary slice left at its start, which
      // stands for the unpaid break. Drop it instead of paying it and taking
      // the break off at another rate.
      const leftover = segments.filter(s => !(s.bandId ?? "").startsWith("overtime-"));
      const leftoverHours = leftover.reduce((sum, s) => sum + s.hours, 0);
      const breakHours = effectiveBreakMinutes(shift) / 60;
      if (ordinaryHours <= 1e-9 && breakHours > 0 && Math.abs(leftoverHours - breakHours) < 1e-6) {
        segments = segments.filter(s => (s.bandId ?? "").startsWith("overtime-"));
        ordinaryCents = 0;
        breakDeductionCents = 0;
        breakInsideOvertime = true;
      }
    }

    // Rostered day off: every overtime piece at the day off rate, or the
    // higher rate the piece already has (Sunday, public holiday)
    if (onRdo) {
      const floor = rdoRule!.percent;
      segments = segments.map(seg => {
        if (!(seg.bandId ?? "").startsWith("overtime-") || seg.percent >= floor) return seg;
        return {
          ...seg,
          percent: floor,
          cents: roundCents(shiftResult.base.permanentHourlyCents * floor * seg.hours / 100),
          bandLabel: `${seg.bandLabel} (rostered day off)`,
        };
      });
      overtimeCents = segments
        .filter(seg => (seg.bandId ?? "").startsWith("overtime-"))
        .reduce((sum, seg) => sum + seg.cents, 0);
      flags.push({
        kind: "rosteredDayOff",
        date: shift.shiftDate,
        detail: `Worked on a rostered day off: all overtime at ${floor}% or more, paid for at least ${rdoRule!.minimumHours}h (clause ${rdoRule!.ref.clause})`,
      });
    }

    const grossCents = ordinaryCents + overtimeCents;
    const totalCents = grossCents - breakDeductionCents;

    if (restAfterOvertime != null) {
      for (const seg of segments) {
        if (!(seg.bandId ?? "").startsWith("overtime-")) continue;
        lastOvertimeEndMs = Math.max(lastOvertimeEndMs, segmentEndMs(seg, input.jurisdiction));
      }
    }

    results.push({
      shift,
      base: shiftResult.base,
      segments,
      ordinaryHours,
      overtimeHours,
      ordinaryCents,
      overtimeCents,
      totalCents,
      breakDeductionCents,
      breakInsideOvertime,
      shiftworkKind: kind,
      minimumEngagementHours: 0,
      higherDutiesCents: 0,
      workedBreakOvertimeHours,
      agreedOvertimeHours: 0,
      mealBreakPenalty: null,
    });
  }

  // Rest between shifts (Retail clause 16.6). Starting work on a new day
  // without the minimum break since the last finish puts the employee in
  // breach, and every hour is paid at breachPercent until they get a full
  // minimum break. A second shift the same day keeps the breach going.
  // Casuals get the casual loading on top (clause 11.1, each hour worked).
  // Last week's shifts, when given, run through the same check first so a
  // breach that starts or carries over from last week is caught.
  const restRule = award.restBetweenShifts;
  if (restRule != null) {
    const minHours = input.useAgreedRestMinimum === true && restRule.agreedMinHours != null
      ? restRule.agreedMinHours
      : restRule.minHours;
    const breachPercent = input.employmentType === "casual"
      ? restRule.breachPercent + award.casualLoading.percent
      : restRule.breachPercent;
    const earlier = (input.previousWeekShifts ?? [])
      .filter(shift => compareDates(shift.shiftDate, input.payPeriodStart) < 0)
      .sort(compareShifts);
    const chain = [...earlier, ...sorted];
    const offset = earlier.length;
    let latestEndMs = -Infinity;
    let inBreach = false;
    for (let c = 0; c < chain.length; c++) {
      const curr = chain[c]!;
      const startMs = shiftStartUtc(curr).getTime();
      if (c > 0) {
        const gapHours = startMs > latestEndMs
          ? realHoursBetween(latestEndMs, startMs, input.jurisdiction)
          : (startMs - latestEndMs) / MS_PER_HOUR;
        const newDay = curr.shiftDate !== chain[c - 1]!.shiftDate;
        if (gapHours >= minHours) inBreach = false;
        else if (newDay) inBreach = true;
        const i = c - offset;
        if (inBreach && i >= 0) {
          const target = results[i]!;
          const breached = applyBreachToShift(
            target.segments,
            breachPercent,
            target.breakInsideOvertime ? 0 : effectiveBreakMinutes(curr) / 60,
            target.base,
          );
          results[i] = {
            ...target,
            segments: breached.segments,
            ordinaryCents: breached.ordinaryCents,
            overtimeCents: breached.overtimeCents,
            breakDeductionCents: breached.breakDeductionCents,
            totalCents: breached.ordinaryCents + breached.overtimeCents - breached.breakDeductionCents,
          };
          flags.push({
            kind: "restBetweenShiftsBreach",
            date: curr.shiftDate,
            detail: `Started ${curr.shiftDate} ${curr.startTime} with only ${Math.max(0, gapHours).toFixed(2)}h off (minimum ${minHours}h). Whole shift paid at ${breachPercent}% or the higher rate already due.`,
          });
        }
      }
      latestEndMs = Math.max(latestEndMs, shiftEndUtc(curr).getTime());
    }
  }

  // Christmas Day on a weekend that is not a public holiday (Restaurant
  // 24.4(f), Hospitality 29.4(f)): the pay is the weekend rate already
  // costed, and a substitute day off is owed, so only flag it
  const christmas = award.christmasOnWeekend ?? null;
  if (christmas != null && christmas.employmentTypes.includes(input.employmentType)) {
    const flagged = new Set<CalendarDate>();
    for (const shift of sorted) {
      const date = shift.shiftDate;
      if (date.slice(5) !== "12-25" || flagged.has(date)) continue;
      const day = dayTypeFor(date, input.jurisdiction, regions);
      if (day !== "saturday" && day !== "sunday") continue;
      flagged.add(date);
      flags.push({
        kind: "christmasOnWeekend",
        date,
        detail: `Christmas Day on a ${day === "saturday" ? "Saturday" : "Sunday"} that is not a public holiday here: paid the weekend rate, and a substitute day off is owed (clause ${christmas.ref.clause})`,
      });
    }
  }

  // Break compliance flags (no pay impact): shifts past maxHoursWithoutMealBreak
  // with no unpaid meal break, or with a meal break shorter than the minimum.
  const breakRules = award.breaks;
  for (const r of results) {
    const paidHours = r.ordinaryHours + r.overtimeHours;
    const breakMin = r.shift.unpaidBreakMinutes ?? 0;
    // Approximate total hours including the unpaid break (gross shift length)
    const grossHours = paidHours + breakMin / 60;
    if (grossHours > breakRules.maxHoursWithoutMealBreak && breakMin === 0) {
      flags.push({
        kind: "noMealBreakTaken",
        date: r.shift.shiftDate,
        detail: `${grossHours.toFixed(2)}h shift on ${r.shift.shiftDate} needs a meal break after ${breakRules.maxHoursWithoutMealBreak}h`,
      });
    } else if (breakMin > 0 && breakMin < breakRules.mealBreakMinMinutes) {
      flags.push({
        kind: "shortMealBreak",
        date: r.shift.shiftDate,
        detail: `${breakMin}m meal break on ${r.shift.shiftDate} is below the ${breakRules.mealBreakMinMinutes}m minimum`,
      });
    }
  }

  // Fast Food Sunday minimum overtime (clause 20.5): overtime on a Sunday
  // that is not immediately before or after ordinary hours is paid for at
  // least sundayMinimum.hours. Checked per shift: a Sunday shift with no
  // ordinary hours that does not touch another shift holding ordinary hours.
  // Overtime inside a shift that also has ordinary hours always sits right
  // after them, so it never gets the top-up.
  // The top up is paid at the overtime rate for the day, so a Sunday that is
  // also a public holiday gets the public holiday overtime rate.
  const sundayMinimum = award.overtime.sundayMinimum;
  if (sundayMinimum != null) {
    for (let i = 0; i < results.length; i++) {
      const target = results[i]!;
      const date = target.shift.shiftDate;
      if (new Date(`${date}T00:00:00Z`).getUTCDay() !== 0) continue;
      const dayTier = pickOvertimeTier(award, dayTypeFor(date, input.jurisdiction, regions), 0);
      const sundayPercent = input.employmentType === "casual" ? dayTier.casualPercent : dayTier.permanentPercent;
      const otHours = target.overtimeHours;
      if (otHours <= 1e-9 || otHours >= sundayMinimum.hours) continue;
      if (target.ordinaryHours > 1e-9) continue;
      const startMs = shiftStartUtc(target.shift).getTime();
      const endMs = shiftEndUtc(target.shift).getTime();
      const touchesOrdinary = results.some((other, j) => j !== i
        && other.ordinaryHours > 1e-9
        && (shiftEndUtc(other.shift).getTime() === startMs
          || shiftStartUtc(other.shift).getTime() === endMs));
      if (touchesOrdinary) continue;
      const shortfall = sundayMinimum.hours - otHours;
      const shortfallCents = roundCents(
        target.base.permanentHourlyCents * sundayPercent * shortfall / 100
      );
      const syntheticSegment: ShiftSegment = {
        fromDate: date,
        fromTime: "24:00",
        toDate: date,
        toTime: "24:00",
        hours: shortfall,
        bandId: "overtime-sunday-minimum",
        bandLabel: `Sunday minimum overtime top-up to ${sundayMinimum.hours}h`,
        percent: sundayPercent,
        cents: shortfallCents,
      };
      results[i] = {
        ...target,
        segments: [...target.segments, syntheticSegment],
        overtimeHours: target.overtimeHours + shortfall,
        overtimeCents: target.overtimeCents + shortfallCents,
        totalCents: target.totalCents + shortfallCents,
      };
      dailyOvertime.set(date, (dailyOvertime.get(date) ?? 0) + shortfall);
      flags.push({
        kind: "sundayMinimumOvertime",
        date,
        detail: `Sunday overtime topped up from ${otHours.toFixed(2)}h to ${sundayMinimum.hours}h (clause 20.5)`,
      });
    }
  }

  // Minimum engagement. Runs last so it sees each shift's final paid hours and
  // rates (after overtime, rest breach and the Sunday minimum).
  const minimumRule = award.minimumEngagement.byType[input.employmentType];
  const minimumPerDay = minimumRule != null && minimumRule.per === "day";
  const holidayMinimum = award.minimumEngagement.publicHoliday ?? null;
  const recallRule = award.recall;
  // For a per day minimum, only the day's last shift is topped up, by what
  // the whole day is short of the minimum
  const lastIndexOnDate = new Map<CalendarDate, number>();
  results.forEach((r, idx) => lastIndexOnDate.set(r.shift.shiftDate, idx));
  // True when any part of the shift falls on a public holiday, part day
  // holidays included (checked every 15 minutes)
  const touchesHoliday = (shift: WeekShiftInput) => {
    const fromMs = shiftStartUtc(shift).getTime();
    const toMs = shiftEndUtc(shift).getTime();
    for (let t = fromMs; t < toMs; t += 15 * 60 * 1000) {
      if (isPublicHolidayAt(t + 1, input.jurisdiction, regions)) return true;
    }
    return toMs > fromMs && isPublicHolidayAt(toMs - 1, input.jurisdiction, regions);
  };
  const paidOnDate = (date: CalendarDate) => results
    .filter(r => r.shift.shiftDate === date)
    .reduce((sum, r) => sum + r.ordinaryHours + r.overtimeHours, 0);
  // The unworked part of a recall at ordinary rates, left out of super
  let recallTopUpOrdinaryCents = 0;
  if (minimumRule != null || (recallRule != null && sorted.some(s => s.recall != null))) {
    const school = award.minimumEngagement.schoolStudent;
    const shiftsPerDate = new Map<CalendarDate, number>();
    for (const r of results) {
      shiftsPerDate.set(r.shift.shiftDate, (shiftsPerDate.get(r.shift.shiftDate) ?? 0) + 1);
    }
    for (const [date, count] of shiftsPerDate) {
      if (count < 2 || minimumRule == null || minimumPerDay) continue;
      flags.push({
        kind: "splitShiftDay",
        date,
        detail: `${count} separate shifts on ${date}. Ordinary hours on a day must be continuous, and each shift is topped up to the minimum engagement on its own`,
      });
    }
    for (let i = 0; i < results.length; i++) {
      const target = results[i]!;
      const shift = target.shift;
      const schoolApplies = minimumRule != null && school != null
        && input.employmentType === "casual"
        && input.isFullTimeSchoolStudent === true
        && shift.onSchoolDay === true
        && shiftStartUtc(shift).getTime() >= utcFromDateTime(shift.shiftDate, school.window.from).getTime()
        && shiftEndUtc(shift).getTime() <= utcFromDateTime(shift.shiftDate, school.window.to).getTime();
      let minimumHours = minimumRule == null ? 0 : schoolApplies ? school!.hours : minimumRule.hours;
      let clause = minimumRule == null ? "" : schoolApplies ? school!.ref.clause : minimumRule.ref.clause;
      let isRecall = false;
      if (recallRule != null && shift.recall != null) {
        const recallHours = Math.max(recallRule.minimumHours, (shift.recall.homeToHomeMinutes ?? 0) / 60);
        if (recallHours > minimumHours) {
          minimumHours = recallHours;
          clause = recallRule.ref.clause;
          isRecall = true;
        }
      }
      // Restaurant 24.4 and Hospitality 29.4: paid at least 4 hours (casuals
      // 2) for working on a public holiday
      // 2) for working on a public holiday, including part day holidays and a
      // shift that runs into one (24.4(c), 29.4(c))
      let isHolidayMinimum = false;
      const onRdo = rdoApplies(shift);
      // The full time 6 and part time 3 hour day minimums are about ordinary
      // hours: a day with none (all overtime, or a rostered day off) gets no
      // ordinary top up, and the top up itself is never overtime
      let ordinaryDayMinimum = minimumPerDay && !isRecall;
      const dayHasOrdinary = results.some(r => r.shift.shiftDate === shift.shiftDate && r.ordinaryHours > 1e-9);
      if (ordinaryDayMinimum && (!dayHasOrdinary || onRdo)) {
        minimumHours = 0;
        ordinaryDayMinimum = false;
      }
      if (holidayMinimum != null && touchesHoliday(shift)) {
        const holidayHours = holidayMinimum.byType[input.employmentType];
        if (holidayHours > minimumHours) {
          minimumHours = holidayHours;
          clause = holidayMinimum.ref.clause;
          isHolidayMinimum = true;
          ordinaryDayMinimum = false;
        }
      }
      // Rostered day off: at least 4 hours for the day, at the day off rate
      if (onRdo && rdoRule!.minimumHours > minimumHours) {
        minimumHours = rdoRule!.minimumHours;
        clause = rdoRule!.ref.clause;
        isHolidayMinimum = false;
      }
      if (minimumHours <= 0) continue;
      const perDay = (minimumPerDay && !isRecall) || onRdo;
      if (perDay && lastIndexOnDate.get(shift.shiftDate) !== i) continue;
      const paidHours = perDay ? paidOnDate(shift.shiftDate) : target.ordinaryHours + target.overtimeHours;
      if (paidHours <= 1e-9) continue;
      const shortfallMinutes = Math.round((minimumHours - paidHours) * 60);
      if (shortfallMinutes <= 0) continue;

      const topUp = minimumTopUp(target, shortfallMinutes, kinds[i] ?? null, ordinaryDayMinimum);
      const isOvertimeTopUp = (seg: ShiftSegment) => seg.bandId === "minimum-engagement-overtime";
      const topUpOvertimeCents = topUp.segments.filter(isOvertimeTopUp).reduce((sum, s) => sum + s.cents, 0);
      const topUpOrdinaryCents = topUp.segments.filter(s => !isOvertimeTopUp(s)).reduce((sum, s) => sum + s.cents, 0);
      if (isRecall) recallTopUpOrdinaryCents += topUpOrdinaryCents;
      results[i] = {
        ...target,
        segments: [...target.segments, ...topUp.segments],
        ordinaryCents: target.ordinaryCents + topUpOrdinaryCents,
        overtimeCents: target.overtimeCents + topUpOvertimeCents,
        totalCents: target.totalCents + topUpOrdinaryCents + topUpOvertimeCents,
        minimumEngagementHours: shortfallMinutes / 60,
      };
      flags.push({
        kind: isRecall ? "recallMinimum" : isHolidayMinimum ? "publicHolidayMinimum" : "minimumEngagementTopUp",
        date: shift.shiftDate,
        minimumHours,
        perDay,
        detail: isRecall
          ? `Recall on ${shift.shiftDate} paid for ${paidHours.toFixed(2)}h, topped up to ${minimumHours.toFixed(2)}h (clause ${clause})`
          : isHolidayMinimum
            ? `Public holiday work on ${shift.shiftDate} paid for ${paidHours.toFixed(2)}h, topped up to the ${minimumHours}h minimum (clause ${clause})`
            : `${perDay ? "Day" : "Shift"} on ${shift.shiftDate} paid for ${paidHours.toFixed(2)}h, topped up to the ${minimumHours}h minimum (clause ${clause})`,
      });
    }
  }

  // The unworked time after a short shift, paid as if the person kept working.
  // Each minute gets the rate its time band would pay (or the next overtime
  // tier when the shift ended in overtime), but never less than the rate of
  // the shift's last piece. Time that runs past the end of the span of hours
  // is overtime, as it would be if worked (Retail Table 10, both audit
  // checkers agreed). Shiftwork is never span overtime. The person's rate is
  // the one the shift used.
  function minimumTopUp(
    target: WeekShiftCost,
    minutes: number,
    kind: ShiftworkKind | null,
    // A full or part time day minimum: paid at the ordinary rate for the
    // time, never less than the shift's last ordinary piece, never overtime
    asOrdinary = false,
  ): { segments: ShiftSegment[]; continuesOvertime: boolean } {
    const shift = target.shift;
    const isOvertimeSeg = (s: ShiftSegment) => s.bandId != null && s.bandId.startsWith("overtime-");
    const workedAll = target.segments.filter(s => s.bandId !== "overtime-sunday-minimum");
    const ordinaryWorked = workedAll.filter(s => !isOvertimeSeg(s));
    const worked = asOrdinary && ordinaryWorked.length > 0 ? ordinaryWorked : workedAll;
    const j = input.jurisdiction;
    const last = worked.reduce((a, b) => (segmentEndMs(b, j) > segmentEndMs(a, j) ? b : a));
    const continuesOvertime = !asOrdinary && isOvertimeSeg(last);
    const fromMs = shiftEndUtc(shift).getTime();
    const toMs = addRealHours(fromMs, minutes / 60, j);
    const hourly = target.base.permanentHourlyCents;
    const piece = (a: number, b: number, percent: number, label: string, overtime = false): ShiftSegment => {
      const toDay = new Date(b - 1).toISOString().slice(0, 10);
      return {
        fromDate: new Date(a).toISOString().slice(0, 10),
        fromTime: new Date(a).toISOString().slice(11, 16),
        toDate: toDay,
        toTime: clockOf(b, utcFromDateTime(toDay, "00:00").getTime()),
        hours: realHoursBetween(a, b, j),
        bandId: overtime ? "minimum-engagement-overtime" : "minimum-engagement",
        bandLabel: `Minimum engagement top up, ${label}`,
        percent,
        cents: roundCents(hourly * percent * realHoursBetween(a, b, j) / 100),
      };
    };

    // Overtime from startMs for the given hours, continuing the day's tiers
    const overtimePieces = (startMs: number, hours: number): ShiftSegment[] => {
      return payOvertimePieces(
        [piece(startMs, addRealHours(startMs, hours, j), last.percent, "overtime", true)],
        overtimeContext(target.base),
        () => last.percent,
        () => "minimum-engagement-overtime",
        tierLabel => `Minimum engagement top up, overtime ${tierLabel}`,
      );
    };

    if (continuesOvertime) {
      return { segments: overtimePieces(fromMs, minutes / 60), continuesOvertime };
    }

    // Past the span end the top up is overtime
    const span = kind != null ? null : spanFor(shift.shiftDate, award, input.storeSpanExceptions ?? []);
    const spanEndMs = span == null ? Infinity : utcFromDateTime(shift.shiftDate, span.to).getTime();
    const ordinaryToMs = Math.max(fromMs, Math.min(toMs, spanEndMs));
    const ordinarySegments = ordinaryToMs > fromMs ? ordinaryTopUp(fromMs, ordinaryToMs) : [];
    const overtimeSegments = toMs > ordinaryToMs
      ? overtimePieces(ordinaryToMs, realHoursBetween(ordinaryToMs, toMs, j))
      : [];
    return { segments: [...ordinarySegments, ...overtimeSegments], continuesOvertime };

    function ordinaryTopUp(fromMs: number, toMs: number): ShiftSegment[] {
    const extension = costShift({
      awardCode: input.awardCode,
      classificationId: input.classificationId,
      payPeriodStart: input.payPeriodStart,
      shiftDate: new Date(fromMs).toISOString().slice(0, 10),
      startTime: new Date(fromMs).toISOString().slice(11, 16),
      endTime: new Date(toMs).toISOString().slice(11, 16),
      unpaidBreakMinutes: 0,
      dateOfBirth: input.dateOfBirth,
      startDate: input.startDate,
      employmentType: input.employmentType,
      jurisdiction: input.jurisdiction,
      includeRegions: regions,
      apprentice: input.apprentice ?? null,
      servesAlcohol: input.servesAlcohol,
      tradeQualified: input.tradeQualified,
    });
    return extension.segments.map(seg => {
      const a = segmentStartMs(seg);
      return piece(a, segmentEndMs(seg, j), Math.max(seg.percent, last.percent), seg.bandLabel.toLowerCase());
    });
    }
  }

  // Higher duties (Retail 17.5). Runs after every other rule so the extra is
  // worked out on each piece's final percent.
  const higherRules = award.higherDuties;
  // The higher hourly rate each shift was paid, and for which part of it (null
  // window means the whole shift). Read by the meal break extra below.
  const higherRates = new Map<number, { hourly: number; window: MsWindow | null }>();
  if (higherRules != null && sorted.some(s => s.higherDuties != null)) {
    const isOvertimePiece = (seg: ShiftSegment) => seg.bandId != null
      && (seg.bandId.startsWith("overtime-") || seg.bandId === "minimum-engagement-overtime");
    // Hours of higher duties per day, and the highest paying classification
    const dayHours = new Map<CalendarDate, number>();
    const dayClass = new Map<CalendarDate, { id: string; hourly: number }>();
    // 17.5 names the column 3 adult rate of the higher level, with no junior
    // percentage, so a junior gets the adult rate (research Q4, low
    // confidence, the reading that never understates)
    const higherHourly = (classificationId: string, shiftDate: CalendarDate) => resolveBaseRate({
      awardCode: input.awardCode,
      classificationId,
      payPeriodStart: input.payPeriodStart,
      shiftDate,
      dateOfBirth: null,
      startDate: input.startDate,
      employmentType: input.employmentType,
    }).permanentHourlyCents;
    // The percent another level gets for the same penalty band
    const levelPenaltyPercent = (classId: string, seg: ShiftSegment): number => {
      const band = award.penalties.find(p => p.id === seg.bandId);
      if (band == null || band.classificationIds == null || band.classificationIds.includes(classId)) return seg.percent;
      const twin = award.penalties.find(p => p.classificationIds != null
        && p.classificationIds.includes(classId)
        && JSON.stringify(p.on) === JSON.stringify(band.on)
        && p.from === band.from && p.to === band.to);
      if (twin == null) return seg.percent;
      return input.employmentType === "casual" ? twin.casualPercent : twin.permanentPercent;
    };
    const dutyWindow = (shift: WeekShiftInput): MsWindow => {
      const duty = shift.higherDuties!;
      const startMs = shiftStartUtc(shift).getTime();
      const endMs = shiftEndUtc(shift).getTime();
      if (duty.startTime == null || duty.endTime == null) return { from: startMs, to: endMs };
      let from = utcFromDateTime(shift.shiftDate, duty.startTime).getTime();
      if (from < startMs) from += 24 * MS_PER_HOUR;
      let to = utcFromDateTime(shift.shiftDate, duty.endTime).getTime();
      while (to <= from) to += 24 * MS_PER_HOUR;
      return { from: Math.max(from, startMs), to: Math.min(to, endMs) };
    };
    for (const r of results) {
      if (r.shift.higherDuties == null) continue;
      const w = dutyWindow(r.shift);
      const date = r.shift.shiftDate;
      dayHours.set(date, (dayHours.get(date) ?? 0) + realHoursBetween(w.from, w.to, input.jurisdiction));
      const hourly = higherHourly(r.shift.higherDuties.classificationId, date);
      const current = dayClass.get(date);
      if (current == null || hourly > current.hourly) {
        dayClass.set(date, { id: r.shift.higherDuties.classificationId, hourly });
      }
    }
    for (let i = 0; i < results.length; i++) {
      const target = results[i]!;
      const date = target.shift.shiftDate;
      const hoursOnDay = dayHours.get(date) ?? 0;
      if (hoursOnDay <= 0) continue;
      const wholeDay = higherRules.inclusive === true
        ? hoursOnDay >= higherRules.wholeShiftAfterHours - 1e-9
        : hoursOnDay > higherRules.wholeShiftAfterHours + 1e-9;
      if (!wholeDay && target.shift.higherDuties == null) continue;
      const classId = wholeDay ? dayClass.get(date)!.id : target.shift.higherDuties!.classificationId;
      const diff = higherHourly(classId, date) - target.base.permanentHourlyCents;
      if (diff <= 0) continue;
      const window = wholeDay ? null : dutyWindow(target.shift);
      higherRates.set(i, { hourly: higherHourly(classId, date), window });
      let ordinaryExtra = 0;
      let overtimeExtra = 0;
      for (const seg of target.segments) {
        let hours = seg.hours;
        if (window != null) {
          // Only worked pieces count when part of the shift was higher duties
          if (seg.bandId === "minimum-engagement" || seg.bandId === "minimum-engagement-overtime"
            || seg.bandId === "overtime-sunday-minimum") continue;
          const a = segmentStartMs(seg);
          const b = segmentEndMs(seg, input.jurisdiction);
          hours = realHoursBetween(Math.max(a, window.from), Math.min(b, window.to), input.jurisdiction);
        }
        if (hours <= 0) continue;
        // A penalty that depends on the level (Restaurant casual Sunday) is
        // paid at the higher level's percent
        const higherPercent = Math.max(seg.percent, levelPenaltyPercent(classId, seg));
        const extra = roundCents(
          (higherHourly(classId, date) * higherPercent - target.base.permanentHourlyCents * seg.percent) * hours / 100,
        );
        if (isOvertimePiece(seg)) overtimeExtra += extra;
        else ordinaryExtra += extra;
      }
      // The unpaid break comes off at the higher rate when the whole shift is
      // at the higher rate, at its lowest percent as before
      if (wholeDay && target.breakDeductionCents > 0) {
        const breakHours = (target.shift.unpaidBreakMinutes ?? 0) / 60;
        const lowest = Math.min(...target.segments.map(s => s.percent));
        ordinaryExtra -= roundCents(diff * lowest * breakHours / 100);
      }
      const extra = ordinaryExtra + overtimeExtra;
      results[i] = {
        ...target,
        ordinaryCents: target.ordinaryCents + ordinaryExtra,
        overtimeCents: target.overtimeCents + overtimeExtra,
        totalCents: target.totalCents + extra,
        higherDutiesCents: extra,
      };
      flags.push({
        kind: "higherDuties",
        date,
        detail: wholeDay
          ? `More than ${higherRules.wholeShiftAfterHours}h of higher duties on ${date}, whole shift paid at ${classId} (clause ${higherRules.ref.clause})`
          : `Higher duties at ${classId} paid for the time spent on ${date} (clause ${higherRules.ref.clause})`,
      });
    }
  }

  // Late or missed meal break (Restaurant and Hospitality 16.5, 16.6). Runs
  // after everything else and only adds, so no other pay is ever changed.
  // Topped up time is never inside a shift's own start and finish, so it never
  // earns the extra.
  const lateBreakRules = award.breaks.lateMealBreakPenalty;
  if (lateBreakRules != null) {
    const j = input.jurisdiction;
    // Blocks of work with a gap no longer than the longest meal break are one
    // shift, and the gap is a break in it. A longer gap starts a new shift.
    // A block whose breaks are not known stands apart and is not costed.
    const chains: number[][] = [];
    let lastEndMs = -Infinity;
    for (let i = 0; i < sorted.length; i++) {
      const startMs = shiftStartUtc(sorted[i]!).getTime();
      const endMs = shiftEndUtc(sorted[i]!).getTime();
      if (sorted[i]!.mealBreaks == null) {
        lastEndMs = -Infinity;
        continue;
      }
      const sameShift = lastEndMs !== -Infinity
        && realHoursBetween(lastEndMs, startMs, j) * 60 <= award.breaks.mealBreakMaxMinutes + 1e-6;
      if (sameShift) chains[chains.length - 1]!.push(i);
      else chains.push([i]);
      lastEndMs = Math.max(lastEndMs, endMs);
    }
    for (const chain of chains) addMealBreakPenalty(chain, lateBreakRules);
  }

  function addMealBreakPenalty(chain: number[], rules: LateMealBreakPenalty): void {
    const j = input.jurisdiction;
    const workStartMs = shiftStartUtc(sorted[chain[0]!]!).getTime();
    const workEndMs = Math.max(...chain.map(i => shiftEndUtc(sorted[i]!).getTime()));

    // Hospitality: nothing is owed unless more than 6 hours were worked
    const hoursWorked = chain.reduce((sum, i) => sum + shiftResults[i]!.paidHours, 0);
    if (rules.onlyShiftsOverHours != null && hoursWorked <= rules.onlyShiftsOverHours + 1e-9) return;

    // The moment a clock time on a shift stands for, or null when it falls
    // outside the shift
    const momentOn = (shift: WeekShiftInput, time: ClockTime): number | null => {
      let ms = utcFromDateTime(shift.shiftDate, time).getTime();
      if (Number.isNaN(ms)) throw new Error(`"${time}" is not a break time (shift on ${shift.shiftDate})`);
      if (ms < shiftStartUtc(shift).getTime()) ms += 24 * MS_PER_HOUR;
      return ms < shiftEndUtc(shift).getTime() ? ms : null;
    };

    // Breaks inside each block, and the gaps between blocks
    const breaks: { startMs: number; minutes: number }[] = [];
    let blockEndMs = workStartMs;
    for (const i of chain) {
      const shift = sorted[i]!;
      const startMs = shiftStartUtc(shift).getTime();
      if (startMs > blockEndMs) breaks.push({ startMs: blockEndMs, minutes: realHoursBetween(blockEndMs, startMs, j) * 60 });
      blockEndMs = Math.max(blockEndMs, shiftEndUtc(shift).getTime());
      for (const taken of shift.mealBreaks!.taken) {
        if (!(taken.minutes >= 0)) throw new Error(`Break minutes must be 0 or more, got ${taken.minutes} on ${shift.shiftDate}`);
        const ms = momentOn(shift, taken.startTime);
        if (ms != null) breaks.push({ startMs: ms, minutes: taken.minutes });
      }
    }
    breaks.sort((a, b) => a.startMs - b.startMs);

    // The first proper meal break: long enough, and not before the award's
    // window opens (Hospitality 16.6 asks for a break "in accordance with
    // clause 16.2"). See sources.md.
    const windowOpensMs = addRealHours(workStartMs, rules.notBeforeHours, j);
    const longEnough = breaks.filter(b => b.minutes >= award.breaks.mealBreakMinMinutes - 1e-6);
    const mealBreak = longEnough.find(b => b.startMs >= windowOpensMs);

    // When the break was due: the rostered time where the award counts from it,
    // and never later than the award's own limit
    const agreedLater = chain.some(i => sorted[i]!.mealBreaks!.agreedLaterBreak === true);
    const limitHours = agreedLater && rules.afterHoursByAgreement != null ? rules.afterHoursByAgreement : rules.afterHours;
    let dueMs = addRealHours(workStartMs, limitHours, j);
    if (rules.fromRosteredTime) {
      for (const i of chain) {
        const time = sorted[i]!.mealBreaks!.rosteredStartTime;
        const rosteredMs = time == null ? null : momentOn(sorted[i]!, time);
        if (rosteredMs != null && rosteredMs >= windowOpensMs) dueMs = Math.min(dueMs, rosteredMs);
      }
    }
    const untilMs = mealBreak == null ? workEndMs : mealBreak.startMs;
    if (untilMs <= dueMs) return;

    const reason: MealBreakPenaltyReason = mealBreak != null ? "late"
      : longEnough.length > 0 ? "tooEarly"
      : breaks.length > 0 ? "tooShort"
      : "notTaken";
    const reasonText = { late: "Meal break given late", tooEarly: "The only meal break was too early in the shift to count",
      tooShort: `No meal break of ${award.breaks.mealBreakMinMinutes} minutes or more`, notTaken: "No meal break" }[reason];
    const declined = chain.some(i => sorted[i]!.mealBreaks!.offeredAndDeclined === true);

    // Each block pays its own part. A short gap between blocks is not a meal
    // break, so the extra runs through it and sits on the block after it.
    let fromMs = dueMs;
    for (const i of chain) {
      const target = results[i]!;
      const toMs = Math.min(untilMs, shiftEndUtc(target.shift).getTime());
      if (toMs <= fromMs) continue;
      payMealBreakExtra(i, fromMs, toMs);
      fromMs = toMs;
    }

    function payMealBreakExtra(i: number, startMs: number, endMs: number): void {
      const target = results[i]!;
      const date = target.shift.shiftDate;
      const minutes = Math.round(realHoursBetween(startMs, endMs, j) * 60);
      if (minutes <= 0) return;
      if (declined) {
        flags.push({
          kind: "mealBreakDeclined",
          date,
          minutes,
          detail: `The meal break was offered and declined on ${date}, so no extra is paid for the ${minutes}m after it was due`,
        });
        return;
      }

      // Percent of the plain rate. Time on higher duties uses that rate.
      const baseHourly = target.base.permanentHourlyCents;
      const higher = higherRates.get(i) ?? { hourly: baseHourly, window: null };
      const extraFor = (a: number, b: number): number => {
        const w = higher.window ?? { from: a, to: b };
        const higherHours = realHoursBetween(Math.max(a, w.from), Math.min(b, w.to), j);
        return (baseHourly * realHoursBetween(a, b, j) + (higher.hourly - baseHourly) * higherHours) * rules.extraPercent / 100;
      };
      const overtimeParts: MsWindow[] = target.ordinaryHours <= 1e-9
        ? [{ from: startMs, to: endMs }]
        : target.segments
          .filter(seg => (seg.bandId ?? "").startsWith("overtime-"))
          .map(seg => ({ from: Math.max(startMs, segmentStartMs(seg)), to: Math.min(endMs, segmentEndMs(seg, j)) }))
          .filter(w => w.to > w.from);
      const cents = roundCents(extraFor(startMs, endMs));
      const overtimeCents = roundCents(overtimeParts.reduce((sum, w) => sum + extraFor(w.from, w.to), 0));
      const toDate = new Date(endMs - 1).toISOString().slice(0, 10);
      const penalty: MealBreakPenalty = {
        reason,
        fromDate: new Date(startMs).toISOString().slice(0, 10),
        fromTime: new Date(startMs).toISOString().slice(11, 16),
        toDate,
        toTime: clockOf(endMs, utcFromDateTime(toDate, "00:00").getTime()),
        minutes,
        overtimeMinutes: Math.round(windowsHours(overtimeParts, j) * 60),
        percent: rules.extraPercent,
        cents,
        ordinaryCents: cents - overtimeCents,
        overtimeCents,
      };
      results[i] = { ...target, totalCents: target.totalCents + cents, mealBreakPenalty: penalty };
      flags.push({
        kind: "mealBreakPenalty",
        date,
        minutes,
        detail: `${reasonText} on ${date}: ${rules.extraPercent}% extra for ${minutes}m from ${penalty.fromTime} to ${penalty.toTime} (clause ${rules.ref.clause})`,
      });
    }
  }

  // Flags: long day used, day past its daily limit, week past the weekly limit.
  if (longDayDate != null && longDayRule != null) {
    flags.push({
      kind: "longDayUsed",
      date: longDayDate,
      detail: `${longDayDate} treated as the long day up to ${longDayRule.hours}h`,
    });
  }
  for (const [date, hours] of dailyTotalPaid.entries()) {
    const cap = dailyLimitFor(date);
    if (hours > cap) {
      flags.push({
        kind: "pastDailyLimit",
        date,
        detail: `${hours.toFixed(2)}h on ${date}, limit ${cap}h`,
      });
    }
  }
  if (weeklyOrdinary + [...dailyOvertime.values()].reduce((a, b) => a + b, 0) > weeklyLimit) {
    flags.push({
      kind: partTimeAgreedTrigger ? "pastAgreedHours" : "pastWeeklyLimit",
      detail: partTimeAgreedTrigger
        ? `Past ${weeklyLimit}h of agreed hours for this part-time employee`
        : `Past ${weeklyLimit}h of ordinary this week`,
    });
  }
  // Flag each date that was all overtime because it was past the days rule
  if (daysRule != null) {
    for (const date of distinctDates) {
      if (isAllOvertimeDay(date)) {
        flags.push({
          kind: "pastDaysPerWeek",
          date,
          detail: `${date} is day ${dayOrdinalByDate.get(date)} of the week, past ${daysRule.days} days (clause ${daysRule.clause})`,
        });
      }
    }
  }

  const ordinaryCentsTotal = results.reduce((sum, r) => sum + r.ordinaryCents - r.breakDeductionCents, 0);
  const overtimeCentsTotal = results.reduce((sum, r) => sum + r.overtimeCents, 0);

  // Allowances. Shift and person-tied allowances from inputs, plus overtime
  // meal allowances which depend on the overtime hours this engine assigned.
  const baseAllowanceLines = computeAllowances(input, sorted, shiftResults);
  const datedAllowanceTable = selectDated(award.allowances, input.payPeriodStart);
  const mealAllowanceLines = datedAllowanceTable != null
    ? computeOvertimeMealLines(input, award, datedAllowanceTable.value, results)
    : [];
  const flatLines = datedAllowanceTable != null
    ? computeFlatTimeLines(award, datedAllowanceTable.value, results, input.jurisdiction, regions)
    : [];
  const splitLines = datedAllowanceTable != null
    ? computeSplitShiftLines(award, datedAllowanceTable.value, results, input.employmentType, input.jurisdiction)
    : [];
  const allowances = [...baseAllowanceLines, ...mealAllowanceLines, ...flatLines, ...splitLines];
  const allowanceCentsTotal = allowances.reduce((sum, a) => sum + a.cents, 0);
  const grandTotalCents = results.reduce((sum, r) => sum + r.totalCents, 0) + allowanceCentsTotal;

  const superAllowanceCents = allowances.reduce((sum, line) => {
    const def = datedAllowanceTable == null ? null : findAllowance(datedAllowanceTable.value, line.id);
    return def?.countsForSuper === true ? sum + line.cents : sum;
  }, 0);
  // No award text settles super on the meal break extra. It is counted on
  // ordinary hours, like a penalty rate, which never underpays. See sources.md.
  const mealBreakPenaltyCentsTotal = results.reduce((sum, r) => sum + (r.mealBreakPenalty?.cents ?? 0), 0);
  const mealBreakOrdinaryCents = results.reduce((sum, r) => sum + (r.mealBreakPenalty?.ordinaryCents ?? 0), 0);
  const superBaseCents = ordinaryCentsTotal - recallTopUpOrdinaryCents + superAllowanceCents + mealBreakOrdinaryCents;
  const superCents = roundCents(superBaseCents * SUPER_PERCENT / 100);

  // Hours besides ordinary ones that fill a guarantee. Topped up minimum
  // engagement hours are paid ordinary time, so they do. So do a part timer's
  // agreed or guaranteed hours that were worked and paid as overtime (a 6th
  // day, say), so the same hour is never paid a second time. A full timer is
  // owed 38 ordinary hours, so their overtime never does.
  let topUpHoursCounted = results.reduce((sum, r) => sum + r.minimumEngagementHours, 0);
  if (input.employmentType === "partTime" && input.contractedWeeklyHours != null) {
    // Retail and Fast Food agree hours day by day, so a day never fills more
    // than its own agreed hours, however many shifts it has. What is left of
    // each day after its ordinary hours:
    const dayLeft = new Map<CalendarDate, number>();
    if (agreedShiftCapApplies) {
      for (const { shift } of results) {
        if (shift.agreedShiftHours != null) dayLeft.set(shift.shiftDate, Math.max(dayLeft.get(shift.shiftDate) ?? 0, shift.agreedShiftHours));
      }
      for (const { shift, ordinaryHours } of results) {
        const left = dayLeft.get(shift.shiftDate);
        if (left !== undefined) dayLeft.set(shift.shiftDate, Math.max(0, left - ordinaryHours));
      }
    }
    // Restaurant and Hospitality guarantee hours of work a week, on any day
    // but a rostered day off
    const take = (r: WeekShiftCost, wanted: number): number => {
      if (rdoApplies(r.shift)) return 0;
      const left = dayLeft.get(r.shift.shiftDate) ?? Infinity;
      const taken = Math.min(wanted, left);
      if (left !== Infinity) dayLeft.set(r.shift.shiftDate, left - taken);
      return taken;
    };
    topUpHoursCounted = results.reduce((sum, r) => sum + take(r, r.minimumEngagementHours), 0);
    let missing = Math.min(input.contractedWeeklyHours, fullTimeWeekly)
      - results.reduce((sum, r) => sum + r.ordinaryHours, 0) - topUpHoursCounted;
    for (const [i, r] of results.entries()) {
      if (missing <= 1e-9) break;
      // Without a day's agreed hours, nobody knows which overtime was agreed
      if (agreedShiftCapApplies && r.shift.agreedShiftHours == null) continue;
      // Extra time nobody rostered (before, after or in a break) never counts
      const outsideRoster = windowsHours(outsideRosterWindows(r.shift), input.jurisdiction);
      const rostered = Math.max(0, r.overtimeHours - outsideRoster - r.workedBreakOvertimeHours);
      const agreedOvertimeHours = take(r, Math.min(rostered, missing));
      results[i] = { ...r, agreedOvertimeHours };
      missing -= agreedOvertimeHours;
    }
  }

  let guaranteedHoursShortfall: WeekCostResult["guaranteedHoursShortfall"] = null;
  // Skipped only when the cycle really averages this person's hours (Retail
  // part time, for one, has no averaging, so a cycle passed for them changes nothing)
  const guaranteedHours = input.rosterCycle != null && averagingAllowed ? null
    : input.employmentType === "fullTime" ? fullTimeWeekly
    : input.employmentType === "partTime" && input.contractedWeeklyHours != null
      ? Math.min(input.contractedWeeklyHours, fullTimeWeekly)
      : null;
  if (guaranteedHours != null) {
    const covered = topUpHoursCounted + results.reduce((sum, r) => sum + r.ordinaryHours + r.agreedOvertimeHours, 0);
    const hours = Math.max(0, guaranteedHours - covered);
    if (hours > 1e-9) {
      const base = resolveBaseRate({
        awardCode: input.awardCode,
        classificationId: input.classificationId,
        payPeriodStart: input.payPeriodStart,
        shiftDate: input.payPeriodStart,
        dateOfBirth: input.dateOfBirth,
        startDate: input.startDate,
        employmentType: input.employmentType,
        apprentice: input.apprentice ?? null,
        servesAlcohol: input.servesAlcohol,
        tradeQualified: input.tradeQualified,
      });
      const cents = roundCents(base.permanentHourlyCents * hours);
      guaranteedHoursShortfall = { hours, cents, superCents: roundCents(cents * SUPER_PERCENT / 100) };
      flags.push({
        kind: "guaranteedHoursShortfall",
        detail: `Rostered ${covered.toFixed(2)} of ${guaranteedHours} guaranteed ordinary hours. The other ${hours.toFixed(2)}h are still paid as wages, leave or a public holiday`,
      });
    }
  }

  return {
    shifts: results,
    ordinaryHoursTotal: roundHours(results.reduce((sum, r) => sum + r.ordinaryHours, 0)),
    overtimeHoursTotal: roundHours(results.reduce((sum, r) => sum + r.overtimeHours, 0)),
    minimumEngagementHoursTotal: roundHours(results.reduce((sum, r) => sum + r.minimumEngagementHours, 0)),
    ordinaryCentsTotal,
    overtimeCentsTotal,
    allowanceCentsTotal,
    allowances,
    mealBreakPenaltyCentsTotal,
    grandTotalCents,
    superCents,
    guaranteedHoursShortfall,
    flags,
  };
}

// Shapes for modern award data. Every figure lives in a data file, never in engine code.
// Each award file is checked against its official Fair Work Commission PDF and pay guide,
// see sources.md for the URLs and the cross check record.

import type { EmploymentType, WeekdayKey } from "../types.ts";

export type AwardCode = "MA000004" | "MA000003" | "MA000119" | "MA000009";

// YYYY-MM-DD
export type CalendarDate = string;

// HH:MM on a 24 hour clock. "24:00" is allowed as the end of a band.
export type ClockTime = string;

// A percentage exactly as the award prints it, so 112.5 means 112.5 percent.
// Kept as written so every figure can be checked by eye against the award.
export type AwardPercent = number;

// Whole cents, never fractions of a dollar
export type Cents = number;

// Where a figure comes from: the clause, plus the variation that last set it when known
export interface ClauseRef {
  clause: string;
  variation?: string;
}

// A value that applies from a date onwards, until the next entry in the same list.
// Fair Work says a change applies from the first full pay period starting on or after
// effectiveFrom, so the engine picks an entry by the pay period start, not the shift date.
export interface Dated<T> {
  effectiveFrom: CalendarDate;
  // The variation order that made the change, for example PR813655
  variation: string;
  value: T;
}

// Rates are reviewed by Fair Work each year from 1 July. Dates on or after this are
// costed with the latest known rates and flagged as an estimate until new rates are loaded.
export interface BaseRateTable {
  classifications: ClassificationRate[];
  nextReviewDate: CalendarDate;
}

export interface Classification {
  id: string;
  // Short label for pick lists, sentence case
  label: string;
  // What the level covers, in plain words from the award
  description: string;
  // True if junior percentages apply to this level
  juniorRatesApply: boolean;
  // Hospitality junior office employees (clerical and front office) use their
  // own junior table (MA000009 18.4(b)). Missing means the main table.
  juniorTable?: "office";
}

export interface ClassificationRate {
  classificationId: string;
  // Full time weekly rate. Hourly is weekly divided by 38, rounded to the cent.
  weeklyCents: Cents;
  hourlyCents: Cents;
}

// "under16" covers every age below 16. Age 21 and over is adult.
export type JuniorAge = "under16" | 16 | 17 | 18 | 19 | 20;

// Service with this employer, only split for ages 18 to 20
export type JuniorService = "any" | "sixMonthsOrLess" | "moreThanSixMonths";

export interface JuniorPercent {
  age: JuniorAge;
  service: JuniorService;
  percent: AwardPercent;
}

export interface JuniorRules {
  ref: ClauseRef;
  adultAge: number;
  // One entry per phase. The award publishes several future phases at once.
  phases: Dated<JuniorPercent[]>[];
  // The junior office table, for classifications marked juniorTable "office"
  officePhases?: Dated<JuniorPercent[]>[];
  // How the pay guide gets a junior hourly rate. "weekly": junior weekly rate
  // (adult weekly x percent, rounded to weeklyRoundToCents), then divided by
  // 38. "hourly": adult hourly x percent, rounded to the cent (Hospitality).
  rounding: "weekly" | "hourly";
  // Restaurant 18.2(b) rounds the junior weekly rate to the nearest 10 cents.
  // 1 means to the cent.
  weeklyRoundToCents: 1 | 10;
  // Juniors paid the adult rate of their level: liquor service employees
  // (Restaurant and Hospitality 13.5) and trade qualified juniors (pay guide).
  adultRateWhen: { servesAlcohol: boolean; tradeQualified: boolean };
}

// Apprentice rates are a percentage of the standard weekly rate
export interface ApprenticeScheme {
  id: string;
  label: string;
  lengthYears: 2 | 3 | 4;
  // "before" means the apprenticeship began before 1 January 2014
  started: "before2014" | "from2014";
  // Null when the award does not split by year 12
  completedYear12: boolean | null;
  // Index 0 is the first year. Empty when the scheme is paid in stages.
  percentByYear: AwardPercent[];
  // Schemes paid in 6 month stages instead of years (Hospitality waiting,
  // Table 10). Index 0 is the first 6 months.
  sixMonthStages?: ApprenticeStage[];
  ref: ClauseRef;
}

// One 6 month stage: a percent of the standard weekly rate, or midway between
// the standard weekly rate and a classification's weekly rate or the stage before
export type ApprenticeStage =
  | { kind: "percent"; percent: AwardPercent }
  | { kind: "midwayToStandard"; from: { classificationId: string } | "previousStage" };

export interface AdultApprenticeRules {
  ref: ClauseRef;
  // First year adult apprentice: at least this percent of the standard weekly rate
  firstYearMinPercentOfStandard: AwardPercent;
  // Second year onwards: at least the lowest adult rate in the minimum rates table
  laterYearsMinIsLowestAdultRate: boolean;
  // A person already employed this long before starting keeps their old rate
  keepsPriorRateAfterMonths: Record<EmploymentType, number>;
}

export interface ApprenticeRules {
  // Apprentice rates are based on this classification's weekly rate
  standardClassificationId: string;
  schemes: ApprenticeScheme[];
  adult: AdultApprenticeRules;
}

// Days a rule covers. Public holidays are separate because they beat every weekday rule.
export type DaySelector =
  | { kind: "weekdays"; days: WeekdayKey[] }
  | { kind: "publicHoliday" };

// A penalty on ordinary hours worked inside a time band.
// The engine applies the public holiday band on a holiday, otherwise the highest
// matching weekday band, otherwise 100 percent (125 percent for casuals).
export interface PenaltyBand {
  id: string;
  label: string;
  on: DaySelector;
  from: ClockTime;
  to: ClockTime;
  permanentPercent: AwardPercent;
  // Casual figures already include the casual loading, as printed in the award
  casualPercent: AwardPercent;
  // Null means every classification
  classificationIds: string[] | null;
  ref: ClauseRef;
}

export type OvertimeTrigger =
  // Past the full time ordinary hours set out in ordinaryHours
  | { kind: "pastOrdinaryHours" }
  | { kind: "pastWeeklyHours"; hours: number; averaged: "rosterCycle" | "fourWeeks" | null }
  // longDayHours applies on up to longDaysPerWeek days, dailyHours on every other day
  | { kind: "pastDailyHours"; dailyHours: number; longDayHours: number | null; longDaysPerWeek: number | null }
  | { kind: "pastDaysPerWeek"; days: number; sixDaysIfNextWeekAtMost: number | null }
  | { kind: "pastAgreedHours" }
  | { kind: "outsideSpan" }
  | { kind: "outsideRosterConditions" }
  | { kind: "beforeRosteredStart" }
  | { kind: "afterRosteredFinish" }
  // Working through a planned unpaid break: hours past the shift's rostered
  // paid hours, up to the break time worked (see workedBreak in week-cost.ts)
  | { kind: "workedThroughBreak" }
  | { kind: "outsideOrdinaryHours" }
  // Hospitality full time (28.2(a)): past the day length of their agreed 15.1
  // arrangement, set on the staff record. defaultHours when not set, never
  // above maxHours (15.1(c)(ii)).
  | { kind: "pastArrangedDailyHours"; defaultHours: number; maxHours: number };

export interface OvertimeTier {
  // "saturday" tiers, when an award has them, replace the mondayToSaturday
  // tiers on a Saturday (Restaurant 175% then 200%, Hospitality 200%)
  on: "mondayToSaturday" | "saturday" | "sunday" | "publicHoliday";
  // Hours of overtime into the day this tier covers. toHour null means no end.
  fromHour: number;
  toHour: number | null;
  permanentPercent: AwardPercent;
  casualPercent: AwardPercent;
}

export interface OvertimeRules {
  ref: ClauseRef;
  triggers: Record<EmploymentType, { triggers: OvertimeTrigger[]; ref: ClauseRef }>;
  // Each day's overtime is counted on its own
  calculatedDaily: boolean;
  tiers: OvertimeTier[];
  // Sunday overtime not next to ordinary hours is paid for at least this many hours
  sundayMinimum: { hours: number; ref: ClauseRef } | null;
  // Restaurant 23.2(c): a shift starting less than this many hours after
  // overtime ended is all overtime
  restAfterOvertime?: { hours: number; ref: ClauseRef } | null;
  // Restaurant 23.1(d)(e), Hospitality 28.2(d) to (f): work on a rostered day
  // off is all overtime at this percent or more, paid for at least minimumHours
  rosteredDayOff?: {
    percent: AwardPercent;
    minimumHours: number;
    employmentTypes: EmploymentType[];
    ref: ClauseRef;
  } | null;
}

export interface OrdinaryHoursRules {
  ref: ClauseRef;
  fullTimeWeeklyHours: number;
  maxDailyHours: number;
  // A longer day allowed this many times a week, or null
  longDay: { hours: number; perWeek: number; ref: ClauseRef } | null;
  maxDaysPerWeek: { days: number; sixDaysIfOtherWeekAtMost: number | null; ref: ClauseRef } | null;
  maxConsecutiveDays: { days: number; ref: ClauseRef } | null;
  consecutiveDaysOff: { perWeek: number; perTwoWeeks: number; ref: ClauseRef } | null;
  maxRosterCycleWeeks: number;
  continuousExceptBreaks: boolean;
  // Restaurant 15.1(g) with 23.1(a) and 10.13(b)(ii), Hospitality 15.1(c)(v)
  // and 15.2(e): work more than this many hours after the day's first start
  // is outside the spread of hours, so overtime
  maxSpread?: { hours: number; employmentTypes: EmploymentType[]; ref: ClauseRef } | null;
}

export interface SpanOfHours {
  from: ClockTime;
  to: ClockTime;
}

export type SpanExceptionId = "newsagency" | "videoShop" | "lateTrading";

export interface SpanException {
  id: SpanExceptionId;
  label: string;
  // Replaces the start of the span on every day
  earliestStart: ClockTime | null;
  // Replaces the end of the span on every day
  latestFinish: ClockTime | null;
  // For lateTrading: applies when the store trades past these times. Engine reads opening hours.
  tradingPast: { mondayToFriday: ClockTime; saturdayAndSunday: ClockTime } | null;
  ref: ClauseRef;
}

export interface SpanRules {
  ref: ClauseRef;
  days: Record<WeekdayKey, SpanOfHours>;
  exceptions: SpanException[];
}

export interface MinimumEngagement {
  hours: number;
  consecutive: boolean;
  // "shift" tops up each shift on its own. "day" tops up a short day as a
  // whole (Restaurant and Hospitality full time 6 and part time 3 hours, a
  // rostering limit costed as a minimum, see sources.md research Q7).
  per?: "shift" | "day";
  ref: ClauseRef;
}

export interface SchoolStudentMinimum {
  hours: number;
  // Engaged only within this window on a school day
  window: SpanOfHours;
  requiresParentApproval: boolean;
  requiresLongerShiftNotPossible: boolean;
  ref: ClauseRef;
}

export interface MinimumEngagementRules {
  byType: Record<EmploymentType, MinimumEngagement | null>;
  // Casual full time secondary school students only
  schoolStudent: SchoolStudentMinimum | null;
  // Paid at least this many hours for working on a public holiday
  // (Restaurant 24.4, Hospitality 29.4)
  publicHoliday?: { byType: Record<EmploymentType, number>; ref: ClauseRef } | null;
}

// One row of a break table. Bounds say whether the edge hour is included, because
// the two awards draw the lines differently (Retail: 4 or more but no more than 5).
export interface BreakBand {
  minHours: number;
  minInclusive: boolean;
  maxHours: number | null;
  maxInclusive: boolean;
  paidRestBreaks: number;
  unpaidMealBreaks: number;
  // Fast Food 9 hours or more depends on how many meal breaks are given
  onlyIfMealBreaksGiven: number | null;
}

export interface BreakRules {
  ref: ClauseRef;
  restBreakMinutes: number;
  mealBreakMinMinutes: number;
  mealBreakMaxMinutes: number;
  bands: BreakBand[];
  noBreakInFirstOrLastHour: boolean;
  maxHoursWithoutMealBreak: number;
  // Restaurant 16.5 and 16.6, Hospitality 16.5 and 16.6: extra percent of the
  // ordinary rate once the break is late. Not costed on the roster (a planned
  // shift has its break), only when a shift says which breaks were taken.
  lateMealBreakPenalty: LateMealBreakPenalty | null;
}

export interface LateMealBreakPenalty {
  // Percent of the plain hourly rate, without casual loading, added on top
  extraPercent: number;
  // Elapsed hours from the start of work until the extra begins
  afterHours: number;
  // Restaurant 16.4: the limit when the break was agreed to be later that day
  afterHoursByAgreement: number | null;
  // Restaurant 16.5: with a rostered (or agreed) break time, the extra begins then
  fromRosteredTime: boolean;
  // A break only counts as the meal break after this many hours of work (Table 2)
  notBeforeHours: number;
  // Hospitality: only for a shift of more than this many hours worked
  onlyShiftsOverHours: number | null;
  ref: ClauseRef;
}

export interface RestBetweenShifts {
  ref: ClauseRef;
  minHours: number;
  // By agreement the minimum can be this instead
  agreedMinHours: number | null;
  // Hours worked before the break is complete are paid at this percent of the minimum hourly rate
  breachPercent: AwardPercent;
}

export interface ShiftworkRate {
  // mondayToFriday runs from midnight Sunday to midnight Friday
  on: "mondayToFriday" | "saturday" | "sunday" | "publicHoliday";
  permanentPercent: AwardPercent;
  casualPercent: AwardPercent;
}

export interface BakingRate {
  id: string;
  // The rate depends on when the shift begins
  startFrom: ClockTime;
  startBefore: ClockTime;
  permanentPercent: AwardPercent;
  casualPercent: AwardPercent;
}

// Only for people employed as shiftworkers, flagged on the staff record
export interface ShiftworkRules {
  ref: ClauseRef;
  // A shift starting at or after startFrom and before startBefore the next day
  standardShift: { startFrom: ClockTime; startBeforeNextDay: ClockTime };
  bakingShift: { startFrom: ClockTime; startBefore: ClockTime };
  // A shift that starts and finishes on one day inside the span is not shiftwork
  sameDayInsideSpanExcluded: boolean;
  rates: ShiftworkRate[];
  ratesRef: ClauseRef;
  bakingRates: BakingRate[];
  // Baking rates replace shiftwork and overtime rates up to these hours
  bakingCoversUpTo: { weeklyHours: number; dailyHours: number };
  bakingRef: ClauseRef;
  // A shift that begins on a public holiday is a public holiday shift for all its hours
  publicHolidayByStartDay: boolean;
  publicHolidayRef: ClauseRef;
  breaksArePaid: boolean;
  breaksRef: ClauseRef;
}

export type AllowanceUnit =
  | "perWeek" | "perShift" | "perHour" | "perKm" | "perEvent" | "reimbursement"
  // Flat amount for each hour or part of an hour worked in a band
  | "perHourOrPart";

// shift: tied to what happens on a shift. person: tied to who the person is or where they work.
export type AllowanceKind = "shift" | "person";

export interface Allowance {
  id: string;
  label: string;
  kind: AllowanceKind;
  unit: AllowanceUnit;
  // Null for reimbursements, which Eebra cannot know
  amountCents: Cents | null;
  // Null means every employment type
  employmentTypes: EmploymentType[] | null;
  // True when super is paid on it: allowances for a skill, a duty or working
  // conditions are ordinary time earnings. Expense allowances (laundry, car,
  // meals, travel) are not (SGR 2009/2, qualifying earnings from 1 July 2026).
  countsForSuper: boolean;
  // When it is payable, in plain words close to the award
  when: string;
  // Per shift amounts that stop at a weekly maximum
  weeklyCapCents?: Cents;
  // A person amount paid once for each day worked, however many shifts
  perDay?: boolean;
  ref: ClauseRef;
}

// The overtime meal triggers are structured so the engine can apply them
export interface OvertimeMealRules {
  allowanceId: string;
  // Null when the award has one meal amount only
  extraAllowanceId: string | null;
  // Overtime past the usual finish must be more than this many hours
  overtimeMoreThanHours: number;
  // Paid only when notice of the overtime was less than this
  noticeLessThanHours: number;
  // Second amount when the overtime is more than this many hours
  extraWhenOvertimeMoreThanHours: number | null;
  ref: ClauseRef;
}

export interface AllowanceTable {
  allowances: Allowance[];
  overtimeMeal: OvertimeMealRules;
}

// A flat amount per hour or part of an hour of ordinary time inside a band,
// Monday to Friday only (Restaurant 24.2, Hospitality 29.2). The amount sits
// in the dated allowance table under allowanceId. Not paid on overtime, on a
// public holiday, or at the weekend. Counted per shift and band: the time
// worked in the band, any part hour rounded up to one more unit (FWO K600139
// and K600027).
export interface FlatTimeAmount {
  allowanceId: string;
  days: WeekdayKey[];
  from: ClockTime;
  to: ClockTime;
  ref: ClauseRef;
}

// Split shift allowance for full and part time staff with a broken day.
// perGap (Hospitality 26.14): once a day, by the longest gap between work
// periods. perWorkPeriod (Restaurant 21.3): once for each work period of at
// least minPeriodHours.
export type SplitShiftRules =
  | { kind: "perGap"; bands: { gapFromHours: number; gapToHours: number | null; allowanceId: string }[]; ref: ClauseRef }
  | { kind: "perWorkPeriod"; minPeriodHours: number; allowanceId: string; ref: ClauseRef };

export interface HigherDutiesRules {
  ref: ClauseRef;
  // More than this many hours of higher duties pays the higher rate for the whole day or shift
  wholeShiftAfterHours: number;
  // True when exactly that many hours already counts (Restaurant 18.8 and
  // Hospitality 22.1: "2 or more hours")
  inclusive?: boolean;
}

export interface RecallRules {
  ref: ClauseRef;
  // Paid the greater of home to home time or this many hours
  minimumHours: number;
}

export interface AwardSource {
  awardTextUrl: string;
  awardPdfUrl: string;
  payGuideUrl: string;
  // As printed on the consolidated award
  amendmentsUpTo: CalendarDate;
  latestVariation: string;
  payGuidePublished: CalendarDate;
}

export interface AwardData {
  code: AwardCode;
  name: string;
  source: AwardSource;
  classifications: Classification[];
  // Flat late night amounts, empty for awards without them
  flatTimeAmounts?: FlatTimeAmount[];
  splitShift?: SplitShiftRules | null;
  // The classification whose hourly rate is the award's "standard rate"
  standardRateClassificationId: string;
  baseRates: Dated<BaseRateTable>[];
  casualLoading: { percent: AwardPercent; ref: ClauseRef };
  junior: JuniorRules;
  apprentices: ApprenticeRules | null;
  ordinaryHours: OrdinaryHoursRules;
  spanOfHours: SpanRules | null;
  penalties: PenaltyBand[];
  overtime: OvertimeRules;
  minimumEngagement: MinimumEngagementRules;
  breaks: BreakRules;
  restBetweenShifts: RestBetweenShifts | null;
  shiftwork: ShiftworkRules | null;
  allowances: Dated<AllowanceTable>[];
  higherDuties: HigherDutiesRules | null;
  recall: RecallRules | null;
  publicHolidaysRef: ClauseRef;
  // Restaurant 24.4(f)(g), Hospitality 29.4(f)(g): full and part timers who
  // work 25 December on a Saturday or Sunday that is not a public holiday get
  // the higher of 125% and the weekend rate (always the weekend rate in these
  // awards) plus a substitute day off, so only a flag is raised
  christmasOnWeekend?: { employmentTypes: EmploymentType[]; ref: ClauseRef } | null;
}

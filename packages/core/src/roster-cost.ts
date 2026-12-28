// Turns a store's roster week into wage engine inputs, one person at a time,
// and adds the results up by shift, person, day and week. Pure, so it runs in
// the browser on the roster page. It never changes wage maths: that lives in
// awards/week-cost.ts. This file only decides what to hand the engine.
//
// Part time agreed hours (agreed 17 Dec 2026, see the end of awards/sources.md):
// a part timer's standing shift on a weekday is their agreed hours that day,
// and a day without one is 0 agreed hours. A shift ticked "extra hours agreed
// in writing" takes its own paid hours as agreed. The weekly agreed figure is
// the week's agreed day hours added up, so a part timer with no standing
// shifts has every hour costed as overtime.
//
// That reading is for Retail and Fast Food only, where hours past the agreed
// hours are overtime. Restaurant and Hospitality part timers may be rostered
// past their guaranteed hours at ordinary rates, so there the standing shifts
// are only a weekly paid floor and the "extra hours agreed in writing" tick is
// never offered (push 3B, see sources.md).
//
// Absences (sick calls, push 5 step 3, research 20 Dec 2026 in sources.md "Personal leave"): a shift the
// person didn't work is left out of the engine, so it adds no hours, overtime, rest breach or 6th day.
// A full or part timer on paid leave is paid their base rate (no casual loading, penalties, allowances or
// overtime) for the hours of that shift that would have been ordinary hours (Fair Work Act s.99, s.16),
// found by costing the week once as rostered. A part timer's agreed hours count even where working them is overtime. Minimum engagement top ups are not paid on leave. Super is
// paid on it. Casuals, no shows and unpaid leave cost nothing. The guaranteed hours check uses the week as
// rostered, so an absent day is never paid a second time as "guaranteed hours not rostered".
// A full or part timer away sick or caring on a whole day public holiday is paid holiday pay for it, at the
// same base rate, even with no leave left (s.98(1), s.116). The Act pays that only on a day they would
// normally work; Eebra can't tell, so it is costed as paid, which never understates.

import type { AwardCode, AwardData, CalendarDate, SpanExceptionId } from "./awards/award-types.ts";
import { AWARDS, resolveBaseRate, type BaseRateResult } from "./awards/base-rate.ts";
import { realHoursBetween, rosteredHoursBetween } from "./awards/daylight-saving.ts";
import { holidaysOn, type Jurisdiction } from "./awards/public-holidays.ts";
import {
  costWeek,
  SUPER_PERCENT,
  type MealBreaksInput,
  type WeekCostInput,
  type WeekCostResult,
  type WeekFlag,
  type WeekShiftInput,
} from "./awards/week-cost.ts";
import { localMomentIn, type StoreTimeZone } from "./kiosk.ts";
import { isWorkedShift, type AbsenceReason } from "./shift-absence.ts";
import { addDays, isoWeekday, isWithinWeek, weekStartFor } from "./roster-week.ts";
import { isSchoolDay } from "./school-terms.ts";
import { measureShift } from "./shift-math.ts";
import {
  apprenticeStageOn,
  apprenticeYearOn,
  classificationForStore,
  isAdultApprentice,
  isDayOffOn,
  PAY_ARRANGEMENT_LABELS,
  type StaffClassification,
  type StaffWageExtras,
} from "./staff-wage-settings.ts";
import { includeRegionsFor, laundryArrangementFor, type StoreWageSettings } from "./store-wage-settings.ts";
import type { EmploymentType, OpeningHours, StandingShifts, WeekdayKey } from "./types.ts";

export interface RosterCostStore extends StoreWageSettings {
  weekStartDay: number;
  openingHours: OpeningHours | null;
}

export interface RosterCostPerson extends StaffWageExtras {
  staffId: string;
  dateOfBirth: string;
  employmentType: EmploymentType | null;
  classification: StaffClassification | null;
  startDate: string | null;
  standingShifts: StandingShifts;
}

export interface RosterCostShift {
  staffId: string;
  date: CalendarDate;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  // Part time only: the hours past this day's agreed shift were agreed in writing before the shift ended
  extraHoursAgreed?: boolean;
  // The person did not have school that day, so the 1.5 hour school student minimum does not apply
  noSchoolToday?: boolean;
  // The shift falls on the person's rostered day off (from their dayOffPattern), but they agreed to move
  // that day off, so it is costed as a normal day
  dayOffMoved?: boolean;
  // They didn't work it. paidLeave: a full or part timer is paid leave for it (casuals never are).
  absence?: { reason: AbsenceReason; paidLeave: boolean } | null;
  // Only when the times above are clocked times: the roster's start and finish for that shift, so awards that pay
  // work before the rostered start or after the rostered finish as overtime can (see clock-pay.ts)
  rosteredStartTime?: string;
  rosteredEndTime?: string;
  // With extraHoursAgreed on a clocked shift: the paid minutes agreed in writing (the rostered shift's), so clocked
  // time past them is still overtime. A roster shift leaves it out and its own paid minutes are the agreement.
  agreedPaidMinutes?: number;
  // Clocked shifts only: the minutes really worked less unpaid breaks, from the real moments
  clockedPaidMinutes?: number;
  // Only when the times above are clocked times: the breaks really taken, so Restaurant and Hospitality stores can
  // cost the extra for a late or missed meal break. Missing on every roster shift.
  mealBreaks?: MealBreaksInput | null;
  // Only when the times above are clocked times and part of the roster's unpaid break was worked: how much, and the
  // shift's paid and unpaid minutes on the roster
  // confirmed: a manager answered that they had no meal break. Otherwise all anyone knows is that none was clocked.
  workedBreak?: { minutes: number; plannedMinutes: number; rosteredPaidMinutes: number; confirmed: boolean };
}

export interface RosterCostInput {
  store: RosterCostStore;
  weekStart: CalendarDate;
  people: RosterCostPerson[];
  // Every shift from three weeks before weekStart to the end of the week after it. Earlier weeks
  // feed the rest check, the 6th day rule and roster cycles; the week after feeds the 6th day rule.
  shifts: RosterCostShift[];
  // Paid minutes of each shift template, for part timers' agreed hours
  templatePaidMinutes: ReadonlyMap<string, number>;
}

export type PersonCost =
  // weekOnlyCents: the part of totalCents no single shift earned (weekly allowances, guaranteed hours not rostered)
  | { staffId: string; status: "costed"; result: WeekCostResult; totalCents: number; superCents: number; weekOnlyCents: number }
  // Something the engine needs is not set, listed in plain words
  | { staffId: string; status: "missing"; missing: string[] }
  // Paid in a way Eebra does not cost (an annualised wage, say), with the reason in plain words
  | { staffId: string; status: "notCosted"; reason: string }
  | { staffId: string; status: "failed"; message: string };

// Something about a person's week the manager should know, in plain words.
// Date is null for a note about the whole week.
export interface RosterNotice {
  staffId: string;
  date: CalendarDate | null;
  kind: WeekFlag["kind"];
  text: string;
}

export interface ShiftCost {
  totalCents: number;
  // Set amounts this shift earned on top, not in totalCents: evening and night money, an overtime meal, first aid paid by the shift
  addedCents: number;
  ordinaryHours: number;
  overtimeHours: number;
}

// What a shift someone didn't work costs. paid false: nothing (a casual, a no show, or unpaid leave).
export interface AbsenceCost {
  paid: boolean;
  // Paid as public holiday pay, not from their leave
  publicHoliday: boolean;
  // Why it costs nothing, for the label: casual, or not paid leave
  unpaidBecause: "casual" | "unpaidLeave" | null;
  // The ordinary hours they would have worked, paid at their base rate when paid
  leaveHours: number;
  leaveCents: number;
  superCents: number;
}

export interface RosterCost {
  people: PersonCost[];
  // Keyed `${date}|${staffId}`. Worked shifts only.
  shifts: Map<string, ShiftCost>;
  // Keyed `${date}|${staffId}`. Shifts this week someone didn't work, for people who could be costed.
  absences: Map<string, AbsenceCost>;
  // What each day's shifts and leave cost, by the day a shift started, for people who could be costed. With each
  // person's weekOnlyCents these add up to weekCents.
  dayCents: Map<CalendarDate, number>;
  // Wages for everyone costed: shifts, allowances and guaranteed hours not rostered. Super is separate.
  weekCents: number;
  superCents: number;
  // How many people with shifts this week could not be costed
  uncostedCount: number;
  // In date order, week notes last
  notices: RosterNotice[];
}

// Which tick boxes a roster shift offers. A box already ticked always shows, so it can be unticked.
export interface ShiftTickOffers {
  // Part time, longer than this day's agreed shift: the minutes agreed that day and paid on this shift
  extraHours: { agreedMinutes: number; paidMinutes: number } | null;
  // Retail casual school student, a short shift inside the after school window on a school day,
  // costed with the shorter school day minimum
  schoolDay: { schoolMinimumHours: number; usualMinimumHours: number } | null;
  // Restaurant and Hospitality full and part time: the shift falls on their rostered day off (from the staff
  // record). It costs this rate unless the day off was moved.
  rosteredDayOff: { percent: number; minimumHours: number } | null;
}

function awardFor(awardCode: AwardCode | null): AwardData | undefined {
  return AWARDS.find((candidate) => candidate.code === awardCode);
}

// Retail and Fast Food: a part timer's hours past their agreed hours are overtime unless agreed
// in writing, so their standing shifts are the agreed hours. Restaurant and Hospitality: hours past
// the guaranteed hours are ordinary, so standing shifts are only a weekly floor.
export function partTimeAgreedHoursCapOvertime(awardCode: AwardCode | null): boolean {
  return awardFor(awardCode)?.overtime.triggers.partTime.triggers.some((trigger) => trigger.kind === "pastAgreedHours") ?? false;
}

// Paid minutes really worked: an hour less than the clock says for a shift across the clocks going forward, an hour more
// when they go back. With no state set there is nothing to tell which nights those are.
export function realPaidMinutes(shift: RosterCostShift, jurisdiction: Jurisdiction | null): number {
  return shift.clockedPaidMinutes ?? paidMinutesBy(rosteredHoursBetween, shift, jurisdiction);
}

// The paid minutes the wage engine counts for a shift. It only sees clock readings, so for one that starts or finishes
// inside the hour that happens twice it takes the middle. Anything the engine compares with its own hours has to be
// measured this way, or the difference would be read as overtime (or hide some).
function engineMinutes(shift: RosterCostShift, jurisdiction: Jurisdiction | null): number {
  return paidMinutesBy(realHoursBetween, shift, jurisdiction);
}

function paidMinutesBy(measure: typeof realHoursBetween, shift: RosterCostShift, jurisdiction: Jurisdiction | null): number {
  const span = measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes);
  if (jurisdiction === null) return span.paidMinutes;
  const day = Date.parse(`${shift.date}T00:00:00Z`);
  const gross = Math.round(measure(day + span.startMinute * 60000, day + span.endMinute * 60000, jurisdiction) * 60);
  return Math.max(0, gross - shift.unpaidBreakMinutes);
}

export function shiftTickOffers(
  store: RosterCostStore,
  person: RosterCostPerson,
  shift: RosterCostShift,
  templatePaidMinutes: ReadonlyMap<string, number>,
): ShiftTickOffers {
  const offers: ShiftTickOffers = { extraHours: null, schoolDay: null, rosteredDayOff: null };
  const span = measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes);
  const award = awardFor(store.awardCode);

  if (person.employmentType === "partTime" && partTimeAgreedHoursCapOvertime(store.awardCode)) {
    const templateId = person.standingShifts[String(isoWeekday(shift.date)) as WeekdayKey];
    const agreedMinutes = templateId ? (templatePaidMinutes.get(templateId) ?? 0) : 0;
    const paidMinutes = realPaidMinutes(shift, store.jurisdiction);
    if (paidMinutes > agreedMinutes || shift.extraHoursAgreed) {
      offers.extraHours = { agreedMinutes, paidMinutes };
    }
  }

  const dayOffRule = award?.overtime.rosteredDayOff;
  if (
    dayOffRule &&
    person.employmentType !== null &&
    dayOffRule.employmentTypes.includes(person.employmentType) &&
    isDayOffOn(person.dayOffPattern, shift.date)
  ) {
    offers.rosteredDayOff = { percent: dayOffRule.percent, minimumHours: dayOffRule.minimumHours };
  }

  const school = award?.minimumEngagement.schoolStudent;
  const usual = award?.minimumEngagement.byType.casual;
  if (
    school &&
    usual &&
    store.jurisdiction !== null &&
    person.employmentType === "casual" &&
    person.isFullTimeSchoolStudent &&
    !span.crossesMidnight &&
    shift.startTime >= school.window.from &&
    shift.endTime <= school.window.to &&
    span.paidMinutes < usual.hours * 60
  ) {
    const regions = includeRegionsFor(store.jurisdiction, store.holidayRegion);
    if (shift.noSchoolToday || isSchoolDay(shift.date, store.jurisdiction, regions) === true) {
      offers.schoolDay = { schoolMinimumHours: school.hours, usualMinimumHours: usual.hours };
    }
  }
  return offers;
}

export function shiftKey(date: CalendarDate, staffId: string): string {
  return `${date}|${staffId}`;
}

function hours(minutes: number): number {
  return Math.round((minutes / 60) * 1e6) / 1e6;
}

// Retail 15.2(c): a store trading past 9pm on a weekday or 6pm on a weekend has ordinary hours until 11pm
function tradesLate(openingHours: OpeningHours | null, weekdayPast: string, weekendPast: string): boolean {
  if (!openingHours) return false;
  return (Object.entries(openingHours) as [WeekdayKey, OpeningHours[WeekdayKey]][]).some(([dayKey, day]) => {
    if (!day) return false;
    const weekend = dayKey === "6" || dayKey === "7";
    return day.close > (weekend ? weekendPast : weekdayPast);
  });
}

function spanExceptionsFor(store: RosterCostStore, awardCode: AwardCode): SpanExceptionId[] {
  const award = AWARDS.find((candidate) => candidate.code === awardCode);
  const exceptions: SpanExceptionId[] = [];
  if (store.spanException) exceptions.push(store.spanException);
  const late = award?.spanOfHours?.exceptions.find((exception) => exception.id === "lateTrading");
  if (late?.tradingPast && tradesLate(store.openingHours, late.tradingPast.mondayToFriday, late.tradingPast.saturdayAndSunday)) {
    exceptions.push("lateTrading");
  }
  return exceptions;
}

// Real minutes to compare with a shift's own, moved by however far the engine's count of that shift is from the real one
function inEngineMinutes(real: number, shift: RosterCostShift, jurisdiction: Jurisdiction | null): number {
  return Math.max(0, real + engineMinutes(shift, jurisdiction) - realPaidMinutes(shift, jurisdiction));
}

// A shift on the person's rostered day off is costed as one, unless the roster says the day off was moved
function toEngineShift(shift: RosterCostShift, person: RosterCostPerson, jurisdiction: Jurisdiction | null): WeekShiftInput {
  const onDayOff = isDayOffOn(person.dayOffPattern, shift.date) && shift.dayOffMoved !== true;
  return {
    shiftDate: shift.date,
    startTime: shift.startTime,
    endTime: shift.endTime,
    unpaidBreakMinutes: shift.unpaidBreakMinutes,
    ...(onDayOff ? { rosteredDayOff: true } : {}),
    ...(shift.rosteredStartTime !== undefined && shift.rosteredEndTime !== undefined
      ? { rosteredStartTime: shift.rosteredStartTime, rosteredEndTime: shift.rosteredEndTime }
      : {}),
    ...(shift.mealBreaks ? { mealBreaks: shift.mealBreaks } : {}),
    ...(shift.workedBreak
      ? { workedBreak: { rosteredPaidHours: inEngineMinutes(shift.workedBreak.rosteredPaidMinutes, shift, jurisdiction) / 60, hours: shift.workedBreak.minutes / 60 } }
      : {}),
  };
}

function knownDays(shifts: RosterCostShift[]): number | undefined {
  const days = new Set(shifts.map((shift) => shift.date)).size;
  return days > 0 ? days : undefined;
}

interface PersonWeekContext {
  store: RosterCostStore & { awardCode: AwardCode; jurisdiction: Jurisdiction };
  person: RosterCostPerson;
  classificationId: string;
  employmentType: EmploymentType;
  regions: ReadonlySet<string>;
  spanExceptions: SpanExceptionId[];
  templatePaidMinutes: ReadonlyMap<string, number>;
  personShifts: RosterCostShift[];
}

// The agreed hours on one day for a part timer: the standing shift's paid hours, or 0
function agreedDayMinutes(context: PersonWeekContext, date: CalendarDate): number {
  const templateId = context.person.standingShifts[String(isoWeekday(date)) as WeekdayKey];
  if (!templateId) return 0;
  // A standing shift pointing at a deleted template counts as no agreed hours
  return context.templatePaidMinutes.get(templateId) ?? 0;
}

// The apprentice details the engine takes for a week, or null when they aren't one then
export function apprenticeFor(person: RosterCostPerson, awardCode: AwardCode, weekStart: CalendarDate): NonNullable<WeekCostInput["apprentice"]> | null {
  const award = awardFor(awardCode);
  if (!person.apprentice || !award?.apprentices) return null;
  const scheme = award.apprentices.schemes.find((candidate) => candidate.id === person.apprentice?.schemeId);
  const stage = scheme?.sixMonthStages != null ? apprenticeStageOn(person.apprentice.startDate, weekStart) : null;
  const year = stage != null ? Math.ceil(stage / 2) : apprenticeYearOn(person.apprentice.startDate, weekStart);
  // Before it starts or after its last year, they are paid as their own classification
  if (!scheme || person.apprentice.startDate > weekStart || year > scheme.lengthYears) return null;
  return {
    schemeId: scheme.id,
    year,
    ...(stage != null ? { stage } : {}),
    adultApprentice: isAdultApprentice(person.dateOfBirth, person.apprentice.startDate),
    keepsPriorRate: person.apprentice.keepsPriorRate,
  };
}

// The person's plain hourly rate on a day: no casual loading, penalties or overtime. For words that name one small
// amount without costing the week. Null when they can't be costed.
export function plainHourlyCents(store: Pick<RosterCostStore, "awardCode" | "weekStartDay">, person: RosterCostPerson, date: CalendarDate): number | null {
  return baseRateOn(store, person, date)?.permanentHourlyCents ?? null;
}

// The same, with the casual rate beside it. `tablesFrom` prices the day from another week's award tables, to tell a
// change in the person from a yearly rise.
export function baseRateOn(
  store: Pick<RosterCostStore, "awardCode" | "weekStartDay">,
  person: RosterCostPerson,
  date: CalendarDate,
  tablesFrom?: CalendarDate,
): BaseRateResult | null {
  const { awardCode } = store;
  const classification = classificationForStore(person.classification, awardCode);
  if (awardCode === null || classification === null || person.employmentType === null) return null;
  if (person.employmentType === "fullTime" && person.payArrangement !== null) return null;
  const weekStart = weekStartFor(date, store.weekStartDay);
  try {
    return resolveBaseRate({
      awardCode,
      classificationId: classification.levelId,
      payPeriodStart: tablesFrom ?? weekStart,
      shiftDate: date,
      dateOfBirth: person.dateOfBirth,
      startDate: person.startDate,
      employmentType: person.employmentType,
      apprentice: apprenticeFor(person, awardCode, weekStart),
      servesAlcohol: person.servesAlcohol,
      tradeQualified: person.tradeQualified,
    });
  } catch {
    // Something saved that the award has no rate for: the week's own cost says so
    return null;
  }
}

function engineInputFor(context: PersonWeekContext, weekStart: CalendarDate, ordinaryHoursEarlierInCycle: number | null): WeekCostInput {
  const { person, store } = context;
  const inWeek = (shift: RosterCostShift) => isWithinWeek(shift.date, weekStart);
  const weekShifts = context.personShifts.filter(inWeek);
  const previousWeekShifts = context.personShifts.filter((shift) => isWithinWeek(shift.date, addDays(weekStart, -7)));
  const nextWeekShifts = context.personShifts.filter((shift) => isWithinWeek(shift.date, addDays(weekStart, 7)));
  const partTime = context.employmentType === "partTime";
  // Only where hours past the agreed hours are overtime do the day's agreed hours cap a shift
  const agreedHoursCap = partTime && partTimeAgreedHoursCapOvertime(store.awardCode);
  const casual = context.employmentType === "casual";
  const schoolStudent = casual && person.isFullTimeSchoolStudent;

  let weeklyAgreedMinutes = 0;
  if (partTime) {
    for (let offset = 0; offset < 7; offset++) weeklyAgreedMinutes += agreedDayMinutes(context, addDays(weekStart, offset));
  }

  // A day's agreed minutes: the standing shift, or more when a shift that day has extra hours agreed in writing.
  // A roster has one shift a person a day; clocked times can have two, and they share the day's agreed minutes in
  // time order so the same agreed hours are never counted twice.
  const dayPool = new Map<CalendarDate, number>();
  if (agreedHoursCap) {
    for (const shift of weekShifts) {
      const dayAgreed = agreedDayMinutes(context, shift.date);
      let pool = dayPool.get(shift.date) ?? dayAgreed;
      if (shift.extraHoursAgreed) {
        const agreedInWriting = inEngineMinutes(shift.agreedPaidMinutes ?? realPaidMinutes(shift, store.jurisdiction), shift, store.jurisdiction);
        pool = Math.max(pool, agreedInWriting);
      }
      dayPool.set(shift.date, pool);
    }
    for (const [date, pool] of dayPool) weeklyAgreedMinutes += Math.max(0, pool - agreedDayMinutes(context, date));
  }
  const inTimeOrder = [...weekShifts].sort((left, right) => left.date.localeCompare(right.date) || left.startTime.localeCompare(right.startTime));
  const agreedLeft = new Map(dayPool);
  const agreedFor = new Map<RosterCostShift, number>();
  for (const shift of inTimeOrder) {
    const left = agreedLeft.get(shift.date) ?? 0;
    agreedFor.set(shift, left);
    agreedLeft.set(shift.date, Math.max(0, left - engineMinutes(shift, store.jurisdiction)));
  }

  const shifts: WeekShiftInput[] = weekShifts.map((shift) => {
    const engineShift = toEngineShift(shift, person, store.jurisdiction);
    if (agreedHoursCap) engineShift.agreedShiftHours = hours(agreedFor.get(shift) ?? 0);
    if (schoolStudent) {
      const schoolDay = shift.noSchoolToday ? false : isSchoolDay(shift.date, store.jurisdiction, context.regions);
      if (schoolDay !== null) engineShift.onSchoolDay = schoolDay;
    }
    return engineShift;
  });

  return {
    awardCode: store.awardCode,
    classificationId: context.classificationId,
    payPeriodStart: weekStart,
    dateOfBirth: person.dateOfBirth,
    startDate: person.startDate,
    employmentType: context.employmentType,
    jurisdiction: store.jurisdiction,
    includeRegions: context.regions,
    shifts,
    previousWeekShifts: previousWeekShifts.map((shift) => toEngineShift(shift, person, store.jurisdiction)),
    // A week with no shifts for them may just not be rostered yet, so it counts as not known.
    // The engine then treats a 6th day as overtime, which never understates.
    previousWeekWorkedDays: knownDays(previousWeekShifts),
    nextWeekWorkedDays: knownDays(nextWeekShifts),
    contractedWeeklyHours: partTime ? hours(weeklyAgreedMinutes) : null,
    useAgreedRestMinimum: person.hasRestAgreement,
    storeSpanExceptions: context.spanExceptions,
    personAllowances: {
      ...person.personAllowances,
      inBrokenHillRegion: store.inBrokenHill,
      laundryArrangement: store.awardCode === "MA000009" ? laundryArrangementFor(store.hospitalityBusiness) : null,
    },
    isShiftworker: person.isShiftworker,
    isBakingProduction: person.isShiftworker && person.isBakingProduction,
    isFullTimeSchoolStudent: schoolStudent,
    apprentice: apprenticeFor(person, store.awardCode, weekStart),
    servesAlcohol: person.servesAlcohol,
    tradeQualified: person.tradeQualified,
    fullTimeDailyOrdinaryHours:
      context.employmentType === "fullTime" && person.fullTimeDailyMinutes !== null ? hours(person.fullTimeDailyMinutes) : null,
    rosterCycle:
      ordinaryHoursEarlierInCycle === null || !person.rosterCycle
        ? undefined
        : { weeks: person.rosterCycle.weeks, ordinaryHoursEarlierInCycle },
  };
}

// Which week of the cycle weekStart is, 0 for the first, or null before the cycle begins
function cyclePosition(firstWeekStart: CalendarDate, weekStart: CalendarDate, weeks: number): number | null {
  const daysApart = Math.round((Date.parse(`${weekStart}T00:00:00Z`) - Date.parse(`${firstWeekStart}T00:00:00Z`)) / 86_400_000);
  if (daysApart < 0 || daysApart % 7 !== 0) return null;
  return (daysApart / 7) % weeks;
}

function costPerson(context: PersonWeekContext, weekStart: CalendarDate): WeekCostResult {
  const cycle = context.person.rosterCycle;
  const position = cycle ? cyclePosition(cycle.firstWeekStart, weekStart, cycle.weeks) : null;
  if (!cycle || position === null) return costWeek(engineInputFor(context, weekStart, null));

  // Cost the cycle's earlier weeks in order, carrying their ordinary hours forward
  let earlierOrdinary = 0;
  for (let step = position; step > 0; step--) {
    const earlierStart = addDays(weekStart, -7 * step);
    earlierOrdinary += costWeek(engineInputFor(context, earlierStart, earlierOrdinary)).ordinaryHoursTotal;
  }
  return costWeek(engineInputFor(context, weekStart, earlierOrdinary));
}

// The day each person was put on the Staff list, by the store's own clock
export function addedOnOf(staff: readonly { staffId: string; createdAt: string }[], zone: StoreTimeZone | null): Map<string, string> {
  return new Map(staff.map(({ staffId, createdAt }) => [staffId, zone ? localMomentIn(zone, Date.parse(createdAt)).date : createdAt.slice(0, 10)]));
}

// Nobody is owed guaranteed hours for a week before they started, unless they were rostered or clocked in it anyway.
// The Roster, Clock times and Reports all cost these people, so they agree.
export function peopleInWeek<P extends { staffId: string; startDate: string | null }>(
  people: readonly P[],
  weekStart: string,
  worked: readonly { staffId: string; date: string }[],
  addedOn: ReadonlyMap<string, string> | undefined,
): P[] {
  const weekEnd = addDays(weekStart, 6);
  const here = new Set(worked.filter((one) => isWithinWeek(one.date, weekStart)).map((one) => one.staffId));
  return people.filter((person) => here.has(person.staffId) || (person.startDate ?? addedOn?.get(person.staffId) ?? "") <= weekEnd);
}

export function costRosterWeek(input: RosterCostInput): RosterCost {
  const { store, weekStart } = input;
  const cost: RosterCost = {
    people: [],
    shifts: new Map(),
    absences: new Map(),
    dayCents: new Map(),
    weekCents: 0,
    superCents: 0,
    uncostedCount: 0,
    notices: [],
  };
  const hasShiftThisWeek = (staffId: string) =>
    input.shifts.some((shift) => shift.staffId === staffId && isWithinWeek(shift.date, weekStart));

  for (const person of input.people) {
    const missing: string[] = [];
    if (store.awardCode === null || store.jurisdiction === null) missing.push("the store's award and state");
    if (person.employmentType === null) missing.push("employment type");
    const classification = classificationForStore(person.classification, store.awardCode);
    if (store.awardCode !== null && classification === null) missing.push("classification level");
    if (missing.length > 0 || store.awardCode === null || store.jurisdiction === null || person.employmentType === null || !classification) {
      cost.people.push({ staffId: person.staffId, status: "missing", missing });
      if (hasShiftThisWeek(person.staffId)) cost.uncostedCount += 1;
      continue;
    }

    if (person.employmentType === "fullTime" && person.payArrangement !== null) {
      cost.people.push({
        staffId: person.staffId,
        status: "notCosted",
        reason: `${PAY_ARRANGEMENT_LABELS[person.payArrangement]}, which Eebra does not cost`,
      });
      if (hasShiftThisWeek(person.staffId)) cost.uncostedCount += 1;
      continue;
    }

    const regions = includeRegionsFor(store.jurisdiction, store.holidayRegion);
    const context: PersonWeekContext = {
      store: { ...store, awardCode: store.awardCode, jurisdiction: store.jurisdiction },
      person,
      classificationId: classification.levelId,
      employmentType: person.employmentType,
      regions,
      spanExceptions: spanExceptionsFor(store, store.awardCode),
      templatePaidMinutes: input.templatePaidMinutes,
      // Only shifts they work go to the engine
      personShifts: input.shifts.filter((shift) => shift.staffId === person.staffId && isWorkedShift(shift)),
    };
    const absentThisWeek = input.shifts.filter(
      (shift) => shift.staffId === person.staffId && !isWorkedShift(shift) && isWithinWeek(shift.date, weekStart),
    );

    let result: WeekCostResult;
    const absenceCosts: { shift: RosterCostShift; cost: AbsenceCost }[] = [];
    try {
      result = costPerson(context, weekStart);
      if (absentThisWeek.length > 0) {
        if (person.employmentType === "casual") {
          for (const shift of absentThisWeek) {
            absenceCosts.push({
              shift,
              cost: { paid: false, publicHoliday: false, unpaidBecause: "casual", leaveHours: 0, leaveCents: 0, superCents: 0 },
            });
          }
        } else {
          // The week as rostered: which hours of each absent shift would have been ordinary, at what base rate,
          // and how many guaranteed hours the roster covers (an absent day is not "not rostered")
          const asRostered = costPerson(
            { ...context, personShifts: input.shifts.filter((shift) => shift.staffId === person.staffId) },
            weekStart,
          );
          for (const shift of absentThisWeek) {
            const planned = asRostered.shifts.find((entry) => entry.shift.shiftDate === shift.date);
            // A part timer's agreed hours are their ordinary hours when they don't work them, even if working them
            // would have been overtime (their 6th day, say)
            const leaveHours = (planned?.ordinaryHours ?? 0) + (planned?.agreedOvertimeHours ?? 0);
            const reason = shift.absence?.reason;
            const publicHoliday =
              (reason === "sick" || reason === "carer") &&
              holidaysOn(shift.date, store.jurisdiction, regions).some((holiday) => holiday.partDay === undefined);
            const paid = shift.absence?.paidLeave === true || publicHoliday;
            const leaveCents = paid && planned ? Math.round(planned.base.permanentHourlyCents * leaveHours) : 0;
            absenceCosts.push({
              shift,
              cost: {
                paid,
                publicHoliday,
                unpaidBecause: paid ? null : "unpaidLeave",
                leaveHours,
                leaveCents,
                superCents: Math.round((leaveCents * SUPER_PERCENT) / 100),
              },
            });
          }
          result = { ...result, guaranteedHoursShortfall: asRostered.guaranteedHoursShortfall };
        }
      }
    } catch (caught) {
      cost.people.push({
        staffId: person.staffId,
        status: "failed",
        message: caught instanceof Error ? caught.message : "This person's week could not be costed",
      });
      if (hasShiftThisWeek(person.staffId)) cost.uncostedCount += 1;
      continue;
    }

    const shortfall = result.guaranteedHoursShortfall;
    const leaveCents = absenceCosts.reduce((sum, entry) => sum + entry.cost.leaveCents, 0);
    const leaveSuperCents = absenceCosts.reduce((sum, entry) => sum + entry.cost.superCents, 0);
    const totalCents = result.grandTotalCents + (shortfall?.cents ?? 0) + leaveCents;
    const superCents = result.superCents + (shortfall?.superCents ?? 0) + leaveSuperCents;
    const addedByShift = new Map<CalendarDate, number>();
    const shiftDates = new Set(result.shifts.map((entry) => entry.shift.shiftDate));
    let weekOnlyCents = shortfall?.cents ?? 0;
    for (const allowance of result.allowances) {
      const date = allowance.shiftDate ?? allowance.date;
      if (date !== undefined && shiftDates.has(date)) addedByShift.set(date, (addedByShift.get(date) ?? 0) + allowance.cents);
      else weekOnlyCents += allowance.cents;
    }
    cost.people.push({ staffId: person.staffId, status: "costed", result, totalCents, superCents, weekOnlyCents });
    cost.weekCents += totalCents;
    cost.superCents += superCents;
    for (const shiftCost of result.shifts) {
      const date = shiftCost.shift.shiftDate;
      // A roster has one shift a person a day, but clocked times can have two on a day (see clock-pay.ts)
      const sameDay = cost.shifts.get(shiftKey(date, person.staffId));
      cost.shifts.set(shiftKey(date, person.staffId), {
        totalCents: (sameDay?.totalCents ?? 0) + shiftCost.totalCents,
        addedCents: addedByShift.get(date) ?? 0,
        ordinaryHours: (sameDay?.ordinaryHours ?? 0) + shiftCost.ordinaryHours,
        overtimeHours: (sameDay?.overtimeHours ?? 0) + shiftCost.overtimeHours,
      });
      cost.dayCents.set(date, (cost.dayCents.get(date) ?? 0) + shiftCost.totalCents);
    }
    for (const [date, cents] of addedByShift) cost.dayCents.set(date, (cost.dayCents.get(date) ?? 0) + cents);
    for (const { shift, cost: absenceCost } of absenceCosts) {
      cost.absences.set(shiftKey(shift.date, person.staffId), absenceCost);
      cost.dayCents.set(shift.date, (cost.dayCents.get(shift.date) ?? 0) + absenceCost.leaveCents);
    }
    cost.notices.push(...noticesFor(person, result));
  }
  cost.notices.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
  return cost;
}

function hoursText(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded} ${rounded === 1 ? "hour" : "hours"}`;
}

// The engine's notes that change what a manager might roster, in plain words. Overtime itself
// already shows as a chip on the shift, so it is not repeated here.
function noticesFor(person: RosterCostPerson, result: WeekCostResult): RosterNotice[] {
  const notices: RosterNotice[] = [];
  const dayOffDates = new Set(result.flags.filter((flag) => flag.kind === "rosteredDayOff").map((flag) => flag.date));
  const seen = new Set<string>();
  const add = (flag: WeekFlag, text: string) => {
    const key = `${flag.kind}|${flag.date ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    notices.push({ staffId: person.staffId, date: flag.date ?? null, kind: flag.kind, text });
  };

  for (const flag of result.flags) {
    switch (flag.kind) {
      case "minimumEngagementTopUp": {
        // A rostered day off has its own note that already says 4 hours
        if (flag.date !== undefined && dayOffDates.has(flag.date)) break;
        const minimum = hoursText(flag.minimumHours ?? 0);
        const which = person.employmentType === "casual"
          ? "the casual minimum"
          : flag.perDay ? "the award's daily minimum" : "the minimum shift";
        add(flag, `Costed as ${minimum}, ${which}. Lengthen the shift or expect to pay the minimum`);
        break;
      }
      case "publicHolidayMinimum":
        add(flag, `Public holiday: costed as ${hoursText(flag.minimumHours ?? 0)}, the least anyone working a public holiday is paid`);
        break;
      case "restAfterOvertime":
        add(flag, "Less than 8 hours since overtime ended. The whole shift costs overtime unless they start later");
        break;
      case "rosteredDayOff":
        add(flag, "Working their rostered day off: every hour costs double time, at least 4 hours. If they agreed to move it, tick that on the shift");
        break;
      case "christmasOnWeekend":
        add(flag, "Christmas Day falls on a weekend without a public holiday here. Paid the weekend rate, and a substitute day off is owed");
        break;
      case "restBetweenShiftsBreach":
        add(flag, "Too short a break since their last shift, so the whole shift costs a higher rate. Start later to avoid it");
        break;
      case "splitShiftDay":
        add(flag, "More than one shift this day. Each is paid at least the minimum on its own");
        break;
      default:
        break;
    }
  }

  const shortfall = result.guaranteedHoursShortfall;
  if (shortfall && shortfall.hours > 1e-9) {
    const missing = hoursText(shortfall.hours);
    const stillPaid = "still paid (as wages, leave or a public holiday) and in the estimate";
    const count = (value: number) => Math.round(value * 100) / 100;
    notices.push({
      staffId: person.staffId,
      date: null,
      kind: "guaranteedHoursShortfall",
      text: person.employmentType === "fullTime"
        ? `Rostered for ${count(38 - shortfall.hours)} of their 38 ordinary hours${result.overtimeHoursTotal > 1e-9 ? " (overtime doesn't count towards them)" : ""}. The other ${missing} ${missing === "1 hour" ? "is" : "are"} ${stillPaid}`
        : `${missing} they are guaranteed ${missing === "1 hour" ? "is" : "are"} not on the roster${dayOffDates.size > 0 ? " (working a rostered day off doesn't count)" : ""}, but ${stillPaid}`,
    });
  }
  return notices;
}

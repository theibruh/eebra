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

import type { AwardCode, CalendarDate, SpanExceptionId } from "./awards/award-types.ts";
import { AWARDS } from "./awards/base-rate.ts";
import type { Jurisdiction } from "./awards/public-holidays.ts";
import { costWeek, type WeekCostInput, type WeekCostResult, type WeekShiftInput } from "./awards/week-cost.ts";
import { addDays, isoWeekday, isWithinWeek } from "./roster-week.ts";
import { isSchoolDay } from "./school-terms.ts";
import { measureShift } from "./shift-math.ts";
import {
  apprenticeStageOn,
  apprenticeYearOn,
  classificationForStore,
  isAdultApprentice,
  type StaffClassification,
  type StaffWageExtras,
} from "./staff-wage-settings.ts";
import { includeRegionsFor, type StoreWageSettings } from "./store-wage-settings.ts";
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
  | { staffId: string; status: "costed"; result: WeekCostResult; totalCents: number; superCents: number }
  // Something the engine needs is not set, listed in plain words
  | { staffId: string; status: "missing"; missing: string[] }
  | { staffId: string; status: "failed"; message: string };

export interface ShiftCost {
  totalCents: number;
  ordinaryHours: number;
  overtimeHours: number;
}

export interface RosterCost {
  people: PersonCost[];
  // Keyed `${date}|${staffId}`
  shifts: Map<string, ShiftCost>;
  // Shift pay by date, for people who could be costed
  dayCents: Map<CalendarDate, number>;
  // Wages for everyone costed: shifts, allowances and guaranteed hours not rostered. Super is separate.
  weekCents: number;
  superCents: number;
  // How many people with shifts this week could not be costed
  uncostedCount: number;
}

// Which tick boxes a roster shift offers. A box already ticked always shows, so it can be unticked.
export interface ShiftTickOffers {
  // Part time, longer than this day's agreed shift: the minutes agreed that day and paid on this shift
  extraHours: { agreedMinutes: number; paidMinutes: number } | null;
  // Retail casual school student, a short shift inside the after school window on a school day,
  // costed with the shorter school day minimum
  schoolDay: { schoolMinimumHours: number; usualMinimumHours: number } | null;
}

export function shiftTickOffers(
  store: RosterCostStore,
  person: RosterCostPerson,
  shift: RosterCostShift,
  templatePaidMinutes: ReadonlyMap<string, number>,
): ShiftTickOffers {
  const offers: ShiftTickOffers = { extraHours: null, schoolDay: null };
  const span = measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes);

  if (person.employmentType === "partTime") {
    const templateId = person.standingShifts[String(isoWeekday(shift.date)) as WeekdayKey];
    const agreedMinutes = templateId ? (templatePaidMinutes.get(templateId) ?? 0) : 0;
    if (span.paidMinutes > agreedMinutes || shift.extraHoursAgreed) {
      offers.extraHours = { agreedMinutes, paidMinutes: span.paidMinutes };
    }
  }

  const award = AWARDS.find((candidate) => candidate.code === store.awardCode);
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

function toEngineShift(shift: RosterCostShift): WeekShiftInput {
  return {
    shiftDate: shift.date,
    startTime: shift.startTime,
    endTime: shift.endTime,
    unpaidBreakMinutes: shift.unpaidBreakMinutes,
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

function engineInputFor(context: PersonWeekContext, weekStart: CalendarDate, ordinaryHoursEarlierInCycle: number | null): WeekCostInput {
  const { person, store } = context;
  const inWeek = (shift: RosterCostShift) => isWithinWeek(shift.date, weekStart);
  const weekShifts = context.personShifts.filter(inWeek);
  const previousWeekShifts = context.personShifts.filter((shift) => isWithinWeek(shift.date, addDays(weekStart, -7)));
  const nextWeekShifts = context.personShifts.filter((shift) => isWithinWeek(shift.date, addDays(weekStart, 7)));
  const partTime = context.employmentType === "partTime";
  const casual = context.employmentType === "casual";
  const schoolStudent = casual && person.isFullTimeSchoolStudent;

  let weeklyAgreedMinutes = 0;
  if (partTime) {
    for (let offset = 0; offset < 7; offset++) weeklyAgreedMinutes += agreedDayMinutes(context, addDays(weekStart, offset));
  }

  const shifts: WeekShiftInput[] = weekShifts.map((shift) => {
    const engineShift = toEngineShift(shift);
    if (partTime) {
      const dayAgreed = agreedDayMinutes(context, shift.date);
      if (shift.extraHoursAgreed) {
        const paid = measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes).paidMinutes;
        weeklyAgreedMinutes += Math.max(0, paid - dayAgreed);
        engineShift.agreedShiftHours = hours(Math.max(paid, dayAgreed));
      } else {
        engineShift.agreedShiftHours = hours(dayAgreed);
      }
    }
    if (schoolStudent) {
      const schoolDay = shift.noSchoolToday ? false : isSchoolDay(shift.date, store.jurisdiction, context.regions);
      if (schoolDay !== null) engineShift.onSchoolDay = schoolDay;
    }
    return engineShift;
  });

  const award = AWARDS.find((candidate) => candidate.code === store.awardCode);
  let apprentice: WeekCostInput["apprentice"] = null;
  if (person.apprentice && award?.apprentices) {
    const scheme = award.apprentices.schemes.find((candidate) => candidate.id === person.apprentice?.schemeId);
    const stage = scheme?.sixMonthStages != null ? apprenticeStageOn(person.apprentice.startDate, weekStart) : null;
    const year = stage != null ? Math.ceil(stage / 2) : apprenticeYearOn(person.apprentice.startDate, weekStart);
    // Before it starts or after its last year, they are paid as their own classification
    if (scheme && person.apprentice.startDate <= weekStart && year <= scheme.lengthYears) {
      apprentice = {
        schemeId: scheme.id,
        year,
        ...(stage != null ? { stage } : {}),
        adultApprentice: isAdultApprentice(person.dateOfBirth, person.apprentice.startDate),
        keepsPriorRate: person.apprentice.keepsPriorRate,
      };
    }
  }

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
    previousWeekShifts: previousWeekShifts.map(toEngineShift),
    // A week with no shifts for them may just not be rostered yet, so it counts as not known.
    // The engine then treats a 6th day as overtime, which never understates.
    previousWeekWorkedDays: knownDays(previousWeekShifts),
    nextWeekWorkedDays: knownDays(nextWeekShifts),
    contractedWeeklyHours: partTime ? hours(weeklyAgreedMinutes) : null,
    useAgreedRestMinimum: person.hasRestAgreement,
    storeSpanExceptions: context.spanExceptions,
    personAllowances: { ...person.personAllowances, inBrokenHillRegion: store.inBrokenHill },
    isShiftworker: person.isShiftworker,
    isBakingProduction: person.isShiftworker && person.isBakingProduction,
    isFullTimeSchoolStudent: schoolStudent,
    apprentice,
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

export function costRosterWeek(input: RosterCostInput): RosterCost {
  const { store, weekStart } = input;
  const cost: RosterCost = {
    people: [],
    shifts: new Map(),
    dayCents: new Map(),
    weekCents: 0,
    superCents: 0,
    uncostedCount: 0,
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

    const regions = includeRegionsFor(store.jurisdiction, store.holidayRegion);
    const context: PersonWeekContext = {
      store: { ...store, awardCode: store.awardCode, jurisdiction: store.jurisdiction },
      person,
      classificationId: classification.levelId,
      employmentType: person.employmentType,
      regions,
      spanExceptions: spanExceptionsFor(store, store.awardCode),
      templatePaidMinutes: input.templatePaidMinutes,
      personShifts: input.shifts.filter((shift) => shift.staffId === person.staffId),
    };

    let result: WeekCostResult;
    try {
      result = costPerson(context, weekStart);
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
    const totalCents = result.grandTotalCents + (shortfall?.cents ?? 0);
    const superCents = result.superCents + (shortfall?.superCents ?? 0);
    cost.people.push({ staffId: person.staffId, status: "costed", result, totalCents, superCents });
    cost.weekCents += totalCents;
    cost.superCents += superCents;
    for (const shiftCost of result.shifts) {
      const date = shiftCost.shift.shiftDate;
      cost.shifts.set(shiftKey(date, person.staffId), {
        totalCents: shiftCost.totalCents,
        ordinaryHours: shiftCost.ordinaryHours,
        overtimeHours: shiftCost.overtimeHours,
      });
      cost.dayCents.set(date, (cost.dayCents.get(date) ?? 0) + shiftCost.totalCents);
    }
  }
  return cost;
}

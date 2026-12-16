// Costs a whole roster week for one person. Takes every shift, decides which
// hours are ordinary and which are overtime, applies overtime rates, and rolls
// up to a weekly total plus a separate super line.
//
// Overtime triggers covered here:
//   - weekly ordinary cap (38 hours by default, both awards)
//   - daily ordinary cap (Retail 9, Fast Food 11)
//   - Retail long day up to 11 ordinary hours on one agreed day per week
//     (enabled with allowLongDay on the input)
//   - more than 5 days a week for Fast Food full time and part time
//     (clause 20.1(a)(d) with the 20.2(b) 6-days-if-next-week-smaller
//     exemption; pass nextWeekWorkedDays on the input to use it)
//   - Fast Food Sunday overtime 4 hour minimum (clause 20.5): when a
//     Sunday has any overtime, the engine tops it up to 4 hours at the
//     Sunday overtime rate
//   - part time past their agreed weekly hours (clause 10.6 Retail,
//     clause 10/20.3 Fast Food) via contractedWeeklyHours on the input
//   - part time past their agreed hours for a specific shift
//     via agreedShiftHours on the shift input
//   - rest-between-shifts breach pay (Retail clause 16.6): if the gap
//     between two shifts is below the award minimum, the breach hours
//     of the next shift are paid at breachPercent (200% for Retail).
//     Fast Food does not set a minimum so no breach applies.
//
// Not covered (Eebra has no planned vs actual yet; waits for Ticket 8 kiosk):
//   - before rostered start or after rostered finish
// Late or missed meal break penalty: neither award sets one, so nothing to do.
//
// Flags only (no pay impact): noMealBreakTaken when a shift past
// maxHoursWithoutMealBreak has no unpaid break, shortMealBreak when a break
// is shorter than mealBreakMinMinutes.
//
// Super is added as a separate line, 12 percent of ordinary time earnings
// (base plus loadings plus penalties, NOT overtime). Per Ticket 7 scope.

import type { EmploymentType, WeekdayKey } from "../types.ts";
import type {
  Allowance,
  AllowanceTable,
  AwardCode,
  AwardData,
  CalendarDate,
  Cents,
  ClockTime,
  OvertimeTier,
  SpanExceptionId,
} from "./award-types.ts";
import { awardByCode, resolveBaseRate, selectDated } from "./base-rate.ts";
import type { BaseRateResult } from "./base-rate.ts";
import type { Jurisdiction } from "./public-holidays.ts";
import { holidaysOn } from "./public-holidays.ts";
import type { ShiftCostInput, ShiftSegment } from "./shift-cost.ts";
import { costShift } from "./shift-cost.ts";

const MS_PER_HOUR = 3_600_000;
export const SUPER_PERCENT = 12;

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
  kilometresDriven?: number;
  // Manager asserts the three overtime meal conditions were met (overtime more
  // than 1h past the usual finish, under 24h notice, and the employee could not
  // get home for a meal). The engine does not try to infer these.
  overtimeMealEligible?: boolean;
}

export interface PersonAllowanceInput {
  // Retail clause 19.3(a) / Fast Food clause 17.9: holds and uses a first aid
  // certificate at the employer's request. Weekly amount.
  hasFirstAid?: boolean;
  // Retail clause 19.3(c) / Fast Food clause 17.7: launders employer-required
  // clothing. Weekly amount for full time; per shift for part time and casual.
  launders?: boolean;
  // Retail clause 19.3(e): holds a liquor licence the employer requires.
  // Weekly amount.
  hasLiquorLicence?: boolean;
  // Retail clause 19.1 / Fast Food clause 17.2: the store is in Broken Hill.
  inBrokenHillRegion?: boolean;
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
  // Retail only, clause 15.5. By workplace agreement, one day a week may run up
  // to 11 ordinary hours instead of 9. When true, the engine picks the day
  // with the most paid hours as the long day. Ignored on awards with no longDay.
  allowLongDay?: boolean;
  // Fast Food clause 20.2(b) exemption. If the next week is rostered for
  // this many days or fewer, a 6th day in the current week is ordinary rather
  // than overtime. Only considered when the award has pastDaysPerWeek with a
  // sixDaysIfNextWeekAtMost value. Default: undefined (no exemption, the 6th
  // day is overtime).
  nextWeekWorkedDays?: number;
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
}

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
}

export interface WeekCostResult {
  shifts: WeekShiftCost[];
  ordinaryHoursTotal: number;
  overtimeHoursTotal: number;
  // Totals before super
  ordinaryCentsTotal: number;
  overtimeCentsTotal: number;
  // Shift-tied and person-tied allowances applied for the week
  allowanceCentsTotal: number;
  allowances: AllowanceLine[];
  // Grand total includes ordinary + overtime + allowances
  grandTotalCents: number;
  // Super at SUPER_PERCENT of ordinary earnings (not on overtime, not on
  // allowances that are reimbursements or expense-of-employment).
  superCents: number;
  flags: WeekFlag[];
}

export interface AllowanceLine {
  id: string;
  label: string;
  cents: Cents;
  // The shift this allowance is attached to; undefined for weekly allowances.
  date?: CalendarDate;
}

export interface WeekFlag {
  kind:
    | "pastDailyLimit"
    | "pastWeeklyLimit"
    | "longDayCandidate"
    | "longDayUsed"
    | "sundayMinimumOvertime"
    | "pastDaysPerWeek"
    | "pastAgreedHours"
    | "restBetweenShiftsBreach"
    | "noMealBreakTaken"
    | "shortMealBreak"
    | "outsideSpan";
  date?: CalendarDate;
  detail: string;
}

type DayType = "mondayToSaturday" | "sunday" | "publicHoliday";

function dayTypeFor(date: CalendarDate, jurisdiction: Jurisdiction, includeRegions: ReadonlySet<string>): DayType {
  const holidays = holidaysOn(date, jurisdiction, includeRegions);
  if (holidays.some(h => h.partDay === undefined)) return "publicHoliday";
  const js = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (js === 0) return "sunday";
  return "mondayToSaturday";
}

function pickOvertimeTier(award: AwardData, dayType: DayType, overtimeHoursSoFar: number): OvertimeTier {
  const matching = award.overtime.tiers.filter(t => t.on === dayType);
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
function outsideSpanHoursFor(
  shift: WeekShiftInput,
  award: AwardData,
  exceptions: SpanExceptionId[],
  grossBreakHours: number,
): number {
  if (award.spanOfHours == null) return 0;
  const weekdayKey = weekdayKeyFor(shift.shiftDate);
  const spanBase = award.spanOfHours.days[weekdayKey];
  let spanStart = spanBase.from;
  let spanEnd = spanBase.to;
  for (const excId of exceptions) {
    const exc = award.spanOfHours.exceptions.find(e => e.id === excId);
    if (exc == null) continue;
    if (exc.earliestStart != null && exc.earliestStart < spanStart) spanStart = exc.earliestStart;
    if (exc.latestFinish != null && exc.latestFinish > spanEnd) spanEnd = exc.latestFinish;
  }
  const startMs = shiftStartUtc(shift).getTime();
  const endMs = shiftEndUtc(shift).getTime();
  const spanStartMs = utcFromDateTime(shift.shiftDate, spanStart).getTime();
  const spanEndMs = utcFromDateTime(shift.shiftDate, spanEnd).getTime();
  const outsideAtStartMs = Math.max(0, Math.min(endMs, spanStartMs) - startMs);
  const outsideAtEndMs = Math.max(0, endMs - Math.max(startMs, spanEndMs));
  const outsideHours = (outsideAtStartMs + outsideAtEndMs) / MS_PER_HOUR;
  // Break is assumed to be inside span (the usual retail case). The outside-span
  // figure is taken off gross shift time, so subtracting break hours here would
  // double-count; instead cap at paidHours - insideSpan, which we check on return
  // via the caller.
  void grossBreakHours;
  return outsideHours;
}

// Walks segments from the start, bumping each affected segment's percent to
// breachPercent when it is higher than the segment's own rate. Splits a
// segment if the breach window ends part way through it.
function applyBreachToSegments(
  segments: ShiftSegment[],
  breachHoursDue: number,
  breachPercent: number,
  base: BaseRateResult,
): { segments: ShiftSegment[]; ordinaryCents: number; overtimeCents: number } {
  const out: ShiftSegment[] = [];
  let remaining = breachHoursDue;
  for (const seg of segments) {
    if (remaining <= 1e-9) {
      out.push(seg);
      continue;
    }
    const inBreach = Math.min(seg.hours, remaining);
    const outsideBreach = seg.hours - inBreach;
    const breachSegPercent = Math.max(breachPercent, seg.percent);
    const breachCents = roundCents(base.permanentHourlyCents * breachSegPercent * inBreach / 100);
    out.push({
      ...seg,
      hours: inBreach,
      percent: breachSegPercent,
      cents: breachCents,
      bandLabel: `${seg.bandLabel} (rest breach)`,
    });
    if (outsideBreach > 1e-9) {
      out.push({
        ...seg,
        hours: outsideBreach,
        cents: roundCents(base.permanentHourlyCents * seg.percent * outsideBreach / 100),
      });
    }
    remaining -= inBreach;
  }
  let ordinaryCents = 0;
  let overtimeCents = 0;
  for (const seg of out) {
    if (seg.bandId != null && seg.bandId.startsWith("overtime-")) overtimeCents += seg.cents;
    else ordinaryCents += seg.cents;
  }
  return { segments: out, ordinaryCents, overtimeCents };
}

function compareShifts(a: WeekShiftInput, b: WeekShiftInput): number {
  const byDate = compareDates(a.shiftDate, b.shiftDate);
  if (byDate !== 0) return byDate;
  return a.startTime < b.startTime ? -1 : a.startTime > b.startTime ? 1 : 0;
}

// Carves the last `overtimeHours` hours out of `segments` and replaces them
// with overtime tier percents. Keeps the original segments for ordinary hours.
// Returns both new segments and the overtime hours added on this day.
function applyOvertimeToShift(
  segments: ShiftSegment[],
  overtimeHours: number,
  award: AwardData,
  employmentType: EmploymentType,
  dayType: DayType,
  overtimeHoursBefore: number,
  base: BaseRateResult,
): { segments: ShiftSegment[]; ordinaryCents: number; overtimeCents: number } {
  const newSegs: ShiftSegment[] = segments.map(s => ({ ...s }));
  let remaining = overtimeHours;
  let soFar = overtimeHoursBefore;

  // Walk from the end: overtime is always the last hours of the shift
  for (let i = newSegs.length - 1; i >= 0 && remaining > 1e-9; i--) {
    const seg = newSegs[i]!;
    if (seg.hours <= remaining + 1e-9) {
      // Whole segment becomes overtime (may span multiple tiers)
      const slices = splitOvertimeIntoTiers(award, dayType, soFar, seg.hours, employmentType);
      const replacements: ShiftSegment[] = slices.map((s, idx) => ({
        fromDate: seg.fromDate,
        fromTime: seg.fromTime,
        toDate: seg.toDate,
        toTime: seg.toTime,
        hours: s.hours,
        bandId: `overtime-${s.tierLabel.replace(/\s/g, "-")}-${idx}`,
        bandLabel: `Overtime, ${s.tierLabel}`,
        percent: s.percent,
        cents: roundCents(base.permanentHourlyCents * s.percent * s.hours / 100),
      }));
      newSegs.splice(i, 1, ...replacements);
      remaining -= seg.hours;
      soFar += seg.hours;
    } else {
      // Split segment: first part stays ordinary, last `remaining` becomes OT
      const ordinaryPart: ShiftSegment = {
        ...seg,
        hours: seg.hours - remaining,
        cents: roundCents(base.permanentHourlyCents * seg.percent * (seg.hours - remaining) / 100),
      };
      const slices = splitOvertimeIntoTiers(award, dayType, soFar, remaining, employmentType);
      const otSegs: ShiftSegment[] = slices.map((s, idx) => ({
        fromDate: seg.fromDate,
        fromTime: seg.fromTime,
        toDate: seg.toDate,
        toTime: seg.toTime,
        hours: s.hours,
        bandId: `overtime-${s.tierLabel.replace(/\s/g, "-")}-${idx}`,
        bandLabel: `Overtime, ${s.tierLabel}`,
        percent: s.percent,
        cents: roundCents(base.permanentHourlyCents * s.percent * s.hours / 100),
      }));
      newSegs.splice(i, 1, ordinaryPart, ...otSegs);
      soFar += remaining;
      remaining = 0;
    }
  }

  // Sum ordinary vs overtime cents. Overtime segments are tagged with a bandId
  // starting with "overtime-".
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

  function addWeekly(id: string) {
    const a = findAllowance(table, id);
    if (a == null || a.amountCents == null) return;
    if (!employmentTypeAllowed(a, type)) return;
    if (a.unit !== "perWeek") return;
    lines.push({ id: a.id, label: a.label, cents: a.amountCents });
  }

  function addPerShift(id: string, shift: WeekShiftInput) {
    const a = findAllowance(table, id);
    if (a == null || a.amountCents == null) return;
    if (!employmentTypeAllowed(a, type)) return;
    if (a.unit !== "perShift") return;
    lines.push({ id: a.id, label: a.label, cents: a.amountCents, date: shift.shiftDate });
  }

  // Weekly, person-tied
  if (person.hasFirstAid === true) addWeekly("firstAid");
  if (person.hasLiquorLicence === true) addWeekly("liquorLicence");
  if (person.inBrokenHillRegion === true) addWeekly("brokenHill");
  // Laundry is weekly for full time, per shift for part time and casual.
  if (person.launders === true) {
    if (type === "fullTime") addWeekly("laundryFullTime");
    else {
      for (const shift of sortedShifts) addPerShift("laundryPartTimeCasual", shift);
    }
  }

  // Shift-tied allowances.
  for (let i = 0; i < sortedShifts.length; i++) {
    const shift = sortedShifts[i]!;
    const result = shiftResults[i]!;
    const paidHours = result.paidHours;
    // Cold work: per paid hour, whole shift. (Partial-shift cold work would
    // need a separate input; keep simple for now.)
    if (shift.isColdWork === true) {
      const a = findAllowance(table, "coldWork");
      if (a != null && a.amountCents != null && employmentTypeAllowed(a, type)) {
        const cents = roundCents(a.amountCents * paidHours);
        if (cents > 0) lines.push({ id: a.id, label: a.label, cents, date: shift.shiftDate });
      }
      if (shift.isColdWorkBelowZero === true) {
        const a2 = findAllowance(table, "coldWorkBelowZero");
        if (a2 != null && a2.amountCents != null && employmentTypeAllowed(a2, type)) {
          const cents = roundCents(a2.amountCents * paidHours);
          if (cents > 0) lines.push({ id: a2.id, label: a2.label, cents, date: shift.shiftDate });
        }
      }
    }
    // Motor vehicle / motor delivery: per km driven. Retail "motorVehicle".
    // Fast Food uses "motorVehicleDelivery" (per delivery km) and
    // "motorVehicleOther" (per other km); the engine supports both if present.
    if (shift.kilometresDriven != null && shift.kilometresDriven > 0) {
      const km = shift.kilometresDriven;
      const motorIds = ["motorVehicle", "motorVehicleOther"];
      for (const id of motorIds) {
        const a = findAllowance(table, id);
        if (a != null && a.amountCents != null && employmentTypeAllowed(a, type)) {
          const cents = roundCents(a.amountCents * km);
          if (cents > 0) lines.push({ id: a.id, label: a.label, cents, date: shift.shiftDate });
          break;
        }
      }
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
  const extra = findAllowance(table, rules.extraAllowanceId);
  for (const r of results) {
    if (r.shift.overtimeMealEligible !== true) continue;
    if (r.overtimeHours <= rules.overtimeMoreThanHours + 1e-9) continue;
    if (first != null && first.amountCents != null && employmentTypeAllowed(first, input.employmentType)) {
      lines.push({ id: first.id, label: first.label, cents: first.amountCents, date: r.shift.shiftDate });
    }
    if (r.overtimeHours > rules.extraWhenOvertimeMoreThanHours + 1e-9
      && extra != null && extra.amountCents != null
      && employmentTypeAllowed(extra, input.employmentType)) {
      lines.push({ id: extra.id, label: extra.label, cents: extra.amountCents, date: r.shift.shiftDate });
    }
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
  const baseDailyLimit = award.ordinaryHours.maxDailyHours;
  const longDayRule = award.ordinaryHours.longDay;

  // Part-time weekly cap override: when the person has agreed weekly hours and
  // the award's part-time triggers include pastAgreedHours, cap ordinary at
  // those hours instead of the full-time 38. Guard: never above the full-time
  // weekly hours, never below 0.
  const partTimeAgreedTrigger = input.employmentType === "partTime"
    && input.contractedWeeklyHours != null
    && award.overtime.triggers.partTime.triggers.some(t => t.kind === "pastAgreedHours");
  const weeklyLimit = partTimeAgreedTrigger
    ? Math.max(0, Math.min(input.contractedWeeklyHours!, fullTimeWeekly))
    : fullTimeWeekly;

  const sorted = [...input.shifts].sort(compareShifts);

  // Pre-cost every shift so we know paid hours per date before picking the
  // long day and running overtime maths.
  const shiftResults = sorted.map(shift => {
    const costInput: ShiftCostInput = {
      awardCode: input.awardCode,
      classificationId: input.classificationId,
      payPeriodStart: input.payPeriodStart,
      shiftDate: shift.shiftDate,
      startTime: shift.startTime,
      endTime: shift.endTime,
      unpaidBreakMinutes: shift.unpaidBreakMinutes ?? 0,
      dateOfBirth: input.dateOfBirth,
      startDate: input.startDate,
      employmentType: input.employmentType,
      jurisdiction: input.jurisdiction,
      includeRegions: regions,
    };
    return costShift(costInput);
  });

  const dailyTotalPaid = new Map<string, number>();
  for (let i = 0; i < sorted.length; i++) {
    const shift = sorted[i]!;
    const prev = dailyTotalPaid.get(shift.shiftDate) ?? 0;
    dailyTotalPaid.set(shift.shiftDate, prev + shiftResults[i]!.paidHours);
  }

  // Pick the long day: the date with the most paid hours above the base daily
  // limit. Only one per week, as allowed by the award.
  let longDayDate: CalendarDate | null = null;
  if (input.allowLongDay === true && longDayRule != null) {
    for (const [date, hours] of dailyTotalPaid.entries()) {
      if (hours > baseDailyLimit) {
        const current = longDayDate == null ? -1 : (dailyTotalPaid.get(longDayDate) ?? 0);
        if (hours > current) longDayDate = date;
      }
    }
  }

  function dailyLimitFor(date: CalendarDate): number {
    if (longDayDate != null && date === longDayDate && longDayRule != null) {
      return longDayRule.hours;
    }
    return baseDailyLimit;
  }

  // Build the 1-indexed ordinal of each worked date. Used by the Fast Food
  // "more than 5 days a week" trigger.
  const distinctDates = [...dailyTotalPaid.keys()].sort(compareDates);
  const dayOrdinalByDate = new Map<CalendarDate, number>();
  distinctDates.forEach((d, idx) => dayOrdinalByDate.set(d, idx + 1));

  // The pastDaysPerWeek trigger for this award + employment type, if any.
  const daysPerWeekTrigger = award.overtime.triggers[input.employmentType]
    .triggers.find(t => t.kind === "pastDaysPerWeek");

  // Returns true when a shift on this date falls entirely into overtime because
  // the employee has worked more days in the week than the award allows.
  function isAllOvertimeDay(date: CalendarDate): boolean {
    if (daysPerWeekTrigger == null) return false;
    const ordinal = dayOrdinalByDate.get(date);
    if (ordinal == null) return false;
    const limit = daysPerWeekTrigger.days;
    if (ordinal <= limit) return false;
    // 6th day only: the exemption from clause 20.2(b) may drop it back to
    // ordinary when next week has a short roster.
    if (ordinal === limit + 1 && daysPerWeekTrigger.sixDaysIfNextWeekAtMost != null) {
      const next = input.nextWeekWorkedDays;
      if (next != null && next <= daysPerWeekTrigger.sixDaysIfNextWeekAtMost) return false;
    }
    return true;
  }

  let weeklyOrdinary = 0;
  const dailyOrdinary = new Map<string, number>();
  const dailyOvertime = new Map<string, number>();
  const flags: WeekFlag[] = [];

  const results: WeekShiftCost[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const shift = sorted[i]!;
    const shiftResult = shiftResults[i]!;

    const paidHours = shiftResult.paidHours;
    const allOvertime = isAllOvertimeDay(shift.shiftDate);
    // Outside-span hours become overtime regardless of caps. Taken off paid
    // hours before the ordinary classification runs. Bounded by paid hours so
    // the inside-span pool never goes negative when the shift is entirely
    // outside the span.
    const rawOutsideSpan = outsideSpanHoursFor(
      shift,
      award,
      input.storeSpanExceptions ?? [],
      (shift.unpaidBreakMinutes ?? 0) / 60,
    );
    const outsideSpanHours = Math.min(rawOutsideSpan, paidHours);
    const insideSpanPaidHours = paidHours - outsideSpanHours;
    let ordinaryHours: number;
    if (allOvertime) {
      // Every hour of this shift is overtime: the employee is past the award's
      // weekly days limit (Fast Food clause 20.1(a)(d)).
      ordinaryHours = 0;
    } else {
      const dayCap = dailyLimitFor(shift.shiftDate);
      const dayUsed = dailyOrdinary.get(shift.shiftDate) ?? 0;
      const dayRemaining = Math.max(0, dayCap - dayUsed);
      const weekRemaining = Math.max(0, weeklyLimit - weeklyOrdinary);
      // Part-time per-shift cap: hours past the agreed figure for this shift
      // are overtime. Honoured only for partTime; other types ignore it.
      const shiftAgreedCap = input.employmentType === "partTime" && shift.agreedShiftHours != null
        ? shift.agreedShiftHours
        : Infinity;
      ordinaryHours = Math.min(insideSpanPaidHours, dayRemaining, weekRemaining, shiftAgreedCap);
    }
    const overtimeHours = paidHours - ordinaryHours;

    if (outsideSpanHours > 1e-9) {
      flags.push({
        kind: "outsideSpan",
        date: shift.shiftDate,
        detail: `${outsideSpanHours.toFixed(2)}h of this shift falls outside the span of hours`,
      });
    }

    // Flag the shift agreed-hours breach specifically, so UI can call it out
    // on this shift without searching the triggers list.
    if (
      input.employmentType === "partTime"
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

    if (overtimeHours > 1e-9) {
      const dayType = dayTypeFor(shift.shiftDate, input.jurisdiction, regions);
      const overtimeBefore = dailyOvertime.get(shift.shiftDate) ?? 0;
      const applied = applyOvertimeToShift(
        segments,
        overtimeHours,
        award,
        input.employmentType,
        dayType,
        overtimeBefore,
        shiftResult.base,
      );
      segments = applied.segments;
      ordinaryCents = applied.ordinaryCents;
      overtimeCents = applied.overtimeCents;
      dailyOvertime.set(shift.shiftDate, overtimeBefore + overtimeHours);
    }

    const grossCents = ordinaryCents + overtimeCents;
    const totalCents = grossCents - shiftResult.breakDeductionCents;

    results.push({
      shift,
      base: shiftResult.base,
      segments,
      ordinaryHours,
      overtimeHours,
      ordinaryCents,
      overtimeCents,
      totalCents,
      breakDeductionCents: shiftResult.breakDeductionCents,
    });
  }

  // Rest between shifts breach (Retail clause 16.6). When the gap between
  // two shifts is below the award minimum, breach hours of the next shift are
  // paid at breachPercent of the base rate (unless the segment's own rate is
  // higher, which keeps the higher rate).
  const restRule = award.restBetweenShifts;
  if (restRule != null) {
    const minHours = input.useAgreedRestMinimum === true && restRule.agreedMinHours != null
      ? restRule.agreedMinHours
      : restRule.minHours;
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      const curr = sorted[i]!;
      const prevEnd = shiftEndUtc(prev);
      const currStart = shiftStartUtc(curr);
      const gapHours = (currStart.getTime() - prevEnd.getTime()) / MS_PER_HOUR;
      if (gapHours <= 1e-9 || gapHours >= minHours) continue;
      const breachHoursDue = minHours - gapHours;
      const target = results[i]!;
      const breached = applyBreachToSegments(
        target.segments,
        breachHoursDue,
        restRule.breachPercent,
        target.base,
      );
      results[i] = {
        ...target,
        segments: breached.segments,
        ordinaryCents: breached.ordinaryCents,
        overtimeCents: breached.overtimeCents,
        totalCents: breached.ordinaryCents + breached.overtimeCents - target.breakDeductionCents,
      };
      flags.push({
        kind: "restBetweenShiftsBreach",
        date: curr.shiftDate,
        detail: `Only ${gapHours.toFixed(2)}h rest before ${curr.shiftDate} shift (minimum ${minHours}h). First ${Math.min(breachHoursDue, target.ordinaryHours + target.overtimeHours).toFixed(2)}h paid at ${restRule.breachPercent}%.`,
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

  // Fast Food Sunday minimum overtime (clause 20.5): if a Sunday has any
  // overtime hours, the employee is paid for at least sundayMinimum.hours of
  // Sunday overtime. Any shortfall is added to the last shift that day as a
  // synthetic overtime segment at the Sunday overtime rate.
  const sundayMinimum = award.overtime.sundayMinimum;
  if (sundayMinimum != null) {
    const sundayOTTier = award.overtime.tiers.find(t => t.on === "sunday");
    if (sundayOTTier != null) {
      const sundayPercent = input.employmentType === "casual"
        ? sundayOTTier.casualPercent
        : sundayOTTier.permanentPercent;
      // Map the daily OT sums by date, keeping just Sundays
      for (const [date, otHours] of dailyOvertime.entries()) {
        if (otHours <= 1e-9 || otHours >= sundayMinimum.hours) continue;
        const jsDay = new Date(`${date}T00:00:00Z`).getUTCDay();
        if (jsDay !== 0) continue;
        const shortfall = sundayMinimum.hours - otHours;
        // Find the last shift on this date to attach the shortfall to
        let lastIdx = -1;
        for (let i = results.length - 1; i >= 0; i--) {
          if (results[i]!.shift.shiftDate === date) { lastIdx = i; break; }
        }
        if (lastIdx === -1) continue;
        const target = results[lastIdx]!;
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
        results[lastIdx] = {
          ...target,
          segments: [...target.segments, syntheticSegment],
          overtimeHours: target.overtimeHours + shortfall,
          overtimeCents: target.overtimeCents + shortfallCents,
          totalCents: target.totalCents + shortfallCents,
        };
        dailyOvertime.set(date, otHours + shortfall);
        flags.push({
          kind: "sundayMinimumOvertime",
          date,
          detail: `Sunday overtime topped up from ${otHours.toFixed(2)}h to ${sundayMinimum.hours}h`,
        });
      }
    }
  }

  // Flags: day past the applicable daily limit, long day used, long day
  // candidate (another day over the base limit that didn't get the long day),
  // week past the weekly limit.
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
    if (
      longDayRule != null &&
      date !== longDayDate &&
      hours > baseDailyLimit &&
      hours <= longDayRule.hours
    ) {
      flags.push({
        kind: "longDayCandidate",
        date,
        detail: `${date} could use the long day exemption up to ${longDayRule.hours}h`,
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
  // Fast Food: flag each date that was treated as all overtime because it was
  // past the days-per-week cap.
  if (daysPerWeekTrigger != null) {
    for (const date of distinctDates) {
      if (isAllOvertimeDay(date)) {
        flags.push({
          kind: "pastDaysPerWeek",
          date,
          detail: `${date} is day ${dayOrdinalByDate.get(date)} of the week, past ${daysPerWeekTrigger.days} days`,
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
  const allowances = [...baseAllowanceLines, ...mealAllowanceLines];
  const allowanceCentsTotal = allowances.reduce((sum, a) => sum + a.cents, 0);
  const grandTotalCents = results.reduce((sum, r) => sum + r.totalCents, 0) + allowanceCentsTotal;

  const superCents = roundCents(ordinaryCentsTotal * SUPER_PERCENT / 100);

  return {
    shifts: results,
    ordinaryHoursTotal: results.reduce((sum, r) => sum + r.ordinaryHours, 0),
    overtimeHoursTotal: results.reduce((sum, r) => sum + r.overtimeHours, 0),
    ordinaryCentsTotal,
    overtimeCentsTotal,
    allowanceCentsTotal,
    allowances,
    grandTotalCents,
    superCents,
    flags,
  };
}

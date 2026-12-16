// Costs a whole roster week for one person. Takes every shift, decides which
// hours are ordinary and which are overtime, applies overtime rates, and rolls
// up to a weekly total plus a separate super line.
//
// Overtime triggers covered here:
//   - weekly ordinary cap (38 hours by default, both awards)
//   - daily ordinary cap (Retail 9, Fast Food 11). The long day exemption is
//     flagged for manual review (see flags below), not auto applied.
//
// Not covered yet (noted for push 3):
//   - outside the span of ordinary hours (Retail only; needs a store span setting)
//   - part time past agreed daily hours (needs a per shift agreed hours field)
//   - before rostered start or after rostered finish (Eebra has no partial roster)
//   - more than 5 days a week (Fast Food) and 6 consecutive days (Retail)
//   - Fast Food Sunday overtime 4 hour minimum when not adjacent to ordinary
//   - Retail long day up to 11 ordinary hours on one day per week
//
// Super is added as a separate line, 12 percent of ordinary time earnings
// (base plus loadings plus penalties, NOT overtime). Per Ticket 7 scope.

import type { EmploymentType } from "../types.ts";
import type {
  AwardCode,
  AwardData,
  CalendarDate,
  ClockTime,
  OvertimeTier,
} from "./award-types.ts";
import { awardByCode, resolveBaseRate } from "./base-rate.ts";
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
  grandTotalCents: number;
  // Super at SUPER_PERCENT of ordinary earnings
  superCents: number;
  flags: WeekFlag[];
}

export interface WeekFlag {
  kind: "pastDailyLimit" | "pastWeeklyLimit" | "longDayCandidate" | "sundayMinimumOvertime";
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

// Rolls up a week of shifts into one person's cost. Shifts may arrive in any
// order; the engine sorts them before running overtime maths.
export function costWeek(input: WeekCostInput): WeekCostResult {
  const award = awardByCode(input.awardCode);
  const regions = input.includeRegions ?? new Set<string>();
  const weeklyLimit = award.ordinaryHours.fullTimeWeeklyHours;
  const dailyLimit = award.ordinaryHours.maxDailyHours;

  const sorted = [...input.shifts].sort(compareShifts);

  let weeklyOrdinary = 0;
  const dailyOrdinary = new Map<string, number>();
  const dailyOvertime = new Map<string, number>();
  const dailyTotalPaid = new Map<string, number>();
  const flags: WeekFlag[] = [];

  const results: WeekShiftCost[] = [];

  for (const shift of sorted) {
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
    const shiftResult = costShift(costInput);

    const paidHours = shiftResult.paidHours;
    const dayUsed = dailyOrdinary.get(shift.shiftDate) ?? 0;
    const dayRemaining = Math.max(0, dailyLimit - dayUsed);
    const weekRemaining = Math.max(0, weeklyLimit - weeklyOrdinary);
    const ordinaryHours = Math.min(paidHours, dayRemaining, weekRemaining);
    const overtimeHours = paidHours - ordinaryHours;

    dailyOrdinary.set(shift.shiftDate, dayUsed + ordinaryHours);
    weeklyOrdinary += ordinaryHours;
    const dayTotalPaid = (dailyTotalPaid.get(shift.shiftDate) ?? 0) + paidHours;
    dailyTotalPaid.set(shift.shiftDate, dayTotalPaid);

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

  // Flags: day past the daily limit, week past the weekly limit, long day
  // candidate (one day with 9 < hours <= 11 may be swapped to long day).
  for (const [date, hours] of dailyTotalPaid.entries()) {
    if (hours > dailyLimit) {
      flags.push({
        kind: "pastDailyLimit",
        date,
        detail: `${hours.toFixed(2)}h on ${date}, limit ${dailyLimit}h`,
      });
      if (
        award.ordinaryHours.longDay != null &&
        hours <= award.ordinaryHours.longDay.hours
      ) {
        flags.push({
          kind: "longDayCandidate",
          date,
          detail: `${date} could use the long day exemption up to ${award.ordinaryHours.longDay.hours}h`,
        });
      }
    }
  }
  if (weeklyOrdinary + [...dailyOvertime.values()].reduce((a, b) => a + b, 0) > weeklyLimit) {
    flags.push({
      kind: "pastWeeklyLimit",
      detail: `Past ${weeklyLimit}h of ordinary this week`,
    });
  }

  const ordinaryCentsTotal = results.reduce((sum, r) => sum + r.ordinaryCents - r.breakDeductionCents, 0);
  const overtimeCentsTotal = results.reduce((sum, r) => sum + r.overtimeCents, 0);
  const grandTotalCents = results.reduce((sum, r) => sum + r.totalCents, 0);

  const superCents = roundCents(ordinaryCentsTotal * SUPER_PERCENT / 100);

  return {
    shifts: results,
    ordinaryHoursTotal: results.reduce((sum, r) => sum + r.ordinaryHours, 0),
    overtimeHoursTotal: results.reduce((sum, r) => sum + r.overtimeHours, 0),
    ordinaryCentsTotal,
    overtimeCentsTotal,
    grandTotalCents,
    superCents,
    flags,
  };
}

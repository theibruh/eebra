// Splits a shift into time bands and applies penalty rates to each band.
// Returns one segment per band with hours, the percentage applied and the pay
// in cents. The total is the sum of the segments. Pure, runs in the browser
// and the backend.
//
// What this covers: ordinary hours with penalty rates (weekday evening, late
// night, Saturday, Sunday and public holiday), shifts that cross midnight and
// public holiday boundaries, Fast Food Level 1's Sunday oddity, part day
// holiday windows (NT, QLD, SA Christmas Eve and New Year's Eve).
//
// What it does not do yet: overtime triggers (step 5), rest and meal breaks
// (step 5), allowances (step 5), shiftwork rates (step 6). A caller that
// needs them layers them on the segments this returns.

import type { EmploymentType, WeekdayKey } from "../types.ts";
import type {
  AwardCode,
  AwardData,
  CalendarDate,
  ClockTime,
  PenaltyBand,
} from "./award-types.ts";
import type { ApprenticeInput, BaseRateResult } from "./base-rate.ts";
import { awardByCode, resolveBaseRate } from "./base-rate.ts";
import { clockChangesBetween, realHoursBetween } from "./daylight-saving.ts";
import type { Jurisdiction } from "./public-holidays.ts";
import { holidaysOn } from "./public-holidays.ts";

const MS_PER_HOUR = 3_600_000;
const MS_PER_MINUTE = 60_000;

export interface ShiftCostInput {
  awardCode: AwardCode;
  classificationId: string;
  // The roster week's start date. Rate tables are picked by this date.
  payPeriodStart: CalendarDate;
  // The day the shift starts
  shiftDate: CalendarDate;
  startTime: ClockTime;
  endTime: ClockTime;
  // Zero or more unpaid minutes. The engine deducts them at the lowest penalty
  // percent applying during the shift, which is the employer's worst case.
  unpaidBreakMinutes?: number;
  dateOfBirth: CalendarDate | null;
  startDate: CalendarDate | null;
  employmentType: EmploymentType;
  // Which public holiday list to use
  jurisdiction: Jurisdiction;
  // Regions the store opts in to. Null means every region applies.
  includeRegions?: ReadonlySet<string> | null;
  // Retail apprentices only, see resolveBaseRate
  apprentice?: ApprenticeInput | null;
  // Restaurant and Hospitality juniors paid the adult rate, see resolveBaseRate
  servesAlcohol?: boolean;
  tradeQualified?: boolean;
}

export interface ShiftSegment {
  // Calendar date and clock time when this segment begins
  fromDate: CalendarDate;
  fromTime: ClockTime;
  toDate: CalendarDate;
  toTime: ClockTime;
  // Decimal hours worked in this segment, break minutes not yet deducted
  hours: number;
  // Which band matched. null means ordinary (no penalty)
  bandId: string | null;
  bandLabel: string;
  // Percent applied, as printed in the award (125 means 125 percent)
  percent: number;
  // Pay for this segment in cents before break deduction
  cents: number;
}

export interface ShiftCostResult {
  base: BaseRateResult;
  segments: ShiftSegment[];
  // Decimal hours worked, equals the sum of segment hours
  grossHours: number;
  // Decimal hours paid, equals grossHours minus unpaid breaks
  paidHours: number;
  // Total pay in cents, including the break deduction
  totalCents: number;
  // Cents deducted for unpaid breaks
  breakDeductionCents: number;
  // True if any part of the shift fell on a public holiday
  touchedPublicHoliday: boolean;
}

function roundCents(value: number): number {
  return Math.round(value);
}

function utcFromDateTime(date: CalendarDate, time: ClockTime): Date {
  if (time === "24:00") {
    const next = new Date(`${date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return next;
  }
  return new Date(`${date}T${time}:00Z`);
}

function utcToCalendarDate(d: Date): CalendarDate {
  return d.toISOString().slice(0, 10);
}

function utcToClockTime(d: Date): ClockTime {
  return d.toISOString().slice(11, 16);
}

// A segment ending exactly at midnight is shown as 24:00 on the day it ran,
// so toDate and toTime read back to the same moment.
function endsAtMidnight(d: Date): boolean {
  return d.getUTCHours() === 0 && d.getUTCMinutes() === 0;
}

function segmentEndDate(to: Date): CalendarDate {
  return endsAtMidnight(to) ? utcToCalendarDate(new Date(to.getTime() - 1)) : utcToCalendarDate(to);
}

function segmentEndTime(to: Date): ClockTime {
  return endsAtMidnight(to) ? "24:00" : utcToClockTime(to);
}

function startOfUtcDay(d: Date): Date {
  const copy = new Date(d.getTime());
  copy.setUTCHours(0, 0, 0, 0);
  return copy;
}

function addDays(d: Date, days: number): Date {
  const copy = new Date(d.getTime());
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

function isoWeekdayOf(d: Date): WeekdayKey {
  const js = d.getUTCDay();
  return (js === 0 ? "7" : String(js)) as WeekdayKey;
}

// Returns the bands that could apply on this date in this jurisdiction, with
// each band's from and to resolved to UTC Date instances.
interface ResolvedBand {
  band: PenaltyBand;
  from: Date;
  to: Date;
  // Priority: higher wins when overlapping bands apply to the same moment
  priority: number;
}

function resolveBandsOnDay(
  award: AwardData,
  classificationId: string,
  dayStart: Date,
  jurisdiction: Jurisdiction,
  includeRegions: ReadonlySet<string> | null,
): ResolvedBand[] {
  const date = utcToCalendarDate(dayStart);
  const weekday = isoWeekdayOf(dayStart);
  const resolved: ResolvedBand[] = [];

  // Public holiday bands apply during the PH window
  const holidays = holidaysOn(date, jurisdiction, includeRegions);
  const wholeDayHoliday = holidays.some(h => h.partDay === undefined);
  const partDayHolidays = holidays.filter(h => h.partDay !== undefined);

  const dayStartMs = dayStart.getTime();
  const dayEndMs = dayStartMs + 24 * MS_PER_HOUR;

  for (const band of award.penalties) {
    if (band.classificationIds != null && !band.classificationIds.includes(classificationId)) continue;

    if (band.on.kind === "publicHoliday") {
      if (wholeDayHoliday) {
        resolved.push({
          band,
          from: new Date(dayStartMs),
          to: new Date(dayEndMs),
          priority: 100,
        });
      }
      for (const h of partDayHolidays) {
        const from = utcFromDateTime(date, h.partDay!.from);
        const to = utcFromDateTime(date, h.partDay!.to);
        resolved.push({ band, from, to, priority: 100 });
      }
    } else if (band.on.kind === "weekdays") {
      if (!band.on.days.includes(weekday)) continue;
      const from = utcFromDateTime(date, band.from);
      const to = utcFromDateTime(date, band.to);
      // A longer band at the same priority is preferred; a more specific band
      // (narrower time window) wins. We tag whole-day bands at priority 10 and
      // narrow windows at 20 so the narrow one wins when they overlap.
      const coversWholeDay = from.getTime() === dayStartMs && to.getTime() === dayEndMs;
      resolved.push({ band, from, to, priority: coversWholeDay ? 10 : 20 });
    }
  }

  return resolved;
}

// At a point in time, find the band with the highest priority that covers it.
// If no band matches, returns null (ordinary rate).
function bandAt(resolved: ResolvedBand[], moment: Date): ResolvedBand | null {
  let best: ResolvedBand | null = null;
  for (const r of resolved) {
    if (moment < r.from || moment >= r.to) continue;
    if (!best || r.priority > best.priority) best = r;
  }
  return best;
}

function ordinaryPercent(employmentType: EmploymentType, award: AwardData): number {
  return employmentType === "casual" ? 100 + award.casualLoading.percent : 100;
}

function percentFor(band: PenaltyBand, employmentType: EmploymentType): number {
  return employmentType === "casual" ? band.casualPercent : band.permanentPercent;
}

// Splits a shift into one segment per band and returns the full cost.
export function costShift(input: ShiftCostInput): ShiftCostResult {
  const base = resolveBaseRate({
    awardCode: input.awardCode,
    classificationId: input.classificationId,
    payPeriodStart: input.payPeriodStart,
    shiftDate: input.shiftDate,
    dateOfBirth: input.dateOfBirth,
    startDate: input.startDate,
    employmentType: input.employmentType,
    apprentice: input.apprentice ?? null,
    servesAlcohol: input.servesAlcohol,
    tradeQualified: input.tradeQualified,
  });
  const award = awardByCode(input.awardCode);

  // The same start and finish would read as a 24 hour shift. Shift templates
  // already refuse it, so reaching here means bad input.
  if (input.startTime === input.endTime) {
    throw new Error(`A shift can't start and finish at the same time (${input.startTime} on ${input.shiftDate})`);
  }

  const shiftStart = utcFromDateTime(input.shiftDate, input.startTime);
  let shiftEnd = utcFromDateTime(input.shiftDate, input.endTime);
  if (shiftEnd.getTime() <= shiftStart.getTime()) shiftEnd = addDays(shiftEnd, 1);

  // Default excludes every regional holiday, because most stores are outside
  // the regions. A Brisbane store opts in by passing `includeRegions: new
  // Set(["brisbane"])`.
  const regions: ReadonlySet<string> = input.includeRegions ?? new Set<string>();

  // Collect all boundaries that might split the shift
  const boundarySet = new Set<number>();
  boundarySet.add(shiftStart.getTime());
  boundarySet.add(shiftEnd.getTime());

  // Every midnight between shiftStart and shiftEnd
  let dayCursor = startOfUtcDay(shiftStart);
  while (dayCursor.getTime() < shiftEnd.getTime()) {
    if (dayCursor.getTime() > shiftStart.getTime()) boundarySet.add(dayCursor.getTime());
    const resolved = resolveBandsOnDay(award, input.classificationId, dayCursor, input.jurisdiction, regions);
    for (const r of resolved) {
      boundarySet.add(r.from.getTime());
      boundarySet.add(r.to.getTime());
    }
    dayCursor = addDays(dayCursor, 1);
  }
  // Daylight saving: the clock hour that is skipped or repeated is its own piece
  for (const c of clockChangesBetween(shiftStart.getTime(), shiftEnd.getTime(), input.jurisdiction)) {
    boundarySet.add(c.fromMs);
    boundarySet.add(c.toMs);
  }

  const boundaries = [...boundarySet]
    .filter(ms => ms >= shiftStart.getTime() && ms <= shiftEnd.getTime())
    .sort((a, b) => a - b);

  // Build segments, merging consecutive segments that share the same band
  const segments: ShiftSegment[] = [];
  let touchedPublicHoliday = false;

  // Cache resolved bands per calendar day so we don't recompute
  const perDayCache = new Map<string, ResolvedBand[]>();
  function resolvedForMoment(moment: Date): ResolvedBand[] {
    const date = utcToCalendarDate(startOfUtcDay(moment));
    let cached = perDayCache.get(date);
    if (cached === undefined) {
      cached = resolveBandsOnDay(award, input.classificationId, startOfUtcDay(moment), input.jurisdiction, regions);
      perDayCache.set(date, cached);
    }
    return cached;
  }

  for (let i = 0; i < boundaries.length - 1; i++) {
    const a = boundaries[i]!;
    const b = boundaries[i + 1]!;
    if (b <= a) continue;
    const from = new Date(a);
    const to = new Date(b);
    const middle = new Date((a + b) / 2);
    const resolved = resolvedForMoment(middle);
    const match = bandAt(resolved, middle);

    if (match && match.band.on.kind === "publicHoliday") touchedPublicHoliday = true;

    // Real hours, so a skipped clock hour counts 0 and a repeated one counts 2
    const hours = realHoursBetween(a, b, input.jurisdiction);
    if (hours <= 0) continue;
    const percent = match ? percentFor(match.band, input.employmentType) : ordinaryPercent(input.employmentType, award);
    const cents = roundCents(base.permanentHourlyCents * percent * hours / 100);

    // Merge with previous segment if same band and continuous
    const prev = segments[segments.length - 1];
    if (prev != null && prev.bandId === (match?.band.id ?? null) && prev.percent === percent) {
      const nextHours = prev.hours + hours;
      // Recompute from scratch to avoid cumulative rounding drift
      const newCents = roundCents(base.permanentHourlyCents * percent * nextHours / 100);
      prev.toDate = segmentEndDate(to);
      prev.toTime = segmentEndTime(to);
      prev.hours = nextHours;
      prev.cents = newCents;
    } else {
      segments.push({
        fromDate: utcToCalendarDate(from),
        fromTime: utcToClockTime(from),
        toDate: segmentEndDate(to),
        toTime: segmentEndTime(to),
        hours,
        bandId: match?.band.id ?? null,
        bandLabel: match?.band.label ?? "Ordinary",
        percent,
        cents,
      });
    }
  }

  const grossHours = realHoursBetween(shiftStart.getTime(), shiftEnd.getTime(), input.jurisdiction);
  const grossCents = segments.reduce((sum, s) => sum + s.cents, 0);

  // Break deduction: deducted at the lowest percent the shift touches, which is
  // the employer's worst case. This matches a meal break scheduled at the point
  // of the day with the lowest penalty.
  const breakMinutes = Math.max(0, input.unpaidBreakMinutes ?? 0);
  const breakHours = breakMinutes / 60;
  // A break as long as the shift or longer would leave nothing (or less than
  // nothing) paid. Shift templates already refuse it.
  if (breakMinutes > 0 && breakHours >= grossHours) {
    throw new Error(`The unpaid break (${breakMinutes} minutes) must be shorter than the shift on ${input.shiftDate}`);
  }
  const lowestPercent = segments.length === 0 ? 100 : Math.min(...segments.map(s => s.percent));
  const breakDeductionCents = roundCents(base.permanentHourlyCents * lowestPercent * breakHours / 100);
  const paidHours = Math.max(0, grossHours - breakHours);
  const totalCents = grossCents - breakDeductionCents;

  return {
    base,
    segments,
    grossHours,
    paidHours,
    totalCents,
    breakDeductionCents,
    touchedPublicHoliday,
  };
}

// Standing shifts: each person's usual week, and the plan for copying it into a roster week.
// Pure, so the fill route and the browser use the same rules, and it is unit tested.
import { WEEKDAY_KEYS, type OpeningHours, type StandingShifts, type WeekdayKey } from "./types.ts";
import { isoWeekday } from "./roster-week.ts";
import { isDayOffOn, type DayOffPattern } from "./staff-wage-settings.ts";
import { timeOffOn, type TimeOffItem } from "./staff-requests.ts";
import {
  availabilityIsMustFix,
  shiftInsideAvailability,
  type AvailabilityPattern,
  type AvailabilityPerson,
  type WeekAvailability,
} from "./staff-availability.ts";
import { minuteOfDay } from "./shift-math.ts";

// Every weekday present and null, for people with no standing shifts yet
export function emptyStandingShifts(): StandingShifts {
  return { "1": null, "2": null, "3": null, "4": null, "5": null, "6": null, "7": null };
}

// Older records have no field, and a stored map may miss days, so always hand back all seven
export function normalizeStandingShifts(stored: Partial<StandingShifts> | null | undefined): StandingShifts {
  const full = emptyStandingShifts();
  if (!stored) return full;
  for (const key of WEEKDAY_KEYS) {
    const templateId = stored[key];
    full[key] = typeof templateId === "string" ? templateId : null;
  }
  return full;
}

export function weekdayKeyOf(calendarDate: string): WeekdayKey {
  return String(isoWeekday(calendarDate)) as WeekdayKey;
}

// Why a standing shift was not copied into the week
// timeOff: an approved leave or can't work request covers the day (a request still waiting doesn't stop the fill).
// outsideAvailability: the shift falls outside the hours the person's approved availability allows that day.
export type FillSkipReason = "past" | "closed" | "dayOff" | "timeOff" | "filled" | "templateRemoved" | "outsideAvailability";

export interface PlannedShift {
  date: string;
  staffId: string;
  templateId: string;
}

export interface SkippedShift extends PlannedShift {
  reason: FillSkipReason;
}

export interface StandingFillInput {
  // The seven dates of the roster week
  days: string[];
  // Days before this are never filled
  today: string;
  // Null means hours are not set, so every day counts as open
  openingHours: OpeningHours | null;
  // dayOffPattern: their rostered days off, only when it counts under the store's award (see dayOffPatternThatCounts)
  staff: Array<{ staffId: string; standingShifts: StandingShifts | null | undefined; dayOffPattern?: DayOffPattern | null }>;
  // Templates that still exist in the store, with their times for the availability check
  templates: ReadonlyMap<string, StandingTemplateTimes>;
  // Time off touching the week. Only approved requests stop a fill.
  timeOff: readonly TimeOffItem[];
  // Approved availability patterns only (pending, rejected and cancelled changes left out by the caller)
  availability: readonly AvailabilityPattern[];
  // Cells that already hold a shift, keyed with fillCellKey
  filledCells: ReadonlySet<string>;
}

export interface StandingTemplateTimes {
  startTime: string;
  endTime: string;
}

export function fillCellKey(date: string, staffId: string): string {
  return `${date}|${staffId}`;
}

// Works out which empty cells the standing shifts fill, and why the rest are skipped.
// Shifts already on the roster are never replaced.
export function planStandingFill(input: StandingFillInput): { add: PlannedShift[]; skipped: SkippedShift[] } {
  const add: PlannedShift[] = [];
  const skipped: SkippedShift[] = [];

  for (const member of input.staff) {
    const pattern = normalizeStandingShifts(member.standingShifts);
    for (const date of input.days) {
      const weekdayKey = weekdayKeyOf(date);
      const templateId = pattern[weekdayKey];
      if (templateId === null) continue;

      const planned = { date, staffId: member.staffId, templateId };
      let reason: FillSkipReason | null = null;
      if (date < input.today) reason = "past";
      else if (input.openingHours && input.openingHours[weekdayKey] === null) reason = "closed";
      // A cell already holding a shift is reported as filled first: the fill never touches it, whatever the reason
      else if (input.filledCells.has(fillCellKey(date, member.staffId))) reason = "filled";
      else if (isDayOffOn(member.dayOffPattern ?? null, date)) reason = "dayOff";
      else if (timeOffOn(input.timeOff, member.staffId, date)?.status === "approved") reason = "timeOff";
      else {
        const template = input.templates.get(templateId);
        if (!template) reason = "templateRemoved";
        else if (
          !shiftInsideAvailability(
            { staffId: member.staffId, date, startTime: template.startTime, endTime: template.endTime },
            input.availability,
          )
        ) {
          reason = "outsideAvailability";
        }
      }

      if (reason) skipped.push({ ...planned, reason });
      else add.push(planned);
    }
  }
  return { add, skipped };
}

// A note for a standing shift that falls outside the person's approved availability. fromDate is null when
// the pattern in force today already rules it out, or the date a later approved change starts to.
export interface StandingAvailabilityNote {
  staffId: string;
  dayKey: WeekdayKey;
  severity: "mustFix" | "check";
  fromDate: string | null;
}

const MINUTES_IN_DAY = 24 * 60;

function windowMinutes(days: WeekAvailability, dayKey: WeekdayKey): { from: number; to: number } | null {
  const window = days[dayKey];
  if (window === null) return null;
  return { from: minuteOfDay(window.from), to: window.to === "24:00" ? MINUTES_IN_DAY : minuteOfDay(window.to) };
}

function nextDayKey(dayKey: WeekdayKey): WeekdayKey {
  return String((Number(dayKey) % 7) + 1) as WeekdayKey;
}

// True when a usual shift on that weekday sits inside one weekly pattern. A shift past midnight has its
// second part checked against the next weekday of the same pattern.
export function standingShiftFitsPattern(days: WeekAvailability, dayKey: WeekdayKey, times: StandingTemplateTimes): boolean {
  const start = minuteOfDay(times.startTime);
  const end = minuteOfDay(times.endTime);
  const pastMidnight = end <= start;
  const first = windowMinutes(days, dayKey);
  if (first === null || start < first.from || (pastMidnight ? MINUTES_IN_DAY : end) > first.to) return false;
  if (pastMidnight && end > 0) {
    const second = windowMinutes(days, nextDayKey(dayKey));
    if (second === null || second.from > 0 || end > second.to) return false;
  }
  return true;
}

// For the Standing shifts tab: every usual shift that clashes with the availability in force today, or with
// an approved change that starts later. A weekly habit, so this looks at weekdays, not real dates.
// A deleted template or a person with nothing on record gets no note.
export function standingAvailabilityNotes(input: {
  today: string;
  staff: ReadonlyArray<AvailabilityPerson & { standingShifts: StandingShifts | null | undefined }>;
  templates: ReadonlyMap<string, StandingTemplateTimes>;
  availability: readonly AvailabilityPattern[];
  awardCode: string | null;
}): StandingAvailabilityNote[] {
  const notes: StandingAvailabilityNote[] = [];
  for (const member of input.staff) {
    const own = input.availability
      .filter((pattern) => pattern.staffId === member.staffId)
      .sort((left, right) => left.effectiveFrom.localeCompare(right.effectiveFrom));
    // The pattern in force today, then each approved change still to come, in date order
    const current = own.filter((pattern) => pattern.effectiveFrom <= input.today).at(-1);
    const relevant = [...(current ? [current] : []), ...own.filter((pattern) => pattern.effectiveFrom > input.today)];
    if (relevant.length === 0) continue;
    const pattern = normalizeStandingShifts(member.standingShifts);
    const severity = availabilityIsMustFix(member.employmentType, input.awardCode) ? "mustFix" : "check";
    for (const dayKey of WEEKDAY_KEYS) {
      const templateId = pattern[dayKey];
      const times = templateId === null ? undefined : input.templates.get(templateId);
      if (!times) continue;
      const clash = relevant.find((candidate) => !standingShiftFitsPattern(candidate.days, dayKey, times));
      if (!clash) continue;
      notes.push({
        staffId: member.staffId,
        dayKey,
        severity,
        fromDate: clash.effectiveFrom > input.today ? clash.effectiveFrom : null,
      });
    }
  }
  return notes;
}

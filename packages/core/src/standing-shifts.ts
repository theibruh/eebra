// Standing shifts: each person's usual week, and the plan for copying it into a roster week.
// Pure, so the fill route and the browser use the same rules, and it is unit tested.
import { WEEKDAY_KEYS, type OpeningHours, type StandingShifts, type WeekdayKey } from "./types.ts";
import { isoWeekday } from "./roster-week.ts";
import { isDayOffOn, type DayOffPattern } from "./staff-wage-settings.ts";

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
export type FillSkipReason = "past" | "closed" | "dayOff" | "filled" | "templateRemoved";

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
  // Templates that still exist in the store
  templateIds: ReadonlySet<string>;
  // Cells that already hold a shift, keyed with fillCellKey
  filledCells: ReadonlySet<string>;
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
      else if (isDayOffOn(member.dayOffPattern ?? null, date)) reason = "dayOff";
      else if (input.filledCells.has(fillCellKey(date, member.staffId))) reason = "filled";
      else if (!input.templateIds.has(templateId)) reason = "templateRemoved";

      if (reason) skipped.push({ ...planned, reason });
      else add.push(planned);
    }
  }
  return { add, skipped };
}

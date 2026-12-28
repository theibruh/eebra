// What the Roster page and its boxes work with: the loaded week, and small functions that turn it into words. No React.
import { formatClockTime, formatDuration, minuteOfDay } from "@eebra/core/shift-math";
import { isoWeekday } from "@eebra/core/roster-week";
import type { DayOpeningHours, OpeningHours, WeekdayKey } from "@eebra/core/types";
import type { DayCover } from "@eebra/core/cover-check";
import { dayListWords, describeGap } from "@eebra/core/cover-words";
import { fillSkipCounts, type SkippedShift } from "@eebra/core/standing-shifts";
import type { FillPlan } from "../RosterFill";
import type { PersonCost } from "@eebra/core/roster-cost";
import type { RosterWarning } from "@eebra/core/roster-rules";
import type { AvailabilityPattern } from "@eebra/core/staff-availability";
import type { TimeOffItem } from "@eebra/core/staff-requests";
import type { AbsenceReason } from "@eebra/core/shift-absence";
import type { AbsenceCost } from "@eebra/core/roster-cost";
import type { NearbyShiftView, RosterShiftView, RosterWeekStatusView, RosterWeekView, ShiftTemplateView, StaffView } from "../../api-client";

export type LoadPhase = "loading" | "ready" | "failed";

// Each loaded result remembers what it was loaded for, so a slow reply never shows under the wrong store or week
export interface TeamData {
  storeId: string;
  phase: LoadPhase;
  failure: string;
  staff: StaffView[];
  templates: ShiftTemplateView[];
}

export interface WeekData {
  key: string;
  phase: LoadPhase;
  failure: string;
  shifts: RosterShiftView[];
  previousOvernight: RosterShiftView[];
  // Shifts from three weeks before to the week after, for the wage estimate only
  nearbyShifts: NearbyShiftView[];
  // Approved and waiting time off that touches the week
  timeOff: TimeOffItem[];
  // Approved availability patterns in force this week
  availability: AvailabilityPattern[];
  // Draft, published or locked, with the published copy
  lifecycle: RosterWeekStatusView;
}

export const NO_LIFECYCLE: RosterWeekStatusView = { status: null, updatedAt: null, published: null, lockedAt: null, lockedByEmail: null };

export function lifecycleOf(fetched: RosterWeekStatusView): RosterWeekStatusView {
  return {
    status: fetched.status,
    updatedAt: fetched.updatedAt,
    published: fetched.published,
    lockedAt: fetched.lockedAt,
    lockedByEmail: fetched.lockedByEmail,
  };
}

// The parts of a loaded week the page keeps
export function weekPartsOf(fetched: RosterWeekView) {
  return {
    shifts: fetched.shifts,
    previousOvernight: fetched.previousOvernight,
    nearbyShifts: fetched.nearbyShifts,
    timeOff: fetched.timeOff ?? [],
    availability: fetched.availability ?? [],
    lifecycle: lifecycleOf(fetched),
  };
}

export const NO_TEAM: TeamData = { storeId: "", phase: "loading", failure: "", staff: [], templates: [] };
export const NO_WEEK: WeekData = {
  key: "",
  phase: "loading",
  failure: "",
  shifts: [],
  previousOvernight: [],
  nearbyShifts: [],
  timeOff: [],
  availability: [],
  lifecycle: NO_LIFECYCLE,
};

// The cell's copy of a shift no longer matches any template, so it needs its own option in the list
export const SAVED_COPY = "saved";
// Picker options for sick calls. Template ids are ULIDs, so these can never clash with one.
export const ABSENCE_NEW = "absence:new";
export const ABSENCE_SHOWN = "absence:shown";
export const ABSENCE_DETAILS = "absence:details";
export const ABSENCE_UNDO = "absence:undo";
// Opens the box for a shift's own times, breaks and note: for an empty box, or for the shift already there
export const OTHER_TIMES = "times:new";
export const CHANGE_SHIFT = "times:change";

// What an absent shift costs, in a few words for the block and the box
export function absenceCostText(cost: AbsenceCost): string {
  if (cost.publicHoliday) return `Public holiday pay ${formatCents(cost.leaveCents)}`;
  if (cost.paid) return `Paid leave ${formatCents(cost.leaveCents)}`;
  return cost.unpaidBecause === "casual" ? "Casual, unpaid" : "Unpaid";
}

export function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

// Today on this device's clock as YYYY-MM-DD
export function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

// "Added 10 shifts. Skipped 2: 1 already filled, 1 on approved time off."
export function describeFill(addedCount: number, skipped: SkippedShift[]): string {
  const added = addedCount === 1 ? "Added 1 shift." : `Added ${addedCount} shifts.`;
  if (skipped.length === 0) return added;
  return `${added} Skipped ${skipped.length}: ${fillSkipCounts(skipped)}.`;
}

// Whole weeks from one week start to another, both YYYY-MM-DD
export function weeksBetween(fromWeekStart: string, toWeekStart: string): number {
  const dayCount = (Date.parse(`${toWeekStart}T00:00:00Z`) - Date.parse(`${fromWeekStart}T00:00:00Z`)) / 86_400_000;
  return Math.round(dayCount / 7);
}

// Everything about the week's shifts that a suggestion depends on, so a suggestion made on an older roster
// is never applied
export function shiftsSignatureOf(list: readonly RosterShiftView[]): string {
  return list
    .map((shift) =>
      [shift.date, shift.staffId, shift.templateId, shift.startTime, shift.endTime, shift.absence ? "away" : "", shift.coversStaffId ?? "", shift.updatedAt].join("|"),
    )
    .sort()
    .join(";");
}

export function cellKey(staffId: string, date: string): string {
  return `${staffId}|${date}`;
}

export function formatTimes(shift: RosterShiftView): string {
  return `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}${
    shift.crossesMidnight ? " (next day)" : ""
  }`;
}

export function sumMinutes(shifts: RosterShiftView[]): number {
  return shifts.reduce((total, shift) => total + shift.paidMinutes, 0);
}

export function hoursForDay(hours: OpeningHours, calendarDate: string): DayOpeningHours | null {
  return hours[String(isoWeekday(calendarDate)) as WeekdayKey];
}

// Keeps the header short. The week banner lists every gap in full.
export const HEADER_GAP_LIMIT = 2;

export function coverLine(cover: DayCover): string {
  if (cover.gaps.length === 0) return "Covered";
  const shown = cover.gaps.slice(0, HEADER_GAP_LIMIT).map((gap) => describeGap(gap, cover.minStaff));
  const hidden = cover.gaps.length - shown.length;
  return hidden > 0 ? `${shown.join(", ")} and ${hidden} more` : shown.join(", ");
}

export const COVER_TONES: Record<DayCover["status"], string> = {
  closed: "",
  covered: "rosterCoverOk",
  short: "rosterCoverShort",
  uncovered: "rosterCoverBad",
};

export const STRIP_TONES: Record<StripPiece["kind"], string> = {
  ok: "rosterStripOk",
  short: "rosterStripShort",
  none: "rosterStripNone",
};

export interface StripPiece {
  kind: "ok" | "none" | "short";
  share: number;
}

// Splits the opening hours into covered and gap pieces, each sized as a share of the day
export function stripPieces(cover: DayCover, day: DayOpeningHours): StripPiece[] {
  const openMinute = minuteOfDay(day.open);
  const closeMinute = minuteOfDay(day.close);
  const length = closeMinute - openMinute;
  const pieces: StripPiece[] = [];
  let cursor = openMinute;
  for (const gap of cover.gaps) {
    if (gap.startMinute > cursor) pieces.push({ kind: "ok", share: (gap.startMinute - cursor) / length });
    pieces.push({ kind: gap.level, share: (gap.endMinute - gap.startMinute) / length });
    cursor = gap.endMinute;
  }
  if (closeMinute > cursor) pieces.push({ kind: "ok", share: (closeMinute - cursor) / length });
  return pieces;
}

// Only a store with opening hours set can have closed days. Without hours every day is treated as open.
export function isClosedDay(hours: OpeningHours | null | undefined, calendarDate: string): boolean {
  if (!hours) return false;
  return hours[String(isoWeekday(calendarDate)) as WeekdayKey] === null;
}

export const MONEY = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });

// Money is kept in whole cents and shown with two decimals, like $1,128.70
export function formatCents(cents: number): string {
  return MONEY.format(cents / 100);
}

// Engine hours such as 1.5 shown the same way as rostered hours, like 1h 30m
export function formatEngineHours(hours: number): string {
  return formatDuration(Math.round(hours * 60));
}

// "classification level", or "employment type and classification level"
export function joinWithAnd(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

// Why a person with shifts this week has no cost, in a short line
export function notCostedReason(name: string, entry: PersonCost): string {
  if (entry.status === "missing") return `${name} has no ${joinWithAnd(entry.missing)}`;
  if (entry.status === "failed") return `${name}: ${entry.message}`;
  if (entry.status === "notCosted") return `${name}: ${entry.reason}`;
  return name;
}

export const NOTHING_TO_FILL: FillPlan = { add: [], skipped: [] };

// What the row of pills above the grid can open
export type WeekPanel = "cover" | "rules" | "costs" | "ticks" | "fill";

// A roster rule warning with the person's name, for the lists above the grid and under the phone day list
export type RosterRuleLine = RosterWarning & { fullName: string };

// What a rule list shows as one line: a warning, or the same break warning on several shifts
export interface RuleGroup {
  first: RosterRuleLine;
  who: string;
}

// A missing rest break or a break with nobody working is often the same on every shift, so people with the same one on
// the same days share a line. Everything else keeps its own.
export function groupRules(warnings: readonly RosterRuleLine[], withDates: boolean): RuleGroup[] {
  const collect = (lists: readonly RosterRuleLine[][], keyOf: (lines: RosterRuleLine[], index: number) => string) => {
    const groups = new Map<string, RosterRuleLine[]>();
    lists.forEach((lines, index) => {
      const key = keyOf(lines, index);
      groups.set(key, [...(groups.get(key) ?? []), ...lines]);
    });
    return [...groups.values()];
  };
  const shared = (line: RosterRuleLine) => line.kind === "restBreak" || line.kind === "breakCover";
  const datesOf = (lines: readonly RosterRuleLine[]) => [...new Set(lines.flatMap((line) => (line.date === null ? [] : [line.date])))].sort();
  const perPerson = collect(warnings.map((warning) => [warning]), ([line], index) => (shared(line!) ? `${line!.kind}|${line!.text}|${line!.staffId}` : String(index)));
  return collect(perPerson, (lines, index) => (shared(lines[0]!) ? `${lines[0]!.kind}|${lines[0]!.text}|${datesOf(lines).join()}` : String(index))).map((lines) => {
    const first = lines[0]!;
    const names = [...new Map(lines.map((line) => [line.staffId, line.fullName])).values()];
    const people = names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} others`;
    const dates = datesOf(lines);
    const day = dates.length > 0 ? dayListWords(dates) : "this week";
    return { first, who: withDates || first.date === null ? `${people}, ${day}` : people };
  });
}

// Shown under the grid on a wide screen, so the people beyond the first few stay one tap away
export const NOT_COSTED_SHOWN = 3;

export interface AbsenceBoxState {
  key: string;
  cell: string;
  editing: boolean;
  // Undo was asked for while someone covers the shift, so the box asks whether to remove their shift too
  confirmUndo: boolean;
  reason: AbsenceReason;
  note: string;
  paidLeave: boolean;
}

// The meal and rest breaks planned on a shift. A meal break is unpaid and a rest break is paid. A break may have a
// start time, or none ("any time"). The unpaid total the wage estimate uses is always the sum of the meal breaks, so
// planned times never change pay: once someone clocks, the clocked breaks decide. Pure, used by the API and the browser. What each award
// asks for is in break-rules.ts, kept apart so the kiosk never loads award data.
import { MINUTES_PER_DAY, formatClockTime, formatDuration, isClockTime, measureShift, minuteOfDay } from "./shift-math.ts";

export type BreakKind = "meal" | "rest";

export interface PlannedBreak {
  kind: BreakKind;
  minutes: number;
  // HH:MM on a 24 hour clock, or null for any time. On a shift past midnight 01:30 means the next morning.
  startTime: string | null;
}

// Two meal and two rest breaks are the most any award asks for, so this leaves room
export const PLANNED_BREAK_CEILING = 6;
export const BREAK_MINUTES_FLOOR = 5;
export const BREAK_MINUTES_CEILING = 120;
export const BREAK_KIND_LABELS: Record<BreakKind, string> = { meal: "Meal", rest: "Rest" };

export function unpaidMinutesOf(breaks: readonly PlannedBreak[]): number {
  return breaks.reduce((sum, one) => sum + (one.kind === "meal" ? one.minutes : 0), 0);
}

// Minutes from the start of the shift until a clock time on it. 01:30 on a 6pm shift is the next morning.
export function minutesIn(shiftStart: string, clockTime: string): number {
  return (minuteOfDay(clockTime) - minuteOfDay(shiftStart) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

export function clockAt(shiftStart: string, minutes: number): string {
  const total = (minuteOfDay(shiftStart) + minutes) % MINUTES_PER_DAY;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

// In the order they happen on the shift, the ones with no time last
export function inShiftOrder(shiftStart: string, breaks: readonly PlannedBreak[]): PlannedBreak[] {
  const spot = (one: PlannedBreak) => (one.startTime === null ? Infinity : minutesIn(shiftStart, one.startTime));
  return [...breaks].sort((left, right) => {
    const [a, b] = [spot(left), spot(right)];
    if (a !== b) return a < b ? -1 : 1;
    return left.kind === right.kind ? left.minutes - right.minutes : left.kind === "meal" ? -1 : 1;
  });
}

export type BreaksReading = { ok: true; breaks: PlannedBreak[] } | { ok: false; message: string };

// Reads a list of breaks from a request. Whether they fit the shift is breaksProblem's question.
export function readPlannedBreaks(raw: unknown): BreaksReading {
  if (!Array.isArray(raw)) return { ok: false, message: "Breaks must be a list" };
  if (raw.length > PLANNED_BREAK_CEILING) return { ok: false, message: `A shift can have at most ${PLANNED_BREAK_CEILING} breaks` };
  const breaks: PlannedBreak[] = [];
  for (const item of raw as unknown[]) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return { ok: false, message: "Each break needs a kind, minutes and a start time" };
    const fields = item as Record<string, unknown>;
    const unknownKey = Object.keys(fields).find((key) => key !== "kind" && key !== "minutes" && key !== "startTime");
    if (unknownKey !== undefined) return { ok: false, message: `Unknown break field: ${unknownKey}` };
    const { kind, minutes, startTime } = fields;
    if (kind !== "meal" && kind !== "rest") return { ok: false, message: "A break must be a meal or a rest break" };
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < BREAK_MINUTES_FLOOR || minutes > BREAK_MINUTES_CEILING) {
      return { ok: false, message: `A break must be ${BREAK_MINUTES_FLOOR} to ${BREAK_MINUTES_CEILING} whole minutes` };
    }
    if (startTime !== null && (typeof startTime !== "string" || !isClockTime(startTime))) {
      return { ok: false, message: "A break's start time must look like 12:30, or be null for any time" };
    }
    breaks.push({ kind, minutes, startTime });
  }
  return { ok: true, breaks };
}

// Why these breaks can't be on this shift, in plain words, or null when they fit
export function breaksProblem(startTime: string, endTime: string, breaks: readonly PlannedBreak[]): string | null {
  const { grossMinutes } = measureShift(startTime, endTime, 0);
  if (breaks.reduce((sum, one) => sum + one.minutes, 0) >= grossMinutes) return "The breaks must be shorter than the shift";
  let last: { one: PlannedBreak; end: number } | null = null;
  for (const one of inShiftOrder(startTime, breaks)) {
    if (one.startTime === null) continue;
    const from = minutesIn(startTime, one.startTime);
    const end = from + one.minutes;
    const name = `The ${one.kind} break at ${formatClockTime(one.startTime)}`;
    if (from >= grossMinutes) return `${name} is outside the shift, which is ${formatClockTime(startTime)} to ${formatClockTime(endTime)}`;
    if (end > grossMinutes) return `${name} runs past the end of the shift at ${formatClockTime(endTime)}`;
    if (last && from < last.end) return `${name} starts before the ${last.one.kind} break at ${formatClockTime(last.one.startTime!)} has finished`;
    last = { one, end };
  }
  return null;
}

// "Meal 12:30pm, 30m", or "Meal, 30m any time"
export function plannedBreakWords(one: PlannedBreak): string {
  const name = BREAK_KIND_LABELS[one.kind];
  return one.startTime === null ? `${name}, ${formatDuration(one.minutes)} any time` : `${name} ${formatClockTime(one.startTime)}, ${formatDuration(one.minutes)}`;
}

export interface ShiftWithBreaks {
  startTime: string;
  unpaidBreakMinutes: number;
  // Missing on shifts saved before breaks had kinds and times
  breaks?: PlannedBreak[] | null;
}

// Each break on a line of its own. An older shift only knows its total, so that is all it says: a time is never made up.
export function breakLines(shift: ShiftWithBreaks): string[] {
  if (shift.breaks) return inShiftOrder(shift.startTime, shift.breaks).map(plannedBreakWords);
  return shift.unpaidBreakMinutes > 0 ? [`${formatDuration(shift.unpaidBreakMinutes)} unpaid break`] : [];
}

// "Rest 10:30am, 10m; Meal 12:30pm, 30m", or "no breaks"
export function breaksInWords(shift: ShiftWithBreaks): string {
  const lines = breakLines(shift);
  return lines.length === 0 ? "no breaks" : lines.join("; ");
}

// Two shifts whose breaks read the same. An older shift with only a total is the same as one meal break of that length
// at any time, so saving an old shift again never looks like a change.
export function sameBreaks(left: ShiftWithBreaks, right: ShiftWithBreaks): boolean {
  const words = (shift: ShiftWithBreaks) => {
    const list: readonly PlannedBreak[] = shift.breaks ?? (shift.unpaidBreakMinutes > 0 ? [{ kind: "meal", minutes: shift.unpaidBreakMinutes, startTime: null }] : []);
    return inShiftOrder(shift.startTime, list).map((one) => `${one.kind}|${one.minutes}|${one.startTime ?? ""}`).join(";");
  };
  return words(left) === words(right);
}

// A copy of a list of breaks to save on another record, or nothing for a shift that has none written down
export function copiedBreaks(source: { breaks?: PlannedBreak[] | null }): { breaks?: PlannedBreak[] } {
  return source.breaks ? { breaks: source.breaks.map(({ kind, minutes, startTime }) => ({ kind, minutes, startTime })) } : {};
}

// Times a planned break leaves nobody on while the store is open. Only breaks with a time can say so.

export interface BreakCoverShift {
  staffId: string;
  startTime: string;
  endTime: string;
  breaks?: readonly PlannedBreak[] | null;
}

export interface BreakLeavesNobody {
  staffId: string;
  kind: BreakKind;
  startTime: string;
  // Clock times of the part with nobody on
  fromMinute: number;
  toMinute: number;
}

// previousDayShifts may hold every shift of the day before; only what runs past midnight counts
export function breaksLeavingNobody(
  hours: { open: string; close: string } | null,
  todayShifts: readonly BreakCoverShift[],
  previousDayShifts: readonly BreakCoverShift[] = [],
): BreakLeavesNobody[] {
  if (!hours) return [];
  const [open, close] = [minuteOfDay(hours.open), minuteOfDay(hours.close)];
  // Minutes from this day's midnight. Yesterday's shifts start before it.
  const people = [...previousDayShifts.map((shift) => ({ shift, base: -MINUTES_PER_DAY })), ...todayShifts.map((shift) => ({ shift, base: 0 }))].map(({ shift, base }) => {
    const span = measureShift(shift.startTime, shift.endTime, 0);
    const from = base + span.startMinute;
    const breaks = (shift.breaks ?? []).flatMap((one) => {
      if (one.startTime === null) return [];
      const start = from + minutesIn(shift.startTime, one.startTime);
      return [{ one, from: start, to: start + one.minutes }];
    });
    return { shift, from, to: base + span.endMinute, breaks };
  });
  const working = (minute: number) => people.some((person) => person.from <= minute && minute < person.to && !person.breaks.some((away) => away.from <= minute && minute < away.to));
  const found: BreakLeavesNobody[] = [];
  for (const person of people) {
    for (const away of person.breaks) {
      let fromMinute: number | null = null;
      let toMinute = 0;
      for (let minute = Math.max(away.from, open); minute < Math.min(away.to, close); minute += 1) {
        if (working(minute)) {
          if (fromMinute !== null) break;
          continue;
        }
        fromMinute ??= minute;
        toMinute = minute + 1;
      }
      if (fromMinute !== null) found.push({ staffId: person.shift.staffId, kind: away.one.kind, startTime: away.one.startTime!, fromMinute, toMinute });
    }
  }
  return found.sort((left, right) => left.fromMinute - right.fromMinute);
}

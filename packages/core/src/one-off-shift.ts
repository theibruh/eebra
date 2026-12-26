// A roster shift with its own times instead of a saved shift's ("Sam 10 to 3, just this Friday"), and the short note
// a manager can leave on any shift. A shift whose templateId is null was made or changed by hand: copying the week
// copies it exactly, and Suggest cheapest roster never moves it.
import { breaksProblem, readPlannedBreaks, unpaidMinutesOf, type PlannedBreak } from "./shift-breaks.ts";
import { isClockTime, measureShift } from "./shift-math.ts";

// The name a shift gets when it doesn't come from the Shifts page
export const ONE_OFF_NAME = "One-off";
// Long enough for "Bring the keys and wear black", short enough for the roster
export const STAFF_NOTE_CEILING = 140;

export interface ShiftTimes {
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  breaks: PlannedBreak[];
}

type Refusal = { ok: false; message: string };

// Whether these times and breaks make a shift, or what is wrong with them
export function shiftTimesProblem(startTime: string, endTime: string, breaks: readonly PlannedBreak[]): string | null {
  if (startTime === endTime) return "Start and end times must be different";
  if (unpaidMinutesOf(breaks) >= measureShift(startTime, endTime, 0).grossMinutes) return "The unpaid breaks must be shorter than the shift";
  return breaksProblem(startTime, endTime, breaks);
}

// Reads { startTime, endTime, breaks } sent for a one-off shift
export function readShiftTimes(raw: unknown): { ok: true; times: ShiftTimes } | Refusal {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, message: "times must hold startTime, endTime and breaks" };
  const { startTime, endTime, breaks, ...others } = raw as Record<string, unknown>;
  const unknownKey = Object.keys(others)[0];
  if (unknownKey !== undefined) return { ok: false, message: `Unknown field: ${unknownKey}` };
  if (typeof startTime !== "string" || !isClockTime(startTime)) return { ok: false, message: "Start time must look like 06:00 on a 24 hour clock" };
  if (typeof endTime !== "string" || !isClockTime(endTime)) return { ok: false, message: "End time must look like 14:00 on a 24 hour clock" };
  const reading = readPlannedBreaks(breaks);
  if (!reading.ok) return reading;
  const problem = shiftTimesProblem(startTime, endTime, reading.breaks);
  if (problem) return { ok: false, message: problem };
  return { ok: true, times: { startTime, endTime, unpaidBreakMinutes: unpaidMinutesOf(reading.breaks), breaks: reading.breaks } };
}

// Reads a note for staff: one line of text, or null (or only spaces) for none
export function readStaffNote(raw: unknown): { ok: true; note: string | null } | Refusal {
  if (raw === null) return { ok: true, note: null };
  if (typeof raw !== "string") return { ok: false, message: "The note must be text" };
  const note = raw.replace(/[\s\p{Cc}]+/gu, " ").trim();
  if ([...note].length > STAFF_NOTE_CEILING) return { ok: false, message: `The note must be ${STAFF_NOTE_CEILING} characters or fewer` };
  return { ok: true, note: note === "" ? null : note };
}

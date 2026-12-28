import { isAreaMove, isNoteOnly } from "@eebra/core/roster-lifecycle";
import { sameArea } from "@eebra/core/job-areas";
import { breaksInWords } from "@eebra/core/shift-breaks";
import { formatClockTime } from "@eebra/core/shift-math";
import type { MyRosterChange, MyShiftView } from "./api-client";

// What a changed shift says to the person who works it, the same on My shifts and in their notifications

type ShiftChange = Pick<MyRosterChange, "kind" | "before" | "after">;

// "7:00am to 3:00pm", or "10:00pm to 6:00am next day"
export function shiftTimes(shift: MyShiftView): string {
  return `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}${shift.crossesMidnight ? " next day" : ""}`;
}

// What changed, in a line: "Now 12:00pm to 8:00pm" with the old times under it
export function shiftChangeWords(change: ShiftChange): { now: string; was: string | null } {
  const { before, after } = change;
  const words = withArea(change, plainWords(change));
  if (!after || (before && isNoteOnly(before, after)) || (before?.staffNote ?? null) === (after.staffNote ?? null)) return words;
  return { ...words, now: `${words.now}. ${after.staffNote ? `Note: ${after.staffNote}` : "Note taken off"}` };
}

// The area is named when it changed along with something else, and for a new shift that has one
function withArea({ before, after }: ShiftChange, words: { now: string; was: string | null }): { now: string; was: string | null } {
  if (!after || (before && isAreaMove(before, after)) || sameArea(before ?? {}, after)) return words;
  return { ...words, now: `${words.now}, ${after.area ? `in ${after.area.name}` : "no set area"}` };
}

function plainWords(change: ShiftChange): { now: string; was: string | null } {
  if (change.kind === "added") return { now: `New shift ${shiftTimes(change.after!)}`, was: null };
  if (change.kind === "removed") return { now: "Shift removed", was: `Was ${shiftTimes(change.before!)}` };
  const before = change.before!;
  const after = change.after!;
  if (shiftTimes(before) === shiftTimes(after)) {
    if (before.unpaidBreakMinutes !== after.unpaidBreakMinutes) {
      return { now: `Break now ${after.unpaidBreakMinutes} minutes`, was: `Was ${before.unpaidBreakMinutes} minutes` };
    }
    if (isAreaMove(before, after)) return { now: after.area ? `Now in ${after.area.name}` : "No set area now", was: before.area ? `Was in ${before.area.name}` : null };
    if (isNoteOnly(before, after)) return { now: after.staffNote ? `Note: ${after.staffNote}` : "Note taken off", was: before.staffNote ? `Was: ${before.staffNote}` : null };
    if (before.templateName === after.templateName) return { now: `Breaks now ${breaksInWords(after)}`, was: `Were ${breaksInWords(before)}` };
    return { now: `Now ${after.templateName}`, was: `Was ${before.templateName}` };
  }
  return { now: `Now ${shiftTimes(after)}`, was: `Was ${shiftTimes(before)}` };
}

import { breakWords, longRestBreakMinutes, oddMealBreaks } from "@eebra/core/clock-times";
import { decidedWords, timeWords } from "@eebra/core/clock-inbox";
import { finishInForce, type ClockTimes } from "@eebra/core/clock-corrections";
import type { ClockedProblem, PayClockRecord, RecordPay } from "@eebra/core/clock-pay";
import type { StoreTimeZone } from "@eebra/core/kiosk";
import type { RosteredShift } from "@eebra/core/rostered-side";
import { formatClockTime, formatDuration, measureShift } from "@eebra/core/shift-math";
import type { ClockAnswerChoice, ClockDecisionKind, ClockTimeDecisionView, ClockTimeRecordView } from "../../api-client";

// The words and small sums of the Clock times page, away from what draws it.

const MONEY = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
export function formatCents(cents: number): string {
  return MONEY.format(cents / 100);
}

export function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

export function weeksBetween(fromWeekStart: string, toWeekStart: string): number {
  return Math.round((Date.parse(`${toWeekStart}T00:00:00Z`) - Date.parse(`${fromWeekStart}T00:00:00Z`)) / (7 * 86400000));
}

export const PROBLEM_WORDS: Record<ClockedProblem["kind"], string> = {
  rosterDayDiffers: "clocked in before midnight for a shift starting after it, so time outside the roster isn't costed as overtime",
  tooLong: "has clock times longer than a day, which can't be costed. Use Edit times to fix them",
  otherWeek: "has a shift that started in the week next to this one, so it is costed in that week",
  clocksChanged: "worked across a daylight saving change, so this estimate may be out by up to an hour",
};

// The short form for a row, beside a chip that says the rest
export const WAITING_SHORT: Record<Exclude<RecordPay["status"], "paid">, string> = {
  stillIn: "Still in",
  waitingApproval: "Not yet",
  notApproved: "Nothing",
  waitingFinish: "Not yet",
  notWorked: "Nothing",
};

export const WAITING_WORDS: Record<Exclude<RecordPay["status"], "paid">, string> = {
  stillIn: "Still clocked in",
  waitingApproval: "No shift: waiting for approval, not paid yet",
  notApproved: "Not approved, not paid",
  waitingFinish: "No clock out: waiting for a finish time, not paid yet",
  notWorked: "Marked as not worked, not paid",
};

export function toPayRecord(record: ClockTimeRecordView): PayClockRecord {
  return {
    date: record.date,
    staffId: record.staffId,
    timeId: record.timeId,
    inAt: record.inAt,
    breaks: record.breaks,
    outAt: record.outAt,
    status: record.status,
    rostered: record.rostered,
    needsDecision: record.needsDecision,
    notWorked: record.notWorked,
    added: record.added,
  };
}

// "8:51am to 1:04pm"
export function clockedSpan(zone: StoreTimeZone, record: ClockTimeRecordView): string {
  const finish = record.outAt ? timeWords(zone, record.outAt) : record.status === "open" && !record.forgotten ? "now" : "no clock out";
  return `${timeWords(zone, record.inAt)} to ${finish}`;
}

// "8:51am to 1:04pm, meal break 12:00pm to 12:30pm"
export function clockedWords(zone: StoreTimeZone, record: ClockTimeRecordView): string {
  const breaks = record.breaks.map((piece) => `${breakWords(piece.kind)} ${timeWords(zone, piece.startAt)} to ${piece.endAt ? timeWords(zone, piece.endAt) : "now"}`);
  return [clockedSpan(zone, record), ...breaks].join(", ");
}

// "9am to 5pm (7h 30m)"
export function shiftWords(shift: RosteredShift): string {
  const { paidMinutes } = measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes);
  return `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)} (${formatDuration(paidMinutes)})`;
}

export interface Flag {
  text: string;
  tone: "amber" | "red" | "teal";
}

export function flagsOf(record: ClockTimeRecordView, decisions: ClockTimeDecisionView[]): Flag[] {
  const decided = new Set(decisions.filter((decision) => decision.timeId === record.timeId).map((decision) => decision.kind));
  const flags: Flag[] = [];
  if (record.added) flags.push({ text: "Added by a manager", tone: "teal" });
  if (record.notWorked) return [...flags, { text: "Not worked", tone: "teal" }];
  if (record.corrections.length > 0) flags.push({ text: "Times corrected", tone: "teal" });
  const waiting = (kind: ClockTimeRecordView["needsDecision"][number]) => record.needsDecision.includes(kind) && !decided.has(kind);
  if (record.rostered === null && !record.added) flags.push({ text: waiting("unrostered") ? "No shift, to approve" : "No shift", tone: waiting("unrostered") ? "red" : "teal" });
  if ((record.earlyStartMinutes ?? 0) > 0) {
    flags.push({ text: `${formatDuration(record.earlyStartMinutes!)} early`, tone: waiting("earlyStart") ? "amber" : "teal" });
  }
  if ((record.lateFinishMinutes ?? 0) > 0) {
    flags.push({ text: `${formatDuration(record.lateFinishMinutes!)} late finish`, tone: waiting("lateFinish") ? "amber" : "teal" });
  }
  // A break nobody ended before a forgotten clock out has no length yet: the finish a manager sets decides it
  const breaks = record.status === "open" && !record.forgotten ? record.breaks : record.breaks.filter((piece) => piece.endAt !== null);
  // Paid in full, but perhaps the wrong slot was tapped for a meal break
  for (const minutes of longRestBreakMinutes(breaks, Date.now())) flags.push({ text: `${formatDuration(minutes)} rest break, paid`, tone: "amber" });
  // Unpaid, but the length says the wrong slot was tapped or the break was never ended
  for (const odd of oddMealBreaks(breaks, Date.now())) flags.push({ text: `${formatDuration(odd.minutes)} meal break, unpaid`, tone: "amber" });
  if (record.status === "noClockOut" || record.forgotten) flags.push({ text: "No clock out", tone: waiting("missingClockOut") || record.forgotten ? "red" : "teal" });
  if (waiting("tabletTime")) flags.push({ text: "Tablet time, to check", tone: "amber" });
  if (waiting("noMealBreak")) flags.push({ text: "No meal break", tone: "amber" });
  if (record.overstayMinutesNow !== null) flags.push({ text: `${formatDuration(record.overstayMinutesNow)} past their finish`, tone: "red" });
  return flags;
}

// The one form open on the page. key is a clock record's id, or "date|staffId" for times being added.
export type OpenForm =
  | { kind: "edit"; key: string; version: number }
  | { kind: "notWorked"; key: string; version: number }
  | { kind: "answer"; key: string; question: ClockDecisionKind; choice: ClockAnswerChoice; label: string; replaces: number | null }
  | { kind: "add"; key: string }
  | null;

export const ANY_PERSON = "anyone";

// The times in force on a record: a set finish counts as its finish
export function timesInForce(record: ClockTimeRecordView, decisions: ClockTimeDecisionView[]): ClockTimes {
  return { inAt: record.inAt, outAt: finishInForce(toPayRecord(record), decisions), breaks: record.breaks };
}

// The times that counted at a moment, so an old answer in History reads with the times it was about
function timesAt(record: ClockTimeRecordView, moment: string): ClockTimes {
  const earlier = record.corrections.filter((one) => one.at <= moment);
  const last = earlier[earlier.length - 1];
  return last ? (last.after ?? last.before) : record.original;
}

export function answerWords(zone: StoreTimeZone, record: ClockTimeRecordView, decision: ClockTimeDecisionView): string {
  const times = timesAt(record, decision.decidedAt);
  return decidedWords(
    { kind: decision.kind, timeZone: zone, inAt: times.inAt, outAt: times.outAt, rosteredStartAt: record.rostered?.startAt ?? null, rosteredEndAt: record.rostered?.endAt ?? null },
    decision.choice,
    decision.finishAt,
  );
}

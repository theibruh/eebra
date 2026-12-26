import type { BreakKind } from "./clock-times.ts";
import { inShiftOrder, type PlannedBreak } from "./shift-breaks.ts";
import { formatClockTime, formatDuration, minuteOfDay } from "./shift-math.ts";

// The time left the kiosk shows after a PIN: until the shift starts or ends, and of the break someone is on. Only
// ever a reminder: nothing here ends a break, clocks anyone out or changes pay.

// Whole minutes of each break to count down from, sent by the API (breakLengths in clock-corrections.ts)
export interface BreakLengths {
  meal: number;
  rest: number;
}

// calm: plenty of time. near: turns red. over: past it, red as well.
export type CountdownTone = "calm" | "near" | "over";

export interface Countdown {
  words: string;
  tone: CountdownTone;
}

const MINUTE = 60_000;
// The end of a shift turns red this long before it
export const SHIFT_NEAR_MINUTES = 30;
// A break turns red in its last 5 minutes, or its last third when it is a short one
export const BREAK_NEAR_MINUTES = 5;

// Whole minutes until a moment, a part minute counting as one left, so "1m left" holds until it is really over.
// Zero or less once it has passed.
function minutesUntil(millis: number, nowMillis: number): number {
  const minutes = (millis - nowMillis) / MINUTE;
  return minutes > 0 ? Math.ceil(minutes) : Math.ceil(minutes) || 0;
}

// "Your shift ends in 6h 20m", red from 30 minutes before
export function shiftEndCountdown(endAt: string, nowMillis: number): Countdown {
  const left = minutesUntil(Date.parse(endAt), nowMillis);
  if (left > 0) return { words: `Your shift ends in ${formatDuration(left)}`, tone: left <= SHIFT_NEAR_MINUTES ? "near" : "calm" };
  return { words: left === 0 ? "Your shift ends now" : `Your shift ended ${formatDuration(-left)} ago`, tone: "over" };
}

// "Your shift starts in 12m". Being late isn't shown in red: that is between them and their manager, not the wall.
export function shiftStartCountdown(startAt: string, nowMillis: number): Countdown {
  const left = minutesUntil(Date.parse(startAt), nowMillis);
  if (left > 0) return { words: `Your shift starts in ${formatDuration(left)}`, tone: "calm" };
  return { words: left === 0 ? "Your shift starts now" : `Your shift started ${formatDuration(-left)} ago`, tone: "calm" };
}

// How long before a planned break the kiosk starts to remind
export const BREAK_SOON_MINUTES = 60;

// The next planned break someone hasn't had yet, once it is close: "Your 30m meal break is at 12:30pm", red once its time
// has passed. With several waiting it is the one nearest to now, so a missed rest break never hides the meal break coming
// up. Breaks of a kind are had in order, so two meal breaks clocked means the first two planned are done.
export function plannedBreakReminder(
  shift: { startAt: string; startTime: string; breaks?: readonly PlannedBreak[] | null },
  had: { meal: number; rest: number },
  nowMillis: number,
): Countdown | null {
  const seen = { meal: 0, rest: 0 };
  const waiting: { one: PlannedBreak; at: number }[] = [];
  for (const one of inShiftOrder(shift.startTime, shift.breaks ?? [])) {
    seen[one.kind] += 1;
    if (seen[one.kind] <= had[one.kind] || one.startTime === null) continue;
    const minutesIn = (minuteOfDay(one.startTime) - minuteOfDay(shift.startTime) + 1440) % 1440;
    waiting.push({ one, at: Date.parse(shift.startAt) + minutesIn * MINUTE });
  }
  const next = waiting.sort((left, right) => Math.abs(left.at - nowMillis) - Math.abs(right.at - nowMillis) || right.at - left.at)[0];
  if (!next) return null;
  const left = minutesUntil(next.at, nowMillis);
  if (left > BREAK_SOON_MINUTES) return null;
  const name = `Your ${formatDuration(next.one.minutes)} ${next.one.kind} break`;
  const time = formatClockTime(next.one.startTime!);
  return left > 0 ? { words: `${name} is at ${time}, in ${formatDuration(left)}`, tone: "calm" } : { words: `${name} was planned for ${time}`, tone: left === 0 ? "calm" : "near" };
}

export function breakEndsAt(startAt: string, lengthMinutes: number): string {
  return new Date(Date.parse(startAt) + lengthMinutes * MINUTE).toISOString();
}

// "25m left of your 30m meal break", red in its last minutes and once it has run over
export function breakCountdown(kind: BreakKind, startAt: string, lengthMinutes: number, nowMillis: number): Countdown {
  const left = minutesUntil(Date.parse(breakEndsAt(startAt, lengthMinutes)), nowMillis);
  const name = `your ${formatDuration(lengthMinutes)} ${kind} break`;
  if (left > 0) {
    const near = Math.min(BREAK_NEAR_MINUTES, Math.ceil(lengthMinutes / 3));
    return { words: `${formatDuration(left)} left of ${name}`, tone: left <= near ? "near" : "calm" };
  }
  return { words: left === 0 ? `Time's up on ${name}` : `${formatDuration(-left)} over ${name}`, tone: "over" };
}

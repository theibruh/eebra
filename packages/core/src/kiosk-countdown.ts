import type { BreakKind } from "./clock-times.ts";
import { formatDuration } from "./shift-math.ts";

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

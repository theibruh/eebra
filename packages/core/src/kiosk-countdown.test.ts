import { test } from "node:test";
import assert from "node:assert/strict";
import { breakLengths } from "./clock-corrections.ts";
import { breakCountdown, breakEndsAt, shiftEndCountdown, shiftStartCountdown } from "./kiosk-countdown.ts";

const T = "2026-12-25T02:00:00.000Z";
const at = (minutes: number, seconds = 0) => Date.parse(T) + minutes * 60_000 + seconds * 1000;

test("a shift counts down calmly, turns red at 30 minutes and says how long ago it ended", () => {
  assert.deepEqual(shiftEndCountdown(T, at(-380)), { words: "Your shift ends in 6h 20m", tone: "calm" });
  assert.equal(shiftEndCountdown(T, at(-31)).tone, "calm");
  assert.deepEqual(shiftEndCountdown(T, at(-30)), { words: "Your shift ends in 30m", tone: "near" });
  assert.deepEqual(shiftEndCountdown(T, at(-1, 30)), { words: "Your shift ends in 1m", tone: "near" });
  assert.deepEqual(shiftEndCountdown(T, at(0, 20)), { words: "Your shift ends now", tone: "over" });
  assert.deepEqual(shiftEndCountdown(T, at(5)), { words: "Your shift ended 5m ago", tone: "over" });
});

test("a start never turns red", () => {
  assert.deepEqual(shiftStartCountdown(T, at(-12)), { words: "Your shift starts in 12m", tone: "calm" });
  assert.deepEqual(shiftStartCountdown(T, at(9)), { words: "Your shift started 9m ago", tone: "calm" });
  assert.equal(shiftStartCountdown(T, at(0)).words, "Your shift starts now");
});

test("a break says what is left of it, then how far over it is", () => {
  assert.deepEqual(breakCountdown("meal", T, 30, at(5)), { words: "25m left of your 30m meal break", tone: "calm" });
  assert.deepEqual(breakCountdown("meal", T, 30, at(24, 30)), { words: "6m left of your 30m meal break", tone: "calm" });
  assert.deepEqual(breakCountdown("meal", T, 30, at(25)), { words: "5m left of your 30m meal break", tone: "near" });
  assert.deepEqual(breakCountdown("meal", T, 30, at(30)), { words: "Time's up on your 30m meal break", tone: "over" });
  assert.deepEqual(breakCountdown("meal", T, 30, at(33)), { words: "3m over your 30m meal break", tone: "over" });
  // A 10 minute rest break isn't red for half of itself
  assert.equal(breakCountdown("rest", T, 10, at(5)).tone, "calm");
  assert.equal(breakCountdown("rest", T, 10, at(6)).tone, "near");
  assert.equal(breakEndsAt(T, 30), "2026-12-25T02:30:00.000Z");
});

test("break lengths come from the roster for the first meal break, and from the store's award otherwise", () => {
  assert.deepEqual(breakLengths("MA000004", 45, 0), { meal: 45, rest: 10 });
  assert.deepEqual(breakLengths("MA000119", 30, 0), { meal: 30, rest: 20 });
  assert.deepEqual(breakLengths("MA000003", null, 0), { meal: 30, rest: 10 });
  // Nothing planned, a plan too short to be a meal break, a second meal break, and a plan that must be two breaks
  assert.equal(breakLengths("MA000009", 0, 0).meal, 30);
  assert.equal(breakLengths("MA000009", 15, 0).meal, 30);
  assert.equal(breakLengths("MA000004", 45, 1).meal, 30);
  assert.equal(breakLengths("MA000004", 90, 0).meal, 30);
  // Retail over 10 hours needs two meal breaks, so 60 minutes planned there is two of 30
  assert.equal(breakLengths("MA000004", 60, 0, 600).meal, 30);
  assert.equal(breakLengths("MA000004", 60, 0, 480).meal, 60);
  assert.deepEqual(breakLengths(null, null, 0), { meal: 30, rest: 10 });
});

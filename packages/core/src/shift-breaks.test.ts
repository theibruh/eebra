import assert from "node:assert/strict";
import { test } from "node:test";
import { plannedBreakWarnings, restBreaksNeeded, suggestBreaks } from "./break-rules.ts";
import { breakLines, breaksInWords, breaksLeavingNobody, breaksProblem, readPlannedBreaks, sameBreaks, unpaidMinutesOf, type PlannedBreak } from "./shift-breaks.ts";
import { addDays } from "./roster-week.ts";
import { checkRosterRules, mealBreakNeededFor } from "./roster-rules.ts";
import { minuteOfDay } from "./shift-math.ts";
import type { AwardCode } from "./awards/award-types.ts";

const RETAIL: AwardCode = "MA000004", FAST: AwardCode = "MA000003", REST: AwardCode = "MA000119", HOSP: AwardCode = "MA000009";
const meal = (startTime: string | null, minutes = 30): PlannedBreak => ({ kind: "meal", minutes, startTime });
const rest = (startTime: string | null, minutes = 10): PlannedBreak => ({ kind: "rest", minutes, startTime });

test("only meal breaks are unpaid", () => {
  assert.equal(unpaidMinutesOf([meal("12:00"), rest("10:00"), meal(null, 45)]), 75);
  assert.equal(unpaidMinutesOf([]), 0);
});

test("reads a list of breaks and refuses anything odd", () => {
  assert.deepEqual(readPlannedBreaks([{ kind: "meal", minutes: 30, startTime: "12:30" }, { kind: "rest", minutes: 10, startTime: null }]), { ok: true, breaks: [meal("12:30"), rest(null)] });
  for (const bad of [null, {}, "x", [1], [[]], [{ kind: "nap", minutes: 10, startTime: null }], [{ kind: "meal", minutes: 4, startTime: null }], [{ kind: "meal", minutes: 121, startTime: null }],
    [{ kind: "meal", minutes: 30.5, startTime: null }], [{ kind: "meal", minutes: "30", startTime: null }], [{ kind: "meal", minutes: 30 }], [{ kind: "meal", minutes: 30, startTime: "24:00" }],
    [{ kind: "meal", minutes: 30, startTime: "9:00" }], [{ kind: "meal", minutes: 30, startTime: null, paid: true }], Array(7).fill(rest(null))]) {
    assert.equal(readPlannedBreaks(bad).ok, false, JSON.stringify(bad));
  }
});

test("breaks must sit inside the shift and never overlap", () => {
  assert.equal(breaksProblem("09:00", "17:00", [meal("12:30"), rest("10:30"), rest(null)]), null);
  assert.match(breaksProblem("09:00", "17:00", [meal("08:30")])!, /outside the shift/);
  assert.match(breaksProblem("09:00", "17:00", [meal("17:00")])!, /outside the shift/);
  assert.match(breaksProblem("09:00", "17:00", [meal("16:45")])!, /runs past the end/);
  assert.match(breaksProblem("09:00", "17:00", [meal("12:00"), rest("12:20")])!, /rest break at 12:20pm starts before the meal break at 12:00pm has finished/);
  // One straight after the other is fine
  assert.equal(breaksProblem("09:00", "17:00", [meal("12:00"), rest("12:30")]), null);
  assert.match(breaksProblem("09:00", "10:00", [meal(null, 60)])!, /shorter than the shift/);
});

test("a shift past midnight can have a break on either side of it", () => {
  assert.equal(breaksProblem("18:00", "02:00", [meal("23:45"), rest("01:00")]), null);
  assert.match(breaksProblem("18:00", "02:00", [meal("01:45")])!, /runs past the end/);
  assert.match(breaksProblem("18:00", "02:00", [meal("03:00")])!, /outside/);
  assert.deepEqual(breakLines({ startTime: "18:00", unpaidBreakMinutes: 30, breaks: [rest("01:00"), meal("22:00")] }), ["Meal 10:00pm, 30m", "Rest 1:00am, 10m"]);
});

test("an old shift shows its total and never a made up time", () => {
  assert.deepEqual(breakLines({ startTime: "09:00", unpaidBreakMinutes: 30 }), ["30m unpaid break"]);
  assert.deepEqual(breakLines({ startTime: "09:00", unpaidBreakMinutes: 0, breaks: null }), []);
  assert.equal(breaksInWords({ startTime: "09:00", unpaidBreakMinutes: 0, breaks: [] }), "no breaks");
  assert.equal(breaksInWords({ startTime: "09:00", unpaidBreakMinutes: 30, breaks: [meal(null)] }), "Meal, 30m any time");
});

test("the same breaks in another order, or an old total, are no change", () => {
  const shift = (breaks: PlannedBreak[] | undefined, unpaidBreakMinutes: number) => ({ startTime: "09:00", unpaidBreakMinutes, breaks });
  assert.equal(sameBreaks(shift([meal("12:00"), rest("10:00")], 30), shift([rest("10:00"), meal("12:00")], 30)), true);
  assert.equal(sameBreaks(shift(undefined, 30), shift([meal(null)], 30)), true);
  assert.equal(sameBreaks(shift(undefined, 0), shift([], 0)), true);
  assert.equal(sameBreaks(shift(undefined, 30), shift([meal("12:00")], 30)), false);
  assert.equal(sameBreaks(shift([meal("12:00")], 30), shift([meal("12:30")], 30)), false);
});

test("suggests what each award asks for", () => {
  const kinds = (award: AwardCode, from: string, to: string) => suggestBreaks(award, from, to).map((one) => `${one.kind} ${one.startTime} ${one.minutes}`);
  assert.deepEqual(kinds(RETAIL, "09:00", "12:00"), []);
  assert.deepEqual(kinds(RETAIL, "09:00", "13:00"), ["rest 11:00 10"]);
  assert.deepEqual(kinds(RETAIL, "09:00", "17:00"), ["rest 10:45 10", "meal 12:45 30", "rest 15:00 10"]);
  assert.deepEqual(kinds(REST, "09:00", "13:00"), []);
  assert.deepEqual(kinds(REST, "09:00", "17:00"), ["meal 12:45 30"]);
  assert.deepEqual(kinds(HOSP, "09:00", "15:00"), []);
  assert.deepEqual(kinds(HOSP, "18:00", "02:00"), ["meal 21:45 30"]);
  // 10 hours or more of Retail work needs two meal breaks
  assert.equal(suggestBreaks(RETAIL, "08:00", "20:00").filter((one) => one.kind === "meal").length, 2);
});

test("every suggestion fits its shift and leaves nothing to warn about, for every award, start and length", () => {
  for (const award of [RETAIL, FAST, REST, HOSP]) {
    for (const start of ["06:10", "09:00", "17:25", "22:00"]) {
      for (let length = 60; length <= 13 * 60; length += 5) {
        const total = minuteOfDay(start) + length;
        const end = `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
        const breaks = suggestBreaks(award, start, end);
        const where = `${award} ${start} to ${end}: ${JSON.stringify(breaks)}`;
        assert.equal(breaksProblem(start, end, breaks), null, where);
        const worked = length - unpaidMinutesOf(breaks);
        const needed = mealBreakNeededFor(award, false, worked)?.neededMinutes ?? 0;
        assert.ok(unpaidMinutesOf(breaks) >= needed, where);
        assert.deepEqual(plannedBreakWarnings(award, { startTime: start, endTime: end, breaks }, true), [], where);
      }
    }
  }
});

test("rest breaks needed follow the award tables", () => {
  assert.equal(restBreaksNeeded(RETAIL, 239, 0), 0);
  assert.equal(restBreaksNeeded(RETAIL, 240, 0), 1);
  assert.equal(restBreaksNeeded(RETAIL, 420, 1), 2);
  assert.equal(restBreaksNeeded(FAST, 540, 1), 2);
  assert.equal(restBreaksNeeded(FAST, 540, 2), 1);
  assert.equal(restBreaksNeeded(FAST, 540, 0), 2);
  assert.equal(restBreaksNeeded(HOSP, 480, 1), 0);
  assert.equal(restBreaksNeeded(HOSP, 481, 1), 1);
  assert.equal(restBreaksNeeded(REST, 601, 1), 2);
});

test("warns when a meal break is too late, too early or leaves too long after it", () => {
  const texts = (award: AwardCode, startTime: string, endTime: string, breaks: PlannedBreak[] | null) => plannedBreakWarnings(award, { startTime, endTime, breaks }, true).filter((one) => one.kind === "mealBreakTime").map((one) => one.text);
  assert.match(texts(RETAIL, "09:00", "17:00", [meal("14:30")])[0]!, /5h 30m into the shift.*by 2:00pm/);
  assert.match(texts(RETAIL, "09:00", "17:30", [meal("11:00")])[0]!, /6h of work after the meal break at 11:00am/);
  assert.match(texts(RETAIL, "09:00", "17:00", [meal("13:00"), rest("09:30")])[0]!, /first or last hour/);
  assert.match(texts(HOSP, "09:00", "17:00", [meal("15:15")])[0]!, /by 3:00pm/);
  assert.match(texts(HOSP, "09:00", "17:00", [meal("10:30")])[0]!, /too early to count.*from 11:00am/);
  // Restaurant: past 5 hours needs a paid 20 minute break first
  assert.match(texts(REST, "09:00", "17:00", [meal("14:30")])[0]!, /paid 20 minute break before 2:00pm/);
  assert.deepEqual(texts(REST, "09:00", "17:00", [meal("14:30"), rest("11:00", 20)]), []);
  // The edges and joined breaks count whatever the meal break says, or with none needed
  assert.match(plannedBreakWarnings(RETAIL, { startTime: "09:00", endTime: "13:30", breaks: [rest("09:15")] }, false)[0]!.text, /first or last hour/);
  assert.match(texts(FAST, "09:00", "17:30", [meal(null), rest("09:05")])[0]!, /first or last hour/);
  assert.match(texts(RETAIL, "09:00", "17:00", [rest("12:20"), meal("12:30")])[0]!, /joined to a meal break/);
  assert.deepEqual(texts(HOSP, "09:00", "17:00", [rest("12:20"), meal("12:30")]), []);
  // Restaurant and Hospitality: more than 5 hours straight after the meal break
  assert.match(texts(REST, "09:00", "19:00", [meal("11:00")])[0]!, /7h 30m of work after.*by 4:30pm/);
  assert.deepEqual(texts(REST, "09:00", "19:00", [meal("11:00"), rest("15:00", 20)]), []);
  assert.deepEqual(texts(REST, "09:00", "19:00", [meal("11:00"), rest(null, 20)]), []);
  assert.equal(texts(HOSP, "09:00", "19:00", [meal("11:00"), rest("15:00", 10)]).length, 1);
  // Nothing to compare, or nothing written down
  assert.deepEqual(texts(RETAIL, "09:00", "17:00", [meal(null)]), []);
  assert.deepEqual(plannedBreakWarnings(RETAIL, { startTime: "09:00", endTime: "17:00", breaks: null }, true), []);
});

test("warns when paid rest breaks are missing, counting two short ones as one long one", () => {
  const rests = (award: AwardCode, endTime: string, breaks: PlannedBreak[]) => plannedBreakWarnings(award, { startTime: "09:00", endTime, breaks }, true).filter((one) => one.kind === "restBreak").map((one) => one.text);
  assert.deepEqual(rests(RETAIL, "17:00", [meal("12:30")]), ["A 7h 30m shift needs two paid 10 minute rest breaks, and none is planned"]);
  assert.deepEqual(rests(RETAIL, "17:00", [meal("12:30"), rest("10:30")]), ["A 7h 30m shift needs two paid 10 minute rest breaks, and only 10m is planned"]);
  assert.deepEqual(rests(HOSP, "18:00", [meal("13:00"), rest("11:00"), rest("16:00")]), []);
});

test("finds breaks that leave nobody on while the store is open", () => {
  const hours = { open: "09:00", close: "21:00" };
  const ann = { staffId: "ann", startTime: "09:00", endTime: "17:00", breaks: [rest("10:30"), meal("12:45")] };
  const bob = { staffId: "bob", startTime: "13:00", endTime: "21:00", breaks: [meal("17:30")] };
  assert.deepEqual(breaksLeavingNobody(hours, [ann, bob]).map((one) => [one.staffId, one.kind, one.fromMinute, one.toMinute]), [
    ["ann", "rest", 630, 640], ["ann", "meal", 765, 780], ["bob", "meal", 1050, 1080],
  ]);
  assert.deepEqual(breaksLeavingNobody(hours, [{ ...ann, breaks: [meal(null)] }]), []);
  assert.deepEqual(breaksLeavingNobody(null, [ann]), []);
  // Two people at lunch at once
  const both = [ann, { ...ann, staffId: "cy" }];
  assert.equal(breaksLeavingNobody(hours, both).length, 4);
  // Before opening doesn't matter
  assert.deepEqual(breaksLeavingNobody(hours, [{ staffId: "x", startTime: "06:00", endTime: "12:00", breaks: [rest("08:30")] }]), []);
  // Yesterday's late shift takes a break after midnight
  assert.equal(breaksLeavingNobody({ open: "00:00", close: "03:00" }, [], [{ staffId: "z", startTime: "20:00", endTime: "04:00", breaks: [meal("01:00")] }]).length, 1);
});

test("roster rules say so too, and stay quiet about old shifts", () => {
  const week = "2026-12-14";
  const check = (breaks: PlannedBreak[] | undefined, unpaidBreakMinutes: number, endTime = "17:00") =>
    checkRosterRules({
      awardCode: RETAIL,
      weekStart: week,
      people: [{ staffId: "a", dateOfBirth: "1990-01-01", employmentType: "casual", isShiftworker: false }],
      shifts: [{ staffId: "a", date: addDays(week, 1), startTime: "09:00", endTime, unpaidBreakMinutes, breaks }],
    }).map((one) => one.kind);
  assert.deepEqual(check(undefined, 30), []);
  assert.deepEqual(check([meal("12:30"), rest("10:30"), rest("15:00")], 30), []);
  assert.deepEqual(check([meal("12:30")], 30), ["restBreak"]);
  assert.deepEqual(check([rest("10:30"), rest("15:00")], 0), ["mealBreak"]);
  assert.deepEqual(check([meal("14:30"), rest("10:30"), rest("12:00")], 30), ["mealBreakTime"]);
  // One hour long meal break is not the two breaks a 10 hour shift needs
  assert.ok(check([meal("13:00", 60), rest("10:30"), rest("16:00")], 60, "20:00").includes("mealBreak"));
});

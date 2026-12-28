import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BREAK_CEILINGS,
  DEFAULT_KIOSK_SETTINGS,
  allowedActions,
  candidateDates,
  clockStateOf,
  decisionsNeeded,
  earlyStartMinutes,
  isClockAction,
  isStaleOpen,
  isUnpaidBreak,
  kioskSettingsOf,
  longRestBreakMinutes,
  oddMealBreaks,
  lateFinishMinutes,
  laterShiftToday,
  matchRosteredShift,
  mergeKioskSettings,
  planClockAction,
  readKioskSettingsPatch,
  rosterCandidateFor,
  shiftMoments,
  sinceWords,
  workedMinutes,
  type OpenClock,
  type RosteredCandidate,
} from "./clock-times.ts";

const SYD = "Australia/Sydney" as const;

function shift(date: string, startTime: string, endTime: string, extra: Partial<RosteredCandidate> = {}): RosteredCandidate {
  return { date, startTime, endTime, unpaidBreakMinutes: 30, templateName: "Open", absent: false, ...extra };
}

test("kiosk settings read with defaults and refuse odd values", () => {
  assert.deepEqual(kioskSettingsOf({}), DEFAULT_KIOSK_SETTINGS);
  assert.deepEqual(kioskSettingsOf({ kioskSettings: { earlyLateWindowMinutes: 5 } }), { earlyLateWindowMinutes: 5, overstayMinutes: 10 });
  // A broken saved value reads as the default
  assert.deepEqual(kioskSettingsOf({ kioskSettings: { earlyLateWindowMinutes: 900 } }), DEFAULT_KIOSK_SETTINGS);
  assert.deepEqual(readKioskSettingsPatch({ earlyLateWindowMinutes: 0 }), { ok: true, patch: { earlyLateWindowMinutes: 0 } });
  for (const bad of [null, [], "x", {}, { earlyLateWindowMinutes: 61 }, { earlyLateWindowMinutes: 2.5 }, { overstayMinutes: 4 }, { overstayMinutes: "10" }, { other: 1 }]) {
    assert.equal(readKioskSettingsPatch(bad).ok, false, JSON.stringify(bad));
  }
  assert.deepEqual(mergeKioskSettings({ kioskSettings: { overstayMinutes: 30 } }, { earlyLateWindowMinutes: 15 }), {
    earlyLateWindowMinutes: 15,
    overstayMinutes: 30,
  });
});

test("a day of moves: in, meal break, back, rest break, back, out", () => {
  assert.equal(isClockAction("clockIn"), true);
  assert.equal(isClockAction("clockin"), false);
  // The old untyped break is gone from the kiosk
  assert.equal(isClockAction("breakStart"), false);
  assert.equal(clockStateOf(null), "out");
  assert.deepEqual(allowedActions(null), ["clockIn"]);

  const opened = planClockAction(null, "clockIn", "2027-01-04T22:00:00.000Z", SYD);
  assert.deepEqual(opened, { ok: true, kind: "open", inAt: "2027-01-04T22:00:00.000Z" });
  let open: OpenClock = { inAt: "2027-01-04T22:00:00.000Z", breaks: [] };
  assert.deepEqual(allowedActions(open), ["mealStart", "restStart", "clockOut"]);

  const mealStart = planClockAction(open, "mealStart", "2027-01-05T02:00:00.000Z", SYD);
  assert.ok(mealStart.ok && mealStart.kind === "update");
  open = { ...open, breaks: mealStart.breaks };
  assert.equal(clockStateOf(open), "onBreak");
  assert.deepEqual(allowedActions(open), ["breakEnd", "clockOut"]);
  // The original record is not changed by planning
  assert.deepEqual(open.breaks, [{ startAt: "2027-01-05T02:00:00.000Z", endAt: null, kind: "meal" }]);

  const breakEnd = planClockAction(open, "breakEnd", "2027-01-05T02:30:00.000Z", SYD);
  assert.ok(breakEnd.ok && breakEnd.kind === "update");
  open = { ...open, breaks: breakEnd.breaks };
  assert.equal(clockStateOf(open), "in");
  assert.equal(open.breaks[0]!.kind, "meal", "ending keeps the kind");

  // Ending the break ends whichever one is going
  const restStart = planClockAction(open, "restStart", "2027-01-05T04:00:00.000Z", SYD);
  assert.ok(restStart.ok && restStart.kind === "update");
  const restEnd = planClockAction({ ...open, breaks: restStart.breaks }, "breakEnd", "2027-01-05T04:10:00.000Z", SYD);
  assert.ok(restEnd.ok && restEnd.kind === "update");
  open = { ...open, breaks: restEnd.breaks };
  assert.deepEqual(open.breaks.map((piece) => piece.kind), ["meal", "rest"]);

  const out = planClockAction(open, "clockOut", "2027-01-05T06:00:00.000Z", SYD);
  assert.ok(out.ok && out.kind === "close");
  // Eight hours, less the unpaid 30 minute meal break. The rest break is paid time, so it stays in.
  assert.equal(workedMinutes({ inAt: open.inAt, breaks: out.breaks, outAt: out.outAt }, "2027-01-05T09:00:00.000Z"), 7 * 60 + 30);
});

test("double taps and wrong moves are refused with what already happened", () => {
  const open: OpenClock = { inAt: "2027-01-04T21:51:00.000Z", breaks: [] };
  const twice = planClockAction(open, "clockIn", "2027-01-04T21:51:02.000Z", SYD);
  assert.deepEqual(twice, { ok: false, reason: "alreadyIn", message: "You're already clocked in, since 8:51am" });
  assert.equal((planClockAction(null, "clockOut", "2027-01-04T22:00:00.000Z", SYD) as { reason: string }).reason, "notIn");
  assert.equal((planClockAction(null, "mealStart", "2027-01-04T22:00:00.000Z", SYD) as { reason: string }).reason, "notIn");
  assert.equal((planClockAction(open, "breakEnd", "2027-01-04T22:00:00.000Z", SYD) as { reason: string }).reason, "notOnBreak");
  const onBreak: OpenClock = { ...open, breaks: [{ startAt: "2027-01-05T01:00:00.000Z", endAt: null, kind: "meal" }] };
  const again = planClockAction(onBreak, "mealStart", "2027-01-05T01:00:01.000Z", SYD);
  assert.deepEqual(again, { ok: false, reason: "alreadyOnBreak", message: "You're already on a meal break, since 12:00pm" });
  // The other kind of break waits until this one ends, and says which one is going
  assert.deepEqual(planClockAction(onBreak, "restStart", "2027-01-05T01:00:01.000Z", SYD), again);
  // A break left open from before kinds existed still reads right
  const old: OpenClock = { ...open, breaks: [{ startAt: "2027-01-05T01:00:00.000Z", endAt: null }] };
  assert.match((planClockAction(old, "restStart", "2027-01-05T01:00:01.000Z", SYD) as { message: string }).message, /already on a break, since/);
});

test("clocking out on a break ends the break at the same moment", () => {
  const onBreak: OpenClock = { inAt: "2027-01-04T22:00:00.000Z", breaks: [{ startAt: "2027-01-05T01:00:00.000Z", endAt: null }] };
  const out = planClockAction(onBreak, "clockOut", "2027-01-05T01:20:00.000Z", SYD);
  assert.ok(out.ok && out.kind === "close");
  assert.deepEqual(out.breaks, [{ startAt: "2027-01-05T01:00:00.000Z", endAt: "2027-01-05T01:20:00.000Z" }]);
  assert.equal(workedMinutes({ inAt: onBreak.inAt, breaks: out.breaks, outAt: out.outAt }, out.outAt), 180);
});

test("each kind of break stops at its own ceiling, and clock out is still offered", () => {
  const taken = (kind: "meal" | "rest") =>
    Array.from({ length: BREAK_CEILINGS[kind] }, (_, index) => ({ startAt: `2027-01-05T0${index}:00:00.000Z`, endAt: `2027-01-05T0${index}:10:00.000Z`, kind }));
  const meals: OpenClock = { inAt: "2027-01-04T22:00:00.000Z", breaks: taken("meal") };
  assert.deepEqual(allowedActions(meals), ["restStart", "clockOut"]);
  const refused = planClockAction(meals, "mealStart", "2027-01-05T06:00:00.000Z", SYD) as { reason: string; message: string };
  assert.equal(refused.reason, "tooManyBreaks");
  assert.match(refused.message, /That's 3 meal breaks this shift/);
  assert.equal(planClockAction(meals, "restStart", "2027-01-05T06:00:00.000Z", SYD).ok, true);
  const both: OpenClock = { ...meals, breaks: [...taken("meal"), ...taken("rest")] };
  assert.deepEqual(allowedActions(both), ["clockOut"]);
});

test("meal breaks are unpaid and rest breaks paid whatever their length, old ones go by length, and a long rest break is noticed", () => {
  const startAt = "2027-01-05T00:00:00.000Z";
  const after = (minutes: number) => Date.parse(startAt) + minutes * 60000;
  assert.equal(isUnpaidBreak({ startAt, endAt: null, kind: "meal" }, after(1)), true);
  assert.equal(isUnpaidBreak({ startAt, endAt: null, kind: "rest" }, after(90)), false);
  assert.equal(isUnpaidBreak({ startAt, endAt: null }, after(29)), false);
  assert.equal(isUnpaidBreak({ startAt, endAt: null }, after(30)), true);
  const piece = (kind: "meal" | "rest" | undefined, minutes: number) => ({ startAt, endAt: new Date(after(minutes)).toISOString(), ...(kind ? { kind } : {}) });
  assert.deepEqual(longRestBreakMinutes([piece("rest", 10), piece("rest", 29), piece("rest", 42), piece("meal", 60), piece(undefined, 60)], 0), [42]);
  assert.deepEqual(longRestBreakMinutes([{ startAt, endAt: null, kind: "rest" }], after(31)), [31]);
});

test("a meal break too short or too long to be one is shown to a manager", () => {
  const startAt = "2027-01-05T01:00:00.000Z";
  const at = (minutes: number) => Date.parse(startAt) + minutes * 60000;
  const piece = (kind: "meal" | "rest" | undefined, minutes: number) => ({ startAt, endAt: new Date(at(minutes)).toISOString(), ...(kind ? { kind } : {}) });
  assert.deepEqual(oddMealBreaks([piece("meal", 29), piece("meal", 30), piece("meal", 60), piece("meal", 61), piece("rest", 10), piece(undefined, 90)], 0), [
    { kind: "short", minutes: 29 },
    { kind: "long", minutes: 61 },
  ]);
  // Still going: never short, long once past the hour
  assert.deepEqual(oddMealBreaks([{ startAt, endAt: null, kind: "meal" }], at(5)), []);
  assert.deepEqual(oddMealBreaks([{ startAt, endAt: null, kind: "meal" }], at(300)), [{ kind: "long", minutes: 300 }]);
});

test("an open record counts worked time up to now, less a break still going", () => {
  const record = { inAt: "2027-01-04T22:00:00.000Z", breaks: [{ startAt: "2027-01-05T00:00:00.000Z", endAt: null }], outAt: null };
  assert.equal(workedMinutes(record, "2027-01-05T00:45:00.000Z"), 120);
  // Seconds are never rounded up into a minute
  assert.equal(workedMinutes({ inAt: "2027-01-04T22:00:00.000Z", breaks: [], outAt: "2027-01-04T22:09:59.000Z" }, "x"), 9);
});

test("a shift past midnight finishes the next day, and 24:00 is midnight", () => {
  const night = shiftMoments(SYD, { date: "2027-01-08", startTime: "22:00", endTime: "06:00" });
  assert.equal(new Date(night.startAt).toISOString(), "2027-01-08T11:00:00.000Z");
  assert.equal(new Date(night.endAt).toISOString(), "2027-01-08T19:00:00.000Z");
  const toMidnight = shiftMoments(SYD, { date: "2027-01-08", startTime: "16:00", endTime: "24:00" });
  assert.equal(new Date(toMidnight.endAt).toISOString(), "2027-01-08T13:00:00.000Z");
});

test("a night shift across the clocks going back is an hour longer in real time", () => {
  // Sydney clocks go back at 3am on Sunday 4 April 2027, so 10pm Saturday to 6am Sunday is 9 real hours
  const night = shiftMoments(SYD, { date: "2027-04-03", startTime: "22:00", endTime: "06:00" });
  assert.equal((night.endAt - night.startAt) / 3600000, 9);
  // And 7 real hours when the clocks go forward on Sunday 3 October 2027
  const spring = shiftMoments(SYD, { date: "2027-10-02", startTime: "22:00", endTime: "06:00" });
  assert.equal((spring.endAt - spring.startAt) / 3600000, 7);
});

test("a clock in belongs to the shift starting within 3 hours, never an absent one", () => {
  const morning = shift("2027-01-05", "09:00", "17:00");
  // 8:51am Sydney is 21:51 UTC the day before
  const early = Date.parse("2027-01-04T21:51:00.000Z");
  const matched = matchRosteredShift(SYD, early, [morning]);
  assert.equal(matched?.startAt, "2027-01-04T22:00:00.000Z");
  assert.equal(matched?.endAt, "2027-01-05T06:00:00.000Z");
  // Four hours early is not this shift
  assert.equal(matchRosteredShift(SYD, Date.parse("2027-01-04T18:00:00.000Z"), [morning]), null);
  // After the finish is not this shift either
  assert.equal(matchRosteredShift(SYD, Date.parse("2027-01-05T06:00:00.000Z"), [morning]), null);
  // A sick call shift is not one they're rostered to work
  assert.equal(matchRosteredShift(SYD, early, [{ ...morning, absent: true }]), null);
});

test("a clock in just before midnight matches the shift that starts after it", () => {
  const yesterday = shift("2027-01-04", "14:00", "22:00");
  const midnight = shift("2027-01-05", "00:00", "08:00");
  // 11:50pm on 4 Jan in Sydney
  const now = Date.parse("2027-01-04T12:50:00.000Z");
  assert.equal(matchRosteredShift(SYD, now, [yesterday, midnight])?.date, "2027-01-05");
  assert.deepEqual(candidateDates(SYD, now), ["2027-01-03", "2027-01-04", "2027-01-05"]);
  // Late in a night shift that began yesterday, the shift still matches
  const night = shift("2027-01-04", "22:00", "06:00");
  assert.equal(matchRosteredShift(SYD, Date.parse("2027-01-04T18:00:00.000Z"), [night])?.date, "2027-01-04");
});

test("a published week holds people to the published times, the draft only for sick calls and added shifts", () => {
  const cell = (startTime: string, endTime: string) => ({ date: "2027-01-05", startTime, endTime, unpaidBreakMinutes: 30, templateName: "Open" });
  // Moved in the draft but not published: they were told 9:00
  assert.equal(rosterCandidateFor(cell("12:00", "20:00"), cell("09:00", "17:00"))?.startTime, "09:00");
  // Called in to cover after publishing: only the draft has it
  assert.equal(rosterCandidateFor(cell("12:00", "20:00"), null)?.startTime, "12:00");
  // Taken off the draft but never republished: still the published shift they were told about
  assert.equal(rosterCandidateFor(null, cell("09:00", "17:00"))?.startTime, "09:00");
  // A sick call on the day: not rostered to work it, whatever the published copy says
  assert.equal(rosterCandidateFor({ ...cell("09:00", "17:00"), absence: { reason: "sick" } }, cell("09:00", "17:00"))?.absent, true);
  // absence null is an undone sick call
  assert.equal(rosterCandidateFor({ ...cell("09:00", "17:00"), absence: null }, null)?.absent, false);
  // Taken off their own published shift to cover someone: held to the hours they cover
  assert.equal(rosterCandidateFor({ ...cell("12:00", "20:00"), coversStaffId: "SAM" }, cell("09:00", "17:00"))?.startTime, "12:00");
  assert.equal(rosterCandidateFor(null, null), null);
  // A note shows once it's published, not while it's only in the draft
  const noted = { ...cell("09:00", "17:00"), staffNote: "Bring the keys" };
  assert.equal(rosterCandidateFor(noted, null)?.staffNote, undefined);
  assert.equal(rosterCandidateFor(noted, cell("09:00", "17:00"))?.staffNote, undefined);
  assert.equal(rosterCandidateFor(cell("09:00", "17:00"), noted)?.staffNote, "Bring the keys");
  // Covering other hours that day: the note was for the shift they no longer work
  assert.equal(rosterCandidateFor({ ...cell("12:00", "20:00"), coversStaffId: "SAM" }, noted)?.staffNote, undefined);
});

test("early and late are whole minutes and only past the window need a manager", () => {
  assert.equal(earlyStartMinutes("2027-01-04T21:51:00.000Z", "2027-01-04T22:00:00.000Z"), 9);
  assert.equal(earlyStartMinutes("2027-01-04T22:05:00.000Z", "2027-01-04T22:00:00.000Z"), 0);
  assert.equal(lateFinishMinutes("2027-01-05T06:10:59.000Z", "2027-01-05T06:00:00.000Z"), 10);
  const base = { rosteredStartAt: "2027-01-04T22:00:00.000Z", rosteredEndAt: "2027-01-05T06:00:00.000Z" };
  assert.deepEqual(decisionsNeeded({ ...base, inAt: "2027-01-04T21:50:00.000Z", outAt: null }, 10), []);
  assert.deepEqual(decisionsNeeded({ ...base, inAt: "2027-01-04T21:49:00.000Z", outAt: null }, 10), ["earlyStart"]);
  assert.deepEqual(decisionsNeeded({ ...base, inAt: "2027-01-04T21:49:00.000Z", outAt: "2027-01-05T06:11:00.000Z" }, 10), [
    "earlyStart",
    "lateFinish",
  ]);
  // A window of 0 sends any early minute to a manager
  assert.deepEqual(decisionsNeeded({ ...base, inAt: "2027-01-04T21:59:00.000Z", outAt: null }, 0), ["earlyStart"]);
  assert.deepEqual(decisionsNeeded({ rosteredStartAt: null, rosteredEndAt: null, inAt: "2027-01-04T21:59:00.000Z", outAt: null }, 10), [
    "unrostered",
  ]);
});

test("since words name the day when it isn't today in the store", () => {
  // 8:51am Monday 4 Jan 2027 in Sydney
  const inAt = "2027-01-03T21:51:00.000Z";
  assert.equal(sinceWords(SYD, inAt, "2027-01-04T01:00:00.000Z"), "8:51am");
  assert.equal(sinceWords(SYD, inAt, "2027-01-05T01:00:00.000Z"), "Mon 8:51am");
  const stale = planClockAction({ inAt, breaks: [] }, "clockIn", "2027-01-05T01:00:00.000Z", SYD);
  assert.equal((stale as { message: string }).message, "You're already clocked in, since Mon 8:51am");
});

test("an open record 16 hours after clock in is a forgotten clock out", () => {
  const open = { inAt: "2027-01-04T22:00:00.000Z" };
  assert.equal(isStaleOpen(open, Date.parse("2027-01-05T13:59:00.000Z")), false);
  assert.equal(isStaleOpen(open, Date.parse("2027-01-05T14:00:00.000Z")), true);
});

test("a shift later today is known about, but only while it is too early to clock in for it", () => {
  const today = shift("2027-01-05", "13:00", "21:00");
  const at = (time: string) => shiftMoments(SYD, shift("2027-01-05", time, "23:00")).startAt;
  assert.deepEqual(laterShiftToday(SYD, at("08:30"), [today]), { startTime: "13:00", endTime: "21:00" });
  // From three hours before, a clock in belongs to it
  assert.equal(laterShiftToday(SYD, at("10:00"), [today]), null);
  assert.notEqual(matchRosteredShift(SYD, at("10:00"), [today]), null);
  assert.equal(laterShiftToday(SYD, at("08:30"), [{ ...today, absent: true }]), null);
  assert.equal(laterShiftToday(SYD, at("08:30"), [shift("2027-01-06", "13:00", "21:00")]), null);
  assert.equal(laterShiftToday(SYD, at("22:00"), [today]), null);
});

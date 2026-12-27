import assert from "node:assert/strict";
import { test } from "node:test";
import { onNow } from "./on-now.ts";

// Sydney in January is 11 hours ahead of UTC
const at = (time: string, day = "2027-01-11") => `${day}T${time}:00.000Z`;
const TODAY = "2027-01-12";
const NINE_TEN = Date.parse(at("22:10"));
const person = (staffId: string, contactPhone: string | null = null) => ({ staffId, fullName: staffId, contactPhone });
const shift = (staffId: string, startTime: string, endTime = "17:00", extra: object = {}) => ({ staffId, date: TODAY, startTime, endTime, unpaidBreakMinutes: 0, templateName: "Day", ...extra });
const read = (over: Partial<Parameters<typeof onNow>[0]> = {}) => {
  const shifts = [shift("ann", "09:00"), shift("bob", "09:00"), shift("cat", "09:06"), shift("dan", "12:00")];
  return onNow({
    timeZone: "Australia/Sydney", nowMillis: NINE_TEN, staff: ["ann", "bob", "cat", "dan"].map((id) => person(id, id === "bob" ? "0400 000 000" : null)),
    open: [{ staffId: "ann", inAt: at("21:58"), breaks: [] }], clocked: [], isAway: () => false, draft: shifts, published: shifts, ...over,
  });
};

test("names who is in and who is more than 5 minutes late, with their phone", () => {
  assert.deepEqual(read().in, [{ staffId: "ann", fullName: "ann", since: at("21:58"), onBreak: false }]);
  assert.deepEqual(read().late, [{ staffId: "bob", fullName: "bob", startTime: "09:00", phone: "0400 000 000", finished: false }]);
});

test("someone on a break is in, and a clock out forgotten yesterday is not", () => {
  const seen = read({ open: [
    { staffId: "ann", inAt: at("21:58"), breaks: [{ kind: "rest", startAt: at("22:05"), endAt: null }] },
    { staffId: "dan", inAt: at("02:00"), breaks: [] },
  ] });
  assert.deepEqual(seen.in.map((one) => [one.staffId, one.onBreak]), [["ann", true]]);
});

const names = (over: Partial<Parameters<typeof onNow>[0]>) => read(over).late.map((one) => one.staffId);
const bobNine = shift("bob", "09:00");

test("nobody is late who is away, on leave, taken off or never shown the shift", () => {
  assert.deepEqual(names({ draft: [shift("bob", "09:00", "17:00", { absence: { reason: "sick" } })] }), []);
  assert.deepEqual(names({ isAway: (staffId, date) => staffId === "bob" && date === TODAY }), []);
  assert.deepEqual(names({ draft: [] }), []);
  assert.deepEqual(names({ published: [] }), []);
  assert.deepEqual(names({ draft: [shift("bob", "09:00", "17:00", { coversStaffId: "cat" })], published: [] }), ["bob"], "someone covering was asked directly");
});

test("only clock times for this shift count as coming", () => {
  const clocked = (extra: object) => names({ draft: [bobNine], clocked: [{ staffId: "bob", date: TODAY, outAt: null, notWorked: false, ...extra }] });
  assert.deepEqual(clocked({}), []);
  assert.deepEqual(clocked({ outAt: at("22:05") }), []);
  assert.deepEqual(clocked({ notWorked: true }), ["bob"]);
  assert.deepEqual(clocked({ outAt: at("21:00") }), ["bob"], "went home before it started");
  assert.deepEqual(clocked({ date: "2027-01-11" }), ["bob"], "yesterday's");
});

test("a night shift nobody came to stays until it ends", () => {
  const night = [shift("bob", "22:00", "06:00", { date: "2027-01-11" })];
  const seen = (time: string, day?: string) => names({ draft: night, published: night, nowMillis: Date.parse(at(time, day)) });
  assert.deepEqual(seen("11:10"), ["bob"], "10:10pm");
  assert.deepEqual(seen("15:00"), ["bob"], "2am");
  assert.deepEqual(seen("19:01"), [], "6:01am");
});

test("the time staff were shown counts, not a change they can't see yet", () => {
  assert.deepEqual(read({ draft: [shift("bob", "12:00")] }).late.map((one) => one.startTime), ["09:00"]);
  assert.equal(read({ nowMillis: Date.parse(at("07:00", TODAY)) }).late.find((one) => one.staffId === "bob")!.finished, true);
});

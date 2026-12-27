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
    open: [{ staffId: "ann", inAt: at("21:58"), breaks: [] }], clockedToday: new Set(), draft: shifts, published: shifts, ...over,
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

test("nobody is late who is away, taken off, already finished, or never shown a roster", () => {
  const names = (over: Partial<Parameters<typeof onNow>[0]>) => read(over).late.map((one) => one.staffId);
  const ann = shift("ann", "09:00");
  assert.deepEqual(names({ draft: [ann, shift("bob", "09:00", "17:00", { absence: { reason: "sick" } })] }), []);
  assert.deepEqual(names({ draft: [ann] }), []);
  assert.deepEqual(names({ clockedToday: new Set(["bob"]) }), []);
  assert.deepEqual(names({ published: null }), []);
});

test("the time staff were shown counts, not a change they can't see yet", () => {
  assert.deepEqual(read({ draft: [shift("bob", "12:00")] }).late.map((one) => one.startTime), ["09:00"]);
  assert.equal(read({ nowMillis: Date.parse(at("07:00", TODAY)) }).late.find((one) => one.staffId === "bob")!.finished, true);
});

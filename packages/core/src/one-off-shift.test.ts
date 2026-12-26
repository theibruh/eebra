import { test } from "node:test";
import assert from "node:assert/strict";
import { activityOf } from "./activity.ts";
import { readShiftTimes, readStaffNote } from "./one-off-shift.ts";
import { changesNeedingNotice, isSmallChange, publishedChanges } from "./roster-lifecycle.ts";
import type { PublishedShift } from "./types.ts";

const meal = { kind: "meal" as const, minutes: 30, startTime: "12:00" };

test("reads a shift's own times, and says what is wrong with them", () => {
  assert.deepEqual(readShiftTimes({ startTime: "10:00", endTime: "15:00", breaks: [meal] }), { ok: true, times: { startTime: "10:00", endTime: "15:00", unpaidBreakMinutes: 30, breaks: [meal] } });
  assert.equal(readShiftTimes({ startTime: "22:00", endTime: "02:00", breaks: [{ ...meal, startTime: "00:30" }] }).ok, true);
  for (const bad of [null, [], "x", {}, { startTime: "10:00", endTime: "15:00" }, { startTime: "10:00", endTime: "10:00", breaks: [] }, { startTime: "24:00", endTime: "10:00", breaks: [] }, { startTime: "9:00", endTime: "10:00", breaks: [] },
    { startTime: "10:00", endTime: "15:00", breaks: [{ ...meal, startTime: "16:00" }] }, { startTime: "10:00", endTime: "10:30", breaks: [{ ...meal, startTime: null }] }, { startTime: "10:00", endTime: "15:00", breaks: [], name: "x" }]) {
    assert.equal(readShiftTimes(bad).ok, false, JSON.stringify(bad));
  }
});

test("a note is one line of up to 140 characters, and nothing at all is no note", () => {
  assert.deepEqual(readStaffNote("  Bring the\n keys  "), { ok: true, note: "Bring the keys" });
  assert.deepEqual(readStaffNote("   "), { ok: true, note: null });
  assert.deepEqual(readStaffNote(null), { ok: true, note: null });
  assert.equal(readStaffNote("\u{1F511}".repeat(140)).ok, true);
  assert.equal(readStaffNote("a".repeat(141)).ok, false);
  assert.equal(readStaffNote(5).ok, false);
});

test("a new note is a change staff see, but it needs no notice", () => {
  const shift: PublishedShift = { date: "2026-12-23", staffId: "A", templateName: "Open", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 };
  const changes = publishedChanges([shift], [{ ...shift, staffNote: "Bring the keys" }]);
  assert.equal(changes.length, 1);
  assert.equal(isSmallChange(changes[0]!), true);
  assert.deepEqual(changesNeedingNotice(changes, "2026-12-22", () => "sevenDaysOrAgreement"), []);
});

test("the history says which parts of a shift changed, before and after", () => {
  const shift = { startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30, breaks: [meal] };
  const event = activityOf.shiftChanged({ staffId: "A", name: "Ann" }, "2026-12-23", shift, { ...shift, endTime: "15:00", staffNote: "Bring the keys" }, "2026-12-20T00:00:00.000Z");
  assert.match(event.what, /changed the times and note on \{whose\} shift/);
  assert.equal(event.before, "9:00am to 5:00pm, no note");
  assert.equal(event.after, '9:00am to 3:00pm, note "Bring the keys"');
});

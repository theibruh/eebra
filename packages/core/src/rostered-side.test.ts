import { test } from "node:test";
import assert from "node:assert/strict";
import { rosteredSideOfWeek, rosterUsedWords, type DraftShift } from "./rostered-side.ts";
import type { PublishedShift } from "./types.ts";

const WEEK = "2026-12-21";
const TUESDAY = "2026-12-22";
const SICK = { reason: "sick" as const, paidLeave: true };

function shift(staffId: string, date = TUESDAY, startTime = "09:00", extra: Partial<DraftShift> = {}): DraftShift {
  return { staffId, date, templateName: "Open", startTime, endTime: "17:00", unpaidBreakMinutes: 30, ...extra };
}

function side(published: PublishedShift[], draft: DraftShift[], status: "published" | "locked" = "published") {
  return rosteredSideOfWeek(WEEK, { status, published: { at: "2026-12-15T00:00:00.000Z", shifts: published } }, draft);
}

const cells = (list: readonly { staffId: string; startTime: string }[]) => list.map((item) => `${item.staffId} ${item.startTime}`).sort();

test("a week never published uses its draft as it stands", () => {
  for (const header of [null, { status: "draft" as const }]) {
    const week = rosteredSideOfWeek(WEEK, header, [shift("A", TUESDAY, "09:00", { extraHoursAgreed: true, absence: SICK })]);
    assert.deepEqual(week.info, { weekStart: WEEK, source: "draft", publishedAt: null, changesNotCounted: 0 });
    assert.equal(week.shifts.length, 1);
    assert.equal(week.shifts[0]!.extraHoursAgreed, true);
    assert.deepEqual(week.shifts[0]!.absence, SICK);
    assert.deepEqual(week.notPublished, []);
  }
});

test("a published or locked week uses the published copy: draft edits, additions and removals don't count", () => {
  for (const status of ["published", "locked"] as const) {
    const week = side([shift("MOVED"), shift("REMOVED")], [shift("MOVED", TUESDAY, "12:00"), shift("ADDED")], status);
    assert.deepEqual(cells(week.shifts), ["MOVED 09:00", "REMOVED 09:00"]);
    assert.deepEqual(cells(week.notPublished), ["ADDED 09:00"]);
    assert.deepEqual(week.info, { weekStart: WEEK, source: "published", publishedAt: "2026-12-15T00:00:00.000Z", changesNotCounted: 3 });
  }
});

test("a week published with no shifts has nobody rostered, whatever is in the draft", () => {
  const week = side([], [shift("A")]);
  assert.deepEqual(week.shifts, []);
  assert.equal(week.info.source, "published");
  assert.equal(week.info.changesNotCounted, 1);
});

test("a sick call counts at the published times, and its note never comes along", () => {
  const draft = shift("A", TUESDAY, "12:00", { absence: { ...SICK, note: "Private", recordedByEmail: "boss@example.com" } as never });
  const week = side([shift("A")], [draft]);
  assert.deepEqual(cells(week.shifts), ["A 09:00"]);
  assert.deepEqual(week.shifts[0]!.absence, SICK);
  assert.doesNotMatch(JSON.stringify(week), /Private|boss/);
});

test("cover counts at once while the person is away, and stops when the sick call is undone", () => {
  const cover = shift("B", TUESDAY, "10:00", { coversStaffId: "A" });
  const away = side([shift("A")], [shift("A", TUESDAY, "09:00", { absence: SICK }), cover]);
  assert.deepEqual(cells(away.shifts), ["A 09:00", "B 10:00"]);
  assert.equal(away.info.changesNotCounted, 0);
  const back = side([shift("A")], [shift("A"), cover]);
  assert.deepEqual(cells(back.shifts), ["A 09:00"]);
  assert.equal(back.info.changesNotCounted, 1);
});

test("someone taken off their own published shift to cover counts at the times they cover", () => {
  const week = side([shift("A"), shift("B", TUESDAY, "15:00")], [shift("A", TUESDAY, "09:00", { absence: SICK }), shift("B", TUESDAY, "09:00", { coversStaffId: "A" })]);
  assert.deepEqual(cells(week.shifts), ["A 09:00", "B 09:00"]);
  assert.equal(week.info.changesNotCounted, 0);
});

test("someone covering who then calls in sick keeps their leave, and their own cover counts too", () => {
  const week = side(
    [shift("A")],
    [shift("A", TUESDAY, "09:00", { absence: SICK }), shift("B", TUESDAY, "10:00", { coversStaffId: "A", absence: SICK }), shift("C", TUESDAY, "11:00", { coversStaffId: "B" })],
  );
  assert.deepEqual(cells(week.shifts), ["A 09:00", "B 10:00", "C 11:00"]);
  assert.deepEqual(week.notPublished, []);
});

test("someone added after publishing and marked away keeps the leave a manager gave them", () => {
  const week = side([], [shift("A", TUESDAY, "09:00", { absence: SICK })]);
  assert.deepEqual(week.shifts.map((one) => one.absence), [SICK]);
});

test("ticks about the day always carry over, extra hours agreed only while the times still match", () => {
  const ticks = { extraHoursAgreed: true, noSchoolToday: true, dayOffMoved: true };
  const same = side([shift("A")], [shift("A", TUESDAY, "09:00", ticks)]).shifts[0]!;
  assert.deepEqual([same.extraHoursAgreed, same.noSchoolToday, same.dayOffMoved], [true, true, true]);
  const moved = side([shift("A")], [shift("A", TUESDAY, "08:00", ticks)]).shifts[0]!;
  assert.deepEqual([moved.extraHoursAgreed, moved.noSchoolToday, moved.dayOffMoved], [false, true, true]);
  const removed = side([shift("A")], []).shifts[0]!;
  assert.deepEqual([removed.extraHoursAgreed, removed.noSchoolToday, removed.dayOffMoved], [false, false, false]);
});

test("the words say which roster was used", () => {
  const week = (source: "published" | "draft", changesNotCounted = 0, hasShifts = true) => ({ source, changesNotCounted, hasShifts });
  assert.equal(rosterUsedWords([]), "");
  assert.equal(rosterUsedWords([week("draft", 0, false)]), "");
  assert.equal(rosterUsedWords([week("published"), week("draft", 0, false)]), "Rostered is the published roster, the one staff were shown.");
  assert.equal(rosterUsedWords([week("draft"), week("draft")]), "None of these rosters are published yet, so rostered uses the drafts.");
  assert.equal(rosterUsedWords([week("published"), week("draft")]), "Rostered is the published roster, except 1 week that isn't published yet, which uses its draft.");
  assert.equal(
    rosterUsedWords([week("published", 2), week("published")]),
    "Rostered is the published roster, the one staff were shown. 2 roster changes in the weeks this period touches aren't published yet, so they aren't counted.",
  );
  assert.equal(rosterUsedWords([week("published", 1, false)]), "1 roster change isn't published yet, so it isn't counted.");
});

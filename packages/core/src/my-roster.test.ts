import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MY_ROSTER_WEEKS_AHEAD,
  MY_ROSTER_WEEKS_BACK,
  agreeRefusal,
  agreementSortKey,
  MY_CHANGES_CEILING,
  isChangeStillCurrent,
  keepMyChanges,
  myChangesFrom,
  myRosterWeekStarts,
  type HistoryForWeek,
} from "./my-roster.ts";
import { publishedChanges } from "./roster-lifecycle.ts";
import type { PublishedShift } from "./types.ts";

function shift(date: string, staffId: string, overrides: Partial<PublishedShift> = {}): PublishedShift {
  return { date, staffId, templateName: "Open", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30, ...overrides };
}

const WEEK = "2026-12-21";

test("weeks run from two before the current week to six after, on the store's own week start day", () => {
  const monday = myRosterWeekStarts("2026-12-24", 1);
  assert.equal(monday.length, MY_ROSTER_WEEKS_BACK + 1 + MY_ROSTER_WEEKS_AHEAD);
  assert.equal(monday[0], "2026-12-07");
  assert.equal(monday[MY_ROSTER_WEEKS_BACK], "2026-12-21");
  assert.equal(monday.at(-1), "2027-02-01");
  // A store whose week starts on Wednesday: Thursday 24 Dec sits in the week from Wednesday 23 Dec
  const wednesday = myRosterWeekStarts("2026-12-24", 3);
  assert.equal(wednesday[MY_ROSTER_WEEKS_BACK], "2026-12-23");
  // Today is the first day of the week
  assert.equal(myRosterWeekStarts("2026-12-27", 7)[MY_ROSTER_WEEKS_BACK], "2026-12-27");
});

test("weeks crossing the new year stay seven days apart", () => {
  const weeks = myRosterWeekStarts("2026-12-31", 1);
  for (let index = 1; index < weeks.length; index++) {
    const gap = (Date.parse(weeks[index]!) - Date.parse(weeks[index - 1]!)) / 86_400_000;
    assert.equal(gap, 7);
  }
});

test("an agreement key names the week, the publish, the day and the person", () => {
  assert.equal(
    agreementSortKey(WEEK, "2026-12-20T04:04:00.000Z", "2026-12-23", "S1"),
    "AGREE#2026-12-21#2026-12-20T04:04:00.000Z#2026-12-23#S1",
  );
});

function history(at: string, before: PublishedShift[], after: PublishedShift[]): HistoryForWeek {
  return { at, weekStart: WEEK, changes: publishedChanges(before, after) };
}

test("only the person's own changes are listed, newest publish first", () => {
  const v1 = [shift("2026-12-22", "S1"), shift("2026-12-22", "S2")];
  const v2 = [shift("2026-12-22", "S1", { endTime: "15:00" }), shift("2026-12-22", "S2", { endTime: "13:00" })];
  const v3 = [...v2, shift("2026-12-24", "S1")];
  const entries = [history("2026-12-19T01:00:00.000Z", v1, v2), history("2026-12-20T01:00:00.000Z", v2, v3)];
  const mine = myChangesFrom("S1", entries, new Map([[WEEK, v3]]));
  assert.deepEqual(
    mine.map((item) => [item.publishAt, item.change.date, item.change.kind, item.current]),
    [
      ["2026-12-20T01:00:00.000Z", "2026-12-24", "added", true],
      ["2026-12-19T01:00:00.000Z", "2026-12-22", "changed", true],
    ],
  );
  assert.ok(mine.every((item) => item.change.staffId === "S1"));
  assert.deepEqual(myChangesFrom("S3", entries, new Map([[WEEK, v3]])), []);
});

test("a change replaced by a later publish is no longer current", () => {
  const v1 = [shift("2026-12-22", "S1")];
  const v2 = [shift("2026-12-22", "S1", { endTime: "15:00" })];
  const v3 = [shift("2026-12-22", "S1", { endTime: "17:00" })];
  const entries = [history("2026-12-19T01:00:00.000Z", v1, v2), history("2026-12-20T01:00:00.000Z", v2, v3)];
  const mine = myChangesFrom("S1", entries, new Map([[WEEK, v3]]));
  assert.deepEqual(mine.map((item) => item.current), [true, false]);
});

test("changed back and forth: the old change still reads as replaced even though the times match again", () => {
  const a = [shift("2026-12-22", "S1")];
  const b = [shift("2026-12-22", "S1", { endTime: "15:00" })];
  const entries = [
    history("2026-12-18T01:00:00.000Z", a, b),
    history("2026-12-19T01:00:00.000Z", b, a),
    history("2026-12-20T01:00:00.000Z", a, b),
  ];
  const mine = myChangesFrom("S1", entries, new Map([[WEEK, b]]));
  assert.deepEqual(mine.map((item) => [item.publishAt.slice(8, 10), item.current]), [["20", true], ["19", false], ["18", false]]);
});

test("a removed shift is current while the day stays empty", () => {
  const v1 = [shift("2026-12-22", "S1")];
  const entries = [history("2026-12-19T01:00:00.000Z", v1, [])];
  assert.equal(myChangesFrom("S1", entries, new Map([[WEEK, []]]))[0]!.current, true);
  // Without the published copy nothing can be confirmed
  assert.equal(myChangesFrom("S1", entries, new Map())[0]!.current, false);
});

test("the published copy is checked too, for a change a cut down history record missed", () => {
  const change = publishedChanges([shift("2026-12-22", "S1")], [shift("2026-12-22", "S1", { endTime: "15:00" })])[0]!;
  assert.equal(isChangeStillCurrent(change, "2026-12-19T01:00:00.000Z", [], [shift("2026-12-22", "S1", { endTime: "16:00" })]), false);
  assert.equal(isChangeStillCurrent(change, "2026-12-19T01:00:00.000Z", [], [shift("2026-12-22", "S1", { endTime: "15:00" })]), true);
});

test("a change on a day outside the publish's week is ignored", () => {
  const stray: HistoryForWeek = {
    at: "2026-12-19T01:00:00.000Z",
    weekStart: WEEK,
    changes: [{ date: "2027-01-05", staffId: "S1", kind: "added", after: shift("2027-01-05", "S1") }],
  };
  assert.deepEqual(myChangesFrom("S1", [stray], new Map([[WEEK, []]])), []);
});

test("agreeing is refused for a day already past and for a replaced change", () => {
  const change = publishedChanges([], [shift("2026-12-24", "S1")])[0]!;
  assert.equal(agreeRefusal(change, true, "2026-12-24", false), null);
  assert.equal(agreeRefusal(change, true, "2026-12-25", false), "dayPassed");
  assert.equal(agreeRefusal(change, false, "2026-12-23", false), "replaced");
});

test("changes still waiting come first and are never cut off by many newer settled ones", () => {
  const settled = Array.from({ length: MY_CHANGES_CEILING + 20 }, (_unused, index) => ({
    publishAt: `2026-12-${String(10 + (index % 10)).padStart(2, "0")}T01:00:${String(index % 60).padStart(2, "0")}.000Z`,
    date: "2026-12-22",
    agreedAt: "2026-12-20T00:00:00.000Z",
    cannotAgree: null,
  }));
  const waiting = { publishAt: "2026-12-01T01:00:00.000Z", date: "2026-12-30", agreedAt: null, cannotAgree: null };
  const kept = keepMyChanges([...settled, waiting]);
  assert.equal(kept.length, MY_CHANGES_CEILING);
  assert.equal(kept[0], waiting);
  for (let index = 2; index < kept.length; index++) assert.ok(kept[index - 1]!.publishAt >= kept[index]!.publishAt);
});

test("a moved break doesn't undo a change of hours, but an older moved break is old news once it moves again", () => {
  const lunch = (startTime: string) => shift("2026-12-23", "A", { breaks: [{ kind: "meal", minutes: 30, startTime }] });
  const [first, second, third] = [lunch("12:00"), lunch("12:30"), lunch("13:00")];
  const moves = [history("2026-12-20T01:00:00.000Z", [first], [second]), history("2026-12-20T02:00:00.000Z", [second], [third])];
  assert.deepEqual(myChangesFrom("A", moves, new Map([[WEEK, [third]]])).map((one) => one.current), [true, false]);
  const longer = { ...first, endTime: "18:00" };
  const hours = [history("2026-12-20T01:00:00.000Z", [first], [longer]), history("2026-12-20T02:00:00.000Z", [longer], [{ ...longer, breaks: third.breaks }])];
  assert.deepEqual(myChangesFrom("A", hours, new Map([[WEEK, [{ ...longer, breaks: third.breaks }]]])).map((one) => one.current), [true, true]);
});

test("a shift taken off for their own approved leave needs no agreement, any other change on that day still does", () => {
  const before = [shift("2026-12-24", "S1")];
  const removed = publishedChanges(before, [])[0]!;
  assert.equal(agreeRefusal(removed, true, "2026-12-20", true), "ownLeave");
  assert.equal(agreeRefusal(removed, true, "2026-12-20", false), null);
  const added = publishedChanges([], before)[0]!;
  assert.equal(agreeRefusal(added, true, "2026-12-20", true), null);
});

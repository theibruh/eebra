import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PUBLISH_HISTORY_CHANGE_CEILING,
  PUBLISH_HISTORY_PAGE_SIZE,
  buildPublishHistoryEntry,
  canLockWeek,
  changeNoticeRule,
  changesNeedingNotice,
  publishHistorySummary,
  publishedChanges,
  shortNoticeChanges,
} from "./roster-lifecycle.ts";
import type { PublishedShift } from "./types.ts";

function shift(date: string, staffId: string, overrides: Partial<PublishedShift> = {}): PublishedShift {
  return { date, staffId, templateName: "Open", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30, ...overrides };
}

test("nothing changed gives no changes", () => {
  const week = [shift("2026-12-21", "A"), shift("2026-12-22", "B")];
  assert.deepEqual(publishedChanges(week, [...week].reverse()), []);
});

test("a never published week has every shift as added", () => {
  const changes = publishedChanges([], [shift("2026-12-22", "A"), shift("2026-12-21", "B")]);
  assert.deepEqual(changes.map((change) => [change.date, change.kind]), [["2026-12-21", "added"], ["2026-12-22", "added"]]);
  assert.equal(changes[0]!.before, undefined);
});

test("added, removed and changed are told apart and sorted by date then person", () => {
  const published = [shift("2026-12-21", "A"), shift("2026-12-23", "B"), shift("2026-12-23", "A")];
  const current = [shift("2026-12-21", "A", { endTime: "15:00" }), shift("2026-12-23", "A"), shift("2026-12-22", "C")];
  const changes = publishedChanges(published, current);
  assert.deepEqual(
    changes.map((change) => [change.date, change.staffId, change.kind]),
    [["2026-12-21", "A", "changed"], ["2026-12-22", "C", "added"], ["2026-12-23", "B", "removed"]],
  );
  assert.equal(changes[0]!.before!.endTime, "17:00");
  assert.equal(changes[0]!.after!.endTime, "15:00");
  assert.equal(changes[2]!.after, undefined);
});

test("a new break length or shift name counts as a change", () => {
  assert.equal(publishedChanges([shift("2026-12-21", "A")], [shift("2026-12-21", "A", { unpaidBreakMinutes: 0 })]).length, 1);
  assert.equal(publishedChanges([shift("2026-12-21", "A")], [shift("2026-12-21", "A", { templateName: "Mid" })]).length, 1);
});

test("extra fields on a shift record are not a change and are not copied", () => {
  const record = { ...shift("2026-12-21", "A"), templateId: "X", updatedAt: "later" } as PublishedShift;
  assert.deepEqual(publishedChanges([shift("2026-12-21", "A")], [record]), []);
  const added = publishedChanges([], [record])[0]!.after!;
  assert.deepEqual(Object.keys(added).sort(), ["date", "endTime", "staffId", "startTime", "templateName", "unpaidBreakMinutes"]);
});

test("short notice is today up to 6 days ahead, past days and 7 days ahead are left out", () => {
  // Today Sunday 20 Dec 2026
  const changes = publishedChanges(
    [],
    [shift("2026-12-19", "A"), shift("2026-12-20", "A"), shift("2026-12-26", "A"), shift("2026-12-27", "A")],
  );
  assert.deepEqual(shortNoticeChanges(changes, "2026-12-20").map((change) => change.date), ["2026-12-20", "2026-12-26"]);
});

test("short notice counts across a month and year end", () => {
  const changes = publishedChanges([shift("2027-01-02", "A")], []);
  assert.equal(shortNoticeChanges(changes, "2026-12-28").length, 1);
  assert.equal(shortNoticeChanges(changes, "2026-12-26").length, 0);
});

test("the notice rule depends on the award and the person's type", () => {
  assert.equal(changeNoticeRule("MA000004", "partTime"), "retailPartTime");
  assert.equal(changeNoticeRule("MA000004", "fullTime"), "retailOther");
  // Retail 15.9 says "employees other than part-time employees", so casuals are in
  assert.equal(changeNoticeRule("MA000004", "casual"), "retailOther");
  assert.equal(changeNoticeRule("MA000004", null), "retailOther");
  assert.equal(changeNoticeRule("MA000003", "partTime"), "fastFoodPartTime");
  assert.equal(changeNoticeRule("MA000003", "fullTime"), null);
  assert.equal(changeNoticeRule("MA000003", "casual"), null);
  assert.equal(changeNoticeRule("MA000003", null), "fastFoodPartTime");
  for (const award of ["MA000119", "MA000009"] as const) {
    assert.equal(changeNoticeRule(award, "fullTime"), "sevenDaysOrAgreement");
    assert.equal(changeNoticeRule(award, "partTime"), "sevenDaysOrAgreement");
    assert.equal(changeNoticeRule(award, null), "sevenDaysOrAgreement");
    assert.equal(changeNoticeRule(award, "casual"), null);
  }
  assert.equal(changeNoticeRule(null, "casual"), "noAward");
});

test("changes needing notice: under 7 days for most rules, any future day for a Fast Food part timer, never past days", () => {
  // Today Sunday 20 Dec 2026. A and B are listed under different rules, C has none.
  const rules: Record<string, ReturnType<typeof changeNoticeRule>> = { A: "sevenDaysOrAgreement", B: "fastFoodPartTime", C: null };
  const changes = publishedChanges(
    [],
    [
      shift("2026-12-19", "A"),
      shift("2026-12-22", "A"),
      shift("2026-12-28", "A"),
      shift("2026-12-19", "B"),
      shift("2027-01-10", "B"),
      shift("2026-12-21", "C"),
    ],
  );
  const needed = changesNeedingNotice(changes, "2026-12-20", (staffId) => rules[staffId] ?? null);
  assert.deepEqual(
    needed.map((item) => [item.change.staffId, item.change.date, item.rule]),
    [["A", "2026-12-22", "sevenDaysOrAgreement"], ["B", "2027-01-10", "fastFoodPartTime"]],
  );
});

function entryInput(previous: PublishedShift[] | null, current: PublishedShift[], names: Record<string, string> = {}) {
  return {
    previous,
    current,
    at: "2026-12-20T04:04:00.000Z",
    byUserId: "U1",
    byEmail: "owner@example.com",
    nameOf: (staffId: string) => names[staffId] ?? null,
  };
}

test("history: a first publish records the shift count and no changes", () => {
  const entry = buildPublishHistoryEntry(entryInput(null, [shift("2026-12-21", "A"), shift("2026-12-22", "B")], { A: "Sam" }));
  assert.equal(entry.firstPublish, true);
  assert.equal(entry.shiftCount, 2);
  assert.equal(entry.changeCount, 0);
  assert.deepEqual(entry.changes, []);
  assert.deepEqual(entry.names, {});
  assert.equal(entry.byEmail, "owner@example.com");
  assert.equal(entry.at, "2026-12-20T04:04:00.000Z");
});

test("history: a first publish of an empty week is still a first publish", () => {
  const entry = buildPublishHistoryEntry(entryInput(null, []));
  assert.equal(entry.firstPublish, true);
  assert.equal(publishHistorySummary(entry), "Published with no shifts");
});

test("history: a later publish records each change with old and new times, and names at that moment", () => {
  const previous = [shift("2026-12-21", "A"), shift("2026-12-23", "B")];
  const current = [shift("2026-12-21", "A", { startTime: "11:00", endTime: "19:00" }), shift("2026-12-22", "C")];
  const entry = buildPublishHistoryEntry(entryInput(previous, current, { A: "Sam", B: "Alex" }));
  assert.equal(entry.firstPublish, false);
  assert.equal(entry.shiftCount, 2);
  assert.equal(entry.changeCount, 3);
  assert.deepEqual(entry.changes.map((change) => [change.staffId, change.kind]), [["A", "changed"], ["C", "added"], ["B", "removed"]]);
  assert.equal(entry.changes[0]!.before!.startTime, "09:00");
  assert.equal(entry.changes[0]!.after!.startTime, "11:00");
  // C was removed from the store before this publish, so no name is kept and the screen says so
  assert.deepEqual(entry.names, { A: "Sam", B: "Alex" });
});

test("history: publishing again with nothing changed is recorded as no changes", () => {
  const week = [shift("2026-12-21", "A")];
  const entry = buildPublishHistoryEntry(entryInput(week, week));
  assert.equal(entry.firstPublish, false);
  assert.equal(entry.changeCount, 0);
  assert.equal(publishHistorySummary(entry), "Published again, no changes");
});

test("history: past the ceiling the count stays true and the kept list is cut", () => {
  const current: PublishedShift[] = [];
  for (let index = 0; index < PUBLISH_HISTORY_CHANGE_CEILING + 20; index++) {
    current.push(shift("2026-12-21", `S${String(index).padStart(4, "0")}`));
  }
  const entry = buildPublishHistoryEntry(entryInput([], current));
  assert.equal(entry.changeCount, PUBLISH_HISTORY_CHANGE_CEILING + 20);
  assert.equal(entry.changes.length, PUBLISH_HISTORY_CHANGE_CEILING);
});

test("history: a record at the ceiling with long names fits well inside DynamoDB's 400 KB item cap", () => {
  const longName = "N".repeat(60);
  const previous: PublishedShift[] = [];
  const current: PublishedShift[] = [];
  const names: Record<string, string> = {};
  for (let index = 0; index < PUBLISH_HISTORY_CHANGE_CEILING; index++) {
    // ULID length ids, every change a "changed" one (the biggest kind, with old and new copies)
    const staffId = `01JF${String(index).padStart(22, "0")}`;
    previous.push(shift("2026-12-21", staffId, { templateName: longName }));
    current.push(shift("2026-12-21", staffId, { templateName: longName.toLowerCase(), unpaidBreakMinutes: 120 }));
    names[staffId] = "M".repeat(80);
  }
  const entry = buildPublishHistoryEntry(entryInput(previous, current, names));
  assert.equal(entry.changes.length, PUBLISH_HISTORY_CHANGE_CEILING);
  // JSON is a little larger than DynamoDB's own count, so this is a safe upper bound. A full page of these
  // must also stay inside Lambda's 6 MB reply.
  assert.ok(JSON.stringify(entry).length < 200_000, `history record is ${JSON.stringify(entry).length} bytes`);
  assert.ok(JSON.stringify(entry).length * PUBLISH_HISTORY_PAGE_SIZE < 4_000_000);
});

test("history summary wording", () => {
  assert.equal(publishHistorySummary({ firstPublish: true, shiftCount: 1, changeCount: 0 }), "Published 1 shift");
  assert.equal(publishHistorySummary({ firstPublish: true, shiftCount: 12, changeCount: 0 }), "Published 12 shifts");
  assert.equal(publishHistorySummary({ firstPublish: false, shiftCount: 12, changeCount: 1 }), "1 change");
  assert.equal(publishHistorySummary({ firstPublish: false, shiftCount: 12, changeCount: 4 }), "4 changes");
});

test("a week can be locked only once its last day has passed", () => {
  // Week Monday 21 Dec to Sunday 27 Dec 2026
  assert.equal(canLockWeek("2026-12-21", "2026-12-20"), false);
  assert.equal(canLockWeek("2026-12-21", "2026-12-21"), false);
  assert.equal(canLockWeek("2026-12-21", "2026-12-27"), false);
  assert.equal(canLockWeek("2026-12-21", "2026-12-28"), true);
  assert.equal(canLockWeek("2026-12-21", "2027-03-01"), true);
  // A week across the year end, starting on a Thursday
  assert.equal(canLockWeek("2026-12-31", "2027-01-06"), false);
  assert.equal(canLockWeek("2026-12-31", "2027-01-07"), true);
});

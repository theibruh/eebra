import { test } from "node:test";
import assert from "node:assert/strict";
import { changeNoticeRule, changesNeedingNotice, publishedChanges, shortNoticeChanges } from "./roster-lifecycle.ts";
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

import assert from "node:assert/strict";
import { test } from "node:test";
import { NOTICES_CEILING, keepNotices, storeNotices, type StoreNoticeInput } from "./my-notices.ts";

const at = (day: number) => `2027-01-${String(day).padStart(2, "0")}T00:00:00.000Z`;
type Input = StoreNoticeInput<string>;
const read = (over: Partial<Input>) =>
  storeNotices<string>({ storeId: "S", storeName: "Cafe", userId: "me", email: "me@example.com", requests: [], availability: [], weeks: [], changes: [], ownPublishes: new Set(), offers: [], timeChanges: [], ...over });
const request = (over: Partial<Input["requests"][number]> = {}): Input["requests"][number] => ({
  requestId: "r1", kind: "annualLeave", startDate: "2027-02-01", endDate: "2027-02-03", status: "approved", createdAt: at(1), createdByUserId: "me", createdByManager: false, decidedAt: at(2), decidedByUserId: "boss", ...over,
});

test("an answered request is news, a waiting or cancelled one isn't, nor is one they decided themselves", () => {
  const [approved] = read({ requests: [request()] });
  assert.deepEqual(approved, { kind: "timeOff", approved: true, cancelled: false, added: false, note: null, request: "annualLeave", startDate: "2027-02-01", endDate: "2027-02-03", id: "S.r1", at: at(2), storeId: "S", storeName: "Cafe" });
  const [declined] = read({ requests: [request({ status: "rejected", decisionNote: "Too busy" })] });
  assert.ok(declined?.kind === "timeOff" && !declined.approved && declined.note === "Too busy");
  const noNews: Partial<Input["requests"][number]>[] = [{ status: "pending" as const, decidedAt: undefined }, { status: "cancelled" as const, cancelledAt: at(3), cancelledByEmail: "me@example.com" }, { decidedByUserId: "me" }];
  for (const over of noNews) assert.deepEqual(read({ requests: [request(over)] }), []);
});

test("leave a manager cancelled after approving it is news, so nobody misses a shift", () => {
  const [found] = read({ requests: [request({ status: "cancelled", cancelledAt: at(3), cancelledByEmail: "boss@example.com" })] });
  assert.ok(found?.kind === "timeOff" && found.cancelled && found.at === at(3));
});

test("a manager isn't told about their own publish, nor someone added later that the roster is out", () => {
  const weeks = [{ weekStart: "2027-01-11", firstPublishedAt: at(5), shifts: [{ date: "2027-01-13", paidMinutes: 450 }] }];
  const added = { weekStart: "2027-01-11", publishAt: at(6), date: "2027-01-13", before: null, after: "new", current: true, agreedAt: null, cannotAgree: null };
  assert.deepEqual(read({ weeks, changes: [added] }).map((one) => one.kind), ["shiftsChanged"]);
  assert.deepEqual(read({ weeks, changes: [{ ...added, before: "old" }] }).map((one) => one.kind), ["rosterOut", "shiftsChanged"]);
  assert.deepEqual(read({ weeks, changes: [{ ...added, before: "old" }], ownPublishes: new Set([`2027-01-11|${at(5)}`, `2027-01-11|${at(6)}`]) }), []);
});

test("time off a manager put in for them is news from when it was put in", () => {
  const [added] = read({ requests: [request({ createdByManager: true, createdByUserId: "boss", decidedAt: undefined, decidedByUserId: undefined })] });
  assert.ok(added?.kind === "timeOff" && added.added && added.at === at(1));
  assert.deepEqual(read({ requests: [request({ createdByManager: true, decidedAt: undefined, decidedByUserId: undefined })] }), [], "a manager's own");
});

test("a roster coming out counts the shifts they still work, and says nothing with none", () => {
  const week = (shifts: Input["weeks"][number]["shifts"]) => read({ weeks: [{ weekStart: "2027-01-11", firstPublishedAt: at(5), shifts }] });
  const [out] = week([{ date: "2027-01-11", paidMinutes: 450 }, { date: "2027-01-12", paidMinutes: 300 }, { date: "2027-01-13", paidMinutes: 450, away: true }]);
  assert.ok(out?.kind === "rosterOut" && out.shifts === 2 && out.minutes === 750 && out.at === at(5));
  assert.deepEqual(week([]), []);
});

test("changes in one publish are one piece of news, and one changed again since is left out", () => {
  const change = (date: string, over: Partial<Input["changes"][number]> = {}) => ({ weekStart: "2027-01-11", publishAt: at(6), date, before: "old", after: "new", current: true, agreedAt: null, cannotAgree: null, ...over });
  const found = read({ changes: [change("2027-01-13"), change("2027-01-12", { agreedAt: at(7) }), change("2027-01-14", { current: false }), change("2027-01-15", { publishAt: at(8), cannotAgree: "noNeed" })] });
  assert.deepEqual(found.map((one) => one.kind === "shiftsChanged" && [one.changes.map((each) => each.date), one.agree]), [[["2027-01-12", "2027-01-13"], true], [["2027-01-15"], false]]);
});

test("only the latest correction to a clock time, and not their own", () => {
  const correction = (day: number, over: object = {}) => ({ timeId: "t1", date: "2027-01-04", at: at(day), byUserId: "boss", what: "changed" as const, ...over });
  const found = read({ timeChanges: [correction(6, { what: "notWorked" }), correction(5), correction(5, { timeId: "t2", byUserId: "me" })] });
  assert.deepEqual(found.map((one) => one.kind === "timesChanged" && [one.at, one.what]), [[at(6), "notWorked"]]);
});

test("newest first, 30 days, a ceiling, and new only since they last looked", () => {
  const many = read({ requests: Array.from({ length: 60 }, (_, index) => request({ requestId: `r${index}`, decidedAt: at(10 + (index % 5)) })) });
  const kept = keepNotices(many, Date.parse(at(20)), at(13));
  assert.equal(kept.length, NOTICES_CEILING);
  assert.equal(kept[0]!.at, at(14));
  assert.deepEqual([kept.filter((one) => one.isNew).length, kept.filter((one) => one.at === at(14)).length], [12, 12]);
  assert.deepEqual(keepNotices(many, Date.parse(at(16)), null).filter((one) => one.isNew).length, 12, "a first look calls only the last 3 days new");
  assert.equal(keepNotices(many, Date.parse(at(20)) + 40 * 86_400_000, null).length, 0);
});

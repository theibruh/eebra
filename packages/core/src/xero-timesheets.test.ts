import { test } from "node:test";
import assert from "node:assert/strict";
import type { ExportRow, PayrollExport } from "./wage-report.ts";
import { guessPeople, hoursOf, readXeroCalendars, readXeroDate, readXeroMatch, readXeroPayItems, readXeroPeople, sameLines, timesheetInTheWay, xeroDate, xeroPeriodOf, xeroPreview, type XeroCalendar, type XeroLists, type XeroMatch } from "./xero-timesheets.ts";

const ANN = "01J00000000000000000000ANN";
const BOB = "01J00000000000000000000B0B";
const id = (last: number) => `3f2b8c1e-0000-4000-8000-${String(last).padStart(12, "0")}`;
const [ANN_X, BOB_X, WEEKLY, MONTHLY, ORDINARY, SATURDAY] = [1, 2, 3, 4, 5, 6].map(id) as [string, string, string, string, string, string];

function row(extra: Partial<ExportRow>): ExportRow {
  return { weekStart: "2027-03-01", date: "2027-03-02", staffId: ANN, kind: "hours", payType: "Ordinary hours", percent: 100, baseHourlyCents: 3000, hours: 7.5, amountCents: null, estimateCents: 22500, note: "", ...extra };
}
function exportOf(rows: ExportRow[], extra: Partial<PayrollExport> = {}): PayrollExport {
  return { range: { from: "2027-03-01", to: "2027-03-07" }, rows, weeksIncluded: ["2027-03-01"], weeksLeftOut: [], waitingRecords: 0, undecidedRecords: 0, ...extra };
}
const lists: XeroLists = {
  people: [{ id: ANN_X, name: "Ann Nguyen", calendarId: WEEKLY }, { id: BOB_X, name: "Bob Lee", calendarId: WEEKLY }],
  payItems: [{ id: ORDINARY, name: "Ordinary Hours", multiplier: 1 }, { id: SATURDAY, name: "Saturday", multiplier: 1.5 }],
  calendars: [],
};
const match: XeroMatch = { payItems: { "Ordinary hours|100": ORDINARY, "Saturday|150": SATURDAY }, people: { [ANN]: ANN_X, [BOB]: BOB_X } };
const period = { from: "2027-03-01", to: "2027-03-07" };
const preview = (rows: ExportRow[], extra: Partial<PayrollExport> = {}, with_: XeroMatch = match, using = lists) => xeroPreview({ exported: exportOf(rows, extra), match: with_, lists: using, calendarId: WEEKLY, period });
const calendar = (type: XeroCalendar["type"], startDate: string): XeroCalendar => ({ id: WEEKLY, name: "Pay", type, startDate });

test("one draft per person, a line for each pay item and a number for every day", () => {
  const { drafts, blocks } = preview([row({}), row({ hours: 0.25 }), row({ date: "2027-03-06", payType: "Saturday", percent: 150, hours: 4 }), row({ staffId: BOB, date: "2027-03-07" })]);
  assert.deepEqual(blocks, []);
  assert.deepEqual(drafts, [
    { staffId: ANN, employeeId: ANN_X, hours: 11.75, lines: [{ payItemId: ORDINARY, units: [0, 7.75, 0, 0, 0, 0, 0] }, { payItemId: SATURDAY, units: [0, 0, 0, 0, 0, 4, 0] }] },
    { staffId: BOB, employeeId: BOB_X, hours: 7.5, lines: [{ payItemId: ORDINARY, units: [0, 0, 0, 0, 0, 0, 7.5] }] },
  ]);
});

test("hours are added up before they are rounded", () => {
  const third = 1 / 3;
  assert.equal(preview([row({ hours: third }), row({ hours: third }), row({ hours: third })]).drafts[0]!.hours, 1);
});

test("nothing goes while hours wait, a week isn't over, or something isn't matched", () => {
  assert.deepEqual(preview([row({})], { besideRange: { waiting: 1, undecided: 0 } }).blocks, [{ kind: "waiting", count: 1 }]);
  assert.deepEqual(preview([row({})], { waitingRecords: 2, undecidedRecords: 1 }).blocks, [{ kind: "waiting", count: 2 }, { kind: "undecided", count: 1 }]);
  assert.deepEqual(preview([row({})], { weeksLeftOut: [{ weekStart: "2027-03-01", reason: "notFinished" }] }).blocks, [{ kind: "notFinished", weekStart: "2027-03-01" }]);
  assert.deepEqual(preview([row({ payType: "Sunday", percent: 175 })]).blocks, [{ kind: "payTypes", payKeys: ["Sunday|175"] }]);
  assert.deepEqual(preview([row({})], {}, { ...match, people: {} }).blocks, [{ kind: "people", staffIds: [ANN] }]);
  assert.deepEqual(preview([]).blocks, [{ kind: "nothing" }]);
});

test("a person or pay item that has gone from Xero counts as not matched", () => {
  assert.deepEqual(preview([row({})], {}, match, { ...lists, people: [] }).blocks, [{ kind: "people", staffIds: [ANN] }]);
  assert.deepEqual(preview([row({})], {}, match, { ...lists, payItems: [] }).blocks, [{ kind: "payTypes", payKeys: ["Ordinary hours|100"] }]);
});

test("people not in Xero, or on another pay calendar, are named and left out", () => {
  const other = preview([row({}), row({ staffId: BOB })], {}, { ...match, people: { [ANN]: "none", [BOB]: BOB_X } });
  assert.deepEqual([other.notInXero, other.drafts.map((one) => one.staffId), other.blocks], [[ANN], [BOB], []]);
  const monthly = preview([row({}), row({ staffId: BOB })], {}, match, { ...lists, people: [lists.people[0]!, { ...lists.people[1]!, calendarId: MONTHLY }] });
  assert.deepEqual([monthly.otherCalendar, monthly.drafts.map((one) => one.staffId)], [[BOB], [ANN]]);
});

test("dollar amounts and paid leave are listed to add by hand, never sent", () => {
  const { drafts, byHand } = preview([row({}), row({ kind: "allowance", payType: "First aid", percent: null, hours: null, amountCents: 1390 }), row({ kind: "leave", payType: "Paid personal leave", hours: 7.6 })]);
  assert.equal(drafts[0]!.hours, 7.5);
  assert.deepEqual(byHand.map((one) => [one.words, one.amountCents, one.hours]), [["Paid personal leave", null, 7.6], ["First aid", 1390, null]]);
});

test("the pay period a day falls in, for every kind of calendar", () => {
  assert.deepEqual(xeroPeriodOf(calendar("WEEKLY", "2027-01-06"), "2027-03-02"), { from: "2027-02-24", to: "2027-03-02" });
  assert.deepEqual(xeroPeriodOf(calendar("WEEKLY", "2027-01-06"), "2026-12-30"), { from: "2026-12-30", to: "2027-01-05" });
  assert.deepEqual(xeroPeriodOf(calendar("FORTNIGHTLY", "2027-01-04"), "2027-01-18"), { from: "2027-01-18", to: "2027-01-31" });
  assert.deepEqual(xeroPeriodOf(calendar("FOURWEEKLY", "2027-01-04"), "2027-01-31"), { from: "2027-01-04", to: "2027-01-31" });
  assert.deepEqual(xeroPeriodOf(calendar("MONTHLY", "2027-01-01"), "2028-02-29"), { from: "2028-02-01", to: "2028-02-29" });
  assert.deepEqual(xeroPeriodOf(calendar("MONTHLY", "2027-01-15"), "2027-01-03"), { from: "2026-12-15", to: "2027-01-14" });
  assert.equal(xeroPeriodOf(calendar(null, "2027-01-01"), "2027-01-03"), null);
});

test("Xero's dates read both ways", () => {
  assert.equal(readXeroDate(xeroDate("2027-03-01")), "2027-03-01");
  assert.equal(readXeroDate("/Date(1573171200000+0000)/"), "2019-11-08");
  for (const bad of ["", "tomorrow", null, 5, "/Date(999999999999999)/"]) assert.equal(readXeroDate(bad), null);
});

test("only names, ids and pay calendars are kept about people, and only current ones", () => {
  const read = readXeroPeople([
    { EmployeeID: ANN_X, FirstName: "Ann", LastName: "Nguyen", Status: "ACTIVE", PayrollCalendarID: WEEKLY, DateOfBirth: "/Date(0)/", HomeAddress: { AddressLine1: "1 Secret Street" }, TaxDeclaration: { TaxFileNumber: "1" } },
    { EmployeeID: BOB_X, FirstName: "Bob", LastName: "Lee", Status: "TERMINATED" },
    { EmployeeID: "nonsense" },
    null,
  ]);
  assert.deepEqual(read, [{ id: ANN_X, name: "Ann Nguyen", calendarId: WEEKLY }]);
});

test("only pay items that take hours are offered", () => {
  const base = { EarningsType: "ORDINARYTIMEEARNINGS", RateType: "MULTIPLE", Multiplier: 1.5, CurrentRecord: true };
  const read = readXeroPayItems([
    { ...base, EarningsRateID: id(1), Name: "Saturday" },
    { ...base, EarningsRateID: id(2), Name: "Old", CurrentRecord: false },
    { ...base, EarningsRateID: id(3), Name: "Bonus", EarningsType: "BONUSESANDCOMMISSIONS" },
    { ...base, EarningsRateID: id(4), Name: "Laundry", EarningsType: "ALLOWANCE", RateType: "FIXEDAMOUNT" },
  ]);
  assert.deepEqual(read, [{ id: id(1), name: "Saturday", multiplier: 1.5 }]);
});

test("a kind of calendar Eebra can't send is kept but marked", () => {
  const read = readXeroCalendars([{ PayrollCalendarID: WEEKLY, Name: "Q", CalendarType: "QUARTERLY", StartDate: xeroDate("2027-01-01") }, { PayrollCalendarID: MONTHLY, Name: "End", CalendarType: "MONTHLY", StartDate: xeroDate("2027-01-31") }]);
  assert.deepEqual(read.map((one) => one.type), [null, null]);
});

test("matching refuses two people on one employee and anything that isn't an id", () => {
  assert.ok("match" in readXeroMatch(match));
  for (const bad of [null, [], {}, { ...match, extra: 1 }, { ...match, people: { [ANN]: ANN_X, [BOB]: ANN_X } }, { ...match, payItems: { "Saturday|150": "Saturday" } }, { ...match, people: { x: ANN_X } }]) assert.ok("error" in readXeroMatch(bad), JSON.stringify(bad));
  assert.ok("match" in readXeroMatch({ ...match, people: { [ANN]: "none", [BOB]: "none" } }));
});

test("people are guessed by name only when there is exactly one on each side", () => {
  const staff = [{ staffId: ANN, fullName: "ann  nguyen" }, { staffId: BOB, fullName: "Bob Lee" }];
  assert.deepEqual(guessPeople(staff, lists.people, { payItems: {}, people: {} }), { [ANN]: ANN_X, [BOB]: BOB_X });
  assert.deepEqual(guessPeople(staff, [...lists.people, { id: id(9), name: "Bob Lee", calendarId: null }], { payItems: {}, people: {} }), { [ANN]: ANN_X });
  assert.deepEqual(guessPeople(staff, lists.people, { payItems: {}, people: { [BOB]: ANN_X } }), {});
});

test("the same hours are the same however Xero lists them", () => {
  const lines = [{ payItemId: ORDINARY, units: [0, 7.5, 0] }, { payItemId: SATURDAY, units: [0, 0, 4] }];
  assert.ok(sameLines(lines, [{ payItemId: SATURDAY, units: [0, 0, 4] }, { payItemId: ORDINARY.toUpperCase(), units: [0, 7.5] }]));
  assert.ok(!sameLines(lines, [{ payItemId: ORDINARY, units: [7.5, 0, 0] }, lines[1]!]));
  assert.equal(hoursOf(lines), 11.5);
});

test("a timesheet that shares even one day is in the way", () => {
  const sheet = (from: string, to: string, employeeId = ANN_X) => [{ id: id(20), employeeId, from, to, lines: [] }];
  assert.ok(timesheetInTheWay(sheet("2027-02-22", "2027-03-01"), ANN_X, period));
  assert.ok(!timesheetInTheWay(sheet("2027-02-22", "2027-02-28"), ANN_X, period));
  assert.ok(!timesheetInTheWay(sheet("2027-03-01", "2027-03-07", BOB_X), ANN_X, period));
});

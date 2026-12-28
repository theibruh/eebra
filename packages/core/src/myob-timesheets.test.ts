import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_PAYROLL_MATCH, myobByHand, myobLeftOut, myobMissing, myobNeeds, myobSharedLastNames, myobTimesheets, payKeyOf, readPayrollMatch, splitName, type PayrollMatch } from "./myob-timesheets.ts";
import type { ExportRow, PayrollExport } from "./wage-report.ts";

const ANN = "01J00000000000000000000ANN";
const BOB = "01J00000000000000000000B0B";

function row(extra: Partial<ExportRow>): ExportRow {
  return { weekStart: "2027-03-01", date: "2027-03-02", staffId: ANN, kind: "hours", payType: "Ordinary hours", percent: 100, baseHourlyCents: 3000, hours: 7.5, amountCents: null, estimateCents: 22500, note: "", ...extra };
}
function exportOf(...rows: ExportRow[]): PayrollExport {
  return { range: { from: "2027-03-01", to: "2027-03-07" }, rows, weeksIncluded: ["2027-03-01"], weeksLeftOut: [], waitingRecords: 0, undecidedRecords: 0 };
}
const match: PayrollMatch = {
  payItems: { "Ordinary hours|100": "Base Hourly", "Ordinary hours|125": "Base Hourly", "Saturday|150": "Saturday casual" },
  people: { [ANN]: { lastName: "Nguyen", firstName: "Ann", employeeNumber: "EMP001" }, [BOB]: { lastName: "Lee", firstName: "", employeeNumber: "EMP002" } },
};

test("the file is laid out the way MYOB's help page says", () => {
  const file = myobTimesheets(exportOf(row({}), row({ staffId: BOB, date: "2027-03-06", payType: "Saturday", percent: 150, hours: 4.25 })), match)!;
  assert.deepEqual(file.text.split("\r\n"), [
    "{}",
    "Employee Co./Last Name\tEmployee First Name\tPayroll Category\tJob\tNotes\tDate\tUnits\tEmployee Card ID\tStart/Stop Time",
    "Nguyen\tAnn\tBase Hourly\t\t\t02/03/2027\t7.50\tEMP001\t",
    "Lee\t\tSaturday casual\t\t\t06/03/2027\t4.25\tEMP002\t",
    "",
  ]);
  assert.equal(file.lineCount, 2);
  assert.equal(file.hours, 11.75);
});

test("one line per person, day and MYOB pay item, added up before rounding", () => {
  const third = 1 / 3;
  const file = myobTimesheets(exportOf(row({ hours: third }), row({ hours: third }), row({ percent: 125, hours: third }), row({ date: "2027-03-03", hours: 0.001 })), match)!;
  assert.equal(file.lineCount, 1);
  assert.equal(file.hours, 1);
});

test("no file until every pay type and person in it is matched, and the gaps are named", () => {
  const exported = exportOf(row({}), row({ staffId: BOB, payType: "Sunday", percent: 175 }));
  assert.equal(myobTimesheets(exported, match), null);
  assert.deepEqual(myobMissing(exported, match), { payKeys: ["Sunday|175"], staffIds: [] });
  assert.deepEqual(myobMissing(exported, EMPTY_PAYROLL_MATCH), { payKeys: ["Ordinary hours|100", "Sunday|175"], staffIds: [ANN, BOB] });
  assert.deepEqual(myobNeeds(exported).payTypes.map((entry) => [entry.key, entry.hours, entry.staffIds]), [["Ordinary hours|100", 7.5, [ANN]], ["Sunday|175", 7.5, [BOB]]]);
});

test("money, and hours someone still has to decide on, are listed and never in the file", () => {
  const exported = exportOf(
    row({}),
    row({ kind: "allowance", payType: "First aid", percent: null, hours: null, amountCents: 1390 }),
    row({ kind: "mealBreak", payType: "Missed meal break extra", percent: 50, hours: null, amountCents: 4762 }),
    row({ kind: "guaranteedHours", payType: "Check: guaranteed hours not worked", hours: 3, estimateCents: null }),
  );
  assert.deepEqual(myobMissing(exported, match), { payKeys: [], staffIds: [] });
  assert.equal(myobTimesheets(exported, match)!.lineCount, 1);
  assert.deepEqual(myobByHand(exported).map((item) => [item.words, item.amountCents, item.hours]), [["First aid", 1390, null], ["Missed meal break extra", 4762, null], ["Check: guaranteed hours not worked", null, 3]]);
});

test("guaranteed hours that are owed and leave go in, people Eebra can't cost are named instead", () => {
  const exported = exportOf(row({ kind: "guaranteedHours", payType: "Guaranteed hours not worked", hours: 2 }), row({ kind: "leave", payType: "Paid personal leave" }), ...[4, 5].map((hours) => row({ staffId: BOB, kind: "notCosted", payType: "Hours worked (not costed)", percent: null, estimateCents: null, hours, note: "09:00 to 17:00. Not costed: Annualised wage" })));
  assert.deepEqual(myobNeeds(exported).staffIds, [ANN]);
  assert.equal(myobNeeds(exported).payTypes.length, 2);
  assert.equal(payKeyOf(exported.rows[0]!), "Guaranteed hours not worked|100");
  assert.deepEqual(myobLeftOut(exported), [{ staffId: BOB, hours: 9, reason: "Annualised wage" }]);
});

test("each line carries the clocked times, and why hours nobody worked are there", () => {
  const extra = { ...match, payItems: { ...match.payItems, "Guaranteed hours not worked|100": "Base Hourly" } };
  const file = myobTimesheets(
    exportOf(
      row({ note: "09:00 to 12:00", hours: 3 }),
      row({ note: "13:00 to 17:00", hours: 4 }),
      row({ date: "2027-03-07", kind: "guaranteedHours", payType: "Guaranteed hours not worked", hours: 2, note: "For the whole week:\ttheir guaranteed hours" }),
    ),
    extra,
  )!;
  const lines = file.text.split("\r\n").slice(2, 4).map((line) => line.split("\t"));
  assert.deepEqual(lines.map((cells) => [cells.length, cells[4], cells[8]]), [[9, "", "09:00 to 12:00, 13:00 to 17:00"], [9, "For the whole week: their guaranteed hours", ""]]);
  assert.deepEqual([file.hours, file.notWorkedHours], [9, 2]);
});

test("shared last names are pointed out", () => {
  const twins = { ...match, people: { ...match.people, [BOB]: { lastName: "nguyen", firstName: "Bob", employeeNumber: "EMP002" } } };
  assert.equal(myobSharedLastNames(exportOf(row({}), row({ staffId: BOB })), twins).length, 1);
  assert.equal(myobSharedLastNames(exportOf(row({}), row({ staffId: BOB })), match).length, 0);
});

test("a shared last name is pointed out even when only one of them worked, and never for the same person twice", () => {
  const twins = { ...match, people: { ...match.people, [BOB]: { lastName: "Nguyen", firstName: "Bob", employeeNumber: "EMP002" } } };
  assert.deepEqual(myobSharedLastNames(exportOf(row({})), twins), ["Nguyen"]);
  assert.deepEqual(myobSharedLastNames(exportOf(row({})), { ...match, people: { ...match.people, [BOB]: match.people[ANN]! } }), []);
});

test("a short shift's top up counts as paid but not worked, and a stray cent isn't something to pay", () => {
  const exported = exportOf(row({ hours: 3, topUpHours: 1.5 }), row({ kind: "adjustment", hours: null, amountCents: -1 }), row({ kind: "adjustment", hours: null, amountCents: 40 }));
  const file = myobTimesheets(exported, match)!;
  assert.deepEqual([file.hours, file.notWorkedHours], [3, 1.5]);
  assert.deepEqual(myobByHand(exported).map((item) => item.amountCents), [40]);
});

test("someone taken off the Staff list and added again keeps their employee number", () => {
  const bob = { lastName: "Lee", firstName: "Bob", employeeNumber: "7" };
  assert.ok("match" in readPayrollMatch({ payItems: {}, people: { [BOB]: bob, [ANN]: { ...bob, lastName: "LEE" } } }));
  assert.ok("error" in readPayrollMatch({ payItems: {}, people: { [BOB]: bob, [ANN]: { ...bob, firstName: "Ann" } } }));
});

test("a name is split into a first guess", () => {
  assert.deepEqual(splitName("Ann Nguyen"), { lastName: "Nguyen", firstName: "Ann" });
  assert.deepEqual(splitName("  Mary Jo  Smith "), { lastName: "Smith", firstName: "Mary Jo" });
  assert.deepEqual(splitName("Cher"), { lastName: "Cher", firstName: "" });
});

test("a saved match is trimmed and every field fits MYOB", () => {
  assert.deepEqual(readPayrollMatch(match), { match });
  const person = { lastName: "Lee", firstName: "", employeeNumber: "1" };
  const bad: [unknown, RegExp][] = [
    [null, /object/],
    [{ payItems: {}, people: {}, extra: 1 }, /Unknown field: extra/],
    [{ payItems: [], people: {} }, /payItems/],
    [{ payItems: { "Saturday|125": "x".repeat(32) }, people: {} }, /up to 31/],
    [{ payItems: { "Saturday|125": "  " }, people: {} }, /blank/],
    [{ payItems: { "Saturday|125": "a\tb" }, people: {} }, /can't read/],
    [{ payItems: { "Saturday|125": "=1+1" }, people: {} }, /can't start/],
    [{ payItems: { nonsense: "Base" }, people: {} }, /Unknown pay type/],
    [{ payItems: {}, people: { nope: person } }, /Invalid staff id/],
    [{ payItems: {}, people: { [BOB]: { ...person, pin: "1" } } }, /Unknown field: pin/],
    [{ payItems: {}, people: { [BOB]: { ...person, employeeNumber: "" } } }, /Employee number can't be blank/],
    [{ payItems: {}, people: { [BOB]: person, [ANN]: { ...person, lastName: "Ng" } } }, /on two people/],
  ];
  for (const [raw, words] of bad) {
    const read = readPayrollMatch(raw);
    assert.ok("error" in read && words.test(read.error), JSON.stringify(raw));
  }
  assert.deepEqual(readPayrollMatch({ payItems: { "Overtime, Saturday|112.5": "  OT  " }, people: {} }), { match: { payItems: { "Overtime, Saturday|112.5": "OT" }, people: {} } });
});

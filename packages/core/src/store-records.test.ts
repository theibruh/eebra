import { test } from "node:test";
import assert from "node:assert/strict";
import { utcFromLocal } from "./kiosk.ts";
import { staffLevelWords, staffPayWords } from "./staff-pay-words.ts";
import { emptyStandingShifts } from "./standing-shifts.ts";
import {
  recordsPeriodChoices,
  recordsSpans,
  storeRecordsSheets,
  storeRecordsXlsx,
  type RecordsClock,
  type RecordsDraftShift,
  type RecordsPerson,
  type RecordsRequest,
  type StoreRecordsDays,
  type StoreRecordsStart,
} from "./store-records.ts";
import type { XlsxCell } from "./xlsx.ts";
import { recordsWages, tidyRows } from "./records-wages.ts";
import type { ExportRow } from "./wage-report.ts";
import { rosteredSideOfWeek } from "./rostered-side.ts";
import { staffWageExtrasOf } from "./staff-wage-settings.ts";
import { storeWageSettingsOf } from "./store-wage-settings.ts";
import { costReportWeeks, payrollExport, summarisePeriod } from "./wage-report.ts";

const ZONE = "Australia/Sydney" as const;
const at = (date: string, time: string) => new Date(utcFromLocal(ZONE, date, time)).toISOString();
const MON = "2026-12-14";
const TUE = "2026-12-15";
const PERIOD = { id: "all", label: "Everything", from: MON, to: "2026-12-20" };
const DAY = { templateName: "Open", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 };

function person(staffId: string, fullName: string, extra: Partial<RecordsPerson> = {}): RecordsPerson {
  return {
    staffId,
    fullName,
    dateOfBirth: "2000-01-02",
    contactEmail: null,
    contactPhone: null,
    positionTitle: null,
    areas: null,
    certificates: null,
    employmentType: "casual",
    startDate: null,
    level: null,
    payDetails: "",
    maxWeeklyHours: null,
    standingShifts: emptyStandingShifts(),
    canSignIn: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

function start(extra: Partial<StoreRecordsStart> = {}): StoreRecordsStart {
  return {
    store: { name: "Corner", address: null, createdAt: "2026-01-01T00:00:00.000Z", weekStartDay: 1, award: null, state: "NSW" },
    timeZone: ZONE,
    serverTime: at("2026-12-26", "10:00"),
    firstDay: MON,
    lastDay: "2026-12-20",
    settings: [{ label: "Leave notice", value: "14 days" }],
    staff: [person("A", "Alex"), person("B", "Bo")],
    formerStaff: [],
    shiftTemplates: [{ templateId: "T", name: "Open", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 }],
    availability: [],
    ...extra,
  };
}

function days(extra: Partial<StoreRecordsDays>): StoreRecordsDays {
  return { from: MON, to: "2026-12-20", weeks: [], clock: [], requests: [], publishes: [], agreements: [], ...extra };
}

function draft(staffId: string, date: string, extra: Partial<RecordsDraftShift> = {}): RecordsDraftShift {
  return { ...DAY, staffId, date, extraHoursAgreed: false, noSchoolToday: false, dayOffMoved: false, absence: null, coversStaffId: null, ...extra };
}

function clocked(extra: Partial<RecordsClock["record"]> = {}, rest: Partial<RecordsClock> = {}): RecordsClock {
  const record = {
    date: MON,
    staffId: "A",
    timeId: "R1",
    fullName: "Alex",
    timeZone: ZONE,
    inAt: at(MON, "08:58"),
    breaks: [{ kind: "meal" as const, startAt: at(MON, "12:00"), endAt: at(MON, "12:30") }],
    outAt: at(MON, "17:00"),
    status: "closed" as const,
    rostered: { ...DAY, date: MON, startAt: at(MON, "09:00"), endAt: at(MON, "17:00") },
    needsDecision: [],
    notWorked: false,
    added: false,
    ...extra,
  };
  return { record, decisions: [], original: { inAt: record.inAt, outAt: record.outAt, breaks: record.breaks }, addedBy: null, corrections: [], answers: [], ...rest };
}

// Rows of one sheet as objects by column heading, blanks left out
function sheet(from: StoreRecordsStart, parts: StoreRecordsDays[], name: string, period: typeof PERIOD | null = PERIOD, earlier: RecordsRequest[] = []): Record<string, XlsxCell>[] {
  const found = storeRecordsSheets(from, parts, period, earlier).sheets.find((one) => one.name === name)!;
  return found.rows.map((row) => {
    assert.equal(row.length, found.columns.length, `${name}: every row fills its columns`);
    return Object.fromEntries(row.flatMap((cell, index) => (cell === null ? [] : [[found.columns[index]!.header, cell]])));
  });
}

test("the spans cover the period and the week it starts in, each day once", () => {
  const spans = recordsSpans({ from: "2026-07-01", to: "2027-06-30" });
  assert.equal(spans[0]!.from, "2026-06-04");
  assert.equal(spans.at(-1)!.to, "2027-07-07");
  spans.slice(1).forEach((span, index) => assert.equal(Date.parse(span.from) - Date.parse(spans[index]!.to), 86_400_000));
  assert.ok(spans.every((span) => (Date.parse(span.to) - Date.parse(span.from)) / 86_400_000 <= 30));
  assert.deepEqual(recordsSpans({ from: MON, to: MON }, 40), [{ from: "2026-11-17", to: "2026-12-21" }]);
});

test("an owner can pick everything or a financial year that has records", () => {
  const labels = recordsPeriodChoices({ firstDay: "2025-06-30", lastDay: "2027-01-03" }, "2026-12-26").map((one) => [one.label, one.from, one.to]);
  assert.deepEqual(labels, [
    ["Everything", "2025-06-30", "2027-01-03"],
    ["This financial year, July 2026 to June 2027", "2026-07-01", "2027-06-30"],
    ["Last financial year, July 2025 to June 2026", "2025-07-01", "2026-06-30"],
    ["Financial year, July 2024 to June 2025", "2024-07-01", "2025-06-30"],
  ]);
  assert.deepEqual(recordsPeriodChoices({ firstDay: null, lastDay: null }, "2026-12-26"), []);
});

test("two people with one name are told apart, and someone deleted keeps the name their records saved", () => {
  const from = start({ staff: [person("A", "Sam Lee"), person("B", "Sam Lee", { createdAt: "2026-02-01T00:00:00.000Z" })] });
  assert.deepEqual(sheet(from, [], "Staff").map((row) => row.Name), ["Sam Lee", "Sam Lee (2)"]);
  const parts = [days({ clock: [clocked({ staffId: "GONE", fullName: "Kim" })], weeks: [{ weekStart: MON, status: "draft", published: null, locked: null, draft: [draft("B", MON), draft("GONE", TUE), draft("X", TUE), draft("Y", TUE)] }] })];
  const rows = sheet(from, parts, "Roster").map((row) => row.Name);
  assert.deepEqual(rows, ["Sam Lee (2)", "Deleted person (1)", "Deleted person (2)", "Kim (former)"]);
});

test("the roster is what staff were shown, with unpublished edits, sick calls and cover named", () => {
  const absence = { reason: "sick" as const, note: "Flu", paidLeave: true, recordedAt: at(MON, "07:00"), recordedByEmail: "boss@example.com" };
  const week = {
    weekStart: MON,
    status: "published" as const,
    locked: null,
    published: [{ ...DAY, date: MON, staffId: "A" }, { ...DAY, date: TUE, staffId: "A" }, { ...DAY, date: "2026-12-16", staffId: "A" }],
    draft: [draft("A", MON, { absence }), draft("B", MON, { coversStaffId: "A" }), draft("A", TUE, { startTime: "10:00" })],
  };
  const rows = sheet(start(), [days({ weeks: [week] })], "Roster");
  assert.deepEqual(rows.map((row) => [row.Date, row.Name, row.Starts, row.Roster]), [
    [MON, "Alex", "9:00am", "Published"],
    [MON, "Bo", "9:00am", "Added since, not published yet"],
    [TUE, "Alex", "9:00am", "Published"],
    ["2026-12-16", "Alex", "9:00am", "Published"],
  ]);
  assert.equal(rows[0]!.Away, "Sick");
  assert.equal(rows[0]!.Notes, "Paid leave. Flu. Recorded by boss@example.com, Mon 14 Dec 2026, 7:00am");
  assert.equal(rows[1]!.Notes, "Covers for Alex");
  assert.equal(rows[2]!.Notes, "Changed since to Open, 10:00am to 5:00pm, 30 min unpaid break, not published yet");
  assert.equal(rows[3]!.Notes, "Taken off since, not published yet");
  assert.equal(rows[0]!["Rostered hours"], 7.5);
  assert.equal(sheet(start(), [days({ weeks: [{ ...week, status: "draft", published: null }] })], "Roster")[0]!.Roster, "Draft, never published");
});

test("a clock time says what was counted, and an overnight finish names its day", () => {
  const late = clocked({ timeId: "R2", date: TUE, inAt: at(TUE, "18:00"), outAt: at("2026-12-16", "00:30"), breaks: [], rostered: null, needsDecision: ["unrostered"] });
  const rows = sheet(start(), [days({ clock: [late, clocked()] })], "Clock times");
  assert.deepEqual([rows[0]!["Clock in"], rows[0]!["Clock out"], rows[0]!.Breaks, rows[0]!["Counted hours"]], ["8:58am", "5:00pm", "Meal break 12:00pm to 12:30pm", 7.53]);
  assert.equal(rows[0]!["Where the times came from"], "Clocked on the kiosk");
  assert.equal(rows[1]!["Clock out"], "Wed 16 Dec 2026, 12:30am");
  assert.equal(rows[1]!.Status, "Waiting for approval, no shift was rostered");
  assert.equal(rows[1]!["Counted hours"], undefined);
});

test("every change to a clock time is listed after what the kiosk saved", () => {
  const original = { inAt: at(MON, "08:58"), outAt: at(MON, "18:00"), breaks: [] };
  const after = { ...original, outAt: at(MON, "17:00") };
  const fixed = clocked(
    { ...after },
    {
      original,
      corrections: [{ timeId: "R1", number: 1, at: at(TUE, "09:00"), byEmail: "boss@example.com", reason: "Left at five", before: original, beforeNotWorked: false, after }],
      answers: [{ timeId: "R1", kind: "lateFinish", choice: "rostered", finishAt: null, about: original, reason: null, decidedAt: at(MON, "20:00"), decidedByEmail: "mo@example.com" }],
    },
  );
  const rows = sheet(start(), [days({ clock: [fixed, clocked({ timeId: "R2" })] })], "Clock time changes");
  assert.deepEqual(rows.map((row) => row.Who), ["Kiosk", "mo@example.com", "boss@example.com"]);
  assert.equal(rows[1]!["What happened"], "Answer about the late finish: Paid to 5:00pm");
  assert.match(String(rows[2]!["What happened"]), /^Times changed to 8:58am to 5:00pm, no breaks\. Was 8:58am to 6:00pm/);
  assert.equal(rows[2]!.Reason, "Left at five");
});

test("requests and availability carry who answered and why", () => {
  const decided = {
    status: "approved" as const, note: "Wedding", daysGiven: 3, daysRequired: 14, shortNotice: true, createdAt: at(MON, "09:00"), createdByEmail: "alex@example.com", createdByManager: false,
    decidedAt: at(TUE, "09:00"), decidedByEmail: "boss@example.com", decisionNote: "Fine by us", override: { reason: "Fine by us" }, cancelledAt: null, cancelledByEmail: null,
  };
  const from = start({ availability: [{ ...decided, staffId: "A", effectiveFrom: MON, days: { 1: null, 2: { from: "09:00", to: "17:00" }, 3: null, 4: null, 5: null, 6: null, 7: { from: "00:00", to: "24:00" } } }] });
  const [request] = sheet(from, [days({ requests: [{ ...decided, staffId: "A", kind: "annualLeave", startDate: TUE, endDate: TUE }] })], "Time off requests");
  assert.equal(request!.Answer, "Approved");
  assert.equal(request!["Reason and other details"], "Short notice, approved because: Fine by us");
  const [row] = sheet(from, [], "Availability");
  assert.deepEqual([row!.Monday, row!.Tuesday, row!.Sunday], ["Not available", "9am to 5pm", "Any time"]);
});

test("publish history lists each change with who agreed to it", () => {
  const publishAt = at(MON, "10:00");
  const parts = [
    days({
      publishes: [
        {
          weekStart: MON, at: publishAt, byEmail: "boss@example.com", firstPublish: false, shiftCount: 4, changeCount: 3, names: { A: "Alex", G: "Gil" },
          changes: [{ date: TUE, staffId: "A", kind: "changed", before: { ...DAY, date: TUE, staffId: "A" }, after: { ...DAY, startTime: "10:00", date: TUE, staffId: "A" } }, { date: TUE, staffId: "G", kind: "removed", before: { ...DAY, date: TUE, staffId: "G" } }],
        },
      ],
      agreements: [{ publishAt, date: TUE, staffId: "A", agreedAt: at(MON, "12:00"), email: "alex@example.com" }],
    }),
  ];
  const rows = sheet(start(), parts, "Publish history");
  assert.deepEqual(rows.map((row) => [row.What, row.Name]), [
    ["Published again. 3 changes", undefined],
    ["Shift changed", "Alex"],
    ["Shift taken off", "Gil (former)"],
    ["1 more change not listed", undefined],
  ]);
  assert.equal(rows[1]!["Agreed by"], "alex@example.com, Mon 14 Dec 2026, 12:00pm");
});

test("only the period's days are in, though the spans start earlier", () => {
  const early = { weekStart: "2026-12-07", status: "draft" as const, published: null, locked: null, draft: [draft("A", "2026-12-13"), draft("A", "2026-12-08")] };
  const parts = [days({ weeks: [early], clock: [clocked({ date: "2026-12-13" })] })];
  assert.equal(sheet(start(), parts, "Roster").length, 0);
  assert.equal(sheet(start(), parts, "Clock times").length, 0);
  assert.equal(sheet(start(), parts, "Roster", { ...PERIOD, from: "2026-12-13" }).length, 1);
});

test("a brand new store with no state still gives a whole file", async () => {
  const empty = start({ timeZone: null, firstDay: null, lastDay: null, staff: [], shiftTemplates: [] });
  const file = await storeRecordsXlsx(empty, [], null);
  assert.ok(file.bytes.length > 1000);
  assert.deepEqual(file.counts, { staff: 0, shifts: 0, clockTimes: 0, requests: 0, publishes: 0 });
});

test("a level and pay details read as words", () => {
  assert.equal(staffLevelWords({ classification: { awardCode: "MA000004", levelId: "L1" }, classificationLevel: "old" }, "MA000004"), "Retail employee level 1");
  assert.equal(staffLevelWords({ classification: null, classificationLevel: "Senior" }, "MA000004"), "Senior");
  const words = staffPayWords({ apprentice: { schemeId: "fourYearFrom2014", startDate: "2026-01-05", keepsPriorRate: true }, personAllowances: { hasFirstAid: true, hasLiquorLicence: false, launders: false, providesOwnTools: false } }, "MA000004");
  assert.match(words, /apprentice.*, from 2026-01-05, keeps their old rate if higher\. First aid allowance$/);
  assert.equal(staffPayWords({}, null), "");
});

test("the status says what the counted hours come from and what is still unanswered", () => {
  const status = (record: Partial<RecordsClock["record"]>, decisions: RecordsClock["decisions"] = []) => sheet(start(), [days({ clock: [clocked(record, { decisions })] })], "Clock times")[0]!;
  assert.equal(status({}).Status, "Counted from the clock in to the clock out");
  assert.equal(status({ outAt: at(MON, "18:00"), needsDecision: ["lateFinish"] }).Status, "Counted from the clock in to the clock out. A manager hasn't answered about the late finish yet");
  const answered = status({ outAt: at(MON, "18:00"), needsDecision: ["lateFinish"] }, [{ timeId: "R1", kind: "lateFinish", choice: "rostered", finishAt: null }]);
  assert.deepEqual([answered.Status, answered["Counted to"]], ["Counted from the clock in to the rostered finish, as a manager answered", "5:00pm"]);
  const set = status({ outAt: null, status: "noClockOut", needsDecision: ["missingClockOut"] }, [{ timeId: "R1", kind: "missingClockOut", choice: "setFinish", finishAt: at(MON, "16:00") }]);
  assert.deepEqual([set.Status, set["Clock out"], set["Counted to"]], ["Counted from the clock in to the finish a manager set", undefined, "4:00pm"]);
  assert.equal(status({ outAt: null, status: "noClockOut", needsDecision: ["missingClockOut"] }).Status, "No clock out, waiting for a manager to set the finish");
  const gone = status({ notWorked: true });
  assert.deepEqual([gone.Status, gone["Counted hours"]], ["Marked as not worked", undefined]);
});

test("someone deleted who only ever had roster shifts is named from the activity history", () => {
  const from = start({ formerStaff: [{ staffId: "GONE", fullName: "Kim" }] });
  const parts = [days({ weeks: [{ weekStart: MON, status: "draft", published: null, locked: null, draft: [draft("GONE", MON)] }] })];
  assert.equal(sheet(from, parts, "Roster")[0]!.Name, "Kim (former)");
});

test("deleted people whose details were kept are on their own sheet, which is there and empty without them", () => {
  const details = { dateOfBirth: "2008-03-04", positionTitle: "Barista", employmentType: "casual" as const, startDate: "2025-02-01", level: "Level 2", payDetails: "", createdAt: at("2025-02-01", "09:00"), removedAt: at("2026-12-15", "23:30"), removedByEmail: "boss@example.com" };
  const from = start({ staff: [person("A", "Kim")], formerStaff: [{ staffId: "OLD", fullName: "Lee" }, { staffId: "GONE", fullName: "Kim", details }] });
  const rows = sheet(from, [], "Former staff");
  assert.deepEqual(rows.map((row) => row.Name), ["Kim (former)"]);
  // The day in the store's own time
  assert.deepEqual([rows[0]!["Date of birth"], rows[0]!.Level, rows[0]!.Deleted, rows[0]!["Deleted by"]], ["2008-03-04", "Level 2", "2026-12-15", "boss@example.com"]);
  assert.deepEqual(sheet(start({ formerStaff: [{ staffId: "OLD", fullName: "Lee" }] }), [], "Former staff", null), []);
});

test("time off that began before the period is in when it runs into it", () => {
  const request = (startDate: string, endDate: string): RecordsRequest => ({
    staffId: "A", kind: "annualLeave", startDate, endDate, status: "pending", note: null, daysGiven: 20, daysRequired: 14, shortNotice: false, createdAt: at(MON, "09:00"), createdByEmail: "a@example.com",
    createdByManager: false, decidedAt: null, decidedByEmail: null, decisionNote: null, override: null, cancelledAt: null, cancelledByEmail: null,
  });
  const rows = sheet(start(), [days({ requests: [request("2026-12-10", "2026-12-13"), request("2026-12-12", MON)] })], "Time off requests", PERIOD, [request("2026-11-20", "2026-12-15")]);
  assert.deepEqual(rows.map((row) => row["First day"]), ["2026-11-20", "2026-12-12"]);
});

test("a locked week says who locked it and when, after its publish, and the settings have a sheet", () => {
  const week = { weekStart: MON, status: "locked" as const, published: [], locked: { at: at("2026-12-21", "09:00"), byEmail: "boss@example.com" }, draft: [] };
  const publish = { weekStart: MON, at: at(MON, "10:00"), byEmail: "mo@example.com", firstPublish: true, shiftCount: 1, changeCount: 0, changes: [], names: {} };
  const rows = sheet(start(), [days({ weeks: [week], publishes: [publish] })], "Publish history");
  assert.deepEqual(rows.map((row) => row["Published by"]), ["mo@example.com", "boss@example.com"]);
  assert.equal(rows[1]!.What, "Week locked");
  assert.ok(storeRecordsSheets(start(), [], PERIOD).sheets.find((one) => one.name === "Store settings")!.rows.some((row) => row[0] === "Leave notice" && row[1] === "14 days"));
});

// A store the wage maths can cost: Alex casual, Bo deleted since, on Restaurant level 2 in NSW
const pays = (staffId: string) => ({ staffId, dateOfBirth: "1995-01-02", employmentType: "casual" as const, classification: { awardCode: "MA000119" as const, levelId: "L2" }, startDate: "2025-01-01", standingShifts: emptyStandingShifts(), ...staffWageExtrasOf({}) });
const wageStart = () =>
  start({
    store: { name: "Corner", address: null, createdAt: "2026-01-01T00:00:00.000Z", weekStartDay: 1, award: "Restaurant", state: "NSW" },
    staff: [person("A", "Alex"), person("C", "Cy")],
    formerStaff: [{ staffId: "B", fullName: "Bo" }],
    wages: { store: { ...storeWageSettingsOf({ awardCode: "MA000119", jurisdiction: "NSW" }), weekStartDay: 1, openingHours: null }, people: [pays("A"), pays("C")], formerPeople: [pays("B")] },
  });

test("wages are the same estimate as Reports, for someone deleted too, and the total adds up", async () => {
  const week = { weekStart: MON, status: "published" as const, locked: null, published: [{ ...DAY, date: MON, staffId: "A" }, { ...DAY, date: TUE, staffId: "B" }], draft: [draft("A", MON), draft("B", TUE)] };
  const parts = [days({ weeks: [week], clock: [clocked()] })];
  const from = wageStart();
  const wages = (await recordsWages(from, parts, PERIOD))!;
  const report = costReportWeeks({
    store: from.wages!.store, people: [pays("A"), pays("C"), pays("B")], shifts: rosteredSideOfWeek(MON, { status: "published", published: { at: "", shifts: week.published } }, week.draft).shifts,
    templatePaidMinutes: new Map(), zone: ZONE, records: parts[0]!.clock.map((one) => one.record), decisions: [], nowMillis: Date.parse(from.serverTime), weekStarts: [MON],
  });
  assert.deepEqual(wages[0]!.people, summarisePeriod(report, PERIOD).people);
  assert.deepEqual(wages[0]!.rows, tidyRows(payrollExport(report, PERIOD).rows));
  const { sheets } = storeRecordsSheets(from, parts, PERIOD, [], wages);
  const rows = sheets.find((one) => one.name === "Estimated wages")!.rows;
  assert.deepEqual(rows.map((row) => row[1]), ["Alex", "Bo (former)", "Total of the lines above"]);
  assert.ok(Number(rows[0]![3]) > 100 && Number(rows[1]![3]) > 100);
  assert.equal(rows[2]![3], Math.round((Number(rows[0]![3]) + Number(rows[1]![3])) * 100) / 100);
  const pay = sheets.find((one) => one.name === "Estimated pay by day")!.rows;
  assert.ok(pay.length > 0 && pay.every((row) => row[0] === MON && row[1] === "Alex"));
  assert.equal(Math.round(pay.reduce((sum, row) => sum + Number(row[6] ?? 0), 0) * 100), Math.round(Number(rows[0]![5]) * 100));
});

test("no wages are guessed for a store with no award or state, or for weeks that haven't begun", async () => {
  assert.equal(await recordsWages(start(), [], PERIOD), null);
  const later = { weekStart: "2027-01-04", status: "draft" as const, published: null, locked: null, draft: [draft("A", "2027-01-04")] };
  assert.deepEqual(await recordsWages(wageStart(), [days({ weeks: [later] })], { from: MON, to: "2027-01-10" }), []);
});

test("the front page leads to every other sheet, and an empty sheet says so", () => {
  const { sheets } = storeRecordsSheets(start(), [], PERIOD);
  const [front, ...others] = sheets;
  assert.deepEqual(front!.links!.map((link) => link.sheet), others.map((one) => one.name));
  for (const link of front!.links!) assert.equal(front!.rows[link.row]![0], link.sheet);
  for (const one of others) {
    assert.equal(one.backTo, front!.name);
    assert.equal(new Set(one.columns.map((column) => column.header)).size, one.columns.length, `${one.name}: a table can't have two columns with one name`);
    assert.ok(one.rows.length > 0 || one.emptyWords, one.name);
  }
});

test("a cent of rounding goes into the day's biggest line, and a real adjustment keeps its own", () => {
  const row = (extra: Partial<ExportRow>) => ({ staffId: "A", date: MON, kind: "hours", payType: "Ordinary", hours: 7, percent: 100, baseHourlyCents: 2708, estimateCents: 5000, amountCents: null, note: "09:00 to 24:00", ...extra }) as ExportRow;
  const small = row({ kind: "adjustment", estimateCents: null, hours: null, amountCents: -1 });
  const tidy = tidyRows([row({}), row({ estimateCents: 9000 }), small, row({ staffId: "B" })]);
  assert.deepEqual(tidy.map((one) => one.estimateCents), [5000, 8999, 5000]);
  assert.equal(tidy[0]!.note, "9:00am to 12:00am");
  assert.equal(tidyRows([row({}), { ...small, amountCents: -250 }]).length, 2);
  assert.equal(tidyRows([small]).length, 1);
});

const fullTimer = (staffId: string, startDate: string | null) => ({ ...pays(staffId), employmentType: "fullTime" as const, startDate });
const wageLines = async (from: StoreRecordsStart, parts: StoreRecordsDays[], period = PERIOD) => storeRecordsSheets(from, parts, period, [], await recordsWages(from, parts, period)).sheets.find((one) => one.name === "Estimated wages")!.rows;

test("a week still going has no clocked total, since the rest of it hasn't been worked", async () => {
  const week = { weekStart: MON, status: "published" as const, locked: null, published: [{ ...DAY, date: MON, staffId: "A" }, { ...DAY, date: "2026-12-18", staffId: "A" }], draft: [draft("A", MON), draft("A", "2026-12-18")] };
  const rows = await wageLines({ ...wageStart(), serverTime: "2026-12-16T02:00:00.000Z" }, [days({ weeks: [week], clock: [clocked()] })]);
  assert.ok(Number(rows[0]![2]) > 10);
  assert.deepEqual([rows[0]![4], rows[0]![5], rows[0]![6]], [null, null, null]);
  assert.match(String(rows[0]![7]), /Week not finished/);
});

test("guaranteed hours never reach back before someone with no start date was added", async () => {
  const week = { weekStart: MON, status: "published" as const, locked: null, published: [{ ...DAY, date: MON, staffId: "A" }], draft: [draft("A", MON)] };
  const from = wageStart();
  const at = (createdAt: string) => ({ ...from, staff: [person("A", "Alex"), { ...person("C", "Cy"), createdAt }], wages: { ...from.wages!, people: [pays("A"), fullTimer("C", null)] } });
  const names = async (createdAt: string) => (await wageLines(at(createdAt), [days({ weeks: [week] })])).map((row) => row[1]);
  assert.deepEqual(await names("2026-12-22T00:00:00.000Z"), ["Alex", "Total of the lines above"]);
  assert.deepEqual(await names("2026-12-01T00:00:00.000Z"), ["Alex", "Cy", "Total of the lines above"]);
  const joined = await wageLines(at("2026-12-16T00:00:00.000Z"), [days({ weeks: [week] })]);
  assert.match(String(joined[1]![7]), /started part way through/);
});

test("a leaver's guaranteed hours say they may be too much, and everything has the same week as the year", async () => {
  const from = { ...wageStart(), firstDay: MON, lastDay: TUE };
  from.wages = { ...from.wages!, people: [], formerPeople: [fullTimer("B", "2025-01-01")] };
  const parts = [days({ clock: [clocked({ staffId: "B", fullName: "Bo" })] })];
  const year = await wageLines(from, parts);
  assert.match(String(year[0]![7]), /If they left part way/);
  assert.equal((await wageLines(from, parts, { id: "all", label: "Everything", from: MON, to: TUE }))[0]![5], year[0]![5]);
});

test("a shift past midnight says its finish is the next day", () => {
  const late = { startTime: "22:00", endTime: "06:00" };
  const week = { weekStart: MON, status: "draft" as const, published: null, locked: null, draft: [{ ...draft("A", MON), ...late }] };
  assert.equal(sheet(start(), [days({ weeks: [week] })], "Roster")[0]!.Finishes, "6:00am (next day)");
});

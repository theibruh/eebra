import { test } from "node:test";
import assert from "node:assert/strict";
import { costWeek, type WeekCostInput } from "./awards/week-cost.ts";
import type { PayClockRecord, PayDecision } from "./clock-pay.ts";
import { utcFromLocal } from "./kiosk.ts";
import { addedOnOf, type RosterCostPerson, type RosterCostShift } from "./roster-cost.ts";
import { addDays } from "./roster-week.ts";
import { rosteredSideOfWeek, type DraftShift } from "./rostered-side.ts";
import { NO_WAGE_EXTRAS } from "./staff-wage-settings.ts";
import { emptyStandingShifts } from "./standing-shifts.ts";
import {
  costCsv,
  costReportWeeks,
  costXlsx,
  csvCell,
  monthRange,
  payrollCsv,
  payrollExport,
  payrollXlsx,
  payTypeRows,
  payTypeWords,
  personLines,
  summarisePeriod,
  toCsv,
  weeksCovering,
  type ReportInput,
} from "./wage-report.ts";

// Monday 8 March 2027, Sydney. Fast Food Level 1 adult: $27.81 an hour permanent, casual 125%.
const SYD = "Australia/Sydney" as const;
const WEEK = "2027-03-08";
const TUESDAY = "2027-03-09";
const AFTER = Date.parse("2027-03-20T00:00:00Z");

function at(date: string, time: string): string {
  return new Date(utcFromLocal(SYD, date, time)).toISOString();
}

function person(overrides: Partial<RosterCostPerson> = {}): RosterCostPerson {
  return {
    ...NO_WAGE_EXTRAS,
    staffId: "P1",
    dateOfBirth: "1990-05-05",
    employmentType: "casual",
    classification: { awardCode: "MA000003", levelId: "L1" },
    startDate: "2020-01-01",
    standingShifts: emptyStandingShifts(),
    ...overrides,
  };
}

function shift(date: string, startTime: string, endTime: string, extra: Partial<RosterCostShift> = {}): RosterCostShift {
  return { staffId: "P1", date, startTime, endTime, unpaidBreakMinutes: 0, ...extra };
}

function clock(date: string, inTime: string, outTime: string, extra: Partial<PayClockRecord> = {}): PayClockRecord {
  return {
    date,
    staffId: "P1",
    timeId: `T${date}${inTime}`,
    inAt: at(date, inTime),
    breaks: [],
    outAt: at(date, outTime),
    status: "closed",
    rostered: { date, startTime: inTime, endTime: outTime, unpaidBreakMinutes: 0, startAt: at(date, inTime), endAt: at(date, outTime) },
    needsDecision: [],
    ...extra,
  };
}

function input(overrides: Partial<ReportInput> = {}): ReportInput {
  return {
    store: {
      awardCode: "MA000003",
      jurisdiction: "NSW",
      holidayRegion: null,
      spanException: null,
      inBrokenHill: false,
      hospitalityBusiness: null,
      weekStartDay: 1,
      openingHours: null,
    },
    people: [person()],
    shifts: [shift(TUESDAY, "09:00", "13:00")],
    templatePaidMinutes: new Map(),
    zone: SYD,
    records: [clock(TUESDAY, "09:00", "13:00")],
    decisions: [],
    nowMillis: AFTER,
    weekStarts: [WEEK],
    ...overrides,
  };
}

// Ranges

test("a month is its first to last day, and the weeks touching it", () => {
  assert.deepEqual(monthRange("2027-02"), { from: "2027-02-01", to: "2027-02-28" });
  assert.deepEqual(monthRange("2028-02"), { from: "2028-02-01", to: "2028-02-29" });
  assert.deepEqual(monthRange("2027-12"), { from: "2027-12-01", to: "2027-12-31" });
  assert.equal(monthRange("2027-13"), null);
  assert.equal(monthRange("2027-1"), null);
  // May 2027 starts on a Saturday and has 31 days: six Monday weeks touch it, the most any month can
  const may = weeksCovering(monthRange("2027-05")!, 1);
  assert.deepEqual(may, ["2027-04-26", "2027-05-03", "2027-05-10", "2027-05-17", "2027-05-24", "2027-05-31"]);
  // A store whose weeks start on Sunday sees different weeks for the same month
  assert.deepEqual(weeksCovering(monthRange("2027-05")!, 7)[0], "2027-04-25");
  assert.deepEqual(weeksCovering({ from: WEEK, to: "2027-03-14" }, 1), [WEEK]);
});

// Pay type rows

function weekCostOf(overrides: Partial<WeekCostInput>) {
  return costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: WEEK,
    dateOfBirth: "1990-05-05",
    startDate: "2020-01-01",
    employmentType: "casual",
    jurisdiction: "NSW",
    shifts: [],
    ...overrides,
  });
}

test("a casual weekday shift is one ordinary row at 125%, hand checked", () => {
  const result = weekCostOf({ shifts: [{ shiftDate: TUESDAY, startTime: "09:00", endTime: "13:00" }] });
  const { rows, adjustmentCents } = payTypeRows(result.shifts[0]!);
  assert.equal(adjustmentCents, 0);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.percent, 125);
  assert.equal(rows[0]!.hours, 4);
  // 4 hours x $27.81 x 125% = $139.05
  assert.equal(rows[0]!.cents, 13905);
});

test("pay type rows always add up to the paid hours and the shift's pay", () => {
  const cases: Partial<WeekCostInput>[] = [
    // Saturday with a meal break, evening into night, a long day into overtime
    { shifts: [{ shiftDate: "2027-03-13", startTime: "10:00", endTime: "18:00", unpaidBreakMinutes: 30 }] },
    { shifts: [{ shiftDate: TUESDAY, startTime: "15:00", endTime: "23:30", unpaidBreakMinutes: 30 }] },
    { shifts: [{ shiftDate: TUESDAY, startTime: "06:00", endTime: "20:00", unpaidBreakMinutes: 60 }] },
    // A one hour casual shift topped up to the minimum
    { shifts: [{ shiftDate: TUESDAY, startTime: "09:00", endTime: "10:00" }] },
    // A Sunday and a public holiday (Good Friday 26 March 2027 is the next week, so cost that week)
    { shifts: [{ shiftDate: "2027-03-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 }] },
    { payPeriodStart: "2027-03-22", shifts: [{ shiftDate: "2027-03-26", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 }] },
    // A break longer than the ordinary part at the start of a late shift
    { shifts: [{ shiftDate: TUESDAY, startTime: "21:45", endTime: "02:00", unpaidBreakMinutes: 40 }] },
    // A full timer working six days, the sixth all overtime
    {
      employmentType: "fullTime",
      shifts: ["08", "09", "10", "11", "12", "13"].map((day) => ({ shiftDate: `2027-03-${day}`, startTime: "09:00", endTime: "17:30", unpaidBreakMinutes: 30 })),
    },
  ];
  for (const overrides of cases) {
    const result = weekCostOf(overrides);
    for (const shiftCost of result.shifts) {
      const { rows, adjustmentCents } = payTypeRows(shiftCost);
      const hours = rows.reduce((sum, row) => sum + row.hours, 0);
      const cents = rows.reduce((sum, row) => sum + row.cents, 0) + adjustmentCents;
      const expectedHours = shiftCost.ordinaryHours + shiftCost.overtimeHours + shiftCost.minimumEngagementHours;
      assert.ok(Math.abs(hours - expectedHours) < 1e-6, `${JSON.stringify(overrides.shifts?.[0])}: ${hours} hours, expected ${expectedHours}`);
      assert.equal(cents, shiftCost.totalCents);
      for (const row of rows) {
        assert.ok(row.hours > 0, "no empty or negative hours");
        // Each row's estimate is its own hours at its own percent (within a cent per piece of rounding)
        const expected = (shiftCost.base.permanentHourlyCents * row.percent * row.hours) / 100;
        assert.ok(Math.abs(row.cents - expected) <= 3, `${row.payType}: ${row.cents} against ${expected}`);
      }
      // The rows never come to more than the shift's pay: any difference is a separate amount
      assert.ok(adjustmentCents >= 0, `adjustment ${adjustmentCents}`);
    }
  }
});

// Export

test("exports clocked hours by pay type for a finished week", () => {
  const exported = payrollExport(costReportWeeks(input()), { from: WEEK, to: "2027-03-14" });
  assert.deepEqual(exported.weeksIncluded, [WEEK]);
  assert.equal(exported.rows.length, 1);
  const row = exported.rows[0]!;
  assert.equal(row.kind, "hours");
  assert.equal(row.date, TUESDAY);
  assert.equal(row.hours, 4);
  assert.equal(row.percent, 125);
  assert.equal(row.baseHourlyCents, 2781);
  assert.equal(row.estimateCents, 13905);
});

test("uses the clock times, never the roster hours", () => {
  // Rostered 9 to 1, clocked 9 to 2: five hours go out
  const exported = payrollExport(costReportWeeks(input({ records: [clock(TUESDAY, "09:00", "14:00")] })), { from: WEEK, to: "2027-03-14" });
  assert.equal(exported.rows.reduce((sum, row) => sum + (row.hours ?? 0), 0), 5);
});

test("a week with no clock times exports nothing and says why", () => {
  const exported = payrollExport(costReportWeeks(input({ records: [] })), { from: WEEK, to: "2027-03-14" });
  assert.deepEqual(exported.rows, []);
  assert.deepEqual(exported.weeksLeftOut, [{ weekStart: WEEK, reason: "noClockTimes" }]);
});

test("a week not over yet, or a store with no state, exports nothing", () => {
  const during = payrollExport(costReportWeeks(input({ nowMillis: Date.parse(at("2027-03-12", "12:00")) })), { from: WEEK, to: "2027-03-14" });
  assert.deepEqual(during.weeksLeftOut, [{ weekStart: WEEK, reason: "notFinished" }]);
  assert.equal(during.rows.length, 0);
  const noState = payrollExport(costReportWeeks(input({ zone: null })), { from: WEEK, to: "2027-03-14" });
  assert.deepEqual(noState.weeksLeftOut, [{ weekStart: WEEK, reason: "noState" }]);
});

test("someone still clocked in from the last night of the week holds the week back", () => {
  const lastNight = clock("2027-03-14", "22:00", "23:00", { status: "open", outAt: null, timeId: "OPEN" });
  const now = Date.parse(at("2027-03-15", "01:00"));
  const weeks = costReportWeeks(input({ shifts: [shift(TUESDAY, "09:00", "13:00"), shift("2027-03-14", "22:00", "23:00")], records: [clock(TUESDAY, "09:00", "13:00"), lastNight], nowMillis: now }));
  assert.equal(weeks[0]!.finished, false);
  assert.deepEqual(payrollExport(weeks, { from: WEEK, to: "2027-03-14" }).weeksLeftOut[0]?.reason, "notFinished");
});

test("records waiting on a manager are counted, not exported", () => {
  const unrostered = clock("2027-03-10", "09:00", "12:00", { rostered: null, needsDecision: ["unrostered"], timeId: "U1" });
  const exported = payrollExport(costReportWeeks(input({ records: [clock(TUESDAY, "09:00", "13:00"), unrostered] })), { from: WEEK, to: "2027-03-14" });
  assert.equal(exported.waitingRecords, 1);
  assert.equal(exported.rows.filter((row) => row.date === "2027-03-10").length, 0);
  // Approved, it goes out as worked hours
  const approved: PayDecision = { timeId: "U1", kind: "unrostered", choice: "approve", finishAt: null };
  const after = payrollExport(costReportWeeks(input({ records: [clock(TUESDAY, "09:00", "13:00"), unrostered], decisions: [approved] })), { from: WEEK, to: "2027-03-14" });
  assert.equal(after.waitingRecords, 0);
  assert.equal(after.rows.filter((row) => row.date === "2027-03-10").reduce((sum, row) => sum + (row.hours ?? 0), 0), 3);
});

test("people Eebra can't cost, or removed from the Staff list, go as plain hours with the reason", () => {
  const noLevel = person({ staffId: "P2", classification: null });
  const records = [clock(TUESDAY, "09:00", "13:00"), clock(TUESDAY, "10:00", "12:30", { staffId: "P2", timeId: "T2" }), clock(TUESDAY, "11:00", "12:00", { staffId: "GONE", timeId: "T3" })];
  const exported = payrollExport(costReportWeeks(input({ people: [person(), noLevel], records })), { from: WEEK, to: "2027-03-14" });
  const p2 = exported.rows.find((row) => row.staffId === "P2")!;
  assert.equal(p2.kind, "notCosted");
  assert.equal(p2.hours, 2.5);
  assert.match(p2.note, /classification level/);
  const gone = exported.rows.find((row) => row.staffId === "GONE")!;
  assert.equal(gone.hours, 1);
  assert.match(gone.note, /Removed from the Staff list/);
});

test("export hours equal paid clocked hours for a costed person, over a busy week", () => {
  const days = ["08", "09", "10", "11", "12", "13", "14"];
  const records = days.map((day) => clock(`2027-03-${day}`, "09:00", "18:00", { breaks: [{ startAt: at(`2027-03-${day}`, "13:00"), endAt: at(`2027-03-${day}`, "13:45") }] }));
  const shifts = days.map((day) => shift(`2027-03-${day}`, "09:00", "18:00", { unpaidBreakMinutes: 45 }));
  const weeks = costReportWeeks(input({ people: [person({ employmentType: "fullTime" })], shifts, records }));
  const exported = payrollExport(weeks, { from: WEEK, to: "2027-03-14" });
  const hourRows = exported.rows.filter((row) => row.kind === "hours");
  const hours = hourRows.reduce((sum, row) => sum + (row.hours ?? 0), 0);
  // 7 days x 8 hours 15 minutes paid
  assert.ok(Math.abs(hours - 7 * 8.25) < 1e-6, `${hours}`);
  const costed = weeks[0]!.clocked!.cost.people[0]!;
  assert.equal(costed.status, "costed");
  const estimate = exported.rows.reduce((sum, row) => sum + (row.estimateCents ?? 0) + (row.amountCents ?? 0), 0);
  assert.equal(estimate, costed.status === "costed" ? costed.totalCents : -1);
  assert.ok(hourRows.some((row) => /overtime/i.test(row.payType)), "the sixth and seventh days are overtime");
});

test("a break longer than the cheapest part of the shift: hours at their own rates plus an adjustment amount", () => {
  const records = [
    clock(TUESDAY, "21:45", "02:00", { outAt: at("2027-03-10", "02:00"), breaks: [{ startAt: at(TUESDAY, "23:00"), endAt: at(TUESDAY, "23:40") }] }),
  ];
  const shifts = [shift(TUESDAY, "21:45", "02:00", { unpaidBreakMinutes: 40 })];
  const records2 = records.map((record) => ({ ...record, rostered: { ...record.rostered!, endAt: at("2027-03-10", "02:00"), unpaidBreakMinutes: 40 } }));
  const weeks = costReportWeeks(input({ shifts, records: records2 }));
  const exported = payrollExport(weeks, { from: WEEK, to: "2027-03-14" });
  const costed = weeks[0]!.clocked!.cost.people[0]!;
  assert.ok(costed.status === "costed");
  const total = exported.rows.reduce((sum, row) => sum + (row.estimateCents ?? 0) + (row.amountCents ?? 0), 0);
  assert.equal(total, costed.totalCents);
  const hours = exported.rows.reduce((sum, row) => sum + (row.hours ?? 0), 0);
  assert.ok(Math.abs(hours - (4.25 - 40 / 60)) < 1e-6, `${hours}`);
});

test("a shift started on the week's last night and still going holds the week back", () => {
  // Rostered Monday 15 March from midnight, clocked in Sunday 14 March at 11:55pm and still in at 1am
  const nextMonday = "2027-03-15";
  const open = clock(nextMonday, "00:00", "06:00", { inAt: at("2027-03-14", "23:55"), outAt: null, status: "open", timeId: "NIGHT" });
  const weeks = costReportWeeks(input({ records: [clock(TUESDAY, "09:00", "13:00"), open], nowMillis: Date.parse(at(nextMonday, "01:00")) }));
  assert.equal(weeks[0]!.finished, false);
});

test("a full timer who missed a rostered shift: the guaranteed hours line is flagged to check, with no amount", () => {
  const fullTimer = person({ employmentType: "fullTime" });
  const days = ["08", "09", "10", "11", "12"];
  const shifts = days.map((day) => shift(`2027-03-${day}`, "09:00", "16:36"));
  const records = days.slice(0, 3).map((day) => clock(`2027-03-${day}`, "09:00", "16:36"));
  const exported = payrollExport(costReportWeeks(input({ people: [fullTimer], shifts, records })), { from: WEEK, to: "2027-03-14" });
  const line = exported.rows.find((row) => row.kind === "guaranteedHours");
  assert.ok(line, "a guaranteed hours line");
  assert.match(line.payType, /^Check/);
  assert.equal(line.estimateCents, null);
});

// Period summaries

test("a month takes only its own days from a week it shares with the next month", () => {
  // Week of Monday 29 March 2027: Tuesday 30 March in March, Thursday 1 April in April
  const week = "2027-03-29";
  const shifts = [shift("2027-03-30", "09:00", "13:00"), shift("2027-04-01", "09:00", "15:00")];
  const weeks = costReportWeeks(input({ shifts, records: [], weekStarts: [week], nowMillis: Date.parse("2027-04-10T00:00:00Z") }));
  const march = summarisePeriod(weeks, monthRange("2027-03")!);
  const april = summarisePeriod(weeks, monthRange("2027-04")!);
  assert.equal(march.rostered.hours, 4);
  assert.equal(april.rostered.hours, 6);
  const whole = weeks[0]!.rostered;
  assert.equal(march.rostered.cents + april.rostered.cents, whole.weekCents);
  assert.ok(Math.abs(march.rostered.superCents + april.rostered.superCents - whole.superCents) <= 1);
  assert.equal(march.clocked, null);
});

test("a month across a pay rate change costs each week at the rates of the week it starts in", () => {
  // An 18 year old with over six months' service: 75% of the adult rate, 80% from the first full pay period on
  // or after 1 July 2027. Thursday 1 July sits in the week starting Monday 28 June, so it keeps the old rate.
  const junior = person({ dateOfBirth: "2009-01-01", startDate: "2025-01-01" });
  const shifts = [shift("2027-06-29", "09:00", "13:00"), shift("2027-07-01", "09:00", "13:00"), shift("2027-07-06", "09:00", "13:00")];
  const weeks = costReportWeeks(input({ people: [junior], shifts, records: [], weekStarts: ["2027-06-28", "2027-07-05"], nowMillis: Date.parse("2027-07-20T00:00:00Z") }));
  const juneDay = summarisePeriod(weeks, { from: "2027-06-29", to: "2027-06-29" }).rostered.cents;
  const firstJuly = summarisePeriod(weeks, { from: "2027-07-01", to: "2027-07-01" }).rostered.cents;
  const sixthJuly = summarisePeriod(weeks, { from: "2027-07-06", to: "2027-07-06" }).rostered.cents;
  assert.equal(firstJuly, juneDay);
  assert.ok(sixthJuly > firstJuly, `${sixthJuly} should be above ${firstJuly}`);
  const july = summarisePeriod(weeks, monthRange("2027-07")!);
  assert.equal(july.rostered.cents, firstJuly + sixthJuly);
});

test("rostered and clocked side by side, with clock weeks counted", () => {
  const twoWeeks = costReportWeeks(input({ weekStarts: [WEEK, "2027-03-15"], shifts: [shift(TUESDAY, "09:00", "13:00"), shift("2027-03-16", "09:00", "13:00")], nowMillis: Date.parse("2027-03-25T00:00:00Z") }));
  const period = summarisePeriod(twoWeeks, { from: WEEK, to: "2027-03-21" });
  assert.equal(period.weekCount, 2);
  assert.equal(period.weeksWithClockTimes, 1);
  assert.equal(period.rostered.hours, 8);
  assert.equal(period.clocked?.hours, 4);
  // The difference compares the clocked week with the same week as rostered, not with both weeks
  assert.equal(period.rosteredClockedWeeks.hours, 4);
  assert.equal(period.people.length, 1);
});

test("someone not costed keeps their hours, with no money", () => {
  const weeks = costReportWeeks(input({ people: [person({ employmentType: null })], records: [] }));
  const period = summarisePeriod(weeks, { from: WEEK, to: "2027-03-14" });
  assert.equal(period.people[0]!.costed, false);
  assert.equal(period.people[0]!.rostered.hours, 4);
  assert.equal(period.people[0]!.rostered.cents, 0);
  assert.match(period.people[0]!.reason ?? "", /employment type/);
  assert.equal(period.rostered.cents, 0);
});

// CSV

test("CSV cells are quoted and can't run as formulas", () => {
  assert.equal(csvCell("Sam"), "Sam");
  assert.equal(csvCell("Smith, Sam"), '"Smith, Sam"');
  assert.equal(csvCell('Sam "the man"'), '"Sam ""the man"""');
  assert.equal(csvCell("two\nlines"), '"two\nlines"');
  assert.equal(csvCell("=HYPERLINK(\"x\")"), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell("+61 400"), "'+61 400");
  assert.equal(csvCell("-1"), "'-1");
  assert.equal(csvCell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(csvCell(-1.5), "-1.5");
  assert.equal(csvCell(null), "");
  assert.equal(toCsv([["a", "b"], [1, null]]), "\uFEFFa,b\r\n1,\r\n");
});

test("the payroll and cost CSVs carry names safely and every row", () => {
  const weeks = costReportWeeks(input());
  const range = { from: WEEK, to: "2027-03-14" };
  const payroll = payrollCsv(payrollExport(weeks, range), "=Main st", () => "Lee, Sam");
  const lines = payroll.trim().split("\r\n");
  assert.equal(lines.length, 2);
  assert.ok(lines[1]!.startsWith("'=Main st,"));
  assert.ok(lines[1]!.includes('"Lee, Sam"'));
  assert.ok(lines[1]!.includes(",4,"));
  // Money and hours are numbers, never quoted or prefixed
  assert.doesNotMatch(payroll, /'-?\d/);
  assert.ok(lines[1]!.includes(",139.05,"));
  const cost = costCsv(summarisePeriod(weeks, range), "Main st", () => "Sam");
  const costLines = cost.trim().split("\r\n");
  assert.equal(costLines.length, 3);
  assert.match(costLines[2]!, /Total/);
});

// The rostered side: the published copy once published, the draft until then

const MONTH_WEEK = { from: WEEK, to: "2027-03-14" };

function draftShift(date: string, startTime: string, endTime: string, extra: Partial<DraftShift> = {}): DraftShift {
  return { staffId: "P1", date, templateName: "Open", startTime, endTime, unpaidBreakMinutes: 0, ...extra };
}

function publishedWeek(published: DraftShift[], draft: DraftShift[], overrides: Partial<ReportInput> = {}) {
  const side = rosteredSideOfWeek(WEEK, { status: "published", published: { at: "2027-03-01T00:00:00.000Z", shifts: published } }, draft);
  const weeks = costReportWeeks(input({ shifts: side.shifts, rosterTicks: [...side.shifts, ...side.notPublished], rosterWeeks: [side.info], ...overrides }));
  return { side, weeks, period: summarisePeriod(weeks, MONTH_WEEK) };
}

test("a published week is rostered as published, not as the unpublished draft", () => {
  const { period } = publishedWeek([draftShift(TUESDAY, "09:00", "13:00")], [draftShift(TUESDAY, "09:00", "17:00"), draftShift("2027-03-10", "09:00", "17:00")], { records: [] });
  assert.equal(period.rostered.hours, 4);
  // 4 hours x $27.81 x 125%
  assert.equal(period.rostered.cents, 13905);
  assert.equal(period.rosterUsed, "Rostered is the published roster, the one staff were shown. 2 roster changes aren't published yet, so they aren't counted.");
  assert.match(costCsv(period, "Main st", () => "Sam"), /Rostered is the published roster/);
});

test("a draft week says it uses the draft, and an empty week says nothing about it", () => {
  assert.equal(summarisePeriod(costReportWeeks(input()), MONTH_WEEK).rosterUsed, "The roster isn't published yet, so rostered uses the draft.");
  assert.equal(summarisePeriod(costReportWeeks(input({ shifts: [], records: [] })), MONTH_WEEK).rosterUsed, "");
});

test("a sick call on a published week still pays leave and drops the hours, though it is only on the draft", () => {
  const fullTimer = person({ employmentType: "fullTime" });
  const run = (paidLeave: boolean) => publishedWeek(
    [draftShift(TUESDAY, "09:00", "13:00")],
    [draftShift(TUESDAY, "09:00", "13:00", { absence: { reason: "sick", paidLeave } })],
    { people: [fullTimer], records: [clock("2027-03-10", "09:00", "13:00")] },
  );
  const { weeks, period } = run(true);
  assert.equal(period.rostered.hours, 0);
  // Unpaid leave costs 4 hours at the base rate less than paid leave
  assert.equal(period.rostered.cents - run(false).period.rostered.cents, 11124);
  const leave = payrollExport(weeks, MONTH_WEEK).rows.filter((row) => row.kind === "leave");
  assert.deepEqual(leave.map((row) => [row.date, row.hours, row.estimateCents]), [[TUESDAY, 4, 11124]]);
});

test("cover for a sick call counts as rostered before it is published", () => {
  const away = draftShift(TUESDAY, "09:00", "13:00", { absence: { reason: "sick", paidLeave: false } });
  const cover = draftShift(TUESDAY, "09:00", "13:00", { staffId: "P2", coversStaffId: "P1" });
  const { period } = publishedWeek([draftShift(TUESDAY, "09:00", "13:00")], [away, cover], { people: [person(), person({ staffId: "P2" })], records: [] });
  assert.deepEqual(period.people.map((one) => [one.staffId, one.rostered.hours]), [["P2", 4]]);
  assert.equal(period.rosterUsed, "Rostered is the published roster, the one staff were shown.");
});

test("someone added after publishing isn't rostered, but the hours they clocked are paid with the ticks on their shift", () => {
  // A part timer with no agreed shift that day: without the tick every hour is overtime
  const partTimer = person({ employmentType: "partTime" });
  const cost = (extraHoursAgreed: boolean) => publishedWeek([], [draftShift(TUESDAY, "09:00", "13:00", { extraHoursAgreed })], { people: [partTimer] }).period;
  assert.equal(cost(true).rostered.cents, 0);
  assert.equal(cost(true).clocked!.cents, 11124);
  assert.ok(cost(false).clocked!.cents > 11124);
});

test("the clocked side pays the time a manager decided, and the real clock time until they do", () => {
  const early = clock(TUESDAY, "09:00", "13:00", { inAt: at(TUESDAY, "08:00"), needsDecision: ["earlyStart"] });
  const roster = [draftShift(TUESDAY, "09:00", "13:00")];
  const hours = (decisions: PayDecision[]) => publishedWeek(roster, roster, { records: [early], decisions }).period.clocked!.hours;
  assert.equal(hours([]), 5);
  assert.equal(hours([{ timeId: early.timeId, kind: "earlyStart", choice: "rostered", finishAt: null }]), 4);
  assert.equal(hours([{ timeId: early.timeId, kind: "earlyStart", choice: "clockIn", finishAt: null }]), 5);
});

test("the Excel files carry the same figures, with real dates and a sheet saying what they are", () => {
  const people = [person(), person({ staffId: "P2", classification: null })];
  const weeks = costReportWeeks(input({ people, shifts: [shift(TUESDAY, "09:00", "13:00", { staffId: "P2" })] }));
  // Stored without compression, so the text of the file can be read straight off
  const read = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  const names = (id: string) => (id === "P1" ? "=Zed" : "Amy");
  const costs = read(costXlsx(summarisePeriod(weeks, MONTH_WEEK), "Main & High st", names));
  // Tuesday 9 March's week starts Monday 8 March 2027, Excel day 46454
  assert.match(costs, /<v>46454<\/v>/);
  // 4 hours x $27.81 x 125%
  assert.match(costs, /<v>139.05<\/v>/);
  assert.match(costs, /Main &amp; High st/);
  assert.match(costs, /Mon 8 Mar 2027 to Sun 14 Mar 2027/);
  assert.match(costs, /The roster isn't published yet, so rostered uses the draft/);
  assert.match(costs, /Not costed: Missing/);
  // Sorted by name, the total last
  assert.ok(costs.indexOf(">=Zed<") > 0 && costs.indexOf(">=Zed<") < costs.indexOf(">Amy<") && costs.indexOf(">Amy<") < costs.indexOf(">Total (costed people)<"));
  const hours = read(payrollXlsx(payrollExport(weeks, MONTH_WEEK), "Main st", names));
  assert.match(hours, /<v>1.25<\/v>/);
  assert.match(hours, /not a payslip/);
  const empty = read(payrollXlsx(payrollExport(costReportWeeks(input({ records: [] })), MONTH_WEEK), "Main st", names));
  assert.match(empty, /The week of Mon 8 Mar 2027 has no clock times/);
});

// What a person's cost is made of

const RANGE = { from: WEEK, to: "2027-03-14" };
function linesFor(overrides: Partial<ReportInput> = {}) {
  const given = input(overrides);
  const weeks = costReportWeeks(given);
  const period = summarisePeriod(weeks, RANGE);
  return { person: period.people[0]!, lines: personLines(weeks, given, RANGE, period.people[0]!) };
}

test("a two minute clock in is explained as the shortest paid shift, and one not approved shows at nothing", () => {
  const unrostered = { rostered: null, needsDecision: ["unrostered" as const] };
  const decided = (timeId: string, choice: "approve" | "reject"): PayDecision => ({ timeId, kind: "unrostered", choice, finishAt: null });
  const { person: total, lines } = linesFor({
    shifts: [],
    records: [clock(TUESDAY, "09:00", "09:02", unrostered), clock(TUESDAY, "11:00", "11:01", unrostered)],
    decisions: [decided(`T${TUESDAY}09:00`, "approve"), decided(`T${TUESDAY}11:00`, "reject")],
  });
  assert.equal(lines.length, 2);
  assert.equal(lines[0]!.cents, total.clocked!.cents);
  assert.ok(lines[0]!.cents! > 0);
  assert.match(lines[0]!.why[0]!, /^Worked 2 minutes but paid for 3h, the shortest the award lets you pay$/);
  assert.deepEqual({ source: lines[1]!.source, cents: lines[1]!.cents, why: lines[1]!.why }, { source: "notPaid", cents: 0, why: ["A manager didn't approve it"] });
});

test("a finish part way through a minute is paid as a whole minute but shown as the clock said", () => {
  const late = { ...clock(TUESDAY, "09:00", "13:00"), outAt: new Date(Date.parse(at(TUESDAY, "13:00")) + 9000).toISOString() };
  const { lines, person: total } = linesFor({ records: [late] });
  assert.equal(lines[0]!.title, "9:00am to 1:00pm");
  assert.equal(lines[0]!.hours, 241 / 60);
  assert.equal(lines.reduce((sum, line) => sum + line.cents!, 0), total.clocked!.cents);
});

test("someone whose only clock in is marked not worked still has lines that add up to what the table shows", () => {
  const { lines, person: total } = linesFor({ shifts: [shift(TUESDAY, "09:00", "13:00")], records: [{ ...clock(TUESDAY, "09:00", "13:00"), notWorked: true }] });
  const shown = total.clocked?.cents ?? total.rostered.cents;
  assert.ok(shown > 0 || total.clocked !== null);
  assert.equal(lines.reduce((sum, line) => sum + (line.cents ?? 0), 0), shown);
});

test("pay types read as words, never the engine's own names", () => {
  assert.equal(payTypeWords("Overtime, mondayToSaturday 0+"), "Overtime");
  assert.equal(payTypeWords("Overtime, mondayToSaturday 3+ (rest breach)"), "Overtime after the first 3 hours (rest breach)");
  assert.equal(payTypeWords("Overtime, publicHoliday 0+"), "Overtime, public holiday");
  assert.equal(payTypeWords("Shiftwork, mondayToFriday"), "Shiftwork, Monday to Friday");
  assert.equal(payTypeWords("Baking, before2am"), "Baking shift");
  assert.equal(payTypeWords("Saturday"), "Saturday");
});

test("lines add up to the total for shifts, roster days still to come, and people with only a rejected clock in", () => {
  const mixed = linesFor({
    shifts: [shift(TUESDAY, "09:00", "13:00"), shift("2027-03-13", "09:00", "15:00", { unpaidBreakMinutes: 30 })],
    nowMillis: Date.parse(at("2027-03-10", "12:00")),
  });
  assert.deepEqual(mixed.lines.map((line) => line.source), ["clocked", "roster"]);
  assert.equal(mixed.lines.reduce((sum, line) => sum + line.cents!, 0), mixed.person.clocked!.cents);
  const rosterOnly = linesFor({ records: [] });
  assert.deepEqual(rosterOnly.lines.map((line) => [line.title, line.source, line.cents]), [["9:00am to 1:00pm", "roster", rosterOnly.person.rostered.cents]]);
});

test("a month counts only its own clock times that aren't in the cost yet", () => {
  const waiting = clock(TUESDAY, "09:00", "12:00", { rostered: null, needsDecision: ["unrostered"], timeId: "U1" });
  const stillIn = clock("2027-03-10", "09:00", "12:00", { rostered: null, needsDecision: ["unrostered"], timeId: "U2", outAt: null, status: "open" });
  const weeks = costReportWeeks(input({ shifts: [], records: [waiting, stillIn], nowMillis: Date.parse(at("2027-03-10", "11:00")) }));
  const whole = summarisePeriod(weeks, RANGE);
  assert.deepEqual([whole.waitingRecords, whole.stillInNotCounted], [1, 1]);
  const later = summarisePeriod(weeks, { from: "2027-03-10", to: "2027-03-31" });
  assert.deepEqual([later.waitingRecords, later.stillInNotCounted], [0, 1]);
  const last = summarisePeriod(weeks, { from: "2027-03-11", to: "2027-03-31" });
  assert.deepEqual([last.waitingRecords, last.stillInNotCounted], [0, 0]);
});

test("someone Eebra can't cost, back in on the same shift, shows only the part they finished", () => {
  const { rostered } = clock(TUESDAY, "09:00", "13:00");
  const morning = clock(TUESDAY, "09:00", "10:00", { rostered });
  const back = clock(TUESDAY, "10:40", "13:00", { timeId: "T2", outAt: null, status: "open", rostered });
  const weeks = costReportWeeks(input({ people: [person({ classification: null })], shifts: [shift(TUESDAY, "09:00", "13:00")], records: [morning, back], nowMillis: Date.parse(at(TUESDAY, "11:00")) }));
  const [sam] = summarisePeriod(weeks, RANGE).people;
  assert.equal(sam?.clocked?.hours, 1);
});

test("someone still in on their rostered shift is told it counts from the roster", () => {
  const open = clock(TUESDAY, "09:00", "13:00", { outAt: null, status: "open" });
  const report = input({ shifts: [shift(TUESDAY, "09:00", "13:00")], records: [open], nowMillis: Date.parse(at(TUESDAY, "11:00")) });
  const weeks = costReportWeeks(report);
  const lines = personLines(weeks, report, RANGE, summarisePeriod(weeks, RANGE).people[0]!);
  assert.deepEqual(lines.map((line) => [line.source, line.hours]), [["roster", 4], ["notPaid", null]]);
  assert.match(lines[1]!.why[0]!, /counted from the roster until they clock out/);
});

test("hours of someone Eebra can't cost aren't doubled when they clock in the night before their week starts", () => {
  const { rostered } = clock(WEEK, "00:00", "08:00");
  const sunday = "2027-03-07";
  const first = { ...clock(WEEK, "00:00", "04:00", { rostered }), date: sunday, inAt: at(sunday, "23:50") };
  const back = clock(WEEK, "04:40", "08:00", { timeId: "T2", outAt: null, status: "open", rostered });
  const weeks = costReportWeeks(input({ weekStarts: ["2027-03-01", WEEK], people: [person({ classification: null })], shifts: [shift(WEEK, "00:00", "08:00")], records: [first, back], nowMillis: Date.parse(at(WEEK, "05:00")) }));
  const [sam] = summarisePeriod(weeks, { from: "2027-03-01", to: "2027-03-31" }).people;
  assert.equal(Math.round(sam!.clocked!.hours * 60), 250);
});

test("hours for someone Eebra can't cost are the real ones on the nights the clocks change", () => {
  const noLevel = person({ classification: null });
  for (const [date, hours] of [["2026-10-03", 7], ["2027-04-03", 9]] as const) {
    const week = addDays(date, -5);
    const night = clock(date, "22:00", "23:00", { outAt: at(addDays(date, 1), "06:00") });
    const range = { from: week, to: addDays(week, 6) };
    const weeks = costReportWeeks(input({ people: [noLevel], shifts: [shift(date, "22:00", "06:00")], records: [night], weekStarts: [week], nowMillis: Date.parse(at(addDays(date, 5), "12:00")) }));
    assert.equal(payrollExport(weeks, range).rows[0]!.hours, hours);
    const [one] = summarisePeriod(weeks, range).people;
    assert.deepEqual([one!.rostered.hours, one!.clocked!.hours], [hours, hours]);
  }
});

test("nobody is costed guaranteed hours for a week before they started or were added, unless they worked in it", () => {
  const hours = (over: Partial<ReportInput>) => costReportWeeks(input({ records: [], ...over }))[0]!.rostered.weekCents;
  const full = person({ staffId: "P2", employmentType: "fullTime", startDate: null });
  const alone = hours({});
  assert.ok(hours({ people: [person(), full] }) > alone, "with no dates known they are costed");
  assert.equal(hours({ people: [person(), full], addedOn: new Map([["P2", "2027-03-15"]]) }), alone);
  assert.ok(hours({ people: [person(), full], addedOn: new Map([["P2", "2027-03-14"]]) }) > alone, "added on the week's last day");
  assert.equal(hours({ people: [person(), { ...full, startDate: "2027-03-20" }] }), alone);
  // A start date typed in counts over the day they were added
  assert.ok(hours({ people: [person(), { ...full, startDate: "2027-01-01" }], addedOn: new Map([["P2", "2027-05-01"]]) }) > alone);
  assert.ok(hours({ people: [person(), full], addedOn: new Map([["P2", "2027-05-01"]]), shifts: [shift(TUESDAY, "09:00", "13:00"), shift(TUESDAY, "09:00", "13:00", { staffId: "P2" })] }) > alone, "rostered anyway");
});

test("the day someone was added is the store's own day", () => {
  const staff = [{ staffId: "P1", createdAt: "2027-03-07T14:00:00.000Z" }];
  assert.equal(addedOnOf(staff, SYD).get("P1"), "2027-03-08");
  assert.equal(addedOnOf(staff, null).get("P1"), "2027-03-07");
});

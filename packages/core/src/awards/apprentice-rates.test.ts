// Retail apprentice rates (clauses 17.3 and 17.4). Reproduces every figure in
// the award's Schedule B.4 and B.5 tables for the 1 December 2026 rates: the
// ordinary rate from base-rate.ts, then each penalty column through costShift.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { EmploymentType } from "../types.ts";
import { resolveBaseRate, type ApprenticeInput } from "./base-rate.ts";
import { costShift } from "./shift-cost.ts";

function apprentice(
  schemeId: string,
  year: number,
  adultApprentice = false,
  keepsPriorRate = false,
): ApprenticeInput {
  return { schemeId, year, adultApprentice, keepsPriorRate };
}

function rate(app: ApprenticeInput, opts: { classificationId?: string; dob?: string; type?: EmploymentType } = {}) {
  return resolveBaseRate({
    awardCode: "MA000004",
    classificationId: opts.classificationId ?? "L1",
    payPeriodStart: "2026-12-14",
    shiftDate: "2026-12-14",
    dateOfBirth: opts.dob ?? "2009-05-01",
    startDate: "2025-01-01",
    employmentType: opts.type ?? "fullTime",
    apprentice: app,
  });
}

// One hour shifts landing in each Schedule B column
const COLUMNS = [
  { name: "ordinary", date: "2026-12-14", start: "10:00", end: "11:00" },
  { name: "after 6pm", date: "2026-12-14", start: "19:00", end: "20:00" },
  { name: "Saturday", date: "2026-12-19", start: "10:00", end: "11:00" },
  { name: "Sunday", date: "2026-12-20", start: "10:00", end: "11:00" },
  { name: "public holiday", date: "2026-12-25", start: "10:00", end: "11:00" },
] as const;

function columnCents(app: ApprenticeInput, dob: string): number[] {
  return COLUMNS.map(c => costShift({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    shiftDate: c.date,
    startTime: c.start,
    endTime: c.end,
    dateOfBirth: dob,
    startDate: "2025-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    apprentice: app,
  }).totalCents);
}

// Schedule B rows: [ordinary, after 6pm, Saturday, Sunday, public holiday]
const SCHEDULE_B: { name: string; app: ApprenticeInput; dob: string; cents: number[] }[] = [
  // B.4.3 junior, began before 2014 (4 year scheme; 3 year has the same first three years)
  { name: "B.4.3 pre 2014 year 1", app: apprentice("fourYearBefore2014", 1), dob: "2009-05-01", cents: [1473, 1841, 1841, 2210, 3314] },
  { name: "B.4.3 pre 2014 year 2", app: apprentice("fourYearBefore2014", 2), dob: "2009-05-01", cents: [1767, 2209, 2209, 2651, 3976] },
  { name: "B.4.3 pre 2014 year 3", app: apprentice("fourYearBefore2014", 3), dob: "2009-05-01", cents: [2356, 2945, 2945, 3534, 5301] },
  { name: "B.4.3 pre 2014 year 4", app: apprentice("fourYearBefore2014", 4), dob: "2009-05-01", cents: [2651, 3314, 3314, 3977, 5965] },
  { name: "B.4.3 3 year pre 2014 year 1", app: apprentice("threeYearBefore2014", 1), dob: "2009-05-01", cents: [1473, 1841, 1841, 2210, 3314] },
  // B.4.6 junior, began 2014 or later, not completed year 12
  { name: "B.4.6 year 1", app: apprentice("fourYearFrom2014", 1), dob: "2009-05-01", cents: [1473, 1841, 1841, 2210, 3314] },
  { name: "B.4.6 year 2", app: apprentice("fourYearFrom2014", 2), dob: "2009-05-01", cents: [1767, 2209, 2209, 2651, 3976] },
  { name: "B.4.6 year 3", app: apprentice("threeYearFrom2014", 3), dob: "2009-05-01", cents: [2356, 2945, 2945, 3534, 5301] },
  { name: "B.4.6 year 4", app: apprentice("fourYearFrom2014", 4), dob: "2009-05-01", cents: [2651, 3314, 3314, 3977, 5965] },
  // B.4.6 junior, began 2014 or later, completed year 12
  { name: "B.4.6 year 12 year 1", app: apprentice("fourYearFrom2014Year12", 1), dob: "2008-02-01", cents: [1620, 2025, 2025, 2430, 3645] },
  { name: "B.4.6 year 12 year 2", app: apprentice("threeYearFrom2014Year12", 2), dob: "2008-02-01", cents: [1914, 2393, 2393, 2871, 4307] },
  { name: "B.4.6 year 12 year 3", app: apprentice("fourYearFrom2014Year12", 3), dob: "2008-02-01", cents: [2356, 2945, 2945, 3534, 5301] },
  { name: "B.4.6 year 12 year 4", app: apprentice("fourYearFrom2014Year12", 4), dob: "2008-02-01", cents: [2651, 3314, 3314, 3977, 5965] },
  // B.5.2 adult apprentice, began 2014 or later
  { name: "B.5.2 adult year 1", app: apprentice("fourYearFrom2014", 1, true), dob: "1995-01-15", cents: [2356, 2945, 2945, 3534, 5301] },
  { name: "B.5.2 adult year 2", app: apprentice("fourYearFrom2014", 2, true), dob: "1995-01-15", cents: [2781, 3476, 3476, 4172, 6257] },
  { name: "B.5.2 adult year 3", app: apprentice("threeYearFrom2014", 3, true), dob: "1995-01-15", cents: [2781, 3476, 3476, 4172, 6257] },
  { name: "B.5.2 adult year 4", app: apprentice("fourYearFrom2014", 4, true), dob: "1995-01-15", cents: [2781, 3476, 3476, 4172, 6257] },
];

for (const row of SCHEDULE_B) {
  test(`Apprentice ${row.name} matches every Schedule B column`, () => {
    assert.equal(rate(row.app, { dob: row.dob }).permanentHourlyCents, row.cents[0]);
    assert.deepEqual(columnCents(row.app, row.dob), row.cents);
  });
}

test("Apprentice: junior apprentice is paid the apprentice table, not the junior percent", () => {
  // Aged 17 on the shift date: junior Level 1 would be 70%, but B.4.2 says 17.3 applies
  const r = rate(apprentice("fourYearFrom2014", 1), { dob: "2009-05-01" });
  assert.equal(r.rateType, "apprentice");
  assert.equal(r.permanentHourlyCents, 1473);
  assert.equal(r.juniorPercent, null);
});

test("Apprentice: adult who began before 2014 has no 17.4 floor", () => {
  const r = rate(apprentice("fourYearBefore2014", 2, true), { dob: "1980-01-01" });
  assert.equal(r.permanentHourlyCents, 1767);
});

test("Apprentice: adult year 1 with completed year 12 is still at least 80%", () => {
  // 55% would be 16.20, 80% of Level 4 is 23.56
  const r = rate(apprentice("fourYearFrom2014Year12", 1, true), { dob: "1995-01-15" });
  assert.equal(r.permanentHourlyCents, 2356);
});

test("Apprentice: 17.4(d) keeps a higher prior rate for an adult", () => {
  // Was Level 4 ($29.45) before the apprenticeship, year 2 floor is $27.81
  const r = rate(apprentice("fourYearFrom2014", 2, true, true), { dob: "1995-01-15", classificationId: "L4" });
  assert.equal(r.permanentHourlyCents, 2945);
  // Was Level 1, year 1 apprentice rate 23.56 is lower, so keeps 27.81
  const r1 = rate(apprentice("fourYearFrom2014", 1, true, true), { dob: "1995-01-15", classificationId: "L1" });
  assert.equal(r1.permanentHourlyCents, 2781);
});

test("Apprentice: 17.4(d) does not apply to a junior apprentice", () => {
  const r = rate(apprentice("fourYearFrom2014", 1, false, true), { dob: "2009-05-01", classificationId: "L4" });
  assert.equal(r.permanentHourlyCents, 1473);
});

test("Apprentice: casual loading sits on the apprentice rate", () => {
  const r = rate(apprentice("fourYearFrom2014", 1), { type: "casual" });
  // 14.73 x 1.25 = 18.4125
  assert.equal(r.hourlyCents, 1841);
});

test("Apprentice: bad scheme, bad year and Fast Food are rejected", () => {
  assert.throws(() => rate(apprentice("nope", 1)), /Unknown apprentice scheme/);
  assert.throws(() => rate(apprentice("threeYearFrom2014", 4)), /year must be 1 to 3/);
  assert.throws(() => rate(apprentice("fourYearFrom2014", 0)), /year must be/);
  assert.throws(() => resolveBaseRate({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    shiftDate: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: null,
    employmentType: "fullTime",
    apprentice: apprentice("fourYearFrom2014", 1),
  }), /no apprentice rates/);
});

test("Apprentice: overtime percents apply to the apprentice rate (B.4.5)", async () => {
  const { costWeek } = await import("./week-cost.ts");
  // Year 1 pre 2014, 10 hours on Monday 7am to 5pm, no break: 9 ordinary, 1 overtime.
  // Retail lets one 11 hour day a week be ordinary, so use two long days.
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "2009-05-01",
    startDate: "2025-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    apprentice: apprentice("fourYearBefore2014", 1),
    shifts: [
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "18:00" },
      { shiftDate: "2026-12-15", startTime: "07:00", endTime: "17:00" },
    ],
  });
  // Tuesday: 9 ordinary, 1 overtime at 150% = 22.095 -> 2210 (B.4.5 prints 22.10)
  const tue = r.shifts[1]!;
  assert.equal(tue.overtimeHours, 1);
  assert.equal(tue.overtimeCents, 2210);
});

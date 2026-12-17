// Reproduces every published Fair Work pay guide figure for ordinary base rates,
// then checks the invariants a correct wage engine must hold. This is the oracle
// test: if any number drifts, the engine fails before anything else breaks.
//
// Pay guide figures copied from sources.md, which was cross checked across 6
// agents on 16 Dec 2026 and spot checked against the award PDFs here.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { EmploymentType } from "../types.ts";
import type { AwardCode } from "./award-types.ts";
import {
  ageOn,
  moreThanSixMonths,
  resolveBaseRate,
  selectDated,
} from "./base-rate.ts";
import { FAST_FOOD_AWARD } from "./ma000003-fast-food.ts";
import { RETAIL_AWARD } from "./ma000004-retail.ts";

const DEC_2026 = "2026-12-01";
const JUL_2027 = "2027-07-01";

// A helper that drives the engine with sensible defaults for a brand new adult.
// Age 30 on the shift date so all are well past the junior threshold.
function callAdult(award: AwardCode, classification: string, type: EmploymentType) {
  return resolveBaseRate({
    awardCode: award,
    classificationId: classification,
    payPeriodStart: DEC_2026,
    shiftDate: DEC_2026,
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: type,
  });
}

function callJunior(
  award: AwardCode,
  classification: string,
  type: EmploymentType,
  age: number,
  service: "sixMonthsOrLess" | "moreThanSixMonths" | "any",
) {
  const shiftDate = "2026-12-15";
  // Date of birth that lands on the right age on the shift date (birthday earlier in year)
  const birthYear = 2026 - age;
  const dob = `${birthYear}-01-15`;
  // Start date that lands on the right side of the 6 month line
  let startDate: string | null = null;
  if (service === "sixMonthsOrLess") startDate = "2026-07-01"; // 5.5 months before shift
  else if (service === "moreThanSixMonths") startDate = "2025-01-01"; // 23 months before shift
  return resolveBaseRate({
    awardCode: award,
    classificationId: classification,
    payPeriodStart: DEC_2026,
    shiftDate,
    dateOfBirth: dob,
    startDate,
    employmentType: type,
  });
}

// ---------- Adult permanent hourly rates ----------

test("Retail adult permanent hourly rates match the pay guide", () => {
  const expected: Record<string, number> = {
    L1: 2781, L2: 2845, L3: 2889, L4: 2945,
    L5: 3066, L6: 3111, L7: 3267, L8: 3399,
  };
  for (const [id, cents] of Object.entries(expected)) {
    const r = callAdult("MA000004", id, "fullTime");
    assert.equal(r.hourlyCents, cents, `Retail ${id} permanent`);
    assert.equal(r.rateType, "adult");
  }
});

test("Retail adult casual hourly rates match the pay guide", () => {
  const expected: Record<string, number> = {
    L1: 3476, L2: 3556, L3: 3611, L4: 3681,
    L5: 3833, L6: 3889, L7: 4084, L8: 4249,
  };
  for (const [id, cents] of Object.entries(expected)) {
    const r = callAdult("MA000004", id, "casual");
    assert.equal(r.hourlyCents, cents, `Retail ${id} casual`);
  }
});

test("Fast Food adult permanent hourly rates match the pay guide", () => {
  const expected: Record<string, number> = {
    L1: 2781, L2: 2945, L3_upTo1: 2991, L3_2plus: 3027,
  };
  for (const [id, cents] of Object.entries(expected)) {
    const r = callAdult("MA000003", id, "fullTime");
    assert.equal(r.hourlyCents, cents, `Fast Food ${id} permanent`);
  }
});

test("Fast Food adult casual hourly rates match the pay guide", () => {
  const expected: Record<string, number> = {
    L1: 3476, L2: 3681, L3_upTo1: 3739, L3_2plus: 3784,
  };
  for (const [id, cents] of Object.entries(expected)) {
    const r = callAdult("MA000003", id, "casual");
    assert.equal(r.hourlyCents, cents, `Fast Food ${id} casual`);
  }
});

// ---------- Retail junior hourly rates (1 Dec 2026 phase) ----------

// Rows: [age, service, L1 permanent, L2 permanent, L3 permanent]
// All figures copied from sources.md, which comes from the pay guide PDF.
const RETAIL_JUNIOR_PERM: [number, "sixMonthsOrLess" | "moreThanSixMonths" | "any", number, number, number][] = [
  [15, "any", 1251, 1280, 1300], // under 16
  [16, "any", 1391, 1422, 1444],
  [17, "any", 1669, 1707, 1733],
  [18, "sixMonthsOrLess", 1947, 1991, 2022],
  [18, "moreThanSixMonths", 2086, 2134, 2167],
  [19, "sixMonthsOrLess", 2225, 2276, 2311],
  [19, "moreThanSixMonths", 2364, 2418, 2456],
  [20, "sixMonthsOrLess", 2503, 2560, 2600],
  [20, "moreThanSixMonths", 2781, 2845, 2889],
];

const RETAIL_JUNIOR_CAS: [number, "sixMonthsOrLess" | "moreThanSixMonths" | "any", number, number, number][] = [
  [15, "any", 1564, 1600, 1625],
  [16, "any", 1739, 1778, 1805],
  [17, "any", 2086, 2134, 2166],
  [18, "sixMonthsOrLess", 2434, 2489, 2528],
  [18, "moreThanSixMonths", 2608, 2668, 2709],
  [19, "sixMonthsOrLess", 2781, 2845, 2889],
  [19, "moreThanSixMonths", 2955, 3023, 3070],
  [20, "sixMonthsOrLess", 3129, 3200, 3250],
  [20, "moreThanSixMonths", 3476, 3556, 3611],
];

test("Retail junior permanent hourly rates match the pay guide", () => {
  for (const [age, service, l1, l2, l3] of RETAIL_JUNIOR_PERM) {
    for (const [id, expected] of [["L1", l1], ["L2", l2], ["L3", l3]] as const) {
      const r = callJunior("MA000004", id, "fullTime", age, service);
      assert.equal(r.hourlyCents, expected, `Retail ${id} age ${age} ${service} permanent`);
      assert.equal(r.rateType, "junior");
    }
  }
});

test("Retail junior casual hourly rates match the pay guide", () => {
  for (const [age, service, l1, l2, l3] of RETAIL_JUNIOR_CAS) {
    for (const [id, expected] of [["L1", l1], ["L2", l2], ["L3", l3]] as const) {
      const r = callJunior("MA000004", id, "casual", age, service);
      assert.equal(r.hourlyCents, expected, `Retail ${id} age ${age} ${service} casual`);
    }
  }
});

// ---------- Fast Food junior hourly rates (1 Dec 2026 phase) ----------

// Rows: [age, service, L1, L2, L3_upTo1, L3_2plus]
const FF_JUNIOR_PERM: [number, "sixMonthsOrLess" | "moreThanSixMonths" | "any", number, number, number, number][] = [
  [15, "any", 1112, 1178, 1196, 1211],
  [16, "any", 1391, 1473, 1495, 1514],
  [17, "any", 1669, 1767, 1794, 1816],
  [18, "sixMonthsOrLess", 1947, 2062, 2093, 2119],
  [18, "moreThanSixMonths", 2086, 2209, 2243, 2271],
  [19, "sixMonthsOrLess", 2225, 2356, 2392, 2422],
  [19, "moreThanSixMonths", 2364, 2503, 2542, 2573],
  [20, "sixMonthsOrLess", 2503, 2651, 2691, 2725],
  [20, "moreThanSixMonths", 2642, 2798, 2841, 2876],
];

const FF_JUNIOR_CAS: [number, "sixMonthsOrLess" | "moreThanSixMonths" | "any", number, number, number, number][] = [
  [15, "any", 1390, 1473, 1495, 1514],
  [16, "any", 1739, 1841, 1869, 1893],
  [17, "any", 2086, 2209, 2243, 2270],
  [18, "sixMonthsOrLess", 2434, 2578, 2616, 2649],
  [18, "moreThanSixMonths", 2608, 2761, 2804, 2839],
  [19, "sixMonthsOrLess", 2781, 2945, 2990, 3028],
  [19, "moreThanSixMonths", 2955, 3129, 3178, 3216],
  [20, "sixMonthsOrLess", 3129, 3314, 3364, 3406],
  [20, "moreThanSixMonths", 3303, 3498, 3551, 3595],
];

test("Fast Food junior permanent hourly rates match the pay guide", () => {
  for (const [age, service, l1, l2, l3a, l3b] of FF_JUNIOR_PERM) {
    for (const [id, expected] of [["L1", l1], ["L2", l2], ["L3_upTo1", l3a], ["L3_2plus", l3b]] as const) {
      const r = callJunior("MA000003", id, "fullTime", age, service);
      assert.equal(r.hourlyCents, expected, `Fast Food ${id} age ${age} ${service} permanent`);
    }
  }
});

test("Fast Food junior casual hourly rates match the pay guide", () => {
  for (const [age, service, l1, l2, l3a, l3b] of FF_JUNIOR_CAS) {
    for (const [id, expected] of [["L1", l1], ["L2", l2], ["L3_upTo1", l3a], ["L3_2plus", l3b]] as const) {
      const r = callJunior("MA000003", id, "casual", age, service);
      assert.equal(r.hourlyCents, expected, `Fast Food ${id} age ${age} ${service} casual`);
    }
  }
});

// ---------- Behavioural checks ----------

test("Retail Level 4 and above get the adult rate even for a junior", () => {
  // Age 17 at L4: no junior rate applies, so returns adult rate
  const r = callJunior("MA000004", "L4", "fullTime", 17, "any");
  assert.equal(r.hourlyCents, 2945);
  assert.equal(r.rateType, "adult");
});

test("Fast Food juniors apply at every level", () => {
  const r = callJunior("MA000003", "L3_2plus", "fullTime", 17, "any");
  assert.equal(r.rateType, "junior");
  // 60% of $1,150.40 weekly / 38 = $18.16 → 1816 cents
  assert.equal(r.hourlyCents, 1816);
});

test("age 21 and above is always adult", () => {
  const r = resolveBaseRate({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: DEC_2026,
    shiftDate: DEC_2026,
    dateOfBirth: "2005-12-01", // 21 on shift date
    startDate: "2025-01-01",
    employmentType: "fullTime",
  });
  assert.equal(r.rateType, "adult");
  assert.equal(r.hourlyCents, 2781);
});

test("a shift on the person's 21st birthday uses the adult rate", () => {
  const r = resolveBaseRate({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: DEC_2026,
    shiftDate: "2026-12-15",
    dateOfBirth: "2005-12-15", // exactly 21
    startDate: "2025-01-01",
    employmentType: "fullTime",
  });
  assert.equal(r.rateType, "adult");
});

test("missing start date assumes short service and flags the result", () => {
  const r = resolveBaseRate({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: DEC_2026,
    shiftDate: "2026-12-15",
    dateOfBirth: "2008-01-01", // 18
    startDate: null,
    employmentType: "fullTime",
  });
  assert.equal(r.rateType, "junior");
  assert.equal(r.juniorPercent, 70); // 18 ≤6mo = 70%
  assert.ok(r.assumedShortService);
});

test("missing date of birth is treated as adult", () => {
  const r = resolveBaseRate({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: DEC_2026,
    shiftDate: DEC_2026,
    dateOfBirth: null,
    startDate: null,
    employmentType: "fullTime",
  });
  assert.equal(r.rateType, "adult");
  assert.equal(r.hourlyCents, 2781);
});

// ---------- Pay period rule: rate change on 1 July ----------

test("the engine refuses rather than guess if no base rate exists on or before the pay period", () => {
  assert.throws(
    () =>
      resolveBaseRate({
        awardCode: "MA000004",
        classificationId: "L1",
        payPeriodStart: "2026-06-30", // before the first known entry, 1 Jul 2026
        shiftDate: "2026-07-02",
        dateOfBirth: "1995-01-01",
        startDate: "2023-01-01",
        employmentType: "fullTime",
      }),
    /No base rates/,
  );
});

test("roster week starting on the change date uses the new rates", () => {
  const r = resolveBaseRate({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-07-01",
    shiftDate: "2026-07-05",
    dateOfBirth: "1995-01-01",
    startDate: "2023-01-01",
    employmentType: "fullTime",
  });
  assert.equal(r.effectiveFrom, "2026-07-01");
  assert.equal(r.hourlyCents, 2781);
});

test("junior phase change: 18 more than 6 months goes 75% to 80% at 1 July 2027", () => {
  const dob = "2009-01-01"; // age 18 on 2027-06 and 2027-07
  const start = "2024-01-01"; // more than 6 months
  const before = resolveBaseRate({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2027-06-01",
    shiftDate: "2027-06-02",
    dateOfBirth: dob,
    startDate: start,
    employmentType: "fullTime",
  });
  const after = resolveBaseRate({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2027-07-05", // first roster week on or after 1 July
    shiftDate: "2027-07-10",
    dateOfBirth: dob,
    startDate: start,
    employmentType: "fullTime",
  });
  assert.equal(before.juniorPercent, 75);
  assert.equal(after.juniorPercent, 80);
});

// ---------- Invariants ----------

test("casual is never below permanent at the same classification", () => {
  for (const award of [RETAIL_AWARD, FAST_FOOD_AWARD]) {
    for (const row of award.baseRates[0]!.value.classifications) {
      const perm = callAdult(award.code, row.classificationId, "fullTime");
      const cas = callAdult(award.code, row.classificationId, "casual");
      assert.ok(cas.hourlyCents > perm.hourlyCents, `${award.code} ${row.classificationId}`);
    }
  }
});

test("junior is never above adult at the same classification", () => {
  for (const award of [RETAIL_AWARD, FAST_FOOD_AWARD]) {
    for (const cls of award.classifications) {
      if (!cls.juniorRatesApply) continue;
      const adult = callAdult(award.code, cls.id, "fullTime");
      for (const age of [15, 16, 17, 18, 19, 20]) {
        for (const service of ["sixMonthsOrLess", "moreThanSixMonths"] as const) {
          const junior = callJunior(award.code, cls.id, "fullTime", age, service);
          assert.ok(
            junior.hourlyCents <= adult.hourlyCents,
            `${award.code} ${cls.id} age ${age} ${service}`,
          );
        }
      }
    }
  }
});

test("more than 6 months beats or equals 6 months or less, for the same age", () => {
  for (const award of [RETAIL_AWARD, FAST_FOOD_AWARD]) {
    const cls = award.classifications.find(c => c.juniorRatesApply)!;
    for (const age of [18, 19, 20]) {
      const short = callJunior(award.code, cls.id, "fullTime", age, "sixMonthsOrLess");
      const long = callJunior(award.code, cls.id, "fullTime", age, "moreThanSixMonths");
      assert.ok(long.hourlyCents >= short.hourlyCents, `${award.code} ${cls.id} age ${age}`);
    }
  }
});

test("rate monotonically rises or holds by age in each phase", () => {
  for (const award of [RETAIL_AWARD, FAST_FOOD_AWARD]) {
    const cls = award.classifications.find(c => c.juniorRatesApply)!;
    let prev = 0;
    for (const age of [15, 16, 17]) {
      const r = callJunior(award.code, cls.id, "fullTime", age, "any");
      assert.ok(r.hourlyCents > prev, `${award.code} age ${age}`);
      prev = r.hourlyCents;
    }
  }
});

// ---------- Helper functions ----------

test("ageOn handles the usual cases", () => {
  assert.equal(ageOn("1995-01-15", "2026-12-15"), 31);
  assert.equal(ageOn("1995-01-15", "2026-01-14"), 30); // day before birthday
  assert.equal(ageOn("1995-01-15", "2026-01-15"), 31); // on birthday
  assert.equal(ageOn("2004-02-29", "2026-02-28"), 21); // leap year birthday, not reached
  assert.equal(ageOn("2004-02-29", "2026-03-01"), 22);
});

test("moreThanSixMonths uses calendar months, not days", () => {
  assert.equal(moreThanSixMonths("2026-01-15", "2026-07-14"), false); // 5m 30d
  assert.equal(moreThanSixMonths("2026-01-15", "2026-07-15"), false); // exactly 6m
  assert.equal(moreThanSixMonths("2026-01-15", "2026-07-16"), true);
  // Month end rollover
  assert.equal(moreThanSixMonths("2026-01-31", "2026-07-31"), false); // 6 months exactly
  assert.equal(moreThanSixMonths("2026-08-31", "2027-02-28"), false); // 6 months exactly on short Feb
  // The day after the clamped month end is past 6 months (was 3 March before the fix)
  assert.equal(moreThanSixMonths("2026-08-31", "2027-03-01"), true);
  // Leap year: 31 Aug 2027 reaches 6 months on 29 Feb 2028
  assert.equal(moreThanSixMonths("2027-08-31", "2028-02-29"), false);
  assert.equal(moreThanSixMonths("2027-08-31", "2028-03-01"), true);
});

test("selectDated picks the latest entry on or before the date", () => {
  const entries = [
    { effectiveFrom: "2026-07-01" as const, variation: "A", value: "old" },
    { effectiveFrom: "2026-12-01" as const, variation: "B", value: "new" },
    { effectiveFrom: "2027-07-01" as const, variation: "C", value: "newer" },
  ];
  assert.equal(selectDated(entries, "2026-06-30")?.value, undefined);
  assert.equal(selectDated(entries, "2026-07-01")?.value, "old");
  assert.equal(selectDated(entries, "2026-11-30")?.value, "old");
  assert.equal(selectDated(entries, "2026-12-01")?.value, "new");
  assert.equal(selectDated(entries, "2026-12-02")?.value, "new");
  assert.equal(selectDated(entries, "2027-07-01")?.value, "newer");
  assert.equal(selectDated(entries, "2028-01-01")?.value, "newer");
});

// Consistency between awards

test("Retail L1 and Fast Food L1 adult rates match", () => {
  const r = callAdult("MA000004", "L1", "fullTime");
  const f = callAdult("MA000003", "L1", "fullTime");
  assert.equal(r.hourlyCents, f.hourlyCents);
});

test("Retail L4 and Fast Food L2 adult rates match (both standard rates)", () => {
  const r = callAdult("MA000004", "L4", "fullTime");
  const f = callAdult("MA000003", "L2", "fullTime");
  assert.equal(r.hourlyCents, f.hourlyCents);
  assert.equal(r.hourlyCents, 2945);
});

// Keep a cheap end to end count, so any removed test is caught by eye
test("phase count is 6 per award, every one on 1 July or 1 December", () => {
  for (const award of [RETAIL_AWARD, FAST_FOOD_AWARD]) {
    assert.equal(award.junior.phases.length, 6, `${award.code} phases`);
    for (const phase of award.junior.phases) {
      assert.ok(
        phase.effectiveFrom.endsWith("-07-01") || phase.effectiveFrom.endsWith("-12-01"),
        `${award.code} phase ${phase.effectiveFrom}`,
      );
    }
  }
});

test("JUL 2027 phase differs from DEC 2026 phase in at least one row", () => {
  for (const award of [RETAIL_AWARD, FAST_FOOD_AWARD]) {
    const dec = award.junior.phases.find(p => p.effectiveFrom === DEC_2026)!.value;
    const jul = award.junior.phases.find(p => p.effectiveFrom === JUL_2027)!.value;
    const anyDifferent = dec.some(d => {
      const match = jul.find(j => j.age === d.age && j.service === d.service)!;
      return match.percent !== d.percent;
    });
    assert.ok(anyDifferent, `${award.code}: no change between Dec 2026 and Jul 2027 phases`);
  }
});

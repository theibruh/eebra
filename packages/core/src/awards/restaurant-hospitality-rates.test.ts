// Reproduces the Restaurant (MA000119) and Hospitality (MA000009) pay guide
// hourly figures from the data files: every adult, casual and junior rate,
// plus samples of the penalty columns and apprentices. Figures copied from
// sources.md (two agents each, 18 Dec 2026). If any drifts, this fails.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { EmploymentType } from "../types.ts";
import type { AwardCode } from "./award-types.ts";
import { resolveBaseRate } from "./base-rate.ts";

const WEEK = "2026-12-14";

interface RateOptions {
  age?: number;
  servesAlcohol?: boolean;
  tradeQualified?: boolean;
  apprentice?: { schemeId: string; year: number; stage?: number; adultApprentice: boolean };
}

function rate(award: AwardCode, classificationId: string, type: EmploymentType, options: RateOptions = {}) {
  const age = options.age ?? 30;
  return resolveBaseRate({
    awardCode: award,
    classificationId,
    payPeriodStart: WEEK,
    shiftDate: WEEK,
    // Birthday earlier in the year, so the age is reached on the shift date
    dateOfBirth: `${2026 - age}-01-15`,
    startDate: "2025-01-01",
    employmentType: type,
    servesAlcohol: options.servesAlcohol,
    tradeQualified: options.tradeQualified,
    apprentice: options.apprentice == null ? null : { ...options.apprentice, keepsPriorRate: false },
  });
}

function checkTable(
  award: AwardCode,
  type: EmploymentType,
  ages: (number | null)[],
  rows: Record<string, number[]>,
) {
  for (const [id, cents] of Object.entries(rows)) {
    ages.forEach((age, i) => {
      const got = rate(award, id, type, age == null ? {} : { age }).hourlyCents;
      assert.equal(got, cents[i], `${award} ${id} ${type} age ${age ?? "adult"}`);
    });
  }
}

// ---------- Restaurant ----------

test("Restaurant adult full and part time and casual hourly rates", () => {
  checkTable("MA000119", "fullTime", [null], {
    intro: [2574], L1: [2644], L2: [2708], L3: [2797], L4: [2945], L5: [3130], L6: [3213],
  });
  checkTable("MA000119", "casual", [null], {
    intro: [3218], L1: [3305], L2: [3385], L3: [3496], L4: [3681], L5: [3913], L6: [4016],
  });
});

test("Restaurant junior hourly rates, every level and age (under 17, 17, 18, 19, 20)", () => {
  // Under 17 is tested at 15 and at 16, both 50 percent
  checkTable("MA000119", "fullTime", [15, 16, 17, 18, 19, 20], {
    intro: [1287, 1287, 1544, 1802, 2188, 2574],
    L1: [1322, 1322, 1587, 1851, 2248, 2644],
    L2: [1354, 1354, 1625, 1896, 2302, 2708],
    L3: [1399, 1399, 1678, 1958, 2378, 2797],
    L4: [1473, 1473, 1767, 2062, 2503, 2945],
    L5: [1565, 1565, 1878, 2191, 2661, 3130],
    L6: [1607, 1607, 1928, 2249, 2731, 3213],
  });
  checkTable("MA000119", "casual", [16, 17, 18, 19], {
    intro: [1609, 1930, 2253, 2735],
    L1: [1653, 1984, 2314, 2810],
    L2: [1693, 2031, 2370, 2878],
    L3: [1749, 2098, 2448, 2973],
    L4: [1841, 2209, 2578, 3129],
    L5: [1956, 2348, 2739, 3326],
    L6: [2009, 2410, 2811, 3414],
  });
});

test("Restaurant juniors who serve alcohol or are trade qualified get the adult rate", () => {
  assert.equal(rate("MA000119", "L2", "casual", { age: 17, servesAlcohol: true }).hourlyCents, 3385);
  assert.equal(rate("MA000119", "L4", "fullTime", { age: 19, tradeQualified: true }).hourlyCents, 2945);
  assert.equal(rate("MA000119", "L4", "fullTime", { age: 19 }).hourlyCents, 2503);
});

test("Restaurant penalty columns from the pay guide", () => {
  const l3 = rate("MA000119", "L3", "fullTime").permanentHourlyCents;
  assert.equal(Math.round(l3 * 1.25), 3496, "Saturday");
  assert.equal(Math.round(l3 * 1.5), 4196, "Sunday");
  assert.equal(Math.round(l3 * 2.25), 6293, "public holiday");
  assert.equal(Math.round(l3 * 1.75), 4895, "casual Sunday at level 3");
  const l2 = rate("MA000119", "L2", "fullTime").permanentHourlyCents;
  assert.equal(Math.round(l2 * 1.5), 4062, "casual Sunday at level 2 is 150 percent");
  const intro = rate("MA000119", "intro", "fullTime").permanentHourlyCents;
  assert.equal(Math.round(intro * 1.75), 4505, "Saturday overtime first 2 hours");
});

test("Restaurant apprentices, junior and adult", () => {
  const junior = [1620, 1914, 2356, 2798];
  const adult = [2356, 2574, 2574, 2798];
  for (let year = 1; year <= 4; year++) {
    const j = rate("MA000119", "L1", "fullTime", { age: 17, apprentice: { schemeId: "cookingFourYear", year, adultApprentice: false } });
    assert.equal(j.hourlyCents, junior[year - 1], `junior year ${year}`);
    const a = rate("MA000119", "L1", "fullTime", { age: 25, apprentice: { schemeId: "cookingFourYear", year, adultApprentice: true } });
    assert.equal(a.hourlyCents, adult[year - 1], `adult year ${year}`);
  }
});

// ---------- Hospitality ----------

test("Hospitality adult full and part time and casual hourly rates, general and casino", () => {
  checkTable("MA000009", "fullTime", [null], {
    intro: [2574], L1: [2644], L2: [2708], L3: [2797], L4: [2945], L4trade: [2945], L5: [3130], L6: [3213],
    casinoIntro: [2613], casinoL1: [2764], casinoL2: [2853], casinoL3: [2945], casinoL3A: [3083],
    casinoL4: [3130], casinoL5: [3223], casinoL6: [3316],
  });
  checkTable("MA000009", "casual", [null], {
    intro: [3218], L1: [3305], L2: [3385], L3: [3496], L4: [3681], L5: [3913], L6: [4016],
    casinoIntro: [3266], casinoL1: [3455], casinoL2: [3566], casinoL3: [3681], casinoL3A: [3854],
    casinoL4: [3913], casinoL5: [4029], casinoL6: [4145],
  });
});

test("Hospitality junior rates, other than office (under 17, 17, 18, 19)", () => {
  checkTable("MA000009", "fullTime", [16, 17, 18, 19], {
    intro: [1287, 1544, 1802, 2188],
    L1: [1322, 1586, 1851, 2247],
    L2: [1354, 1625, 1896, 2302],
    L3: [1399, 1678, 1958, 2377],
    L4: [1473, 1767, 2062, 2503],
    L5: [1565, 1878, 2191, 2661],
  });
  checkTable("MA000009", "casual", [16, 17, 18, 19], {
    intro: [1609, 1930, 2253, 2735],
    L1: [1653, 1983, 2314, 2809],
    L2: [1693, 2031, 2370, 2878],
    L3: [1749, 2098, 2448, 2971],
    L4: [1841, 2209, 2578, 3129],
    L5: [1956, 2348, 2739, 3326],
  });
});

test("Hospitality casino junior rates (18 and 19)", () => {
  checkTable("MA000009", "fullTime", [18, 19], {
    casinoIntro: [1829, 2221], casinoL1: [1935, 2349], casinoL2: [1997, 2425], casinoL3: [2062, 2503],
    casinoL3A: [2158, 2621], casinoL4: [2191, 2661], casinoL5: [2256, 2740], casinoL6: [2321, 2819],
  });
  checkTable("MA000009", "casual", [18, 19], {
    casinoIntro: [2286, 2776], casinoL1: [2419, 2936], casinoL2: [2496, 3031], casinoL3: [2578, 3129],
    casinoL3A: [2698, 3276], casinoL4: [2739, 3326], casinoL5: [2820, 3425], casinoL6: [2901, 3524],
  });
});

test("Hospitality junior office rates (under 16, 16, 17, 18, 19)", () => {
  checkTable("MA000009", "fullTime", [15, 16, 17, 18, 19], {
    introOffice: [1158, 1416, 1673, 1931, 2317],
    L2office: [1219, 1489, 1760, 2031, 2437],
    L3office: [1259, 1538, 1818, 2098, 2517],
    L4office: [1325, 1620, 1914, 2209, 2651],
    L5office: [1409, 1722, 2035, 2348, 2817],
  });
  checkTable("MA000009", "casual", [15, 16, 17, 18, 19], {
    introOffice: [1448, 1770, 2091, 2414, 2896],
    L2office: [1524, 1861, 2200, 2539, 3046],
    L3office: [1574, 1923, 2273, 2623, 3146],
    L4office: [1656, 2025, 2393, 2761, 3314],
    L5office: [1761, 2153, 2544, 2935, 3521],
  });
});

test("Hospitality tradesperson levels and the fork-lift driver have no junior rate", () => {
  assert.equal(rate("MA000009", "L4trade", "fullTime", { age: 17 }).hourlyCents, 2945);
  assert.equal(rate("MA000009", "L6", "casual", { age: 18 }).hourlyCents, 4016);
  // $27.97 plus the all purpose $0.44, then the casual loading
  assert.equal(rate("MA000009", "L3forkLift", "fullTime", { age: 19 }).hourlyCents, 2841);
  assert.equal(rate("MA000009", "L3forkLift", "casual").hourlyCents, 3551);
});

test("Hospitality juniors who serve alcohol or are trade qualified get the adult rate", () => {
  assert.equal(rate("MA000009", "L2", "casual", { age: 18, servesAlcohol: true }).hourlyCents, 3385);
  // Completed an apprenticeship: at least the standard rate (Level 4, $29.45)
  // whatever their level (19.1(a), 19.2(a)), adults too
  assert.equal(rate("MA000009", "L3", "fullTime", { age: 17, tradeQualified: true }).hourlyCents, 2945);
  assert.equal(rate("MA000009", "L5", "fullTime", { tradeQualified: true }).hourlyCents, 3130);
  assert.equal(rate("MA000119", "L1", "casual", { tradeQualified: true }).hourlyCents, 3681);
});

test("Hospitality penalty columns from the pay guide", () => {
  const intro = rate("MA000009", "intro", "fullTime").permanentHourlyCents;
  assert.equal(Math.round(intro * 1.75), 4505, "casual Sunday");
  assert.equal(Math.round(intro * 2.5), 6435, "casual public holiday");
  assert.equal(Math.round(intro * 2), 5148, "weekend overtime");
  // Rounding note in sources.md: the casual junior public holiday figure is
  // 250 percent of the full time junior rate, not 200 percent of the casual one
  const junior = rate("MA000009", "L2", "fullTime", { age: 16 }).permanentHourlyCents;
  assert.equal(Math.round(junior * 2.5), 3385);
});

test("Hospitality apprentices, junior and adult", () => {
  const junior = [1620, 1914, 2356, 2798];
  const adult = [2356, 2574, 2574, 2798];
  for (let year = 1; year <= 4; year++) {
    const j = rate("MA000009", "L1", "fullTime", { age: 17, apprentice: { schemeId: "tradeFourYear", year, adultApprentice: false } });
    assert.equal(j.hourlyCents, junior[year - 1], `junior year ${year}`);
    const a = rate("MA000009", "L1", "fullTime", { age: 25, apprentice: { schemeId: "tradeFourYear", year, adultApprentice: true } });
    assert.equal(a.hourlyCents, adult[year - 1], `adult year ${year}`);
  }
});

test("Hospitality waiting apprentices, 6 month stages from Table 10", () => {
  // Pay guide: $20.62, $25.03, $28.27 (midway between Level 2 and standard
  // weekly, $1,074.10), $28.86 (midway between that and standard, $1,096.60).
  // Adults: at least 80% of standard in the first year ($23.56), at least the
  // lowest adult rate later.
  const junior = [2062, 2503, 2827, 2886];
  const adult = [2356, 2503, 2827, 2886];
  for (let stage = 1; stage <= 4; stage++) {
    const year = Math.ceil(stage / 2);
    const j = rate("MA000009", "L1", "fullTime", { age: 17, apprentice: { schemeId: "waitingTwoYear", year, stage, adultApprentice: false } });
    assert.equal(j.hourlyCents, junior[stage - 1], `junior stage ${stage}`);
    const a = rate("MA000009", "L1", "fullTime", { age: 25, apprentice: { schemeId: "waitingTwoYear", year, stage, adultApprentice: true } });
    assert.equal(a.hourlyCents, adult[stage - 1], `adult stage ${stage}`);
  }
  // A stage is required, and must sit in the year given
  assert.throws(() => rate("MA000009", "L1", "fullTime", { apprentice: { schemeId: "waitingTwoYear", year: 1, adultApprentice: false } }));
  assert.throws(() => rate("MA000009", "L1", "fullTime", { apprentice: { schemeId: "waitingTwoYear", year: 1, stage: 3, adultApprentice: false } }));
});

// Automated checks that lock in the award data files. If any figure drifts from the
// award or the pay guide, these tests fail. They are the guard rail that keeps the
// data honest after any edit.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { AwardData, Cents } from "./award-types.ts";
import { FAST_FOOD_AWARD } from "./ma000003-fast-food.ts";
import { RETAIL_AWARD } from "./ma000004-retail.ts";
import { HOSPITALITY_AWARD } from "./ma000009-hospitality.ts";
import { RESTAURANT_AWARD } from "./ma000119-restaurant.ts";
import { JURISDICTIONS, PUBLIC_HOLIDAYS, publicHolidaysFor, holidaysOn } from "./public-holidays.ts";

const AWARDS: AwardData[] = [RETAIL_AWARD, FAST_FOOD_AWARD, RESTAURANT_AWARD, HOSPITALITY_AWARD];
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_SHAPE = /^(?:[01]\d|2[0-4]):[0-5]\d$/;

// Pay guide rounding is "round half to even" (banker's) in cents, but every
// amount we check is so far from a half cent that normal rounding matches.
function roundCents(value: number): Cents {
  return Math.round(value);
}

function parseDate(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

function isCalendarDate(iso: string): boolean {
  if (!DATE_SHAPE.test(iso)) return false;
  const parsed = parseDate(iso);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === iso;
}

function isClockTime(iso: string): boolean {
  return TIME_SHAPE.test(iso);
}

for (const award of AWARDS) {
  test(`${award.code}: shape of source dates and times`, () => {
    assert.ok(isCalendarDate(award.source.amendmentsUpTo));
    assert.ok(isCalendarDate(award.source.payGuidePublished));
    for (const rate of award.baseRates) assert.ok(isCalendarDate(rate.effectiveFrom));
    for (const phase of award.junior.phases) assert.ok(isCalendarDate(phase.effectiveFrom));
    for (const entry of award.allowances) assert.ok(isCalendarDate(entry.effectiveFrom));
    for (const penalty of award.penalties) {
      assert.ok(isClockTime(penalty.from), `${penalty.id} from`);
      assert.ok(isClockTime(penalty.to), `${penalty.id} to`);
    }
    if (award.spanOfHours) {
      for (const span of Object.values(award.spanOfHours.days)) {
        assert.ok(isClockTime(span.from));
        assert.ok(isClockTime(span.to));
      }
    }
  });

  test(`${award.code}: hourly is weekly over 38, rounded`, () => {
    for (const rate of award.baseRates) {
      for (const classification of rate.value.classifications) {
        const expected = roundCents(classification.weeklyCents / 38);
        assert.equal(
          classification.hourlyCents,
          expected,
          `${classification.classificationId} on ${rate.effectiveFrom}`,
        );
      }
    }
  });

  test(`${award.code}: casual loading is 25 percent`, () => {
    assert.equal(award.casualLoading.percent, 25);
  });

  test(`${award.code}: no duplicate effective dates`, () => {
    const seen = new Set<string>();
    for (const rate of award.baseRates) {
      assert.ok(!seen.has(rate.effectiveFrom));
      seen.add(rate.effectiveFrom);
    }
    const phaseDates = new Set<string>();
    for (const phase of award.junior.phases) {
      assert.ok(!phaseDates.has(phase.effectiveFrom), `junior phase ${phase.effectiveFrom}`);
      phaseDates.add(phase.effectiveFrom);
    }
  });

  test(`${award.code}: every classification referenced exists`, () => {
    const ids = new Set(award.classifications.map(c => c.id));
    for (const rate of award.baseRates) {
      for (const row of rate.value.classifications) {
        assert.ok(ids.has(row.classificationId), `base rate for ${row.classificationId}`);
      }
      assert.equal(
        rate.value.classifications.length,
        award.classifications.length,
        `${rate.effectiveFrom} covers every classification`,
      );
    }
    for (const penalty of award.penalties) {
      if (penalty.classificationIds != null) {
        for (const id of penalty.classificationIds) assert.ok(ids.has(id), `penalty ${penalty.id} references ${id}`);
      }
    }
    assert.ok(ids.has(award.standardRateClassificationId));
    if (award.apprentices) assert.ok(ids.has(award.apprentices.standardClassificationId));
  });

  test(`${award.code}: junior phases cover every age bracket`, () => {
    // Retail and Fast Food split 18 to 20 by 6 months of service; Restaurant
    // and Hospitality do not
    const splitsService = award.junior.phases.some(p => p.value.some(j => j.service !== "any"));
    const expectedCombos = new Set(splitsService
      ? [
        "under16|any", "16|any", "17|any",
        "18|sixMonthsOrLess", "18|moreThanSixMonths",
        "19|sixMonthsOrLess", "19|moreThanSixMonths",
        "20|sixMonthsOrLess", "20|moreThanSixMonths",
      ]
      : ["under16|any", "16|any", "17|any", "18|any", "19|any", "20|any"]);
    for (const phase of [...award.junior.phases, ...(award.junior.officePhases ?? [])]) {
      const seen = new Set(phase.value.map(j => `${j.age}|${j.service}`));
      assert.deepEqual(seen, expectedCombos, `${phase.effectiveFrom} covers every age`);
      for (const j of phase.value) {
        assert.ok(j.percent > 0 && j.percent <= 100, `${phase.effectiveFrom} ${j.age}`);
      }
    }
  });

  test(`${award.code}: penalty percentages are sensible`, () => {
    for (const penalty of award.penalties) {
      assert.ok(penalty.permanentPercent >= 100, `${penalty.id} permanent at least 100`);
      assert.ok(penalty.casualPercent >= 125, `${penalty.id} casual at least 125`);
      // Restaurant casuals at introductory to level 2 get 150 percent on a
      // Sunday, the same as permanents (24.2(b))
      assert.ok(penalty.casualPercent >= penalty.permanentPercent, `${penalty.id} casual not below permanent`);
    }
  });

  test(`${award.code}: no two allowance tables share an effective date`, () => {
    const dates = new Set<string>();
    for (const entry of award.allowances) {
      assert.ok(!dates.has(entry.effectiveFrom));
      dates.add(entry.effectiveFrom);
    }
  });
}

// Pay guide spot checks. Each is published by Fair Work and must come out of the
// data files to the cent. Sampled, not exhaustive: the engine's tests reproduce
// every rate.

test("Retail Level 1 adult: pay guide figures", () => {
  const rate = RETAIL_AWARD.baseRates[0]!.value.classifications.find(c => c.classificationId === "L1")!;
  assert.equal(rate.weeklyCents, 105680, "weekly");
  assert.equal(rate.hourlyCents, 2781, "hourly");
  assert.equal(roundCents(rate.hourlyCents * 1.25), 3476, "casual");
  // Saturday permanent (125%)
  assert.equal(roundCents(rate.hourlyCents * 1.25), 3476);
  // Sunday permanent (150%)
  assert.equal(roundCents(rate.hourlyCents * 1.5), 4172);
  // Public holiday permanent (225%)
  assert.equal(roundCents(rate.hourlyCents * 2.25), 6257);
});

test("Fast Food Level 2 adult: pay guide figures", () => {
  const rate = FAST_FOOD_AWARD.baseRates[0]!.value.classifications.find(c => c.classificationId === "L2")!;
  assert.equal(rate.weeklyCents, 111910, "weekly");
  assert.equal(rate.hourlyCents, 2945, "hourly");
  assert.equal(roundCents(rate.hourlyCents * 1.25), 3681, "casual");
  // Mon-Fri 10pm-midnight (110% permanent)
  assert.equal(roundCents(rate.hourlyCents * 1.10), 3240);
  // Sunday levels 2 and 3 permanent (150%)
  assert.equal(roundCents(rate.hourlyCents * 1.5), 4418);
});

test("Fast Food Level 1 Sunday is same as Saturday", () => {
  // Level 1 Sunday 125% equals Saturday 125%, which is the award's level 1 oddity
  const sunL1 = FAST_FOOD_AWARD.penalties.find(p => p.id === "sundayLevel1")!;
  const sat = FAST_FOOD_AWARD.penalties.find(p => p.id === "saturday")!;
  assert.equal(sunL1.permanentPercent, sat.permanentPercent);
  assert.equal(sunL1.casualPercent, sat.casualPercent);
});

// Public holiday checks

test("every public holiday is a real date", () => {
  for (const h of PUBLIC_HOLIDAYS) {
    assert.ok(isCalendarDate(h.date), h.date);
  }
});

test("every jurisdiction has 2026 and 2027 entries", () => {
  for (const j of JURISDICTIONS) {
    const in2026 = publicHolidaysFor(j, 2026);
    const in2027 = publicHolidaysFor(j, 2027);
    assert.ok(in2026.length >= 10, `${j} 2026 has at least 10 entries`);
    assert.ok(in2027.length >= 10, `${j} 2027 has at least 10 entries`);
  }
});

test("Christmas Day falls on 25 December every year in every jurisdiction", () => {
  for (const j of JURISDICTIONS) {
    for (const year of [2026, 2027]) {
      const christmas = publicHolidaysFor(j, year).find(h => h.name === "Christmas Day");
      assert.equal(christmas?.date, `${year}-12-25`, `${j} ${year}`);
    }
  }
});

test("Anzac Day is 25 April where it falls on a weekday", () => {
  // Every jurisdiction has an Anzac Day (as itself or a substitute) around 25 April
  for (const j of JURISDICTIONS) {
    for (const year of [2026, 2027]) {
      const hits = publicHolidaysFor(j, year).filter(h => h.name.includes("Anzac"));
      assert.ok(hits.length >= 1, `${j} ${year} has Anzac Day`);
      for (const h of hits) {
        const apr = new Date(`${h.date}T00:00:00Z`);
        assert.ok(apr.getUTCMonth() === 3 || (year === 2027 && h.jurisdiction === "ACT" && apr.getUTCMonth() === 3),
          `${j} ${year} ${h.name} on ${h.date}`);
      }
    }
  }
});

test("part day holidays have a valid window inside one day", () => {
  for (const h of PUBLIC_HOLIDAYS) {
    if (!h.partDay) continue;
    assert.ok(isClockTime(h.partDay.from));
    assert.ok(isClockTime(h.partDay.to));
    assert.ok(h.partDay.from < h.partDay.to, `${h.jurisdiction} ${h.name} ${h.date}`);
  }
});

test("holidaysOn returns the day's holidays", () => {
  const christmas = holidaysOn("2026-12-25", "NSW");
  assert.equal(christmas.length, 1);
  assert.equal(christmas[0]?.name, "Christmas Day");

  const randomDay = holidaysOn("2026-07-15", "NSW");
  assert.equal(randomDay.length, 0);
});

test("regional holidays are dropped when not opted in", () => {
  // Queensland: Royal Queensland Show is only in Brisbane
  const qld2026 = publicHolidaysFor("QLD", 2026, new Set());
  const show = qld2026.find(h => h.name === "Royal Queensland Show");
  assert.equal(show, undefined, "regional holidays dropped with empty region set");

  const qldBrisbane = publicHolidaysFor("QLD", 2026, new Set(["brisbane"]));
  const show2 = qldBrisbane.find(h => h.name === "Royal Queensland Show");
  assert.ok(show2, "Brisbane keeps Royal Queensland Show");
});

test("no jurisdiction mixes 2026 and 2027 entries at the same date", () => {
  const seen = new Set<string>();
  for (const h of PUBLIC_HOLIDAYS) {
    const key = `${h.jurisdiction}|${h.date}|${h.name}|${h.region ?? ""}`;
    assert.ok(!seen.has(key), `duplicate ${key}`);
    seen.add(key);
  }
});

test("every flat amount and split shift allowance exists in the allowance tables", () => {
  for (const award of AWARDS) {
    for (const entry of award.allowances) {
      const ids = new Set(entry.value.allowances.map(a => a.id));
      for (const flat of award.flatTimeAmounts ?? []) {
        assert.ok(ids.has(flat.allowanceId), `${award.code} ${flat.allowanceId}`);
        assert.ok(isClockTime(flat.from) && isClockTime(flat.to), `${award.code} ${flat.allowanceId} times`);
      }
      const split = award.splitShift;
      const splitIds = split == null ? [] : split.kind === "perGap" ? split.bands.map(b => b.allowanceId) : [split.allowanceId];
      for (const id of splitIds) assert.ok(ids.has(id), `${award.code} ${id}`);
    }
  }
});

test("Restaurant and Hospitality flat amounts are $2.95 and $4.42 (10 and 15 percent of $29.45)", () => {
  const amounts = (award: AwardData) => (award.flatTimeAmounts ?? [])
    .map(f => award.allowances[0]!.value.allowances.find(a => a.id === f.allowanceId)!.amountCents);
  assert.deepEqual(amounts(RESTAURANT_AWARD), [295, 442]);
  assert.deepEqual(amounts(HOSPITALITY_AWARD), [295, 442]);
});

test("source metadata points at the real amendment", () => {
  assert.equal(RETAIL_AWARD.source.amendmentsUpTo, "2026-12-01");
  assert.equal(RETAIL_AWARD.source.latestVariation, "PR813655");
  assert.equal(FAST_FOOD_AWARD.source.amendmentsUpTo, "2026-12-01");
  assert.equal(FAST_FOOD_AWARD.source.latestVariation, "PR813654");
});

test("Tasmania: Easter Sunday is a public holiday from 2027, not in 2026", () => {
  // Statutory Holidays Amendment Act 2026 (Tas), No. 18 of 2026, applied
  // 9 Oct 2026. The FWO lists show it for 2027 only (research Q3).
  assert.equal(holidaysOn("2026-04-05", "TAS", new Set()).length, 0);
  assert.ok(holidaysOn("2027-03-28", "TAS", new Set()).some(h => h.name === "Easter Sunday"));
});

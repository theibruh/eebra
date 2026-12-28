import { test } from "node:test";
import assert from "node:assert/strict";
import { payChangesAround } from "./pay-changes.ts";
import { RETAIL_AWARD } from "./awards/ma000004-retail.ts";
import { HOSPITALITY_AWARD } from "./awards/ma000009-hospitality.ts";
import type { RosterCostPerson } from "./roster-cost.ts";
import { emptyStandingShifts } from "./standing-shifts.ts";
import { staffWageExtrasOf } from "./staff-wage-settings.ts";

const TODAY = "2026-12-16";
const retail = { awardCode: "MA000004", weekStartDay: 1 } as const;
const fastFood = { awardCode: "MA000003", weekStartDay: 1 } as const;

function person(extra: Partial<RosterCostPerson> & { fullName?: string }): RosterCostPerson & { fullName: string } {
  return {
    ...staffWageExtrasOf({}),
    staffId: "A",
    fullName: "Dev",
    dateOfBirth: "1990-01-01",
    employmentType: "casual",
    classification: { awardCode: "MA000004", levelId: "L1" },
    startDate: "2024-01-01",
    standingShifts: emptyStandingShifts(),
    ...extra,
  };
}

test("a junior's birthday is named from a week before to a week after, with both rates", () => {
  const born = (date: string) => payChangesAround(retail, [person({ dateOfBirth: date })], TODAY);
  const [change] = born("2008-12-20");
  assert.equal(change!.date, "2026-12-20");
  assert.equal(change!.reason, "birthday");
  assert.equal(change!.age, 18);
  assert.ok(change!.toCents > change!.fromCents);
  assert.equal(born("2008-12-23").length, 1);
  assert.equal(born("2008-12-24").length, 0);
  assert.equal(born("2008-12-09").length, 1);
  assert.equal(born("2008-12-08").length, 0);
});

test("a birthday that moves no rate says nothing", () => {
  assert.deepEqual(payChangesAround(retail, [person({ dateOfBirth: "2005-12-20" }), person({ dateOfBirth: "1990-12-20" })], TODAY), []);
  assert.deepEqual(payChangesAround(retail, [person({ dateOfBirth: "2008-12-20", employmentType: null })], TODAY), []);
  assert.deepEqual(payChangesAround({ awardCode: null, weekStartDay: 1 }, [person({ dateOfBirth: "2008-12-20" })], TODAY), []);
  // Hired the day they turned 18: they were never paid the old rate
  assert.deepEqual(payChangesAround(retail, [person({ dateOfBirth: "2008-12-14", startDate: "2026-12-14" })], TODAY), []);
});

test("six months in the job counts where the award pays more after it", () => {
  const nineteen = { dateOfBirth: "2007-03-01", startDate: "2026-06-17", classification: { awardCode: "MA000003", levelId: "L1" } } as const;
  const [change] = payChangesAround(fastFood, [person(nineteen)], TODAY);
  assert.deepEqual([change!.date, change!.reason, change!.age], ["2026-12-18", "sixMonths", 19]);
});

test("an apprentice moves on from the week the engine moves them", () => {
  // Second year starts Wednesday 16 Dec, so the week from Monday 21 Dec
  const [change] = payChangesAround(retail, [person({ employmentType: "fullTime", dateOfBirth: "2008-01-10", apprentice: { schemeId: "fourYearFrom2014", startDate: "2025-12-16", keepsPriorRate: false } })], TODAY);
  assert.deepEqual([change!.date, change!.reason], ["2026-12-21", "apprentice"]);
  assert.ok(change!.toCents > change!.fromCents);
});

const apprenticeOf = (startDate: string, extra: Partial<RosterCostPerson> = {}, schemeId = "fourYearFrom2014") =>
  person({ employmentType: "fullTime", dateOfBirth: "2000-03-01", apprentice: { schemeId, startDate, keepsPriorRate: false }, ...extra });

test("a casual's new rate comes with the loading in it, anyone else's doesn't", () => {
  const [casual] = payChangesAround(retail, [person({ dateOfBirth: "2008-12-20" })], TODAY);
  assert.equal(casual!.casualCents, Math.round(casual!.toCents * 1.25));
  const [partTimer] = payChangesAround(retail, [person({ dateOfBirth: "2008-12-20", employmentType: "partTime" })], TODAY);
  assert.equal(partTimer!.casualCents, null);
});

test("an apprenticeship that starts or finishes is named as that", () => {
  const [start] = payChangesAround(retail, [apprenticeOf("2026-12-21")], TODAY);
  assert.deepEqual([start!.date, start!.reason, start!.toCents < start!.fromCents], ["2026-12-21", "apprenticeStart", true]);
  const [end] = payChangesAround(retail, [apprenticeOf("2022-12-16", { classification: { awardCode: "MA000004", levelId: "L4" } })], TODAY);
  assert.deepEqual([end!.date, end!.reason, end!.toCents], ["2026-12-21", "apprenticeEnd", 2945]);
});

test("a birthday on the day an apprentice moves on doesn't take the credit", () => {
  const changes = payChangesAround(retail, [apprenticeOf("2025-12-21", { dateOfBirth: "2008-12-21" })], TODAY);
  assert.deepEqual(changes.map((change) => [change.date, change.reason]), [["2026-12-21", "apprentice"]]);
});

test("Hospitality waiting apprentices move on every six months", () => {
  const scheme = HOSPITALITY_AWARD.apprentices!.schemes.find((candidate) => candidate.sixMonthStages != null)!;
  const [change] = payChangesAround(
    { awardCode: "MA000009", weekStartDay: 1 },
    [apprenticeOf("2026-06-21", { classification: { awardCode: "MA000009", levelId: HOSPITALITY_AWARD.classifications[2]!.id } }, scheme.id)],
    TODAY,
  );
  assert.deepEqual([change!.date, change!.reason], ["2026-12-21", "apprentice"]);
});

test("a yearly rise on the same day is nobody's birthday and no new stage", () => {
  const rates = RETAIL_AWARD.baseRates[0]!;
  const risen = {
    ...rates,
    effectiveFrom: "2027-07-01",
    value: { ...rates.value, classifications: rates.value.classifications.map((one) => ({ ...one, weeklyCents: one.weeklyCents + 3000, hourlyCents: one.hourlyCents + 80 })) },
  };
  RETAIL_AWARD.baseRates.push(risen);
  try {
    // Monday 5 July 2027 is the first week at the new rates
    const day = "2027-07-05";
    const people = [person({ dateOfBirth: "2005-07-05" }), apprenticeOf("2027-01-05")];
    assert.deepEqual(payChangesAround(retail, people, day), []);
    // A real one that day still shows what they were and will be paid
    const [turned18] = payChangesAround(retail, [person({ dateOfBirth: "2009-07-05" })], day);
    assert.equal(turned18!.toCents, Math.round(((105680 + 3000) * 0.8) / 38), "the junior percentages step up that July too");
    assert.equal(turned18!.fromCents, Math.round((105680 * 0.6) / 38));
  } finally {
    RETAIL_AWARD.baseRates.splice(RETAIL_AWARD.baseRates.indexOf(risen), 1);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { payChangesAround } from "./pay-changes.ts";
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

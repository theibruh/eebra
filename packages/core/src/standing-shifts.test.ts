import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyStandingShifts, fillCellKey, normalizeStandingShifts, planStandingFill, type StandingFillInput } from "./standing-shifts.ts";
import type { DayOpeningHours, OpeningHours } from "./types.ts";
import { weekDates } from "./roster-week.ts";

// Monday 21 Dec 2026 to Sunday 27 Dec
const WEEK = weekDates("2026-12-21");
const nineToFive: DayOpeningHours = { open: "09:00", close: "17:00", minStaff: 1 };
const closedSunday: OpeningHours = {
  "1": nineToFive, "2": nineToFive, "3": nineToFive, "4": nineToFive, "5": nineToFive, "6": nineToFive, "7": null,
};

function input(overrides: Partial<StandingFillInput> = {}): StandingFillInput {
  return {
    days: WEEK,
    today: "2026-12-16",
    openingHours: closedSunday,
    staff: [{ staffId: "A", standingShifts: { "1": "OPEN", "2": null, "3": "OPEN", "4": null, "5": "MID", "6": null, "7": null } }],
    templateIds: new Set(["OPEN", "MID"]),
    filledCells: new Set(),
    ...overrides,
  };
}

test("fills each standing day of a future week", () => {
  const plan = planStandingFill(input());
  assert.deepEqual(plan.add, [
    { date: "2026-12-21", staffId: "A", templateId: "OPEN" },
    { date: "2026-12-23", staffId: "A", templateId: "OPEN" },
    { date: "2026-12-25", staffId: "A", templateId: "MID" },
  ]);
  assert.deepEqual(plan.skipped, []);
});

test("never replaces a shift already on the roster", () => {
  const plan = planStandingFill(input({ filledCells: new Set([fillCellKey("2026-12-23", "A")]) }));
  assert.equal(plan.add.length, 2);
  assert.deepEqual(plan.skipped, [{ date: "2026-12-23", staffId: "A", templateId: "OPEN", reason: "filled" }]);
});

test("skips days before today", () => {
  const plan = planStandingFill(input({ today: "2026-12-23" }));
  assert.deepEqual(plan.skipped.map((item) => [item.date, item.reason]), [["2026-12-21", "past"]]);
  assert.deepEqual(plan.add.map((item) => item.date), ["2026-12-23", "2026-12-25"]);
});

test("skips closed days, and treats every day as open when hours are not set", () => {
  const sunday = { staffId: "B", standingShifts: { ...emptyStandingShifts(), "7": "OPEN" } };
  const closed = planStandingFill(input({ staff: [sunday] }));
  assert.deepEqual(closed.skipped.map((item) => item.reason), ["closed"]);
  const noHours = planStandingFill(input({ staff: [sunday], openingHours: null }));
  assert.deepEqual(noHours.add, [{ date: "2026-12-27", staffId: "B", templateId: "OPEN" }]);
});

test("skips a standing shift whose template was deleted", () => {
  const plan = planStandingFill(input({ templateIds: new Set(["OPEN"]) }));
  assert.deepEqual(plan.skipped, [{ date: "2026-12-25", staffId: "A", templateId: "MID", reason: "templateRemoved" }]);
});

test("people with no standing shifts add nothing", () => {
  const plan = planStandingFill(input({ staff: [{ staffId: "C", standingShifts: undefined }] }));
  assert.deepEqual(plan, { add: [], skipped: [] });
});

test("normalize fills in missing days as null", () => {
  assert.deepEqual(normalizeStandingShifts({ "3": "OPEN" }), {
    "1": null, "2": null, "3": "OPEN", "4": null, "5": null, "6": null, "7": null,
  });
  assert.deepEqual(normalizeStandingShifts(null)["1"], null);
});

test("skips a standing shift on the person's rostered day off", () => {
  // Every 2 weeks on a Friday, starting 11 Dec, so Friday 25 Dec is one
  const standingShifts = { "1": "OPEN", "2": null, "3": "OPEN", "4": null, "5": "MID", "6": null, "7": null } as const;
  const plan = planStandingFill(input({ staff: [{ staffId: "A", standingShifts, dayOffPattern: { everyWeeks: 2, firstDate: "2026-12-11" } }] }));
  assert.deepEqual(plan.add.map((planned) => planned.date), ["2026-12-21", "2026-12-23"]);
  assert.deepEqual(plan.skipped, [{ date: "2026-12-25", staffId: "A", templateId: "MID", reason: "dayOff" }]);
});

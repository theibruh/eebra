import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyStandingShifts,
  fillCellKey,
  normalizeStandingShifts,
  planStandingFill,
  standingAvailabilityNotes,
  standingShiftFitsPattern,
  type StandingFillInput,
  type StandingTemplateTimes,
} from "./standing-shifts.ts";
import type { AvailabilityPattern, WeekAvailability } from "./staff-availability.ts";
import type { TimeOffItem } from "./staff-requests.ts";
import type { DayOpeningHours, OpeningHours } from "./types.ts";
import { weekDates } from "./roster-week.ts";

// Monday 21 Dec 2026 to Sunday 27 Dec
const WEEK = weekDates("2026-12-21");
const nineToFive: DayOpeningHours = { open: "09:00", close: "17:00", minStaff: 1 };
const closedSunday: OpeningHours = {
  "1": nineToFive, "2": nineToFive, "3": nineToFive, "4": nineToFive, "5": nineToFive, "6": nineToFive, "7": null,
};

const TEMPLATES: ReadonlyMap<string, StandingTemplateTimes> = new Map([
  ["OPEN", { startTime: "07:00", endTime: "15:00" }],
  ["MID", { startTime: "11:00", endTime: "19:00" }],
]);

function input(overrides: Partial<StandingFillInput> = {}): StandingFillInput {
  return {
    days: WEEK,
    today: "2026-12-16",
    openingHours: closedSunday,
    staff: [{ staffId: "A", standingShifts: { "1": "OPEN", "2": null, "3": "OPEN", "4": null, "5": "MID", "6": null, "7": null } }],
    templates: TEMPLATES,
    timeOff: [],
    availability: [],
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
  const plan = planStandingFill(input({ templates: new Map([["OPEN", { startTime: "07:00", endTime: "15:00" }]]) }));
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

// Any time Monday to Friday, mornings only on Wednesday, not available on weekends
const ANY = { from: "00:00", to: "24:00" };
const WEEKDAYS_ONLY: WeekAvailability = { "1": ANY, "2": ANY, "3": { from: "06:00", to: "12:00" }, "4": ANY, "5": ANY, "6": null, "7": null };

function leave(overrides: Partial<TimeOffItem> = {}): TimeOffItem {
  return {
    requestId: "R1",
    staffId: "A",
    kind: "annualLeave",
    startDate: "2026-12-23",
    endDate: "2026-12-23",
    status: "approved",
    shortNotice: false,
    ...overrides,
  };
}

test("skips a day covered by approved time off, but fills while a request still waits", () => {
  const approved = planStandingFill(input({ timeOff: [leave()] }));
  assert.deepEqual(approved.skipped, [{ date: "2026-12-23", staffId: "A", templateId: "OPEN", reason: "timeOff" }]);
  assert.equal(approved.add.length, 2);
  const waiting = planStandingFill(input({ timeOff: [leave({ status: "pending" })] }));
  assert.equal(waiting.add.length, 3, "a request still waiting does not stop the fill");
  for (const status of ["rejected", "cancelled"] as const) {
    assert.equal(planStandingFill(input({ timeOff: [leave({ status })] })).add.length, 3, status);
  }
});

test("time off for someone else, or leave covering part of the week, only skips the days it covers", () => {
  const other = planStandingFill(input({ timeOff: [leave({ staffId: "B" })] }));
  assert.equal(other.add.length, 3);
  // Leave from the Thursday before to Wednesday: Monday and Wednesday skipped, Friday filled
  const span = planStandingFill(input({ timeOff: [leave({ startDate: "2026-12-17", endDate: "2026-12-23" })] }));
  assert.deepEqual(span.skipped.map((item) => [item.date, item.reason]), [["2026-12-21", "timeOff"], ["2026-12-23", "timeOff"]]);
  assert.deepEqual(span.add.map((item) => item.date), ["2026-12-25"]);
});

test("a filled cell on a leave day is reported as filled, a past day as past", () => {
  const plan = planStandingFill(
    input({ today: "2026-12-22", timeOff: [leave({ startDate: "2026-12-21", endDate: "2026-12-23" })], filledCells: new Set([fillCellKey("2026-12-23", "A")]) }),
  );
  assert.deepEqual(plan.skipped.map((item) => [item.date, item.reason]), [["2026-12-21", "past"], ["2026-12-23", "filled"]]);
});

test("skips a shift outside approved availability, and fills when nothing is on record", () => {
  const pattern: AvailabilityPattern = { staffId: "A", effectiveFrom: "2026-01-01", days: WEEKDAYS_ONLY };
  const plan = planStandingFill(input({ availability: [pattern] }));
  // Wednesday OPEN runs 7am to 3pm, but Wednesday availability ends at midday
  assert.deepEqual(plan.skipped, [{ date: "2026-12-23", staffId: "A", templateId: "OPEN", reason: "outsideAvailability" }]);
  assert.equal(plan.add.length, 2);
  assert.equal(planStandingFill(input({ availability: [{ ...pattern, staffId: "B" }] })).add.length, 3, "someone else's availability");
});

test("availability that starts mid week only counts from its start date", () => {
  const anyTime: WeekAvailability = { "1": ANY, "2": ANY, "3": ANY, "4": ANY, "5": ANY, "6": ANY, "7": ANY };
  const notFriday: WeekAvailability = { ...anyTime, "5": null };
  const plan = planStandingFill(
    input({
      availability: [
        { staffId: "A", effectiveFrom: "2026-01-01", days: anyTime },
        { staffId: "A", effectiveFrom: "2026-12-24", days: notFriday },
      ],
    }),
  );
  assert.deepEqual(plan.skipped.map((item) => [item.date, item.reason]), [["2026-12-25", "outsideAvailability"]]);
});

test("an overnight standing shift checks the next morning too", () => {
  const late: ReadonlyMap<string, StandingTemplateTimes> = new Map([["LATE", { startTime: "20:00", endTime: "02:00" }]]);
  const staff = [{ staffId: "A", standingShifts: { ...emptyStandingShifts(), "1": "LATE" } }];
  const eveningsOnly: WeekAvailability = { "1": { from: "18:00", to: "24:00" }, "2": { from: "00:00", to: "01:00" }, "3": null, "4": null, "5": null, "6": null, "7": null };
  const short = planStandingFill(input({ staff, templates: late, availability: [{ staffId: "A", effectiveFrom: "2026-01-01", days: eveningsOnly }] }));
  assert.deepEqual(short.skipped.map((item) => item.reason), ["outsideAvailability"]);
  const longer = { ...eveningsOnly, "2": { from: "00:00", to: "03:00" } };
  const fits = planStandingFill(input({ staff, templates: late, availability: [{ staffId: "A", effectiveFrom: "2026-01-01", days: longer }] }));
  assert.equal(fits.add.length, 1);
});

test("a deleted template is reported as removed, never as outside availability", () => {
  const pattern: AvailabilityPattern = { staffId: "A", effectiveFrom: "2026-01-01", days: WEEKDAYS_ONLY };
  const plan = planStandingFill(input({ templates: new Map(), availability: [pattern] }));
  assert.ok(plan.skipped.every((item) => item.reason === "templateRemoved"));
});

test("standingShiftFitsPattern checks the weekday window and the morning after", () => {
  assert.equal(standingShiftFitsPattern(WEEKDAYS_ONLY, "3", { startTime: "06:00", endTime: "12:00" }), true);
  assert.equal(standingShiftFitsPattern(WEEKDAYS_ONLY, "3", { startTime: "06:00", endTime: "12:30" }), false);
  assert.equal(standingShiftFitsPattern(WEEKDAYS_ONLY, "6", { startTime: "09:00", endTime: "10:00" }), false);
  // Friday 10pm to midnight is inside, Friday 10pm to 1am spills into a Saturday they can't work
  assert.equal(standingShiftFitsPattern(WEEKDAYS_ONLY, "5", { startTime: "22:00", endTime: "00:00" }), true);
  assert.equal(standingShiftFitsPattern(WEEKDAYS_ONLY, "5", { startTime: "22:00", endTime: "01:00" }), false);
  // Sunday night into Monday wraps round to Monday's window
  const sundayNights: WeekAvailability = { ...WEEKDAYS_ONLY, "7": { from: "20:00", to: "24:00" } };
  assert.equal(standingShiftFitsPattern(sundayNights, "7", { startTime: "21:00", endTime: "02:00" }), true);
});

test("standing shift notes: in force today, a later change, severity by award and type", () => {
  const staff = [
    { staffId: "A", employmentType: "partTime" as const, standingShifts: { ...emptyStandingShifts(), "3": "OPEN", "6": "MID" } },
    { staffId: "B", employmentType: "casual" as const, standingShifts: { ...emptyStandingShifts(), "6": "OPEN" } },
    { staffId: "C", employmentType: "partTime" as const, standingShifts: { ...emptyStandingShifts(), "6": "OPEN" } },
  ];
  const anyTime: WeekAvailability = { "1": ANY, "2": ANY, "3": ANY, "4": ANY, "5": ANY, "6": ANY, "7": ANY };
  const availability: AvailabilityPattern[] = [
    // Old pattern, replaced: never counts
    { staffId: "A", effectiveFrom: "2025-01-01", days: anyTime },
    { staffId: "A", effectiveFrom: "2026-06-01", days: WEEKDAYS_ONLY },
    // B is fine today, but stops working Saturdays from February
    { staffId: "B", effectiveFrom: "2026-01-01", days: anyTime },
    { staffId: "B", effectiveFrom: "2027-02-01", days: WEEKDAYS_ONLY },
  ];
  const notes = standingAvailabilityNotes({ today: "2026-12-24", staff, templates: TEMPLATES, availability, awardCode: "MA000009" });
  assert.deepEqual(notes, [
    { staffId: "A", dayKey: "3", severity: "mustFix", fromDate: null },
    { staffId: "A", dayKey: "6", severity: "mustFix", fromDate: null },
    { staffId: "B", dayKey: "6", severity: "check", fromDate: "2027-02-01" },
  ]);
  const retail = standingAvailabilityNotes({ today: "2026-12-24", staff, templates: TEMPLATES, availability, awardCode: "MA000004" });
  assert.ok(retail.every((note) => note.severity === "check"), "only Restaurant and Hospitality part timers must fix");
  const noAward = standingAvailabilityNotes({ today: "2026-12-24", staff, templates: TEMPLATES, availability, awardCode: null });
  assert.ok(noAward.every((note) => note.severity === "check"));
});

test("standing shift notes skip deleted templates", () => {
  const staff = [{ staffId: "A", employmentType: null, standingShifts: { ...emptyStandingShifts(), "6": "GONE" } }];
  const availability: AvailabilityPattern[] = [{ staffId: "A", effectiveFrom: "2026-01-01", days: WEEKDAYS_ONLY }];
  assert.deepEqual(standingAvailabilityNotes({ today: "2026-12-24", staff, templates: TEMPLATES, availability, awardCode: null }), []);
});

test("standing shift notes: clashing today and with a later change gives one note from today", () => {
  const staff = [{ staffId: "A", employmentType: "casual" as const, standingShifts: { ...emptyStandingShifts(), "6": "OPEN" } }];
  const availability: AvailabilityPattern[] = [
    { staffId: "A", effectiveFrom: "2026-01-01", days: WEEKDAYS_ONLY },
    { staffId: "A", effectiveFrom: "2027-02-01", days: { ...WEEKDAYS_ONLY, "1": null } },
  ];
  assert.deepEqual(standingAvailabilityNotes({ today: "2026-12-24", staff, templates: TEMPLATES, availability, awardCode: null }), [
    { staffId: "A", dayKey: "6", severity: "check", fromDate: null },
  ]);
});

test("an overnight Sunday shift is checked against the pattern that starts on the Monday after", () => {
  const late: ReadonlyMap<string, StandingTemplateTimes> = new Map([["LATE", { startTime: "20:00", endTime: "02:00" }]]);
  const staff = [{ staffId: "A", standingShifts: { ...emptyStandingShifts(), "7": "LATE" } }];
  const anyTime: WeekAvailability = { "1": ANY, "2": ANY, "3": ANY, "4": ANY, "5": ANY, "6": ANY, "7": ANY };
  const plan = planStandingFill(
    input({
      staff,
      templates: late,
      openingHours: null,
      availability: [
        { staffId: "A", effectiveFrom: "2026-01-01", days: anyTime },
        { staffId: "A", effectiveFrom: "2026-12-28", days: { ...anyTime, "1": { from: "06:00", to: "24:00" } } },
      ],
    }),
  );
  assert.deepEqual(plan.skipped.map((item) => [item.date, item.reason]), [["2026-12-27", "outsideAvailability"]]);
});

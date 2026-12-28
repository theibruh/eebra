import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyStandingShifts,
  fillSkipCounts,
  fillSkipWords,
  fillSkipsToName,
  normalizeStandingShifts,
  planLastWeekCopy,
  planStandingFill,
  standingAvailabilityNotes,
  standingShiftFitsPattern,
  type FillSkipReason,
  type LastWeekShift,
  type SkippedShift,
  type StandingFillInput,
  type StandingFillPerson,
  type StandingTemplateTimes,
} from "./standing-shifts.ts";
import type { AvailabilityPattern, WeekAvailability } from "./staff-availability.ts";
import type { TimeOffItem } from "./staff-requests.ts";
import type { DayOpeningHours, OpeningHours } from "./types.ts";
import type { PlacementShift } from "./roster-placement.ts";

// Monday 21 Dec 2026 to Sunday 27 Dec
const WEEK_START = "2026-12-21";
const nineToFive: DayOpeningHours = { open: "09:00", close: "17:00", minStaff: 1 };
const closedSunday: OpeningHours = {
  "1": nineToFive, "2": nineToFive, "3": nineToFive, "4": nineToFive, "5": nineToFive, "6": nineToFive, "7": null,
};

type TemplateMap = StandingFillInput["templates"];
function template(startTime: string, endTime: string, unpaidBreakMinutes = 30): StandingTemplateTimes & { unpaidBreakMinutes: number } {
  return { startTime, endTime, unpaidBreakMinutes };
}

const TEMPLATES: TemplateMap = new Map([
  ["OPEN", template("07:00", "15:00")],
  ["MID", template("11:00", "19:00")],
]);

function person(overrides: Partial<StandingFillPerson> = {}): StandingFillPerson {
  return {
    staffId: "A",
    dateOfBirth: "1990-05-05",
    employmentType: "casual",
    isShiftworker: false,
    maxWeeklyHours: null,
    dayOffPattern: null,
    standingShifts: { "1": "OPEN", "2": null, "3": "OPEN", "4": null, "5": "MID", "6": null, "7": null },
    ...overrides,
  };
}

function onRoster(date: string, startTime = "09:00", endTime = "17:00", extra: Partial<PlacementShift> = {}): PlacementShift {
  return { staffId: "A", date, startTime, endTime, unpaidBreakMinutes: 30, ...extra };
}

function input(overrides: Partial<StandingFillInput> = {}): StandingFillInput {
  return {
    weekStart: WEEK_START,
    today: "2026-12-16",
    awardCode: null,
    openingHours: closedSunday,
    people: [person()],
    templates: TEMPLATES,
    shifts: [],
    timeOff: [],
    availability: [],
    ...overrides,
  };
}

test("fills each standing day of a future week", () => {
  const plan = planStandingFill(input());
  assert.deepEqual(plan.add, [
    { date: "2026-12-21", staffId: "A", templateId: "OPEN", shift: TEMPLATES.get("OPEN") },
    { date: "2026-12-23", staffId: "A", templateId: "OPEN", shift: TEMPLATES.get("OPEN") },
    { date: "2026-12-25", staffId: "A", templateId: "MID", shift: TEMPLATES.get("MID") },
  ]);
  assert.deepEqual(plan.skipped, []);
});

test("never replaces a shift already on the roster", () => {
  const plan = planStandingFill(input({ shifts: [onRoster("2026-12-23")] }));
  assert.equal(plan.add.length, 2);
  assert.deepEqual(plan.skipped, [{ date: "2026-12-23", staffId: "A", templateId: "OPEN", reason: "filled" }]);
});

test("starts from tomorrow, like Suggest cheapest roster: days gone and today are left alone", () => {
  const plan = planStandingFill(input({ today: "2026-12-23" }));
  assert.deepEqual(plan.skipped.map((item) => [item.date, item.reason]), [["2026-12-21", "past"], ["2026-12-23", "today"]]);
  assert.deepEqual(plan.add.map((item) => item.date), ["2026-12-25"]);
  const filledToday = planStandingFill(input({ today: "2026-12-23", shifts: [onRoster("2026-12-23")] }));
  assert.deepEqual(filledToday.skipped.map((item) => item.reason), ["past", "filled"], "a box already filled today says filled");
});

test("skips closed days, and treats every day as open when hours are not set", () => {
  const sunday = person({ staffId: "B", standingShifts: { ...emptyStandingShifts(), "7": "OPEN" } });
  const closed = planStandingFill(input({ people: [sunday] }));
  assert.deepEqual(closed.skipped.map((item) => item.reason), ["closed"]);
  const noHours = planStandingFill(input({ people: [sunday], openingHours: null }));
  assert.deepEqual(noHours.add, [{ date: "2026-12-27", staffId: "B", templateId: "OPEN", shift: TEMPLATES.get("OPEN") }]);
});

test("skips a standing shift whose template was deleted", () => {
  const plan = planStandingFill(input({ templates: new Map([["OPEN", template("07:00", "15:00")]]) }));
  assert.deepEqual(plan.skipped, [{ date: "2026-12-25", staffId: "A", templateId: "MID", reason: "templateRemoved" }]);
});

test("people with no standing shifts add nothing", () => {
  const plan = planStandingFill(input({ people: [person({ staffId: "C", standingShifts: undefined })] }));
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
  const dayOffPattern = { everyWeeks: 2, firstDate: "2026-12-11" };
  const plan = planStandingFill(input({ awardCode: "MA000009", people: [person({ employmentType: "partTime", dayOffPattern })] }));
  assert.deepEqual(plan.add.map((planned) => planned.date), ["2026-12-21", "2026-12-23"]);
  assert.deepEqual(plan.skipped, [{ date: "2026-12-25", staffId: "A", templateId: "MID", reason: "dayOff" }]);
  // A saved pattern means nothing for a casual, or under an award without rostered days off
  assert.equal(planStandingFill(input({ awardCode: "MA000009", people: [person({ dayOffPattern })] })).add.length, 3);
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

test("skips a day covered by approved time off, and one still waiting for an answer", () => {
  const approved = planStandingFill(input({ timeOff: [leave()] }));
  assert.deepEqual(approved.skipped, [{ date: "2026-12-23", staffId: "A", templateId: "OPEN", reason: "timeOff" }]);
  assert.equal(approved.add.length, 2);
  const waiting = planStandingFill(input({ timeOff: [leave({ status: "pending" })] }));
  assert.deepEqual(waiting.skipped, [{ date: "2026-12-23", staffId: "A", templateId: "OPEN", reason: "timeOffWaiting" }]);
  // An approved request wins over one still waiting on the same day
  const both = planStandingFill(input({ timeOff: [leave({ status: "pending" }), leave({ requestId: "R2" })] }));
  assert.deepEqual(both.skipped.map((item) => item.reason), ["timeOff"]);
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
    input({ today: "2026-12-22", timeOff: [leave({ startDate: "2026-12-21", endDate: "2026-12-23" })], shifts: [onRoster("2026-12-23")] }),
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
  const late: TemplateMap = new Map([["LATE", template("20:00", "02:00")]]);
  const people = [person({ standingShifts: { ...emptyStandingShifts(), "1": "LATE" } })];
  const eveningsOnly: WeekAvailability = { "1": { from: "18:00", to: "24:00" }, "2": { from: "00:00", to: "01:00" }, "3": null, "4": null, "5": null, "6": null, "7": null };
  const short = planStandingFill(input({ people, templates: late, availability: [{ staffId: "A", effectiveFrom: "2026-01-01", days: eveningsOnly }] }));
  assert.deepEqual(short.skipped.map((item) => item.reason), ["outsideAvailability"]);
  const longer = { ...eveningsOnly, "2": { from: "00:00", to: "03:00" } };
  const fits = planStandingFill(input({ people, templates: late, availability: [{ staffId: "A", effectiveFrom: "2026-01-01", days: longer }] }));
  assert.equal(fits.add.length, 1);
});

test("a deleted template is reported as removed, never as outside availability", () => {
  const pattern: AvailabilityPattern = { staffId: "A", effectiveFrom: "2026-01-01", days: WEEKDAYS_ONLY };
  const plan = planStandingFill(input({ templates: new Map(), availability: [pattern] }));
  assert.ok(plan.skipped.every((item) => item.reason === "templateRemoved"));
});

// Copying the week before: Monday 14 to Sunday 20 Dec into Monday 21 to Sunday 27
function copy(lastWeek: Parameters<typeof planLastWeekCopy>[0]["lastWeek"], overrides: Partial<StandingFillInput> = {}) {
  return planLastWeekCopy({ ...input(overrides), lastWeek });
}
const worked = (date: string, extra: Partial<LastWeekShift> = {}): LastWeekShift => ({ staffId: "A", date, templateId: "OPEN", templateName: "Open", startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: 30, ...extra });

test("a saved shift is copied as it is today, and one changed by hand exactly as it was, whatever became of its saved shift", () => {
  const lunch = [{ kind: "meal" as const, minutes: 45, startTime: "11:15" }];
  const plan = copy([worked("2026-12-15"), worked("2026-12-16", { templateId: null, templateName: "Gone", startTime: "10:00", endTime: "15:00", unpaidBreakMinutes: 45, breaks: lunch })]);
  assert.deepEqual(plan.add.map(({ templateId, templateName, shift }) => ({ templateId, templateName, shift })), [
    { templateId: "OPEN", templateName: undefined, shift: template("07:00", "15:00") },
    { templateId: null, templateName: "Gone", shift: { startTime: "10:00", endTime: "15:00", unpaidBreakMinutes: 45, breaks: lunch } },
  ]);
});

test("last week goes onto the same weekdays, and standing shifts play no part", () => {
  const plan = copy([worked("2026-12-15"), worked("2026-12-18", { templateId: "MID" }), worked("2026-12-08"), worked("2026-12-21")]);
  assert.deepEqual(plan.add.map((item) => [item.date, item.templateId]), [["2026-12-22", "OPEN"], ["2026-12-25", "MID"]]);
  assert.deepEqual(plan.skipped, []);
});

test("copying into the week already under way starts from tomorrow", () => {
  const plan = copy([worked("2026-12-14"), worked("2026-12-16"), worked("2026-12-17")], { today: "2026-12-23" });
  assert.deepEqual(plan.add.map((item) => item.date), ["2026-12-24"]);
  assert.deepEqual(plan.skipped.map((skip) => skip.reason), ["past", "today"]);
});

test("a copy skips for the same reasons as a fill, and never touches a filled box", () => {
  const plan = copy([worked("2026-12-15"), worked("2026-12-16", { templateId: "GONE" }), worked("2026-12-17"), worked("2026-12-20")], {
    openingHours: closedSunday,
    shifts: [onRoster("2026-12-22")],
    timeOff: [leave({ startDate: "2026-12-24", endDate: "2026-12-24" })],
  });
  assert.deepEqual(plan.add, []);
  assert.deepEqual(plan.skipped.map((skip) => skip.reason), ["filled", "templateRemoved", "timeOff", "closed"]);
});

test("cover for a sick call isn't copied, and people since removed are said, but not on days gone or filled", () => {
  const plan = copy([worked("2026-12-15", { coversStaffId: "B" }), worked("2026-12-16", { staffId: "GONE" })]);
  assert.deepEqual(plan.add, []);
  assert.deepEqual(plan.skipped.map((skip) => [skip.date, skip.reason]), [["2026-12-22", "wasCover"], ["2026-12-23", "leftStaff"]]);
  assert.deepEqual(copy([worked("2026-12-15", { coversStaffId: "B" })], { today: "2026-12-22" }).skipped, []);
  assert.deepEqual(copy([worked("2026-12-15", { coversStaffId: "B" })], { shifts: [onRoster("2026-12-22")] }).skipped, []);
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
  const late: TemplateMap = new Map([["LATE", template("20:00", "02:00")]]);
  const people = [person({ standingShifts: { ...emptyStandingShifts(), "7": "LATE" } })];
  const anyTime: WeekAvailability = { "1": ANY, "2": ANY, "3": ANY, "4": ANY, "5": ANY, "6": ANY, "7": ANY };
  const plan = planStandingFill(
    input({
      people,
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

// The checks shared with Suggest cheapest roster

const EVERY_DAY = { "1": "OPEN", "2": "OPEN", "3": "OPEN", "4": "OPEN", "5": "OPEN", "6": "OPEN", "7": "OPEN" } as const;

test("a shift past midnight needs the next day free of time off, one ending at midnight doesn't", () => {
  const people = [person({ standingShifts: { ...emptyStandingShifts(), "2": "LATE" } })];
  // Tuesday night, with leave on Wednesday
  const over = planStandingFill(input({ people, templates: new Map([["LATE", template("20:00", "02:00")]]), timeOff: [leave()] }));
  assert.deepEqual(over.skipped.map((item) => [item.date, item.reason]), [["2026-12-22", "timeOff"]]);
  const until = planStandingFill(input({ people, templates: new Map([["LATE", template("18:00", "00:00")]]), timeOff: [leave()] }));
  assert.equal(until.add.length, 1);
});

test("a Sunday night shift looks at time off on the Monday after the week", () => {
  const people = [person({ standingShifts: { ...emptyStandingShifts(), "7": "LATE" } })];
  const plan = planStandingFill(
    input({ people, openingHours: null, templates: new Map([["LATE", template("20:00", "02:00")]]), timeOff: [leave({ status: "pending", startDate: "2026-12-28", endDate: "2026-12-28" })] }),
  );
  assert.deepEqual(plan.skipped.map((item) => item.reason), ["timeOffWaiting"]);
});

test("stops at the person's max weekly hours, counting the shifts they already have and the ones it adds", () => {
  // 7.5 paid hours a shift: three fit in 24 hours, a fourth would make 30
  const plan = planStandingFill(input({ openingHours: null, people: [person({ maxWeeklyHours: 24, standingShifts: EVERY_DAY })] }));
  assert.deepEqual(plan.add.map((item) => item.date), ["2026-12-21", "2026-12-22", "2026-12-23"]);
  assert.equal(plan.skipped.length, 4);
  assert.deepEqual(plan.skipped[0], { date: "2026-12-24", staffId: "A", templateId: "OPEN", reason: "maxHours", detail: "would be 30h this week, over their 24h limit" });
  // A Saturday shift already on the roster takes its share first
  const withSaturday = planStandingFill(input({ openingHours: null, people: [person({ maxWeeklyHours: 24, standingShifts: EVERY_DAY })], shifts: [onRoster("2026-12-26")] }));
  assert.deepEqual(withSaturday.add.map((item) => item.date), ["2026-12-21", "2026-12-22"]);
  // A sick call and last week's shifts don't count toward this week's hours
  const away = planStandingFill(
    input({ openingHours: null, people: [person({ maxWeeklyHours: 24, standingShifts: EVERY_DAY })], shifts: [onRoster("2026-12-26", "09:00", "17:00", { absence: { reason: "sick" } }), onRoster("2026-12-18")] }),
  );
  assert.equal(away.add.length, 3);
  assert.equal(planStandingFill(input({ people: [person({ maxWeeklyHours: 22.5 })] })).add.length, 3, "exactly at the limit is fine");
});

test("never adds a day that breaks a must fix rule, and says which one", () => {
  // Hospitality part timers must have 2 days off a week, so the 6th and 7th day are left out
  const plan = planStandingFill(input({ awardCode: "MA000009", openingHours: null, people: [person({ employmentType: "partTime", standingShifts: EVERY_DAY })] }));
  assert.equal(plan.add.length, 5);
  assert.deepEqual(plan.skipped.map((item) => [item.date, item.reason]), [["2026-12-26", "rosterRule"], ["2026-12-27", "rosterRule"]]);
  assert.match(plan.skipped[0]!.detail!, /Only 1 day off this week/);
  // The same week with no award set has no award rules to break
  assert.equal(planStandingFill(input({ openingHours: null, people: [person({ employmentType: "partTime", standingShifts: EVERY_DAY })] })).add.length, 7);
});

test("last week's shifts count: a Retail run of 6 days in a row is never made 7", () => {
  const lastWeek = ["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"].map((date) => onRoster(date));
  const people = [person({ standingShifts: { ...emptyStandingShifts(), "1": "OPEN", "2": "OPEN", "3": "OPEN", "5": "OPEN" } })];
  const plan = planStandingFill(input({ awardCode: "MA000004", people, shifts: lastWeek }));
  assert.deepEqual(plan.add.map((item) => item.date), ["2026-12-21", "2026-12-22", "2026-12-25"]);
  assert.deepEqual(plan.skipped.map((item) => [item.date, item.reason]), [["2026-12-23", "rosterRule"]]);
  assert.match(plan.skipped[0]!.detail!, /7 in a row/);
});

test("next week counts: a late Sunday shift that leaves too little rest before Monday is skipped", () => {
  const people = [person({ employmentType: "fullTime", standingShifts: { ...emptyStandingShifts(), "7": "CLOSE" } })];
  const templates: TemplateMap = new Map([["CLOSE", template("15:00", "23:30")]]);
  const monday = onRoster("2026-12-28", "06:00", "14:00");
  const plan = planStandingFill(input({ awardCode: "MA000119", openingHours: null, people, templates, shifts: [monday] }));
  assert.deepEqual(plan.skipped.map((item) => item.reason), ["rosterRule"]);
  assert.match(plan.skipped[0]!.detail!, /Only 6h 30m/);
  assert.equal(planStandingFill(input({ awardCode: "MA000119", openingHours: null, people, templates })).add.length, 1);
});

test("a rule that only needs checking doesn't stop a fill", () => {
  // Retail: a 7.5 hour shift with no unpaid break is a check
  const templates: TemplateMap = new Map([["OPEN", template("07:00", "14:30", 0)], ["MID", template("11:00", "18:30", 0)]]);
  assert.equal(planStandingFill(input({ awardCode: "MA000004", templates })).add.length, 3);
});

test("a rule already broken doesn't stop a day that makes it no worse", () => {
  // Restaurant full timer already rostered with 5 hours rest between Monday night and Tuesday morning
  const shifts = [onRoster("2026-12-21", "15:00", "23:59"), onRoster("2026-12-22", "05:00", "13:00")];
  const people = [person({ employmentType: "fullTime", standingShifts: { ...emptyStandingShifts(), "4": "OPEN" } })];
  assert.equal(planStandingFill(input({ awardCode: "MA000119", people, shifts })).add.length, 1);
});

test("skips a shift that would run into another of their own", () => {
  const people = [person({ standingShifts: { ...emptyStandingShifts(), "2": "OPEN" } })];
  const plan = planStandingFill(input({ people, shifts: [onRoster("2026-12-21", "22:00", "08:00")] }));
  assert.deepEqual(plan.skipped.map((item) => item.reason), ["overlap"]);
});

test("the words for skipped shifts name every reason in plain English", () => {
  const skip = (reason: FillSkipReason, detail?: string): SkippedShift => ({ date: "2026-12-23", staffId: "A", templateId: "OPEN", reason, ...(detail ? { detail } : {}) });
  assert.equal(fillSkipCounts([skip("filled"), skip("timeOffWaiting"), skip("filled")]), "2 already filled, 1 on time off still waiting for an answer");
  assert.equal(fillSkipWords(skip("timeOffWaiting")), "asked for time off, not answered yet");
  assert.equal(fillSkipWords(skip("maxHours", "would be 40h this week, over their 38h limit")), "it would take them past their max weekly hours (would be 40h this week, over their 38h limit)");
  assert.deepEqual(fillSkipsToName([skip("past"), skip("closed"), skip("filled"), skip("today"), skip("rosterRule")]).map((item) => item.reason), ["today", "rosterRule"]);
});

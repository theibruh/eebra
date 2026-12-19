import { test } from "node:test";
import assert from "node:assert/strict";
import type { AwardCode } from "./awards/award-types.ts";
import { addDays } from "./roster-week.ts";
import {
  checkRosterRules,
  type RosterRuleKind,
  type RosterRulesPerson,
  type RosterRulesShift,
  type RosterWarning,
} from "./roster-rules.ts";
import type { EmploymentType } from "./types.ts";

// Monday 1 Mar 2027 to Sunday 7 Mar 2027
const WEEK = "2027-03-01";

function person(employmentType: EmploymentType | null = "casual", extra: Partial<RosterRulesPerson> = {}): RosterRulesPerson {
  return { staffId: "A", dateOfBirth: "1990-05-05", employmentType, isShiftworker: false, ...extra };
}

function shift(date: string, startTime: string, endTime: string, unpaidBreakMinutes = 0, staffId = "A"): RosterRulesShift {
  return { staffId, date, startTime, endTime, unpaidBreakMinutes };
}

// A 9am to 1pm shift (4 hours, no break needed anywhere) on each date
function shortShifts(start: string, count: number): RosterRulesShift[] {
  return Array.from({ length: count }, (_unused, offset) => shift(addDays(start, offset), "09:00", "13:00"));
}

function run(awardCode: AwardCode | null, people: RosterRulesPerson[], shifts: RosterRulesShift[]): RosterWarning[] {
  return checkRosterRules({ awardCode, weekStart: WEEK, people, shifts });
}

function kinds(warnings: RosterWarning[]): RosterRuleKind[] {
  return warnings.map((warning) => warning.kind);
}

test("no award means no rules are checked", () => {
  assert.deepEqual(run(null, [person()], [shift(WEEK, "09:00", "19:00")]), []);
});

test("someone with no shift this week gets no warnings, even with a bad week before", () => {
  const shifts = shortShifts(addDays(WEEK, -14), 14);
  assert.deepEqual(run("MA000004", [person()], shifts), []);
});

// Meal breaks

test("Retail: exactly 5 hours needs no meal break, a minute more does", () => {
  assert.deepEqual(kinds(run("MA000004", [person()], [shift(WEEK, "09:00", "14:00")])), []);
  const warnings = run("MA000004", [person()], [shift(WEEK, "09:00", "14:01")]);
  assert.deepEqual(kinds(warnings), ["mealBreak"]);
  assert.equal(warnings[0]?.severity, "check");
  assert.equal(warnings[0]?.date, WEEK);
});

test("Retail: a 30 minute unpaid break is enough under 10 hours worked", () => {
  assert.deepEqual(kinds(run("MA000004", [person()], [shift(WEEK, "09:00", "17:00", 30)])), []);
});

test("Retail: 10 hours worked needs two meal breaks, so 30 minutes is not enough but 60 is", () => {
  const short = run("MA000004", [person()], [shift(WEEK, "08:00", "18:30", 30)]);
  assert.deepEqual(kinds(short), ["mealBreak"]);
  assert.match(short[0]?.text ?? "", /two unpaid meal breaks/);
  assert.deepEqual(kinds(run("MA000004", [person()], [shift(WEEK, "08:00", "19:00", 60)])), []);
});

test("Retail: shiftworkers have paid breaks, so no meal break warning", () => {
  assert.deepEqual(run("MA000004", [person("casual", { isShiftworker: true })], [shift(WEEK, "22:00", "06:00")]), []);
});

test("Fast Food and Restaurant: 5 hours exactly needs a meal break", () => {
  assert.deepEqual(kinds(run("MA000003", [person()], [shift(WEEK, "09:00", "14:00")])), ["mealBreak"]);
  assert.deepEqual(kinds(run("MA000119", [person()], [shift(WEEK, "09:00", "14:00")])), ["mealBreak"]);
  assert.deepEqual(kinds(run("MA000003", [person()], [shift(WEEK, "09:00", "13:59")])), []);
});

test("Hospitality: 6 hours exactly needs no meal break, more than 6 does, and the text names the 50% penalty", () => {
  assert.deepEqual(kinds(run("MA000009", [person()], [shift(WEEK, "09:00", "15:00")])), []);
  const warnings = run("MA000009", [person()], [shift(WEEK, "09:00", "15:30")]);
  assert.deepEqual(kinds(warnings), ["mealBreak"]);
  assert.match(warnings[0]?.text ?? "", /50% from the 6 hour mark/);
});

// Under 18s

test("Restaurant and Hospitality: under 18 over 10 hours worked is a must fix, 10 hours exactly is fine", () => {
  const junior = person("casual", { dateOfBirth: "2010-06-01" });
  const long = run("MA000119", [junior], [shift(WEEK, "08:00", "19:00", 30)]);
  assert.deepEqual(kinds(long), ["juniorLongShift"]);
  assert.equal(long[0]?.severity, "mustFix");
  assert.deepEqual(kinds(run("MA000009", [junior], [shift(WEEK, "08:00", "18:30", 30)])), []);
  assert.deepEqual(kinds(run("MA000009", [person()], [shift(WEEK, "08:00", "19:00", 30)])), []);
});

test("a junior who turns 18 on the shift date is not under 18", () => {
  const birthday = person("casual", { dateOfBirth: "2009-03-01" });
  assert.deepEqual(kinds(run("MA000119", [birthday], [shift(WEEK, "08:00", "19:00", 30)])), []);
});

test("Retail and Fast Food have no under 18 shift limit", () => {
  const junior = person("casual", { dateOfBirth: "2010-06-01" });
  assert.deepEqual(kinds(run("MA000004", [junior], [shift(WEEK, "08:00", "19:00", 60)])), []);
});

// Rest between shifts

test("Restaurant part timer: under 8 hours rest is a must fix, 8 to 10 hours is a check, 10 is fine", () => {
  const partTimer = person("partTime");
  const lateFinish = shift(addDays(WEEK, -1), "16:00", "23:00", 30);
  const tight = run("MA000119", [partTimer], [lateFinish, shift(WEEK, "06:00", "10:00")]);
  assert.deepEqual(kinds(tight), ["restBetweenShifts"]);
  assert.equal(tight[0]?.severity, "mustFix");
  const changeover = run("MA000119", [partTimer], [lateFinish, shift(WEEK, "08:00", "12:00")]);
  assert.equal(changeover[0]?.severity, "check");
  assert.deepEqual(run("MA000119", [partTimer], [lateFinish, shift(WEEK, "09:00", "13:00")]), []);
});

test("rest between shifts counts a shift that ran past midnight", () => {
  const warnings = run("MA000009", [person("fullTime")], [
    shift(addDays(WEEK, -1), "18:00", "02:00", 30),
    shift(WEEK, "09:00", "15:00"),
  ]);
  assert.deepEqual(kinds(warnings), ["restBetweenShifts"]);
  assert.match(warnings[0]?.text ?? "", /Only 7h since/);
});

test("rest between shifts is not checked for casuals, Retail or Fast Food", () => {
  const shifts = [shift(addDays(WEEK, -1), "16:00", "23:00", 30), shift(WEEK, "06:00", "10:00")];
  assert.deepEqual(run("MA000119", [person("casual")], shifts), []);
  assert.deepEqual(run("MA000004", [person("fullTime")], shifts), []);
  assert.deepEqual(run("MA000003", [person("partTime")], shifts), []);
});

// Part timers' 2 days off

test("Restaurant and Hospitality part timers need 2 full days off each week", () => {
  const six = shortShifts(WEEK, 6);
  const warnings = run("MA000009", [person("partTime")], six);
  assert.deepEqual(kinds(warnings), ["partTimeTwoDaysOff"]);
  assert.match(warnings[0]?.text ?? "", /Only 1 day off/);
  assert.deepEqual(run("MA000119", [person("partTime")], shortShifts(WEEK, 5)), []);
  assert.deepEqual(kinds(run("MA000009", [person("casual")], six)), []);
});

test("a day reached by an overnight shift is not a full day off", () => {
  // Monday to Friday, then Friday night runs into Saturday: only Sunday is a full day off
  const shifts = [...shortShifts(WEEK, 4), shift(addDays(WEEK, 4), "21:00", "01:00")];
  assert.deepEqual(kinds(run("MA000119", [person("partTime")], shifts)), ["partTimeTwoDaysOff"]);
});

// Retail days

test("Retail: 7 days in a row flags the 7th day, even when the run started last week", () => {
  const shifts = shortShifts(addDays(WEEK, -3), 7);
  const warnings = run("MA000004", [person()], shifts).filter((warning) => warning.kind === "tooManyDaysInARow");
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.date, addDays(WEEK, 3));
  assert.equal(warnings[0]?.severity, "mustFix");
});

test("Retail: 6 days in a row is fine for the days in a row rule", () => {
  const warnings = run("MA000004", [person()], shortShifts(addDays(WEEK, -3), 6));
  assert.equal(warnings.filter((warning) => warning.kind === "tooManyDaysInARow").length, 0);
});

test("Retail: 6 days a week is fine when the week before has 4 or fewer days", () => {
  const before = [shift(addDays(WEEK, -7), "09:00", "13:00"), shift(addDays(WEEK, -6), "09:00", "13:00")];
  // Monday to Saturday this week, Sunday off; last week only Monday and Tuesday
  const warnings = run("MA000004", [person()], [...before, ...shortShifts(WEEK, 6)]);
  assert.deepEqual(kinds(warnings), []);
});

test("Retail: 6 days a week with 5 days the week before and nothing after is flagged", () => {
  const before = shortShifts(addDays(WEEK, -7), 5);
  const warnings = run("MA000004", [person()], [...before, ...shortShifts(WEEK, 6)]);
  assert.ok(kinds(warnings).includes("moreThanFiveDays"));
});

test("Retail: 6 days a week is fine when the rostered week after has 4 or fewer", () => {
  const before = shortShifts(addDays(WEEK, -7), 5);
  const after = shortShifts(addDays(WEEK, 9), 3);
  const warnings = run("MA000004", [person()], [...before, ...shortShifts(WEEK, 6), ...after]);
  assert.ok(!kinds(warnings).includes("moreThanFiveDays"));
});

test("Retail: 2 days off in a row this week passes", () => {
  // Monday to Friday worked, Saturday and Sunday off
  assert.deepEqual(run("MA000004", [person()], shortShifts(WEEK, 5)), []);
});

test("Retail: days off split up with no 3 in a row over the fortnight is flagged", () => {
  // This week: off Wednesday and Sunday. Last week: off Wednesday and Sunday too.
  const pattern = (start: string) =>
    [0, 1, 3, 4, 5].map((offset) => shift(addDays(start, offset), "09:00", "13:00"));
  const warnings = run("MA000004", [person()], [...pattern(addDays(WEEK, -7)), ...pattern(WEEK)]);
  assert.deepEqual(kinds(warnings), ["consecutiveDaysOff"]);
  assert.equal(warnings[0]?.date, null);
});

test("Retail: 3 days off in a row across the end of last week covers this week", () => {
  // Last week worked Monday to Thursday (Fri, Sat, Sun off). This week off Wednesday and Sunday.
  const before = shortShifts(addDays(WEEK, -7), 4);
  const thisWeek = [0, 1, 3, 4, 5].map((offset) => shift(addDays(WEEK, offset), "09:00", "13:00"));
  assert.deepEqual(kinds(run("MA000004", [person()], [...before, ...thisWeek])), []);
});

test("Retail: an empty week after does not count as days off", () => {
  // This week off Wednesday and Sunday, week before the same, nothing rostered after
  const pattern = (start: string) =>
    [0, 1, 3, 4, 5].map((offset) => shift(addDays(start, offset), "09:00", "13:00"));
  const warnings = run("MA000004", [person()], [...pattern(addDays(WEEK, -7)), ...pattern(WEEK)]);
  assert.ok(kinds(warnings).includes("consecutiveDaysOff"));
});

test("Retail: someone working every Sunday with no long weekend in 4 weeks is flagged", () => {
  // Every week: Wednesday to Sunday, off Monday and Tuesday
  const shifts = [-21, -14, -7, 0].flatMap((weekOffset) => shortShifts(addDays(WEEK, weekOffset + 2), 5));
  assert.deepEqual(kinds(run("MA000004", [person()], shifts)), ["sundayWorkerWeekendOff"]);
});

test("Retail: a Saturday, Sunday and Monday off in the 4 weeks satisfies the Sunday worker rule", () => {
  const weeks = [-21, -14, 0].flatMap((weekOffset) => shortShifts(addDays(WEEK, weekOffset + 2), 5));
  // Two weeks back: worked Tuesday to Friday, off Sat, Sun, and the following Monday
  const longWeekend = shortShifts(addDays(WEEK, -13), 4);
  const warnings = run("MA000004", [person()], [...weeks, ...longWeekend]);
  assert.ok(!kinds(warnings).includes("sundayWorkerWeekendOff"));
});

// Restaurant and Hospitality long days

test("Restaurant: 4 days in a row over 10 hours then a shift within 48 hours is a must fix", () => {
  const longDays = [0, 1, 2, 3].map((offset) => shift(addDays(WEEK, offset), "08:00", "19:00", 30));
  const next = shift(addDays(WEEK, 4), "09:00", "13:00");
  const warnings = run("MA000119", [person("fullTime")], [...longDays, next]);
  const breakWarning = warnings.find((warning) => warning.kind === "breakAfterLongDays");
  assert.equal(breakWarning?.date, addDays(WEEK, 4));
  assert.equal(breakWarning?.severity, "mustFix");
  // 48 hours later is fine
  const later = shift(addDays(WEEK, 6), "09:00", "13:00");
  const ok = run("MA000119", [person("fullTime")], [...longDays, later]);
  assert.ok(!kinds(ok).includes("breakAfterLongDays"));
});

test("3 long days in a row need no 48 hour break", () => {
  const longDays = [0, 1, 2].map((offset) => shift(addDays(WEEK, offset), "08:00", "19:00", 30));
  const warnings = run("MA000119", [person("fullTime")], [...longDays, shift(addDays(WEEK, 3), "09:00", "13:00")]);
  assert.ok(!kinds(warnings).includes("breakAfterLongDays"));
});

test("Hospitality casuals are not held to the long day rules, Restaurant casuals are", () => {
  const longDays = [0, 1, 2, 3].map((offset) => shift(addDays(WEEK, offset), "08:00", "19:00", 30));
  const next = shift(addDays(WEEK, 4), "09:00", "13:00");
  assert.ok(!kinds(run("MA000009", [person("casual")], [...longDays, next])).includes("breakAfterLongDays"));
  assert.ok(kinds(run("MA000119", [person("casual")], [...longDays, next])).includes("breakAfterLongDays"));
});

test("more than 8 days over 10 hours in 4 weeks is a must fix", () => {
  const long = (offset: number) => shift(addDays(WEEK, offset), "08:00", "19:00", 30);
  const nine = [-20, -18, -16, -12, -10, -8, -4, -2, 1].map(long);
  const warnings = run("MA000009", [person("fullTime")], nine);
  assert.ok(kinds(warnings).includes("tooManyLongDays"));
  const eight = [-20, -18, -16, -12, -10, -8, -4, 1].map(long);
  assert.ok(!kinds(run("MA000009", [person("fullTime")], eight)).includes("tooManyLongDays"));
});

test("Restaurant: fewer than 8 full days off in 4 weeks is a must fix", () => {
  // 21 days in a row up to last Sunday, then Monday to Saturday this week: only Sunday off (1 day)
  const shifts = [...shortShifts(addDays(WEEK, -21), 21), ...shortShifts(WEEK, 6)];
  const warnings = run("MA000119", [person()], shifts);
  assert.ok(kinds(warnings).includes("eightDaysOffInFourWeeks"));
  // Five days a week for 4 weeks leaves 8 days off
  const fiveADay = [-21, -14, -7, 0].flatMap((weekOffset) => shortShifts(addDays(WEEK, weekOffset), 5));
  assert.ok(!kinds(run("MA000119", [person()], fiveADay)).includes("eightDaysOffInFourWeeks"));
});

test("Fast Food has no days off or long day rules", () => {
  const shifts = shortShifts(addDays(WEEK, -21), 28);
  assert.deepEqual(run("MA000003", [person("partTime")], shifts), []);
});

test("warnings come in date order with week notes last, and each names the person", () => {
  const people = [person("partTime"), person("partTime", { staffId: "B" })];
  const shifts = [
    ...shortShifts(WEEK, 6),
    shift(addDays(WEEK, 2), "09:00", "16:00", 0, "B"),
  ];
  const warnings = run("MA000009", people, shifts);
  assert.deepEqual(
    warnings.map((warning) => `${warning.staffId}|${warning.date ?? "week"}|${warning.kind}`),
    [`B|${addDays(WEEK, 2)}|mealBreak`, "A|week|partTimeTwoDaysOff"],
  );
});

// Hospitality full timers

test("Hospitality full timer: fewer than 8 days off in 4 weeks and 11 days in a row are checks", () => {
  // Worked every day from 3 weeks back to Thursday this week: Friday to Sunday off (3 days)
  const shifts = shortShifts(addDays(WEEK, -21), 25);
  const warnings = run("MA000009", [person("fullTime")], shifts);
  const fullTime = warnings.filter((warning) => warning.kind === "fullTimeDaysOff" || warning.kind === "fullTimeDaysInARow");
  assert.deepEqual(fullTime.map((warning) => warning.kind).sort(), ["fullTimeDaysInARow", "fullTimeDaysOff"]);
  assert.ok(fullTime.every((warning) => warning.severity === "check"));
  // The 11th day in a row was 3 weeks back plus 10 days, last week, so this week flags Monday as day 22
  assert.equal(fullTime.find((warning) => warning.kind === "fullTimeDaysInARow")?.date, WEEK);
});

test("Hospitality full timer: 10 days in a row with 8 days off in 4 weeks is fine", () => {
  // Off Mon and Tue 3 weeks back, then Wed to the next Fri (10 days), then off Sat to Tue, then work again
  const shifts = [
    ...shortShifts(addDays(WEEK, -19), 10),
    ...shortShifts(addDays(WEEK, -5), 10),
  ];
  const warnings = run("MA000009", [person("fullTime")], shifts);
  assert.ok(!kinds(warnings).includes("fullTimeDaysInARow"));
  assert.ok(!kinds(warnings).includes("fullTimeDaysOff"));
});

test("Hospitality full time day rules don't apply to part timers or casuals, or to Restaurant", () => {
  const shifts = shortShifts(addDays(WEEK, -21), 25);
  for (const type of ["partTime", "casual"] as const) {
    const warnings = run("MA000009", [person(type)], shifts);
    assert.ok(!kinds(warnings).includes("fullTimeDaysOff") && !kinds(warnings).includes("fullTimeDaysInARow"));
  }
  const restaurant = run("MA000119", [person("fullTime")], shifts);
  assert.ok(!kinds(restaurant).includes("fullTimeDaysInARow"));
});

test("fromDate moves a days in a row flag to the first day on or after it", () => {
  const shifts = shortShifts(addDays(WEEK, -7), 12);
  const flagged = (fromDate?: string) =>
    checkRosterRules({ awardCode: "MA000004", weekStart: WEEK, people: [person()], shifts, fromDate })
      .filter((warning) => warning.kind === "tooManyDaysInARow")
      .map((warning) => warning.date);
  assert.deepEqual(flagged(), [WEEK]);
  assert.deepEqual(flagged(addDays(WEEK, 3)), [addDays(WEEK, 3)]);
  // The run ends Friday, so from Saturday on there is nothing to flag
  assert.deepEqual(flagged(addDays(WEEK, 5)), []);
});

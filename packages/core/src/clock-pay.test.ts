import { test } from "node:test";
import assert from "node:assert/strict";
import { costWeek } from "./awards/week-cost.ts";
import {
  notCountedYetWords,
  PAID_BREAK_UNDER_MINUTES,
  clockedShifts,
  costClockedWeek,
  recordPay,
  workOfTimes,
  mealBreakExtraOf,
  workedBreakOf,
  workedBreakWords,
  shiftsWithNoClockIn,
  type ClockedWeekInput,
  type PayClockRecord,
  type PayDecision,
} from "./clock-pay.ts";
import { utcFromLocal } from "./kiosk.ts";
import { costRosterWeek, shiftKey, type RosterCostPerson, type RosterCostShift } from "./roster-cost.ts";
import { addDays } from "./roster-week.ts";
import { NO_WAGE_EXTRAS } from "./staff-wage-settings.ts";
import { emptyStandingShifts } from "./standing-shifts.ts";

// Monday 8 March 2027, Sydney summer time. Fast Food Level 1 adult: $27.81 an hour permanent, casual 125%.
const SYD = "Australia/Sydney" as const;
const WEEK = "2027-03-08";
const TUESDAY = "2027-03-09";
const AFTER_WEEK = Date.parse("2027-03-20T00:00:00Z");
const PERMANENT_CENTS = 2781;
const CASUAL_CENTS = 2781 * 1.25;

function at(date: string, time: string, seconds = 0): string {
  return new Date(utcFromLocal(SYD, date, time) + seconds * 1000).toISOString();
}

function record(overrides: Partial<PayClockRecord> = {}): PayClockRecord {
  return {
    date: TUESDAY,
    staffId: "P1",
    timeId: "T1",
    inAt: at(TUESDAY, "09:00"),
    breaks: [],
    outAt: at(TUESDAY, "13:00"),
    status: "closed",
    rostered: { date: TUESDAY, startTime: "09:00", endTime: "13:00", unpaidBreakMinutes: 0, startAt: at(TUESDAY, "09:00"), endAt: at(TUESDAY, "13:00") },
    needsDecision: [],
    ...overrides,
  };
}

function decision(kind: PayDecision["kind"], choice: PayDecision["choice"], extra: Partial<PayDecision> = {}): PayDecision {
  return { timeId: "T1", kind, choice, finishAt: null, ...extra };
}

function person(overrides: Partial<RosterCostPerson> = {}): RosterCostPerson {
  return {
    ...NO_WAGE_EXTRAS,
    staffId: "P1",
    dateOfBirth: "1990-05-05",
    employmentType: "casual",
    classification: { awardCode: "MA000003", levelId: "L1" },
    startDate: "2020-01-01",
    standingShifts: emptyStandingShifts(),
    ...overrides,
  };
}

function rosterShift(date: string, startTime: string, endTime: string, extra: Partial<RosterCostShift> = {}): RosterCostShift {
  return { staffId: "P1", date, startTime, endTime, unpaidBreakMinutes: 0, ...extra };
}

function weekInput(overrides: Partial<ClockedWeekInput> = {}): ClockedWeekInput {
  return {
    store: {
      awardCode: "MA000003",
      jurisdiction: "NSW",
      holidayRegion: null,
      spanException: null,
      inBrokenHill: false,
      hospitalityBusiness: null,
      weekStartDay: 1,
      openingHours: null,
    },
    weekStart: WEEK,
    people: [person()],
    shifts: [rosterShift(TUESDAY, "09:00", "13:00")],
    templatePaidMinutes: new Map([["T4", 240]]),
    zone: SYD,
    records: [record()],
    decisions: [],
    today: "2027-03-20",
    nowMillis: AFTER_WEEK,
    ...overrides,
  };
}

function weekCents(input: ClockedWeekInput): number {
  const result = costClockedWeek(input).cost;
  const found = result.people.find((entry) => entry.staffId === "P1");
  assert.ok(found && found.status === "costed", JSON.stringify(found));
  return found.totalCents;
}

function near(actual: number, expected: number, cents = 3) {
  assert.ok(Math.abs(actual - expected) <= cents, `${actual} is not within ${cents} cents of ${expected}`);
}

// recordPay

test("pays the real clock times by default, to the minute in the person's favour", () => {
  const pay = recordPay(record({ inAt: at(TUESDAY, "08:51", 20), outAt: at(TUESDAY, "13:04", 10) }), [], AFTER_WEEK);
  assert.equal(pay.status, "paid");
  assert.equal(pay.paidStartAt, at(TUESDAY, "08:51"));
  assert.equal(pay.paidEndAt, at(TUESDAY, "13:05"));
  assert.equal(pay.paidMinutes, 254);
  assert.equal(pay.startFrom, "clockIn");
  assert.equal(pay.endFrom, "clockOut");
});

test("an early start or late finish paid by the roster only once a manager chooses it", () => {
  const early = record({ inAt: at(TUESDAY, "08:30"), outAt: at(TUESDAY, "13:40"), needsDecision: ["earlyStart", "lateFinish"] });
  const undecided = recordPay(early, [], AFTER_WEEK);
  assert.equal(undecided.paidMinutes, 310);
  assert.deepEqual(undecided.undecided, ["earlyStart", "lateFinish"]);
  const toRoster = recordPay(early, [decision("earlyStart", "rostered"), decision("lateFinish", "rostered")], AFTER_WEEK);
  assert.equal(toRoster.paidMinutes, 240);
  assert.equal(toRoster.startFrom, "rostered");
  assert.equal(toRoster.endFrom, "rostered");
  assert.deepEqual(toRoster.undecided, []);
  const toClock = recordPay(early, [decision("earlyStart", "clockIn"), decision("lateFinish", "clockOut")], AFTER_WEEK);
  assert.equal(toClock.paidMinutes, 310);
  // Another record's decision changes nothing here
  assert.equal(recordPay(early, [decision("earlyStart", "rostered", { timeId: "OTHER" })], AFTER_WEEK).paidMinutes, 310);
});

test("breaks of 30 minutes or more come off, shorter ones are paid rest breaks, and only the part inside the paid time", () => {
  const breaks = [
    { startAt: at(TUESDAY, "10:00"), endAt: at(TUESDAY, "10:10") },
    { startAt: at(TUESDAY, "11:00", 30), endAt: at(TUESDAY, "11:40", 10) },
  ];
  const pay = recordPay(record({ breaks }), [], AFTER_WEEK);
  // The 10 minute break is paid; the long one is 11:01 to 11:40 once rounded in the person's favour
  assert.equal(pay.unpaidBreakMinutes, 39);
  assert.equal(pay.paidMinutes, 240 - 39);
  assert.equal(PAID_BREAK_UNDER_MINUTES, 30);
  // A 20 minute rest break (Restaurant and Hospitality) is paid
  assert.equal(recordPay(record({ breaks: [{ startAt: at(TUESDAY, "10:00"), endAt: at(TUESDAY, "10:20") }] }), [], AFTER_WEEK).paidMinutes, 240);
  // A break before a rostered start that is being paid from the roster doesn't come off twice
  const before = recordPay(
    record({ inAt: at(TUESDAY, "08:00"), breaks: [{ startAt: at(TUESDAY, "08:10"), endAt: at(TUESDAY, "09:10") }], needsDecision: ["earlyStart"] }),
    [decision("earlyStart", "rostered")],
    AFTER_WEEK,
  );
  assert.equal(before.unpaidBreakMinutes, 10);
  assert.equal(before.paidMinutes, 230);
});

test("no rostered shift: nothing until approved, nothing when not approved", () => {
  const unrostered = record({ rostered: null, needsDecision: ["unrostered"] });
  assert.equal(recordPay(unrostered, [], AFTER_WEEK).status, "waitingApproval");
  assert.equal(recordPay(unrostered, [], AFTER_WEEK).paidMinutes, 0);
  assert.equal(recordPay(unrostered, [decision("unrostered", "reject")], AFTER_WEEK).status, "notApproved");
  const approved = recordPay(unrostered, [decision("unrostered", "approve")], AFTER_WEEK);
  assert.equal(approved.status, "paid");
  assert.equal(approved.paidMinutes, 240);
});

test("a break with a kind goes by its kind, whatever its length", () => {
  const during = (kind: "meal" | "rest", from: string, to: string) => ({ startAt: at(TUESDAY, from), endAt: at(TUESDAY, to), kind });
  // A 20 minute meal break is unpaid and a 45 minute rest break is paid in full
  const pay = recordPay(record({ breaks: [during("meal", "10:00", "10:20"), during("rest", "11:00", "11:45")] }), [], AFTER_WEEK);
  assert.equal(pay.unpaidBreakMinutes, 20);
  assert.equal(pay.paidMinutes, 220);
  // Clocked out while on a meal break: the break ends with the shift and none of it is paid
  const left = recordPay(record({ breaks: [during("meal", "12:30", "13:00")] }), [], AFTER_WEEK);
  assert.equal(left.paidMinutes, 210);
  // A forgotten clock out during a rest break is paid up to the finish the manager sets, a meal break is not
  const forgotten = (kind: "meal" | "rest") =>
    record({ outAt: null, status: "noClockOut", breaks: [{ startAt: at(TUESDAY, "12:00"), endAt: null, kind }], needsDecision: ["missingClockOut"] });
  const finish = [decision("missingClockOut", "setFinish", { finishAt: at(TUESDAY, "13:00") })];
  assert.equal(recordPay(forgotten("rest"), finish, AFTER_WEEK).paidMinutes, 240);
  assert.equal(recordPay(forgotten("meal"), finish, AFTER_WEEK).paidMinutes, 180);
});

test("no clock out: nothing until a finish is set, and a break still going ends at that finish", () => {
  const forgotten = record({ outAt: null, status: "noClockOut", breaks: [{ startAt: at(TUESDAY, "12:00"), endAt: null }], needsDecision: ["missingClockOut"] });
  assert.equal(recordPay(forgotten, [], AFTER_WEEK).status, "waitingFinish");
  const set = recordPay(forgotten, [decision("missingClockOut", "setFinish", { finishAt: at(TUESDAY, "15:00") })], AFTER_WEEK);
  assert.equal(set.status, "paid");
  assert.equal(set.endFrom, "setFinish");
  assert.equal(set.paidMinutes, 180);
  // Still clocked in: nothing yet. Open 16 hours: a forgotten clock out, waiting for a finish.
  const open = record({ outAt: null, status: "open" });
  assert.equal(recordPay(open, [], Date.parse(at(TUESDAY, "14:00"))).status, "stillIn");
  assert.equal(recordPay(open, [], Date.parse(at("2027-03-10", "02:00"))).status, "waitingFinish");
});

test("paid minutes are never negative, even when they left before a rostered start chosen as the pay start", () => {
  const left = record({ inAt: at(TUESDAY, "07:00"), outAt: at(TUESDAY, "08:00"), needsDecision: ["earlyStart"] });
  const pay = recordPay(left, [decision("earlyStart", "rostered")], AFTER_WEEK);
  assert.equal(pay.paidMinutes, 0);
  assert.equal(clockedShifts(SYD, [left], [decision("earlyStart", "rostered")], [], AFTER_WEEK).shifts.length, 0);
});

// clockedShifts

test("two records for one rostered shift are one shift with the gap as an unpaid break", () => {
  const first = record({ timeId: "A", inAt: at(TUESDAY, "09:00"), outAt: at(TUESDAY, "11:00") });
  const second = record({ timeId: "B", inAt: at(TUESDAY, "11:40"), outAt: at(TUESDAY, "13:00") });
  const { shifts } = clockedShifts(SYD, [second, first], [], [], AFTER_WEEK);
  assert.equal(shifts.length, 1);
  assert.deepEqual(
    { date: shifts[0]!.date, start: shifts[0]!.startTime, end: shifts[0]!.endTime, unpaid: shifts[0]!.unpaidBreakMinutes, ids: shifts[0]!.timeIds },
    { date: TUESDAY, start: "09:00", end: "13:00", unpaid: 40, ids: ["A", "B"] },
  );
  assert.equal(shifts[0]!.rosteredStartTime, "09:00");
  assert.equal(shifts[0]!.rosteredEndTime, "13:00");
});

test("a shift past midnight keeps the day it started, and the engine gets the same times", () => {
  const night = record({
    date: "2027-03-12",
    inAt: at("2027-03-12", "22:00"),
    outAt: at("2027-03-13", "02:00"),
    rostered: { date: "2027-03-12", startTime: "22:00", endTime: "02:00", unpaidBreakMinutes: 0, startAt: at("2027-03-12", "22:00"), endAt: at("2027-03-13", "02:00") },
  });
  const { shifts } = clockedShifts(SYD, [night], [], [], AFTER_WEEK);
  assert.equal(shifts[0]!.date, "2027-03-12");
  assert.equal(shifts[0]!.startTime, "22:00");
  assert.equal(shifts[0]!.endTime, "02:00");
  const fromClock = weekCents(weekInput({ records: [night], shifts: [rosterShift("2027-03-12", "22:00", "02:00")] }));
  const byHand = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: WEEK,
    dateOfBirth: "1990-05-05",
    startDate: "2020-01-01",
    employmentType: "casual",
    jurisdiction: "NSW",
    includeRegions: new Set(),
    shifts: [{ shiftDate: "2027-03-12", startTime: "22:00", endTime: "02:00", unpaidBreakMinutes: 0, rosteredStartTime: "22:00", rosteredEndTime: "02:00" }],
  });
  assert.equal(fromClock, byHand.grandTotalCents);
});

test("a clock in before midnight for a shift starting after it says the roster times couldn't be used", () => {
  const early = record({
    date: "2027-03-10",
    inAt: at(TUESDAY, "23:50"),
    outAt: at("2027-03-10", "04:00"),
    rostered: { date: "2027-03-10", startTime: "00:30", endTime: "04:00", unpaidBreakMinutes: 0, startAt: at("2027-03-10", "00:30"), endAt: at("2027-03-10", "04:00") },
    needsDecision: ["earlyStart"],
  });
  const { shifts, problems } = clockedShifts(SYD, [early], [], [], AFTER_WEEK);
  assert.equal(shifts[0]!.date, TUESDAY);
  assert.equal(shifts[0]!.rosteredStartTime, undefined);
  assert.deepEqual(problems, [{ staffId: "P1", date: "2027-03-10", kind: "rosterDayDiffers" }]);
});

test("the night the clocks go back: 10pm to 6am is 9 real hours", () => {
  // Sydney summer time ends at 3am on Sunday 4 April 2027
  const night = record({
    date: "2027-04-03",
    inAt: at("2027-04-03", "22:00"),
    outAt: new Date(Date.parse(at("2027-04-03", "22:00")) + 9 * 3600000).toISOString(),
    rostered: null,
    needsDecision: ["unrostered"],
  });
  const approve = [decision("unrostered", "approve")];
  assert.equal(recordPay(night, approve, Date.parse("2027-04-10T00:00:00Z")).paidMinutes, 540);
  const result = costClockedWeek(weekInput({ weekStart: "2027-03-29", records: [night], decisions: approve, shifts: [], nowMillis: Date.parse("2027-04-10T00:00:00Z"), today: "2027-04-10" }));
  const shift = result.cost.shifts.get(shiftKey("2027-04-03", "P1"))!;
  assert.equal(Math.round((shift.ordinaryHours + shift.overtimeHours) * 100) / 100, 9);
});

test("roster ticks carry over to the clocked shift, and a sick call shift does not", () => {
  const ticks = [rosterShift(TUESDAY, "09:00", "13:00", { extraHoursAgreed: true, noSchoolToday: true })];
  const { shifts } = clockedShifts(SYD, [record()], [], ticks, AFTER_WEEK);
  assert.equal(shifts[0]!.extraHoursAgreed, true);
  assert.equal(shifts[0]!.noSchoolToday, true);
  const away = [rosterShift(TUESDAY, "09:00", "13:00", { extraHoursAgreed: true, absence: { reason: "sick", paidLeave: true } })];
  assert.equal(clockedShifts(SYD, [record()], [], away, AFTER_WEEK).shifts[0]!.extraHoursAgreed, undefined);
});

// costClockedWeek, checked by hand against the Fast Food Level 1 rate

test("worked example 1: a casual clocked 8:51:20 to 13:04:10 is paid 4 hours 14 minutes at the casual rate", () => {
  const cents = weekCents(weekInput({ records: [record({ inAt: at(TUESDAY, "08:51", 20), outAt: at(TUESDAY, "13:04", 10) })] }));
  // 254 minutes x $34.7625 = $147.16
  near(cents, (254 / 60) * CASUAL_CENTS);
});

test("worked example 2: a part timer 30 minutes early is paid that half hour as overtime, or nothing extra once paid from the roster", () => {
  const partTimer = person({ employmentType: "partTime", standingShifts: { ...emptyStandingShifts(), "2": "T4" } });
  const early = record({ inAt: at(TUESDAY, "08:30"), needsDecision: ["earlyStart"] });
  const fromClock = weekCents(weekInput({ people: [partTimer], records: [early] }));
  // 4 ordinary hours, then 8:30 to 9:00 before the rostered start at 150% (Fast Food 20.3(b))
  near(fromClock, 4 * PERMANENT_CENTS + 0.5 * PERMANENT_CENTS * 1.5);
  const decided = weekCents(weekInput({ people: [partTimer], records: [early], decisions: [decision("earlyStart", "clockIn")] }));
  assert.equal(decided, fromClock);
  const fromRoster = weekCents(weekInput({ people: [partTimer], records: [early], decisions: [decision("earlyStart", "rostered")] }));
  near(fromRoster, 4 * PERMANENT_CENTS);
});

test("worked example 3: a 30 minute meal break instead of the rostered hour costs 30 more minutes, a 20 minute one is paid", () => {
  const roster = [rosterShift(TUESDAY, "09:00", "17:00", { unpaidBreakMinutes: 60 })];
  const rostered = { date: TUESDAY, startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 60, startAt: at(TUESDAY, "09:00"), endAt: at(TUESDAY, "17:00") };
  const thirty = record({ outAt: at(TUESDAY, "17:00"), rostered, breaks: [{ startAt: at(TUESDAY, "12:00"), endAt: at(TUESDAY, "12:30") }] });
  near(weekCents(weekInput({ shifts: roster, records: [thirty] })), 7.5 * CASUAL_CENTS);
  const twenty = record({ outAt: at(TUESDAY, "17:00"), rostered, breaks: [{ startAt: at(TUESDAY, "12:00"), endAt: at(TUESDAY, "12:20") }] });
  near(weekCents(weekInput({ shifts: roster, records: [twenty] })), 8 * CASUAL_CENTS);
  const asRostered = costRosterWeek(weekInput({ shifts: roster })).weekCents;
  near(asRostered, 7 * CASUAL_CENTS);
});

test("worked example 4: no rostered shift, approved, is paid; waiting or not approved costs nothing", () => {
  const unrostered = record({ rostered: null, inAt: at(TUESDAY, "10:00"), outAt: at(TUESDAY, "14:00"), needsDecision: ["unrostered"] });
  near(weekCents(weekInput({ shifts: [], records: [unrostered], decisions: [decision("unrostered", "approve")] })), 4 * CASUAL_CENTS);
  assert.equal(costClockedWeek(weekInput({ shifts: [], records: [unrostered] })).cost.weekCents, 0);
  assert.equal(costClockedWeek(weekInput({ shifts: [], records: [unrostered], decisions: [decision("unrostered", "reject")] })).cost.weekCents, 0);
});

test("worked example 5: a forgotten clock out with the finish set to 3pm is paid 9am to 3pm", () => {
  const forgotten = record({ outAt: null, status: "noClockOut", needsDecision: ["missingClockOut"] });
  assert.equal(costClockedWeek(weekInput({ records: [forgotten] })).cost.weekCents, 0);
  near(weekCents(weekInput({ records: [forgotten], decisions: [decision("missingClockOut", "setFinish", { finishAt: at(TUESDAY, "15:00") })] })), 6 * CASUAL_CENTS);
});

test("a week with no clock records costs nothing once it is over, and a rostered shift nobody clocked in for is listed", () => {
  const input = weekInput({ records: [] });
  assert.equal(costClockedWeek(input).cost.weekCents, 0);
  assert.deepEqual(shiftsWithNoClockIn(SYD, input.shifts, [], AFTER_WEEK), [{ staffId: "P1", date: TUESDAY }]);
  // Not yet started: not missing
  assert.deepEqual(shiftsWithNoClockIn(SYD, input.shifts, [], Date.parse(at(TUESDAY, "08:00"))), []);
  assert.deepEqual(shiftsWithNoClockIn(SYD, input.shifts, [record()], AFTER_WEEK), []);
});

test("later days in the week use the roster, so the two estimates only differ by what has happened", () => {
  const thursday = rosterShift("2027-03-11", "09:00", "13:00");
  const input = weekInput({ shifts: [rosterShift(TUESDAY, "09:00", "13:00"), thursday], today: "2027-03-10", nowMillis: Date.parse(at("2027-03-10", "12:00")) });
  const result = costClockedWeek(input);
  assert.equal(result.usesRosterForLaterDays, true);
  near(result.cost.weekCents, 8 * CASUAL_CENTS);
  // Today: someone who has clocked in uses their clock times, someone who hasn't uses the roster
  const today = costClockedWeek(weekInput({ today: TUESDAY, nowMillis: Date.parse(at(TUESDAY, "14:00")) }));
  assert.equal(today.shifts.length, 1);
  const notYet = costClockedWeek(weekInput({ records: [], today: TUESDAY, nowMillis: Date.parse(at(TUESDAY, "08:00")) }));
  near(notYet.cost.weekCents, 4 * CASUAL_CENTS);
});

test("a sick call is costed as on the roster, and never as a clocked shift", () => {
  const partTimer = person({ employmentType: "partTime", standingShifts: { ...emptyStandingShifts(), "2": "T4" } });
  const sick = [rosterShift(TUESDAY, "09:00", "13:00", { absence: { reason: "sick", paidLeave: true } })];
  const result = costClockedWeek(weekInput({ people: [partTimer], shifts: sick, records: [] }));
  near(result.cost.weekCents, 4 * PERMANENT_CENTS);
  assert.equal(result.cost.absences.size, 1);
});

test("invariants: never negative, more clocked minutes never cost less", () => {
  let previous = 0;
  for (const minutes of [0, 30, 60, 120, 240, 300, 480]) {
    const out = new Date(Date.parse(at(TUESDAY, "09:00")) + minutes * 60000).toISOString();
    const result = costClockedWeek(weekInput({ records: [record({ outAt: out })] })).cost.weekCents;
    assert.ok(result >= 0);
    assert.ok(result >= previous, `${minutes} minutes cost ${result}, less than ${previous}`);
    previous = result;
  }
});

// Review fixes, 24 Dec 2026

test("someone still clocked in, or a mistaken clock in with no shift, keeps today's roster shift in the estimate", () => {
  const open = record({ outAt: null, status: "open" });
  const stillIn = costClockedWeek(weekInput({ records: [open], today: TUESDAY, nowMillis: Date.parse(at(TUESDAY, "11:00")) }));
  near(stillIn.cost.weekCents, 4 * CASUAL_CENTS);
  assert.equal(stillIn.usesRosterForLaterDays, true);
  const mistake = record({ timeId: "M", rostered: null, inAt: at(TUESDAY, "07:00"), outAt: at(TUESDAY, "07:02"), needsDecision: ["unrostered"] });
  const withMistake = costClockedWeek(weekInput({ records: [mistake], today: TUESDAY, nowMillis: Date.parse(at(TUESDAY, "08:00")) }));
  near(withMistake.cost.weekCents, 4 * CASUAL_CENTS);
});

test("a gap under 30 minutes between two records is paid, and records more than an hour apart are separate shifts", () => {
  const first = record({ timeId: "A", outAt: at(TUESDAY, "11:00") });
  const shortGap = record({ timeId: "B", inAt: at(TUESDAY, "11:25"), outAt: at(TUESDAY, "13:00") });
  const merged = clockedShifts(SYD, [first, shortGap], [], [], AFTER_WEEK).shifts;
  assert.equal(merged.length, 1);
  assert.equal(merged[0]!.unpaidBreakMinutes, 0);
  const morning = record({ timeId: "A", outAt: at(TUESDAY, "10:00") });
  const afternoon = record({ timeId: "B", inAt: at(TUESDAY, "14:00"), outAt: at(TUESDAY, "15:00") });
  const apart = clockedShifts(SYD, [morning, afternoon], [], [], AFTER_WEEK).shifts;
  assert.equal(apart.length, 2);
  // Each is a casual shift of its own, topped up to the 3 hour minimum on its own (Fast Food 10.2)
  near(weekCents(weekInput({ records: [morning, afternoon] })), 6 * CASUAL_CENTS, 6);
});

test("an approved clock in with no shift is all outside the roster: overtime for a Fast Food full timer, ordinary for a casual", () => {
  const unrostered = record({ rostered: null, inAt: at(TUESDAY, "10:00"), outAt: at(TUESDAY, "14:00"), needsDecision: ["unrostered"] });
  const approve = [decision("unrostered", "approve")];
  const fullTimer = costClockedWeek(weekInput({ people: [person({ employmentType: "fullTime" })], shifts: [], records: [unrostered], decisions: approve }));
  assert.equal(fullTimer.cost.shifts.get(shiftKey(TUESDAY, "P1"))!.overtimeHours, 4);
  const casual = costClockedWeek(weekInput({ shifts: [], records: [unrostered], decisions: approve }));
  assert.equal(casual.cost.shifts.get(shiftKey(TUESDAY, "P1"))!.overtimeHours, 0);
});

test("extra hours agreed in writing cover the rostered shift only, never everything clocked", () => {
  const partTimer = person({ employmentType: "partTime", standingShifts: { ...emptyStandingShifts(), "2": "T4" } });
  const roster = [rosterShift(TUESDAY, "09:00", "15:00", { extraHoursAgreed: true })];
  const rostered = { date: TUESDAY, startTime: "09:00", endTime: "15:00", unpaidBreakMinutes: 0, startAt: at(TUESDAY, "09:00"), endAt: at(TUESDAY, "15:00") };
  const long = record({ rostered, outAt: at(TUESDAY, "17:00"), needsDecision: ["lateFinish"] });
  const { shifts } = clockedShifts(SYD, [long], [], roster, AFTER_WEEK);
  assert.equal(shifts[0]!.agreedPaidMinutes, 360);
  const result = costClockedWeek(weekInput({ people: [partTimer], shifts: roster, records: [long] }));
  assert.equal(result.cost.shifts.get(shiftKey(TUESDAY, "P1"))!.overtimeHours, 2);
});

test("two clocked shifts on one day share that day's agreed hours (Retail part timer)", () => {
  const retail = { ...weekInput().store, awardCode: "MA000004" as const };
  const partTimer = person({ employmentType: "partTime", classification: { awardCode: "MA000004", levelId: "L1" }, standingShifts: { ...emptyStandingShifts(), "2": "T4" } });
  const morning = record({ timeId: "A" });
  const evening = record({ timeId: "B", rostered: null, inAt: at(TUESDAY, "15:00"), outAt: at(TUESDAY, "19:00"), needsDecision: ["unrostered"] });
  const result = costClockedWeek(weekInput({ store: retail, people: [partTimer], records: [morning, evening], decisions: [decision("unrostered", "approve", { timeId: "B" })] }));
  assert.equal(result.cost.shifts.get(shiftKey(TUESDAY, "P1"))!.overtimeHours, 4);
});

test("a shift clocked across the clocks going back is flagged", () => {
  const night = record({
    date: "2027-04-03",
    inAt: at("2027-04-03", "22:00"),
    outAt: new Date(Date.parse(at("2027-04-03", "22:00")) + 9 * 3600000).toISOString(),
    rostered: null,
    needsDecision: ["unrostered"],
  });
  const { problems } = clockedShifts(SYD, [night], [decision("unrostered", "approve")], [], Date.parse("2027-04-10T00:00:00Z"));
  assert.deepEqual(problems, [{ staffId: "P1", date: "2027-04-03", kind: "clocksChanged" }]);
});

test("a shift clocked in just before midnight for the first day of the next week is costed in the week it started", () => {
  const monday = "2027-03-15";
  const early = record({
    date: monday,
    inAt: at("2027-03-14", "23:50"),
    outAt: at(monday, "06:00"),
    rostered: { date: monday, startTime: "00:00", endTime: "06:00", unpaidBreakMinutes: 0, startAt: at(monday, "00:00"), endAt: at(monday, "06:00") },
    needsDecision: [],
  });
  const thisWeek = costClockedWeek(weekInput({ shifts: [], records: [early] }));
  assert.equal(thisWeek.shifts.length, 1);
  assert.ok(thisWeek.cost.weekCents > 0);
  const nextWeek = costClockedWeek(weekInput({ weekStart: monday, shifts: [rosterShift(monday, "00:00", "06:00")], records: [early] }));
  assert.equal(nextWeek.cost.weekCents, 0);
  assert.ok(nextWeek.problems.some((problem) => problem.kind === "otherWeek"));
});
test("the edit form's sum rounds like the pay: seconds never cost anyone a minute", () => {
  const times = { inAt: "2027-03-08T22:00:10.000Z", outAt: "2027-03-09T05:59:50.000Z", breaks: [{ startAt: "2027-03-09T01:00:00.000Z", endAt: "2027-03-09T01:30:00.000Z", kind: "meal" as const }] };
  assert.deepEqual(workOfTimes(times), { spanMinutes: 480, unpaidMinutes: 30, workMinutes: 450 });
});

// Working through the roster's unpaid break (sources.md "Working through an unpaid break")

const LUNCH_ROSTER = { date: TUESDAY, startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30, startAt: at(TUESDAY, "09:00"), endAt: at(TUESDAY, "17:00") };
const meal = (from: string, to: string, fromSeconds = 0, toSeconds = 0) => ({ kind: "meal" as const, startAt: at(TUESDAY, from, fromSeconds), endAt: at(TUESDAY, to, toSeconds) });
function lunchWeek(changes: Partial<PayClockRecord>, employmentType: "fullTime" | "partTime" | "casual" = "fullTime", more: Partial<ClockedWeekInput> = {}): ClockedWeekInput {
  return weekInput({
    people: [person({ employmentType })],
    shifts: [rosterShift(TUESDAY, "09:00", "17:00", { unpaidBreakMinutes: 30 })],
    records: [record({ outAt: at(TUESDAY, "17:00"), rostered: LUNCH_ROSTER, ...changes })],
    ...more,
  });
}

test("a worked through break is overtime for a full timer and normal hours for a casual, and the words say which", () => {
  const full = workedBreakOf(costClockedWeek(lunchWeek({})), "T1")!;
  assert.deepEqual(full, { minutes: 30, plannedMinutes: 30, overtimeMinutes: 30, confirmed: false });
  const answered = workedBreakOf(costClockedWeek(lunchWeek({}, "fullTime", { decisions: [{ timeId: "T1", kind: "noMealBreak", choice: "notGiven", finishAt: null }] })), "T1")!;
  assert.equal(workedBreakWords(answered), "Worked through their 30m unpaid break. Those minutes are paid as overtime");
  assert.equal(workedBreakWords(full), "Their 30m unpaid break wasn't clocked. Those minutes are paid as overtime");
  const casual = workedBreakOf(costClockedWeek(lunchWeek({}, "casual")), "T1")!;
  assert.equal(casual.overtimeMinutes, 0);
  assert.equal(workedBreakWords(casual), "Their 30m unpaid break wasn't clocked. Those minutes are paid as normal hours");
});

test("a break that was taken changes nothing, even when seconds make it look a minute short", () => {
  assert.equal(workedBreakOf(costClockedWeek(lunchWeek({ breaks: [meal("12:00", "12:30")] })), "T1"), null);
  assert.equal(workedBreakOf(costClockedWeek(lunchWeek({ breaks: [meal("12:00", "12:30", 20, 5)] })), "T1"), null);
});

test("a break cut short counts only the minutes worked", () => {
  const short = workedBreakOf(costClockedWeek(lunchWeek({ breaks: [meal("12:00", "12:18")] })), "T1")!;
  assert.deepEqual(short, { minutes: 12, plannedMinutes: 30, overtimeMinutes: 12, confirmed: false });
  assert.equal(workedBreakWords(short), "Took 18m of their 30m unpaid break and worked the other 12m. Those minutes are paid as overtime");
});

test("starting late uses up a worked through break: nothing went past the rostered hours", () => {
  const late = costClockedWeek(lunchWeek({ inAt: at(TUESDAY, "09:30") }));
  assert.equal(late.cost.shifts.get(`${TUESDAY}|P1`)!.overtimeHours, 0);
  assert.equal(workedBreakOf(late, "T1"), null);
  const partly = workedBreakOf(costClockedWeek(lunchWeek({ inAt: at(TUESDAY, "09:20") })), "T1")!;
  assert.equal(partly.overtimeMinutes, 10);
  assert.match(workedBreakWords(partly), /10m of that is paid as overtime$/);
});

test("a long rest break under the wrong button is not a worked through break", () => {
  const rest = { kind: "rest" as const, startAt: at(TUESDAY, "12:00"), endAt: at(TUESDAY, "12:30") };
  assert.equal(workedBreakOf(costClockedWeek(lunchWeek({ breaks: [rest] })), "T1"), null);
  // An ordinary 10 minute rest break is not their meal break
  const short = { ...rest, endAt: at(TUESDAY, "12:10") };
  assert.equal(workedBreakOf(costClockedWeek(lunchWeek({ breaks: [short] })), "T1")!.minutes, 30);
});

test("clocking out for lunch instead of pressing Meal break counts as the break", () => {
  const morning = record({ outAt: at(TUESDAY, "12:00"), rostered: LUNCH_ROSTER });
  const afternoon = (from: string) => record({ timeId: "T2", inAt: at(TUESDAY, from), outAt: at(TUESDAY, "17:00"), rostered: LUNCH_ROSTER });
  const base = lunchWeek({});
  // Half an hour away, and two hours away (two separate shifts for the engine)
  for (const from of ["12:30", "14:00"]) {
    const week = costClockedWeek({ ...base, records: [morning, afternoon(from)] });
    assert.deepEqual([workedBreakOf(week, "T1"), workedBreakOf(week, "T2")], [null, null], from);
  }
});

test("going home early or an afternoon not in yet is never called a worked through break", () => {
  assert.equal(workedBreakOf(costClockedWeek(lunchWeek({ outAt: at(TUESDAY, "11:00") })), "T1"), null);
  const morning = record({ outAt: at(TUESDAY, "12:00"), rostered: LUNCH_ROSTER });
  const forgotten = record({ timeId: "T2", inAt: at(TUESDAY, "12:30"), outAt: null, status: "noClockOut", rostered: LUNCH_ROSTER });
  assert.equal(workedBreakOf(costClockedWeek({ ...lunchWeek({}), records: [morning, forgotten] }), "T1"), null);
});

test("exactly 30 minutes clocked out is a full break, whatever the seconds", () => {
  for (const awardCode of ["MA000004", "MA000119"] as const) {
    const base = lunchWeek({});
    const morning = record({ outAt: at(TUESDAY, "12:00", 30), rostered: LUNCH_ROSTER });
    const afternoon = record({ timeId: "T2", inAt: at(TUESDAY, "12:30", 30), outAt: at(TUESDAY, "17:00"), rostered: LUNCH_ROSTER });
    const week = costClockedWeek({ ...base, store: { ...base.store, awardCode }, people: [person({ employmentType: "fullTime", classification: { awardCode, levelId: "L1" } })], records: [morning, afternoon] });
    assert.equal(workedBreakOf(week, "T2"), null);
    assert.equal(mealBreakExtraOf(week, "T2"), null);
    assert.equal(week.shifts[0]!.unpaidBreakMinutes, 29);
    assert.equal(week.cost.people[0]!.status, "costed");
    assert.equal(week.cost.shifts.get(`${TUESDAY}|P1`)!.overtimeHours, 0);
  }
});

test("a Retail shiftworker's break is paid already, so nothing is said about it", () => {
  const night = { date: TUESDAY, startTime: "22:00", endTime: "06:00", unpaidBreakMinutes: 30, startAt: at(TUESDAY, "22:00"), endAt: at("2027-03-10", "06:00") };
  const base = lunchWeek({ inAt: night.startAt, outAt: night.endAt, rostered: night });
  const week = costClockedWeek({ ...base, store: { ...base.store, awardCode: "MA000004" }, people: [person({ employmentType: "fullTime", isShiftworker: true, classification: { awardCode: "MA000004", levelId: "L1" } })] });
  assert.equal(week.cost.people[0]!.status, "costed");
  assert.equal(workedBreakOf(week, "T1"), null);
});

test("time past the span is never counted again as the worked break", () => {
  // Retail full timer on 1pm to 9pm, half an hour late, no break, finished 9:30pm: only the half hour past 9pm is overtime
  const evening = { date: TUESDAY, startTime: "13:00", endTime: "21:00", unpaidBreakMinutes: 30, startAt: at(TUESDAY, "13:00"), endAt: at(TUESDAY, "21:00") };
  const base = lunchWeek({ inAt: at(TUESDAY, "13:30"), outAt: at(TUESDAY, "21:30"), rostered: evening });
  const week = costClockedWeek({ ...base, store: { ...base.store, awardCode: "MA000004" }, people: [person({ employmentType: "fullTime", classification: { awardCode: "MA000004", levelId: "L1" } })] });
  const shift = week.cost.shifts.get(`${TUESDAY}|P1`)!;
  assert.deepEqual([shift.ordinaryHours, shift.overtimeHours], [7.5, 0.5]);
});

test("lateness that exactly cancels the break leaves no crumb of overtime", () => {
  // 7h 20m paid on the roster (a third of an hour doesn't divide evenly), and exactly that worked
  const odd = { date: TUESDAY, startTime: "14:00", endTime: "21:50", unpaidBreakMinutes: 30, startAt: at(TUESDAY, "14:00"), endAt: at(TUESDAY, "21:50") };
  const early = { date: "2027-03-10", startTime: "05:30", endTime: "11:30", unpaidBreakMinutes: 0, startAt: at("2027-03-10", "05:30"), endAt: at("2027-03-10", "11:30") };
  const base = lunchWeek({});
  const week = costClockedWeek({
    ...base,
    store: { ...base.store, awardCode: "MA000119" },
    people: [person({ employmentType: "fullTime", classification: { awardCode: "MA000119", levelId: "L1" } })],
    records: [record({ inAt: at(TUESDAY, "14:30"), outAt: at(TUESDAY, "21:50"), rostered: odd }), record({ timeId: "T2", date: "2027-03-10", inAt: early.startAt, outAt: early.endAt, rostered: early })],
  });
  assert.equal(week.cost.shifts.get(`${TUESDAY}|P1`)!.overtimeHours, 0);
  assert.equal(week.cost.shifts.get("2027-03-10|P1")!.overtimeHours, 0);
});

test("a Fast Food part timer past their agreed day is told the same way", () => {
  const usual = { ...emptyStandingShifts(), "2": "T8" as string | null };
  const more = { people: [person({ employmentType: "partTime", standingShifts: usual })], templatePaidMinutes: new Map([["T8", 450]]) };
  assert.equal(workedBreakOf(costClockedWeek(lunchWeek({}, "partTime", more)), "T1")!.overtimeMinutes, 30);
});

test("working more of the break never costs less", () => {
  for (const employmentType of ["fullTime", "partTime", "casual"] as const) {
    let last = 0;
    for (let taken = 30; taken >= 0; taken -= 1) {
      const breaks = taken === 0 ? [] : [meal("12:00", `12:${String(taken).padStart(2, "0")}`)];
      const cents = weekCents(lunchWeek({ breaks }, employmentType));
      assert.ok(cents >= last, `${employmentType} with ${taken} minutes taken: ${cents} after ${last}`);
      last = cents;
    }
  }
});

test("clock ins that cost nothing yet are listed, so the page can say why the cost looks low", () => {
  const NOW = Date.parse(at(TUESDAY, "11:00"));
  const open = { outAt: null, status: "open" as const };
  const live = (changes: Partial<ClockedWeekInput>) => costClockedWeek(weekInput({ today: TUESDAY, nowMillis: NOW, ...changes })).notCountedYet;
  // Rostered and still in: the roster stands in for them
  assert.deepEqual(live({ records: [record(open)] }), { stillIn: [], waiting: [] });
  // Rostered when they clocked in, but the shift was taken off, or marked as a sick call, since
  assert.deepEqual(live({ records: [record(open)], shifts: [] }), { stillIn: [TUESDAY], waiting: [] });
  const sick = rosterShift(TUESDAY, "09:00", "13:00", { absence: { reason: "sick", paidLeave: false } } as Partial<RosterCostShift>);
  assert.deepEqual(live({ records: [record(open)], shifts: [sick] }), { stillIn: [TUESDAY], waiting: [] });
  // The morning is finished, the afternoon is open, and the shift was taken off
  const morning = record({ outAt: at(TUESDAY, "10:00") });
  const back = record({ ...open, timeId: "T2", inAt: at(TUESDAY, "10:40") });
  assert.deepEqual(live({ records: [morning, back], shifts: [] }), { stillIn: [TUESDAY], waiting: [] });
  assert.deepEqual(live({ records: [record({ ...open, rostered: null, needsDecision: ["unrostered"] })] }), { stillIn: [TUESDAY], waiting: [] });
  // Nothing would ever be added for someone Eebra can't cost, or who left the Staff list
  assert.deepEqual(live({ records: [record({ ...open, rostered: null })], people: [person({ classification: null })] }), { stillIn: [], waiting: [] });
  assert.deepEqual(live({ records: [record({ ...open, rostered: null })], people: [] }), { stillIn: [], waiting: [] });
  // Finished with no shift, until a manager answers
  const unrostered = record({ rostered: null, needsDecision: ["unrostered"] });
  assert.deepEqual(live({ records: [unrostered], nowMillis: AFTER_WEEK }), { stillIn: [], waiting: [TUESDAY] });
  assert.deepEqual(live({ records: [unrostered], decisions: [decision("unrostered", "approve")], nowMillis: AFTER_WEEK }), { stillIn: [], waiting: [] });
  assert.equal(notCountedYetWords({ stillIn: [], waiting: [] }), null);
  assert.equal(notCountedYetWords({ stillIn: [TUESDAY], waiting: [] }), "1 person's time since they last clocked in isn't counted yet");
  assert.equal(notCountedYetWords({ stillIn: [TUESDAY, TUESDAY], waiting: [TUESDAY] }), "2 people's time since they last clocked in and 1 clock time waiting for an answer aren't counted yet");
});

test("someone back in on the same rostered shift is costed for the part they worked until they finish", () => {
  const morning = record({ outAt: at(TUESDAY, "12:30") });
  const back = record({ timeId: "T2", inAt: at(TUESDAY, "12:50"), outAt: null, status: "open" });
  const now = { today: TUESDAY, nowMillis: Date.parse(at(TUESDAY, "12:55")) };
  const out = weekCents(weekInput({ ...now, records: [morning] }));
  const during = costClockedWeek(weekInput({ ...now, records: [morning, back] }));
  assert.equal(during.cost.weekCents, out);
  assert.deepEqual(during.notCountedYet, { stillIn: [TUESDAY], waiting: [] });
  assert.equal(during.standingIn.size, 0);
  // Once they finish, both parts are one shift
  const done = costClockedWeek(weekInput({ records: [morning, { ...back, outAt: at(TUESDAY, "14:00"), status: "closed" }] }));
  assert.deepEqual(done.shifts.flatMap((shift) => shift.timeIds), ["T1", "T2"]);
  assert.ok(done.cost.weekCents > out);
});

test("a different shift worked earlier the same day stays counted beside the one they are on now", () => {
  const evening = { date: TUESDAY, startTime: "17:00", endTime: "21:00", unpaidBreakMinutes: 0, startAt: at(TUESDAY, "17:00"), endAt: at(TUESDAY, "21:00") };
  const open = record({ timeId: "T2", inAt: at(TUESDAY, "17:00"), outAt: null, status: "open", rostered: evening });
  const input = weekInput({ today: TUESDAY, nowMillis: Date.parse(at(TUESDAY, "18:00")), shifts: [rosterShift(TUESDAY, "17:00", "21:00")], records: [record(), open] });
  const week = costClockedWeek(input);
  assert.deepEqual(week.shifts.flatMap((shift) => shift.timeIds), ["T1"]);
  assert.deepEqual([...week.standingIn], [`${input.people[0]!.staffId}|${TUESDAY}`]);
  assert.deepEqual(week.notCountedYet, { stillIn: [], waiting: [] });
  assert.equal(week.cost.weekCents, weekCents(weekInput({ records: [record()] })) + costRosterWeek(input).weekCents);
});

test("back in after midnight on the week's first shift is counted once across both weeks", () => {
  // Rostered Monday midnight to 8am, in at Sunday 11:50pm, out at 4am, back at 4:40am
  const SUNDAY = addDays(WEEK, -1);
  const rostered = { date: WEEK, startTime: "00:00", endTime: "08:00", unpaidBreakMinutes: 0, startAt: at(WEEK, "00:00"), endAt: at(WEEK, "08:00") };
  const first = record({ date: SUNDAY, inAt: at(SUNDAY, "23:50"), outAt: at(WEEK, "04:00"), rostered });
  const back = record({ timeId: "T2", date: WEEK, inAt: at(WEEK, "04:40"), outAt: null, status: "open", rostered });
  const both = { shifts: [rosterShift(WEEK, "00:00", "08:00")], records: [first, back], today: WEEK, nowMillis: Date.parse(at(WEEK, "05:00")) };
  assert.equal(weekCents(weekInput(both)), 0);
  assert.ok(weekCents(weekInput({ ...both, weekStart: addDays(WEEK, -7) })) > 0);
});

test("back in after a manager changed the shift's times to match is still the same shift", () => {
  // Rostered 9am, came at 8am and left at 11am, then the box became 8am to 2pm
  const early = record({ inAt: at(TUESDAY, "08:00"), outAt: at(TUESDAY, "11:00") });
  const changed = { date: TUESDAY, startTime: "08:00", endTime: "14:00", unpaidBreakMinutes: 0, startAt: at(TUESDAY, "08:00"), endAt: at(TUESDAY, "14:00") };
  const back = record({ timeId: "T2", inAt: at(TUESDAY, "11:20"), outAt: null, status: "open", rostered: changed });
  const input = weekInput({ today: TUESDAY, nowMillis: Date.parse(at(TUESDAY, "12:00")), shifts: [rosterShift(TUESDAY, "08:00", "14:00")], records: [early, back] });
  assert.equal(weekCents(input), weekCents({ ...input, records: [early] }));
});

test("staying a minute over one shift into another doesn't hide the second one", () => {
  const later = { date: TUESDAY, startTime: "13:00", endTime: "21:00", unpaidBreakMinutes: 0, startAt: at(TUESDAY, "13:00"), endAt: at(TUESDAY, "21:00") };
  const open = record({ timeId: "T2", inAt: at(TUESDAY, "13:06"), outAt: null, status: "open", rostered: later });
  const input = weekInput({ today: TUESDAY, nowMillis: Date.parse(at(TUESDAY, "14:00")), shifts: [rosterShift(TUESDAY, "13:00", "21:00")], records: [record({ outAt: at(TUESDAY, "13:01") }), open] });
  assert.equal(costClockedWeek(input).rosterKept.length, 1);
  assert.deepEqual(costClockedWeek(input).notCountedYet.stillIn, []);
});

// The two nights a year the clocks change. Sydney: forward at 2am on Sunday 4 October 2026, back at 3am on Sunday 4 April 2027.

function changeNight(date: string, from: string, to: string, changes: Partial<PayClockRecord> = {}): ClockedWeekInput {
  const next = addDays(date, 1);
  const rostered = { date, startTime: "22:00", endTime: "06:00", unpaidBreakMinutes: 30, startAt: at(date, "22:00"), endAt: at(next, "06:00") };
  return weekInput({
    weekStart: addDays(date, -5),
    today: addDays(date, 5),
    nowMillis: Date.parse(at(addDays(date, 5), "12:00")),
    people: [person({ employmentType: "fullTime" })],
    shifts: [rosterShift(date, "22:00", "06:00", { unpaidBreakMinutes: 30 })],
    records: [record({ date, inAt: at(date, from), outAt: at(next, to), rostered, ...changes })],
  });
}
const nightCost = (input: ClockedWeekInput) => costClockedWeek(input).cost.shifts.get(shiftKey(input.shifts[0]!.date, "P1"))!;

test("a worked break is overtime on the night the clocks go forward too", () => {
  const night = changeNight("2026-10-03", "22:00", "06:00");
  // 10pm to 6am is 7 real hours that night, 6h 30m of them rostered as paid
  assert.deepEqual([nightCost(night).ordinaryHours, nightCost(night).overtimeHours], [6.5, 0.5]);
  assert.equal(workedBreakOf(costClockedWeek(night), "T1")!.overtimeMinutes, 30);
});

test("on the night the clocks go back, leaving early uses up a worked break as on any night", () => {
  const whole = nightCost(changeNight("2027-04-03", "22:00", "06:00"));
  assert.deepEqual([whole.ordinaryHours, whole.overtimeHours], [8.5, 0.5]);
  const early = nightCost(changeNight("2027-04-03", "22:00", "05:30"));
  assert.deepEqual([early.ordinaryHours, early.overtimeHours], [8.5, 0]);
  assert.equal(workedBreakOf(costClockedWeek(changeNight("2027-04-03", "22:00", "05:30")), "T1"), null);
});

test("extra hours agreed in writing for a shift cover all of it on the night the clocks go back", () => {
  const people = [person({ employmentType: "partTime", standingShifts: { ...emptyStandingShifts(), "6": "T4" } })];
  const shifts = [rosterShift("2027-04-03", "22:00", "06:00", { extraHoursAgreed: true })];
  const input = { ...changeNight("2027-04-03", "22:00", "06:00", { rostered: { date: "2027-04-03", startTime: "22:00", endTime: "06:00", unpaidBreakMinutes: 0, startAt: at("2027-04-03", "22:00"), endAt: at("2027-04-04", "06:00") } }), people, shifts };
  assert.equal(costRosterWeek(input).shifts.get(shiftKey("2027-04-03", "P1"))!.overtimeHours, 0);
  assert.deepEqual([nightCost(input).ordinaryHours, nightCost(input).overtimeHours], [9, 0]);
});

test("coming back after a forgotten clock out never counts the roster on top of the part already worked", () => {
  const rostered = { date: TUESDAY, startTime: "06:00", endTime: "22:00", unpaidBreakMinutes: 0, startAt: at(TUESDAY, "06:00"), endAt: at(TUESDAY, "22:00") };
  // Clocked in at 5am, never out, so a manager set 10am. Back at 9:05pm on the same shift.
  const forgotten = record({ inAt: at(TUESDAY, "05:00"), outAt: null, status: "noClockOut", rostered, needsDecision: ["missingClockOut"] });
  const back = record({ timeId: "T2", inAt: at(TUESDAY, "21:05"), outAt: null, status: "open", rostered });
  const finish = decision("missingClockOut", "setFinish", { finishAt: at(TUESDAY, "10:00") });
  const input = weekInput({ shifts: [rosterShift(TUESDAY, "06:00", "22:00")], records: [forgotten, back], decisions: [finish], today: TUESDAY, nowMillis: Date.parse(at(TUESDAY, "21:30")) });
  const week = costClockedWeek(input);
  // 5 hours, with 15% of the permanent rate on top before 6am
  near(week.cost.weekCents, 5 * CASUAL_CENTS + 0.15 * PERMANENT_CENTS);
  assert.deepEqual(week.notCountedYet, { stillIn: [TUESDAY], waiting: [] });
  // Until a manager sets that finish, nothing of it is counted, so the roster still stands in
  assert.equal(costClockedWeek({ ...input, decisions: [] }).standingIn.size, 1);
});

// Engine audit gate for the nights the clocks change (27 Dec 2026): each hand costed by two checkers
// working alone, from the award text only. See "Working through an unpaid break" in sources.md. All rostered 10pm to 6am.
const CLOCK_CHANGE_SHIFTS: { id: string; award: "MA000003" | "MA000119" | "MA000009"; type: "fullTime" | "partTime" | "casual"; date: string; out: string; unpaid: number; agreed?: boolean; hand: [ordinary: number, overtime: number, dollars: number] }[] = [
  { id: "CC1 Fast Food full time, forward, break worked", award: "MA000003", type: "fullTime", date: "2026-10-03", out: "06:00", unpaid: 30, hand: [6.5, 0.5, 253.76625] },
  { id: "CC2 Restaurant full time, forward, break worked", award: "MA000119", type: "fullTime", date: "2026-10-03", out: "06:00", unpaid: 30, hand: [6.5, 0.5, 286.6925] },
  { id: "CC3 Hospitality full time, forward, break worked", award: "MA000009", type: "fullTime", date: "2026-10-03", out: "06:00", unpaid: 30, hand: [6.5, 0.5, 286.6925] },
  { id: "CC4 Fast Food casual, forward, break worked", award: "MA000003", type: "casual", date: "2026-10-03", out: "06:00", unpaid: 30, hand: [7, 0, 292.005] },
  { id: "CC5 Restaurant full time, back, break worked and left 30 minutes early", award: "MA000119", type: "fullTime", date: "2027-04-03", out: "05:30", unpaid: 30, hand: [8.5, 0, 342.6325] },
  // On an agreed 8h 30m day. With the usual 7h 36m day the engine counts the rest of that night as overtime too.
  { id: "CC6 Hospitality full time, back, break worked", award: "MA000009", type: "fullTime", date: "2027-04-03", out: "06:00", unpaid: 30, hand: [8.5, 0.5, 370.6025] },
  { id: "CC7 Fast Food part time, back, extra hours agreed in writing", award: "MA000003", type: "partTime", date: "2027-04-03", out: "06:00", unpaid: 0, agreed: true, hand: [9, 0, 312.8625] },
  { id: "CC8 Restaurant casual, back, break worked and left 30 minutes early", award: "MA000119", type: "casual", date: "2027-04-03", out: "05:30", unpaid: 30, hand: [8.5, 0, 402.06875] },
];

for (const one of CLOCK_CHANGE_SHIFTS) {
  test(`Clock change night ${one.id}`, () => {
    const next = addDays(one.date, 1);
    const rostered = { date: one.date, startTime: "22:00", endTime: "06:00", unpaidBreakMinutes: one.unpaid, startAt: at(one.date, "22:00"), endAt: at(next, "06:00") };
    const input = {
      ...changeNight(one.date, "22:00", one.out, { rostered }),
      store: { ...weekInput().store, awardCode: one.award },
      people: [
        person({
          employmentType: one.type,
          classification: { awardCode: one.award, levelId: one.award === "MA000003" ? "L1" : "L3" },
          ...(one.award === "MA000009" && one.date === "2027-04-03" ? { fullTimeDailyMinutes: 510 } : {}),
          ...(one.agreed ? { standingShifts: { ...emptyStandingShifts(), "6": "T4" } } : {}),
        }),
      ],
      shifts: [rosterShift(one.date, "22:00", "06:00", { unpaidBreakMinutes: one.unpaid, extraHoursAgreed: one.agreed })],
      // Offered a meal break and declined, so the extra for a missed one isn't part of this
      decisions: [decision("noMealBreak", "declined")],
    };
    const cost = nightCost(input);
    assert.deepEqual([Math.round(cost.ordinaryHours * 1e6) / 1e6, Math.round(cost.overtimeHours * 1e6) / 1e6], one.hand.slice(0, 2));
    near(cost.totalCents, one.hand[2] * 100);
  });
}

test("a shift that starts or finishes inside the hour that happens twice keeps the right overtime", () => {
  const night = (date: string, from: string, to: string, unpaid: number, out: string, ticks: Partial<RosterCostShift> = {}, who = {}) => {
    const end = to > from ? date : addDays(date, 1);
    const rostered = { date, startTime: from, endTime: to, unpaidBreakMinutes: unpaid, startAt: at(date, from), endAt: at(end, to) };
    const input = changeNight(date, from, to, { rostered, inAt: at(date, from), outAt: at(end, out) });
    return { ...input, people: [person({ employmentType: "fullTime", ...who })], shifts: [rosterShift(date, from, to, { unpaidBreakMinutes: unpaid, ...ticks })] };
  };
  // Sunday 2:30am (the first one) to 10am, worked straight through: the half hour break is overtime
  assert.equal(nightCost(night("2027-04-04", "02:30", "10:00", 30, "10:00")).overtimeHours, 0.5);
  // 10pm to 2:30am, left at the first 2:15am: only a quarter hour past the four paid
  assert.equal(nightCost(night("2027-04-03", "22:00", "02:30", 30, "02:15")).overtimeHours, 0.25);
  // Agreed in writing and worked exactly: no overtime, on the roster or from the clock
  const agreed = night("2027-04-03", "22:00", "02:30", 0, "02:30", { extraHoursAgreed: true }, { employmentType: "partTime" });
  assert.equal(nightCost(agreed).overtimeHours, 0);
  assert.equal(nightCost(agreed).totalCents, costRosterWeek(agreed).shifts.get(shiftKey("2027-04-03", "P1"))!.totalCents);
});

test("a part that pays nothing doesn't take the roster away from someone who came back", () => {
  const day = "2027-01-13";
  const rostered = { date: day, startTime: "06:00", endTime: "22:00", unpaidBreakMinutes: 30, startAt: at(day, "06:00"), endAt: at(day, "22:00") };
  const input = weekInput({
    weekStart: addDays(day, -2),
    today: day,
    nowMillis: Date.parse(at(day, "21:30")),
    people: [person({ employmentType: "casual" })],
    shifts: [rosterShift(day, "06:00", "22:00", { unpaidBreakMinutes: 30 })],
    records: [
      record({ date: day, inAt: at(day, "05:00"), outAt: null, status: "noClockOut", rostered }),
      record({ timeId: "T2", date: day, inAt: at(day, "21:05"), outAt: null, status: "open", rostered }),
    ],
    decisions: [decision("missingClockOut", "setFinish", { finishAt: at(day, "05:45") }), decision("earlyStart", "rostered")],
  });
  assert.equal(costClockedWeek(input).standingIn.has(`P1|${day}`), true);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { costWeek } from "./awards/week-cost.ts";
import {
  PAID_BREAK_UNDER_MINUTES,
  clockedShifts,
  costClockedWeek,
  recordPay,
  shiftsWithNoClockIn,
  type ClockedWeekInput,
  type PayClockRecord,
  type PayDecision,
} from "./clock-pay.ts";
import { utcFromLocal } from "./kiosk.ts";
import { costRosterWeek, shiftKey, type RosterCostPerson, type RosterCostShift } from "./roster-cost.ts";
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
    rostered: { date: TUESDAY, startTime: "09:00", endTime: "13:00", startAt: at(TUESDAY, "09:00"), endAt: at(TUESDAY, "13:00") },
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

test("breaks of 20 minutes or more come off, shorter ones are paid rest breaks, and only the part inside the paid time", () => {
  const breaks = [
    { startAt: at(TUESDAY, "10:00"), endAt: at(TUESDAY, "10:10") },
    { startAt: at(TUESDAY, "11:00", 30), endAt: at(TUESDAY, "11:30", 10) },
  ];
  const pay = recordPay(record({ breaks }), [], AFTER_WEEK);
  // The 10 minute break is paid; the long one is 11:01 to 11:30 once rounded in the person's favour
  assert.equal(pay.unpaidBreakMinutes, 29);
  assert.equal(pay.paidMinutes, 240 - 29);
  assert.equal(PAID_BREAK_UNDER_MINUTES, 20);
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
    rostered: { date: "2027-03-12", startTime: "22:00", endTime: "02:00", startAt: at("2027-03-12", "22:00"), endAt: at("2027-03-13", "02:00") },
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
    rostered: { date: "2027-03-10", startTime: "00:30", endTime: "04:00", startAt: at("2027-03-10", "00:30"), endAt: at("2027-03-10", "04:00") },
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

test("worked example 3: a 20 minute meal break instead of the rostered 30 costs 10 more minutes, a 15 minute one is paid", () => {
  const roster = [rosterShift(TUESDAY, "09:00", "17:00", { unpaidBreakMinutes: 30 })];
  const rostered = { date: TUESDAY, startTime: "09:00", endTime: "17:00", startAt: at(TUESDAY, "09:00"), endAt: at(TUESDAY, "17:00") };
  const twenty = record({ outAt: at(TUESDAY, "17:00"), rostered, breaks: [{ startAt: at(TUESDAY, "12:00"), endAt: at(TUESDAY, "12:20") }] });
  near(weekCents(weekInput({ shifts: roster, records: [twenty] })), (460 / 60) * CASUAL_CENTS);
  const fifteen = record({ outAt: at(TUESDAY, "17:00"), rostered, breaks: [{ startAt: at(TUESDAY, "12:00"), endAt: at(TUESDAY, "12:15") }] });
  near(weekCents(weekInput({ shifts: roster, records: [fifteen] })), 8 * CASUAL_CENTS);
  const asRostered = costRosterWeek(weekInput({ shifts: roster })).weekCents;
  near(asRostered, 7.5 * CASUAL_CENTS);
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

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clashWith,
  historyLines,
  inForce,
  lateMealBreakOf,
  mealBreakExtraFrom,
  planMealBreakAdded,
  planTimes,
  questionsFor,
  readCorrectionReason,
  readTypedTimes,
  startsNearDay,
  typedFrom,
  type ClockTimes,
  type SavedClockRecord,
  type TimeAnswer,
  type TimeCorrection,
  type TypedTimes,
} from "./clock-corrections.ts";
import { clockTimesWords } from "./clock-inbox.ts";
import { costClockedWeek, mealBreakExtraOf, mealBreakExtraWords, recordPay, shiftsWithNoClockIn, type ClockedWeekInput, type PayClockRecord, type PayDecision } from "./clock-pay.ts";
import { utcFromLocal } from "./kiosk.ts";
import { costRosterWeek, plainHourlyCents, type RosterCostPerson } from "./roster-cost.ts";
import { NO_WAGE_EXTRAS } from "./staff-wage-settings.ts";
import { emptyStandingShifts } from "./standing-shifts.ts";
import { payrollExport, costReportWeeks, summarisePeriod, costCsv } from "./wage-report.ts";

const SYD = "Australia/Sydney" as const;
const WEEK = "2027-03-08";
const TUE = "2027-03-09";
const WED = "2027-03-10";
const NOW = Date.parse("2027-03-20T00:00:00Z");

function at(date: string, time: string, seconds = 0): string {
  return new Date(utcFromLocal(SYD, date, time) + seconds * 1000).toISOString();
}

function saved(extra: Partial<SavedClockRecord> = {}): SavedClockRecord {
  return {
    date: TUE,
    staffId: "P1",
    timeId: "T1",
    inAt: at(TUE, "08:40", 23),
    breaks: [],
    outAt: at(TUE, "17:03", 40),
    status: "closed",
    rostered: { date: TUE, startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30, startAt: at(TUE, "09:00"), endAt: at(TUE, "17:00") },
    needsDecision: ["earlyStart"],
    ...extra,
  };
}

const timesOf = (record: SavedClockRecord): ClockTimes => ({ inAt: record.inAt, outAt: record.outAt, breaks: record.breaks });

function fix(number: number, before: ClockTimes, after: ClockTimes | null, extra: Partial<TimeCorrection> = {}): TimeCorrection {
  return { timeId: "T1", number, at: `2027-03-1${number}T00:00:00.000Z`, byEmail: "boss@x.au", reason: "Forgot", before, beforeNotWorked: false, after, ...extra };
}

function answer(kind: TimeAnswer["kind"], choice: TimeAnswer["choice"], extra: Partial<TimeAnswer> = {}): TimeAnswer {
  return { timeId: "T1", kind, choice, finishAt: null, ...extra };
}

function typed(extra: Partial<TypedTimes> = {}): TypedTimes {
  return { startDate: TUE, startTime: "09:00", finishDate: TUE, finishTime: "17:00", breaks: [], ...extra };
}

test("a record nobody corrected is in force exactly as the kiosk saved it", () => {
  const record = saved();
  const now = inForce(record, [fix(1, timesOf(record), null, { timeId: "OTHER" })], [answer("earlyStart", "rostered")]);
  assert.deepEqual(timesOf(now.record), timesOf(record));
  assert.equal(now.record.notWorked, false);
  assert.equal(now.decisions.length, 1);
  assert.deepEqual(recordPay(now.record, now.decisions, NOW), recordPay(record, [answer("earlyStart", "rostered")], NOW));
});

test("the latest correction wins whatever order they arrive in, and the saved record is never touched", () => {
  const record = saved();
  const copy = structuredClone(record);
  const first: ClockTimes = { inAt: at(TUE, "09:00"), outAt: at(TUE, "16:00"), breaks: [] };
  const second: ClockTimes = { inAt: at(TUE, "09:00"), outAt: at(TUE, "18:00"), breaks: [] };
  const now = inForce(record, [fix(2, first, second), fix(1, timesOf(record), first)], []);
  assert.equal(now.record.outAt, second.outAt);
  assert.equal(now.record.lateFinishMinutes, 60);
  assert.equal(now.record.earlyStartMinutes, 0);
  assert.deepEqual(record, copy);
});

test("a late finish answer about a corrected finish no longer counts, one about an untouched start still does", () => {
  const record = saved({ outAt: at(TUE, "18:00") });
  const after: ClockTimes = { ...timesOf(record), outAt: at(TUE, "19:00") };
  const now = inForce(record, [fix(1, timesOf(record), after)], [answer("lateFinish", "rostered"), answer("earlyStart", "rostered")]);
  assert.deepEqual(now.decisions.map((made) => made.kind), ["earlyStart"]);
  const pay = recordPay(now.record, now.decisions, NOW);
  // Paid from the roster (still answered) to the corrected finish, not the roster's
  assert.equal(pay.paidStartAt, at(TUE, "09:00"));
  assert.equal(pay.paidEndAt, at(TUE, "19:00"));
});

test("an answer made after the correction is about the corrected times and counts", () => {
  const record = saved();
  const after: ClockTimes = { ...timesOf(record), outAt: at(TUE, "19:00") };
  const now = inForce(record, [fix(1, timesOf(record), after)], [answer("lateFinish", "rostered", { about: after })]);
  assert.equal(recordPay(now.record, now.decisions, NOW).endFrom, "rostered");
});

test("approved hours stay approved when corrected, refused ones are asked about again", () => {
  const record = saved({ rostered: null });
  const after: ClockTimes = { ...timesOf(record), outAt: at(TUE, "15:00") };
  const kept = inForce(record, [fix(1, timesOf(record), after)], [answer("unrostered", "approve")]);
  assert.equal(recordPay(kept.record, kept.decisions, NOW).status, "paid");
  const asked = inForce(record, [fix(1, timesOf(record), after)], [answer("unrostered", "reject")]);
  assert.equal(recordPay(asked.record, asked.decisions, NOW).status, "waitingApproval");
});

test("a corrected missing clock out is paid to the corrected finish, even over an earlier finish answer", () => {
  const record = saved({ outAt: null, status: "noClockOut" });
  const answers = [answer("missingClockOut", "setFinish", { finishAt: at(TUE, "16:00") })];
  assert.equal(recordPay(inForce(record, [], answers).record, answers, NOW).paidEndAt, at(TUE, "16:00"));
  const after: ClockTimes = { ...timesOf(record), outAt: at(TUE, "17:30") };
  const now = inForce(record, [fix(1, timesOf(record), after)], answers);
  assert.equal(now.record.status, "closed");
  assert.deepEqual(now.decisions, []);
  assert.equal(recordPay(now.record, now.decisions, NOW).paidEndAt, at(TUE, "17:30"));
});

test("the latest answer of a kind wins", () => {
  const answers = [answer("earlyStart", "clockIn", { number: 2 }), answer("earlyStart", "rostered")];
  const now = inForce(saved(), [], answers);
  assert.equal(now.decisions.length, 1);
  assert.equal(recordPay(now.record, now.decisions, NOW).startFrom, "clockIn");
});

test("a record marked as not worked costs nothing, asks nothing and its rostered shift reads as no clock in", () => {
  const record = saved();
  const now = inForce(record, [fix(1, timesOf(record), null)], []);
  assert.equal(recordPay(now.record, now.decisions, NOW).status, "notWorked");
  assert.deepEqual(questionsFor(now.record, now.decisions, { awardCode: "MA000009", windowMinutes: 10, isShiftworker: false }, NOW), []);
  const roster = [{ staffId: "P1", date: TUE, startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 }];
  assert.equal(shiftsWithNoClockIn(SYD, roster, [now.record], NOW).length, 1);
  assert.equal(shiftsWithNoClockIn(SYD, roster, [record], NOW).length, 0);
  // Worked after all
  const back = inForce(record, [fix(1, timesOf(record), null), fix(2, timesOf(record), { ...timesOf(record), outAt: at(TUE, "12:00") }, { beforeNotWorked: true })], []);
  assert.equal(recordPay(back.record, back.decisions, NOW).status, "paid");
});

test("an added record with no rostered shift is paid without an approval and only asks about the meal break", () => {
  const record = saved({ rostered: null, needsDecision: [], addedBy: { at: at(WED, "09:00"), byEmail: "boss@x.au", reason: "Forgot" } });
  const now = inForce(record, [], []);
  assert.equal(recordPay(now.record, now.decisions, NOW).status, "paid");
  const store = { windowMinutes: 10, isShiftworker: false };
  assert.deepEqual(questionsFor(now.record, now.decisions, { ...store, awardCode: "MA000009" }, NOW), ["noMealBreak"]);
  assert.deepEqual(questionsFor(now.record, now.decisions, { ...store, awardCode: null }, NOW), []);
});

test("the meal break question follows each award's own length and only counts a real meal break", () => {
  const ask = (awardCode: "MA000004" | "MA000003" | "MA000119" | "MA000009", outTime: string, breaks: SavedClockRecord["breaks"] = [], isShiftworker = false) =>
    questionsFor(inForce(saved({ inAt: at(TUE, "09:00"), outAt: at(TUE, outTime), breaks }), [], []).record, [], { awardCode, windowMinutes: 600, isShiftworker }, NOW).includes("noMealBreak");
  assert.equal(ask("MA000004", "14:00"), false); // Retail: more than 5 hours
  assert.equal(ask("MA000004", "14:01"), true);
  assert.equal(ask("MA000004", "16:00", [], true), false); // paid meal breaks for shiftworkers
  assert.equal(ask("MA000003", "14:00"), true); // Fast Food: 5 hours or more
  assert.equal(ask("MA000119", "14:00"), true); // Restaurant: 5 hours or more
  assert.equal(ask("MA000009", "15:00"), false); // Hospitality: more than 6 hours
  assert.equal(ask("MA000009", "15:01"), true);
  const meal = (from: string, to: string) => [{ startAt: at(TUE, from), endAt: at(TUE, to), kind: "meal" as const }];
  assert.equal(ask("MA000009", "16:30", meal("12:00", "12:30")), false);
  assert.equal(ask("MA000009", "16:30", meal("12:00", "12:29")), true);
  // Hospitality: a break in the first two hours isn't the meal break
  assert.equal(ask("MA000009", "16:30", meal("10:00", "10:30")), true);
});

test("a shift not approved yet isn't asked about its meal break, one approved is", () => {
  const record = inForce(saved({ rostered: null }), [], []).record;
  const store = { awardCode: "MA000009" as const, windowMinutes: 10, isShiftworker: false };
  assert.deepEqual(questionsFor(record, [], store, NOW), ["unrostered"]);
  assert.deepEqual(questionsFor(record, [answer("unrostered", "approve")], store, NOW), ["unrostered", "noMealBreak"]);
});

test("typed times become moments, keep the exact seconds of what wasn't changed, and are checked", () => {
  const current = timesOf(saved());
  const same = typedFrom(SYD, { ...current, outAt: current.outAt! });
  assert.deepEqual(planTimes(SYD, same, current, NOW), { ok: false, message: "Those are the times already saved" });
  const plan = planTimes(SYD, { ...same, finishTime: "18:00" }, current, NOW);
  assert.ok(plan.ok);
  assert.equal(plan.times.inAt, current.inAt); // 8:40 and 23 seconds
  assert.equal(plan.times.outAt, at(TUE, "18:00"));

  const refused = (over: Partial<TypedTimes>, now = NOW) => {
    const answerFor = planTimes(SYD, typed(over), null, now);
    return answerFor.ok ? "" : answerFor.message;
  };
  assert.match(refused({ finishTime: "09:00" }), /after the start/);
  assert.match(refused({ finishTime: "08:00" }), /pick the next day/);
  assert.match(refused({ finishDate: "2027-03-11" }), /longer than 24 hours/);
  assert.match(refused({}, Date.parse(at(TUE, "16:59"))), /future/);
  assert.match(refused({ breaks: [{ kind: "meal", startTime: "17:00", endTime: "17:30" }] }), /inside the shift/);
  assert.match(refused({ breaks: [{ kind: "meal", startTime: "08:00", endTime: "08:30" }] }), /inside the shift/);
  assert.match(refused({ breaks: [{ kind: "meal", startTime: "12:00", endTime: "12:00" }] }), /end after it starts/);
  assert.match(refused({ breaks: [{ kind: "meal", startTime: "12:00", endTime: "12:30" }, { kind: "rest", startTime: "12:20", endTime: "12:40" }] }), /same time/);
  assert.equal(refused({ breaks: [{ kind: "rest", startTime: "09:00", endTime: "09:10" }, { kind: "meal", startTime: "16:30", endTime: "17:00" }] }), "");
});

test("a shift past midnight puts its breaks on the right day", () => {
  const plan = planTimes(SYD, typed({ startTime: "20:00", finishDate: WED, finishTime: "04:00", breaks: [{ kind: "meal", startTime: "23:45", endTime: "00:15" }, { kind: "rest", startTime: "02:00", endTime: "02:10" }] }), null, NOW);
  assert.ok(plan.ok);
  assert.deepEqual(plan.times.breaks.map((piece) => [piece.startAt, piece.endAt]), [[at(TUE, "23:45"), at(WED, "00:15")], [at(WED, "02:00"), at(WED, "02:10")]]);
  assert.equal(clockTimesWords(SYD, plan.times), "8:00pm to 4:00am Wed 10 Mar, meal break 11:45pm to 12:15am, rest break 2:00am to 2:10am");
});

test("daylight saving: the lost hour isn't counted and the repeated hour keeps the moment it really was", () => {
  // Clocks go forward 3 October 2027 at 2am and back 4 April 2027 at 3am
  const spring = planTimes(SYD, typed({ startDate: "2027-10-02", startTime: "22:00", finishDate: "2027-10-03", finishTime: "06:00" }), null, Date.parse("2027-10-20T00:00:00Z"));
  assert.ok(spring.ok);
  assert.equal(Date.parse(spring.times.outAt!) - Date.parse(spring.times.inAt), 7 * 3600000);
  // The second 2:30am, an hour after the first
  const second = new Date(utcFromLocal(SYD, "2027-04-04", "02:30") + 3600000).toISOString();
  const current: ClockTimes = { inAt: at("2027-04-03", "20:00"), outAt: second, breaks: [] };
  const back = planTimes(SYD, typed({ startDate: "2027-04-03", startTime: "20:30", finishDate: "2027-04-04", finishTime: "02:30" }), current, Date.parse("2027-04-20T00:00:00Z"));
  assert.ok(back.ok);
  assert.equal(back.times.outAt, second);
});

test("bodies are read strictly", () => {
  const good = { ...typed(), breaks: [{ kind: "meal", startTime: "12:00", endTime: "12:30" }] };
  assert.equal(readTypedTimes(good).ok, true);
  for (const bad of [{ startDate: "2027-13-01" }, { startTime: "9am" }, { finishTime: 5 }, { breaks: "none" }, { breaks: [null] }, { breaks: [{ kind: "nap", startTime: "12:00", endTime: "12:30" }] }, { breaks: [{ kind: "meal", startTime: "12:00", endTime: "12:30", paid: true }] }, { breaks: Array.from({ length: 9 }, () => good.breaks[0]) }]) {
    assert.equal(readTypedTimes({ ...good, ...bad }).ok, false, JSON.stringify(bad));
  }
  assert.equal(readCorrectionReason("  ").ok, false);
  assert.equal(readCorrectionReason("x".repeat(500)).ok, false);
});

test("a corrected start stays within a day of the record's day", () => {
  assert.equal(startsNearDay(SYD, TUE, at("2027-03-08", "23:50")), true);
  assert.equal(startsNearDay(SYD, TUE, at("2027-03-07", "23:50")), false);
});

test("times can't run into another record, one still going, or one with no finish yet", () => {
  const times = { inAt: at(TUE, "09:00"), outAt: at(TUE, "17:00") };
  const other = (extra: Partial<SavedClockRecord>) => [{ record: inForce(saved({ timeId: "T2", ...extra }), [], []).record as PayClockRecord, decisions: [] }];
  assert.match(clashWith(SYD, times, other({ inAt: at(TUE, "16:59"), outAt: at(TUE, "20:00") })) ?? "", /^That runs into another clock time they have, 4:59pm Tue 9 Mar to 8:00pm$/);
  assert.equal(clashWith(SYD, times, other({ inAt: at(TUE, "17:00"), outAt: at(TUE, "20:00") })), null);
  assert.match(clashWith(SYD, times, other({ inAt: at(TUE, "08:00"), outAt: null, status: "open" })) ?? "", /no finish yet/);
  assert.match(clashWith(SYD, times, other({ inAt: at(TUE, "10:00"), outAt: null, status: "noClockOut" })) ?? "", /no finish yet/);
  assert.equal(clashWith(SYD, times, other({ inAt: at(TUE, "08:00"), outAt: null, status: "noClockOut" })), null);
  assert.equal(clashWith(SYD, times, [{ record: { ...saved({ timeId: "T2" }), notWorked: true }, decisions: [] }]), null);
});

test("they had one: the break is added, and one that wouldn't count is refused", () => {
  const record = saved({ inAt: at(TUE, "09:00"), outAt: at(TUE, "17:00") });
  const current = { ...timesOf(record), outAt: record.outAt! };
  const plan = planMealBreakAdded(SYD, "MA000009", current, "12:00", "12:30", NOW);
  assert.ok(plan.ok);
  assert.deepEqual(plan.times.breaks, [{ startAt: at(TUE, "12:00"), endAt: at(TUE, "12:30"), kind: "meal" }]);
  assert.equal(planMealBreakAdded(SYD, "MA000009", current, "12:00", "12:20", NOW).ok, false);
  assert.equal(planMealBreakAdded(SYD, "MA000009", current, "09:30", "10:00", NOW).ok, false);
});

test("the history reads oldest first with the originals, each change and each answer", () => {
  const record = saved();
  const after: ClockTimes = { ...timesOf(record), outAt: at(TUE, "18:00") };
  const lines = historyLines(
    SYD,
    { original: timesOf(record), addedBy: null },
    [fix(2, after, null, { reason: "Wrong person" }), fix(1, timesOf(record), after)],
    [{ kind: "earlyStart", choice: "rostered", words: "Paid from 9:00am", reason: "Had a coffee", decidedAt: "2027-03-10T00:00:00.000Z", decidedByEmail: "boss@x.au" }],
  );
  assert.deepEqual(lines.map((line) => line.what), [
    "Clocked on the kiosk: 8:40am to 5:03pm, no breaks",
    "Answer about the early start: Paid from 9:00am",
    "Times changed to 8:40am to 6:00pm, no breaks. Was 8:40am to 5:03pm, no breaks",
    "Marked as not worked. Was 8:40am to 6:00pm, no breaks",
  ]);
});

// ---------------------------------------------------------------- the meal break extra in pay

function person(overrides: Partial<RosterCostPerson> = {}): RosterCostPerson {
  return { ...NO_WAGE_EXTRAS, staffId: "P1", dateOfBirth: "1990-05-05", employmentType: "casual", classification: { awardCode: "MA000009", levelId: "L1" }, startDate: "2020-01-01", standingShifts: emptyStandingShifts(), ...overrides };
}

function week(awardCode: "MA000009" | "MA000119" | "MA000003", records: PayClockRecord[], decisions: TimeAnswer[] = []): ClockedWeekInput {
  return {
    store: { awardCode, jurisdiction: "NSW", holidayRegion: null, spanException: null, inBrokenHill: false, hospitalityBusiness: awardCode === "MA000009" ? "other" : null, weekStartDay: 1, openingHours: null },
    weekStart: WEEK,
    people: [person({ classification: { awardCode, levelId: "L1" } })],
    shifts: [{ staffId: "P1", date: TUE, startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 0 }],
    templatePaidMinutes: new Map(),
    zone: SYD,
    records,
    decisions,
    today: "2027-03-20",
    nowMillis: NOW,
  };
}

const eightHours = (extra: Partial<SavedClockRecord> = {}) =>
  inForce(saved({ inAt: at(TUE, "09:00"), outAt: at(TUE, "17:00"), needsDecision: [], rostered: { date: TUE, startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 0, startAt: at(TUE, "09:00"), endAt: at(TUE, "17:00") }, ...extra }), [], []).record;

test("no meal break in 8 hours: Hospitality and Restaurant pay 50% of the plain rate for the last 2 hours, others nothing, the roster never", () => {
  for (const awardCode of ["MA000009", "MA000119"] as const) {
    const input = week(awardCode, [eightHours()]);
    const clocked = costClockedWeek(input);
    const roster = costRosterWeek(input);
    const extra = mealBreakExtraOf(clocked, "T1")!;
    assert.equal(extra.minutes, 120, awardCode);
    assert.equal(mealBreakExtraWords(extra), "No meal break: 50% extra from 3:00pm to 5:00pm (2h)");
    // Everything but the extra is exactly what the same roster costs
    assert.equal(clocked.cost.weekCents - extra.cents, roster.weekCents);
    const rate = (clocked.cost.people[0] as { result: { shifts: { base: { permanentHourlyCents: number } }[] } }).result.shifts[0]!.base.permanentHourlyCents;
    assert.equal(extra.cents, Math.round(rate));
  }
  const fastFood = costClockedWeek(week("MA000003", [eightHours()]));
  assert.equal(mealBreakExtraOf(fastFood, "T1"), null);
});

test("declined pays no extra, not given does, and a proper break ends it", () => {
  const record = eightHours();
  const about = timesOf(record);
  const cents = (records: PayClockRecord[], decisions: TimeAnswer[] = []) => costClockedWeek(week("MA000009", records, decisions)).cost.weekCents;
  const plain = costRosterWeek(week("MA000009", [])).weekCents;
  assert.equal(cents([record], [answer("noMealBreak", "declined", { about })]), plain);
  assert.ok(cents([record], [answer("noMealBreak", "notGiven", { about })]) > plain);
  const withBreak = eightHours({ breaks: [{ startAt: at(TUE, "12:00"), endAt: at(TUE, "12:30"), kind: "meal" }] });
  assert.equal(mealBreakExtraOf(costClockedWeek(week("MA000009", [withBreak])), "T1"), null);
  assert.ok(cents([withBreak]) < plain);
});

test("clocking out for lunch and back in is the meal break", () => {
  const first = eightHours({ outAt: at(TUE, "13:00") });
  const second = eightHours({ timeId: "T2", inAt: at(TUE, "13:40") });
  const clocked = costClockedWeek(week("MA000009", [first, second]));
  assert.equal(clocked.shifts.length, 1);
  assert.equal(mealBreakExtraOf(clocked, "T1"), null);
  assert.equal(mealBreakExtraOf(clocked, "T2"), null);
});

test("the extra is its own export row and its own report figure, never in the adjustment", () => {
  const { today: _today, weekStart: _weekStart, ...rest } = week("MA000009", [eightHours()]);
  const weeks = costReportWeeks({ ...rest, weekStarts: [WEEK] });
  const range = { from: WEEK, to: "2027-03-14" };
  const rows = payrollExport(weeks, range).rows;
  const extra = rows.filter((row) => row.kind === "mealBreak");
  assert.equal(extra.length, 1);
  assert.equal(extra[0]!.payType, "Missed meal break extra");
  assert.equal(extra[0]!.hours, null);
  assert.equal(rows.filter((row) => row.kind === "adjustment").length, 0);
  const total = rows.reduce((sum, row) => sum + (row.estimateCents ?? 0) + (row.amountCents ?? 0), 0);
  const period = summarisePeriod(weeks, range);
  assert.equal(total, period.clocked!.cents);
  assert.equal(period.clocked!.mealBreakCents, extra[0]!.amountCents);
  assert.equal(period.rostered.mealBreakCents, 0);
  assert.match(costCsv(period, "Shop", () => "Sam"), /Clocked meal break extra/);
});

test("the note only names an extra once the shift ran past the award's limit", () => {
  assert.deepEqual(mealBreakExtraFrom("MA000119", at(TUE, "09:00"), at(TUE, "17:00")), { at: at(TUE, "15:00"), percent: 50 });
  assert.equal(mealBreakExtraFrom("MA000119", at(TUE, "09:00"), at(TUE, "14:30")), null);
  assert.equal(mealBreakExtraFrom("MA000004", at(TUE, "09:00"), at(TUE, "17:00")), null);
});

test("a shift clocked in two pieces is asked about its meal break once, as one shift", () => {
  const rostered = { ...saved().rostered!, startTime: "09:00", endTime: "17:20", startAt: at(TUE, "09:00"), endAt: at(TUE, "17:20") };
  const piece = (timeId: string, from: string, to: string | null) =>
    ({ ...inForce(saved({ timeId, inAt: at(TUE, from), outAt: to === null ? null : at(TUE, to), status: to === null ? "open" : "closed", breaks: [], rostered }), [], []) });
  const during = Date.parse(at(TUE, "18:00"));
  const store = { awardCode: "MA000119" as const, windowMinutes: 600, isShiftworker: false };
  const asks = (one: ReturnType<typeof piece>, others: ReturnType<typeof piece>[], decisions: PayDecision[] = []) => questionsFor(one.record, decisions, store, during, others).includes("noMealBreak");

  // Out for 20 minutes: too short to be the meal break, so the whole shift has none. Neither piece is long enough alone.
  const morning = piece("T1", "09:00", "13:00");
  const afternoon = piece("T2", "13:20", "17:20");
  assert.equal(asks(morning, [afternoon]), false);
  assert.equal(asks(afternoon, [morning]), true);
  // An answer on the first piece stands for the shift, so the last one never asks again
  const declined = { timeId: "T1", kind: "noMealBreak" as const, choice: "declined" as const, finishAt: null };
  assert.equal(asks(afternoon, [{ ...morning, decisions: [declined] as never }]), false);
  assert.equal(asks(morning, [afternoon], [declined]), true);

  // Out for 45 minutes: that was the meal break
  const long = piece("T3", "09:00", "14:00");
  const back = piece("T4", "14:45", "17:20");
  assert.equal(asks(long, []), true);
  assert.equal(asks(long, [back]), false);
  assert.equal(asks(back, [long]), false);
  // Back in and still working: asked when they finish, not now
  assert.equal(asks(long, [piece("T5", "14:10", null)]), false);
  // More than an hour apart is a separate shift, the same as the pay reads it
  assert.equal(asks(long, [piece("T6", "15:30", "17:20")]), true);
  // Another day's or another person's record never counts
  assert.equal(asks(long, [{ ...back, record: { ...back.record, staffId: "P9" } }]), true);
});

test("a late meal break is read exactly as the wage engine pays it, seconds and split shifts included", () => {
  // A fixed sequence, so a failure can be run again
  let seed = 7;
  const next = (below: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  const start = Date.parse(at(TUE, "09:00"));
  const iso = (minutes: number) => new Date(start + minutes * 60000 + next(60) * 1000).toISOString();
  const rostered = { ...saved().rostered!, startTime: "09:00", endTime: "17:00", startAt: at(TUE, "09:00"), endAt: at(TUE, "17:00") };
  let lateSeen = 0;
  for (let round = 0; round < 1500; round += 1) {
    const from = next(30);
    const breakFrom = from + 60 + next(420);
    const breakTo = breakFrom + 20 + next(30);
    const to = breakTo + 5 + next(180);
    const restFrom = from + 10 + next(40);
    const rest = { startAt: iso(restFrom), endAt: iso(restFrom + 9), kind: "rest" as const };
    const split = next(2) === 1;
    const pieces = split
      ? [eightHours({ rostered, inAt: iso(from), outAt: iso(breakFrom), breaks: [rest] }), eightHours({ rostered, timeId: "T2", inAt: iso(breakTo), outAt: iso(to) })]
      : [eightHours({ rostered, inAt: iso(from), outAt: iso(to), breaks: [rest, { startAt: iso(breakFrom), endAt: iso(breakTo), kind: "meal" }] })];
    for (const awardCode of ["MA000119", "MA000009", "MA000003"] as const) {
      const input = week(awardCode, pieces);
      const clocked = costClockedWeek(input);
      const last = pieces[pieces.length - 1]!;
      const extra = mealBreakExtraOf(clocked, last.timeId);
      const late = lateMealBreakOf(last, [], awardCode, input.nowMillis, pieces.slice(0, -1).map((record) => ({ record, decisions: [] })));
      assert.equal(late?.minutes ?? null, extra?.reason === "late" ? extra.minutes : null, `${awardCode} round ${round}`);
      if (!late) continue;
      lateSeen += 1;
      const rate = plainHourlyCents(input.store, input.people[0]!, TUE)!;
      assert.equal(Math.round((rate * late.minutes * late.percent) / 6000), extra!.cents);
      if (split) assert.equal(lateMealBreakOf(pieces[0]!, [], awardCode, input.nowMillis, [{ record: last, decisions: [] }]), null);
    }
  }
  assert.ok(lateSeen > 200, `${lateSeen} late breaks tried`);
});

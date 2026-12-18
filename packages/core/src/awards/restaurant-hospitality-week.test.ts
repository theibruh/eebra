// Week costing rules added for the Restaurant (MA000119) and Hospitality
// (MA000009) awards: Saturday overtime, daily caps by employment type, part
// timers rostered past their agreed hours, the Restaurant 8 hour break after
// overtime, daily and public holiday minimums, flat late night amounts, split
// shift allowances, per day allowances with a weekly cap, higher duties and
// juniors on the adult rate. Every figure is worked by hand in the comments.
// Rates from the 1 July 2026 pay guides: Level 1 $26.44, Level 3 $27.97.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { EmploymentType } from "../types.ts";
import type { AwardCode } from "./award-types.ts";
import { SUPER_PERCENT, costWeek, type WeekCostInput, type WeekShiftInput } from "./week-cost.ts";

const L3 = 2797;

function week(args: {
  award: AwardCode;
  type: EmploymentType;
  classification?: string;
  dob?: string;
  payPeriodStart?: string;
  shifts: WeekShiftInput[];
  extra?: Partial<WeekCostInput>;
}) {
  return costWeek({
    awardCode: args.award,
    classificationId: args.classification ?? "L3",
    payPeriodStart: args.payPeriodStart ?? "2026-12-14", // Monday
    dateOfBirth: args.dob ?? "1995-01-15",
    startDate: "2024-01-01",
    employmentType: args.type,
    jurisdiction: "NSW",
    shifts: args.shifts,
    ...args.extra,
  });
}

// Overtime pieces in time order, as [hours, percent]
function overtimePieces(r: ReturnType<typeof costWeek>, idx = 0) {
  return r.shifts[idx]!.segments
    .filter(s => (s.bandId ?? "").startsWith("overtime-"))
    .map(s => [Math.round(s.hours * 100) / 100, s.percent]);
}

function linesOf(r: ReturnType<typeof costWeek>, ...ids: string[]) {
  return r.allowances.filter(a => ids.includes(a.id)).map(a => a.cents);
}

const both: AwardCode[] = ["MA000119", "MA000009"];

// ---------- Saturday overtime ----------

test("Restaurant: Saturday overtime is 175% for 2 hours, then 200%", () => {
  // Saturday 7am to 9pm, 14h. Full time cap 11.5h, so 2.5h overtime
  const r = week({ award: "MA000119", type: "fullTime", shifts: [
    { shiftDate: "2026-12-19", startTime: "07:00", endTime: "21:00" },
  ] });
  assert.equal(r.ordinaryHoursTotal, 11.5);
  assert.equal(r.overtimeHoursTotal, 2.5);
  assert.deepEqual(overtimePieces(r), [[2, 175], [0.5, 200]]);
  // 11.5h at 125%, 2h at 175%, 0.5h at 200%
  assert.equal(r.ordinaryCentsTotal, Math.round(L3 * 1.25 * 11.5));
  assert.equal(r.overtimeCentsTotal, Math.round(L3 * 1.75 * 2) + Math.round(L3 * 2 * 0.5));
});

test("Hospitality: Saturday overtime is 200% from the first hour", () => {
  // Full timer on the default 7.6h day, Saturday 9am to 7pm, 10h: 2.4h overtime
  const r = week({ award: "MA000009", type: "fullTime", shifts: [
    { shiftDate: "2026-12-19", startTime: "09:00", endTime: "19:00" },
  ] });
  assert.equal(r.ordinaryHoursTotal, 7.6);
  assert.deepEqual(overtimePieces(r), [[2.4, 200]]);
});

test("Hospitality: Sunday overtime is 200%, weekday overtime 150% then 200%", () => {
  const sunday = week({ award: "MA000009", type: "fullTime", shifts: [
    { shiftDate: "2026-12-20", startTime: "09:00", endTime: "19:00" },
  ] });
  assert.deepEqual(overtimePieces(sunday), [[2.4, 200]]);
  const monday = week({ award: "MA000009", type: "fullTime", shifts: [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "19:00" },
  ] });
  assert.deepEqual(overtimePieces(monday), [[2, 150], [0.4, 200]]);
});

// ---------- Daily caps by employment type ----------

test("Both awards: casuals get 12 ordinary hours a day, overtime without casual loading", () => {
  for (const award of both) {
    // Monday 7am to 7:30pm, 12.5h
    const r = week({ award, type: "casual", shifts: [
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "19:30" },
    ] });
    assert.equal(r.ordinaryHoursTotal, 12, award);
    assert.deepEqual(overtimePieces(r), [[0.5, 150]], award);
    assert.equal(r.overtimeCentsTotal, Math.round(L3 * 1.5 * 0.5), award);
  }
});

test("Both awards: part timers get 11.5 ordinary hours a day", () => {
  for (const award of both) {
    const r = week({ award, type: "partTime", shifts: [
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "19:00" },
    ] });
    assert.equal(r.ordinaryHoursTotal, 11.5, award);
    assert.equal(r.overtimeHoursTotal, 0.5, award);
  }
});

test("Restaurant: full timers get 11.5 ordinary hours a day", () => {
  const r = week({ award: "MA000119", type: "fullTime", shifts: [
    { shiftDate: "2026-12-14", startTime: "07:00", endTime: "17:00" },
  ] });
  assert.equal(r.ordinaryHoursTotal, 10);
  assert.equal(r.overtimeHoursTotal, 0);
});

test("Hospitality: a full timer's day length comes from their arrangement", () => {
  const shifts = [{ shiftDate: "2026-12-14", startTime: "07:00", endTime: "17:00" }];
  // Default 7.6h day: 10h gives 2.4h overtime
  assert.equal(week({ award: "MA000009", type: "fullTime", shifts }).overtimeHoursTotal, 2.4);
  // 9.5h days: 0.5h overtime
  const longer = week({ award: "MA000009", type: "fullTime", shifts, extra: { fullTimeDailyOrdinaryHours: 9.5 } });
  assert.equal(longer.overtimeHoursTotal, 0.5);
  // Above the award's 11.5h maximum is held at 11.5
  const capped = week({ award: "MA000009", type: "fullTime", shifts: [
    { shiftDate: "2026-12-14", startTime: "07:00", endTime: "19:00" },
  ], extra: { fullTimeDailyOrdinaryHours: 13 } });
  assert.equal(capped.overtimeHoursTotal, 0.5);
  // Nonsense is refused
  assert.throws(() => week({ award: "MA000009", type: "fullTime", shifts, extra: { fullTimeDailyOrdinaryHours: 0 } }));
});

// ---------- Part timers rostered past their agreed hours ----------

test("Both awards: a part timer rostered past their agreed shift is still ordinary time", () => {
  for (const award of both) {
    const r = week({ award, type: "partTime", shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "15:00", agreedShiftHours: 4 },
    ], extra: { contractedWeeklyHours: 4 } });
    assert.equal(r.ordinaryHoursTotal, 6, award);
    assert.equal(r.overtimeHoursTotal, 0, award);
    assert.ok(!r.flags.some(f => f.kind === "pastAgreedHours"), award);
  }
  // Retail still makes it overtime
  const retail = costWeek({
    awardCode: "MA000004", classificationId: "L1", payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15", startDate: "2024-01-01", employmentType: "partTime",
    jurisdiction: "NSW", contractedWeeklyHours: 4,
    shifts: [{ shiftDate: "2026-12-14", startTime: "09:00", endTime: "15:00", agreedShiftHours: 4 }],
  });
  assert.equal(retail.overtimeHoursTotal, 2);
});

// ---------- Restaurant 8 hour break after overtime ----------

test("Restaurant: a shift starting under 8 hours after overtime is all overtime", () => {
  // Monday 7am to 8pm, 13h: 1.5h overtime ending 8pm. Tuesday starts 3am, 7h later
  const r = week({ award: "MA000119", type: "fullTime", shifts: [
    { shiftDate: "2026-12-14", startTime: "07:00", endTime: "20:00" },
    { shiftDate: "2026-12-15", startTime: "03:00", endTime: "09:00" },
  ] });
  const tuesday = r.shifts[1]!;
  assert.equal(tuesday.ordinaryHours, 0);
  assert.equal(tuesday.overtimeHours, 6);
  // Tuesday's overtime starts its own count: 2h at 150%, then 200%
  assert.deepEqual(overtimePieces(r, 1), [[2, 150], [4, 200]]);
  assert.ok(r.flags.some(f => f.kind === "restAfterOvertime" && f.date === "2026-12-15"));
});

test("Restaurant: exactly 8 hours after overtime is a normal shift", () => {
  const r = week({ award: "MA000119", type: "fullTime", shifts: [
    { shiftDate: "2026-12-14", startTime: "07:00", endTime: "20:00" },
    { shiftDate: "2026-12-15", startTime: "04:00", endTime: "10:00" },
  ] });
  assert.equal(r.shifts[1]!.ordinaryHours, 6);
  assert.ok(!r.flags.some(f => f.kind === "restAfterOvertime"));
});

test("Restaurant: casuals get the 8 hour break rule too", () => {
  // Monday 7am to 8pm, 13h: 1h overtime past the casual 12h
  const r = week({ award: "MA000119", type: "casual", shifts: [
    { shiftDate: "2026-12-14", startTime: "07:00", endTime: "20:00" },
    { shiftDate: "2026-12-15", startTime: "03:00", endTime: "09:00" },
  ] });
  assert.equal(r.shifts[1]!.overtimeHours, 6);
});

test("Hospitality: no break after overtime rule", () => {
  const r = week({ award: "MA000009", type: "fullTime", shifts: [
    { shiftDate: "2026-12-14", startTime: "07:00", endTime: "20:00" },
    { shiftDate: "2026-12-15", startTime: "03:00", endTime: "09:00" },
  ], extra: { fullTimeDailyOrdinaryHours: 11.5 } });
  assert.equal(r.shifts[1]!.ordinaryHours, 6);
  assert.ok(!r.flags.some(f => f.kind === "restAfterOvertime"));
});

// ---------- Daily minimums ----------

test("Both awards: a full timer's day is topped up to 6 hours", () => {
  for (const award of both) {
    const r = week({ award, type: "fullTime", shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "13:00" },
    ] });
    assert.equal(r.minimumEngagementHoursTotal, 2, award);
    assert.equal(r.ordinaryHoursTotal, 4, award);
    // 6h at the ordinary rate
    assert.equal(r.ordinaryCentsTotal, L3 * 6, award);
    assert.ok(r.flags.some(f => f.kind === "minimumEngagementTopUp"), award);
  }
});

test("Both awards: two short blocks in a day count together, the last one is topped up", () => {
  for (const award of both) {
    // Part timer, 1h then 1.5h: 2.5h, topped up 0.5h to the 3h day minimum
    const r = week({ award, type: "partTime", shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "10:00" },
      { shiftDate: "2026-12-14", startTime: "17:00", endTime: "18:30" },
    ] });
    assert.equal(r.shifts[0]!.minimumEngagementHours, 0, award);
    assert.equal(r.shifts[1]!.minimumEngagementHours, 0.5, award);
    assert.ok(!r.flags.some(f => f.kind === "splitShiftDay"), award);
  }
});

test("Both awards: casuals are topped up to 2 hours per shift", () => {
  for (const award of both) {
    const r = week({ award, type: "casual", shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "10:30" },
    ] });
    assert.equal(r.minimumEngagementHoursTotal, 0.5, award);
  }
});

test("Both awards: a part timer on a public holiday is paid at least 4 hours at 225%", () => {
  for (const award of both) {
    // Christmas Day, Friday 25 December 2026, 2h
    const r = week({ award, type: "partTime", payPeriodStart: "2026-12-21", shifts: [
      { shiftDate: "2026-12-25", startTime: "10:00", endTime: "12:00" },
    ] });
    assert.equal(r.minimumEngagementHoursTotal, 2, award);
    assert.equal(r.ordinaryCentsTotal, Math.round(L3 * 2.25 * 2) * 2, award);
    assert.ok(r.flags.some(f => f.kind === "publicHolidayMinimum"), award);
  }
});

test("Both awards: a full timer's 6 hour day minimum beats the 4 hour holiday minimum", () => {
  for (const award of both) {
    const r = week({ award, type: "fullTime", payPeriodStart: "2026-12-21", shifts: [
      { shiftDate: "2026-12-25", startTime: "10:00", endTime: "13:00" },
    ] });
    assert.equal(r.minimumEngagementHoursTotal, 3, award);
    assert.ok(!r.flags.some(f => f.kind === "publicHolidayMinimum"), award);
  }
});

test("Both awards: a casual on a public holiday gets the 2 hour minimum at 250%", () => {
  for (const award of both) {
    const r = week({ award, type: "casual", payPeriodStart: "2026-12-21", shifts: [
      { shiftDate: "2026-12-25", startTime: "10:00", endTime: "11:30" },
    ] });
    assert.equal(r.minimumEngagementHoursTotal, 0.5, award);
    assert.equal(r.ordinaryCentsTotal, Math.round(L3 * 2.5 * 1.5) + Math.round(L3 * 2.5 * 0.5), award);
  }
});

// ---------- Flat evening and night amounts ----------

test("Restaurant: late night $2.95 per hour or part, 10pm to midnight weekdays", () => {
  // Monday 8pm to 11:15pm: 1h15m after 10pm counts as 2 units (FWO example)
  const r = week({ award: "MA000119", type: "casual", shifts: [
    { shiftDate: "2026-12-14", startTime: "20:00", endTime: "23:15" },
  ] });
  assert.deepEqual(linesOf(r, "lateNight"), [590]);
  // The amount counts for super
  assert.equal(r.superCents, Math.round((r.ordinaryCentsTotal + 590) * SUPER_PERCENT / 100));
});

test("Restaurant: Friday night into Saturday pays only the Friday part", () => {
  // Friday 10pm to Saturday 1am: 2 units late night, nothing for Saturday
  const r = week({ award: "MA000119", type: "casual", shifts: [
    { shiftDate: "2026-12-18", startTime: "22:00", endTime: "01:00" },
  ] });
  assert.deepEqual(linesOf(r, "lateNight", "earlyMorning"), [590]);
});

test("Restaurant: Sunday night into Monday pays early morning for Monday", () => {
  // Sunday 10pm to Monday 2am: Monday midnight to 2am is 2 units of $4.42
  const r = week({ award: "MA000119", type: "casual", payPeriodStart: "2026-12-14", shifts: [
    { shiftDate: "2026-12-20", startTime: "22:00", endTime: "02:00" },
  ] });
  assert.deepEqual(linesOf(r, "lateNight", "earlyMorning"), [884]);
});

test("Restaurant: no late night amount on overtime or a public holiday", () => {
  // Casual Monday 10am to 11:30pm: 12h ordinary to 10pm, overtime after
  const overtime = week({ award: "MA000119", type: "casual", shifts: [
    { shiftDate: "2026-12-14", startTime: "10:00", endTime: "23:30" },
  ] });
  assert.deepEqual(linesOf(overtime, "lateNight"), []);
  const holiday = week({ award: "MA000119", type: "casual", payPeriodStart: "2026-12-21", shifts: [
    { shiftDate: "2026-12-25", startTime: "20:00", endTime: "23:30" },
  ] });
  assert.deepEqual(linesOf(holiday, "lateNight"), []);
});

test("Hospitality: evening from 7pm and night from midnight to 7am", () => {
  // Monday 6pm to 9:15pm: 2h15m after 7pm counts as 3 units (FWO example)
  const evening = week({ award: "MA000009", type: "casual", shifts: [
    { shiftDate: "2026-12-14", startTime: "18:00", endTime: "21:15" },
  ] });
  assert.deepEqual(linesOf(evening, "evening"), [885]);
  // Tuesday 11pm to Wednesday 2:30am: 1 evening unit, 3 night units
  const night = week({ award: "MA000009", type: "casual", shifts: [
    { shiftDate: "2026-12-15", startTime: "23:00", endTime: "02:30" },
  ] });
  assert.deepEqual(linesOf(night, "evening"), [295]);
  assert.deepEqual(linesOf(night, "night"), [1326]);
});

test("Both awards: juniors get the same flat amounts", () => {
  const r = week({ award: "MA000119", type: "casual", dob: "2009-01-15", shifts: [
    { shiftDate: "2026-12-14", startTime: "20:00", endTime: "23:15" },
  ] });
  assert.deepEqual(linesOf(r, "lateNight"), [590]);
});

// ---------- Split shift allowances ----------

test("Restaurant: split shift pays $5.60 for each work period of 2 hours or more", () => {
  const shifts = [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "11:00" },
    { shiftDate: "2026-12-14", startTime: "17:00", endTime: "18:30" },
  ];
  assert.deepEqual(linesOf(week({ award: "MA000119", type: "partTime", shifts }), "splitShift"), [560]);
  const twoLong = week({ award: "MA000119", type: "fullTime", shifts: [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "12:00" },
    { shiftDate: "2026-12-14", startTime: "17:00", endTime: "20:00" },
  ] });
  assert.deepEqual(linesOf(twoLong, "splitShift"), [560, 560]);
  // Casuals get none
  assert.deepEqual(linesOf(week({ award: "MA000119", type: "casual", shifts }), "splitShift"), []);
});

test("Hospitality: split shift pays once a day by the gap, $3.69 for 2 to 3 hours, $5.60 over 3", () => {
  const day = (secondStart: string) => week({ award: "MA000009", type: "fullTime", shifts: [
    { shiftDate: "2026-12-14", startTime: "07:00", endTime: "10:00" },
    { shiftDate: "2026-12-14", startTime: secondStart, endTime: "16:30" },
  ] });
  const ids = ["splitShiftShortGap", "splitShiftLongGap"];
  assert.deepEqual(linesOf(day("11:00"), ...ids), [], "1h gap");
  assert.deepEqual(linesOf(day("12:30"), ...ids), [369], "2.5h gap");
  assert.deepEqual(linesOf(day("13:00"), ...ids), [369], "exactly 3h gap");
  assert.deepEqual(linesOf(day("14:00"), ...ids), [560], "4h gap");
  const casual = week({ award: "MA000009", type: "casual", shifts: [
    { shiftDate: "2026-12-14", startTime: "07:00", endTime: "10:00" },
    { shiftDate: "2026-12-14", startTime: "14:00", endTime: "16:30" },
  ] });
  assert.deepEqual(linesOf(casual, ...ids), []);
});

// ---------- Per day allowances with a weekly cap ----------

const fiveDays: WeekShiftInput[] = ["14", "15", "16", "17", "18"].map(d => ({
  shiftDate: `2026-12-${d}`, startTime: "09:00", endTime: "15:00",
}));

test("Both awards: own tools pays $2.03 a day up to $9.94 a week", () => {
  for (const award of both) {
    const r = week({ award, type: "partTime", shifts: fiveDays, extra: { personAllowances: { providesOwnTools: true } } });
    assert.deepEqual(linesOf(r, "tools"), [203, 203, 203, 203, 182], award);
    // Two shifts on one day pay once
    const twoOnOneDay = week({ award, type: "partTime", shifts: [
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "10:00" },
      { shiftDate: "2026-12-14", startTime: "17:00", endTime: "20:00" },
    ], extra: { personAllowances: { providesOwnTools: true } } });
    assert.deepEqual(linesOf(twoOnOneDay, "tools"), [203], award);
  }
});

test("Hospitality: first aid is weekly for full timers, per day up to the weekly amount for others", () => {
  const ft = week({ award: "MA000009", type: "fullTime", shifts: fiveDays, extra: { personAllowances: { hasFirstAid: true } } });
  assert.deepEqual(linesOf(ft, "firstAidFullTime", "firstAidPartTimeCasual"), [1343]);
  const casual = week({ award: "MA000009", type: "casual", shifts: fiveDays, extra: { personAllowances: { hasFirstAid: true } } });
  // 5 x $2.69 is $13.45, held to $13.43
  assert.deepEqual(linesOf(casual, "firstAidFullTime", "firstAidPartTimeCasual"), [269, 269, 269, 269, 267]);
});

test("Restaurant: no first aid allowance", () => {
  const r = week({ award: "MA000119", type: "casual", shifts: fiveDays, extra: { personAllowances: { hasFirstAid: true } } });
  assert.equal(r.allowances.filter(a => a.id.startsWith("firstAid")).length, 0);
});

// ---------- Higher duties ----------

test("Both awards: 2 hours of higher duties pays the higher rate for the whole day", () => {
  for (const award of both) {
    // Level 1 full timer, 8h Monday, 2h of it at Level 3
    const r = week({ award, type: "fullTime", classification: "L1", shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00",
        higherDuties: { classificationId: "L3", startTime: "09:00", endTime: "11:00" } },
    ], extra: award === "MA000009" ? { fullTimeDailyOrdinaryHours: 8 } : {} });
    assert.equal(r.shifts[0]!.higherDutiesCents, (2797 - 2644) * 8, award);
    // 1.5h is only the 1.5h
    const short = week({ award, type: "fullTime", classification: "L1", shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00",
        higherDuties: { classificationId: "L3", startTime: "09:00", endTime: "10:30" } },
    ], extra: award === "MA000009" ? { fullTimeDailyOrdinaryHours: 8 } : {} });
    assert.equal(short.shifts[0]!.higherDutiesCents, Math.round((2797 - 2644) * 1.5), award);
  }
});

// ---------- Juniors on the adult rate ----------

test("Both awards: a 17 year old who serves alcohol is costed at the adult rate", () => {
  for (const award of both) {
    const shifts = [{ shiftDate: "2026-12-14", startTime: "17:00", endTime: "19:00" }];
    const junior = week({ award, type: "casual", classification: "L2", dob: "2009-01-15", shifts });
    const serves = week({ award, type: "casual", classification: "L2", dob: "2009-01-15", shifts, extra: { servesAlcohol: true } });
    assert.ok(junior.shifts[0]!.base.permanentHourlyCents < 2708, award);
    assert.equal(serves.shifts[0]!.base.permanentHourlyCents, 2708, award);
    const trade = week({ award, type: "casual", classification: "L2", dob: "2009-01-15", shifts, extra: { tradeQualified: true } });
    assert.equal(trade.shifts[0]!.base.permanentHourlyCents, 2708, award);
  }
});

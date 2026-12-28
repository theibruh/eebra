// Realistic shifts costed by hand, from the award text only, by two
// separate agents that never saw the engine code (17 Dec 2026). Both agents
// got the same unrounded dollars on every scenario. The engine rounds each
// piece of a shift to the cent (and rounds junior hourly rates to the cent
// first, as the Fair Work pay guide does), so it may differ by a few cents.
// This test fails if the engine drifts further than that.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { AUDIT_3B_EXPECTED, AUDIT_3B_SCENARIOS } from "./oracle-audit-3b-scenarios.ts";
import { AUDIT_EXPECTED, AUDIT_SCENARIOS } from "./oracle-audit-scenarios.ts";
import { GUARANTEED_HOURS_SCENARIOS } from "./oracle-guaranteed-hours-scenarios.ts";
import { MEAL_BREAK_SCENARIOS } from "./oracle-meal-break-scenarios.ts";
import { WORKED_BREAK_SCENARIOS } from "./oracle-worked-break-scenarios.ts";
import { costWeek, type WeekCostInput, type WeekShiftInput } from "./week-cost.ts";

type Scenario = {
  name: string;
  input: Partial<WeekCostInput> & Pick<WeekCostInput, "awardCode" | "employmentType">;
  shifts: WeekShiftInput[];
  handDollars: number;
  overtimeHours: number;
  // Minimum engagement hours topped up, when the scenario checks it
  topUpHours?: number;
};

const R = "MA000004" as const;
const F = "MA000003" as const;
const days = (list: string[], startTime: string, endTime: string, unpaidBreakMinutes = 0): WeekShiftInput[] =>
  list.map(d => ({ shiftDate: `2026-12-${d}`, startTime, endTime, unpaidBreakMinutes }));

const scenarios: Scenario[] = [
  { name: "S1 Retail full time Mon 9 to 5:30", input: { awardCode: R, employmentType: "fullTime" }, shifts: days(["14"], "09:00", "17:30", 30), handDollars: 222.48, overtimeHours: 0 },
  { name: "S2 Retail casual Saturday", input: { awardCode: R, employmentType: "casual" }, shifts: days(["19"], "08:00", "16:00", 30), handDollars: 312.8625, overtimeHours: 0 },
  { name: "S3 Retail part time Sunday", input: { awardCode: R, employmentType: "partTime", contractedWeeklyHours: 20 }, shifts: days(["20"], "09:00", "15:00"), handDollars: 250.29, overtimeHours: 0 },
  { name: "S4 Retail full time Mon 1pm to 9pm", input: { awardCode: R, employmentType: "fullTime" }, shifts: days(["14"], "13:00", "21:00"), handDollars: 243.3375, overtimeHours: 0 },
  { name: "S5 Retail casual 12 hours", input: { awardCode: R, employmentType: "casual" }, shifts: days(["14"], "07:00", "19:00"), handDollars: 431.055, overtimeHours: 1 },
  { name: "S6 Retail full time Christmas Day", input: { awardCode: R, employmentType: "fullTime", payPeriodStart: "2026-12-21" }, shifts: days(["25"], "09:00", "17:00"), handDollars: 500.58, overtimeHours: 0 },
  { name: "S7 Retail full time 42.5 hour week", input: { awardCode: R, employmentType: "fullTime" }, shifts: days(["14", "15", "16", "17", "18"], "08:00", "17:00", 30), handDollars: 1265.355, overtimeHours: 4.5 },
  { name: "S8 Fast Food full time Mon 10pm to 2am", input: { awardCode: F, employmentType: "fullTime" }, shifts: days(["14"], "22:00", "02:00"), handDollars: 125.145, overtimeHours: 0 },
  { name: "S9 Fast Food casual Sunday", input: { awardCode: F, employmentType: "casual" }, shifts: days(["20"], "10:00", "16:00"), handDollars: 250.29, overtimeHours: 0 },
  { name: "S10 Fast Food full time six days", input: { awardCode: F, employmentType: "fullTime" }, shifts: days(["14", "15", "16", "17", "18", "19"], "09:00", "15:00"), handDollars: 1140.21, overtimeHours: 6 },
  { name: "S11 Retail shiftworker Sat night into Sunday", input: { awardCode: R, employmentType: "fullTime", isShiftworker: true }, shifts: days(["19"], "22:00", "06:00", 30), handDollars: 375.435, overtimeHours: 0 },
  {
    name: "S12 Retail rest breach Mon late, Tue early",
    input: { awardCode: R, employmentType: "fullTime" },
    shifts: [...days(["14"], "14:00", "22:00", 30), ...days(["15"], "06:00", "14:00", 30)],
    handDollars: 660.4875,
    overtimeHours: 2,
  },
  {
    name: "S13 Fast Food 32 hours plus a Sunday hour",
    input: { awardCode: F, employmentType: "fullTime" },
    shifts: [...days(["14", "15", "16", "17"], "09:00", "17:00"), ...days(["20"], "18:00", "19:00")],
    handDollars: 924.6825,
    overtimeHours: 0,
  },
  { name: "S14 Retail casual aged 17", input: { awardCode: R, employmentType: "casual", dateOfBirth: "2009-06-01" }, shifts: days(["16"], "16:00", "20:00"), handDollars: 91.773, overtimeHours: 0 },
  {
    name: "S15 Fast Food early start before the roster",
    input: { awardCode: F, employmentType: "fullTime" },
    shifts: [{ shiftDate: "2026-12-14", startTime: "05:00", endTime: "12:00", rosteredStartTime: "06:00", rosteredEndTime: "12:00" }],
    handDollars: 208.575,
    overtimeHours: 1,
  },
  // Minimum engagement, hand costed by two more agents that never saw the code
  // (17 Dec 2026), using the reading recorded at the end of sources.md.
  { name: "M1 Retail casual Saturday 2h", input: { awardCode: R, employmentType: "casual" }, shifts: days(["19"], "08:00", "10:00"), handDollars: 125.145, overtimeHours: 0, topUpHours: 1 },
  { name: "M2 Retail part time 5pm to 7pm", input: { awardCode: R, employmentType: "partTime", contractedWeeklyHours: 15 }, shifts: days(["16"], "17:00", "19:00"), handDollars: 97.335, overtimeHours: 0, topUpHours: 1 },
  { name: "M3 Retail casual aged 16, 6pm to 8pm", input: { awardCode: R, employmentType: "casual", dateOfBirth: "2010-03-01" }, shifts: days(["17"], "18:00", "20:00"), handDollars: 62.595, overtimeHours: 0, topUpHours: 1 },
  {
    name: "M4 Retail school student 1h on a school day",
    input: { awardCode: R, employmentType: "casual", isFullTimeSchoolStudent: true },
    shifts: [{ shiftDate: "2026-12-15", startTime: "15:30", endTime: "16:30", onSchoolDay: true }],
    handDollars: 52.14375,
    overtimeHours: 0,
    topUpHours: 0.5,
  },
  { name: "M5 Fast Food casual Level 2 Sunday 1.5h", input: { awardCode: F, employmentType: "casual", classificationId: "L2" }, shifts: days(["20"], "11:00", "12:30"), handDollars: 154.6125, overtimeHours: 0, topUpHours: 1.5 },
  {
    name: "M6 Fast Food casual New Year's Eve into the holiday",
    input: { awardCode: F, employmentType: "casual", payPeriodStart: "2026-12-28" },
    shifts: days(["31"], "23:00", "00:30"),
    handDollars: 176.5935,
    overtimeHours: 0,
    topUpHours: 1.5,
  },
  { name: "M7 Retail full time 2h has no minimum", input: { awardCode: R, employmentType: "fullTime" }, shifts: days(["14"], "10:00", "12:00"), handDollars: 55.62, overtimeHours: 0, topUpHours: 0 },
  {
    name: "M8 Retail casual two 1h shifts on one day",
    input: { awardCode: R, employmentType: "casual" },
    shifts: [...days(["16"], "09:00", "10:00"), ...days(["16"], "14:00", "15:00")],
    handDollars: 208.575,
    overtimeHours: 0,
    topUpHours: 4,
  },
];

for (const s of scenarios) {
  test(`Hand costed: ${s.name}`, () => {
    const r = costWeek({
      classificationId: "L1",
      payPeriodStart: "2026-12-14",
      dateOfBirth: "1995-01-15",
      startDate: "2024-01-01",
      jurisdiction: "NSW",
      ...s.input,
      shifts: s.shifts,
    });
    const engineCents = r.ordinaryCentsTotal + r.overtimeCentsTotal;
    const handCents = s.handDollars * 100;
    assert.ok(
      Math.abs(engineCents - handCents) <= 3,
      `engine ${engineCents} cents, hand ${handCents.toFixed(2)} cents`,
    );
    assert.equal(r.overtimeHoursTotal, s.overtimeHours);
    if (s.topUpHours !== undefined) assert.equal(r.minimumEngagementHoursTotal, s.topUpHours);
  });
}

// The engine audit gate: every scenario hand costed by two checkers, locked to
// the agreed figures so any change to wage maths that moves one fails here.
const allAudits = [
  ...AUDIT_SCENARIOS.map(sc => ({ sc, expected: AUDIT_EXPECTED[sc.id] })),
  ...AUDIT_3B_SCENARIOS.map(sc => ({ sc, expected: AUDIT_3B_EXPECTED[sc.id] })),
];
for (const { sc, expected } of allAudits) {
  test(`Audit ${sc.id} (slice ${sc.slice})`, () => {
    assert.ok(expected != null, `no agreed figures for ${sc.id}`);
    const r = costWeek(sc.input);
    assert.equal(r.ordinaryCentsTotal + r.overtimeCentsTotal, expected.wagesCents, sc.text);
    assert.equal(r.overtimeHoursTotal, expected.overtimeHours, sc.text);
    assert.equal(r.minimumEngagementHoursTotal, expected.topUpHours, sc.text);
    assert.equal(r.allowanceCentsTotal, expected.allowanceCents, sc.text);
    assert.equal(r.superCents, expected.superCents, sc.text);
  });
}

// Late or missed meal breaks: within 3 cents of the hand costing on every
// line, minutes exact, and the extra changes nothing else on the shift.
for (const sc of MEAL_BREAK_SCENARIOS) {
  test(`Meal break ${sc.id}: ${sc.text}`, () => {
    const r = costWeek(sc.input);
    const near = (engineCents: number, handDollars: number, what: string) => assert.ok(
      Math.abs(engineCents - handDollars * 100) <= 3,
      `${what}: engine ${engineCents} cents, hand ${(handDollars * 100).toFixed(2)} cents`,
    );
    const penalties = r.shifts.flatMap(shift => shift.mealBreakPenalty == null ? [] : [shift.mealBreakPenalty]);
    near(r.ordinaryCentsTotal + r.overtimeCentsTotal, sc.hand.wages, "wages");
    near(r.allowanceCentsTotal, sc.hand.allowances, "allowances");
    near(r.mealBreakPenaltyCentsTotal, sc.hand.extra, "meal break extra");
    near(r.superCents, sc.hand.super, "super");
    assert.equal(r.overtimeHoursTotal, sc.hand.overtimeHours);
    assert.equal(penalties.reduce((sum, p) => sum + p.minutes, 0), sc.hand.extraMinutes);
    assert.equal(penalties.reduce((sum, p) => sum + p.overtimeMinutes, 0), sc.hand.extraOvertimeMinutes);
    assert.equal(r.grandTotalCents, r.ordinaryCentsTotal + r.overtimeCentsTotal + r.allowanceCentsTotal + r.mealBreakPenaltyCentsTotal);

    const without = costWeek({ ...sc.input, shifts: sc.input.shifts.map(shift => ({ ...shift, mealBreaks: undefined })) });
    assert.equal(without.mealBreakPenaltyCentsTotal, 0);
    assert.equal(without.grandTotalCents, r.grandTotalCents - r.mealBreakPenaltyCentsTotal);
    assert.deepEqual(without.shifts.map(shift => shift.segments), r.shifts.map(shift => shift.segments));
  });
}

// Working through a planned unpaid break: within 3 cents of the hand costing on every line, hours exact, and
// leaving the new input out never costs more.
for (const sc of WORKED_BREAK_SCENARIOS) {
  test(`Worked break ${sc.id}: ${sc.text}`, () => {
    const r = costWeek(sc.input);
    const near = (engineCents: number, handDollars: number, what: string) => assert.ok(
      Math.abs(engineCents - handDollars * 100) <= 3,
      `${what}: engine ${engineCents} cents, hand ${(handDollars * 100).toFixed(2)} cents`,
    );
    assert.ok(Math.abs(r.ordinaryHoursTotal - sc.hand.ordinaryHours) < 1e-5, `ordinary ${r.ordinaryHoursTotal}`);
    assert.ok(Math.abs(r.overtimeHoursTotal - sc.hand.overtimeHours) < 1e-5, `overtime ${r.overtimeHoursTotal}`);
    near(r.ordinaryCentsTotal + r.overtimeCentsTotal, sc.hand.wages, "wages");
    near(r.mealBreakPenaltyCentsTotal, sc.hand.extra, "meal break extra");
    near(r.superCents, sc.hand.super, "super");
    const without = costWeek({ ...sc.input, shifts: sc.input.shifts.map(shift => ({ ...shift, workedBreak: undefined })) });
    assert.ok(without.grandTotalCents <= r.grandTotalCents);
  });
}

// Agreed, guaranteed and full time hours when some of the week is overtime: hours exact, dollars within 3 cents
for (const sc of GUARANTEED_HOURS_SCENARIOS) {
  test(`Guaranteed hours ${sc.id}: ${sc.text}`, () => {
    const r = costWeek(sc.input);
    const near = (engine: number, hand: number, room: number, what: string) =>
      assert.ok(Math.abs(engine - hand) <= room, `${what}: engine ${engine}, hand ${hand}`);
    near(r.ordinaryHoursTotal, sc.hand.ordinaryHours, 1e-4, "ordinary hours");
    near(r.overtimeHoursTotal, sc.hand.overtimeHours, 1e-4, "overtime hours");
    near(r.grandTotalCents, sc.hand.wages * 100, 3, "wages");
    near(r.guaranteedHoursShortfall?.hours ?? 0, sc.hand.owedHours, 1e-4, "hours owed");
    near(r.guaranteedHoursShortfall?.cents ?? 0, sc.hand.owed * 100, 3, "owed");
  });
}

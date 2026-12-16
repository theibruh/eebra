// Fifteen realistic shifts costed by hand, from the award text only, by two
// separate agents that never saw the engine code (17 Dec 2026). Both agents
// got the same unrounded dollars on every scenario. The engine rounds each
// piece of a shift to the cent (and rounds junior hourly rates to the cent
// first, as the Fair Work pay guide does), so it may differ by a few cents.
// This test fails if the engine drifts further than that.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { costWeek, type WeekCostInput, type WeekShiftInput } from "./week-cost.ts";

type Scenario = {
  name: string;
  input: Partial<WeekCostInput> & Pick<WeekCostInput, "awardCode" | "employmentType">;
  shifts: WeekShiftInput[];
  handDollars: number;
  overtimeHours: number;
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
  });
}

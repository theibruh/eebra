// Late or missed meal break extra (Restaurant and Hospitality 16.5 and 16.6):
// the odd situations the hand costed scenarios don't reach. Level 3 is $27.97
// an hour, so the extra is 1398.5 cents an hour.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { AwardCode } from "./award-types.ts";
import { costWeek, type MealBreaksInput, type WeekCostInput, type WeekShiftInput } from "./week-cost.ts";

const R = "MA000119" as const;
const H = "MA000009" as const;

function cost(awardCode: AwardCode, shifts: WeekShiftInput[], extra: Partial<WeekCostInput> = {}) {
  return costWeek({
    awardCode,
    classificationId: "L3",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "casual",
    jurisdiction: "NSW",
    shifts,
    ...extra,
  });
}

function shift(startTime: string, endTime: string, mealBreaks: MealBreaksInput | null | undefined, extra: Partial<WeekShiftInput> = {}): WeekShiftInput {
  return { shiftDate: "2026-12-14", startTime, endTime, mealBreaks, ...extra };
}

const minutesOf = (r: ReturnType<typeof costWeek>) => r.shifts.map(entry => entry.mealBreakPenalty?.minutes ?? 0);

test("Breaks not known: no extra and no flag, however long the shift", () => {
  for (const award of [R, H]) {
    for (const mealBreaks of [undefined, null]) {
      const r = cost(award, [shift("08:00", "20:00", mealBreaks)]);
      assert.equal(r.mealBreakPenaltyCentsTotal, 0);
      assert.equal(r.shifts[0]!.mealBreakPenalty, null);
      assert.ok(!r.flags.some(flag => flag.kind === "mealBreakPenalty" || flag.kind === "mealBreakDeclined"));
    }
  }
});

test("The extra is its own line, with times, minutes and a flag", () => {
  const r = cost(H, [shift("20:00", "04:30", { taken: [{ startTime: "03:00", minutes: 30 }] }, { unpaidBreakMinutes: 30 })]);
  assert.deepEqual(r.shifts[0]!.mealBreakPenalty, {
    reason: "late", fromDate: "2026-12-15", fromTime: "02:00", toDate: "2026-12-15", toTime: "03:00",
    minutes: 60, overtimeMinutes: 0, percent: 50, cents: 1399, ordinaryCents: 1399, overtimeCents: 0,
  });
  const flag = r.flags.find(entry => entry.kind === "mealBreakPenalty");
  assert.equal(flag?.minutes, 60);
  assert.equal(flag?.date, "2026-12-14");
});

test("An extra ending at midnight reads 24:00 on the day it ran", () => {
  const penalty = cost(H, [shift("16:00", "24:00", { taken: [] })]).shifts[0]!.mealBreakPenalty!;
  assert.deepEqual([penalty.toDate, penalty.toTime, penalty.minutes], ["2026-12-14", "24:00", 120]);
});

test("The reason says why no break counted", () => {
  const reason = (taken: MealBreaksInput["taken"]) => cost(H, [shift("09:00", "17:00", { taken })]).shifts[0]!.mealBreakPenalty?.reason ?? null;
  assert.equal(reason([]), "notTaken");
  assert.equal(reason([{ startTime: "12:00", minutes: 29 }]), "tooShort");
  assert.equal(reason([{ startTime: "10:59", minutes: 30 }]), "tooEarly");
  assert.equal(reason([{ startTime: "11:00", minutes: 30 }]), null);
  assert.equal(reason([{ startTime: "16:00", minutes: 30 }, { startTime: "12:00", minutes: 10 }]), "late");
});

test("A short late break does not stop the extra, the next full one does", () => {
  const r = cost(H, [shift("09:00", "18:00", { taken: [{ startTime: "15:30", minutes: 15 }, { startTime: "16:30", minutes: 30 }] }, { unpaidBreakMinutes: 30 })]);
  assert.deepEqual(minutesOf(r), [90]);
});

test("Restaurant: a break before its rostered time costs nothing, one minute late costs one minute", () => {
  const at = (startTime: string) => minutesOf(cost(R, [shift("09:00", "17:00", { taken: [{ startTime, minutes: 30 }], rosteredStartTime: "13:00" }, { unpaidBreakMinutes: 30 })]))[0];
  assert.equal(at("12:00"), 0);
  assert.equal(at("13:00"), 0);
  assert.equal(at("13:01"), 1);
});

test("Restaurant: a time agreed under 16.4 counts, and the agreement never moves it past 6.5 hours", () => {
  const minutes = (mealBreaks: MealBreaksInput) => minutesOf(cost(R, [shift("09:00", "17:00", mealBreaks)]))[0];
  assert.equal(minutes({ taken: [], agreedLaterBreak: true }), 90);
  assert.equal(minutes({ taken: [], agreedLaterBreak: true, rosteredStartTime: "15:15" }), 105);
  assert.equal(minutes({ taken: [], agreedLaterBreak: true, rosteredStartTime: "16:00" }), 90);
  // Without an agreement the 6 hour limit holds
  assert.equal(minutes({ taken: [], rosteredStartTime: "15:15" }), 120);
  // A rostered time in the first hour, or outside the shift, is no rostered time
  assert.equal(minutes({ taken: [], rosteredStartTime: "09:30" }), 120);
  assert.equal(minutes({ taken: [], rosteredStartTime: "08:00" }), 120);
});

test("Hospitality has no 6.5 hour agreement", () => {
  assert.deepEqual(minutesOf(cost(H, [shift("09:00", "17:00", { taken: [], agreedLaterBreak: true })])), [120]);
});

test("Hospitality needs more than 6 hours worked, an unpaid break does not count toward it", () => {
  const early = { taken: [{ startTime: "10:00", minutes: 30 }] };
  assert.deepEqual(minutesOf(cost(H, [shift("09:00", "15:30", early, { unpaidBreakMinutes: 30 })])), [0]);
  assert.deepEqual(minutesOf(cost(H, [shift("09:00", "15:31", early, { unpaidBreakMinutes: 30 })])), [31]);
});

test("A gap over an hour starts a new shift with its own 6 hours", () => {
  const r = cost(H, [shift("06:00", "11:00", { taken: [] }), shift("12:01", "18:31", { taken: [] })]);
  assert.deepEqual(minutesOf(r), [0, 30]);
  const oneShift = cost(H, [shift("06:00", "11:00", { taken: [] }), shift("12:00", "18:30", { taken: [] })]);
  assert.deepEqual(minutesOf(oneShift), [0, 0]);
});

test("A block with breaks not known never joins the one next to it", () => {
  const r = cost(H, [shift("09:00", "14:00", undefined), shift("14:10", "18:00", { taken: [] })]);
  assert.deepEqual(minutesOf(r), [0, 0]);
});

test("Worked on past midnight as a second record: one shift, one 6 hour count", () => {
  const r = cost(H, [
    shift("17:00", "24:00", { taken: [] }),
    shift("00:00", "02:00", { taken: [] }, { shiftDate: "2026-12-15" }),
  ]);
  assert.deepEqual(minutesOf(r), [60, 120]);
});

test("Clocks going back: 6 real hours, not 6 clock hours", () => {
  // Sunday 4 April 2027 at 3:00am clocks go back to 2:00am. 10pm to 5am is 8 real hours
  const r = cost(H, [shift("22:00", "05:00", { taken: [] }, { shiftDate: "2027-04-03" })], { payPeriodStart: "2027-03-29" });
  assert.deepEqual(minutesOf(r), [120]);
  assert.equal(r.shifts[0]!.mealBreakPenalty!.fromTime, "03:00");
});

test("The same dollars whatever the time already pays", () => {
  // Weekday, Saturday, Sunday and Christmas Day, casual and full time on a long day
  for (const shiftDate of ["2026-12-21", "2026-12-25", "2026-12-26", "2026-12-27"]) {
    for (const award of [R, H]) {
      const r = cost(award, [shift("09:00", "17:00", { taken: [] }, { shiftDate })], { payPeriodStart: "2026-12-21" });
      assert.equal(r.mealBreakPenaltyCentsTotal, 2797);
    }
  }
});

test("Declined: nothing paid, and a flag says how long would have counted", () => {
  const r = cost(H, [shift("09:00", "17:00", { taken: [], offeredAndDeclined: true })]);
  assert.equal(r.mealBreakPenaltyCentsTotal, 0);
  assert.equal(r.flags.find(flag => flag.kind === "mealBreakDeclined")?.minutes, 120);
});

test("Bad break input is refused", () => {
  assert.throws(() => cost(H, [shift("09:00", "17:00", { taken: [{ startTime: "12:00", minutes: Number.NaN }] })]), /Break minutes/);
  assert.throws(() => cost(H, [shift("09:00", "17:00", { taken: [{ startTime: "12:00", minutes: -5 }] })]), /Break minutes/);
  assert.throws(() => cost(H, [shift("09:00", "17:00", { taken: [{ startTime: "noon", minutes: 30 }] })]), /not a break time/);
});

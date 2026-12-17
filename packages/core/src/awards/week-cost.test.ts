// Tests for costWeek. Checks overtime triggers, overtime tiered rates, super,
// and the weekly roll up. Figures come from hand working each scenario against
// the award.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { EmploymentType } from "../types.ts";
import type { AwardCode } from "./award-types.ts";
import type { Jurisdiction } from "./public-holidays.ts";
import { SUPER_PERCENT, costWeek, type WeekCostInput, type WeekShiftInput } from "./week-cost.ts";

function week(args: {
  award?: AwardCode;
  classification?: string;
  type?: EmploymentType;
  dob?: string | null;
  startDate?: string | null;
  jurisdiction?: Jurisdiction;
  payPeriodStart?: string;
  shifts: WeekShiftInput[];
}) {
  return costWeek({
    awardCode: args.award ?? "MA000004",
    classificationId: args.classification ?? "L1",
    payPeriodStart: args.payPeriodStart ?? "2026-12-14", // Monday
    dateOfBirth: args.dob === undefined ? "1995-01-15" : args.dob,
    startDate: args.startDate === undefined ? "2024-01-01" : args.startDate,
    employmentType: args.type ?? "fullTime",
    jurisdiction: args.jurisdiction ?? "NSW",
    shifts: args.shifts,
  });
}

// ---------- Ordinary only, no overtime ----------

test("38 hours Mon-Fri 8h/day except one 6h day is all ordinary", () => {
  const r = week({
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 }, // Mon 8h
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 }, // Tue 8h
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 }, // Wed 8h
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 }, // Thu 8h
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "15:30", unpaidBreakMinutes: 30 }, // Fri 6h
    ],
  });
  // Paid hours: 5 × 7.5 + 5 (last day paid) = 37.5. Last shift ends 15:30, 30m break, paid 6h.
  // Actually: 4 × (8h - 0.5h break) + (6.5h - 0.5h break) = 4 × 7.5 + 6 = 36 paid hours
  // Hmm let me recompute with correct totals.
  assert.equal(r.ordinaryHoursTotal, 36);
  assert.equal(r.overtimeHoursTotal, 0);
  // Per-shift break deduction rounds 1391 each × 5 = 6955. Gross 22248×4 + 18077 = 107069.
  // Net ordinary 100114 (2 cents off the theoretical 36×2781 due to per-shift rounding).
  assert.equal(r.ordinaryCentsTotal, 100114);
  // 36 of 38 rostered, so 2 guaranteed hours come back as their own line
  assert.equal(r.guaranteedHoursShortfall?.hours, 2);
  assert.deepEqual(r.flags.map(f => f.kind), ["guaranteedHoursShortfall"]);
});

// ---------- Weekly overtime trigger ----------

test("Retail: 40h week (8h x 5 days) triggers 2h weekly overtime on Friday", () => {
  const r = week({
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "17:00" }, // 2h OT comes out of this one
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.overtimeHoursTotal, 2);
  // First 3h of OT on that day at 150%. Only 2h OT, so all at 150%.
  // The OT is the LAST 2h of Friday (3pm-5pm), carved out. The 3pm-5pm was ordinary 100%, now OT 150%.
  // 38h × $27.81 ordinary + 2h × 1.50 × $27.81 OT = $1,056.78 + $83.43 = $1,140.21
  assert.equal(r.ordinaryCentsTotal, 105678);
  assert.equal(r.overtimeCentsTotal, 8343);
  assert.equal(r.grandTotalCents, 114021);
  assert.ok(r.flags.some(f => f.kind === "pastWeeklyLimit"));
});

// ---------- Daily overtime trigger ----------

test("Retail: a single 10h Monday is the long day, all ordinary (clause 15.5)", () => {
  const r = week({
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "19:00" }, // 10h
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 10);
  assert.equal(r.overtimeHoursTotal, 0);
  // 9am-6pm 9h × 100% = 25029. 6pm-7pm 1h weekday evening 125% = round(3476.25) = 3476.
  assert.equal(r.ordinaryCentsTotal, 25029 + 3476);
  assert.ok(r.flags.some(f => f.kind === "longDayUsed" && f.date === "2026-12-14"));
  assert.ok(!r.flags.some(f => f.kind === "pastDailyLimit"));
});

test("Retail: a second 10h day in the week pays 1h daily overtime", () => {
  // Monday takes the long day (earliest of equal days). Tuesday is capped at 9h.
  const r = week({
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "19:00" }, // Mon 10h
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "19:00" }, // Tue 10h
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 19);
  assert.equal(r.overtimeHoursTotal, 1);
  // Mon 28505. Tue 9h × 100% = 25029, and 6pm-7pm (was evening 125%) becomes OT 150% = 4172.
  assert.equal(r.ordinaryCentsTotal, 28505 + 25029);
  assert.equal(r.overtimeCentsTotal, 4172);
  assert.ok(r.flags.some(f => f.kind === "pastDailyLimit" && f.date === "2026-12-15"));
  assert.ok(r.flags.some(f => f.kind === "longDayUsed" && f.date === "2026-12-14"));
});

test("Retail: 16h Monday = 11h long day + 5h OT split 3h@150% and 2h@200%", () => {
  // 7am-11pm. 9pm-11pm is outside the span, so OT either way. 14h inside span,
  // capped at 11. OT = 16 - 11 = 5h, carved from the end: 6pm-11pm (evening 125%).
  const r = week({
    shifts: [
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "23:00" },
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 11);
  assert.equal(r.overtimeHoursTotal, 5);
  // Ordinary 7am-6pm 11h × 100% = 30591.
  // OT 3h × 150% = round(12514.5) = 12515, then 2h × 200% = 11124.
  assert.equal(r.ordinaryCentsTotal, 30591);
  assert.equal(r.overtimeCentsTotal, 12515 + 11124);
});

// ---------- Overtime on Sunday is flat 200% ----------

test("Retail: 10h Sunday shift = 9h ordinary 150% + 1h overtime 200%", () => {
  // 2026-12-20 is Sunday. Sunday's span is 9am-6pm, so 6pm-7pm is outside the
  // span and is overtime even though the 10h day is within the long day cap.
  const r = week({
    shifts: [{ shiftDate: "2026-12-20", startTime: "09:00", endTime: "19:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 9);
  assert.equal(r.overtimeHoursTotal, 1);
  // 9 × 1.50 × $27.81 (ordinary at Sunday rate) + 1 × 2.00 × $27.81 (OT at Sunday OT rate)
  // = 9 × 1.5 × 2781 = 37544 (rounded from 37543.5) → 37544
  // 1 × 2.00 × 2781 = 5562
  assert.equal(r.ordinaryCentsTotal, Math.round(9 * 1.5 * 2781));
  assert.equal(r.overtimeCentsTotal, 5562);
});

// ---------- Overtime on public holiday is flat 250% ----------

test("Retail: 12h Christmas Day shift = 11h ord 225% + 1h OT 250%", () => {
  // 2026-12-25 Christmas Day NSW (a Friday). 7am-7pm sits inside the span.
  const r = week({
    shifts: [{ shiftDate: "2026-12-25", startTime: "07:00", endTime: "19:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 11);
  assert.equal(r.overtimeHoursTotal, 1);
  // 11 × 2.25 × 2781 = 68829.75 → 68830. 1 × 2.50 × 2781 = 6952.5 → 6953.
  assert.equal(r.ordinaryCentsTotal, 68830);
  assert.equal(r.overtimeCentsTotal, 6953);
});

// ---------- Casual overtime ----------

test("Casual Retail: 12h Monday gets 175% for the first OT hour", () => {
  // Table 10 gives casuals 11h on one day of the week too.
  const r = week({
    type: "casual",
    shifts: [{ shiftDate: "2026-12-14", startTime: "07:00", endTime: "19:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 11);
  assert.equal(r.overtimeHoursTotal, 1);
  // Ordinary 7am-6pm 11h × 125% casual = 38238.75 → 38239. OT 6pm-7pm 175% = 4866.75 → 4867.
  assert.equal(r.ordinaryCentsTotal, 38239);
  assert.equal(r.overtimeCentsTotal, 4867);
});

// ---------- Fast Food overtime past 2h tier ----------

test("Fast Food: 14h Monday = 11h ordinary + 3h OT (2h@150, 1h@200)", () => {
  const r = week({
    award: "MA000003",
    classification: "L1",
    shifts: [{ shiftDate: "2026-12-14", startTime: "08:00", endTime: "22:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 11);
  assert.equal(r.overtimeHoursTotal, 3);
  // Fast Food first 2h OT at 150%, after at 200%
  // Ordinary: 11h at Fast Food hourly. 11 × $27.81 = $305.91
  // But wait, Fast Food has late evening 10pm-midnight at 110%. The shift ends 10pm so doesn't trigger.
  // Actually 8am-22:00 = 8am-10pm. Ordinary 8am-7pm (11h), OT 7pm-10pm (3h).
  // Of the 3h OT: 2h at 150%, then 1h at 200%. But does the 10pm-11pm band matter? Shift ends at 10pm.
  // So OT: 7pm-9pm at 150%, 9pm-10pm at 200%.
  assert.equal(r.ordinaryCentsTotal, Math.round(11 * 2781));
  assert.equal(r.overtimeCentsTotal, Math.round(2 * 1.50 * 2781) + Math.round(1 * 2.00 * 2781));
});

// ---------- Super ----------

test("super is 12 percent of ordinary earnings only, not overtime", () => {
  const r = week({
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "17:00" }, // 2h OT
    ],
  });
  // Ordinary: 38h × $27.81 = $1,056.78. Super: 12% of that = $126.81
  assert.equal(r.ordinaryCentsTotal, 105678);
  assert.equal(r.superCents, Math.round(105678 * SUPER_PERCENT / 100));
  // Super ignores the overtime
  assert.notEqual(r.superCents, Math.round(r.grandTotalCents * SUPER_PERCENT / 100));
});

// ---------- Break deduction stays correct ----------

test("unpaid break during ordinary time pushes overtime out", () => {
  // 7am-7pm is 12h. With a 30 minute break, 11.5h paid: 11h ordinary + 0.5h OT.
  // Without the break: 11h ordinary + 1h OT. So the break both deducts pay and
  // shifts 0.5h from overtime back to ordinary at the evening band.
  const withBreak = week({
    shifts: [{ shiftDate: "2026-12-14", startTime: "07:00", endTime: "19:00", unpaidBreakMinutes: 30 }],
  });
  const noBreak = week({
    shifts: [{ shiftDate: "2026-12-14", startTime: "07:00", endTime: "19:00" }],
  });
  // withBreak: 11h × 100% = 30591, 0.5h evening 125% = round(1738.125) = 1738,
  // 0.5h OT 150% = round(2085.75) = 2086, break 0.5h at 100% = round(1390.5) = 1391.
  // 30591 + 1738 + 2086 - 1391 = 33024
  assert.equal(withBreak.grandTotalCents, 33024);
  // noBreak: 30591 + 1h OT 150% (4172) = 34763
  assert.equal(noBreak.grandTotalCents, 34763);
});

// ---------- Invariants ----------

test("casual never below permanent across a whole week", () => {
  const shifts: WeekShiftInput[] = [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" },
    { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" },
    { shiftDate: "2026-12-19", startTime: "09:00", endTime: "17:00" }, // Sat
  ];
  const perm = week({ type: "fullTime", shifts });
  const cas = week({ type: "casual", shifts });
  assert.ok(cas.grandTotalCents > perm.grandTotalCents);
});

test("adding one more hour never lowers total", () => {
  const short = week({
    shifts: [{ shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" }],
  });
  const long = week({
    shifts: [{ shiftDate: "2026-12-14", startTime: "09:00", endTime: "18:00" }],
  });
  assert.ok(long.grandTotalCents >= short.grandTotalCents);
});

test("shift order doesn't change the total", () => {
  const shifts: WeekShiftInput[] = [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" },
    { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" },
    { shiftDate: "2026-12-16", startTime: "09:00", endTime: "17:00" },
    { shiftDate: "2026-12-17", startTime: "09:00", endTime: "17:00" },
    { shiftDate: "2026-12-18", startTime: "09:00", endTime: "17:00" },
  ];
  const forward = week({ shifts });
  const reversed = week({ shifts: [...shifts].reverse() });
  assert.equal(forward.grandTotalCents, reversed.grandTotalCents);
});

test("empty week gives zero everywhere", () => {
  const r = week({ shifts: [] });
  assert.equal(r.grandTotalCents, 0);
  assert.equal(r.superCents, 0);
  assert.equal(r.shifts.length, 0);
  // A full timer with nothing rostered is still owed 38 ordinary hours
  assert.deepEqual(r.guaranteedHoursShortfall, { hours: 38, cents: 38 * 2781, superCents: Math.round(38 * 2781 * 0.12) });
  assert.deepEqual(r.flags.map(f => f.kind), ["guaranteedHoursShortfall"]);
});

// ---------- Daily OT crosses with weekly ----------

test("daily OT past 9h on Monday also counts against weekly 38h cap", () => {
  const r = week({
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "19:00" }, // 10h: 9 ord + 1 OT
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "19:00" }, // 10h: 9 ord + 1 OT
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "19:00" }, // 10h: 9 ord + 1 OT
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "19:00" }, // 10h: 9 ord + 1 OT
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "15:00" }, // 6h: 2 ord + 4 OT (weekly past 38)
    ],
  });
  // 9+9+9+9+2 = 38 ordinary. Total hours 46. Overtime 8.
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.overtimeHoursTotal, 8);
});

// ---------- Multiple shifts same day ----------

test("two shifts on the same day combine for the daily cap", () => {
  const r = week({
    shifts: [
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "13:00" }, // 6h
      { shiftDate: "2026-12-14", startTime: "14:00", endTime: "20:00" }, // 6h = 12h total on Mon
    ],
  });
  // Long day cap 11h: 11h ordinary + 1h OT, OT comes from the end of the second shift (7pm-8pm)
  assert.equal(r.ordinaryHoursTotal, 11);
  assert.equal(r.overtimeHoursTotal, 1);
  assert.equal(r.shifts[0]!.overtimeHours, 0);
  assert.equal(r.shifts[1]!.overtimeHours, 1);
});

// ---------- Retail long day (clause 15.5) ----------

test("Retail long day: 10h Monday is all ordinary", () => {
  // 7am-5pm = 10h straight ordinary (no evening band in this window).
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [{ shiftDate: "2026-12-14", startTime: "07:00", endTime: "17:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 10);
  assert.equal(r.overtimeHoursTotal, 0);
  // 10 × $27.81 = $278.10
  assert.equal(r.ordinaryCentsTotal, 27810);
  assert.equal(r.overtimeCentsTotal, 0);
  assert.ok(r.flags.some(f => f.kind === "longDayUsed" && f.date === "2026-12-14"));
  // No daily limit flag because the 11h long day cap applies
  assert.ok(!r.flags.some(f => f.kind === "pastDailyLimit"));
});

test("Retail long day: 12h Monday = 11 ordinary + 1 OT", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [{ shiftDate: "2026-12-14", startTime: "07:00", endTime: "19:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 11);
  assert.equal(r.overtimeHoursTotal, 1);
  // 12h shift 7am-7pm. Ordinary bands: 7am-6pm (11h @ 100%), 6pm-7pm (1h @ 125% evening).
  // With long-day, the 12th hour is OT. That takes the 125% segment (1h evening) and
  // turns it into 150% OT. So ordinary = 11h at 100%.
  assert.equal(r.ordinaryCentsTotal, 11 * 2781);
  assert.equal(r.overtimeCentsTotal, Math.round(1 * 1.50 * 2781));
  // Daily limit flag still fires because 12 > 11
  assert.ok(r.flags.some(f => f.kind === "pastDailyLimit"));
});

test("Retail long day applies to casuals and part time too (Table 10, clause 15.5)", () => {
  for (const employmentType of ["casual", "partTime"] as const) {
    const r = costWeek({
      awardCode: "MA000004",
      classificationId: "L1",
      payPeriodStart: "2026-12-14",
      dateOfBirth: "1995-01-15",
      startDate: "2024-01-01",
      employmentType,
      jurisdiction: "NSW",
      shifts: [{ shiftDate: "2026-12-14", startTime: "07:00", endTime: "17:00" }],
    });
    assert.equal(r.ordinaryHoursTotal, 10, employmentType);
    assert.equal(r.overtimeHoursTotal, 0, employmentType);
    assert.ok(r.flags.some(f => f.kind === "longDayUsed"), employmentType);
  }
});

test("Retail long day: picks the day with the most hours when two are over 9h", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "17:00" }, // Mon 10h
      { shiftDate: "2026-12-15", startTime: "07:00", endTime: "18:00" }, // Tue 11h (longer)
    ],
  });
  // Tue gets the long day (11h ordinary).
  // Mon still at 9h cap -> 9 ordinary + 1 OT.
  // Weekly cap 38, not reached (20 ordinary).
  assert.equal(r.ordinaryHoursTotal, 20);
  assert.equal(r.overtimeHoursTotal, 1);
  assert.ok(r.flags.some(f => f.kind === "longDayUsed" && f.date === "2026-12-15"));
  assert.ok(r.flags.some(f => f.kind === "pastDailyLimit" && f.date === "2026-12-14"));
});

test("Fast Food: no long day, 12h Monday = 11h ordinary + 1h OT at 150%", () => {
  const r = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [{ shiftDate: "2026-12-14", startTime: "07:00", endTime: "19:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 11);
  assert.equal(r.overtimeHoursTotal, 1);
  assert.equal(r.ordinaryCentsTotal, 30591);
  assert.equal(r.overtimeCentsTotal, 4172);
  assert.ok(!r.flags.some(f => f.kind === "longDayUsed"));
});

// ---------- Fast Food: more than 5 days a week (clause 20.1(a)(d)) ----------

test("Fast Food full time: day 6 of the week is all overtime", () => {
  // 6 × 7h = 42h paid. Days 1-5 = 35h ordinary (within 38 cap). Day 6 = all OT.
  const r = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "16:00" }, // Mon
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "16:00" }, // Tue
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "16:00" }, // Wed
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "16:00" }, // Thu
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "16:00" }, // Fri
      { shiftDate: "2026-12-19", startTime: "09:00", endTime: "16:00" }, // Sat day 6
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 35);
  assert.equal(r.overtimeHoursTotal, 7);
  assert.ok(r.flags.some(f => f.kind === "pastDaysPerWeek" && f.date === "2026-12-19"));
});

test("Fast Food full time: day 6 drops back to ordinary when next week has 4 days", () => {
  const r = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    nextWeekWorkedDays: 4,
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-19", startTime: "09:00", endTime: "16:00" }, // Sat day 6
    ],
  });
  // 42h paid. Weekly cap 38 still applies. 38 ordinary, 4 OT.
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.overtimeHoursTotal, 4);
  assert.ok(!r.flags.some(f => f.kind === "pastDaysPerWeek"));
});

test("Fast Food full time: day 7 is always overtime even with the exemption", () => {
  const r = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    nextWeekWorkedDays: 2,
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "15:00" }, // Mon 6h
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "15:00" }, // Tue 6h
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "15:00" }, // Wed 6h
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "15:00" }, // Thu 6h
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "15:00" }, // Fri 6h
      { shiftDate: "2026-12-19", startTime: "09:00", endTime: "15:00" }, // Sat 6h (day 6, exempt)
      { shiftDate: "2026-12-20", startTime: "09:00", endTime: "15:00" }, // Sun 6h (day 7)
    ],
  });
  // Days 1-6: 36h ordinary. Day 7 (Sunday): 6h all OT at Sunday OT rate 200%.
  assert.equal(r.ordinaryHoursTotal, 36);
  assert.equal(r.overtimeHoursTotal, 6);
  assert.ok(r.flags.some(f => f.kind === "pastDaysPerWeek" && f.date === "2026-12-20"));
  assert.ok(!r.flags.some(f => f.kind === "pastDaysPerWeek" && f.date === "2026-12-19"));
});

test("Fast Food casual: day 6 stays ordinary (no pastDaysPerWeek trigger for casual)", () => {
  const r = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "casual",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-19", startTime: "09:00", endTime: "16:00" }, // Sat day 6
    ],
  });
  // Casual full 42h. Weekly cap 38 trigger applies (pastWeeklyHours). So 38 ord + 4 OT.
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.overtimeHoursTotal, 4);
  assert.ok(!r.flags.some(f => f.kind === "pastDaysPerWeek"));
});

test("Retail: a full timer's 6th day is all overtime unless the other cycle week has 4 days or fewer", () => {
  // 15.7(b) and (c) are roster conditions, so Table 10(iii) makes a 6th day
  // overtime (research Q1, [2025] FCA 1092). Mon to Fri 7h = 35h ordinary.
  // Sat 7h all overtime: 3h at 150% = 12515 (12514.5), 4h at 200% = 22248.
  const input = {
    awardCode: "MA000004" as const,
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime" as const,
    jurisdiction: "NSW" as const,
    shifts: ["14", "15", "16", "17", "18", "19"].map(d => ({ shiftDate: `2026-12-${d}`, startTime: "09:00", endTime: "16:00" })),
  };
  const r = costWeek(input);
  assert.equal(r.ordinaryHoursTotal, 35);
  assert.equal(r.overtimeHoursTotal, 7);
  assert.equal(r.shifts[5]!.overtimeCents, 12515 + 22248);
  assert.ok(r.flags.some(f => f.kind === "pastDaysPerWeek" && f.date === "2026-12-19"));
  // Last week had 4 days, so this is the 6 day week of the cycle: Sat is
  // ordinary until 38h, then 4h of weekly overtime
  const allowed = costWeek({ ...input, previousWeekWorkedDays: 4 });
  assert.equal(allowed.ordinaryHoursTotal, 38);
  assert.equal(allowed.overtimeHoursTotal, 4);
  assert.ok(!allowed.flags.some(f => f.kind === "pastDaysPerWeek"));
  // Next week works the same way
  assert.equal(costWeek({ ...input, nextWeekWorkedDays: 4 }).ordinaryHoursTotal, 38);
  // 5 days in the other week does not allow it
  assert.equal(costWeek({ ...input, nextWeekWorkedDays: 5 }).ordinaryHoursTotal, 35);
});

test("Retail: the old day 6 check, kept for the part timer, who has no days trigger", () => {
  // Part time Table 10 triggers are agreed hours and the span only
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "partTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "16:00" },
      { shiftDate: "2026-12-19", startTime: "09:00", endTime: "16:00" }, // Sat day 6
    ],
    contractedWeeklyHours: 38,
  });
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.overtimeHoursTotal, 4);
  assert.ok(!r.flags.some(f => f.kind === "pastDaysPerWeek"));
});

// ---------- Fast Food Sunday minimum overtime (clause 20.5) ----------

test("Fast Food: 2h Sunday overtime is topped up to 4h at 200%", () => {
  // Mon-Thu 8h + Fri 6h = 38h ordinary exactly. Then 2h Sunday = past weekly cap, all OT.
  // Top up from 2h to the Sunday minimum of 4h: add 2h at Sunday OT 200%.
  const r = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" }, // Mon 8h
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" }, // Tue 8h
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "17:00" }, // Wed 8h
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "17:00" }, // Thu 8h
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "15:00" }, // Fri 6h
      { shiftDate: "2026-12-20", startTime: "09:00", endTime: "11:00" }, // Sun 2h
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.overtimeHoursTotal, 4); // 2 actual + 2 shortfall
  // Ordinary 38 × $27.81 = 105678
  assert.equal(r.ordinaryCentsTotal, 105678);
  // OT 4h × 200% × $27.81 = 22248
  assert.equal(r.overtimeCentsTotal, Math.round(4 * 2.00 * 2781));
  assert.ok(r.flags.some(f => f.kind === "sundayMinimumOvertime" && f.date === "2026-12-20"));
});

test("Fast Food: Sunday overtime right after ordinary hours is not topped up", () => {
  // Clause 20.5 note: no minimum when overtime is immediately after ordinary
  // hours. Mon-Thu 8h = 32h. Sun 9am-4pm = 6h ordinary (38 reached) then 1h OT.
  const r = week({
    award: "MA000003",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-20", startTime: "09:00", endTime: "16:00" },
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.overtimeHoursTotal, 1);
  assert.equal(r.overtimeCentsTotal, 2 * 2781); // 1h at Sunday OT 200%
  assert.ok(!r.flags.some(f => f.kind === "sundayMinimumOvertime"));
});

test("Fast Food: Sunday OT shift touching an ordinary shift gets no top-up, a separate one does", () => {
  // Mon-Thu 8h = 32h. Sun 9am-3pm 6h ordinary (38 reached). Sun 3pm-4pm is
  // 1h OT starting right as the ordinary shift ends: no minimum. Sun 6pm-7pm
  // is 1h OT on its own: topped up by 3h. OT 1 + 1 + 3 = 5h at 200%.
  const r = week({
    award: "MA000003",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-20", startTime: "09:00", endTime: "15:00" },
      { shiftDate: "2026-12-20", startTime: "15:00", endTime: "16:00" },
      { shiftDate: "2026-12-20", startTime: "18:00", endTime: "19:00" },
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.overtimeHoursTotal, 5);
  assert.equal(r.overtimeCentsTotal, 5 * 2 * 2781);
  assert.equal(r.shifts[5]!.overtimeHours, 1);
  assert.equal(r.shifts[6]!.overtimeHours, 4);
  assert.equal(r.flags.filter(f => f.kind === "sundayMinimumOvertime").length, 1);
});

test("Fast Food: 5h Sunday overtime is not topped up (already past 4h)", () => {
  const r = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "17:00" }, // 40h by here = 38 ord + 2 OT
      { shiftDate: "2026-12-20", startTime: "09:00", endTime: "14:00" }, // Sun 5h
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 38);
  // Fri has 2h OT, Sunday has 5h OT = 7h total
  assert.equal(r.overtimeHoursTotal, 7);
  assert.ok(!r.flags.some(f => f.kind === "sundayMinimumOvertime"));
});

test("Fast Food casual: 1h Sunday overtime tops up to 4h at 225%", () => {
  const r = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "casual",
    jurisdiction: "NSW",
    shifts: [
      // Load up weekly cap to 38 exactly, no Fri OT.
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "15:00" }, // Fri 6h = 38h
      { shiftDate: "2026-12-20", startTime: "09:00", endTime: "10:00" }, // Sun 1h -> top up to 4h
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 38);
  // Sun (1h actual + 3h shortfall) = 4h at Sunday casual OT 225%
  assert.equal(r.overtimeHoursTotal, 4);
  // Shortfall uses the permanent hourly × casualPercent, same as the actual OT
  assert.equal(r.overtimeCentsTotal, Math.round(4 * 2.25 * 2781));
  assert.ok(r.flags.some(f => f.kind === "sundayMinimumOvertime"));
});

test("Fast Food: no OT on Sunday means no top-up", () => {
  // Only 2h on Sunday for the whole week. No weekly cap hit, no OT at all.
  const r = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-20", startTime: "09:00", endTime: "11:00" }, // Sun 2h ordinary
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 2);
  assert.equal(r.overtimeHoursTotal, 0);
  assert.ok(!r.flags.some(f => f.kind === "sundayMinimumOvertime"));
});

test("Retail: Sunday minimum does not apply (award has no sundayMinimum)", () => {
  // Retail: 10h Sunday = 9 ord + 1 OT. No top-up.
  const r = week({
    shifts: [{ shiftDate: "2026-12-20", startTime: "09:00", endTime: "19:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 9);
  assert.equal(r.overtimeHoursTotal, 1);
  assert.ok(!r.flags.some(f => f.kind === "sundayMinimumOvertime"));
});

// ---------- Part-time past agreed weekly hours (Retail 10.6, Fast Food 20.3) ----------

test("Retail part-time 20h agreed: works 25h = 20 ordinary + 5 OT", () => {
  // 5 × 5h = 25h. Daily cap 9 not hit. Agreed 20h cap triggers OT on the overflow.
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "partTime",
    jurisdiction: "NSW",
    contractedWeeklyHours: 20,
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "14:00" },
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 20);
  assert.equal(r.overtimeHoursTotal, 5);
  // Ordinary 20 × $27.81. OT 5h at Mon-Sat first-3h 150% + 2h past 3h would need 3h of daily OT to tier up,
  // but OT here is weekly, carved from the chronological end of the week.
  // Last 5h = Fri 9-14 entirely becomes OT. That's 5h of OT split across daily tiers.
  // Daily tiers reset per date. On Fri, OT hours 0-3 at 150%, 3-5 at 200%.
  assert.equal(r.ordinaryCentsTotal, 20 * 2781);
  // 3h × 150% × 2781 = 12515, 2h × 200% × 2781 = 11124. Total 23639
  assert.equal(r.overtimeCentsTotal, Math.round(3 * 1.5 * 2781) + Math.round(2 * 2.0 * 2781));
  assert.ok(r.flags.some(f => f.kind === "pastAgreedHours"));
  assert.ok(!r.flags.some(f => f.kind === "pastWeeklyLimit"));
});

test("Part-time: no contractedWeeklyHours falls back to full-time 38h cap", () => {
  // 40h with no agreed hours: 2h past weekly cap.
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "partTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "17:00" },
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.overtimeHoursTotal, 2);
  assert.ok(r.flags.some(f => f.kind === "pastWeeklyLimit"));
  assert.ok(!r.flags.some(f => f.kind === "pastAgreedHours"));
});

test("Part-time working exactly their agreed hours is all ordinary", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "partTime",
    jurisdiction: "NSW",
    contractedWeeklyHours: 20,
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "14:00" },
    ], // 4 × 5h = 20h
  });
  assert.equal(r.ordinaryHoursTotal, 20);
  assert.equal(r.overtimeHoursTotal, 0);
  assert.ok(!r.flags.some(f => f.kind === "pastAgreedHours"));
});

test("contractedWeeklyHours is ignored for full time staff", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    contractedWeeklyHours: 20, // Would be invalid for full time, but we don't honour it
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "14:00" },
    ], // 25h, all ordinary under full time 38h cap
  });
  assert.equal(r.ordinaryHoursTotal, 25);
  assert.equal(r.overtimeHoursTotal, 0);
  assert.ok(!r.flags.some(f => f.kind === "pastAgreedHours"));
});

test("contractedWeeklyHours capped at award full-time weekly hours (38)", () => {
  // Someone passes 50 by mistake. Engine caps at 38. A 40h week = 38 ord + 2 OT.
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "partTime",
    jurisdiction: "NSW",
    contractedWeeklyHours: 50, // Over-cap
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "17:00" },
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "17:00" }, // 40h
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.overtimeHoursTotal, 2);
});

test("Fast Food part-time 15h agreed: 20h shift week = 15 ord + 5 OT", () => {
  const r = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "partTime",
    jurisdiction: "NSW",
    contractedWeeklyHours: 15,
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-16", startTime: "09:00", endTime: "14:00" },
      { shiftDate: "2026-12-17", startTime: "09:00", endTime: "14:00" }, // 20h total
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 15);
  assert.equal(r.overtimeHoursTotal, 5);
  assert.ok(r.flags.some(f => f.kind === "pastAgreedHours"));
});

// ---------- Part-time past agreed shift hours ----------

test("Part-time Retail: 4h agreed shift worked for 6h = 4 ord + 2 OT", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "partTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "15:00", agreedShiftHours: 4 },
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 4);
  assert.equal(r.overtimeHoursTotal, 2);
  assert.ok(r.flags.some(f => f.kind === "pastAgreedHours" && f.date === "2026-12-14"));
  // Ordinary 4 × 2781 = 11124. OT: 2h at Mon-Sat first-3h 150% = 2 × 1.5 × 2781 = 8343.
  assert.equal(r.ordinaryCentsTotal, 4 * 2781);
  assert.equal(r.overtimeCentsTotal, Math.round(2 * 1.5 * 2781));
});

test("Part-time: working exactly agreed hours is all ordinary, no flag", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "partTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "13:00", agreedShiftHours: 4 },
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 4);
  assert.equal(r.overtimeHoursTotal, 0);
  assert.ok(!r.flags.some(f => f.kind === "pastAgreedHours"));
});

test("Full-time ignores agreedShiftHours", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "15:00", agreedShiftHours: 4 },
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 6);
  assert.equal(r.overtimeHoursTotal, 0);
  assert.ok(!r.flags.some(f => f.kind === "pastAgreedHours"));
});

test("Casual ignores agreedShiftHours (no agreement with casuals)", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "casual",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "15:00", agreedShiftHours: 4 },
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 6);
  assert.equal(r.overtimeHoursTotal, 0);
  assert.ok(!r.flags.some(f => f.kind === "pastAgreedHours"));
});

test("Per-shift and weekly agreed hours both apply (whichever hits first)", () => {
  // Part-time, 10h weekly, two shifts: 3h agreed + 8h agreed. First is fine, second breaches both.
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "partTime",
    jurisdiction: "NSW",
    contractedWeeklyHours: 10,
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "12:00", agreedShiftHours: 3 }, // 3h, exact
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00", agreedShiftHours: 8 }, // 8h, exact
    ],
  });
  // 3 + 8 = 11h. Weekly cap 10 hit on Tue. Per-shift agreed caps are also 3 and 8 = 11 total.
  // Monday: 3h ordinary (meets both per-shift and weekly cap 7 remaining).
  // Tuesday: 8h paid, cap by weekly cap (10-3 = 7h left), so 7 ord + 1 OT.
  // Shift agreed 8h not breached. Weekly 10h breached.
  assert.equal(r.ordinaryHoursTotal, 10);
  assert.equal(r.overtimeHoursTotal, 1);
  assert.ok(r.flags.some(f => f.kind === "pastAgreedHours"));
});

// ---------- Allowances engine ----------

test("Retail: first aid allowance paid once per week", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    personAllowances: { hasFirstAid: true },
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 },
    ],
  });
  // First aid 2026 rates: $14.55/week = 1455 cents.
  assert.equal(r.allowanceCentsTotal, 1455);
  assert.ok(r.allowances.some(a => a.id === "firstAid"));
  // Grand total includes the allowance.
  assert.equal(r.grandTotalCents, r.ordinaryCentsTotal + r.overtimeCentsTotal + 1455);
});

test("Retail: laundry for full time is weekly, for casual is per shift", () => {
  const fullTime = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    personAllowances: { launders: true },
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 },
    ],
  });
  // Laundry full time 2026: $6.42/week = 642 cents.
  assert.equal(fullTime.allowanceCentsTotal, 642);

  const casual = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "casual",
    jurisdiction: "NSW",
    personAllowances: { launders: true },
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 },
      { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 },
    ],
  });
  // Laundry PT/casual: $1.28/shift = 128 cents, × 2 shifts = 256.
  assert.equal(casual.allowanceCentsTotal, 256);
});

test("Retail: cold work allowance per paid hour", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30, isColdWork: true },
    ],
  });
  // Cold work: 38 cents per hour. Paid hours 7.5. 38 × 7.5 = 285.
  assert.equal(r.allowanceCentsTotal, Math.round(38 * 7.5));
  assert.ok(r.allowances.some(a => a.id === "coldWork"));
});

test("Retail: cold work below zero stacks on top of cold work", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30, isColdWork: true, isColdWorkBelowZero: true },
    ],
  });
  // Cold work 38c/h + below zero 59c/h = 97c/h × 7.5h.
  assert.equal(r.allowanceCentsTotal, Math.round(38 * 7.5) + Math.round(59 * 7.5));
});

test("Retail: overtime meal allowance when overtime past 1h and manager asserts eligibility", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      // 7am-8pm, 1h break = 12h paid. Long day cap 11h, so exactly 1h OT.
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "20:00", unpaidBreakMinutes: 60, overtimeMealEligible: true },
    ],
  });
  // The award pays the meal only for overtime of MORE than 1h. Exactly 1h does not qualify.
  assert.equal(r.shifts[0]!.overtimeHours, 1);
  assert.ok(!r.allowances.some(a => a.id === "overtimeMeal"));
});

test("Retail: overtime meal allowance fires when overtime is more than 1h", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      // 7am-9pm, 1h break = 13h paid, all inside the span. OT = 13 - 11 = 2h, fires the meal.
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "21:00", unpaidBreakMinutes: 60, overtimeMealEligible: true },
    ],
  });
  assert.equal(r.shifts[0]!.overtimeHours, 2);
  assert.ok(r.allowances.some(a => a.id === "overtimeMeal"));
  // 2h OT is not more than 4h, so no second meal.
  assert.ok(!r.allowances.some(a => a.id === "overtimeMealExtra"));
  // Amount 2456 cents.
  const firstMeal = r.allowances.find(a => a.id === "overtimeMeal")!;
  assert.equal(firstMeal.cents, 2456);
});

function allowanceWeek(award: AwardCode, extra: Partial<Parameters<typeof costWeek>[0]>, shifts: WeekShiftInput[]) {
  return costWeek({
    awardCode: award,
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts,
    ...extra,
  });
}

test("Retail: Broken Hill is paid per paid hour ($1.26/h)", () => {
  const r = allowanceWeek("MA000004", { personAllowances: { inBrokenHillRegion: true } }, [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 }, // 7.5h
    { shiftDate: "2026-12-15", startTime: "09:00", endTime: "13:00" }, // 4h
  ]);
  // 126 × 7.5 = 945, 126 × 4 = 504
  assert.deepEqual(r.allowances.map(a => a.cents), [945, 504]);
  assert.equal(r.allowanceCentsTotal, 1449);
});

test("Fast Food: Broken Hill is paid once per week ($47.90)", () => {
  const r = allowanceWeek("MA000003", { personAllowances: { inBrokenHillRegion: true } }, [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 },
    { shiftDate: "2026-12-15", startTime: "09:00", endTime: "13:00" },
  ]);
  assert.equal(r.allowanceCentsTotal, 4790);
  assert.equal(r.allowances.length, 1);
});

test("Fast Food: first aid and liquor licence are not in the award, so pay nothing", () => {
  const r = allowanceWeek("MA000003", { personAllowances: { hasFirstAid: true, hasLiquorLicence: true } }, [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "13:00" },
  ]);
  assert.equal(r.allowanceCentsTotal, 0);
});

test("Retail: liquor licence $34.69 a week", () => {
  const r = allowanceWeek("MA000004", { personAllowances: { hasLiquorLicence: true } }, [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "13:00" },
  ]);
  assert.equal(r.allowanceCentsTotal, 3469);
});

test("Weekly person allowances are not paid in a week with no shifts", () => {
  const r = allowanceWeek("MA000004", { personAllowances: { hasFirstAid: true, launders: true } }, []);
  assert.equal(r.allowanceCentsTotal, 0);
});

test("Fast Food: delivery km at 53c, other own car km at $1.00", () => {
  const r = allowanceWeek("MA000003", {}, [
    { shiftDate: "2026-12-14", startTime: "17:00", endTime: "21:00", kilometresDelivery: 40, kilometresDriven: 10 },
  ]);
  const delivery = r.allowances.find(a => a.id === "motorVehicleDelivery")!;
  const other = r.allowances.find(a => a.id === "motorVehicle")!;
  assert.equal(delivery.cents, 40 * 53);
  assert.equal(other.cents, 10 * 100);
});

test("Retail: delivery km fall back to the own car rate (no delivery rate in Retail)", () => {
  const r = allowanceWeek("MA000004", {}, [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "13:00", kilometresDelivery: 25 },
  ]);
  assert.equal(r.allowanceCentsTotal, 2500);
});

test("Retail: overtime meal plus second meal when overtime is past 4h", () => {
  // 6am-11pm, 1h break = 16h paid. 3h outside span (6am-7am, 9pm-11pm), 13h inside
  // capped at 11. OT = 16 - 11 = 5h, more than 4h, so both meals pay.
  const r = allowanceWeek("MA000004", {}, [
    { shiftDate: "2026-12-14", startTime: "06:00", endTime: "23:00", unpaidBreakMinutes: 60, overtimeMealEligible: true },
  ]);
  assert.equal(r.shifts[0]!.overtimeHours, 5);
  assert.deepEqual(r.allowances.map(a => [a.id, a.cents]), [["overtimeMeal", 2456], ["overtimeMealExtra", 2227]]);
});

test("Overtime meal never pays unless the manager marks the shift eligible", () => {
  const r = allowanceWeek("MA000004", {}, [
    { shiftDate: "2026-12-14", startTime: "08:00", endTime: "23:00", unpaidBreakMinutes: 60 },
  ]);
  assert.equal(r.allowanceCentsTotal, 0);
});

test("Allowances empty when no triggers set", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [{ shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 }],
  });
  assert.equal(r.allowanceCentsTotal, 0);
  assert.equal(r.allowances.length, 0);
});

// ---------- Outside span of hours (Retail clause 15.1) ----------

test("Retail: Monday 5am-10am gets 2h outside span as OT", () => {
  // Monday span 7am-9pm. 5am-7am = 2h outside. 7am-10am = 3h ordinary.
  const r = week({
    shifts: [{ shiftDate: "2026-12-14", startTime: "05:00", endTime: "10:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 3);
  assert.equal(r.overtimeHoursTotal, 2);
  // Ordinary 3h × 100% × $27.81 = 8343. OT 2h × 150% × $27.81 = 8343.
  assert.equal(r.ordinaryCentsTotal, 3 * 2781);
  assert.equal(r.overtimeCentsTotal, Math.round(2 * 1.5 * 2781));
  assert.ok(r.flags.some(f => f.kind === "outsideSpan" && f.date === "2026-12-14"));
});

test("Retail: Monday 1pm-11pm gets 2h outside span at the end as OT", () => {
  // Monday span 7am-9pm. 9pm-11pm = 2h outside. 1pm-9pm = 8h inside, under every cap.
  const r = week({
    shifts: [{ shiftDate: "2026-12-14", startTime: "13:00", endTime: "23:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 8);
  assert.equal(r.overtimeHoursTotal, 2);
  // Ordinary: 1pm-6pm 5h × 100% = 13905, 6pm-9pm 3h evening 125% = round(10428.75) = 10429.
  // OT 2h × 150% = 8343.
  assert.equal(r.ordinaryCentsTotal, 13905 + 10429);
  assert.equal(r.overtimeCentsTotal, 8343);
  assert.ok(r.flags.some(f => f.kind === "outsideSpan"));
});

test("Retail: span exception newsagency widens span to 5am start", () => {
  // Monday 5am-10am with newsagency exception: all 5h inside span, no OT.
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    storeSpanExceptions: ["newsagency"],
    shifts: [{ shiftDate: "2026-12-14", startTime: "05:00", endTime: "10:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 5);
  assert.equal(r.overtimeHoursTotal, 0);
  assert.ok(!r.flags.some(f => f.kind === "outsideSpan"));
});

test("Retail: span exception videoShop widens end to midnight", () => {
  // Same 1pm-11pm shift as above, but the video shop span runs to midnight,
  // so all 10h are inside the span and ordinary (the long day allows 10h).
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    storeSpanExceptions: ["videoShop"],
    shifts: [{ shiftDate: "2026-12-14", startTime: "13:00", endTime: "23:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 10);
  assert.equal(r.overtimeHoursTotal, 0);
  assert.ok(!r.flags.some(f => f.kind === "outsideSpan"));
});

test("Fast Food: outside-span rule does not apply (no span in FF)", () => {
  // Fast Food has no span. A 5am start is fine (no outside-span OT).
  const r = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [{ shiftDate: "2026-12-14", startTime: "05:00", endTime: "10:00" }],
  });
  // 5h paid. 5am-6am is weekday early morning penalty (FF 20.1). 6am-10am ordinary.
  // Outside-span flag absent.
  assert.equal(r.overtimeHoursTotal, 0);
  assert.ok(!r.flags.some(f => f.kind === "outsideSpan"));
});

test("Retail: shift entirely before span is all overtime", () => {
  // 3am-6am Monday, span 7am-9pm. All 3h outside span → all OT at 150%.
  const r = week({
    shifts: [{ shiftDate: "2026-12-14", startTime: "03:00", endTime: "06:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 0);
  assert.equal(r.overtimeHoursTotal, 3);
  assert.equal(r.overtimeCentsTotal, Math.round(3 * 1.5 * 2781));
});

test("Retail Sunday: span is 9am-6pm, 7am-11am = 2h outside at start", () => {
  // Sun 7am-11am = 4h. 7am-9am outside span (2h). 9am-11am ordinary.
  // Ordinary Sunday is 150% (penalty). OT Sunday is flat 200%.
  const r = week({
    shifts: [{ shiftDate: "2026-12-20", startTime: "07:00", endTime: "11:00" }],
  });
  assert.equal(r.ordinaryHoursTotal, 2);
  assert.equal(r.overtimeHoursTotal, 2);
  assert.equal(r.ordinaryCentsTotal, Math.round(2 * 1.5 * 2781));
  assert.equal(r.overtimeCentsTotal, Math.round(2 * 2.0 * 2781));
});

// ---------- Rest between shifts breach (Retail clause 16.6) ----------

test("Retail: 8h rest between shifts pays the whole next shift at 200%", () => {
  // Mon ends 10pm, Tue starts 6am = 8h rest. Minimum is 12h.
  // Clause 16.6(b): each hour worked is paid at 200% until a 12h break, so
  // the whole Tue shift (6am-2pm) is at 200%. 6am-7am is outside span (OT at
  // 150%), and 200% is higher, so it is 200% too.
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "14:00", endTime: "22:00", unpaidBreakMinutes: 30 }, // Mon 2pm-10pm
      { shiftDate: "2026-12-15", startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: 30 }, // Tue 6am-2pm
    ],
  });
  assert.ok(r.flags.some(f => f.kind === "restBetweenShiftsBreach" && f.date === "2026-12-15"));
  assert.ok(r.flags.some(f => f.kind === "outsideSpan" && f.date === "2026-12-15"));
  // Gross 8h at 200% = 8 x 2 x 2781 = 44496. Break 30m at the lowest rate
  // left in the shift (200%) = 2781. Net 44496 - 2781 = 41715.
  const tueResult = r.shifts[1]!;
  assert.equal(tueResult.totalCents, 41715);
  assert.equal(tueResult.breakDeductionCents, 2781);
});

test("Retail: casual rest breach is 200% plus the 25% casual loading", () => {
  // Same shifts as above for a casual. 225% for every hour.
  // Gross 8 x 2.25 x 2781 = 50058. Break 0.5 x 2.25 x 2781 = 3128.625, so 3129.
  // Net 50058 - 3129 = 46929.
  const r = week({
    type: "casual",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "14:00", endTime: "22:00", unpaidBreakMinutes: 30 },
      { shiftDate: "2026-12-15", startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: 30 },
    ],
  });
  assert.equal(r.shifts[1]!.totalCents, 46929);
  assert.ok(r.flags.some(f => f.kind === "restBetweenShiftsBreach" && f.date === "2026-12-15"));
});

test("Retail: breach carries into a second shift the same day until 12h off", () => {
  // Mon 2pm-10pm, Tue 6am-10am (8h rest, breach), Tue 12pm-4pm (still no 12h
  // break, so also 200%), Wed 6am-10am (14h off, back to normal rates).
  const r = week({
    shifts: [
      { shiftDate: "2026-12-14", startTime: "14:00", endTime: "22:00", unpaidBreakMinutes: 30 },
      { shiftDate: "2026-12-15", startTime: "06:00", endTime: "10:00" },
      { shiftDate: "2026-12-15", startTime: "12:00", endTime: "16:00" },
      { shiftDate: "2026-12-16", startTime: "07:00", endTime: "11:00" },
    ],
  });
  // 4h at 200% = 4 x 2 x 2781 = 22248 for each Tue shift.
  assert.equal(r.shifts[1]!.totalCents, 22248);
  assert.equal(r.shifts[2]!.totalCents, 22248);
  // Wed 7am-11am ordinary at 100% = 11124.
  assert.equal(r.shifts[3]!.totalCents, 11124);
  const breachDates = r.flags.filter(f => f.kind === "restBetweenShiftsBreach").map(f => f.date);
  assert.deepEqual(breachDates, ["2026-12-15", "2026-12-15"]);
});

test("Retail: two shifts on the same day are not a rest breach", () => {
  // Clause 16.6(a) is about finishing one day and starting the next.
  const r = week({
    shifts: [
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "11:00" },
      { shiftDate: "2026-12-14", startTime: "14:00", endTime: "18:00" },
    ],
  });
  assert.ok(!r.flags.some(f => f.kind === "restBetweenShiftsBreach"));
  // The 2pm block is separate from the morning (3h gap, longer than any meal
  // break), so for a full timer it is all overtime (15.3, Table 10(iii)):
  // 3h at 150% = 12515 (12514.5), 1h at 200% = 5562
  assert.equal(r.shifts[1]!.totalCents, 12515 + 5562);
  assert.ok(r.flags.some(f => f.kind === "separateBlockOvertime" && f.date === "2026-12-14"));
});

test("Retail: 12h rest (exact minimum) is not a breach", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "10:00", endTime: "18:00", unpaidBreakMinutes: 30 },
      { shiftDate: "2026-12-15", startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: 30 }, // 12h gap
    ],
  });
  assert.ok(!r.flags.some(f => f.kind === "restBetweenShiftsBreach"));
});

test("Retail: useAgreedRestMinimum drops the floor to 10h", () => {
  // 10h rest between shifts. Below the 12h default, above 10h agreement.
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    useAgreedRestMinimum: true,
    shifts: [
      { shiftDate: "2026-12-14", startTime: "12:00", endTime: "20:00", unpaidBreakMinutes: 30 },
      { shiftDate: "2026-12-15", startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: 30 }, // 10h gap
    ],
  });
  assert.ok(!r.flags.some(f => f.kind === "restBetweenShiftsBreach"));
});

test("Fast Food: no restBetweenShifts rule, no breach ever", () => {
  const r = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "14:00", endTime: "22:00", unpaidBreakMinutes: 30 },
      { shiftDate: "2026-12-15", startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: 30 }, // 8h gap
    ],
  });
  assert.ok(!r.flags.some(f => f.kind === "restBetweenShiftsBreach"));
});

test("Retail: breach rate does not drop a higher Sunday or PH rate", () => {
  // Thu ends 10pm. Christmas starts 6am = 8h rest, so the whole shift is in
  // breach. Christmas day is PH 225% ordinary. Breach 200% is lower, so PH wins.
  // 6am-7am is outside Retail span, so it becomes 1h OT at the PH OT tier 250%.
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-21",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-24", startTime: "14:00", endTime: "22:00", unpaidBreakMinutes: 30 }, // Thu 2pm-10pm
      { shiftDate: "2026-12-25", startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: 30 }, // Christmas 6am-2pm (PH)
    ],
  });
  // Gross: 7h at 225% ord + 1h at 250% OT. Break 30m at 225% (lowest rate).
  // 7 × 2.25 × 2781 = 43801 (round from 43800.75). 1 × 2.5 × 2781 = 6953.
  // Break: 0.5 × 2.25 × 2781 = 3129 (round from 3128.625).
  // Net: 43801 + 6953 - 3129 = 47625.
  const phResult = r.shifts[1]!;
  assert.equal(phResult.totalCents, 47625);
  assert.ok(r.flags.some(f => f.kind === "restBetweenShiftsBreach"));
  assert.ok(r.flags.some(f => f.kind === "outsideSpan"));
});

// ---------- Break compliance flags ----------

test("Retail: 8h shift with no meal break raises noMealBreakTaken flag", () => {
  const r = week({
    shifts: [{ shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" }],
  });
  assert.ok(r.flags.some(f => f.kind === "noMealBreakTaken" && f.date === "2026-12-14"));
});

test("Retail: 4h shift with no break is fine (under the 5h limit)", () => {
  const r = week({
    shifts: [{ shiftDate: "2026-12-14", startTime: "09:00", endTime: "13:00" }],
  });
  assert.ok(!r.flags.some(f => f.kind === "noMealBreakTaken"));
});

test("Retail: 8h shift with a 20m break is a shortMealBreak", () => {
  const r = week({
    shifts: [{ shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 20 }],
  });
  assert.ok(r.flags.some(f => f.kind === "shortMealBreak" && f.date === "2026-12-14"));
});

test("Retail: 8h shift with a 30m break has no break flags", () => {
  const r = week({
    shifts: [{ shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 }],
  });
  assert.ok(!r.flags.some(f => f.kind === "noMealBreakTaken"));
  assert.ok(!r.flags.some(f => f.kind === "shortMealBreak"));
});

test("Retail long day does not raise the weekly cap", () => {
  // 11h Monday as long day + 9h Tue-Fri = 11 + 36 = 47h. Weekly cap 38.
  // So 38 ordinary, 9 overtime. Monday eats 11h of the ordinary pool.
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "18:00" }, // Mon 11h
      { shiftDate: "2026-12-15", startTime: "07:00", endTime: "16:00" }, // Tue 9h
      { shiftDate: "2026-12-16", startTime: "07:00", endTime: "16:00" }, // Wed 9h
      { shiftDate: "2026-12-17", startTime: "07:00", endTime: "16:00" }, // Thu 9h
      { shiftDate: "2026-12-18", startTime: "07:00", endTime: "16:00" }, // Fri 9h
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.overtimeHoursTotal, 9);
});

// ---------- Retail shiftwork (Part 6, clauses 23 to 27) ----------

function shiftworkWeek(extra: Partial<WeekCostInput>, shifts: WeekShiftInput[]) {
  return costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    isShiftworker: true,
    ...extra,
    shifts,
  });
}

test("Shiftwork: Mon 10pm to Tue 6am is 130% for every hour, break paid", () => {
  // Clause 25.1(a): 130% midnight Sunday to midnight Friday. Clause 26: breaks
  // are paid, so the 30m break is not taken off. No outside span overtime.
  // Mon 2h: 2 x 1.30 x 2781 = 7230.6, so 7231. Tue 6h: 21691.8, so 21692.
  const r = shiftworkWeek({}, [
    { shiftDate: "2026-12-14", startTime: "22:00", endTime: "06:00", unpaidBreakMinutes: 30 },
  ]);
  const s = r.shifts[0]!;
  assert.equal(s.shiftworkKind, "standard");
  assert.equal(s.ordinaryHours, 8);
  assert.equal(s.overtimeHours, 0);
  assert.equal(s.breakDeductionCents, 0);
  assert.equal(s.totalCents, 7231 + 21692);
  assert.ok(!r.flags.some(f => f.kind === "outsideSpan"));
});

test("Shiftwork: Saturday hours 150%, Sunday hours 175%", () => {
  // Sat 10pm to Sun 6am. Sat 2h x 1.50 x 2781 = 8343. Sun 6h x 1.75 x 2781 =
  // 29200.5, so 29201.
  const r = shiftworkWeek({}, [
    { shiftDate: "2026-12-19", startTime: "22:00", endTime: "06:00" },
  ]);
  assert.equal(r.shifts[0]!.totalCents, 8343 + 29201);
});

test("Shiftwork: casual Mon to Fri rate is 155% with the loading included", () => {
  // Mon 10pm to Tue 2am. Each 2h piece: 2 x 1.55 x 2781 = 8621.1, so 8621.
  const r = shiftworkWeek({ employmentType: "casual" }, [
    { shiftDate: "2026-12-14", startTime: "22:00", endTime: "02:00" },
  ]);
  assert.equal(r.shifts[0]!.totalCents, 8621 * 2);
});

test("Shiftwork: a 6pm to 9pm shift inside the span is not shiftwork", () => {
  // Clause 24.3. Paid as a normal Monday evening at 125%: 3 x 1.25 x 2781 =
  // 10428.75, so 10429.
  const r = shiftworkWeek({}, [
    { shiftDate: "2026-12-14", startTime: "18:00", endTime: "21:00" },
  ]);
  assert.equal(r.shifts[0]!.shiftworkKind, null);
  assert.equal(r.shifts[0]!.totalCents, 10429);
});

test("Shiftwork: a shift starting at 4am is shiftwork, one starting at 5am is not", () => {
  // Clause 24.1: starts before 5am. Tue 4am to 12pm all at 130%:
  // 8 x 1.30 x 2781 = 28922.4, so 28922.
  const early = shiftworkWeek({}, [
    { shiftDate: "2026-12-15", startTime: "04:00", endTime: "12:00" },
  ]);
  assert.equal(early.shifts[0]!.shiftworkKind, "standard");
  assert.equal(early.shifts[0]!.totalCents, 28922);
  const five = shiftworkWeek({}, [
    { shiftDate: "2026-12-15", startTime: "05:00", endTime: "13:00" },
  ]);
  assert.equal(five.shifts[0]!.shiftworkKind, null);
  assert.ok(five.flags.some(f => f.kind === "outsideSpan"));
});

test("Shiftwork: a shift starting on a public holiday is 225% for all hours", () => {
  // Australia Day 2027 is Tuesday 26 January. Tue 10pm to Wed 6am began on
  // the holiday, so clause 25.3(b) makes every hour 225%.
  // Tue 2h: 2 x 2.25 x 2781 = 12514.5, so 12515. Wed 6h: 37543.5, so 37544.
  const r = shiftworkWeek({ payPeriodStart: "2027-01-25" }, [
    { shiftDate: "2027-01-26", startTime: "22:00", endTime: "06:00" },
  ]);
  assert.equal(r.shifts[0]!.totalCents, 12515 + 37544);
  assert.ok(!r.flags.some(f => f.kind === "shiftworkHolidayHours"));
});

test("Shiftwork: hours that run into a public holiday get 225% and a check flag", () => {
  // Mon 25 Jan 2027 10pm to Tue 6am. Mon 2h at 130% = 7231. Tue is Australia
  // Day, so 6h at 225% = 37544.
  const r = shiftworkWeek({ payPeriodStart: "2027-01-25" }, [
    { shiftDate: "2027-01-25", startTime: "22:00", endTime: "06:00" },
  ]);
  assert.equal(r.shifts[0]!.totalCents, 7231 + 37544);
  assert.ok(r.flags.some(f => f.kind === "shiftworkHolidayHours" && f.date === "2027-01-25"));
});

test("Shiftwork: weekly overtime on Sunday hours is Sunday overtime, above the 175% shiftwork rate", () => {
  // Mon to Thu 9am to 5pm, not shiftwork (paid breaks, 32h). Sat 10pm to Sun
  // 6am is shiftwork: 6h ordinary (38 reached) then 2h overtime. Overtime is
  // paid by the day it falls on (research Q5), so those Sunday hours are
  // Sunday overtime at 200%, above the 175% Sunday shiftwork rate.
  // Sat 2h x 1.50 = 8343. Sun 4h x 1.75 = 19467. Sun 2h x 2.00 = 11124.
  const r = shiftworkWeek({}, [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" },
    { shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" },
    { shiftDate: "2026-12-16", startTime: "09:00", endTime: "17:00" },
    { shiftDate: "2026-12-17", startTime: "09:00", endTime: "17:00" },
    { shiftDate: "2026-12-19", startTime: "22:00", endTime: "06:00" },
  ]);
  const sat = r.shifts[4]!;
  assert.equal(sat.ordinaryHours, 6);
  assert.equal(sat.overtimeHours, 2);
  assert.equal(sat.ordinaryCents, 8343 + 19467);
  assert.equal(sat.overtimeCents, 11124);
  assert.ok(r.flags.some(f => f.kind === "shiftworkMixedWeek"));
});

test("Shiftwork: breaks are paid on a shiftworker's normal shifts too", () => {
  // Clause 26 covers all breaks taken by shiftworkers. Mon 9am to 5pm with a
  // 30m break is 8h paid at 100% = 22248.
  const r = shiftworkWeek({}, [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 },
  ]);
  assert.equal(r.shifts[0]!.totalCents, 22248);
  assert.ok(!r.flags.some(f => f.kind === "shiftworkMixedWeek"));
});

test("Baking: a 3am start is the 112.5% early morning rate with no overtime", () => {
  // Clause 25.2(a). Mon 3am to 11am: 8 x 1.125 x 2781 = 25029. The hours
  // before 7am are not outside span overtime.
  const r = shiftworkWeek({ isBakingProduction: true }, [
    { shiftDate: "2026-12-14", startTime: "03:00", endTime: "11:00" },
  ]);
  const s = r.shifts[0]!;
  assert.equal(s.shiftworkKind, "baking");
  assert.equal(s.overtimeHours, 0);
  assert.equal(s.totalCents, 25029);
});

test("Baking: a 1am start is 130%, past 9 hours is normal overtime", () => {
  // Clause 25.2(b) and (c). Mon 1am to 11am is 10h. 9h x 1.30 x 2781 =
  // 32537.7, so 32538. The 10th hour is Monday overtime at 150% = 4171.5, so 4172.
  const r = shiftworkWeek({ isBakingProduction: true }, [
    { shiftDate: "2026-12-14", startTime: "01:00", endTime: "11:00" },
  ]);
  const s = r.shifts[0]!;
  assert.equal(s.ordinaryHours, 9);
  assert.equal(s.overtimeHours, 1);
  assert.equal(s.ordinaryCents, 32538);
  assert.equal(s.overtimeCents, 4172);
  // The 11 hour long day does not apply to a baking day.
  assert.ok(!r.flags.some(f => f.kind === "longDayUsed"));
  assert.ok(r.flags.some(f => f.kind === "pastDailyLimit" && f.date === "2026-12-14"));
});

test("Baking: Saturday hours get the 150% shiftworker rate, not the baking rate", () => {
  // Schedule B.1.2: the Saturday column is for all shiftworkers, bakers
  // included. 8 x 1.50 x 2781 = 33372.
  const r = shiftworkWeek({ isBakingProduction: true }, [
    { shiftDate: "2026-12-19", startTime: "03:00", endTime: "11:00" },
  ]);
  assert.equal(r.shifts[0]!.shiftworkKind, "baking");
  assert.equal(r.shifts[0]!.totalCents, 33372);
});

test("Baking: casual Sunday hours are 200%", () => {
  // Schedule B.2.2: Sunday for all casual shiftworkers 200%.
  // 4 x 2.00 x 2781 = 22248.
  const r = shiftworkWeek({ isBakingProduction: true, employmentType: "casual" }, [
    { shiftDate: "2026-12-20", startTime: "03:00", endTime: "07:00" },
  ]);
  assert.equal(r.shifts[0]!.totalCents, 22248);
});

test("Baking: Christmas Day is 225% for every hour", () => {
  // 8 x 2.25 x 2781 = 50058.
  const r = shiftworkWeek({ isBakingProduction: true, payPeriodStart: "2026-12-21" }, [
    { shiftDate: "2026-12-25", startTime: "03:00", endTime: "11:00" },
  ]);
  assert.equal(r.shifts[0]!.totalCents, 50058);
});

test("Baking: a baker's 10pm start is not shiftwork", () => {
  // Clause 24.1 excludes baking production employees, and 24.2 only covers
  // midnight to 6am starts.
  const r = shiftworkWeek({ isBakingProduction: true }, [
    { shiftDate: "2026-12-14", startTime: "22:00", endTime: "02:00" },
  ]);
  assert.equal(r.shifts[0]!.shiftworkKind, null);
});

test("Shiftwork flag is ignored on Fast Food, which has no shiftwork rules", () => {
  const shifts: WeekShiftInput[] = [
    { shiftDate: "2026-12-14", startTime: "22:00", endTime: "06:00", unpaidBreakMinutes: 30 },
  ];
  const withFlag = shiftworkWeek({ awardCode: "MA000003" }, shifts);
  const without = shiftworkWeek({ awardCode: "MA000003", isShiftworker: false }, shifts);
  assert.equal(withFlag.grandTotalCents, without.grandTotalCents);
  assert.equal(withFlag.shifts[0]!.shiftworkKind, null);
});

// ---------- Rest between shifts across the week boundary ----------

test("Retail: a short break from last Sunday into Monday is a rest breach", () => {
  // Last week's Sunday 2pm to 10pm, then Monday 6am to 2pm: 8h off. Every
  // Monday hour at 200%: 8 x 2 x 2781 = 44496, less the 30m break at 200%
  // (2781) = 41715. Last week's shift is not costed.
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    previousWeekShifts: [{ shiftDate: "2026-12-13", startTime: "14:00", endTime: "22:00" }],
    shifts: [{ shiftDate: "2026-12-14", startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: 30 }],
  });
  assert.equal(r.shifts.length, 1);
  assert.equal(r.shifts[0]!.totalCents, 41715);
  assert.ok(r.flags.some(f => f.kind === "restBetweenShiftsBreach" && f.date === "2026-12-14"));
});

test("Retail: 12h off since last Sunday is not a breach", () => {
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    previousWeekShifts: [{ shiftDate: "2026-12-13", startTime: "14:00", endTime: "22:00" }],
    shifts: [{ shiftDate: "2026-12-14", startTime: "10:00", endTime: "18:00" }],
  });
  assert.ok(!r.flags.some(f => f.kind === "restBetweenShiftsBreach"));
  assert.equal(r.shifts[0]!.totalCents, 8 * 2781);
});

test("Retail: a previous week shift dated inside this week is ignored", () => {
  // Passing a this week date as a previous shift must not create a breach.
  const r = costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    previousWeekShifts: [{ shiftDate: "2026-12-14", startTime: "14:00", endTime: "22:00" }],
    shifts: [{ shiftDate: "2026-12-15", startTime: "06:00", endTime: "14:00" }],
  });
  assert.ok(!r.flags.some(f => f.kind === "restBetweenShiftsBreach"));
});

// ---------- Fast Food time outside the rostered start and finish ----------

test("Fast Food: starting an hour before the rostered start makes that hour overtime", () => {
  // Rostered Mon 6am to 12pm, worked 5am to 12pm. Clause 20.2(b): 5am to 6am
  // is overtime at the Monday rate 150%: 4171.5, so 4172. The ordinary hours
  // are 6am to 12pm at 100%: 6 x 2781 = 16686. The 5am hour is paid as
  // overtime where it falls, not as an early morning penalty hour.
  const r = week({
    award: "MA000003",
    shifts: [{ shiftDate: "2026-12-14", startTime: "05:00", endTime: "12:00", rosteredStartTime: "06:00", rosteredEndTime: "12:00" }],
  });
  const s = r.shifts[0]!;
  assert.equal(s.ordinaryHours, 6);
  assert.equal(s.overtimeHours, 1);
  assert.equal(s.ordinaryCents, 16686);
  assert.equal(s.overtimeCents, 4172);
  assert.ok(r.flags.some(f => f.kind === "outsideRosteredTimes" && f.date === "2026-12-14"));
});

test("Fast Food: staying an hour past the rostered finish makes that hour overtime", () => {
  // Rostered 9am to 5pm, worked 9am to 6pm. 8h x 2781 = 22248 ordinary,
  // 1h at 150% = 4172 overtime.
  const r = week({
    award: "MA000003",
    shifts: [{ shiftDate: "2026-12-14", startTime: "09:00", endTime: "18:00", rosteredStartTime: "09:00", rosteredEndTime: "17:00" }],
  });
  assert.equal(r.shifts[0]!.ordinaryCents, 22248);
  assert.equal(r.shifts[0]!.overtimeCents, 4172);
});

test("Fast Food: casuals have no rostered time trigger", () => {
  // Clause 20.4 has only the 38 hour and 11 hour triggers. 5am to 6am is the
  // casual early morning rate 140%: 3893.4, so 3893. 6am to 12pm at 125%:
  // 20857.5, so 20858.
  const r = week({
    award: "MA000003",
    type: "casual",
    shifts: [{ shiftDate: "2026-12-14", startTime: "05:00", endTime: "12:00", rosteredStartTime: "06:00", rosteredEndTime: "12:00" }],
  });
  assert.equal(r.shifts[0]!.overtimeHours, 0);
  assert.equal(r.shifts[0]!.totalCents, 3893 + 20858);
  assert.ok(!r.flags.some(f => f.kind === "outsideRosteredTimes"));
});

test("Retail: rostered times alone do not create overtime", () => {
  // Retail has no before or after rostered time trigger. 9am to 6pm with a
  // rostered 9am to 5pm is 9h ordinary at 100% = 25029.
  const r = week({
    shifts: [{ shiftDate: "2026-12-14", startTime: "09:00", endTime: "18:00", rosteredStartTime: "09:00", rosteredEndTime: "17:00" }],
  });
  assert.equal(r.shifts[0]!.overtimeHours, 0);
  assert.equal(r.shifts[0]!.totalCents, 25029);
});

// ---------- Roster cycle averaging ----------

function cycleWeek(extra: Partial<WeekCostInput>, shifts: WeekShiftInput[]) {
  return costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "NSW",
    ...extra,
    shifts,
  });
}

const fiveNineHourDays: WeekShiftInput[] = [
  { shiftDate: "2026-12-14", startTime: "08:00", endTime: "17:00" },
  { shiftDate: "2026-12-15", startTime: "08:00", endTime: "17:00" },
  { shiftDate: "2026-12-16", startTime: "08:00", endTime: "17:00" },
  { shiftDate: "2026-12-17", startTime: "08:00", endTime: "17:00" },
  { shiftDate: "2026-12-18", startTime: "08:00", endTime: "17:00" },
];

test("Fast Food: a 2 week cycle with 30h earlier lets 45h this week stay ordinary", () => {
  // Clause 13.2(b): 76 hours over 2 weeks. 76 - 30 = 46 left, so all 45h are
  // ordinary: 45 x 2781 = 125145.
  const r = cycleWeek({ rosterCycle: { weeks: 2, ordinaryHoursEarlierInCycle: 30 } }, fiveNineHourDays);
  assert.equal(r.ordinaryHoursTotal, 45);
  assert.equal(r.overtimeHoursTotal, 0);
  assert.equal(r.ordinaryCentsTotal, 125145);
  // Without the cycle the same week has 7h of overtime.
  assert.equal(cycleWeek({}, fiveNineHourDays).overtimeHoursTotal, 7);
});

test("Fast Food: a 2 week cycle with 40h earlier leaves 36h, Friday is all overtime", () => {
  // 76 - 40 = 36. Mon to Thu 36h ordinary. Friday 9h overtime: 2h at 150%
  // (8343) then 7h at 200% (38934) = 47277.
  const r = cycleWeek({ rosterCycle: { weeks: 2, ordinaryHoursEarlierInCycle: 40 } }, fiveNineHourDays);
  assert.equal(r.ordinaryHoursTotal, 36);
  assert.equal(r.overtimeHoursTotal, 9);
  assert.equal(r.overtimeCentsTotal, 47277);
});

test("Fast Food: full time cannot average past 4 weeks", () => {
  assert.throws(
    () => cycleWeek({ rosterCycle: { weeks: 5, ordinaryHoursEarlierInCycle: 0 } }, fiveNineHourDays),
    /4 weeks at most/,
  );
  assert.throws(
    () => cycleWeek({ rosterCycle: { weeks: 1.5, ordinaryHoursEarlierInCycle: 0 } }, fiveNineHourDays),
    /whole number/,
  );
});

test("Retail: full time may average over a longer agreed cycle", () => {
  // Clause 15.6(g)(v). 6 weeks: 228 - 190 = 38 left, so 45h gives 7h overtime.
  const r = cycleWeek(
    { awardCode: "MA000004", rosterCycle: { weeks: 6, ordinaryHoursEarlierInCycle: 190 } },
    fiveNineHourDays,
  );
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.overtimeHoursTotal, 7);
});

test("Retail: part time ignores the cycle and keeps the agreed hours", () => {
  // Table 10 part time overtime is past the agreed hours, not an average.
  const r = cycleWeek(
    { awardCode: "MA000004", employmentType: "partTime", contractedWeeklyHours: 20, rosterCycle: { weeks: 2, ordinaryHoursEarlierInCycle: 0 } },
    fiveNineHourDays,
  );
  assert.equal(r.ordinaryHoursTotal, 20);
  assert.equal(r.overtimeHoursTotal, 25);
});

test("Retail: casual averaging over a 2 week roster cycle", () => {
  // Table 10 casual: 38 a week averaged over the roster cycle. 76 - 0 left,
  // so a 44h week is all ordinary at 125%. Four 9h days: 31286.25, so 31286
  // each. One 8h day: 27810. Total 152954.
  const r = cycleWeek({ awardCode: "MA000004", employmentType: "casual", rosterCycle: { weeks: 2, ordinaryHoursEarlierInCycle: 0 } }, [
    ...fiveNineHourDays.slice(0, 4),
    { shiftDate: "2026-12-18", startTime: "08:00", endTime: "16:00" },
  ]);
  assert.equal(r.ordinaryHoursTotal, 44);
  assert.equal(r.overtimeHoursTotal, 0);
  assert.equal(r.ordinaryCentsTotal, 152954);
});

// ---------- Minimum engagement (Retail 10.9, 11.2, 11.3; Fast Food 10.2, 11.3) ----------
// Level 1 adult is $27.81 an hour in both awards. Topped up time is paid as if
// the person kept working past the finish, never below the last piece's rate.

function minWeek(overrides: Partial<WeekCostInput> & { shifts: WeekShiftInput[] }) {
  return costWeek({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "casual",
    jurisdiction: "NSW",
    ...overrides,
  });
}

test("Minimum: Retail casual 2h weekday morning is paid 3h at 125%", () => {
  const r = minWeek({ shifts: [{ shiftDate: "2026-12-15", startTime: "10:00", endTime: "12:00" }] });
  // Worked 2h x 27.81 x 1.25 = 69.525 -> 6953. Top up 12:00 to 13:00 = 34.7625 -> 3476.
  assert.equal(r.ordinaryHoursTotal, 2);
  assert.equal(r.minimumEngagementHoursTotal, 1);
  assert.equal(r.shifts[0]!.minimumEngagementHours, 1);
  assert.equal(r.ordinaryCentsTotal, 10429);
  assert.equal(r.overtimeCentsTotal, 0);
  assert.equal(r.grandTotalCents, 10429);
  // Topped up time is ordinary time earnings, so super counts it: 10429 x 12%
  assert.equal(r.superCents, 1251);
  assert.ok(r.flags.some(f => f.kind === "minimumEngagementTopUp" && f.date === "2026-12-15"));
});

test("Minimum: Retail casual 2h on Sunday tops up at the Sunday rate", () => {
  const r = minWeek({ shifts: [{ shiftDate: "2026-12-20", startTime: "10:00", endTime: "12:00" }] });
  // 175% casual Sunday. 2h = 97.335 -> 9734. Top up 1h = 48.6675 -> 4867.
  assert.equal(r.grandTotalCents, 14601);
});

test("Minimum: Retail casual 4pm to 6pm tops up at the evening rate", () => {
  const r = minWeek({ shifts: [{ shiftDate: "2026-12-14", startTime: "16:00", endTime: "18:00" }] });
  // Worked 2h at 125% = 6953. Top up 6pm to 7pm at 150% = 41.715 -> 4172.
  assert.equal(r.grandTotalCents, 11125);
  const top = r.shifts[0]!.segments.filter(s => s.bandId === "minimum-engagement");
  assert.equal(top.length, 1);
  assert.equal(top[0]!.fromTime, "18:00");
  assert.equal(top[0]!.toTime, "19:00");
  assert.equal(top[0]!.percent, 150);
});

test("Minimum: Retail part time 2h is paid 3h, agreed hours unaffected", () => {
  const r = minWeek({
    employmentType: "partTime",
    contractedWeeklyHours: 20,
    shifts: [{ shiftDate: "2026-12-15", startTime: "10:00", endTime: "12:00" }],
  });
  // 2h x 27.81 = 5562, top up 1h = 2781.
  assert.equal(r.grandTotalCents, 8343);
  assert.equal(r.ordinaryHoursTotal, 2);
  assert.equal(r.overtimeHoursTotal, 0);
  assert.ok(!r.flags.some(f => f.kind === "pastAgreedHours"));
});

test("Minimum: full time has no minimum engagement", () => {
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [{ shiftDate: "2026-12-15", startTime: "10:00", endTime: "12:00" }],
  });
  assert.equal(r.grandTotalCents, 5562);
  assert.equal(r.minimumEngagementHoursTotal, 0);
  assert.ok(!r.flags.some(f => f.kind === "minimumEngagementTopUp"));
});

test("Minimum: a 3h casual shift is not topped up", () => {
  const r = minWeek({ shifts: [{ shiftDate: "2026-12-15", startTime: "10:00", endTime: "13:00" }] });
  assert.equal(r.minimumEngagementHoursTotal, 0);
  assert.equal(r.grandTotalCents, 10429);
});

test("Minimum: Retail school student 1.5h inside 3pm to 6:30pm on a school day", () => {
  const r = minWeek({
    isFullTimeSchoolStudent: true,
    shifts: [{ shiftDate: "2026-12-14", startTime: "15:30", endTime: "17:00", onSchoolDay: true }],
  });
  // 1.5h x 34.7625 = 52.14375 -> 5214, no top up.
  assert.equal(r.grandTotalCents, 5214);
  assert.equal(r.minimumEngagementHoursTotal, 0);
});

test("Minimum: Retail school student 1h on a school day tops up to 1.5h", () => {
  const r = minWeek({
    isFullTimeSchoolStudent: true,
    shifts: [{ shiftDate: "2026-12-14", startTime: "15:00", endTime: "16:00", onSchoolDay: true }],
  });
  // 1h = 3476, top up 0.5h at 125% = 17.38125 -> 1738.
  assert.equal(r.grandTotalCents, 5214);
  assert.equal(r.minimumEngagementHoursTotal, 0.5);
  assert.ok(r.flags.some(f => f.kind === "minimumEngagementTopUp" && f.detail.includes("11.3")));
});

test("Minimum: school student when the school day is unknown gets the 3h minimum", () => {
  const r = minWeek({
    isFullTimeSchoolStudent: true,
    shifts: [{ shiftDate: "2026-12-14", startTime: "15:30", endTime: "17:00" }],
  });
  // Worked 1.5h = 5214. Top up 5pm to 6pm at 125% = 3476, 6pm to 6:30pm at 150% = 20.8575 -> 2086.
  assert.equal(r.grandTotalCents, 10776);
  assert.equal(r.minimumEngagementHoursTotal, 1.5);
});

test("Minimum: school student shift starting before 3pm gets the 3h minimum", () => {
  const r = minWeek({
    isFullTimeSchoolStudent: true,
    shifts: [{ shiftDate: "2026-12-14", startTime: "14:30", endTime: "16:00", onSchoolDay: true }],
  });
  assert.equal(r.minimumEngagementHoursTotal, 1.5);
});

test("Minimum: part time school student keeps the 3h minimum", () => {
  const r = minWeek({
    employmentType: "partTime",
    contractedWeeklyHours: 10,
    isFullTimeSchoolStudent: true,
    shifts: [{ shiftDate: "2026-12-14", startTime: "15:30", endTime: "17:00", onSchoolDay: true }],
  });
  assert.equal(r.minimumEngagementHoursTotal, 1.5);
});

test("Minimum: Fast Food has no school student minimum", () => {
  const r = minWeek({
    awardCode: "MA000003",
    isFullTimeSchoolStudent: true,
    shifts: [{ shiftDate: "2026-12-14", startTime: "15:30", endTime: "17:00", onSchoolDay: true }],
  });
  // 1.5h + 1.5h top up, all at 125% casual (Fast Food has no 6pm band).
  // Each piece is 52.14375 -> 5214, rounded per piece like the pay guide.
  assert.equal(r.minimumEngagementHoursTotal, 1.5);
  assert.equal(r.grandTotalCents, 5214 + 5214);
});

test("Minimum: Fast Food part time 2h on Sunday, Level 1 at 125%", () => {
  const r = minWeek({
    awardCode: "MA000003",
    employmentType: "partTime",
    contractedWeeklyHours: 20,
    shifts: [{ shiftDate: "2026-12-20", startTime: "10:00", endTime: "12:00" }],
  });
  // Fast Food Level 1 Sunday is 125% permanent. 2h = 6953, top up 1h = 3476.
  assert.equal(r.grandTotalCents, 10429);
});

test("Minimum: two short shifts on one day are each topped up and flagged", () => {
  const r = minWeek({
    shifts: [
      { shiftDate: "2026-12-14", startTime: "10:00", endTime: "11:30" },
      { shiftDate: "2026-12-14", startTime: "17:00", endTime: "18:30" },
    ],
  });
  // Shift 1: 1.5h at 125% = 5214, top up 11:30 to 1pm at 125% = 5214.
  // Shift 2: 5pm to 6pm at 125% = 3476, 6pm to 6:30pm at 150% = 2086,
  // top up 6:30pm to 8pm at 150% = 62.5725 -> 6257.
  assert.equal(r.grandTotalCents, 5214 + 5214 + 3476 + 2086 + 6257);
  assert.equal(r.minimumEngagementHoursTotal, 3);
  assert.ok(r.flags.some(f => f.kind === "splitShiftDay" && f.date === "2026-12-14"));
});

test("Minimum: a short shift in rest breach tops up at the breach rate", () => {
  const r = minWeek({
    shifts: [
      { shiftDate: "2026-12-14", startTime: "13:00", endTime: "21:00", unpaidBreakMinutes: 30 },
      { shiftDate: "2026-12-15", startTime: "07:00", endTime: "09:00" },
    ],
  });
  // Only 10h off before Tuesday, so Tuesday is at 225% casual (clause 16.6).
  // 2h x 27.81 x 2.25 = 125.145 -> 12515. Top up 9am to 10am at 225% = 62.5725 -> 6257.
  const tue = r.shifts.find(s => s.shift.shiftDate === "2026-12-15")!;
  assert.equal(tue.totalCents, 12515 + 6257);
  assert.equal(tue.minimumEngagementHours, 1);
});

test("Minimum: a short shift that is all overtime continues the overtime tiers", () => {
  const r = minWeek({
    awardCode: "MA000003",
    employmentType: "partTime",
    contractedWeeklyHours: 6,
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "15:00", unpaidBreakMinutes: 0 },
      { shiftDate: "2026-12-15", startTime: "10:00", endTime: "12:00" },
    ],
  });
  // Monday uses the 6 agreed hours. Tuesday's 2h are overtime at 150% = 83.43 -> 8343.
  // The top up hour is the third hour of overtime, so 200% = 55.62 -> 5562.
  const tue = r.shifts.find(s => s.shift.shiftDate === "2026-12-15")!;
  assert.equal(tue.overtimeHours, 2);
  assert.equal(tue.minimumEngagementHours, 1);
  assert.equal(tue.overtimeCents, 8343 + 5562);
  // Overtime top up stays out of super: super is on Monday's 6h only (16686 x 12%)
  assert.equal(r.ordinaryCentsTotal, 16686);
  assert.equal(r.superCents, 2002);
});

test("Minimum: top up running past midnight into Christmas Day pays the holiday rate", () => {
  const r = minWeek({
    awardCode: "MA000003",
    payPeriodStart: "2026-12-21",
    shifts: [{ shiftDate: "2026-12-24", startTime: "22:00", endTime: "23:30" }],
  });
  // Fast Food casual 10pm to midnight is 135%: 1.5h = 56.31525 -> 5632.
  // Top up 11:30pm to midnight at 135% = 18.77175 -> 1877, midnight to 1am on a
  // public holiday at 250% = 69.525 -> 6953.
  assert.equal(r.grandTotalCents, 5632 + 1877 + 6953);
});

// ---------- Higher duties (Retail 17.5) ----------
// Level 1 $27.81, Level 2 $28.45, Level 3 $28.89, Level 4 $29.45 an hour.

test("Higher duties: more than 2h at Level 4 pays the whole shift at Level 4", () => {
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [{
      shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:30", unpaidBreakMinutes: 30,
      higherDuties: { classificationId: "L4", startTime: "10:00", endTime: "13:00" },
    }],
  });
  // 8 paid hours x 29.45 = 235.60
  assert.equal(r.grandTotalCents, 23560);
  assert.equal(r.shifts[0]!.higherDutiesCents, 23560 - 22248);
  assert.ok(r.flags.some(f => f.kind === "higherDuties" && f.detail.includes("whole shift")));
});

test("Higher duties: exactly 2h pays the higher rate for those 2h only", () => {
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [{
      shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:30", unpaidBreakMinutes: 30,
      higherDuties: { classificationId: "L4", startTime: "10:00", endTime: "12:00" },
    }],
  });
  // 8h at Level 1 = 222.48, plus 2h x (29.45 - 27.81) = 3.28
  assert.equal(r.grandTotalCents, 22248 + 328);
});

test("Higher duties: casual Saturday at Level 3 for the whole shift", () => {
  const r = minWeek({
    shifts: [{ shiftDate: "2026-12-19", startTime: "08:00", endTime: "12:00", higherDuties: { classificationId: "L3" } }],
  });
  // 4h x 28.89 x 150% = 173.34
  assert.equal(r.grandTotalCents, 17334);
});

test("Higher duties: part of the shift across the 6pm band", () => {
  const r = minWeek({
    shifts: [{
      shiftDate: "2026-12-14", startTime: "16:00", endTime: "20:00",
      higherDuties: { classificationId: "L4", startTime: "17:00", endTime: "19:00" },
    }],
  });
  // 4pm to 5pm L1 125% 34.7625, 5pm to 6pm L4 125% 36.8125,
  // 6pm to 7pm L4 150% 44.175, 7pm to 8pm L1 150% 41.715 = 157.465
  assert.equal(r.grandTotalCents, 15747);
});

test("Higher duties: 2.5h across two shifts in a day lifts both whole shifts", () => {
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "10:00", endTime: "11:30", higherDuties: { classificationId: "L4" } },
      { shiftDate: "2026-12-14", startTime: "14:00", endTime: "15:30", higherDuties: { classificationId: "L4", startTime: "14:00", endTime: "15:00" } },
    ],
  });
  // The 2pm shift is a separate block, so all overtime for a full timer.
  // Whole day at Level 4 ($29.45): 1.5h at 100% = 44.175, 1.5h at 150% = 66.2625.
  // Engine rounds each piece: 4172 + 246 and 6257 + 369
  assert.equal(r.grandTotalCents, 4418 + 6626);
});

test("Higher duties: overtime hours get the higher rate too", () => {
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "18:00" },
      { shiftDate: "2026-12-15", startTime: "07:00", endTime: "17:00", higherDuties: { classificationId: "L4" } },
    ],
  });
  // Tuesday: 9 ordinary + 1 overtime (Monday took the 11 hour long day).
  // Overtime 1h x 29.45 x 150% = 44.175: Level 1 piece 41.72 plus 2.46 extra
  const tue = r.shifts[1]!;
  assert.equal(tue.overtimeHours, 1);
  assert.equal(tue.overtimeCents, 4172 + 246);
  assert.equal(tue.ordinaryCents, 25029 + 1476);
});

test("Higher duties: a junior is paid the adult rate of the higher level", () => {
  // 17.5 names the column 3 (adult) rate of Table 4 (research Q4). A 17 year
  // old casual Level 1 doing 3h of Level 2 duties gets the adult Level 2
  // $28.45 for the whole shift, plus the casual 125%.
  const r = minWeek({
    dateOfBirth: "2009-06-01",
    shifts: [{ shiftDate: "2026-12-14", startTime: "10:00", endTime: "13:00", higherDuties: { classificationId: "L2" } }],
  });
  const own = r.shifts[0]!.base.permanentHourlyCents;
  assert.ok(r.shifts[0]!.base.juniorPercent != null);
  const l2 = 2845;
  assert.ok(l2 > own);
  assert.equal(r.grandTotalCents, Math.round(own * 1.25 * 3) + Math.round((l2 - own) * 125 * 3 / 100));
});

test("Higher duties: a lower or equal classification changes nothing", () => {
  const r = minWeek({
    classificationId: "L4",
    employmentType: "fullTime",
    shifts: [{ shiftDate: "2026-12-14", startTime: "10:00", endTime: "13:00", higherDuties: { classificationId: "L2" } }],
  });
  assert.equal(r.grandTotalCents, 2945 * 3);
  assert.ok(!r.flags.some(f => f.kind === "higherDuties"));
});

test("Higher duties: Fast Food has no higher duties clause", () => {
  const r = minWeek({
    awardCode: "MA000003",
    employmentType: "fullTime",
    shifts: [{ shiftDate: "2026-12-14", startTime: "10:00", endTime: "13:00", higherDuties: { classificationId: "L2" } }],
  });
  assert.equal(r.grandTotalCents, 2781 * 3);
});

// ---------- Recall (Retail 19.11) ----------

test("Recall: full time recalled for 1h in the evening is paid 3h", () => {
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:30", unpaidBreakMinutes: 30 },
      { shiftDate: "2026-12-14", startTime: "20:00", endTime: "21:00", recall: {} },
    ],
  });
  // A recall after the day's roster is a separate block, so for a full timer
  // it is overtime (research Q1). 8pm to 9pm at 150% = 4172 (4171.5), and the
  // top up 9pm to 11pm carries on as overtime, still in the first 3 hours: 8343
  const recall = r.shifts[1]!;
  assert.equal(recall.totalCents, 4172 + 8343);
  assert.equal(recall.overtimeCents, 4172 + 8343);
  assert.equal(recall.minimumEngagementHours, 2);
  assert.ok(r.flags.some(f => f.kind === "recallMinimum" && f.detail.includes("19.11")));
  // Full time has no minimum engagement, so no split day flag either
  assert.ok(!r.flags.some(f => f.kind === "splitShiftDay"));
});

test("Recall: home to home time longer than 3h sets the minimum", () => {
  const r = minWeek({
    shifts: [{ shiftDate: "2026-12-19", startTime: "10:00", endTime: "11:00", recall: { homeToHomeMinutes: 240 } }],
  });
  // Casual Saturday 150%: 1h = 41.715 -> 4172, top up 3h = 125.145 -> 12515
  assert.equal(r.grandTotalCents, 4172 + 12515);
  assert.equal(r.minimumEngagementHoursTotal, 3);
});

test("Recall: a recall of 3h or more is not topped up", () => {
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [{ shiftDate: "2026-12-15", startTime: "10:00", endTime: "13:30", recall: { homeToHomeMinutes: 200 } }],
  });
  assert.equal(r.minimumEngagementHoursTotal, 0);
  assert.equal(r.grandTotalCents, Math.round(2781 * 3.5));
});

test("Recall: Fast Food has no recall clause", () => {
  const r = minWeek({
    awardCode: "MA000003",
    employmentType: "fullTime",
    shifts: [{ shiftDate: "2026-12-15", startTime: "10:00", endTime: "11:00", recall: {} }],
  });
  assert.equal(r.grandTotalCents, 2781);
  assert.equal(r.minimumEngagementHoursTotal, 0);
});

// ---------- Guaranteed hours not rostered ----------

test("Guaranteed: full time rostered 30h is owed 8h at the base rate", () => {
  const r = minWeek({
    employmentType: "fullTime",
    shifts: ["14", "15", "16", "17", "18"].map(d => ({ shiftDate: `2026-12-${d}`, startTime: "09:00", endTime: "15:00" })),
  });
  // 8h x 27.81 = 222.48, super 26.6976 -> 26.70. Shift totals are unchanged.
  assert.deepEqual(r.guaranteedHoursShortfall, { hours: 8, cents: 22248, superCents: 2670 });
  assert.equal(r.grandTotalCents, 30 * 2781);
});

test("Guaranteed: full time rostered 38h has no shortfall", () => {
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [
      ...["14", "15", "16", "17"].map(d => ({ shiftDate: `2026-12-${d}`, startTime: "09:00", endTime: "17:00" })),
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "15:00" },
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 38);
  assert.equal(r.guaranteedHoursShortfall, null);
});

test("Guaranteed: overtime hours do not count toward the 38", () => {
  // Monday 11h is the long day, Tuesday 11h is 9 ordinary + 2 overtime, then 3 x 5h
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "07:00", endTime: "18:00" },
      { shiftDate: "2026-12-15", startTime: "07:00", endTime: "18:00" },
      ...["16", "17", "18"].map(d => ({ shiftDate: `2026-12-${d}`, startTime: "09:00", endTime: "14:00" })),
    ],
  });
  assert.equal(r.ordinaryHoursTotal, 35);
  assert.equal(r.overtimeHoursTotal, 2);
  assert.equal(r.guaranteedHoursShortfall?.hours, 3);
});

test("Guaranteed: skipped when a roster cycle averages the hours", () => {
  const r = minWeek({
    employmentType: "fullTime",
    rosterCycle: { weeks: 2, ordinaryHoursEarlierInCycle: 46 },
    shifts: [{ shiftDate: "2026-12-14", startTime: "09:00", endTime: "15:00" }],
  });
  assert.equal(r.guaranteedHoursShortfall, null);
});

test("Guaranteed: part time rostered under agreed hours is owed the rest", () => {
  const r = minWeek({
    employmentType: "partTime",
    contractedWeeklyHours: 20,
    shifts: ["14", "15", "16", "17", "18"].map(d => ({ shiftDate: `2026-12-${d}`, startTime: "10:00", endTime: "13:00" })),
  });
  // 15 of 20, so 5h x 27.81 = 139.05
  assert.deepEqual(r.guaranteedHoursShortfall, { hours: 5, cents: 13905, superCents: 1669 });
});

test("Guaranteed: minimum engagement top up counts toward agreed hours", () => {
  const r = minWeek({
    employmentType: "partTime",
    contractedWeeklyHours: 3,
    shifts: [{ shiftDate: "2026-12-15", startTime: "10:00", endTime: "12:00" }],
  });
  assert.equal(r.minimumEngagementHoursTotal, 1);
  assert.equal(r.guaranteedHoursShortfall, null);
});

test("Guaranteed: casuals have none, part time without agreed hours has none", () => {
  const casual = minWeek({ shifts: [{ shiftDate: "2026-12-15", startTime: "10:00", endTime: "13:00" }] });
  assert.equal(casual.guaranteedHoursShortfall, null);
  const pt = minWeek({ employmentType: "partTime", shifts: [{ shiftDate: "2026-12-15", startTime: "10:00", endTime: "13:00" }] });
  assert.equal(pt.guaranteedHoursShortfall, null);
});

test("Guaranteed: a junior full timer is owed the junior rate", () => {
  const r = minWeek({
    employmentType: "fullTime",
    dateOfBirth: "2009-06-01",
    shifts: [{ shiftDate: "2026-12-14", startTime: "10:00", endTime: "11:00" }],
  });
  const juniorHourly = r.shifts[0]!.base.permanentHourlyCents;
  assert.ok(juniorHourly < 2781);
  assert.equal(r.guaranteedHoursShortfall?.hours, 37);
  assert.equal(r.guaranteedHoursShortfall?.cents, 37 * juniorHourly);
});

// Engine audit gate (17 Dec 2026). Each test below pins a finding from the
// independent hand costing or the research agents.

test("Audit: a minimum engagement top up past the 9pm span end is overtime", () => {
  // H8: part time 19:00 to 20:30. Worked 1.5h at 125% = 52.14375 -> 5214.
  // Top up 20:30 to 21:00 at 125% = 17.38125 -> 1738. Top up 21:00 to 22:00
  // is outside the span, overtime at 150% = 41.715 -> 4172.
  const r = minWeek({
    employmentType: "partTime",
    contractedWeeklyHours: 20,
    shifts: [{ shiftDate: "2026-12-14", startTime: "19:00", endTime: "20:30" }],
  });
  const s = r.shifts[0]!;
  assert.equal(s.totalCents, 5214 + 1738 + 4172);
  assert.equal(s.overtimeCents, 4172);
  assert.equal(s.minimumEngagementHours, 1.5);
  // Super leaves the overtime part out: 12% of (5214 + 1738)
  assert.equal(r.superCents, Math.round((5214 + 1738) * 0.12));
});

test("Audit: with late trading the top up stays ordinary until 11pm", () => {
  const r = minWeek({
    employmentType: "partTime",
    contractedWeeklyHours: 20,
    storeSpanExceptions: ["lateTrading"],
    shifts: [{ shiftDate: "2026-12-14", startTime: "19:00", endTime: "20:30" }],
  });
  // 3h at 125% = 104.2875: worked 5214 plus top up 1.5h = 52.14375 -> 5214
  assert.equal(r.shifts[0]!.totalCents, 5214 + 5214);
  assert.equal(r.shifts[0]!.overtimeCents, 0);
});

test("Audit: a full timer's recall is overtime and left out of super", () => {
  // H5: full time Mon 08:00 to 16:30 (30 min break) then recalled 19:00 to 20:00.
  // The recall is a separate block, so overtime (research Q1): 1h at 150% =
  // 4172, top up 2h at 150% = 8343. Main shift 8h = 22248.
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "08:00", endTime: "16:30", unpaidBreakMinutes: 30 },
      { shiftDate: "2026-12-14", startTime: "19:00", endTime: "20:00", recall: {} },
    ],
  });
  assert.equal(r.shifts[1]!.totalCents, 4172 + 8343);
  assert.equal(r.shifts[0]!.totalCents + r.shifts[1]!.totalCents, 34763);
  // Super on the main shift only, the recall is all overtime
  assert.equal(r.superCents, Math.round(22248 * 0.12));
});

test("Audit: the unworked recall time on a day off is left out of super", () => {
  // Casual Saturday recall 1h at 150% = 4172, topped up 3h = 12515
  const r = minWeek({
    shifts: [{ shiftDate: "2026-12-19", startTime: "10:00", endTime: "11:00", recall: { homeToHomeMinutes: 240 } }],
  });
  assert.equal(r.grandTotalCents, 4172 + 12515);
  assert.equal(r.superCents, Math.round(4172 * 0.12));
});

test("Audit: a shiftworker's top up is never span overtime", () => {
  // Casual shiftworker 22:00 to 24:00 Monday, topped up 1h after midnight
  const r = minWeek({
    isShiftworker: true,
    shifts: [{ shiftDate: "2026-12-14", startTime: "22:00", endTime: "24:00" }],
  });
  assert.equal(r.shifts[0]!.minimumEngagementHours, 1);
  assert.equal(r.shifts[0]!.overtimeCents, 0);
});

test("Audit: super counts first aid, liquor licence, cold work and Broken Hill", () => {
  // G1: full time 38h plus first aid 1455, liquor licence 3469, laundry 642.
  // Laundry is an expense allowance, so it is left out.
  const g1 = minWeek({
    employmentType: "fullTime",
    personAllowances: { hasFirstAid: true, hasLiquorLicence: true, launders: true },
    shifts: ["14", "15", "16", "17", "18"].map(d => ({
      shiftDate: `2026-12-${d}`, startTime: "09:00", endTime: "16:36",
    })),
  });
  assert.equal(g1.ordinaryHoursTotal, 38);
  assert.equal(g1.superCents, Math.round((g1.ordinaryCentsTotal + 1455 + 3469) * 0.12));
  // G3: casual 4h with cold work 38c and 59c an hour
  const g3 = minWeek({
    shifts: [{ shiftDate: "2026-12-15", startTime: "10:00", endTime: "14:00", isColdWork: true, isColdWorkBelowZero: true }],
  });
  assert.equal(g3.allowanceCentsTotal, 152 + 236);
  assert.equal(g3.superCents, Math.round((13905 + 152 + 236) * 0.12));
  // G4: Broken Hill counts, the car allowance does not
  const g4 = minWeek({
    personAllowances: { inBrokenHillRegion: true },
    shifts: [{ shiftDate: "2026-12-16", startTime: "10:00", endTime: "14:00", kilometresDriven: 30 }],
  });
  assert.equal(g4.allowanceCentsTotal, 504 + 3000);
  assert.equal(g4.superCents, Math.round((13905 + 504) * 0.12));
});

test("Audit: hour totals carry no floating point drift", () => {
  // G6: Mon to Thu 7.6h, Fri 07:00 to 20:00 less 30 min. 42.9h, 4.9h overtime.
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [
      ...["14", "15", "16", "17"].map(d => ({ shiftDate: `2026-12-${d}`, startTime: "09:00", endTime: "16:36" })),
      { shiftDate: "2026-12-18", startTime: "07:00", endTime: "20:00", unpaidBreakMinutes: 30 },
    ],
  });
  assert.equal(r.overtimeHoursTotal, 4.9);
  assert.equal(r.ordinaryHoursTotal, 38);
});

test("Audit: NSW daylight saving pays the hours actually worked", () => {
  // I6: Fast Food casual Sat 3 Oct 2026 22:00 to Sun 06:00, clocks go forward.
  // Sat 2h at 150% = 8343, Sun 5 real hours at 150% = 208.575 -> 20858
  const oct = costWeek({
    awardCode: "MA000003", classificationId: "L1", payPeriodStart: "2026-09-28",
    dateOfBirth: "1995-01-15", startDate: "2024-01-01", employmentType: "casual", jurisdiction: "NSW",
    shifts: [{ shiftDate: "2026-10-03", startTime: "22:00", endTime: "06:00" }],
  });
  assert.equal(oct.ordinaryHoursTotal, 7);
  assert.equal(oct.grandTotalCents, 8343 + 20858);
  // I7: Sat 3 Apr 2027, clocks go back. Sun 7 real hours = 292.005 -> 29201
  const apr = costWeek({
    awardCode: "MA000003", classificationId: "L1", payPeriodStart: "2027-03-29",
    dateOfBirth: "1995-01-15", startDate: "2024-01-01", employmentType: "casual", jurisdiction: "NSW",
    shifts: [{ shiftDate: "2027-04-03", startTime: "22:00", endTime: "06:00" }],
  });
  assert.equal(apr.ordinaryHoursTotal, 9);
  assert.equal(apr.grandTotalCents, 8343 + 29201);
  // QLD has no daylight saving: 8 hours
  const qld = costWeek({
    awardCode: "MA000003", classificationId: "L1", payPeriodStart: "2026-09-28",
    dateOfBirth: "1995-01-15", startDate: "2024-01-01", employmentType: "casual", jurisdiction: "QLD",
    shifts: [{ shiftDate: "2026-10-03", startTime: "22:00", endTime: "06:00" }],
  });
  assert.equal(qld.ordinaryHoursTotal, 8);
});

test("Audit: a junior phase change applies from the first full week on or after 1 Dec 2027", () => {
  // Retail casual L1, aged 18, more than 6 months service. Week of Mon 29 Nov
  // 2027 is still the 1 Jul 2027 phase (80%): 845.44 / 38 = 22.25, 4h at 125% = 111.25.
  // Week of Mon 6 Dec 2027 is the 1 Dec 2027 phase (85%): 898.28 / 38 = 23.64, 4h = 118.20.
  const junior = { dateOfBirth: "2009-06-01", startDate: "2026-01-01" };
  const before = minWeek({
    ...junior, payPeriodStart: "2027-11-29",
    shifts: [{ shiftDate: "2027-12-01", startTime: "10:00", endTime: "14:00" }],
  });
  assert.equal(before.shifts[0]!.base.permanentHourlyCents, 2225);
  assert.equal(before.grandTotalCents, 11125);
  const after = minWeek({
    ...junior, payPeriodStart: "2027-12-06",
    shifts: [{ shiftDate: "2027-12-08", startTime: "10:00", endTime: "14:00" }],
  });
  assert.equal(after.shifts[0]!.base.permanentHourlyCents, 2364);
  assert.equal(after.grandTotalCents, 11820);
});

// ---------- Code review fixes ----------

test("Review: Fast Food Sunday minimum on a public holiday Sunday is paid at the holiday overtime rate", () => {
  // Anzac Day 2027 is Sunday 25 April (NSW, no substitute). Mon to Fri 38h,
  // then 2h on the Sunday: all overtime, topped up to 4h. Every hour at 250%.
  const r = costWeek({
    awardCode: "MA000003", classificationId: "L1", payPeriodStart: "2027-04-19",
    dateOfBirth: "1995-01-15", startDate: "2024-01-01", employmentType: "fullTime", jurisdiction: "NSW",
    shifts: [
      ...["19", "20", "21", "22"].map(d => ({ shiftDate: `2027-04-${d}`, startTime: "09:00", endTime: "17:00" })),
      { shiftDate: "2027-04-23", startTime: "09:00", endTime: "15:00" },
      { shiftDate: "2027-04-25", startTime: "09:00", endTime: "11:00" },
    ],
  });
  const sunday = r.shifts.find(s => s.shift.shiftDate === "2027-04-25")!;
  assert.equal(sunday.overtimeHours, 4);
  // 2h worked at 250% = 13905, top up 2h at 250% = 13905
  assert.equal(sunday.overtimeCents, 13905 + 13905);
  assert.ok(sunday.segments.some(s => s.bandId === "overtime-sunday-minimum" && s.percent === 250));
});

test("Review: a roster cycle on Retail part time still reports guaranteed hours not rostered", () => {
  // Retail part time hours are not averaged, so the cycle changes nothing
  const shifts = [{ shiftDate: "2026-12-15", startTime: "09:00", endTime: "17:00" }];
  const r = minWeek({
    employmentType: "partTime", contractedWeeklyHours: 20,
    rosterCycle: { weeks: 2, ordinaryHoursEarlierInCycle: 20 }, shifts,
  });
  assert.equal(r.guaranteedHoursShortfall?.hours, 12);
  // Fast Food part time does average over up to 4 weeks, so one week can't tell
  const ff = minWeek({
    awardCode: "MA000003", employmentType: "partTime", contractedWeeklyHours: 20,
    rosterCycle: { weeks: 2, ordinaryHoursEarlierInCycle: 20 }, shifts,
  });
  assert.equal(ff.guaranteedHoursShortfall, null);
});

test("Review: Fast Food Sunday minimum top up hours do not earn an overtime meal", () => {
  // 1h of Sunday overtime topped up to 4h. Only 1h was worked, which is not
  // more than 1 hour, so no meal.
  const r = costWeek({
    awardCode: "MA000003", classificationId: "L1", payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15", startDate: "2024-01-01", employmentType: "fullTime", jurisdiction: "NSW",
    shifts: [
      ...["14", "15", "16", "17"].map(d => ({ shiftDate: `2026-12-${d}`, startTime: "09:00", endTime: "17:00" })),
      { shiftDate: "2026-12-18", startTime: "09:00", endTime: "15:00" },
      { shiftDate: "2026-12-20", startTime: "09:00", endTime: "10:00", overtimeMealEligible: true },
    ],
  });
  assert.equal(r.shifts.find(s => s.shift.shiftDate === "2026-12-20")!.overtimeHours, 4);
  assert.ok(!r.allowances.some(a => a.id === "overtimeMeal"));
});

test("Review: overtime tiers go in time order, so the first 3 hours get the first tier", () => {
  // Retail full time shiftworker, 38h Mon to Fri, then Sat 9pm to Sun 2am all
  // overtime. Sat 3h are the first 3 hours: 150% (the Saturday shiftwork rate
  // is also 150%). Sun 2h are after 3 hours: 200%, above the 175% Sunday
  // shiftwork rate. 3h at 150% = 12514.5 -> 12515, 2h at 200% = 11124.
  const r = minWeek({
    employmentType: "fullTime", isShiftworker: true,
    shifts: [
      ...["14", "15", "16", "17", "18"].map(d => ({ shiftDate: `2026-12-${d}`, startTime: "09:00", endTime: "16:36" })),
      { shiftDate: "2026-12-19", startTime: "21:00", endTime: "02:00" },
    ],
  });
  const sat = r.shifts.find(s => s.shift.shiftDate === "2026-12-19")!;
  assert.equal(sat.overtimeHours, 5);
  assert.equal(sat.overtimeCents, 12515 + 11124);
  assert.deepEqual(sat.segments.map(s => [s.fromDate, s.fromTime, s.percent]), [
    ["2026-12-19", "21:00", 150],
    ["2026-12-20", "00:00", 200],
  ]);
});

test("Review: the long day goes where it turns the most hours into ordinary", () => {
  // Mon 10am to 11pm less 30 min: 12.5h paid, 2h past the 9pm span, so 10.5h
  // could be ordinary. Tue 8am to 7:30pm less 30 min: 11h, all inside the span.
  // Tuesday as the long day saves 2h of overtime, Monday only 1.5h.
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "10:00", endTime: "23:00", unpaidBreakMinutes: 30 },
      { shiftDate: "2026-12-15", startTime: "08:00", endTime: "19:30", unpaidBreakMinutes: 30 },
    ],
  });
  assert.ok(r.flags.some(f => f.kind === "longDayUsed" && f.date === "2026-12-15"));
  assert.equal(r.ordinaryHoursTotal, 20);
  assert.equal(r.overtimeHoursTotal, 3.5);
});

test("Review: a Fast Food 6th day with a break has no ordinary slice left over", () => {
  // Mon to Fri 7h, then Sat 9am to 5pm less 30 min, all overtime as the 6th
  // day: 7.5h, first 2h at 150% = 8343, then 5.5h at 200% = 30591.
  const r = costWeek({
    awardCode: "MA000003", classificationId: "L1", payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15", startDate: "2024-01-01", employmentType: "fullTime", jurisdiction: "NSW",
    shifts: [
      ...["14", "15", "16", "17", "18"].map(d => ({ shiftDate: `2026-12-${d}`, startTime: "09:00", endTime: "16:00" })),
      { shiftDate: "2026-12-19", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 },
    ],
  });
  const sat = r.shifts.find(s => s.shift.shiftDate === "2026-12-19")!;
  assert.equal(sat.ordinaryHours, 0);
  assert.equal(sat.overtimeHours, 7.5);
  assert.equal(sat.ordinaryCents, 0);
  assert.equal(sat.breakDeductionCents, 0);
  assert.equal(sat.breakInsideOvertime, true);
  assert.ok(sat.segments.every(s => (s.bandId ?? "").startsWith("overtime-")));
  assert.equal(sat.totalCents, 8343 + 30591);
  // Super only on the 35 ordinary hours: 35 x 27.81 = 97335 -> 11680
  assert.equal(r.ordinaryCentsTotal, 97335);
});

// ---------- Research answers (17 Dec 2026, two agents each) ----------

test("Research Q5: Retail overtime after midnight into Good Friday is public holiday overtime", () => {
  // Full time Thu 25 Mar 2027 17:00 to Fri 01:00. Past the 9pm span is
  // overtime. Thu 21:00 to 24:00 is the first 3 hours at 150% = 12515
  // (12514.5). Fri 00:00 to 01:00 is on Good Friday: 250% = 6953 (6952.5).
  const r = minWeek({
    employmentType: "fullTime", payPeriodStart: "2027-03-22",
    shifts: [{ shiftDate: "2027-03-25", startTime: "17:00", endTime: "01:00" }],
  });
  const shift = r.shifts[0]!;
  assert.equal(shift.overtimeHours, 4);
  assert.equal(shift.overtimeCents, 12515 + 6953);
  assert.ok(shift.segments.some(s => s.fromDate === "2027-03-26" && s.percent === 250));
});

test("Research Q5: overtime inside a part day holiday is public holiday overtime", () => {
  // NT Christmas Eve 2026 is a holiday from 7pm. Retail full time Thu 24 Dec
  // 13:00 to 23:00: 21:00 to 23:00 is past the span, both hours inside the
  // holiday, so 250% = 13905.
  const r = minWeek({
    employmentType: "fullTime", jurisdiction: "NT", payPeriodStart: "2026-12-21",
    shifts: [{ shiftDate: "2026-12-24", startTime: "13:00", endTime: "23:00" }],
  });
  assert.equal(r.shifts[0]!.overtimeHours, 2);
  assert.equal(r.shifts[0]!.overtimeCents, 13905);
});

test("Research Q5: Fast Food casual overtime from Saturday into Sunday is Sunday overtime", () => {
  // Sat 16:00 to Sun 04:00 is 12h, past the 11h daily cap by 1h. That last
  // hour falls on Sunday: 225% = 6257 (6257.25).
  const r = minWeek({
    awardCode: "MA000003",
    shifts: [{ shiftDate: "2026-12-19", startTime: "16:00", endTime: "04:00" }],
  });
  assert.equal(r.shifts[0]!.overtimeHours, 1);
  assert.equal(r.shifts[0]!.overtimeCents, 6257);
});

test("Research Q5: the first hours of overtime start again after midnight", () => {
  // Fast Food full time, Mon to Thu 9.5h = 38h. Fri 20:00 to Sat 02:00 is all
  // weekly overtime. Each day stands alone (20.6(b)): Fri 2h at 150% = 8343,
  // 2h at 200% = 11124, then Sat starts again at 150%: 2h = 8343.
  const r = minWeek({
    awardCode: "MA000003", employmentType: "fullTime",
    shifts: [
      ...["14", "15", "16", "17"].map(d => ({ shiftDate: `2026-12-${d}`, startTime: "09:00", endTime: "18:30" })),
      { shiftDate: "2026-12-18", startTime: "20:00", endTime: "02:00" },
    ],
  });
  const fri = r.shifts[4]!;
  assert.equal(fri.overtimeHours, 6);
  assert.equal(fri.overtimeCents, 8343 + 11124 + 8343);
});

test("Research Q1: a Fast Food part timer's second block on a day is overtime, a casual's is not", () => {
  // Mon 09:00 to 12:00 and 17:00 to 20:00. For a part timer the evening block
  // is outside the ordinary hours (20.3(d) with 13.6): 2h at 150% = 8343, 1h
  // at 200% = 5562.
  const shifts = [
    { shiftDate: "2026-12-14", startTime: "09:00", endTime: "12:00" },
    { shiftDate: "2026-12-14", startTime: "17:00", endTime: "20:00" },
  ];
  const pt = minWeek({ awardCode: "MA000003", employmentType: "partTime", contractedWeeklyHours: 20, shifts });
  assert.equal(pt.shifts[1]!.overtimeHours, 3);
  assert.equal(pt.shifts[1]!.overtimeCents, 8343 + 5562);
  assert.ok(pt.flags.some(f => f.kind === "separateBlockOvertime"));
  // Casuals have no such trigger (20.4)
  const casual = minWeek({ awardCode: "MA000003", shifts });
  assert.equal(casual.overtimeHoursTotal, 0);
  assert.ok(!casual.flags.some(f => f.kind === "separateBlockOvertime"));
});

test("Research Q1: a gap no longer than the longest meal break keeps the block going", () => {
  // Retail full time 09:00 to 13:00 then 14:00 to 18:00: a 60 minute gap is a
  // meal break, so both are ordinary
  const r = minWeek({
    employmentType: "fullTime",
    shifts: [
      { shiftDate: "2026-12-14", startTime: "09:00", endTime: "13:00" },
      { shiftDate: "2026-12-14", startTime: "14:00", endTime: "18:00" },
    ],
  });
  assert.equal(r.overtimeHoursTotal, 0);
  assert.ok(!r.flags.some(f => f.kind === "separateBlockOvertime"));
});

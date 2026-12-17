// Tests for costShift. Every expected figure is derived from the published
// Fair Work pay guide (sources.md, cross checked across 6 agents) using the
// award's own rounding rule: the final pay is rounded to the nearest cent.
// The invariants tested at the end also catch any silent drift.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { EmploymentType } from "../types.ts";
import type { AwardCode } from "./award-types.ts";
import type { Jurisdiction } from "./public-holidays.ts";
import { costShift } from "./shift-cost.ts";

function cost(args: {
  award?: AwardCode;
  classification?: string;
  shiftDate: string;
  startTime: string;
  endTime: string;
  type?: EmploymentType;
  dob?: string | null;
  startDate?: string | null;
  jurisdiction?: Jurisdiction;
  payPeriodStart?: string;
  unpaidBreakMinutes?: number;
}) {
  return costShift({
    awardCode: args.award ?? "MA000004",
    classificationId: args.classification ?? "L1",
    payPeriodStart: args.payPeriodStart ?? "2026-12-01",
    shiftDate: args.shiftDate,
    startTime: args.startTime,
    endTime: args.endTime,
    unpaidBreakMinutes: args.unpaidBreakMinutes ?? 0,
    dateOfBirth: args.dob === undefined ? "1995-01-15" : args.dob,
    startDate: args.startDate === undefined ? "2024-01-01" : args.startDate,
    employmentType: args.type ?? "fullTime",
    jurisdiction: args.jurisdiction ?? "NSW",
  });
}

// ---------- Retail: straight shifts ----------

test("Retail: 8 hour Monday day shift, permanent L1, no penalty", () => {
  // 2026-12-14 is a Monday
  const r = cost({ shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" });
  // 8 hours at $27.81 permanent = $222.48
  assert.equal(r.segments.length, 1);
  assert.equal(r.segments[0]?.percent, 100);
  assert.equal(r.grossHours, 8);
  assert.equal(r.totalCents, 22248);
});

test("Retail: 8 hour Monday day shift, casual L1", () => {
  const r = cost({ shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", type: "casual" });
  // 8 hours at 125% × $27.81 = 8 × $34.76 = $278.10 (actually 8 × 2781 × 1.25 = 27810)
  assert.equal(r.segments[0]?.percent, 125);
  assert.equal(r.totalCents, 27810);
});

test("Retail: Monday 5pm to 10pm splits at 6pm", () => {
  const r = cost({ shiftDate: "2026-12-14", startTime: "17:00", endTime: "22:00", type: "fullTime" });
  assert.equal(r.segments.length, 2);
  // 5pm-6pm ordinary
  assert.equal(r.segments[0]?.fromTime, "17:00");
  assert.equal(r.segments[0]?.toTime, "18:00");
  assert.equal(r.segments[0]?.percent, 100);
  assert.equal(r.segments[0]?.cents, 2781); // 1h × $27.81
  // 6pm-10pm weekday evening at 125%
  assert.equal(r.segments[1]?.fromTime, "18:00");
  assert.equal(r.segments[1]?.toTime, "22:00");
  assert.equal(r.segments[1]?.percent, 125);
  assert.equal(r.segments[1]?.cents, 13905); // 4h × 1.25 × $27.81 = $139.05
  assert.equal(r.totalCents, 2781 + 13905);
});

test("Retail: Saturday shift all day at 125%", () => {
  // 2026-12-19 is a Saturday
  const r = cost({ shiftDate: "2026-12-19", startTime: "09:00", endTime: "17:00" });
  assert.equal(r.segments.length, 1);
  assert.equal(r.segments[0]?.percent, 125);
  // 8h × 1.25 × $27.81 = $278.10
  assert.equal(r.totalCents, 27810);
});

test("Retail: Sunday shift all day at 150%", () => {
  // 2026-12-20 is a Sunday
  const r = cost({ shiftDate: "2026-12-20", startTime: "09:00", endTime: "17:00" });
  assert.equal(r.segments[0]?.percent, 150);
  // 8h × 1.5 × $27.81 = $333.72
  assert.equal(r.totalCents, 33372);
});

test("Retail: Friday to Saturday overnight shift splits at midnight", () => {
  // 2026-12-18 Friday 9pm to 2am Saturday
  const r = cost({ shiftDate: "2026-12-18", startTime: "21:00", endTime: "02:00" });
  assert.equal(r.segments.length, 2);
  // Fri 9pm-midnight at 125%
  assert.equal(r.segments[0]?.percent, 125);
  assert.equal(r.segments[0]?.hours, 3);
  // Sat midnight-2am at 125%: engine merges continuous equal-percent segments
  // but these belong to different bands, so they stay separate
  assert.equal(r.segments[1]?.percent, 125);
  assert.equal(r.segments[1]?.hours, 2);
  // 3h Fri evening × 1.25 × $27.81 + 2h Sat × 1.25 × $27.81 = 5h × 1.25 × $27.81 = $173.81
  // = 5 × 1.25 × 2781 = 17381.25 → rounded to 17381
  assert.equal(r.totalCents, 10429 + 6953); // $104.29 + $69.53
});

// ---------- Retail: public holiday ----------

test("Retail: Christmas Day shift is paid at 225%", () => {
  // 2026-12-25 Friday is Christmas Day in NSW
  const r = cost({ shiftDate: "2026-12-25", startTime: "09:00", endTime: "17:00" });
  assert.equal(r.segments[0]?.percent, 225);
  assert.ok(r.touchedPublicHoliday);
  // 8h × 2.25 × $27.81 = $500.58
  assert.equal(r.totalCents, 50058);
});

test("Retail: public holiday beats Saturday rate", () => {
  // 2026-12-26 Saturday is Boxing Day in NSW
  const r = cost({ shiftDate: "2026-12-26", startTime: "09:00", endTime: "17:00" });
  assert.equal(r.segments[0]?.percent, 225);
  assert.ok(r.touchedPublicHoliday);
});

test("Retail: shift crossing midnight into a public holiday splits", () => {
  // 2026-12-24 (Thursday, ordinary) 10pm to 2am 2026-12-25 (Christmas, NSW)
  const r = cost({ shiftDate: "2026-12-24", startTime: "22:00", endTime: "02:00" });
  assert.equal(r.segments.length, 2);
  // Thu 10pm-midnight is Mon-Fri after 6pm at 125%
  assert.equal(r.segments[0]?.percent, 125);
  assert.equal(r.segments[0]?.hours, 2);
  // Fri midnight-2am is Christmas Day at 225%
  assert.equal(r.segments[1]?.percent, 225);
  assert.equal(r.segments[1]?.hours, 2);
  assert.ok(r.touchedPublicHoliday);
});

// ---------- Fast Food: late night bands ----------

test("Fast Food: Monday 10am-11pm splits at 10pm", () => {
  // 2026-12-14 Monday
  const r = cost({
    award: "MA000003",
    classification: "L1",
    shiftDate: "2026-12-14",
    startTime: "10:00",
    endTime: "23:00",
  });
  // 10am-10pm ordinary (100%), 10pm-11pm 110%
  assert.equal(r.segments.length, 2);
  assert.equal(r.segments[0]?.percent, 100);
  assert.equal(r.segments[0]?.hours, 12);
  assert.equal(r.segments[1]?.percent, 110);
  assert.equal(r.segments[1]?.hours, 1);
  // 12h × $27.81 + 1h × 1.10 × $27.81 = $333.72 + $30.59 = $364.31
  assert.equal(r.totalCents, 33372 + 3059);
});

test("Fast Food: Monday 10pm-6am Tuesday splits at midnight", () => {
  // 2026-12-14 Monday 10pm to 2026-12-15 Tuesday 6am
  const r = cost({
    award: "MA000003",
    classification: "L1",
    shiftDate: "2026-12-14",
    startTime: "22:00",
    endTime: "06:00",
  });
  assert.equal(r.segments.length, 2);
  // Mon 10pm-midnight 110%
  assert.equal(r.segments[0]?.percent, 110);
  assert.equal(r.segments[0]?.hours, 2);
  // Tue midnight-6am 115%
  assert.equal(r.segments[1]?.percent, 115);
  assert.equal(r.segments[1]?.hours, 6);
});

test("Fast Food: Level 1 Sunday is paid same as Saturday (125%)", () => {
  // Sunday
  const sun = cost({
    award: "MA000003",
    classification: "L1",
    shiftDate: "2026-12-20",
    startTime: "09:00",
    endTime: "17:00",
  });
  // Saturday (same length)
  const sat = cost({
    award: "MA000003",
    classification: "L1",
    shiftDate: "2026-12-19",
    startTime: "09:00",
    endTime: "17:00",
  });
  assert.equal(sun.segments[0]?.percent, 125);
  assert.equal(sun.totalCents, sat.totalCents);
});

test("Fast Food: Level 2 Sunday gets 150%, not 125%", () => {
  const r = cost({
    award: "MA000003",
    classification: "L2",
    shiftDate: "2026-12-20",
    startTime: "09:00",
    endTime: "17:00",
  });
  assert.equal(r.segments[0]?.percent, 150);
  // 8h × 1.5 × $29.45 = $353.40
  assert.equal(r.totalCents, 35340);
});

// ---------- Part day holidays ----------

test("NT Christmas Eve part day: Thursday 6pm to 10pm splits at 7pm", () => {
  // 2026-12-24 Thursday, NT Christmas Eve 7pm-midnight part day
  const r = cost({
    shiftDate: "2026-12-24",
    startTime: "18:00",
    endTime: "22:00",
    jurisdiction: "NT",
  });
  assert.equal(r.segments.length, 2);
  // 6pm-7pm Mon-Fri after 6pm 125%
  assert.equal(r.segments[0]?.percent, 125);
  assert.equal(r.segments[0]?.hours, 1);
  // 7pm-10pm Christmas Eve part day 225%
  assert.equal(r.segments[1]?.percent, 225);
  assert.equal(r.segments[1]?.hours, 3);
  assert.ok(r.touchedPublicHoliday);
});

test("QLD Christmas Eve part day starts at 6pm (earlier than NT)", () => {
  // QLD Christmas Eve is 6pm-midnight, so no gap at the start
  const r = cost({
    shiftDate: "2026-12-24",
    startTime: "18:00",
    endTime: "22:00",
    jurisdiction: "QLD",
  });
  // All 4 hours should be at 225%
  assert.equal(r.segments.length, 1);
  assert.equal(r.segments[0]?.percent, 225);
  assert.equal(r.segments[0]?.hours, 4);
});

// ---------- Junior rates ----------

test("Retail: 16 year old permanent on Saturday at 50% junior and 125% Saturday", () => {
  const r = cost({
    shiftDate: "2026-12-19", // Saturday
    startTime: "09:00",
    endTime: "17:00",
    dob: "2010-01-15", // age 16 on shift date
    startDate: "2026-06-01",
  });
  // Junior Level 1 at 50% = weekly $528.40, hourly $13.91
  assert.equal(r.base.rateType, "junior");
  assert.equal(r.base.juniorPercent, 50);
  assert.equal(r.base.permanentHourlyCents, 1391);
  // 8h × 1.25 × $13.91 = $139.10
  assert.equal(r.totalCents, 13910);
});

// ---------- Breaks ----------

test("unpaid break reduces paid hours and pay at the lowest percent", () => {
  // Monday 9am-5pm with 30 minute unpaid break
  const r = cost({
    shiftDate: "2026-12-14",
    startTime: "09:00",
    endTime: "17:00",
    unpaidBreakMinutes: 30,
  });
  assert.equal(r.grossHours, 8);
  assert.equal(r.paidHours, 7.5);
  // 8h × $27.81 - 0.5h × $27.81 (break at ordinary) = 7.5 × $27.81 = $208.58 (rounded)
  // 22248 - roundCents(2781 * 100 * 0.5 / 100) = 22248 - 1391 = 20857
  assert.equal(r.totalCents, 20857);
});

test("break on a weekend shift deducts at the Saturday rate (there's no lower)", () => {
  const r = cost({
    shiftDate: "2026-12-19",
    startTime: "09:00",
    endTime: "17:00",
    unpaidBreakMinutes: 30,
  });
  // Whole shift at 125%, break deducted at 125%
  // 8h × 1.25 × $27.81 - 0.5h × 1.25 × $27.81 = 7.5 × 1.25 × $27.81 = $260.72
  assert.equal(r.totalCents, 26072);
});

// ---------- Invariants ----------

test("same shift costs same regardless of how many segments", () => {
  // Monday 2pm-10pm (ordinary + evening) should equal sum of 2pm-6pm + 6pm-10pm
  const whole = cost({ shiftDate: "2026-12-14", startTime: "14:00", endTime: "22:00" });
  const part1 = cost({ shiftDate: "2026-12-14", startTime: "14:00", endTime: "18:00" });
  const part2 = cost({ shiftDate: "2026-12-14", startTime: "18:00", endTime: "22:00" });
  // Rounding can introduce 1 cent drift at segment boundaries; that's fine for display
  assert.ok(Math.abs(whole.totalCents - (part1.totalCents + part2.totalCents)) <= 1);
});

test("longer shift never pays less", () => {
  const short = cost({ shiftDate: "2026-12-14", startTime: "09:00", endTime: "15:00" });
  const long = cost({ shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00" });
  assert.ok(long.totalCents >= short.totalCents);
});

test("casual pay is always higher than permanent on the same shift", () => {
  const perm = cost({ shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", type: "fullTime" });
  const cas = cost({ shiftDate: "2026-12-14", startTime: "09:00", endTime: "17:00", type: "casual" });
  assert.ok(cas.totalCents > perm.totalCents);
});

test("public holiday pay is higher than Sunday pay for the same shift", () => {
  // 2026-12-20 is Sunday, 2026-12-25 is Christmas Day Friday
  const sun = cost({ shiftDate: "2026-12-20", startTime: "09:00", endTime: "17:00" });
  const ph = cost({ shiftDate: "2026-12-25", startTime: "09:00", endTime: "17:00" });
  assert.ok(ph.totalCents > sun.totalCents);
});

test("Fast Food 24 hour shift Mon 00:00 to 24:00 covers every late night band", () => {
  const r = cost({
    award: "MA000003",
    classification: "L1",
    shiftDate: "2026-12-14",
    startTime: "00:00",
    endTime: "24:00",
  });
  assert.equal(r.grossHours, 24);
  // Expect at least 3 segments: 0-6 (115%), 6-22 (100%), 22-24 (110%)
  const percents = r.segments.map(s => s.percent).sort();
  assert.deepEqual(percents, [100, 110, 115]);
});

test("regional holidays off by default (Royal Queensland Show in Brisbane)", () => {
  // 2026-08-12 Wednesday, Royal Queensland Show (brisbane)
  const noRegion = cost({
    shiftDate: "2026-08-12",
    startTime: "09:00",
    endTime: "17:00",
    jurisdiction: "QLD",
  });
  assert.equal(noRegion.touchedPublicHoliday, false);

  const brisbane = costShift({
    awardCode: "MA000004",
    classificationId: "L1",
    payPeriodStart: "2026-07-01",
    shiftDate: "2026-08-12",
    startTime: "09:00",
    endTime: "17:00",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    employmentType: "fullTime",
    jurisdiction: "QLD",
    includeRegions: new Set(["brisbane"]),
  });
  assert.ok(brisbane.touchedPublicHoliday);
  assert.equal(brisbane.segments[0]?.percent, 225);
});

test("shift that begins on a holiday but ends after midnight splits cleanly", () => {
  // Christmas Day 2026-12-25 (Friday) 10pm to 2am 2026-12-26 (Boxing Day Sat)
  const r = cost({ shiftDate: "2026-12-25", startTime: "22:00", endTime: "02:00" });
  // Both days are public holidays in NSW
  assert.ok(r.segments.every(s => s.percent === 225));
});

test("A segment ending at midnight is labelled 24:00 on the day it ran", () => {
  // Mon 2026-12-14 10pm to Tue 2am. The evening piece ends at midnight and
  // should read as Monday 24:00, not Tuesday 24:00 (which is a day later).
  const r = cost({ shiftDate: "2026-12-14", startTime: "22:00", endTime: "02:00" });
  const first = r.segments[0]!;
  assert.equal(first.fromDate, "2026-12-14");
  assert.equal(first.toDate, "2026-12-14");
  assert.equal(first.toTime, "24:00");
  const last = r.segments[r.segments.length - 1]!;
  assert.equal(last.toDate, "2026-12-15");
  assert.equal(last.toTime, "02:00");
});

test("Review: a shift that starts and finishes at the same time is refused", () => {
  assert.throws(
    () => cost({ shiftDate: "2026-12-15", startTime: "09:00", endTime: "09:00" }),
    /same time/,
  );
});

test("Review: an unpaid break as long as the shift is refused", () => {
  assert.throws(
    () => cost({ shiftDate: "2026-12-15", startTime: "09:00", endTime: "10:00", unpaidBreakMinutes: 60 }),
    /shorter than the shift/,
  );
  assert.throws(
    () => cost({ shiftDate: "2026-12-15", startTime: "09:00", endTime: "10:00", unpaidBreakMinutes: 90 }),
    /shorter than the shift/,
  );
  // One minute shorter is fine
  const paid = cost({ shiftDate: "2026-12-15", startTime: "09:00", endTime: "10:00", unpaidBreakMinutes: 59 }).paidHours;
  assert.ok(Math.abs(paid - 1 / 60) < 1e-9);
});

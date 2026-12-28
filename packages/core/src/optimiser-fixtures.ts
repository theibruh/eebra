import { test } from "node:test";
import assert from "node:assert/strict";
import { optimiseRoster, type OptimiserInput, type OptimiserPerson, type OptimiserShift, type OptimiserTemplate } from "./optimiser.ts";
import { costRosterWeek } from "./roster-cost.ts";
import { checkRosterRules } from "./roster-rules.ts";
import { addDays, weekDates } from "./roster-week.ts";
import { NO_WAGE_EXTRAS } from "./staff-wage-settings.ts";
import { emptyStandingShifts, weekdayKeyOf } from "./standing-shifts.ts";
import { shiftInsideAvailability, type AvailabilityPattern, type WeekAvailability } from "./staff-availability.ts";
import { timeOffOn, type TimeOffItem } from "./staff-requests.ts";
import { measureShift } from "./shift-math.ts";
import type { DayOpeningHours, OpeningHours } from "./types.ts";

// Shared by the optimiser tests: people, shifts, stores and random weeks
// Monday 8 March 2027, no public holidays in NSW that week
export const WEEK = "2027-03-08";
export const DAYS = weekDates(WEEK);
export const MONDAY = DAYS[0]!;
export const TUESDAY = DAYS[1]!;
export const WEDNESDAY = DAYS[2]!;
export const SUNDAY = DAYS[6]!;
export const DAY_BEFORE = addDays(WEEK, -1);

export function person(staffId: string, overrides: Partial<OptimiserPerson> = {}): OptimiserPerson {
  return {
    ...NO_WAGE_EXTRAS,
    staffId,
    dateOfBirth: "1990-05-05",
    employmentType: "casual",
    classification: { awardCode: "MA000003", levelId: "L1" },
    startDate: "2020-01-01",
    standingShifts: emptyStandingShifts(),
    maxWeeklyHours: null,
    ...overrides,
  };
}

export const DAY_SHIFT: OptimiserTemplate = { templateId: "T_DAY", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 };
export const MORNING: OptimiserTemplate = { templateId: "T_AM", startTime: "09:00", endTime: "13:00", unpaidBreakMinutes: 0 };
export const AFTERNOON: OptimiserTemplate = { templateId: "T_PM", startTime: "13:00", endTime: "17:00", unpaidBreakMinutes: 0 };
export const LATE: OptimiserTemplate = { templateId: "T_LATE", startTime: "18:00", endTime: "02:00", unpaidBreakMinutes: 30 };

export function hoursOn(open: DayOpeningHours | null, ...keys: string[]): OpeningHours {
  const hours: OpeningHours = { "1": null, "2": null, "3": null, "4": null, "5": null, "6": null, "7": null };
  for (const key of keys) hours[key as keyof OpeningHours] = open;
  return hours;
}

export function shiftFrom(staffId: string, date: string, template: OptimiserTemplate, extra: Partial<OptimiserShift> = {}): OptimiserShift {
  return {
    staffId,
    date,
    templateId: template.templateId,
    startTime: template.startTime,
    endTime: template.endTime,
    unpaidBreakMinutes: template.unpaidBreakMinutes,
    ...extra,
  };
}

export function input(overrides: Partial<OptimiserInput> = {}): OptimiserInput {
  return {
    store: {
      awardCode: "MA000003",
      jurisdiction: "NSW",
      holidayRegion: null,
      spanException: null,
      inBrokenHill: false,
      hospitalityBusiness: null,
      weekStartDay: 1,
      openingHours: hoursOn({ open: "09:00", close: "17:00", minStaff: 1 }, "1"),
    },
    weekStart: WEEK,
    today: DAY_BEFORE,
    locked: false,
    people: [person("P1")],
    templates: [DAY_SHIFT],
    shifts: [],
    nearbyShifts: [],
    timeOff: [],
    availability: [],
    ...overrides,
  };
}

export function weekTotal(result: { weekCents: number; superCents: number }): number {
  return result.weekCents + result.superCents;
}

// The week after the changes, built from the input and the result
export function applied(base: OptimiserInput, result: ReturnType<typeof optimiseRoster>): OptimiserShift[] {
  const templates = new Map(base.templates.map((template) => [template.templateId, template]));
  const cells = new Map(base.shifts.map((shift) => [`${shift.date}|${shift.staffId}`, shift]));
  for (const change of result.changes) {
    const cell = `${change.date}|${change.staffId}`;
    if (change.kind === "remove") cells.delete(cell);
    else cells.set(cell, shiftFrom(change.staffId, change.date, templates.get(change.templateId!)!));
  }
  return [...cells.values()];
}

// Must fix warnings this week and next, with their text, so a rule already broken that gets worse counts as new
export function mustFixKeys(base: OptimiserInput, shifts: OptimiserShift[]): Set<string> {
  const awardCode = base.store.awardCode;
  if (!awardCode) return new Set();
  const keys = new Set<string>();
  for (const weekStart of [base.weekStart, addDays(base.weekStart, 7)]) {
    const warnings = checkRosterRules({
      awardCode,
      weekStart,
      people: base.people,
      shifts: [...shifts, ...base.nearbyShifts].filter((shift) => !shift.absence),
    });
    for (const warning of warnings) {
      if (warning.severity === "mustFix") keys.add(`${weekStart}|${warning.staffId}|${warning.date}|${warning.kind}|${warning.text}`);
    }
  }
  return keys;
}

export function assertNoNewMustFix(base: OptimiserInput, result: ReturnType<typeof optimiseRoster>) {
  const before = mustFixKeys(base, base.shifts);
  for (const key of mustFixKeys(base, applied(base, result))) assert.ok(before.has(key), `new must fix rule ${key}`);
}

// A small seeded random number source, so the generated weeks are the same on every run
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export const AWARD_LEVELS = { MA000003: "L1", MA000004: "L1", MA000119: "L1", MA000009: "L1" } as const;

export function randomWeek(seed: number, rearrange: boolean): OptimiserInput {
  const random = seeded(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const awardCode = pick(["MA000003", "MA000004", "MA000119", "MA000009"] as const);
  const templates: OptimiserTemplate[] = [
    DAY_SHIFT,
    MORNING,
    AFTERNOON,
    { templateId: "T_EVE", startTime: "16:00", endTime: "22:00", unpaidBreakMinutes: 0 },
    { templateId: "T_LONG", startTime: "08:00", endTime: "20:00", unpaidBreakMinutes: 60 },
  ];
  const hours: OpeningHours = { "1": null, "2": null, "3": null, "4": null, "5": null, "6": null, "7": null };
  for (const key of ["1", "2", "3", "4", "5", "6", "7"] as const) {
    if (random() < 0.15) continue;
    hours[key] = { open: pick(["08:00", "09:00", "10:00"]), close: pick(["17:00", "20:00", "22:00", "24:00"]), minStaff: 1 + Math.floor(random() * 3) };
  }
  const people: OptimiserPerson[] = [];
  const count = 2 + Math.floor(random() * 6);
  for (let index = 0; index < count; index++) {
    const employmentType = pick(["casual", "casual", "partTime", "fullTime"] as const);
    const standing = emptyStandingShifts();
    if (employmentType === "partTime") for (const key of ["1", "3", "5"] as const) if (random() < 0.5) standing[key] = pick(templates).templateId;
    people.push(
      person(`S${index}`, {
        employmentType,
        dateOfBirth: pick(["1990-05-05", "2009-02-02", "2007-07-07", "1975-01-01"]),
        classification: random() < 0.9 ? { awardCode, levelId: AWARD_LEVELS[awardCode] } : null,
        maxWeeklyHours: random() < 0.4 ? pick([8, 15, 24, 38]) : null,
        standingShifts: standing,
      }),
    );
  }
  const shifts: OptimiserShift[] = [];
  for (const member of people) {
    for (const date of DAYS) {
      if (random() < 0.35) {
        const absent = random() < 0.1;
        shifts.push(shiftFrom(member.staffId, date, pick(templates), absent ? { absence: { reason: "sick", paidLeave: false } } : {}));
      }
    }
  }
  const timeOff: TimeOffItem[] = people.flatMap((member, index) =>
    random() < 0.3
      ? [{ requestId: `R${index}`, staffId: member.staffId, kind: "annualLeave" as const, startDate: pick(DAYS), endDate: pick(DAYS.slice(4)), status: pick(["approved", "pending"] as const), shortNotice: false }]
      : [],
  );
  const availability: AvailabilityPattern[] = people.flatMap((member) => {
    if (random() >= 0.3) return [];
    const days = { "1": null, "2": null, "3": null, "4": null, "5": null, "6": null, "7": null } as WeekAvailability;
    for (const key of ["1", "2", "3", "4", "5", "6", "7"] as const) if (random() < 0.6) days[key] = { from: pick(["00:00", "12:00"]), to: pick(["17:00", "24:00"]) };
    return [{ staffId: member.staffId, effectiveFrom: "2026-01-01", days }];
  });
  return {
    ...input(),
    store: { ...input().store, awardCode, openingHours: hours },
    today: pick([DAY_BEFORE, MONDAY, WEDNESDAY]),
    people,
    templates,
    shifts,
    timeOff,
    availability,
    rearrange,
  };
}

// 40 seeds in all, shared out between small test files so they run side by side
export function generatedWeeks(fromSeed: number, toSeed: number): void {
  test(`invariants hold on generated weeks ${fromSeed} to ${toSeed}, with and without rearrange`, () => {
    for (let seed = fromSeed; seed <= toSeed; seed++) {
      for (const rearrange of [false, true]) {
        const base = randomWeek(seed, rearrange);
        const result = optimiseRoster(base);
        const label = `seed ${seed} rearrange ${rearrange}`;
        assert.equal(result.status, "ok", label);
        assertNoNewMustFix(base, result);
        assert.deepEqual(optimiseRoster(base), result, `${label} deterministic`);

        const final = applied(base, result);
        const original = new Map(base.shifts.map((shift) => [`${shift.date}|${shift.staffId}`, shift]));
        const peopleById = new Map(base.people.map((member) => [member.staffId, member]));
        for (const change of result.changes) {
          assert.ok(change.date > base.today, `${label} changed a past day`);
          const was = original.get(`${change.date}|${change.staffId}`);
          if (was) {
            assert.ok(rearrange, `${label} moved a draft shift without rearrange`);
            assert.ok(!was.absence && !was.coversStaffId, `${label} moved a sick call or cover`);
          }
          if (change.kind === "remove") continue;
          const template = base.templates.find((entry) => entry.templateId === change.templateId)!;
          assert.equal(timeOffOn(base.timeOff, change.staffId, change.date), null, `${label} time off`);
          assert.ok(
            shiftInsideAvailability({ staffId: change.staffId, date: change.date, startTime: template.startTime, endTime: template.endTime }, base.availability),
            `${label} availability`,
          );
          assert.ok(base.store.openingHours?.[weekdayKeyOf(change.date)] != null, `${label} closed day`);
          assert.notEqual(peopleById.get(change.staffId)?.classification, null, `${label} uncostable person`);
        }
        // Max weekly hours, for anyone the optimiser gave a shift to
        for (const member of base.people) {
          if (member.maxWeeklyHours === null || !result.changes.some((change) => change.staffId === member.staffId && change.kind !== "remove")) continue;
          const minutes = final
            .filter((shift) => shift.staffId === member.staffId && !shift.absence)
            .reduce((sum, shift) => sum + measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes).paidMinutes, 0);
          assert.ok(minutes <= member.maxWeeklyHours * 60, `${label} max hours for ${member.staffId}`);
        }
        // Cover never gets worse: a day that had no gap still has none, and nobody on never comes back
        const before = new Map(result.gapsBefore.map((day) => [day.date, day.cover.status]));
        for (const day of result.gapsLeft) {
          assert.ok(before.has(day.date), `${label} new gap on ${day.date}`);
          if (day.cover.status === "uncovered") assert.equal(before.get(day.date), "uncovered", `${label} nobody on ${day.date}`);
        }
        // Never dearer than the draft when the draft already met cover and no agreed shifts were added
        const addedStanding = result.changes.some((change) => change.why === "standing");
        if (result.gapsBefore.length === 0 && !addedStanding) {
          assert.ok(weekTotal(result.after) <= weekTotal(result.before), `${label} cost went up`);
          if (!rearrange) assert.deepEqual(result.changes, [], `${label} changed a covered week`);
        }
        // The totals match the wage engine run on the final week
        const check = costRosterWeek({
          store: base.store,
          weekStart: base.weekStart,
          people: base.people,
          shifts: [...final, ...base.nearbyShifts],
          templatePaidMinutes: new Map(base.templates.map((template) => [template.templateId, measureShift(template.startTime, template.endTime, template.unpaidBreakMinutes).paidMinutes])),
        });
        assert.equal(result.after.weekCents, check.weekCents, `${label} totals`);
      }
    }
  });
}

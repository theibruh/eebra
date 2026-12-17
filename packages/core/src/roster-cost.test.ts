import { test } from "node:test";
import assert from "node:assert/strict";
import { costWeek } from "./awards/week-cost.ts";
import { costRosterWeek, shiftKey, type RosterCostInput, type RosterCostPerson, type RosterCostShift } from "./roster-cost.ts";
import { NO_WAGE_EXTRAS } from "./staff-wage-settings.ts";
import { emptyStandingShifts } from "./standing-shifts.ts";
import type { DayOpeningHours, OpeningHours } from "./types.ts";

// Monday 8 March 2027, a NSW school week
const WEEK = "2027-03-08";
const TUESDAY = "2027-03-09";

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

function shift(date: string, startTime: string, endTime: string, extra: Partial<RosterCostShift> = {}): RosterCostShift {
  return { staffId: "P1", date, startTime, endTime, unpaidBreakMinutes: 0, ...extra };
}

function input(overrides: Partial<RosterCostInput> = {}): RosterCostInput {
  return {
    store: {
      awardCode: "MA000003",
      jurisdiction: "NSW",
      holidayRegion: null,
      spanException: null,
      inBrokenHill: false,
      weekStartDay: 1,
      openingHours: null,
    },
    weekStart: WEEK,
    people: [person()],
    shifts: [shift(TUESDAY, "09:00", "13:00")],
    templatePaidMinutes: new Map([["T4", 240]]),
    ...overrides,
  };
}

function costed(result: ReturnType<typeof costRosterWeek>, staffId = "P1") {
  const found = result.people.find((entry) => entry.staffId === staffId);
  assert.ok(found && found.status === "costed", JSON.stringify(found));
  return found;
}

test("a casual's week matches the engine run by hand", () => {
  const result = costRosterWeek(input());
  const direct = costWeek({
    awardCode: "MA000003",
    classificationId: "L1",
    payPeriodStart: WEEK,
    dateOfBirth: "1990-05-05",
    startDate: "2020-01-01",
    employmentType: "casual",
    jurisdiction: "NSW",
    includeRegions: new Set(),
    shifts: [{ shiftDate: TUESDAY, startTime: "09:00", endTime: "13:00", unpaidBreakMinutes: 0 }],
  });
  assert.equal(costed(result).totalCents, direct.grandTotalCents);
  assert.equal(result.shifts.get(shiftKey(TUESDAY, "P1"))?.totalCents, direct.shifts[0]?.totalCents);
  assert.equal(result.dayCents.get(TUESDAY), direct.shifts[0]?.totalCents);
  assert.equal(result.weekCents, direct.grandTotalCents);
  assert.equal(result.uncostedCount, 0);
});

test("a store without an award, or a person without a type or level, is listed as missing", () => {
  const noAward = costRosterWeek(input({ store: { ...input().store, awardCode: null, jurisdiction: null } }));
  assert.deepEqual(noAward.people[0], {
    staffId: "P1",
    status: "missing",
    missing: ["the store's award and state"],
  });
  assert.equal(noAward.uncostedCount, 1);
  const noLevel = costRosterWeek(input({ people: [person({ employmentType: null, classification: null })] }));
  assert.deepEqual(noLevel.people[0], { staffId: "P1", status: "missing", missing: ["employment type", "classification level"] });
  // A Retail level at a Fast Food store reads as not set
  const wrongAward = costRosterWeek(input({ people: [person({ classification: { awardCode: "MA000004", levelId: "L1" } })] }));
  assert.equal(wrongAward.people[0]?.status, "missing");
  assert.equal(wrongAward.weekCents, 0);
});

test("a part timer with no agreed shifts has every hour costed as overtime", () => {
  const result = costRosterWeek(input({ people: [person({ employmentType: "partTime" })] }));
  const cost = result.shifts.get(shiftKey(TUESDAY, "P1"));
  assert.equal(cost?.ordinaryHours, 0);
  assert.equal(cost?.overtimeHours, 4);
});

test("a part timer's agreed shift is ordinary, extra hours are overtime unless agreed in writing", () => {
  const standing = { ...emptyStandingShifts(), "2": "T4" };
  const sixHours = [shift(TUESDAY, "09:00", "15:00")];
  const partTimer = person({ employmentType: "partTime", standingShifts: standing });

  const unagreed = costRosterWeek(input({ people: [partTimer], shifts: sixHours })).shifts.get(shiftKey(TUESDAY, "P1"));
  assert.equal(unagreed?.ordinaryHours, 4);
  assert.equal(unagreed?.overtimeHours, 2);

  const agreed = costRosterWeek(
    input({ people: [partTimer], shifts: [shift(TUESDAY, "09:00", "15:00", { extraHoursAgreed: true })] }),
  ).shifts.get(shiftKey(TUESDAY, "P1"));
  assert.equal(agreed?.ordinaryHours, 6);
  assert.equal(agreed?.overtimeHours, 0);
  assert.ok((agreed?.totalCents ?? 0) < (unagreed?.totalCents ?? 0));
});

test("a part timer's agreed shift left unrostered is paid as guaranteed hours", () => {
  const standing = { ...emptyStandingShifts(), "2": "T4", "4": "T4" };
  const result = costRosterWeek(
    input({ people: [person({ employmentType: "partTime", standingShifts: standing })] }),
  );
  const entry = costed(result);
  // Thursday's 4 agreed hours are not rostered
  assert.equal(entry.result.guaranteedHoursShortfall?.hours, 4);
  assert.equal(entry.totalCents, entry.result.grandTotalCents + (entry.result.guaranteedHoursShortfall?.cents ?? 0));
});

const retailStore = { ...input().store, awardCode: "MA000004" as const };
const schoolKid = person({
  dateOfBirth: "2010-04-01",
  classification: { awardCode: "MA000004", levelId: "L1" },
  isFullTimeSchoolStudent: true,
});

test("a school student's after school shift uses the 1.5 hour minimum on a school day", () => {
  const short = [shift(TUESDAY, "15:30", "17:00")];
  const schoolDay = costRosterWeek(input({ store: retailStore, people: [schoolKid], shifts: short }));
  const noSchool = costRosterWeek(
    input({ store: retailStore, people: [schoolKid], shifts: [shift(TUESDAY, "15:30", "17:00", { noSchoolToday: true })] }),
  );
  assert.equal(costed(schoolDay).result.minimumEngagementHoursTotal, 0);
  assert.equal(costed(noSchool).result.minimumEngagementHoursTotal, 1.5);
  // In the school holidays it is the 3 hour minimum too
  const holidays = costRosterWeek(
    input({ store: retailStore, people: [schoolKid], weekStart: "2027-01-11", shifts: [shift("2027-01-12", "15:30", "17:00")] }),
  );
  assert.equal(costed(holidays).result.minimumEngagementHoursTotal, 1.5);
});

test("a Retail store trading past 9pm gets the late trading span, so 9pm to 11pm is ordinary", () => {
  const late: DayOpeningHours = { open: "09:00", close: "22:00", minStaff: 1 };
  const lateHours: OpeningHours = { "1": late, "2": late, "3": late, "4": late, "5": late, "6": null, "7": null };
  const fullTimer = person({ employmentType: "fullTime", classification: { awardCode: "MA000004", levelId: "L1" } });
  const evening = [shift(TUESDAY, "17:00", "23:00")];
  const early = costRosterWeek(input({ store: retailStore, people: [fullTimer], shifts: evening }));
  const lateStore = costRosterWeek(
    input({ store: { ...retailStore, openingHours: lateHours }, people: [fullTimer], shifts: evening }),
  );
  assert.ok((early.shifts.get(shiftKey(TUESDAY, "P1"))?.overtimeHours ?? 0) > 0);
  assert.equal(lateStore.shifts.get(shiftKey(TUESDAY, "P1"))?.overtimeHours, 0);
});

test("an apprentice is paid the apprentice rate for the year they are in", () => {
  const apprentice = person({
    employmentType: "fullTime",
    dateOfBirth: "2008-01-01",
    classification: { awardCode: "MA000004", levelId: "L1" },
    apprentice: { schemeId: "fourYearFrom2014", startDate: "2026-02-01", keepsPriorRate: false },
  });
  const result = costed(costRosterWeek(input({ store: retailStore, people: [apprentice] })));
  assert.equal(result.result.shifts[0]?.base.rateType, "apprentice");
  // Past the last year they are paid as their own level
  const finished = person({ ...apprentice, apprentice: { schemeId: "fourYearFrom2014", startDate: "2020-02-01", keepsPriorRate: false } });
  const after = costed(costRosterWeek(input({ store: retailStore, people: [finished] })));
  assert.notEqual(after.result.shifts[0]?.base.rateType, "apprentice");
});

test("a roster cycle averages 38 hours, using the cycle's earlier weeks", () => {
  const fullTimer = person({ employmentType: "fullTime", rosterCycle: { weeks: 2, firstWeekStart: "2027-03-01" } });
  const days = (weekStart: string, start: string, end: string) =>
    [0, 1, 2, 3, 4].map((offset) => {
      const date = new Date(Date.parse(`${weekStart}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
      return shift(date, start, end);
    });
  // Week one 30 hours (6 a day), week two 46 hours (9.2 a day): 76 over the two weeks
  const shifts = [...days("2027-03-01", "09:00", "15:00"), ...days(WEEK, "08:00", "17:12")];
  const averaged = costed(costRosterWeek(input({ people: [fullTimer], shifts })));
  assert.equal(averaged.result.overtimeHoursTotal, 0);
  const plain = costed(costRosterWeek(input({ people: [person({ employmentType: "fullTime" })], shifts })));
  assert.ok(plain.result.overtimeHoursTotal > 0);
});

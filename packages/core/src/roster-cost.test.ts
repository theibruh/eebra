import { test } from "node:test";
import assert from "node:assert/strict";
import { costWeek } from "./awards/week-cost.ts";
import { AWARD_CODES, partTimeAgreedHoursMatter } from "./store-wage-settings.ts";
import { costRosterWeek, partTimeAgreedHoursCapOvertime, realPaidMinutes, shiftKey, shiftTickOffers, type RosterCostInput, type RosterCostPerson, type RosterCostShift } from "./roster-cost.ts";
import { measureShift } from "./shift-math.ts";
import { NO_WAGE_EXTRAS } from "./staff-wage-settings.ts";
import { emptyStandingShifts } from "./standing-shifts.ts";
import { addDays } from "./roster-week.ts";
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
      hospitalityBusiness: null,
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

test("a demo week for three people adds up to the engine run by hand, by person, day and week", () => {
  const fullTimer = person({ staffId: "FT", employmentType: "fullTime" });
  const casual = person({ staffId: "CA", dateOfBirth: "2008-02-01", classification: { awardCode: "MA000003", levelId: "L2" } });
  const other = person({ staffId: "C2" });
  const ftShifts = ["2027-03-08", "2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12"].map((date) => ({
    ...shift(date, "09:00", "17:30"),
    staffId: "FT",
    unpaidBreakMinutes: 30,
  }));
  const caShifts = [
    { ...shift("2027-03-12", "17:00", "23:00"), staffId: "CA" },
    { ...shift("2027-03-13", "10:00", "16:00"), staffId: "CA" },
    { ...shift("2027-03-14", "11:00", "15:00"), staffId: "CA" },
  ];
  const otherShifts = [{ ...shift("2027-03-14", "08:00", "14:00"), staffId: "C2" }];
  const result = costRosterWeek(
    input({ people: [fullTimer, casual, other], shifts: [...ftShifts, ...caShifts, ...otherShifts] }),
  );

  const byHand = (id: string, dateOfBirth: string, employmentType: "fullTime" | "casual", levelId: string, shifts: RosterCostShift[]) =>
    costWeek({
      awardCode: "MA000003",
      classificationId: levelId,
      payPeriodStart: WEEK,
      dateOfBirth,
      startDate: "2020-01-01",
      employmentType,
      jurisdiction: "NSW",
      includeRegions: new Set(),
      shifts: shifts.map((entry) => ({
        shiftDate: entry.date,
        startTime: entry.startTime,
        endTime: entry.endTime,
        unpaidBreakMinutes: entry.unpaidBreakMinutes,
      })),
    });
  const ft = byHand("FT", "1990-05-05", "fullTime", "L1", ftShifts);
  const ca = byHand("CA", "2008-02-01", "casual", "L2", caShifts);
  const c2 = byHand("C2", "1990-05-05", "casual", "L1", otherShifts);

  assert.equal(costed(result, "FT").totalCents, ft.grandTotalCents);
  assert.equal(costed(result, "CA").totalCents, ca.grandTotalCents);
  assert.equal(costed(result, "C2").totalCents, c2.grandTotalCents);
  assert.equal(result.weekCents, ft.grandTotalCents + ca.grandTotalCents + c2.grandTotalCents);
  assert.equal(result.superCents, ft.superCents + ca.superCents + c2.superCents);
  // Sunday holds one shift each from two people
  const sunday = [...ca.shifts, ...c2.shifts].filter((entry) => entry.shift.shiftDate === "2027-03-14");
  assert.equal(result.dayCents.get("2027-03-14"), sunday.reduce((sum, entry) => sum + entry.totalCents, 0));
  const shiftSum = [...result.shifts.values()].reduce((sum, entry) => sum + entry.totalCents, 0);
  assert.equal(shiftSum, [...result.dayCents.values()].reduce((sum, cents) => sum + cents, 0));
});

test("a part timer's shift longer than the agreed shift offers the agreed in writing box", () => {
  const store = input().store;
  const partTimer = person({ employmentType: "partTime", standingShifts: { ...emptyStandingShifts(), "2": "T4" } });
  const minutes = new Map([["T4", 240]]);
  assert.deepEqual(shiftTickOffers(store, partTimer, shift(TUESDAY, "09:00", "15:00"), minutes).extraHours, {
    agreedMinutes: 240,
    paidMinutes: 360,
  });
  // Within the agreed shift there is nothing to agree
  assert.equal(shiftTickOffers(store, partTimer, shift(TUESDAY, "09:00", "13:00"), minutes).extraHours, null);
  // A day with no agreed shift has 0 agreed minutes
  assert.equal(shiftTickOffers(store, partTimer, shift("2027-03-10", "09:00", "11:00"), minutes).extraHours?.agreedMinutes, 0);
  // Already ticked, the box stays so it can be unticked
  const ticked = shift(TUESDAY, "09:00", "13:00", { extraHoursAgreed: true });
  assert.notEqual(shiftTickOffers(store, partTimer, ticked, minutes).extraHours, null);
  // Never for casuals or full timers
  assert.equal(shiftTickOffers(store, person(), shift(TUESDAY, "09:00", "15:00"), minutes).extraHours, null);
});

test("a short after school shift on a school day offers the no school today box, Retail only", () => {
  const minutes = new Map<string, number>();
  const offer = (store: RosterCostInput["store"], date: string, start: string, end: string, extra: Partial<RosterCostShift> = {}) =>
    shiftTickOffers(store, schoolKid, shift(date, start, end, extra), minutes).schoolDay;
  assert.deepEqual(offer(retailStore, TUESDAY, "15:30", "17:00"), { schoolMinimumHours: 1.5, usualMinimumHours: 3 });
  // Three hours or more already meets the usual minimum
  assert.equal(offer(retailStore, TUESDAY, "15:00", "18:00"), null);
  // Outside 3pm to 6:30pm, or in the school holidays
  assert.equal(offer(retailStore, TUESDAY, "14:30", "16:00"), null);
  assert.equal(offer(retailStore, TUESDAY, "17:30", "19:00"), null);
  assert.equal(offer(retailStore, "2027-01-12", "15:30", "17:00"), null);
  // On a Saturday there is no school
  assert.equal(offer(retailStore, "2027-03-13", "15:30", "17:00"), null);
  // Already ticked, it stays so it can be unticked
  assert.notEqual(offer(retailStore, "2027-01-12", "15:30", "17:00", { noSchoolToday: true }), null);
  // Fast Food has no school student minimum
  assert.equal(offer(input().store, TUESDAY, "15:30", "17:00"), null);
  // Not for someone who is not a school student
  assert.equal(shiftTickOffers(retailStore, person(), shift(TUESDAY, "15:30", "17:00"), minutes).schoolDay, null);
});

// Push 3B: Restaurant and Hospitality

const restaurantStore = { ...input().store, awardCode: "MA000119" as const };
const hospitalityStore = { ...input().store, awardCode: "MA000009" as const, hospitalityBusiness: "other" as const };

function restaurantPerson(overrides: Partial<RosterCostPerson> = {}): RosterCostPerson {
  return person({ classification: { awardCode: "MA000119", levelId: "L2" }, ...overrides });
}

function hospitalityPerson(overrides: Partial<RosterCostPerson> = {}): RosterCostPerson {
  return person({ classification: { awardCode: "MA000009", levelId: "L2" }, ...overrides });
}

test("a Restaurant part timer past their standing shifts is costed at ordinary rates, with no agreed in writing box", () => {
  const partTimer = restaurantPerson({ employmentType: "partTime" });
  const sixHours = shift(TUESDAY, "09:00", "15:00");
  const result = costRosterWeek(input({ store: restaurantStore, people: [partTimer], shifts: [sixHours] }));
  const cost = result.shifts.get(shiftKey(TUESDAY, "P1"));
  assert.equal(cost?.ordinaryHours, 6);
  assert.equal(cost?.overtimeHours, 0);
  assert.equal(shiftTickOffers(restaurantStore, partTimer, sixHours, new Map()).extraHours, null);
});

test("a Restaurant part timer's standing shifts are a weekly floor, with a notice for the hours not rostered", () => {
  const standing = { ...emptyStandingShifts(), "2": "T4", "4": "T4" };
  const result = costRosterWeek(
    input({ store: restaurantStore, people: [restaurantPerson({ employmentType: "partTime", standingShifts: standing })] }),
  );
  const entry = costed(result);
  assert.equal(entry.result.guaranteedHoursShortfall?.hours, 4);
  assert.ok(result.notices.some((notice) => notice.kind === "guaranteedHoursShortfall" && /^4 hours they are guaranteed are not on the roster/.test(notice.text)));
});

test("a Hospitality junior who serves alcohol costs the same as an adult, trade qualified at least the standard rate", () => {
  const adult = costRosterWeek(input({ store: hospitalityStore, people: [hospitalityPerson()] })).weekCents;
  const junior = hospitalityPerson({ dateOfBirth: "2010-01-01" });
  const plain = costRosterWeek(input({ store: hospitalityStore, people: [junior] })).weekCents;
  const serving = costRosterWeek(input({ store: hospitalityStore, people: [{ ...junior, servesAlcohol: true }] })).weekCents;
  const qualified = costRosterWeek(input({ store: hospitalityStore, people: [{ ...junior, tradeQualified: true }] })).weekCents;
  assert.ok(plain < adult);
  assert.equal(serving, adult);
  // Trade qualified lifts anyone, adult or junior, to at least the award's standard (tradesperson) rate
  assert.ok(qualified > adult);
  const qualifiedAdult = costRosterWeek(input({ store: hospitalityStore, people: [hospitalityPerson({ tradeQualified: true })] })).weekCents;
  assert.equal(qualified, qualifiedAdult);
});

test("a Hospitality full timer's longer normal day keeps a 9.5 hour shift ordinary", () => {
  const long = [shift(TUESDAY, "08:00", "18:00", { unpaidBreakMinutes: 30 })];
  const fullTimer = hospitalityPerson({ employmentType: "fullTime" });
  const standard = costRosterWeek(input({ store: hospitalityStore, people: [fullTimer], shifts: long }));
  assert.ok((standard.shifts.get(shiftKey(TUESDAY, "P1"))?.overtimeHours ?? 0) > 1.8);
  const nineAndAHalf = costRosterWeek(
    input({ store: hospitalityStore, people: [{ ...fullTimer, fullTimeDailyMinutes: 570 }], shifts: long }),
  );
  assert.equal(nineAndAHalf.shifts.get(shiftKey(TUESDAY, "P1"))?.overtimeHours, 0);
  // Ignored for anyone not full time
  const casual = costRosterWeek(
    input({ store: hospitalityStore, people: [hospitalityPerson({ fullTimeDailyMinutes: 456 })], shifts: long }),
  );
  assert.equal(casual.shifts.get(shiftKey(TUESDAY, "P1"))?.overtimeHours, 0);
});

test("own tools and motel laundry are paid from the person's ticks and the store's business type", () => {
  const allowanceIds = (result: ReturnType<typeof costRosterWeek>) => costed(result).result.allowances.map((line) => line.id);
  const tools = costRosterWeek(
    input({ store: restaurantStore, people: [restaurantPerson({ personAllowances: { ...NO_WAGE_EXTRAS.personAllowances, providesOwnTools: true } })] }),
  );
  assert.ok(allowanceIds(tools).includes("tools"));
  const launders = { personAllowances: { ...NO_WAGE_EXTRAS.personAllowances, launders: true } };
  const motel = costRosterWeek(
    input({ store: { ...hospitalityStore, hospitalityBusiness: "motel" }, people: [hospitalityPerson(launders)] }),
  );
  assert.ok(allowanceIds(motel).includes("laundryMotel"));
  const catering = costRosterWeek(
    input({ store: { ...hospitalityStore, hospitalityBusiness: "catering" }, people: [hospitalityPerson(launders)] }),
  );
  assert.ok(allowanceIds(catering).includes("laundryCateringPartTimeCasual"));
  const other = costRosterWeek(input({ store: hospitalityStore, people: [hospitalityPerson(launders)] }));
  assert.ok(!allowanceIds(other).some((id) => id.startsWith("laundryCatering") || id === "laundryMotel"));
});

test("a shift on someone's rostered day off costs double time, unless the day off was moved", () => {
  // Day off every 2 weeks from the Tuesday a fortnight before, so this Tuesday is one
  const pattern = { everyWeeks: 2, firstDate: addDays(TUESDAY, -14) };
  const fullTimer = hospitalityPerson({ employmentType: "fullTime", dayOffPattern: pattern });
  const plainShift = shift(TUESDAY, "09:00", "15:00");
  assert.deepEqual(shiftTickOffers(hospitalityStore, fullTimer, plainShift, new Map()).rosteredDayOff, { percent: 200, minimumHours: 4 });
  // Not their day off: the Wednesday, or the Tuesday a week later
  assert.equal(shiftTickOffers(hospitalityStore, fullTimer, shift(addDays(TUESDAY, 1), "09:00", "15:00"), new Map()).rosteredDayOff, null);
  assert.equal(shiftTickOffers(hospitalityStore, fullTimer, shift(addDays(TUESDAY, 7), "09:00", "15:00"), new Map()).rosteredDayOff, null);
  // No pattern, a casual, or an award without rostered days off: nothing offered
  assert.equal(shiftTickOffers(hospitalityStore, hospitalityPerson({ employmentType: "fullTime" }), plainShift, new Map()).rosteredDayOff, null);
  assert.equal(shiftTickOffers(hospitalityStore, hospitalityPerson({ dayOffPattern: pattern }), plainShift, new Map()).rosteredDayOff, null);
  assert.equal(
    shiftTickOffers(input().store, person({ employmentType: "fullTime", dayOffPattern: pattern }), plainShift, new Map()).rosteredDayOff,
    null,
  );

  const ordinary = costRosterWeek(input({ store: hospitalityStore, people: [hospitalityPerson({ employmentType: "fullTime" })], shifts: [plainShift] }));
  const dayOff = costRosterWeek(input({ store: hospitalityStore, people: [fullTimer], shifts: [plainShift] }));
  const dayOffShift = dayOff.shifts.get(shiftKey(TUESDAY, "P1"));
  assert.equal(dayOffShift?.overtimeHours, 6);
  assert.ok((dayOffShift?.totalCents ?? 0) > (ordinary.shifts.get(shiftKey(TUESDAY, "P1"))?.totalCents ?? 0));
  const notices = dayOff.notices.filter((notice) => notice.date === TUESDAY);
  assert.deepEqual(notices.map((notice) => notice.kind), ["rosteredDayOff"]);

  // They agreed to move it: costed like any other day, and the box still shows so it can be unticked
  const moved = costRosterWeek(input({ store: hospitalityStore, people: [fullTimer], shifts: [{ ...plainShift, dayOffMoved: true }] }));
  assert.equal(moved.shifts.get(shiftKey(TUESDAY, "P1"))?.totalCents, ordinary.shifts.get(shiftKey(TUESDAY, "P1"))?.totalCents);
  assert.equal(moved.notices.filter((notice) => notice.kind === "rosteredDayOff").length, 0);
  assert.notEqual(shiftTickOffers(hospitalityStore, fullTimer, { ...plainShift, dayOffMoved: true }, new Map()).rosteredDayOff, null);
});

test("short shifts get a plain minimum notice: casual 2 hours, full time 6 hours a day", () => {
  const casual = costRosterWeek(input({ store: restaurantStore, people: [restaurantPerson()], shifts: [shift(TUESDAY, "09:00", "10:30")] }));
  assert.equal(casual.notices[0]?.text, "Costed as 2 hours, the casual minimum. Lengthen the shift or expect to pay the minimum");
  assert.equal(casual.notices[0]?.date, TUESDAY);
  const fullTime = costRosterWeek(
    input({ store: restaurantStore, people: [restaurantPerson({ employmentType: "fullTime" })], shifts: [shift(TUESDAY, "09:00", "13:00")] }),
  );
  assert.ok(fullTime.notices.some((notice) => notice.text.startsWith("Costed as 6 hours, the award's daily minimum")));
});

test("a full timer on an annualised wage or loaded rate is not costed, with the reason", () => {
  const result = costRosterWeek(
    input({ store: hospitalityStore, people: [hospitalityPerson({ employmentType: "fullTime", payArrangement: "loadedRate" })] }),
  );
  assert.deepEqual(result.people[0], { staffId: "P1", status: "notCosted", reason: "Loaded rate, which Eebra does not cost" });
  assert.equal(result.uncostedCount, 1);
  assert.equal(result.weekCents, 0);
});

test("the list of awards where part timers' agreed hours matter matches the award data", () => {
  for (const awardCode of AWARD_CODES) {
    assert.equal(partTimeAgreedHoursMatter(awardCode), partTimeAgreedHoursCapOvertime(awardCode), awardCode);
  }
});

// Sick calls and other absences (push 5 step 3)
const MONDAY = WEEK;
const SUNDAY = addDays(WEEK, 6);
const sick = { reason: "sick" as const, paidLeave: true };

function fullTimer() {
  return person({ employmentType: "fullTime" });
}

test("a casual who calls in sick costs nothing for that shift, and their other shifts cost as if it wasn't there", () => {
  const withSick = costRosterWeek(
    input({ shifts: [shift(MONDAY, "09:00", "13:00"), shift(TUESDAY, "09:00", "13:00", { absence: sick })] }),
  );
  const mondayOnly = costRosterWeek(input({ shifts: [shift(MONDAY, "09:00", "13:00")] }));
  assert.deepEqual(withSick.absences.get(shiftKey(TUESDAY, "P1")), {
    paid: false,
    publicHoliday: false,
    unpaidBecause: "casual",
    leaveHours: 0,
    leaveCents: 0,
    superCents: 0,
  });
  assert.equal(withSick.shifts.has(shiftKey(TUESDAY, "P1")), false);
  assert.equal(costed(withSick).totalCents, costed(mondayOnly).totalCents);
  assert.equal(withSick.weekCents, mondayOnly.weekCents);
  assert.equal(withSick.dayCents.get(TUESDAY) ?? 0, 0);
});

test("a full timer's paid sick day is their base rate for the shift's ordinary hours, plus super", () => {
  const shifts = [
    shift(MONDAY, "09:00", "17:30", { unpaidBreakMinutes: 30 }),
    shift(TUESDAY, "09:00", "17:30", { unpaidBreakMinutes: 30, absence: sick }),
  ];
  const result = costRosterWeek(input({ people: [fullTimer()], shifts }));
  const asRostered = costRosterWeek(input({ people: [fullTimer()], shifts: shifts.map((entry) => ({ ...entry, absence: null })) }));
  const workedTuesday = asRostered.shifts.get(shiftKey(TUESDAY, "P1"))!;
  const absence = result.absences.get(shiftKey(TUESDAY, "P1"))!;
  assert.equal(absence.paid, true);
  assert.equal(absence.leaveHours, 8);
  // Fast Food Level 1 adult, base rate only, the same rate the worked shift pays on a weekday
  assert.equal(absence.leaveCents, workedTuesday.totalCents);
  assert.equal(absence.superCents, Math.round((absence.leaveCents * 12) / 100));
  assert.equal(result.dayCents.get(TUESDAY), absence.leaveCents);
  // A weekday sick day costs the same as working it, and the guaranteed hours aren't paid twice
  assert.equal(result.weekCents, asRostered.weekCents);
});

test("a paid sick Sunday is paid at the base rate, without the Sunday penalty", () => {
  const shifts = [shift(SUNDAY, "09:00", "17:30", { unpaidBreakMinutes: 30, absence: sick })];
  const result = costRosterWeek(input({ people: [fullTimer()], shifts }));
  const worked = costRosterWeek(input({ people: [fullTimer()], shifts: [{ ...shifts[0]!, absence: null }] }));
  const leave = result.absences.get(shiftKey(SUNDAY, "P1"))!;
  const workedSunday = worked.shifts.get(shiftKey(SUNDAY, "P1"))!;
  assert.equal(leave.leaveHours, 8);
  assert.ok(leave.leaveCents < workedSunday.totalCents, `${leave.leaveCents} should be under ${workedSunday.totalCents}`);
  const weekday = costRosterWeek(
    input({ people: [fullTimer()], shifts: [shift(TUESDAY, "09:00", "17:30", { unpaidBreakMinutes: 30 })] }),
  );
  assert.equal(leave.leaveCents, weekday.shifts.get(shiftKey(TUESDAY, "P1"))!.totalCents);
});

test("unpaid leave costs nothing, and the missed hours are not paid again as guaranteed hours", () => {
  const shifts = [
    shift(MONDAY, "09:00", "17:30", { unpaidBreakMinutes: 30 }),
    shift(TUESDAY, "09:00", "17:30", { unpaidBreakMinutes: 30, absence: { reason: "sick", paidLeave: false } }),
  ];
  const result = costRosterWeek(input({ people: [fullTimer()], shifts }));
  const absence = result.absences.get(shiftKey(TUESDAY, "P1"))!;
  assert.deepEqual(absence, { paid: false, publicHoliday: false, unpaidBecause: "unpaidLeave", leaveHours: 8, leaveCents: 0, superCents: 0 });
  const paidVersion = costRosterWeek(
    input({ people: [fullTimer()], shifts: [shifts[0]!, { ...shifts[1]!, absence: sick }] }),
  );
  const paidLeave = paidVersion.absences.get(shiftKey(TUESDAY, "P1"))!;
  // Exactly the leave less: the guaranteed hours shortfall stays the same either way
  assert.equal(result.weekCents, paidVersion.weekCents - paidLeave.leaveCents);
  assert.equal(result.superCents, paidVersion.superCents - paidLeave.superCents);
});

test("a no show costs nothing for a full timer", () => {
  const result = costRosterWeek(
    input({
      people: [fullTimer()],
      shifts: [shift(TUESDAY, "09:00", "13:00", { absence: { reason: "noShow", paidLeave: false } })],
    }),
  );
  assert.equal(result.absences.get(shiftKey(TUESDAY, "P1"))?.leaveCents, 0);
});

test("only the ordinary hours of an absent shift are paid as leave, never the overtime part", () => {
  // Fast Food full time: past 11.5 hours a day is overtime, so a 13 hour shift has 1.5 hours that wouldn't be ordinary
  const shifts = [shift(TUESDAY, "06:00", "19:00", { absence: sick })];
  const result = costRosterWeek(input({ people: [fullTimer()], shifts }));
  const worked = costRosterWeek(input({ people: [fullTimer()], shifts: [{ ...shifts[0]!, absence: null }] }));
  const workedShift = worked.shifts.get(shiftKey(TUESDAY, "P1"))!;
  const leave = result.absences.get(shiftKey(TUESDAY, "P1"))!;
  assert.ok(workedShift.overtimeHours > 0, "the worked shift should have overtime");
  assert.equal(leave.leaveHours, workedShift.ordinaryHours);
});

test("an absent shift doesn't make the next shift a rest breach or a 6th day", () => {
  // Retail full time: a shift ending at 11pm, then one at 7am is under the 12 hour rest. Absent, it doesn't count.
  const retail = { ...input().store, awardCode: "MA000004" as const };
  const retailPerson = person({ employmentType: "fullTime", classification: { awardCode: "MA000004", levelId: "L1" } });
  const late = shift(MONDAY, "15:00", "23:00");
  const early = shift(TUESDAY, "07:00", "15:00");
  const breach = costRosterWeek(input({ store: retail, people: [retailPerson], shifts: [late, early] }));
  const sickLate = costRosterWeek(input({ store: retail, people: [retailPerson], shifts: [{ ...late, absence: sick }, early] }));
  const earlyAlone = costRosterWeek(input({ store: retail, people: [retailPerson], shifts: [early] }));
  assert.ok(breach.shifts.get(shiftKey(TUESDAY, "P1"))!.totalCents > earlyAlone.shifts.get(shiftKey(TUESDAY, "P1"))!.totalCents);
  assert.equal(sickLate.shifts.get(shiftKey(TUESDAY, "P1"))!.totalCents, earlyAlone.shifts.get(shiftKey(TUESDAY, "P1"))!.totalCents);
});

test("absences in nearby weeks are left out too, and only this week's absences are listed", () => {
  const lastWeek = addDays(TUESDAY, -7);
  const result = costRosterWeek(input({ shifts: [shift(lastWeek, "09:00", "13:00", { absence: sick }), shift(TUESDAY, "09:00", "13:00")] }));
  assert.equal(result.absences.size, 0);
  assert.equal(result.weekCents, costRosterWeek(input()).weekCents);
});

test("sick on a public holiday is paid as holiday pay even with no leave left, at the base rate", () => {
  // Monday 26 April 2027, the ANZAC Day substitute holiday in NSW
  const holidayWeek = "2027-04-26";
  const holidayShift: RosterCostShift = {
    staffId: "P1",
    date: holidayWeek,
    startTime: "09:00",
    endTime: "17:30",
    unpaidBreakMinutes: 30,
    absence: { reason: "sick", paidLeave: false },
  };
  const result = costRosterWeek(input({ weekStart: holidayWeek, people: [fullTimer()], shifts: [holidayShift] }));
  const absence = result.absences.get(shiftKey(holidayWeek, "P1"))!;
  assert.equal(absence.publicHoliday, true);
  assert.equal(absence.paid, true);
  const weekday = costRosterWeek(
    input({ weekStart: holidayWeek, people: [fullTimer()], shifts: [{ ...holidayShift, date: addDays(holidayWeek, 1), absence: null }] }),
  );
  assert.equal(absence.leaveCents, weekday.shifts.get(shiftKey(addDays(holidayWeek, 1), "P1"))!.totalCents);
  // A no show on the holiday is still unpaid
  const noShow = costRosterWeek(
    input({ weekStart: holidayWeek, people: [fullTimer()], shifts: [{ ...holidayShift, absence: { reason: "noShow", paidLeave: false } }] }),
  );
  assert.equal(noShow.absences.get(shiftKey(holidayWeek, "P1"))!.leaveCents, 0);
});

test("breaks taken on a clocked shift reach the engine, and the extra is in the shift, day and week", () => {
  const noBreak = shift(TUESDAY, "09:00", "17:00", { unpaidBreakMinutes: 0 });
  const withPerson = (shifts: RosterCostShift[], overrides: Partial<RosterCostPerson> = {}) =>
    costRosterWeek(input({ store: hospitalityStore, people: [hospitalityPerson({ employmentType: "casual", ...overrides })], shifts }));
  const planned = withPerson([noBreak]);
  const clocked = withPerson([{ ...noBreak, mealBreaks: { taken: [] } }]);
  const penalty = costed(clocked).result.shifts[0]!.mealBreakPenalty;
  assert.equal(costed(planned).result.shifts[0]!.mealBreakPenalty, null);
  assert.equal(penalty?.minutes, 120);
  const key = `${TUESDAY}|P1`;
  assert.equal(clocked.shifts.get(key)!.totalCents - planned.shifts.get(key)!.totalCents, penalty!.cents);
  assert.equal(clocked.dayCents.get(TUESDAY)! - planned.dayCents.get(TUESDAY)!, penalty!.cents);
  assert.equal(clocked.weekCents - planned.weekCents, penalty!.cents);

  // Someone on a manager's salary stays not costed
  const salaried = withPerson([{ ...noBreak, mealBreaks: { taken: [] } }], { employmentType: "fullTime", payArrangement: "managerSalary" });
  assert.equal(salaried.people[0]!.status, "notCosted");
  assert.equal(salaried.weekCents, 0);
});

test("on the nights the clocks change, hours are the real ones and the agreed in writing box is offered for the extra one", () => {
  const cases: [date: string, from: string, to: string, hours: number][] = [
    ["2027-04-03", "22:00", "06:00", 9],
    ["2027-04-03", "22:00", "02:30", 4.5],
    ["2027-04-04", "02:30", "10:00", 8.5],
    ["2027-04-04", "03:00", "10:00", 7],
    ["2026-10-03", "22:00", "06:00", 7],
    ["2026-10-04", "02:30", "10:00", 6.5],
    ["2026-10-03", "22:00", "02:30", 4.5],
    ["2026-10-03", "22:00", "03:00", 4],
  ];
  for (const [date, from, to, hours] of cases) {
    const one = shift(date, from, to, { unpaidBreakMinutes: 0 });
    assert.equal(realPaidMinutes(one, "NSW") / 60, hours, `${date} ${from} to ${to}`);
    assert.equal(realPaidMinutes(one, "QLD"), measureShift(from, to, 0).paidMinutes);
  }
  const partTimer = person({ employmentType: "partTime", standingShifts: { ...emptyStandingShifts(), "6": "T8" } });
  const offers = shiftTickOffers(input().store, partTimer, shift("2027-04-03", "22:00", "06:00", { unpaidBreakMinutes: 0 }), new Map([["T8", 480]]));
  assert.deepEqual(offers.extraHours, { agreedMinutes: 480, paidMinutes: 540 });
});

test("every shift, day and person adds up to the week, evening and night money included", () => {
  const FRIDAY = "2027-03-12";
  const late = restaurantPerson({ personAllowances: { ...NO_WAGE_EXTRAS.personAllowances, hasFirstAid: true, launders: true } });
  const guaranteed = restaurantPerson({ staffId: "P2", employmentType: "partTime", standingShifts: { ...emptyStandingShifts(), "2": "T4", "4": "T4" } });
  for (const store of [restaurantStore, hospitalityStore]) {
    const people = store === restaurantStore ? [late, guaranteed] : [hospitalityPerson({ personAllowances: { ...NO_WAGE_EXTRAS.personAllowances, hasFirstAid: true, launders: true } }), hospitalityPerson({ staffId: "P2", employmentType: "fullTime" })];
    const result = costRosterWeek(
      input({
        store,
        people,
        shifts: [shift(TUESDAY, "18:00", "02:00"), shift(FRIDAY, "19:00", "23:30"), shift("2027-03-14", "20:00", "04:00"), shift(TUESDAY, "09:00", "13:00", { staffId: "P2" })],
      }),
    );
    for (const entry of result.people) {
      assert.ok(entry.status === "costed");
      const shifts = [...result.shifts].filter(([key]) => key.endsWith(`|${entry.staffId}`)).map(([, cost]) => cost.totalCents + cost.addedCents);
      assert.equal(shifts.reduce((sum, cents) => sum + cents, 0) + entry.weekOnlyCents, entry.totalCents);
      assert.ok(entry.weekOnlyCents >= 0);
    }
    const weekOnly = result.people.reduce((sum, entry) => sum + (entry.status === "costed" ? entry.weekOnlyCents : 0), 0);
    assert.equal([...result.dayCents.values()].reduce((sum, cents) => sum + cents, 0) + weekOnly, result.weekCents);
    // Tuesday night's evening money, and its night money from after midnight, both belong to Tuesday
    const tuesday = result.shifts.get(shiftKey(TUESDAY, "P1"))!;
    const dated = costed(result).result.allowances.filter((line) => (line.shiftDate ?? line.date) === TUESDAY);
    assert.ok(dated.some((line) => line.date === "2027-03-10"), "night money after midnight");
    assert.equal(tuesday.addedCents, dated.reduce((sum, line) => sum + line.cents, 0));
    assert.equal(result.dayCents.get("2027-03-10"), undefined, "nothing sits on a day with no shift");
  }
});

// A Fast Food part timer agreed to Monday, Tuesday, Wednesday, Friday and Sunday, 4 hours each. An extra Thursday makes
// their agreed Sunday a 6th day, paid as overtime.
const SIX_DAYS = ["2027-03-08", "2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12", "2027-03-14"];
const fiveAgreedDays = { ...emptyStandingShifts(), "1": "T4", "2": "T4", "3": "T4", "5": "T4", "7": "T4" };
const sixDayWeek = (sunday: Partial<RosterCostShift> = {}) =>
  costRosterWeek(
    input({
      people: [person({ employmentType: "partTime", standingShifts: fiveAgreedDays })],
      shifts: SIX_DAYS.map((date) => shift(date, "10:00", "14:00", date === "2027-03-14" ? sunday : {})),
    }),
  );

test("a part timer's agreed day paid as overtime is not added again as guaranteed hours", () => {
  const result = sixDayWeek();
  const entry = costed(result);
  assert.equal(result.shifts.get(shiftKey("2027-03-14", "P1"))?.overtimeHours, 4);
  assert.equal(entry.result.guaranteedHoursShortfall, null);
  assert.equal(entry.totalCents, entry.result.grandTotalCents);
  assert.ok(!result.notices.some((notice) => notice.kind === "guaranteedHoursShortfall"));
});

test("a part timer sick on an agreed day that would have been overtime is still paid leave for it", () => {
  const sick = sixDayWeek({ absence: { reason: "sick", paidLeave: true } });
  const leave = sick.absences.get(shiftKey("2027-03-14", "P1"));
  assert.equal(leave?.leaveHours, 4);
  assert.equal(leave?.leaveCents, 4 * 2781);
  assert.equal(costed(sick).result.guaranteedHoursShortfall, null);
  // Unpaid leave costs nothing, and the hours don't come back as guaranteed hours
  const unpaid = sixDayWeek({ absence: { reason: "sick", paidLeave: false } });
  assert.equal(sick.weekCents - unpaid.weekCents, 4 * 2781);
  assert.equal(costed(unpaid).result.guaranteedHoursShortfall, null);
});

test("a Restaurant part timer's rostered day off and time past the roster don't fill their guaranteed hours", () => {
  const standing = { ...emptyStandingShifts(), "2": "T4", "4": "T4" };
  const partTimer = restaurantPerson({ employmentType: "partTime", standingShifts: standing });
  const stayedBack = shift(TUESDAY, "09:00", "15:00", { rosteredStartTime: "09:00", rosteredEndTime: "13:00" });
  const late = costed(costRosterWeek(input({ store: restaurantStore, people: [partTimer], shifts: [stayedBack] })));
  assert.equal(late.result.overtimeHoursTotal, 2);
  assert.equal(late.result.guaranteedHoursShortfall?.hours, 4);
  const direct = (rosteredDayOff: boolean) => costWeek({
    awardCode: "MA000119", classificationId: "L2", payPeriodStart: WEEK, dateOfBirth: "1990-05-05", startDate: "2020-01-01",
    employmentType: "partTime", jurisdiction: "NSW", includeRegions: new Set(), contractedWeeklyHours: 8,
    shifts: [{ shiftDate: TUESDAY, startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 0, rosteredDayOff }],
  });
  assert.equal(direct(false).guaranteedHoursShortfall, null);
  assert.equal(direct(true).guaranteedHoursShortfall?.hours, 8);
});

test("sick leave never includes overtime past the guaranteed hours", () => {
  const dates = (count: number) => Array.from({ length: count }, (_, index) => addDays(WEEK, index));
  const sickOn = (date: string) => (date === "2027-03-12" || date === "2027-03-13" ? { absence: { reason: "sick" as const, paidLeave: true } } : {});
  const templates = new Map([["T8", 480], ["T6", 360]]);
  const leaveHours = (result: ReturnType<typeof costRosterWeek>, date: string) => result.absences.get(shiftKey(date, "P1"))?.leaveHours;
  for (const [store, base] of [[restaurantStore, restaurantPerson], [hospitalityStore, hospitalityPerson]] as const) {
    // Guaranteed 16 hours, rostered five 9 hour days: Friday has 2 ordinary hours before the 38
    const partTimer = base({ employmentType: "partTime", standingShifts: { ...emptyStandingShifts(), "1": "T8", "3": "T8" } });
    const nines = costRosterWeek(input({ store, people: [partTimer], templatePaidMinutes: templates, shifts: dates(5).map((date) => shift(date, "08:00", "17:00", sickOn(date))) }));
    assert.equal(leaveHours(nines, "2027-03-12"), 2);
  }
  // Retail: 5 agreed 6 hour days, each made 9 hours in writing. A part timer has no ordinary hours past 38.
  const retail = person({ employmentType: "partTime", classification: { awardCode: "MA000004", levelId: "L1" }, standingShifts: { ...emptyStandingShifts(), "1": "T6", "2": "T6", "3": "T6", "4": "T6", "5": "T6" } });
  const extended = costRosterWeek(input({ store: retailStore, people: [retail], templatePaidMinutes: templates, shifts: dates(5).map((date) => shift(date, "08:00", "17:00", { extraHoursAgreed: true, ...sickOn(date) })) }));
  assert.equal(leaveHours(extended, "2027-03-12"), 2);
});

test("a Fast Food part timer who starts early and leaves early is still owed the hour they missed", () => {
  const partTimer = person({ employmentType: "partTime", standingShifts: { ...emptyStandingShifts(), "2": "T4" } });
  const early = shift(TUESDAY, "08:00", "12:00", { rosteredStartTime: "09:00", rosteredEndTime: "13:00" });
  const entry = costed(costRosterWeek(input({ people: [partTimer], shifts: [early] })));
  assert.equal(entry.result.overtimeHoursTotal, 1);
  assert.equal(entry.result.guaranteedHoursShortfall?.hours, 1);
});

test("a short shift topped up on a day never agreed doesn't make up for an agreed day", () => {
  const partTimer = (awardCode: "MA000003" | "MA000004") =>
    person({ employmentType: "partTime", classification: { awardCode, levelId: "L1" }, standingShifts: { ...emptyStandingShifts(), "1": "T4", "2": "T4" } });
  for (const store of [input().store, retailStore]) {
    const shifts = [shift(WEEK, "10:00", "14:00"), shift("2027-03-10", "10:00", "11:00")];
    const entry = costed(costRosterWeek(input({ store, people: [partTimer(store.awardCode as "MA000003")], shifts })));
    assert.equal(entry.result.minimumEngagementHoursTotal, 2);
    assert.equal(entry.result.guaranteedHoursShortfall?.hours, 4);
  }
});

test("the note about hours not rostered tells a full timer that overtime doesn't count", () => {
  const fullTimer = person({ employmentType: "fullTime" });
  const sixDays = costRosterWeek(input({ people: [fullTimer], shifts: SIX_DAYS.map((date) => shift(date, "10:00", "16:00")) }));
  const note = sixDays.notices.find((notice) => notice.kind === "guaranteedHoursShortfall")?.text ?? "";
  assert.match(note, /^Rostered for 30 of their 38 ordinary hours \(overtime doesn't count towards them\)\. The other 8 hours are still paid/);
});

test("a day with two short clock ins never fills more than its own agreed hours", () => {
  // Tuesday's 4 agreed hours are not worked, so they are always owed
  const MONDAY = WEEK, SUNDAY = "2027-03-14";
  const weekFor = (awardCode: "MA000003" | "MA000004", day: "1" | "7", shifts: RosterCostShift[]) =>
    costed(costRosterWeek(input({
      store: awardCode === "MA000004" ? retailStore : input().store,
      people: [person({ employmentType: "partTime", classification: { awardCode, levelId: "L1" }, standingShifts: { ...emptyStandingShifts(), "2": "T4", [day]: "T4" } })],
      shifts,
    }))).result.guaranteedHoursShortfall?.hours;
  const twice = (date: string) => [
    shift(date, "10:00", "11:00", { rosteredStartTime: "10:00", rosteredEndTime: "14:00" }),
    shift(date, "13:00", "14:00", { rosteredStartTime: "10:00", rosteredEndTime: "14:00" }),
  ];
  assert.equal(weekFor("MA000003", "7", twice(SUNDAY)), 4);
  assert.equal(weekFor("MA000003", "1", twice(MONDAY)), 4);
  assert.equal(weekFor("MA000004", "1", twice(MONDAY)), 4);
  // Retail: Monday worked as agreed, and 2 hours agreed in writing before Sunday's span, topped up to 3
  const early = [shift(MONDAY, "10:00", "14:00"), shift(SUNDAY, "07:00", "09:00", { extraHoursAgreed: true })];
  assert.equal(weekFor("MA000004", "1", early), 4);
});

test("a full timer's topped up day off still counts as it always did", () => {
  const result = costWeek({
    awardCode: "MA000119", classificationId: "L2", payPeriodStart: WEEK, dateOfBirth: "1990-05-05", startDate: "2020-01-01",
    employmentType: "fullTime", jurisdiction: "NSW", includeRegions: new Set(),
    shifts: [
      { shiftDate: WEEK, startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 0 },
      { shiftDate: TUESDAY, startTime: "09:00", endTime: "10:00", unpaidBreakMinutes: 0, rosteredDayOff: true },
    ],
  });
  assert.equal(result.guaranteedHoursShortfall?.hours, 27);
});

test("a day off left over from an earlier award changes nothing for a Retail part timer", () => {
  const week = (rosteredDayOff: boolean) => costWeek({
    awardCode: "MA000004", classificationId: "L1", payPeriodStart: WEEK, dateOfBirth: "1990-05-05", startDate: "2020-01-01",
    employmentType: "partTime", jurisdiction: "NSW", includeRegions: new Set(), contractedWeeklyHours: 4,
    shifts: [{ shiftDate: WEEK, startTime: "10:00", endTime: "11:00", unpaidBreakMinutes: 0, agreedShiftHours: 4, rosteredDayOff }],
  });
  assert.equal(week(true).guaranteedHoursShortfall?.hours, 1);
  assert.deepEqual(week(true).guaranteedHoursShortfall, week(false).guaranteedHoursShortfall);
});

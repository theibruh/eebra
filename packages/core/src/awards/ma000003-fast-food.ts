// Fast Food Industry Award 2020 [MA000003]
// Checked against the Fair Work Commission consolidated award PDF, which incorporates
// all amendments up to and including 1 December 2026 (PR813654), and the pay guide
// published 2 November 2026. Clause numbers refer to that award.

import type { AwardData } from "./award-types.ts";

const MON_TO_FRI = ["1", "2", "3", "4", "5"] as const;

export const FAST_FOOD_AWARD: AwardData = {
  code: "MA000003",
  name: "Fast Food Industry Award 2020",
  source: {
    awardTextUrl: "https://awards.fairwork.gov.au/MA000003.html",
    awardPdfUrl: "https://www.fwc.gov.au/documents/modern_awards/pdf/ma000003.pdf",
    payGuideUrl: "https://calculate.fairwork.gov.au/Download/AwardSummary?awardCode=ma000003&fileType=pdf",
    amendmentsUpTo: "2026-12-01",
    latestVariation: "PR813654",
    payGuidePublished: "2026-11-02",
  },

  // Clause 12.4. Level 3 has two rates, split by how many people the employee is in charge of.
  classifications: [
    {
      id: "L1",
      label: "Fast food employee level 1",
      description: "Takes orders, prepares, cooks, sells, serves or delivers food and drinks, including incidental cleaning",
      juniorRatesApply: true,
    },
    {
      id: "L2",
      label: "Fast food employee level 2",
      description: "Supervises level 1 staff day to day, trains new staff, or uses trade skills",
      juniorRatesApply: true,
    },
    {
      id: "L3_upTo1",
      label: "Fast food employee level 3, in charge of 1 or no people",
      description: "Appointed to be in charge of a shop, food outlet or delivery outlet",
      juniorRatesApply: true,
    },
    {
      id: "L3_2plus",
      label: "Fast food employee level 3, in charge of 2 or more people",
      description: "Appointed to be in charge of a shop, food outlet or delivery outlet",
      juniorRatesApply: true,
    },
  ],

  // Level 2 is the standard rate
  standardRateClassificationId: "L2",

  // Clause 15.1, Table 3. Last varied 1 July 2026; the 1 December 2026 change touched junior rates only.
  baseRates: [
    {
      effectiveFrom: "2026-07-01",
      variation: "PR799284",
      value: {
        nextReviewDate: "2027-07-01",
        classifications: [
          { classificationId: "L1", weeklyCents: 105680, hourlyCents: 2781 },
          { classificationId: "L2", weeklyCents: 111910, hourlyCents: 2945 },
          { classificationId: "L3_upTo1", weeklyCents: 113640, hourlyCents: 2991 },
          { classificationId: "L3_2plus", weeklyCents: 115040, hourlyCents: 3027 },
        ],
      },
    },
  ],

  casualLoading: { percent: 25, ref: { clause: "11.2(b)" } },

  // Clause 15.2, Table 4. Applies to every level.
  junior: {
    ref: { clause: "15.2", variation: "PR813654" },
    adultAge: 21,
    rounding: "weekly",
    weeklyRoundToCents: 1,
    adultRateWhen: { servesAlcohol: false, tradeQualified: false },
    phases: [
      {
        effectiveFrom: "2026-12-01",
        variation: "PR813654",
        value: [
          { age: "under16", service: "any", percent: 40 },
          { age: 16, service: "any", percent: 50 },
          { age: 17, service: "any", percent: 60 },
          { age: 18, service: "sixMonthsOrLess", percent: 70 },
          { age: 18, service: "moreThanSixMonths", percent: 75 },
          { age: 19, service: "sixMonthsOrLess", percent: 80 },
          { age: 19, service: "moreThanSixMonths", percent: 85 },
          { age: 20, service: "sixMonthsOrLess", percent: 90 },
          { age: 20, service: "moreThanSixMonths", percent: 95 },
        ],
      },
      {
        effectiveFrom: "2027-07-01",
        variation: "PR813654",
        value: [
          { age: "under16", service: "any", percent: 40 },
          { age: 16, service: "any", percent: 50 },
          { age: 17, service: "any", percent: 60 },
          { age: 18, service: "sixMonthsOrLess", percent: 70 },
          { age: 18, service: "moreThanSixMonths", percent: 80 },
          { age: 19, service: "sixMonthsOrLess", percent: 80 },
          { age: 19, service: "moreThanSixMonths", percent: 90 },
          { age: 20, service: "sixMonthsOrLess", percent: 90 },
          { age: 20, service: "moreThanSixMonths", percent: 100 },
        ],
      },
      {
        effectiveFrom: "2027-12-01",
        variation: "PR813654",
        value: [
          { age: "under16", service: "any", percent: 40 },
          { age: 16, service: "any", percent: 50 },
          { age: 17, service: "any", percent: 60 },
          { age: 18, service: "sixMonthsOrLess", percent: 70 },
          { age: 18, service: "moreThanSixMonths", percent: 85 },
          { age: 19, service: "sixMonthsOrLess", percent: 80 },
          { age: 19, service: "moreThanSixMonths", percent: 95 },
          { age: 20, service: "sixMonthsOrLess", percent: 90 },
          { age: 20, service: "moreThanSixMonths", percent: 100 },
        ],
      },
      {
        effectiveFrom: "2028-07-01",
        variation: "PR813654",
        value: [
          { age: "under16", service: "any", percent: 40 },
          { age: 16, service: "any", percent: 50 },
          { age: 17, service: "any", percent: 60 },
          { age: 18, service: "sixMonthsOrLess", percent: 70 },
          { age: 18, service: "moreThanSixMonths", percent: 90 },
          { age: 19, service: "sixMonthsOrLess", percent: 80 },
          { age: 19, service: "moreThanSixMonths", percent: 100 },
          { age: 20, service: "sixMonthsOrLess", percent: 90 },
          { age: 20, service: "moreThanSixMonths", percent: 100 },
        ],
      },
      {
        effectiveFrom: "2028-12-01",
        variation: "PR813654",
        value: [
          { age: "under16", service: "any", percent: 40 },
          { age: 16, service: "any", percent: 50 },
          { age: 17, service: "any", percent: 60 },
          { age: 18, service: "sixMonthsOrLess", percent: 70 },
          { age: 18, service: "moreThanSixMonths", percent: 95 },
          { age: 19, service: "sixMonthsOrLess", percent: 80 },
          { age: 19, service: "moreThanSixMonths", percent: 100 },
          { age: 20, service: "sixMonthsOrLess", percent: 90 },
          { age: 20, service: "moreThanSixMonths", percent: 100 },
        ],
      },
      {
        effectiveFrom: "2029-07-01",
        variation: "PR813654",
        value: [
          { age: "under16", service: "any", percent: 40 },
          { age: 16, service: "any", percent: 50 },
          { age: 17, service: "any", percent: 60 },
          { age: 18, service: "sixMonthsOrLess", percent: 70 },
          { age: 18, service: "moreThanSixMonths", percent: 100 },
          { age: 19, service: "sixMonthsOrLess", percent: 80 },
          { age: 19, service: "moreThanSixMonths", percent: 100 },
          { age: 20, service: "sixMonthsOrLess", percent: 90 },
          { age: 20, service: "moreThanSixMonths", percent: 100 },
        ],
      },
    ],
  },

  // This award has no apprentice rates. Trainees fall under the national training wage (clause 15.4).
  apprentices: null,

  // Clause 13
  ordinaryHours: {
    ref: { clause: "13" },
    fullTimeWeeklyHours: 38,
    maxDailyHours: 11,
    longDay: null,
    // Working past 5 days is overtime here (clause 20.2), not a rostering limit
    maxDaysPerWeek: null,
    maxConsecutiveDays: null,
    consecutiveDaysOff: null,
    maxRosterCycleWeeks: 4,
    continuousExceptBreaks: true,
  },

  // No span of ordinary hours in this award. Table 6 penalties cover times of day.
  spanOfHours: null,

  // Clause 21, Table 6. The late night bands are Monday to Friday only; weekends have their own all day rows.
  penalties: [
    {
      id: "weekdayLateEvening",
      label: "Monday to Friday 10:00pm to midnight",
      on: { kind: "weekdays", days: [...MON_TO_FRI] },
      from: "22:00",
      to: "24:00",
      permanentPercent: 110,
      casualPercent: 135,
      classificationIds: null,
      ref: { clause: "21" },
    },
    {
      id: "weekdayEarlyMorning",
      label: "Monday to Friday midnight to 6:00am",
      on: { kind: "weekdays", days: [...MON_TO_FRI] },
      from: "00:00",
      to: "06:00",
      permanentPercent: 115,
      casualPercent: 140,
      classificationIds: null,
      ref: { clause: "21" },
    },
    {
      id: "saturday",
      label: "Saturday",
      on: { kind: "weekdays", days: ["6"] },
      from: "00:00",
      to: "24:00",
      permanentPercent: 125,
      casualPercent: 150,
      classificationIds: null,
      ref: { clause: "21" },
    },
    {
      id: "sundayLevel1",
      label: "Sunday, level 1",
      on: { kind: "weekdays", days: ["7"] },
      from: "00:00",
      to: "24:00",
      permanentPercent: 125,
      casualPercent: 150,
      classificationIds: ["L1"],
      ref: { clause: "21" },
    },
    {
      id: "sundayLevel2And3",
      label: "Sunday, levels 2 and 3",
      on: { kind: "weekdays", days: ["7"] },
      from: "00:00",
      to: "24:00",
      permanentPercent: 150,
      casualPercent: 175,
      classificationIds: ["L2", "L3_upTo1", "L3_2plus"],
      ref: { clause: "21" },
    },
    {
      id: "publicHoliday",
      label: "Public holiday",
      on: { kind: "publicHoliday" },
      from: "00:00",
      to: "24:00",
      permanentPercent: 225,
      casualPercent: 250,
      classificationIds: null,
      ref: { clause: "21" },
    },
  ],

  // Clause 20
  overtime: {
    ref: { clause: "20" },
    triggers: {
      fullTime: {
        ref: { clause: "20.2" },
        triggers: [
          { kind: "pastWeeklyHours", hours: 38, averaged: "fourWeeks" },
          { kind: "pastDaysPerWeek", days: 5, sixDaysIfNextWeekAtMost: 4 },
          { kind: "pastDailyHours", dailyHours: 11, longDayHours: null, longDaysPerWeek: null },
          { kind: "beforeRosteredStart" },
          { kind: "afterRosteredFinish" },
          { kind: "workedThroughBreak" },
          { kind: "outsideOrdinaryHours" },
        ],
      },
      partTime: {
        ref: { clause: "20.3" },
        triggers: [
          { kind: "pastWeeklyHours", hours: 38, averaged: "fourWeeks" },
          { kind: "pastDaysPerWeek", days: 5, sixDaysIfNextWeekAtMost: 4 },
          { kind: "pastDailyHours", dailyHours: 11, longDayHours: null, longDaysPerWeek: null },
          { kind: "pastAgreedHours" },
          { kind: "beforeRosteredStart" },
          { kind: "afterRosteredFinish" },
          { kind: "outsideOrdinaryHours" },
        ],
      },
      casual: {
        ref: { clause: "20.4" },
        triggers: [
          { kind: "pastWeeklyHours", hours: 38, averaged: "rosterCycle" },
          { kind: "pastDailyHours", dailyHours: 11, longDayHours: null, longDaysPerWeek: null },
        ],
      },
    },
    // Clause 20.6(b): each Monday to Saturday day stands alone
    calculatedDaily: true,
    tiers: [
      { on: "mondayToSaturday", fromHour: 0, toHour: 2, permanentPercent: 150, casualPercent: 175 },
      { on: "mondayToSaturday", fromHour: 2, toHour: null, permanentPercent: 200, casualPercent: 225 },
      { on: "sunday", fromHour: 0, toHour: null, permanentPercent: 200, casualPercent: 225 },
      { on: "publicHoliday", fromHour: 0, toHour: null, permanentPercent: 250, casualPercent: 275 },
    ],
    sundayMinimum: { hours: 4, ref: { clause: "20.5" } },
  },

  minimumEngagement: {
    byType: {
      fullTime: null,
      partTime: { hours: 3, consecutive: true, ref: { clause: "10.2" } },
      casual: { hours: 3, consecutive: true, ref: { clause: "11.3" } },
    },
    schoolStudent: null,
  },

  // Clause 14.1 Table 2, and clause 14.5
  breaks: {
    ref: { clause: "14.1" },
    restBreakMinutes: 10,
    mealBreakMinMinutes: 30,
    mealBreakMaxMinutes: 60,
    bands: [
      { minHours: 0, minInclusive: true, maxHours: 4, maxInclusive: false, paidRestBreaks: 0, unpaidMealBreaks: 0, onlyIfMealBreaksGiven: null },
      { minHours: 4, minInclusive: true, maxHours: 5, maxInclusive: false, paidRestBreaks: 1, unpaidMealBreaks: 0, onlyIfMealBreaksGiven: null },
      { minHours: 5, minInclusive: true, maxHours: 9, maxInclusive: false, paidRestBreaks: 1, unpaidMealBreaks: 1, onlyIfMealBreaksGiven: null },
      { minHours: 9, minInclusive: true, maxHours: null, maxInclusive: false, paidRestBreaks: 1, unpaidMealBreaks: 2, onlyIfMealBreaksGiven: 2 },
      { minHours: 9, minInclusive: true, maxHours: null, maxInclusive: false, paidRestBreaks: 2, unpaidMealBreaks: 1, onlyIfMealBreaksGiven: 1 },
    ],
    noBreakInFirstOrLastHour: true,
    maxHoursWithoutMealBreak: 5,
    lateMealBreakPenalty: null,
  },

  // Not stated in this award. The engine warns on short gaps but adds no penalty.
  restBetweenShifts: null,

  // No shiftwork part in this award
  shiftwork: null,

  // Clause 17. Amounts last varied 1 July 2026.
  allowances: [
    {
      effectiveFrom: "2026-07-01",
      variation: "PR799284, PR799442",
      value: {
        allowances: [
          {
            id: "brokenHill",
            label: "Broken Hill",
            kind: "person",
            unit: "perWeek",
            amountCents: 4790,
            employmentTypes: null,
            countsForSuper: true,
            when: "Works within the County of Yancowinna, NSW, on top of all other pay",
            ref: { clause: "17.2" },
          },
          {
            id: "coldWork",
            label: "Cold work",
            kind: "shift",
            unit: "perHour",
            amountCents: 38,
            employmentTypes: null,
            countsForSuper: true,
            when: "Mainly working in cold chambers or stocking fridges and freezers that day",
            ref: { clause: "17.3(a)" },
          },
          {
            id: "coldWorkBelowZero",
            label: "Cold work below 0°C",
            kind: "shift",
            unit: "perHour",
            amountCents: 59,
            employmentTypes: null,
            countsForSuper: true,
            when: "On top of cold work, when the cold chamber is below 0°C",
            ref: { clause: "17.3(b)" },
          },
          {
            id: "overtimeMeal",
            label: "Overtime meal",
            kind: "shift",
            unit: "perEvent",
            amountCents: 1733,
            employmentTypes: null,
            countsForSuper: false,
            when: "Overtime of more than 1 hour after the usual finish, under 24 hours notice, and cannot get home for a meal (or a meal is supplied instead)",
            ref: { clause: "17.4(a)" },
          },
          {
            id: "overtimeMealExtra",
            label: "Overtime meal, second",
            kind: "shift",
            unit: "perEvent",
            amountCents: 1566,
            employmentTypes: null,
            countsForSuper: false,
            when: "That overtime runs past 4 hours",
            ref: { clause: "17.4(b)" },
          },
          {
            id: "specialClothing",
            label: "Special clothing",
            kind: "person",
            unit: "reimbursement",
            amountCents: null,
            employmentTypes: null,
            countsForSuper: false,
            when: "Cost of required clothing the employer does not supply",
            ref: { clause: "17.5(a)" },
          },
          {
            id: "laundryFullTime",
            label: "Laundry",
            kind: "person",
            unit: "perWeek",
            amountCents: 642,
            employmentTypes: ["fullTime"],
            countsForSuper: false,
            when: "Launders special clothing the employer requires",
            ref: { clause: "17.5(b)(i)" },
          },
          {
            id: "laundryPartTimeCasual",
            label: "Laundry",
            kind: "person",
            unit: "perShift",
            amountCents: 128,
            employmentTypes: ["partTime", "casual"],
            countsForSuper: false,
            when: "Launders special clothing the employer requires",
            ref: { clause: "17.5(b)(ii)" },
          },
          {
            id: "travelTime",
            label: "Travelling time",
            kind: "shift",
            unit: "perEvent",
            amountCents: null,
            employmentTypes: null,
            countsForSuper: false,
            when: "Extra travel time to another workplace, paid at the minimum hourly rate, or 150 percent on a Sunday or public holiday",
            ref: { clause: "17.6" },
          },
          {
            id: "travelFares",
            label: "Extra fares",
            kind: "shift",
            unit: "reimbursement",
            amountCents: null,
            employmentTypes: null,
            countsForSuper: false,
            when: "Extra fares to work at another place that day",
            ref: { clause: "17.6(a)(ii)" },
          },
          {
            id: "transport",
            label: "Late or early transport",
            kind: "shift",
            unit: "reimbursement",
            amountCents: null,
            employmentTypes: null,
            countsForSuper: false,
            when: "Starts or finishes after 10:00pm or before 7:00am, and has no other way to get there or home",
            ref: { clause: "17.7" },
          },
          {
            id: "motorVehicleDelivery",
            label: "Own car, delivery driver",
            kind: "shift",
            unit: "perKm",
            amountCents: 53,
            employmentTypes: null,
            countsForSuper: false,
            when: "Engaged mainly to deliver products to customers in their own car",
            ref: { clause: "17.8(a)" },
          },
          {
            id: "motorVehicle",
            label: "Own car",
            kind: "shift",
            unit: "perKm",
            amountCents: 100,
            employmentTypes: null,
            countsForSuper: false,
            when: "Asked to use their own car for work, in any other case",
            ref: { clause: "17.8(b)" },
          },
          {
            id: "excessTravel",
            label: "Excess travelling costs",
            kind: "shift",
            unit: "reimbursement",
            amountCents: null,
            employmentTypes: null,
            countsForSuper: false,
            when: "Moved to another branch or shop for up to 3 weeks",
            ref: { clause: "17.9" },
          },
          {
            id: "movingExpenses",
            label: "Moving expenses",
            kind: "person",
            unit: "reimbursement",
            amountCents: null,
            employmentTypes: null,
            countsForSuper: false,
            when: "Transferred to another township",
            ref: { clause: "17.10" },
          },
        ],
        overtimeMeal: {
          allowanceId: "overtimeMeal",
          extraAllowanceId: "overtimeMealExtra",
          overtimeMoreThanHours: 1,
          noticeLessThanHours: 24,
          extraWhenOvertimeMoreThanHours: 4,
          ref: { clause: "17.4" },
        },
      },
    },
  ],

  // Neither appears in this award
  higherDuties: null,
  recall: null,
  publicHolidaysRef: { clause: "27" },
};

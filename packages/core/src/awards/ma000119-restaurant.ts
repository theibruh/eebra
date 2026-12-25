// Restaurant Industry Award 2020 [MA000119]
// Checked against the consolidated award text (amendments up to 1 July 2026:
// PR799280, PR799399, PR799554) and the pay guide published 24 June 2026, by
// two agents each, 18 Dec 2026. See sources.md, "MA000119 Restaurant Industry
// Award", for every figure and the research answers behind each reading.
// Schedules AA and R expired 10 August 2022 and are left out on purpose.

import type { AwardData } from "./award-types.ts";

const MON_TO_FRI = ["1", "2", "3", "4", "5"] as const;

const JUNIOR_TABLE_4 = [
  { age: "under16", service: "any", percent: 50 },
  { age: 16, service: "any", percent: 50 },
  { age: 17, service: "any", percent: 60 },
  { age: 18, service: "any", percent: 70 },
  { age: 19, service: "any", percent: 85 },
  { age: 20, service: "any", percent: 100 },
] as const;

export const RESTAURANT_AWARD: AwardData = {
  code: "MA000119",
  name: "Restaurant Industry Award 2020",
  source: {
    awardTextUrl: "https://awards.fairwork.gov.au/MA000119.html",
    awardPdfUrl: "https://www.fwc.gov.au/documents/modern_awards/pdf/ma000119.pdf",
    payGuideUrl: "https://calculate.fairwork.gov.au/Download/AwardSummary?awardCode=ma000119&fileType=pdf",
    amendmentsUpTo: "2026-07-01",
    latestVariation: "PR799554",
    payGuidePublished: "2026-06-24",
  },

  // Clause 14, Schedule A, Table 3. One entry per level; the grades share it.
  classifications: [
    {
      id: "intro",
      label: "Introductory level",
      description: "New to the industry and not yet at level 1 skills, for up to 3 months (plus up to 3 more by agreement)",
      juniorRatesApply: true,
    },
    {
      id: "L1",
      label: "Level 1, food and beverage or kitchen attendant grade 1",
      description: "Collecting glasses, clearing and setting tables, cleaning, taking money; kitchen cleaning and pantry",
      juniorRatesApply: true,
    },
    {
      id: "L2",
      label: "Level 2, waiter or bar grade 2, cook grade 1, kitchen attendant grade 2, clerical, storeperson or door person grade 1",
      description: "Serving liquor, general waiting, snack bar, reservations; breakfasts and snacks; routine office or store work",
      juniorRatesApply: true,
    },
    {
      id: "L3",
      label: "Level 3, waiter or bar grade 3, cook grade 2, kitchen attendant grade 3, clerical or storeperson grade 2, handyperson",
      description: "Trained waiting and liquor service, helps train lower grades; trained cook; general office work",
      juniorRatesApply: true,
    },
    {
      id: "L4",
      label: "Level 4, cook grade 3 or waiter grade 4 (tradesperson), clerical or storeperson grade 3",
      description: "Commis chef or fine dining skilled service, trade qualified; senior office or store work",
      juniorRatesApply: true,
    },
    {
      id: "L5",
      label: "Level 5, food and beverage supervisor, cook grade 4 (tradesperson), clerical supervisor",
      description: "Supervises food and beverage or office staff; demi chef",
      juniorRatesApply: true,
    },
    {
      id: "L6",
      label: "Level 6, cook grade 5 (tradesperson)",
      description: "Chef de partie or equivalent",
      juniorRatesApply: true,
    },
  ],

  // Level 4 (cook grade 3, tradesperson) is the standard rate (clause 2)
  standardRateClassificationId: "L4",

  // Clause 18.1, Table 3
  baseRates: [
    {
      effectiveFrom: "2026-07-01",
      variation: "PR799399",
      value: {
        nextReviewDate: "2027-07-01",
        classifications: [
          { classificationId: "intro", weeklyCents: 97810, hourlyCents: 2574 },
          { classificationId: "L1", weeklyCents: 100490, hourlyCents: 2644 },
          { classificationId: "L2", weeklyCents: 102910, hourlyCents: 2708 },
          { classificationId: "L3", weeklyCents: 106290, hourlyCents: 2797 },
          { classificationId: "L4", weeklyCents: 111910, hourlyCents: 2945 },
          { classificationId: "L5", weeklyCents: 118940, hourlyCents: 3130 },
          { classificationId: "L6", weeklyCents: 122110, hourlyCents: 3213 },
        ],
      },
    },
  ],

  casualLoading: { percent: 25, ref: { clause: "11.1" } },

  // Clause 18.2, Table 4. Every level (18.2(a) has no level limit). Under 17
  // is one band, so under 16 and 16 are both 50 percent. The junior weekly
  // rate is rounded to the nearest 10 cents (18.2(b), (c)); the pay guide's
  // hourly figure is that weekly rate over 38 (all 96 cells checked).
  junior: {
    ref: { clause: "18.2", variation: "ppc 31 Dec 2023" },
    adultAge: 21,
    rounding: "weekly",
    weeklyRoundToCents: 10,
    // 13.5 liquor service employees, any junior who sells, serves or delivers
    // alcohol ([2018] FWCFB 7263); trade qualified juniors (pay guide note)
    adultRateWhen: { servesAlcohol: true, tradeQualified: true },
    phases: [
      { effectiveFrom: "2023-12-31", variation: "ppc 31 Dec 2023", value: [...JUNIOR_TABLE_4] },
    ],
  },

  // Clauses 18.3 to 18.5: cooking trade only. Percent of the standard weekly
  // rate. Competency stages (Table 6) use the same percentages.
  apprentices: {
    standardClassificationId: "L4",
    schemes: [
      {
        id: "cookingFourYear",
        label: "Cooking apprenticeship, 4 years",
        lengthYears: 4,
        started: "from2014",
        completedYear12: null,
        percentByYear: [55, 65, 80, 95],
        ref: { clause: "18.3", variation: "PR799399" },
      },
    ],
    adult: {
      ref: { clause: "18.5" },
      firstYearMinPercentOfStandard: 80,
      laterYearsMinIsLowestAdultRate: true,
      keepsPriorRateAfterMonths: { fullTime: 6, partTime: 12, casual: 12 },
    },
  },

  // Clauses 9, 10, 11 and 15
  ordinaryHours: {
    ref: { clause: "15.1" },
    fullTimeWeeklyHours: 38,
    maxDailyHours: 11.5,
    longDay: null,
    maxDaysPerWeek: null,
    maxConsecutiveDays: null,
    consecutiveDaysOff: null,
    maxRosterCycleWeeks: 4,
    // Split shifts are allowed (15.1(g)), so a second block is not overtime
    continuousExceptBreaks: false,
    maxSpread: { hours: 12, employmentTypes: ["fullTime", "partTime"], ref: { clause: "15.1(g), 23.1(a), 10.13(b)(ii)" } },
  },

  // No span of ordinary hours ([2018] FWCFB 2559 [14])
  spanOfHours: null,

  // Clause 24.2, Table 8. A casual's Sunday rate depends on their level.
  // Weekday late night time is ordinary plus a flat amount (flatTimeAmounts).
  penalties: [
    {
      id: "saturday",
      label: "Saturday",
      on: { kind: "weekdays", days: ["6"] },
      from: "00:00",
      to: "24:00",
      permanentPercent: 125,
      casualPercent: 150,
      classificationIds: null,
      ref: { clause: "24.2" },
    },
    {
      id: "sundayIntroToLevel2",
      label: "Sunday, introductory to level 2",
      on: { kind: "weekdays", days: ["7"] },
      from: "00:00",
      to: "24:00",
      permanentPercent: 150,
      casualPercent: 150,
      classificationIds: ["intro", "L1", "L2"],
      ref: { clause: "24.2(b)" },
    },
    {
      id: "sundayLevel3To6",
      label: "Sunday, levels 3 to 6",
      on: { kind: "weekdays", days: ["7"] },
      from: "00:00",
      to: "24:00",
      permanentPercent: 150,
      casualPercent: 175,
      classificationIds: ["L3", "L4", "L5", "L6"],
      ref: { clause: "24.2(c)" },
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
      ref: { clause: "24.2" },
    },
  ],

  flatTimeAmounts: [
    { allowanceId: "lateNight", days: [...MON_TO_FRI], from: "22:00", to: "24:00", ref: { clause: "24.2" } },
    { allowanceId: "earlyMorning", days: [...MON_TO_FRI], from: "00:00", to: "06:00", ref: { clause: "24.2" } },
  ],

  splitShift: { kind: "perWorkPeriod", minPeriodHours: 2, allowanceId: "splitShift", ref: { clause: "21.3" } },

  // Clause 23, 10.13 and 11.5. Part timers: hours rostered past the guaranteed
  // hours are ordinary (research Q4), so there is no agreed hours trigger;
  // time outside the roster is overtime once actual hours exist.
  overtime: {
    ref: { clause: "23" },
    triggers: {
      fullTime: {
        ref: { clause: "23.1(a)" },
        triggers: [
          { kind: "pastWeeklyHours", hours: 38, averaged: "fourWeeks" },
          { kind: "pastDailyHours", dailyHours: 11.5, longDayHours: null, longDaysPerWeek: null },
          { kind: "beforeRosteredStart" },
          { kind: "afterRosteredFinish" },
          { kind: "workedThroughBreak" },
        ],
      },
      partTime: {
        ref: { clause: "10.13(b)" },
        triggers: [
          { kind: "pastWeeklyHours", hours: 38, averaged: "rosterCycle" },
          { kind: "pastDailyHours", dailyHours: 11.5, longDayHours: null, longDaysPerWeek: null },
          { kind: "beforeRosteredStart" },
          { kind: "afterRosteredFinish" },
          { kind: "workedThroughBreak" },
        ],
      },
      casual: {
        ref: { clause: "11.5" },
        triggers: [
          { kind: "pastWeeklyHours", hours: 38, averaged: "fourWeeks" },
          { kind: "pastDailyHours", dailyHours: 12, longDayHours: null, longDaysPerWeek: null },
        ],
      },
    },
    // 23.3: each day's overtime stands alone
    calculatedDaily: true,
    // Table 7. Casual overtime has no casual loading (Schedule B.1.4). Public
    // holiday overtime is the holiday rate (research Q1).
    tiers: [
      { on: "mondayToSaturday", fromHour: 0, toHour: 2, permanentPercent: 150, casualPercent: 150 },
      { on: "mondayToSaturday", fromHour: 2, toHour: null, permanentPercent: 200, casualPercent: 200 },
      { on: "saturday", fromHour: 0, toHour: 2, permanentPercent: 175, casualPercent: 175 },
      { on: "saturday", fromHour: 2, toHour: null, permanentPercent: 200, casualPercent: 200 },
      { on: "sunday", fromHour: 0, toHour: null, permanentPercent: 200, casualPercent: 200 },
      { on: "publicHoliday", fromHour: 0, toHour: null, permanentPercent: 225, casualPercent: 250 },
    ],
    sundayMinimum: null,
    restAfterOvertime: { hours: 8, ref: { clause: "23.2(c)" } },
    // Table 7 prints 200% for full and part time only; casuals have no
    // rostered days off
    rosteredDayOff: { percent: 200, minimumHours: 4, employmentTypes: ["fullTime", "partTime"], ref: { clause: "23.1(d), (e)" } },
  },

  minimumEngagement: {
    byType: {
      fullTime: { hours: 6, consecutive: false, per: "day", ref: { clause: "15.1(a)" } },
      partTime: { hours: 3, consecutive: false, per: "day", ref: { clause: "10.7(b)" } },
      casual: { hours: 2, consecutive: true, per: "shift", ref: { clause: "11.3" } },
    },
    schoolStudent: null,
    publicHoliday: { byType: { fullTime: 4, partTime: 4, casual: 2 }, ref: { clause: "24.4" } },
  },

  // Clause 16, Table 2
  breaks: {
    ref: { clause: "16.2" },
    restBreakMinutes: 20,
    mealBreakMinMinutes: 30,
    mealBreakMaxMinutes: 60,
    bands: [
      { minHours: 0, minInclusive: true, maxHours: 5, maxInclusive: false, paidRestBreaks: 0, unpaidMealBreaks: 0, onlyIfMealBreaksGiven: null },
      { minHours: 5, minInclusive: true, maxHours: 10, maxInclusive: true, paidRestBreaks: 0, unpaidMealBreaks: 1, onlyIfMealBreaksGiven: null },
      { minHours: 10, minInclusive: false, maxHours: null, maxInclusive: false, paidRestBreaks: 2, unpaidMealBreaks: 1, onlyIfMealBreaksGiven: null },
    ],
    noBreakInFirstOrLastHour: false,
    maxHoursWithoutMealBreak: 6,
    lateMealBreakPenalty: {
      extraPercent: 50,
      afterHours: 6,
      afterHoursByAgreement: 6.5,
      fromRosteredTime: true,
      notBeforeHours: 1,
      onlyShiftsOverHours: null,
      ref: { clause: "16.5 and 16.6" },
    },
  },

  // 15.1(e) sets 10 hours between days but no payment for a breach
  restBetweenShifts: null,

  shiftwork: null,

  // Clause 21, Schedule C, ppc 1 July 2026
  allowances: [
    {
      effectiveFrom: "2026-07-01",
      variation: "PR799399, PR799554",
      value: {
        allowances: [
          {
            id: "lateNight",
            label: "Late night, 10pm to midnight",
            kind: "shift",
            unit: "perHourOrPart",
            amountCents: 295,
            employmentTypes: null,
            countsForSuper: true,
            when: "Ordinary hours Monday to Friday 10:00pm to midnight, per hour or part of an hour",
            ref: { clause: "24.2" },
          },
          {
            id: "earlyMorning",
            label: "Early morning, midnight to 6am",
            kind: "shift",
            unit: "perHourOrPart",
            amountCents: 442,
            employmentTypes: null,
            countsForSuper: true,
            when: "Ordinary hours Monday to Friday midnight to 6:00am, per hour or part of an hour",
            ref: { clause: "24.2" },
          },
          {
            id: "splitShift",
            label: "Split shift",
            kind: "shift",
            unit: "perEvent",
            amountCents: 560,
            employmentTypes: ["fullTime", "partTime"],
            countsForSuper: true,
            when: "A broken working day, for each separate work period of 2 hours or more",
            ref: { clause: "21.3" },
          },
          {
            id: "overtimeMeal",
            label: "Overtime meal",
            kind: "shift",
            unit: "perEvent",
            amountCents: 1742,
            employmentTypes: null,
            countsForSuper: false,
            when: "Overtime of more than 2 hours without notice on or before the day before (or a meal is supplied)",
            ref: { clause: "21.2" },
          },
          {
            id: "tools",
            label: "Own tools",
            kind: "person",
            unit: "perShift",
            amountCents: 203,
            weeklyCapCents: 994,
            employmentTypes: null,
            countsForSuper: false,
            when: "A cook or apprentice cook required to provide their own tools, per day up to a weekly maximum",
            ref: { clause: "21.4(a)" },
          },
          {
            id: "laundry",
            label: "Laundry",
            kind: "person",
            unit: "reimbursement",
            amountCents: null,
            employmentTypes: null,
            countsForSuper: false,
            when: "Launders special clothing: a weekly amount agreed with the employer, or the cost",
            ref: { clause: "21.5(c)" },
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
            ref: { clause: "21.5(b)" },
          },
          {
            id: "distantWork",
            label: "Distant work travel",
            kind: "shift",
            unit: "reimbursement",
            amountCents: null,
            employmentTypes: null,
            countsForSuper: false,
            when: "Working away from the usual workplace: travel time at the minimum hourly rate, and transport for 80 km or more",
            ref: { clause: "21.6" },
          },
        ],
        overtimeMeal: {
          allowanceId: "overtimeMeal",
          extraAllowanceId: null,
          overtimeMoreThanHours: 2,
          noticeLessThanHours: 24,
          extraWhenOvertimeMoreThanHours: null,
          ref: { clause: "21.2" },
        },
      },
    },
  ],

  // 18.8: 2 or more hours on a day pays the higher rate for the whole day
  higherDuties: { ref: { clause: "18.8" }, wholeShiftAfterHours: 2, inclusive: true },
  recall: null,
  publicHolidaysRef: { clause: "30" },
  christmasOnWeekend: { employmentTypes: ["fullTime", "partTime"], ref: { clause: "24.4(f), (g)" } },
};

// Hospitality Industry (General) Award 2020 [MA000009]
// Checked against the consolidated award text (wages PR799290, expense
// allowances PR799447, junior percentages PR767878) and the pay guide
// published 20 November 2026 (1 July 2026 rates), by two agents each, 18 Dec
// 2026. See sources.md, "MA000009 Hospitality Industry (General) Award".
//
// Pick list entries group the award's grades where the pay rules match.
// Junior office employees (clerical and front office) have their own junior
// table; tradesperson grades are trade qualified, so juniors in them get the
// adult rate. Not offered: hotel managers (salaried), loaded rate and
// annualised wage arrangements, airport catering supervisors, the waiting
// apprenticeship (6 month "midway" stages) and the 3 year competency scheme.

import type { AwardData } from "./award-types.ts";

const MON_TO_FRI = ["1", "2", "3", "4", "5"] as const;

export const HOSPITALITY_AWARD: AwardData = {
  code: "MA000009",
  name: "Hospitality Industry (General) Award 2020",
  source: {
    awardTextUrl: "https://awards.fairwork.gov.au/MA000009.html",
    awardPdfUrl: "https://www.fwc.gov.au/documents/modern_awards/pdf/ma000009.pdf",
    payGuideUrl: "https://calculate.fairwork.gov.au/Download/AwardSummary?awardCode=ma000009&fileType=pdf",
    amendmentsUpTo: "2026-07-01",
    latestVariation: "PR799290",
    payGuidePublished: "2026-11-20",
  },

  // Clause 14, 18, Schedule A, Tables 3 and 4
  classifications: [
    { id: "intro", label: "Introductory level", description: "New to the industry and not yet at level 1 skills, for up to 3 months (plus up to 3 more by agreement)", juniorRatesApply: true },
    { id: "introOffice", label: "Introductory level, clerical or front office", description: "New office or front desk starter; juniors use the office junior rates", juniorRatesApply: true, juniorTable: "office" },
    { id: "L1", label: "Level 1, food and beverage, guest service or kitchen attendant grade 1", description: "Collecting glasses, clearing tables, laundry and linen, kitchen cleaning and pantry", juniorRatesApply: true },
    { id: "L2", label: "Level 2, bar or waiting grade 2, cook grade 1, kitchen, guest service, leisure, gardener, storeperson or door person", description: "Serving liquor, general waiting, servicing rooms, breakfasts and snacks, receiving goods", juniorRatesApply: true },
    { id: "L2office", label: "Level 2, clerical or front office grade 1", description: "Routine office work, reception, reservations, cashier", juniorRatesApply: true, juniorTable: "office" },
    { id: "L3", label: "Level 3, bar or waiting grade 3, cook grade 2, kitchen, guest service, leisure, gardener, storeperson, timekeeper or handyperson", description: "Trained bar and waiting work, gaming terminals, trained cook, supervising lower grades", juniorRatesApply: true },
    { id: "L3office", label: "Level 3, clerical or front office grade 2", description: "Trained office or front desk work", juniorRatesApply: true, juniorTable: "office" },
    // 26.3(a): the fork-lift allowance ($0.44 an hour) is all purpose, so it
    // is added to the Level 3 rate before every penalty, overtime rate and
    // casual loading. Juniors get the adult rate (never understates).
    { id: "L3forkLift", label: "Level 3, fork-lift driver (allowance included)", description: "Licensed and engaged solely to drive a fork-lift", juniorRatesApply: false },
    { id: "L4", label: "Level 4, guest service grade 4, leisure attendant grade 3 or storeperson grade 3", description: "Senior guest services, planning leisure activities, running a stores area", juniorRatesApply: true },
    { id: "L4office", label: "Level 4, clerical or front office grade 3", description: "Senior office work, helps train front office staff", juniorRatesApply: true, juniorTable: "office" },
    { id: "L4trade", label: "Level 4, cook grade 3, waiter grade 4 or gardener grade 3 (tradesperson)", description: "Commis chef or fine dining service, trade qualified", juniorRatesApply: false },
    { id: "L5", label: "Level 5, food and beverage or guest service supervisor", description: "Supervises bar, waiting or housekeeping staff", juniorRatesApply: true },
    { id: "L5office", label: "Level 5, clerical or front office supervisor", description: "Supervises office or front office staff", juniorRatesApply: true, juniorTable: "office" },
    { id: "L5trade", label: "Level 5, cook grade 4 or gardener grade 4 (tradesperson)", description: "Demi chef or senior gardener, trade qualified", juniorRatesApply: false },
    { id: "L6", label: "Level 6, cook grade 5 (tradesperson)", description: "Chef de partie or equivalent", juniorRatesApply: false },
    { id: "casinoIntro", label: "Casino, introductory level", description: "New casino gaming starter", juniorRatesApply: true },
    { id: "casinoL1", label: "Casino level 1, electronic gaming grade 1", description: "Loyalty programs, explaining machines", juniorRatesApply: true },
    { id: "casinoL2", label: "Casino level 2, table gaming or equipment technician grade 1, electronic gaming or gaming finance, customer liaison", description: "Deals one major game, pay outs, count room work", juniorRatesApply: true },
    { id: "casinoL3", label: "Casino level 3, equipment technician or gaming finance grade 2, security officer grade 1", description: "Change booth, electronic equipment under supervision, casino security", juniorRatesApply: true },
    { id: "casinoL3A", label: "Casino level 3A, table gaming grade 2", description: "Deals 2 major games", juniorRatesApply: true },
    { id: "casinoL4", label: "Casino level 4, equipment technician or gaming finance grade 3, security officer grade 2", description: "Works without supervision, cash escort, cage functions", juniorRatesApply: true },
    { id: "casinoL5", label: "Casino level 5, table gaming grade 3, gaming finance grade 4", description: "Deals 3 major games, cage cashier", juniorRatesApply: true },
    { id: "casinoL6", label: "Casino level 6, table gaming grade 4, gaming finance grade 5, surveillance", description: "Table game inspection, senior cage cashier, surveillance operator", juniorRatesApply: true },
  ],

  // Level 4 (cook grade 3, tradesperson) is the standard rate (clause 2)
  standardRateClassificationId: "L4",

  // Clause 18.1 Table 3 and 18.3 Table 4
  baseRates: [
    {
      effectiveFrom: "2026-07-01",
      variation: "PR799290",
      value: {
        nextReviewDate: "2027-07-01",
        classifications: [
          { classificationId: "intro", weeklyCents: 97810, hourlyCents: 2574 },
          { classificationId: "introOffice", weeklyCents: 97810, hourlyCents: 2574 },
          { classificationId: "L1", weeklyCents: 100490, hourlyCents: 2644 },
          { classificationId: "L2", weeklyCents: 102910, hourlyCents: 2708 },
          { classificationId: "L2office", weeklyCents: 102910, hourlyCents: 2708 },
          { classificationId: "L3", weeklyCents: 106290, hourlyCents: 2797 },
          { classificationId: "L3office", weeklyCents: 106290, hourlyCents: 2797 },
          // $1,062.90 plus 38 x $0.44
          { classificationId: "L3forkLift", weeklyCents: 107962, hourlyCents: 2841 },
          { classificationId: "L4", weeklyCents: 111910, hourlyCents: 2945 },
          { classificationId: "L4office", weeklyCents: 111910, hourlyCents: 2945 },
          { classificationId: "L4trade", weeklyCents: 111910, hourlyCents: 2945 },
          { classificationId: "L5", weeklyCents: 118940, hourlyCents: 3130 },
          { classificationId: "L5office", weeklyCents: 118940, hourlyCents: 3130 },
          { classificationId: "L5trade", weeklyCents: 118940, hourlyCents: 3130 },
          { classificationId: "L6", weeklyCents: 122110, hourlyCents: 3213 },
          { classificationId: "casinoIntro", weeklyCents: 99300, hourlyCents: 2613 },
          { classificationId: "casinoL1", weeklyCents: 105020, hourlyCents: 2764 },
          { classificationId: "casinoL2", weeklyCents: 108410, hourlyCents: 2853 },
          { classificationId: "casinoL3", weeklyCents: 111910, hourlyCents: 2945 },
          { classificationId: "casinoL3A", weeklyCents: 117170, hourlyCents: 3083 },
          { classificationId: "casinoL4", weeklyCents: 118940, hourlyCents: 3130 },
          { classificationId: "casinoL5", weeklyCents: 122470, hourlyCents: 3223 },
          { classificationId: "casinoL6", weeklyCents: 126000, hourlyCents: 3316 },
        ],
      },
    },
  ],

  // 11.1, on the ordinary hourly rate (all purpose allowances included)
  casualLoading: { percent: 25, ref: { clause: "11.1" } },

  // 18.4. Table 5 for everyone except junior office employees (Table 6). The
  // pay guide rounds adult hourly x percent to the cent (191 cells checked).
  junior: {
    ref: { clause: "18.4", variation: "PR767878" },
    adultAge: 21,
    rounding: "hourly",
    weeklyRoundToCents: 1,
    adultRateWhen: { servesAlcohol: true, tradeQualified: true },
    phases: [
      {
        effectiveFrom: "2023-12-31",
        variation: "PR767878",
        value: [
          { age: "under16", service: "any", percent: 50 },
          { age: 16, service: "any", percent: 50 },
          { age: 17, service: "any", percent: 60 },
          { age: 18, service: "any", percent: 70 },
          { age: 19, service: "any", percent: 85 },
          { age: 20, service: "any", percent: 100 },
        ],
      },
    ],
    officePhases: [
      {
        effectiveFrom: "2023-12-31",
        variation: "PR767878",
        value: [
          { age: "under16", service: "any", percent: 45 },
          { age: 16, service: "any", percent: 55 },
          { age: 17, service: "any", percent: 65 },
          { age: 18, service: "any", percent: 75 },
          { age: 19, service: "any", percent: 90 },
          { age: 20, service: "any", percent: 100 },
        ],
      },
    ],
  },

  // Clause 19: cooking and other trades (Table 7). Percent of the standard
  // weekly rate. Competency stages (Table 8) use the same percentages.
  apprentices: {
    standardClassificationId: "L4",
    schemes: [
      {
        id: "tradeFourYear",
        label: "Cooking or other trade apprenticeship, 4 years",
        lengthYears: 4,
        started: "from2014",
        completedYear12: null,
        percentByYear: [55, 65, 80, 95],
        ref: { clause: "19.1(b)", variation: "PR799290" },
      },
      {
        // Table 10: 70% and 85% of the standard rate, then midway between
        // food and beverage attendant grade 2 (Level 2) and the standard
        // rate, then midway between that and the standard rate
        id: "waitingTwoYear",
        label: "Waiting apprenticeship, 2 years",
        lengthYears: 2,
        started: "from2014",
        completedYear12: null,
        percentByYear: [],
        sixMonthStages: [
          { kind: "percent", percent: 70 },
          { kind: "percent", percent: 85 },
          { kind: "midwayToStandard", from: { classificationId: "L2" } },
          { kind: "midwayToStandard", from: "previousStage" },
        ],
        ref: { clause: "19.2, Table 10", variation: "PR799290" },
      },
    ],
    adult: {
      ref: { clause: "19.5" },
      firstYearMinPercentOfStandard: 80,
      laterYearsMinIsLowestAdultRate: true,
      keepsPriorRateAfterMonths: { fullTime: 6, partTime: 12, casual: 12 },
    },
  },

  // Clause 15
  ordinaryHours: {
    ref: { clause: "15.1" },
    fullTimeWeeklyHours: 38,
    maxDailyHours: 11.5,
    longDay: null,
    maxDaysPerWeek: null,
    maxConsecutiveDays: null,
    consecutiveDaysOff: null,
    maxRosterCycleWeeks: 4,
    // Split shifts are allowed (15.1(c)(v), 15.2(e))
    continuousExceptBreaks: false,
    maxSpread: { hours: 12, employmentTypes: ["fullTime", "partTime"], ref: { clause: "15.1(c)(v), 15.2(e), 28.2(a), 10.13(b)(ii)" } },
  },

  // No span of ordinary hours
  spanOfHours: null,

  // Clause 29.2, Table 14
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
      ref: { clause: "29.2" },
    },
    {
      id: "sunday",
      label: "Sunday",
      on: { kind: "weekdays", days: ["7"] },
      from: "00:00",
      to: "24:00",
      permanentPercent: 150,
      casualPercent: 175,
      classificationIds: null,
      ref: { clause: "29.2" },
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
      ref: { clause: "29.2" },
    },
  ],

  flatTimeAmounts: [
    { allowanceId: "evening", days: [...MON_TO_FRI], from: "19:00", to: "24:00", ref: { clause: "29.2" } },
    { allowanceId: "night", days: [...MON_TO_FRI], from: "00:00", to: "07:00", ref: { clause: "29.2" } },
  ],

  splitShift: {
    kind: "perGap",
    bands: [
      { gapFromHours: 2, gapToHours: 3, allowanceId: "splitShiftShortGap" },
      { gapFromHours: 3, gapToHours: null, allowanceId: "splitShiftLongGap" },
    ],
    ref: { clause: "26.14" },
  },

  // Clause 28, 10.13 and 11.4
  overtime: {
    ref: { clause: "28" },
    triggers: {
      fullTime: {
        ref: { clause: "28.2(a)" },
        triggers: [
          { kind: "pastWeeklyHours", hours: 38, averaged: "fourWeeks" },
          // Default 7.6 hours (5 days of 7h36m) never understates; the staff
          // record can say the 38 hours are arranged in longer days
          { kind: "pastArrangedDailyHours", defaultHours: 7.6, maxHours: 11.5 },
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
        ref: { clause: "11.4" },
        triggers: [
          { kind: "pastWeeklyHours", hours: 38, averaged: "fourWeeks" },
          { kind: "pastDailyHours", dailyHours: 12, longDayHours: null, longDaysPerWeek: null },
        ],
      },
    },
    // 28.3: each day's overtime stands alone
    calculatedDaily: true,
    // Table 13 and Schedule B. Weekend overtime is 200 percent from the first
    // hour. Casual overtime has no casual loading except on a public holiday.
    tiers: [
      { on: "mondayToSaturday", fromHour: 0, toHour: 2, permanentPercent: 150, casualPercent: 150 },
      { on: "mondayToSaturday", fromHour: 2, toHour: null, permanentPercent: 200, casualPercent: 200 },
      { on: "saturday", fromHour: 0, toHour: null, permanentPercent: 200, casualPercent: 200 },
      { on: "sunday", fromHour: 0, toHour: null, permanentPercent: 200, casualPercent: 200 },
      { on: "publicHoliday", fromHour: 0, toHour: null, permanentPercent: 225, casualPercent: 250 },
    ],
    sundayMinimum: null,
    restAfterOvertime: null,
    // Rostered or accrued day off, full and part time
    rosteredDayOff: { percent: 200, minimumHours: 4, employmentTypes: ["fullTime", "partTime"], ref: { clause: "28.2(d) to (f)" } },
  },

  minimumEngagement: {
    byType: {
      fullTime: { hours: 6, consecutive: false, per: "day", ref: { clause: "15.1(c)(i)" } },
      partTime: { hours: 3, consecutive: false, per: "day", ref: { clause: "15.2(a)" } },
      casual: { hours: 2, consecutive: true, per: "shift", ref: { clause: "11.3" } },
    },
    schoolStudent: null,
    publicHoliday: { byType: { fullTime: 4, partTime: 4, casual: 2 }, ref: { clause: "29.4" } },
  },

  // Clause 16, Table 2
  breaks: {
    ref: { clause: "16.2" },
    restBreakMinutes: 20,
    mealBreakMinMinutes: 30,
    mealBreakMaxMinutes: 60,
    bands: [
      { minHours: 0, minInclusive: true, maxHours: 6, maxInclusive: true, paidRestBreaks: 0, unpaidMealBreaks: 0, onlyIfMealBreaksGiven: null },
      { minHours: 6, minInclusive: false, maxHours: 8, maxInclusive: true, paidRestBreaks: 0, unpaidMealBreaks: 1, onlyIfMealBreaksGiven: null },
      { minHours: 8, minInclusive: false, maxHours: 10, maxInclusive: true, paidRestBreaks: 1, unpaidMealBreaks: 1, onlyIfMealBreaksGiven: null },
      { minHours: 10, minInclusive: false, maxHours: null, maxInclusive: false, paidRestBreaks: 2, unpaidMealBreaks: 1, onlyIfMealBreaksGiven: null },
    ],
    noBreakInFirstOrLastHour: false,
    maxHoursWithoutMealBreak: 6,
    lateMealBreakPenalty: {
      extraPercent: 50,
      afterHours: 6,
      afterHoursByAgreement: null,
      fromRosteredTime: false,
      notBeforeHours: 2,
      onlyShiftsOverHours: 6,
      ref: { clause: "16.6" },
    },
  },

  // 15.5(e) sets 10 hours between days but no payment for a breach
  restBetweenShifts: null,

  shiftwork: null,

  // Clause 26, Schedule C, ppc 1 July 2026
  allowances: [
    {
      effectiveFrom: "2026-07-01",
      variation: "PR799290, PR799447",
      value: {
        allowances: [
          {
            id: "evening",
            label: "Evening, 7pm to midnight",
            kind: "shift",
            unit: "perHourOrPart",
            amountCents: 295,
            employmentTypes: null,
            countsForSuper: true,
            when: "Ordinary hours Monday to Friday 7:00pm to midnight, per hour or part of an hour",
            ref: { clause: "29.2" },
          },
          {
            id: "night",
            label: "Night, midnight to 7am",
            kind: "shift",
            unit: "perHourOrPart",
            amountCents: 442,
            employmentTypes: null,
            countsForSuper: true,
            when: "Ordinary hours Monday to Friday midnight to 7:00am, per hour or part of an hour",
            ref: { clause: "29.2" },
          },
          {
            id: "splitShiftShortGap",
            label: "Split shift, 2 to 3 hour gap",
            kind: "shift",
            unit: "perEvent",
            amountCents: 369,
            employmentTypes: ["fullTime", "partTime"],
            countsForSuper: true,
            when: "A day split into work periods with 2 to 3 hours between them",
            ref: { clause: "26.14(b)(i)" },
          },
          {
            id: "splitShiftLongGap",
            label: "Split shift, gap over 3 hours",
            kind: "shift",
            unit: "perEvent",
            amountCents: 560,
            employmentTypes: ["fullTime", "partTime"],
            countsForSuper: true,
            when: "A day split into work periods with more than 3 hours between them",
            ref: { clause: "26.14(b)(ii)" },
          },
          {
            id: "overtimeMeal",
            label: "Overtime meal",
            kind: "shift",
            unit: "perEvent",
            amountCents: 1742,
            employmentTypes: ["fullTime", "partTime"],
            countsForSuper: false,
            when: "Overtime of more than 2 hours without notice on or before the day before (or a meal is supplied)",
            ref: { clause: "26.4" },
          },
          {
            id: "firstAidFullTime",
            label: "First aid",
            kind: "person",
            unit: "perWeek",
            amountCents: 1343,
            employmentTypes: ["fullTime"],
            countsForSuper: true,
            when: "Holds a first aid qualification and is appointed to do first aid",
            ref: { clause: "26.12" },
          },
          {
            id: "firstAidPartTimeCasual",
            label: "First aid",
            kind: "person",
            unit: "perShift",
            amountCents: 269,
            weeklyCapCents: 1343,
            employmentTypes: ["partTime", "casual"],
            countsForSuper: true,
            when: "Holds a first aid qualification and is appointed to do first aid, per day up to a weekly maximum",
            ref: { clause: "26.12" },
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
            ref: { clause: "26.5(a)" },
          },
          {
            id: "laundry",
            label: "Laundry",
            kind: "person",
            unit: "reimbursement",
            amountCents: null,
            employmentTypes: null,
            countsForSuper: false,
            when: "Launders special clothing: an agreed weekly amount or the cost (catering and motel staff have set amounts)",
            ref: { clause: "26.6" },
          },
          {
            id: "laundryCateringFullTime",
            label: "Laundry",
            kind: "person",
            unit: "perWeek",
            amountCents: 616,
            employmentTypes: ["fullTime"],
            countsForSuper: false,
            when: "Catering employer, full time, launders their uniform",
            ref: { clause: "26.6(d)" },
          },
          {
            // Per uniform; costed as one uniform for each day worked
            id: "laundryCateringPartTimeCasual",
            label: "Laundry",
            kind: "person",
            unit: "perShift",
            amountCents: 210,
            perDay: true,
            employmentTypes: ["partTime", "casual"],
            countsForSuper: false,
            when: "Catering employer, part time or casual, per uniform laundered",
            ref: { clause: "26.6(d)" },
          },
          {
            // Per uniform; costed as one uniform for each day worked
            id: "laundryMotel",
            label: "Laundry",
            kind: "person",
            unit: "perShift",
            amountCents: 246,
            weeklyCapCents: 765,
            employmentTypes: null,
            countsForSuper: false,
            when: "Motel employee, per uniform laundered, up to a weekly maximum",
            ref: { clause: "26.6(e)" },
          },
          {
            id: "transport",
            label: "Late or early transport",
            kind: "shift",
            unit: "reimbursement",
            amountCents: null,
            employmentTypes: null,
            countsForSuper: false,
            when: "Finishes late or starts early when regular transport is not running",
            ref: { clause: "26.8" },
          },
          {
            id: "workingAway",
            label: "Working away fares",
            kind: "shift",
            unit: "reimbursement",
            amountCents: null,
            employmentTypes: ["fullTime", "partTime"],
            countsForSuper: false,
            when: "Required to work more than 80 km from the usual workplace",
            ref: { clause: "26.10" },
          },
        ],
        overtimeMeal: {
          allowanceId: "overtimeMeal",
          extraAllowanceId: null,
          overtimeMoreThanHours: 2,
          noticeLessThanHours: 24,
          extraWhenOvertimeMoreThanHours: null,
          ref: { clause: "26.4" },
        },
      },
    },
  ],

  // 22.1: 2 or more hours on a day pays the higher rate for the whole day.
  // The exclusion for food and beverage attendants grades 2 and 3 is not
  // modelled, since the pick list groups them with other grades.
  higherDuties: { ref: { clause: "22" }, wholeShiftAfterHours: 2, inclusive: true },
  recall: null,
  publicHolidaysRef: { clause: "35" },
  christmasOnWeekend: { employmentTypes: ["fullTime", "partTime"], ref: { clause: "29.4(f), (g)" } },
};

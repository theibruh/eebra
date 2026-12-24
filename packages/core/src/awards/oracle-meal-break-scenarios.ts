// Engine audit gate for the late or missed meal break extra (Restaurant and
// Hospitality 16.5 and 16.6, 24 Dec 2026). Each scenario was hand costed by two
// agents that never saw the engine code, from the award text and pay guides
// saved under eebra-research/push3b/src. `hand` holds their agreed figures in
// unrounded dollars. See "Late or missed meal breaks" in sources.md.
import type { MealBreaksInput, WeekCostInput, WeekShiftInput } from "./week-cost.ts";

export interface MealBreakScenario {
  id: string;
  text: string;
  input: WeekCostInput;
  hand: {
    // Pay without the extra, and without allowances and flat amounts
    wages: number;
    overtimeHours: number;
    allowances: number;
    extraMinutes: number;
    extraOvertimeMinutes: number;
    extra: number;
    super: number;
  };
}

const R = "MA000119" as const;
const H = "MA000009" as const;

const NONE: MealBreaksInput = { taken: [] };
const took = (...list: [string, number][]): MealBreaksInput => ({
  taken: list.map(([startTime, minutes]) => ({ startTime, minutes })),
});

function s(date: string, start: string, end: string, mealBreaks: MealBreaksInput, extra: Partial<WeekShiftInput> = {}): WeekShiftInput {
  return { shiftDate: date, startTime: start, endTime: end, mealBreaks, ...extra };
}

function w(partial: Partial<WeekCostInput> & Pick<WeekCostInput, "awardCode" | "employmentType" | "shifts">): WeekCostInput {
  return {
    classificationId: "L3",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    jurisdiction: "NSW",
    ...partial,
  };
}

const unpaid = { unpaidBreakMinutes: 30 };
const hand = (
  wages: number, overtimeHours: number, allowances: number, extraMinutes: number, extraOvertimeMinutes: number, extra: number, superDollars: number,
): MealBreakScenario["hand"] => ({ wages, overtimeHours, allowances, extraMinutes, extraOvertimeMinutes, extra, super: superDollars });

export const MEAL_BREAK_SCENARIOS: MealBreakScenario[] = [
  // ---------- MR: Restaurant, with one Fast Food and one Retail check ----------
  { id: "MR1", text: "Part time weekday, no break, no rostered time", input: w({ awardCode: R, employmentType: "partTime", shifts: [s("2026-12-16", "09:00", "17:00", NONE)] }), hand: hand(223.76, 0, 0, 120, 0, 27.97, 30.2076) },
  { id: "MR2", text: "Casual, break 7.5 hours in, no rostered time", input: w({ awardCode: R, employmentType: "casual", classificationId: "L2", shifts: [s("2026-12-15", "10:00", "19:00", took(["17:30", 30]), unpaid)] }), hand: hand(287.725, 0, 0, 90, 0, 20.31, 36.9642) },
  { id: "MR3", text: "Casual Saturday, rostered 14:00, given 15:20", input: w({ awardCode: R, employmentType: "casual", shifts: [s("2026-12-19", "10:00", "18:30", { ...took(["15:20", 30]), rosteredStartTime: "14:00" }, unpaid)] }), hand: hand(335.64, 0, 0, 80, 0, 18.646667, 42.5144) },
  { id: "MR4", text: "Casual Sunday, agreed within 6.5 hours, given at 16:15", input: w({ awardCode: R, employmentType: "casual", classificationId: "L2", shifts: [s("2026-12-20", "09:00", "17:00", { ...took(["16:15", 30]), agreedLaterBreak: true }, unpaid)] }), hand: hand(304.65, 0, 0, 45, 0, 10.155, 37.7766) },
  { id: "MR5", text: "Part time public holiday, rostered 14:00, missed", input: w({ awardCode: R, employmentType: "partTime", payPeriodStart: "2026-12-21", shifts: [s("2026-12-25", "10:00", "18:00", { taken: [], rosteredStartTime: "14:00" })] }), hand: hand(503.46, 0, 0, 240, 0, 55.94, 67.128) },
  { id: "MR6", text: "Full time 14 hour day, missed, running into overtime", input: w({ awardCode: R, employmentType: "fullTime", shifts: [s("2026-12-14", "07:00", "21:00", NONE)] }), hand: hand(433.535, 2.5, 0, 480, 150, 111.88, 47.8287) },
  { id: "MR7", text: "Casual aged 17, Friday night into Saturday, missed", input: w({ awardCode: R, employmentType: "casual", classificationId: "L2", dateOfBirth: "2009-03-01", shifts: [s("2026-12-18", "17:00", "01:00", NONE)] }), hand: hand(166.5625, 0, 5.9, 120, 0, 16.25, 22.6455) },
  { id: "MR8", text: "Casual exactly 6 hours, no rostered time", input: w({ awardCode: R, employmentType: "casual", shifts: [s("2026-12-17", "10:00", "16:00", NONE)] }), hand: hand(209.775, 0, 0, 0, 0, 0, 25.173) },
  { id: "MR9", text: "Casual, only a paid 25 minute break", input: w({ awardCode: R, employmentType: "casual", shifts: [s("2026-12-17", "10:00", "17:00", took(["14:00", 25]))] }), hand: hand(244.7375, 0, 0, 60, 0, 13.985, 31.0467) },
  { id: "MR10", text: "Part time, break given at its rostered time", input: w({ awardCode: R, employmentType: "partTime", shifts: [s("2026-12-17", "09:00", "17:00", { ...took(["13:00", 30]), rosteredStartTime: "13:00" }, unpaid)] }), hand: hand(209.775, 0, 0, 0, 0, 0, 25.173) },
  { id: "MR11", text: "Second year cooking apprentice Sunday, missed", input: w({ awardCode: R, employmentType: "fullTime", classificationId: "L4", dateOfBirth: "2008-03-01", apprentice: { schemeId: "cookingFourYear", year: 2, adultApprentice: false, keepsPriorRate: false }, shifts: [s("2026-12-20", "10:00", "18:00", NONE)] }), hand: hand(229.68, 0, 0, 120, 0, 19.14, 29.8584) },
  { id: "MR12", text: "Level 2 on Level 5 duties all shift, missed", input: w({ awardCode: R, employmentType: "partTime", classificationId: "L2", shifts: [s("2026-12-14", "09:00", "17:00", NONE, { higherDuties: { classificationId: "L5" } })] }), hand: hand(250.4, 0, 0, 120, 0, 31.3, 33.804) },
  { id: "MR13", text: "Offered at 13:00 and freely declined", input: w({ awardCode: R, employmentType: "partTime", shifts: [s("2026-12-14", "09:00", "17:00", { taken: [], rosteredStartTime: "13:00", offeredAndDeclined: true })] }), hand: hand(223.76, 0, 0, 0, 0, 0, 26.8512) },
  { id: "MR14", text: "Casual overnight as the clocks go forward, missed", input: w({ awardCode: R, employmentType: "casual", payPeriodStart: "2026-09-28", shifts: [s("2026-10-03", "22:00", "07:00", NONE)] }), hand: hand(377.595, 0, 0, 120, 0, 27.97, 48.6678) },
  { id: "MR15", text: "Full time split day 8 to 15 and 18 to 21, no breaks", input: w({ awardCode: R, employmentType: "fullTime", shifts: [s("2026-12-14", "08:00", "15:00", NONE), s("2026-12-14", "18:00", "21:00", NONE)] }), hand: hand(293.685, 1, 11.2, 60, 0, 13.985, 33.2298) },
  { id: "MR16", text: "Full time sent home after 4 hours, 13:00 break not given, topped up to 6 hours", input: w({ awardCode: R, employmentType: "fullTime", shifts: [s("2026-12-15", "10:00", "14:00", { taken: [], rosteredStartTime: "13:00" })] }), hand: hand(167.82, 0, 0, 60, 0, 13.985, 21.8166) },
  { id: "MR17", text: "Full time on a rostered day off, missed, all overtime", input: w({ awardCode: R, employmentType: "fullTime", shifts: [s("2026-12-19", "09:00", "17:00", NONE, { rosteredDayOff: true })] }), hand: hand(447.52, 8, 0, 120, 120, 27.97, 0) },
  { id: "MR18", text: "Casual, only a break 45 minutes in (too early to count)", input: w({ awardCode: R, employmentType: "casual", shifts: [s("2026-12-14", "09:00", "17:00", took(["09:45", 30]), unpaid)] }), hand: hand(262.21875, 0, 0, 120, 0, 27.97, 34.82265) },
  { id: "MR19", text: "Fast Food casual, no break: no extra in this award", input: w({ awardCode: "MA000003", employmentType: "casual", classificationId: "L1", shifts: [s("2026-12-14", "09:00", "17:00", NONE)] }), hand: hand(278.1, 0, 0, 0, 0, 0, 33.372) },
  { id: "MR20", text: "Retail casual, no break: no extra in this award", input: w({ awardCode: "MA000004", employmentType: "casual", classificationId: "L1", shifts: [s("2026-12-14", "09:00", "17:00", NONE)] }), hand: hand(278.1, 0, 0, 0, 0, 0, 33.372) },
  { id: "MR21", text: "Part time, break rostered and given 7 hours in, no agreement", input: w({ awardCode: R, employmentType: "partTime", shifts: [s("2026-12-16", "09:00", "18:00", { ...took(["16:00", 30]), rosteredStartTime: "16:00" }, unpaid)] }), hand: hand(237.745, 0, 0, 60, 0, 13.985, 30.2076) },

  // ---------- MH: Hospitality ----------
  { id: "MH1", text: "Part time weekday, missed", input: w({ awardCode: H, employmentType: "partTime", shifts: [s("2026-12-16", "09:00", "17:00", NONE)] }), hand: hand(223.76, 0, 0, 120, 0, 27.97, 30.2076) },
  { id: "MH2", text: "Casual, break 7.5 hours in", input: w({ awardCode: H, employmentType: "casual", classificationId: "L2", shifts: [s("2026-12-15", "08:00", "17:00", took(["15:30", 30]), unpaid)] }), hand: hand(287.725, 0, 0, 90, 0, 20.31, 36.9642) },
  { id: "MH3", text: "Part time Sunday, rostered 12:00, given 15:30: counts from 6 hours only", input: w({ awardCode: H, employmentType: "partTime", shifts: [s("2026-12-20", "09:00", "17:30", { ...took(["15:30", 30]), rosteredStartTime: "12:00" }, unpaid)] }), hand: hand(335.64, 0, 0, 30, 0, 6.9925, 41.1159) },
  { id: "MH4", text: "Casual public holiday, break an hour late", input: w({ awardCode: H, employmentType: "casual", payPeriodStart: "2026-12-21", shifts: [s("2026-12-25", "10:00", "18:30", took(["17:00", 30]), unpaid)] }), hand: hand(559.4, 0, 0, 60, 0, 13.985, 68.8062) },
  { id: "MH5", text: "Full time 7.6 hour day worked to 10 hours, missed", input: w({ awardCode: H, employmentType: "fullTime", shifts: [s("2026-12-14", "08:00", "18:00", NONE)] }), hand: hand(318.858, 2.4, 0, 240, 144, 55.94, 28.19376) },
  { id: "MH6", text: "Casual Friday night into Saturday, missed", input: w({ awardCode: H, employmentType: "casual", shifts: [s("2026-12-18", "19:00", "04:00", NONE)] }), hand: hand(342.6325, 0, 14.75, 180, 0, 41.955, 47.9205) },
  { id: "MH7", text: "NT Christmas Eve, into the 7pm public holiday, missed", input: w({ awardCode: H, employmentType: "partTime", jurisdiction: "NT", payPeriodStart: "2026-12-21", shifts: [s("2026-12-24", "14:00", "22:00", NONE)] }), hand: hand(328.6475, 0, 0, 120, 0, 27.97, 42.7941) },
  { id: "MH8", text: "Casual exactly 6 hours", input: w({ awardCode: H, employmentType: "casual", shifts: [s("2026-12-17", "10:00", "16:00", NONE)] }), hand: hand(209.775, 0, 0, 0, 0, 0, 25.173) },
  { id: "MH9", text: "Casual 6 hours 15, missed", input: w({ awardCode: H, employmentType: "casual", shifts: [s("2026-12-17", "10:00", "16:15", NONE)] }), hand: hand(218.515625, 0, 0, 15, 0, 3.49625, 26.641425) },
  { id: "MH10", text: "Fork-lift driver: the all purpose allowance is in the rate", input: w({ awardCode: H, employmentType: "partTime", classificationId: "L3forkLift", shifts: [s("2026-12-14", "09:00", "17:00", NONE)] }), hand: hand(227.28, 0, 0, 120, 0, 28.41, 30.6828) },
  { id: "MH11", text: "Casual aged 17 Saturday, missed", input: w({ awardCode: H, employmentType: "casual", classificationId: "L2", dateOfBirth: "2009-03-01", shifts: [s("2026-12-19", "10:00", "18:00", NONE)] }), hand: hand(195, 0, 0, 120, 0, 16.25, 25.35) },
  { id: "MH12", text: "Full time Sunday on a rostered day off, missed", input: w({ awardCode: H, employmentType: "fullTime", shifts: [s("2026-12-20", "09:00", "17:00", NONE, { rosteredDayOff: true })] }), hand: hand(447.52, 8, 0, 120, 120, 27.97, 0) },
  { id: "MH13", text: "Level 2 on Level 5 duties 16:00 to 17:00 only, missed", input: w({ awardCode: H, employmentType: "partTime", classificationId: "L2", shifts: [s("2026-12-14", "09:00", "17:00", NONE, { higherDuties: { classificationId: "L5", startTime: "16:00", endTime: "17:00" } })] }), hand: hand(220.86, 0, 0, 120, 0, 29.19, 30.006) },
  { id: "MH14", text: "Casual two blocks with 45 minutes between: the gap is the meal break", input: w({ awardCode: H, employmentType: "casual", shifts: [s("2026-12-14", "09:00", "12:30", NONE), s("2026-12-14", "13:15", "20:00", NONE)] }), hand: hand(358.365625, 0, 2.95, 0, 0, 0, 43.357875) },
  { id: "MH15", text: "Casual, only a break 1.5 hours in (too early to count)", input: w({ awardCode: H, employmentType: "casual", shifts: [s("2026-12-14", "09:00", "17:00", took(["10:30", 30]), unpaid)] }), hand: hand(262.21875, 0, 0, 120, 0, 27.97, 34.82265) },
  { id: "MH16", text: "Casual, break starts exactly 6 hours in", input: w({ awardCode: H, employmentType: "casual", shifts: [s("2026-12-14", "09:00", "17:00", took(["15:00", 30]), unpaid)] }), hand: hand(262.21875, 0, 0, 0, 0, 0, 31.46625) },
  { id: "MH17", text: "Offered and freely declined", input: w({ awardCode: H, employmentType: "casual", shifts: [s("2026-12-14", "09:00", "17:00", { taken: [], offeredAndDeclined: true })] }), hand: hand(279.7, 0, 0, 0, 0, 0, 33.564) },
  // The checkers split on the unpaid 15 minutes: 165 or 180 minutes of extra. The higher is locked.
  { id: "MH18", text: "Casual two blocks with 15 minutes between: too short to be the break", input: w({ awardCode: H, employmentType: "casual", shifts: [s("2026-12-14", "09:00", "15:00", NONE), s("2026-12-14", "15:15", "18:00", NONE)] }), hand: hand(305.921875, 0, 0, 180, 0, 41.955, 41.745225) },
  { id: "MH19", text: "Casual, paid 20 minutes at 12:00, meal break at 16:10", input: w({ awardCode: H, employmentType: "casual", shifts: [s("2026-12-14", "09:00", "17:00", took(["16:10", 30], ["12:00", 20]), unpaid)] }), hand: hand(262.21875, 0, 0, 70, 0, 16.31583333, 33.42415) },
];

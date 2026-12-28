// Engine audit gate for working through a planned unpaid break (26 Dec 2026). Each scenario was hand costed by two
// agents that never saw the engine code, from the award text and pay guides saved under eebra-research. `hand` holds
// their agreed figures in unrounded dollars. See "Working through an unpaid break" in sources.md.
import type { MealBreaksInput, WeekCostInput, WeekShiftInput } from "./week-cost.ts";

export interface WorkedBreakScenario {
  id: string;
  text: string;
  input: WeekCostInput;
  hand: { ordinaryHours: number; overtimeHours: number; wages: number; extra: number; super: number };
}

const RETAIL = "MA000004" as const;
const FAST = "MA000003" as const;
const REST = "MA000119" as const;
const HOSP = "MA000009" as const;
const WED = "2026-12-16";

// One worked shift: the roster's times and break, then what was really worked. breakAt and breakMinutes: the unpaid
// break they did take, if any.
function worked(
  date: string,
  roster: [string, string, number],
  actual: [string, string],
  taken: { at: string; minutes: number } | null = null,
  extra: Partial<WeekShiftInput> = {},
): WeekShiftInput {
  const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const left = roster[2] - (taken?.minutes ?? 0);
  const mealBreaks: MealBreaksInput = { taken: taken ? [{ startTime: taken.at, minutes: taken.minutes }] : [] };
  return {
    shiftDate: date,
    startTime: actual[0],
    endTime: actual[1],
    unpaidBreakMinutes: taken?.minutes ?? 0,
    rosteredStartTime: roster[0],
    rosteredEndTime: roster[1],
    mealBreaks,
    ...(left > 0 ? { workedBreak: { rosteredPaidHours: (minutesOf(roster[1]) - minutesOf(roster[0]) - roster[2]) / 60, hours: left / 60 } } : {}),
    ...extra,
  };
}

function week(awardCode: WeekCostInput["awardCode"], employmentType: WeekCostInput["employmentType"], shifts: WeekShiftInput[], more: Partial<WeekCostInput> = {}): WeekCostInput {
  return {
    awardCode,
    employmentType,
    shifts,
    classificationId: awardCode === RETAIL || awardCode === FAST ? "L1" : "L3",
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    jurisdiction: "NSW",
    ...more,
  };
}

const hand = (ordinaryHours: number, overtimeHours: number, wages: number, extra: number, superDollars: number) => ({ ordinaryHours, overtimeHours, wages, extra, super: superDollars });
const DAY: [string, string, number] = ["09:00", "17:00", 30];
const ALL: [string, string] = ["09:00", "17:00"];
// Retail and Fast Food part timers: the day's agreed hours
const agreed = (hours: number) => ({ agreedShiftHours: hours });

export const WORKED_BREAK_SCENARIOS: WorkedBreakScenario[] = [
  { id: "WR1", text: "Retail full time, no break taken", input: week(RETAIL, "fullTime", [worked(WED, DAY, ALL)]), hand: hand(7.5, 0.5, 229.4325, 0, 25.029) },
  { id: "WR2", text: "Retail part time, no break taken", input: week(RETAIL, "partTime", [worked(WED, DAY, ALL, null, agreed(7.5))], { contractedWeeklyHours: 7.5 }), hand: hand(7.5, 0.5, 229.4325, 0, 25.029) },
  { id: "WR3", text: "Retail casual, no break taken: normal hours", input: week(RETAIL, "casual", [worked(WED, DAY, ALL)]), hand: hand(8, 0, 278.1, 0, 33.372) },
  { id: "WR4", text: "Retail full time, no break and half an hour late: only the break is overtime", input: week(RETAIL, "fullTime", [worked(WED, DAY, ["09:00", "17:30"])]), hand: hand(8, 0.5, 243.3375, 0, 26.6976) },
  { id: "WR5", text: "Retail full time Sunday, 30 of 60 minutes taken", input: week(RETAIL, "fullTime", [worked("2026-12-20", ["10:00", "18:00", 60], ["10:00", "18:00"], { at: "13:00", minutes: 30 })]), hand: hand(7, 0.5, 319.815, 0, 35.0406) },
  { id: "WR6", text: "Retail full time to 9pm, an hour's break worked", input: week(RETAIL, "fullTime", [worked("2026-12-17", ["14:00", "21:00", 60], ["14:00", "21:00"])]), hand: hand(6, 1, 222.48, 0, 21.6918) },
  { id: "WR7", text: "Retail full time, half an hour late and no break: nothing past the roster", input: week(RETAIL, "fullTime", [worked(WED, DAY, ["09:30", "17:00"])]), hand: hand(7.5, 0, 208.575, 0, 25.029) },
  {
    id: "WR8",
    text: "Retail full time, a full 38 hour week with Friday's break worked",
    input: week(RETAIL, "fullTime", [
      ...["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"].map((date) => worked(date, ["09:00", "17:06", 30], ["09:00", "17:06"], { at: "13:00", minutes: 30 })),
      worked("2026-12-18", ["09:00", "17:06", 30], ["09:00", "17:06"]),
    ]),
    hand: hand(38, 0.5, 1077.6375, 0, 126.8136),
  },
  { id: "WR9", text: "Retail part time, the extra half hour agreed in writing", input: week(RETAIL, "partTime", [worked(WED, DAY, ALL, null, agreed(8))], { contractedWeeklyHours: 8 }), hand: hand(8, 0, 222.48, 0, 26.6976) },
  { id: "WF1", text: "Fast Food full time, no break taken", input: week(FAST, "fullTime", [worked("2026-12-15", DAY, ALL)]), hand: hand(7.5, 0.5, 229.4325, 0, 25.029) },
  { id: "WF2", text: "Fast Food full time, early, late and no break: nothing counted twice", input: week(FAST, "fullTime", [worked("2026-12-15", DAY, ["08:45", "17:30"])]), hand: hand(7.5, 1.25, 260.71875, 0, 25.029) },
  { id: "WF3", text: "Fast Food part time Saturday, 10 of 30 minutes taken", input: week(FAST, "partTime", [worked("2026-12-19", DAY, ALL, { at: "13:00", minutes: 10 }, agreed(7.5))], { contractedWeeklyHours: 7.5 }), hand: hand(7.5, 1 / 3, 274.62375, 0, 31.28625) },
  { id: "WF4", text: "Fast Food casual, no break taken: normal hours", input: week(FAST, "casual", [worked("2026-12-15", DAY, ALL)]), hand: hand(8, 0, 278.1, 0, 33.372) },
  { id: "WS1", text: "Restaurant full time, no break taken", input: week(REST, "fullTime", [worked(WED, DAY, ALL)]), hand: hand(7.5, 0.5, 230.7525, 27.97, 27.6903) },
  { id: "WS2", text: "Restaurant part time, no break taken", input: week(REST, "partTime", [worked(WED, DAY, ALL)]), hand: hand(7.5, 0.5, 230.7525, 27.97, 27.6903) },
  { id: "WS3", text: "Restaurant casual, no break taken: normal hours and the 50%", input: week(REST, "casual", [worked(WED, DAY, ALL)]), hand: hand(8, 0, 279.7, 27.97, 36.9204) },
  { id: "WS4", text: "Restaurant part time Saturday, 30 of 60 minutes taken", input: week(REST, "partTime", [worked("2026-12-19", ["10:00", "18:00", 60], ["10:00", "18:00"], { at: "13:00", minutes: 30 })]), hand: hand(7, 0.5, 269.21125, 0, 29.3685) },
  { id: "WS5", text: "Restaurant full time Sunday, no break and half an hour late", input: week(REST, "fullTime", [worked("2026-12-20", DAY, ["09:00", "17:30"])]), hand: hand(7.5, 1, 370.6025, 34.9625, 40.2768) },
  { id: "WS6", text: "Restaurant part time, half an hour late each end, no break", input: week(REST, "partTime", [worked(WED, DAY, ["09:30", "17:30"])]), hand: hand(7.5, 0.5, 230.7525, 27.97, 27.6903) },
  { id: "WS7", text: "Restaurant part time on Christmas Day, no break taken", input: week(REST, "partTime", [worked("2026-12-25", ["10:00", "18:00", 30], ["10:00", "18:00"])], { payPeriodStart: "2026-12-21" }), hand: hand(7.5, 0.5, 503.46, 27.97, 59.15655) },
  { id: "WH1", text: "Hospitality full time 7.6 hour day, no break taken", input: week(HOSP, "fullTime", [worked(WED, ["09:00", "17:06", 30], ["09:00", "17:06"])]), hand: hand(7.6, 0.5, 233.5495, 29.3685, 28.19376) },
  // Both checkers gave two answers here: 195.79 when only the agreed 7.6 hour day counts, 202.7825 when the roster
  // does. The higher is locked, so nobody is underpaid.
  { id: "WH2", text: "Hospitality full time, a short rostered day with no break taken", input: week(HOSP, "fullTime", [worked(WED, ["09:00", "16:00", 30], ["09:00", "16:00"])]), hand: hand(6.5, 0.5, 202.7825, 13.985, 22.6557) },
  { id: "WH3", text: "Hospitality part time Sunday, no break taken", input: week(HOSP, "partTime", [worked("2026-12-20", DAY, ALL)]), hand: hand(7.5, 0.5, 342.6325, 27.97, 40.2768) },
  { id: "WH4", text: "Hospitality casual, no break taken: normal hours and the 50%", input: week(HOSP, "casual", [worked(WED, DAY, ALL)]), hand: hand(8, 0, 279.7, 27.97, 36.9204) },
  { id: "WH5", text: "Hospitality part time, 40 of 60 minutes taken and an hour late", input: week(HOSP, "partTime", [worked(WED, ["09:00", "17:00", 60], ["09:00", "18:00"], { at: "13:00", minutes: 40 })]), hand: hand(7, 4 / 3, 251.73, 0, 23.4948) },
];

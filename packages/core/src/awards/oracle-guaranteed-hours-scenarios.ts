// Engine audit gate for guaranteed and agreed hours when some of the week is overtime (29 Dec 2026). Each week was
// costed by two agents that never saw the engine code, from the award text only, and they agreed on every figure.
// `hand` holds their unrounded dollars. See "Agreed hours paid as overtime" in sources.md.
import type { WeekCostInput, WeekShiftInput } from "./week-cost.ts";

export interface GuaranteedHoursScenario {
  id: string;
  text: string;
  input: WeekCostInput;
  hand: { ordinaryHours: number; overtimeHours: number; wages: number; owedHours: number; owed: number };
}

const RETAIL = "MA000004" as const;
const FAST = "MA000003" as const;
const REST = "MA000119" as const;
const HOSP = "MA000009" as const;

// One shift on a day of December 2026. agreed: the part timer's agreed hours that day.
function on(day: string, startTime: string, endTime: string, agreed?: number, unpaidBreakMinutes = 0): WeekShiftInput {
  return { shiftDate: `2026-12-${day}`, startTime, endTime, unpaidBreakMinutes, ...(agreed === undefined ? {} : { agreedShiftHours: agreed }) };
}

function week(awardCode: WeekCostInput["awardCode"], classificationId: string, weekly: number | null, shifts: WeekShiftInput[]): WeekCostInput {
  return {
    awardCode,
    classificationId,
    employmentType: weekly === null ? "fullTime" : "partTime",
    contractedWeeklyHours: weekly,
    shifts,
    payPeriodStart: "2026-12-14",
    dateOfBirth: "1995-01-15",
    startDate: "2024-01-01",
    jurisdiction: "NSW",
    previousWeekWorkedDays: 5,
    nextWeekWorkedDays: 5,
  };
}

export const GUARANTEED_HOURS_SCENARIOS: GuaranteedHoursScenario[] = [
  {
    id: "G1",
    text: "Fast Food part timer works an extra Thursday, so their agreed Sunday is a 6th day",
    input: week(FAST, "L2", 30, [
      ...["14", "15", "16", "18", "20"].map((day) => on(day, "10:00", "16:00", 6)),
      on("17", "10:00", "15:00", 0),
    ]),
    hand: { ordinaryHours: 24, overtimeHours: 11, wages: 1325.25, owedHours: 0, owed: 0 },
  },
  {
    id: "G2",
    text: "Retail part timer's agreed shift runs an hour past the 9pm span",
    input: week(RETAIL, "L1", 14, [on("15", "10:00", "15:00", 5), on("16", "10:00", "15:00", 5), on("17", "18:00", "22:00", 4)]),
    hand: { ordinaryHours: 13, overtimeHours: 1, wages: 424.1025, owedHours: 0, owed: 0 },
  },
  {
    id: "G3",
    text: "Retail part timer stays 3 hours longer on Monday, and their agreed Tuesday is not rostered",
    input: week(RETAIL, "L1", 10, [on("14", "09:00", "17:00", 5)]),
    hand: { ordinaryHours: 5, overtimeHours: 3, wages: 264.195, owedHours: 5, owed: 139.05 },
  },
  {
    id: "G4",
    text: "Fast Food part timer works a Friday they never agreed to, and their agreed Thursday is not rostered",
    input: week(FAST, "L2", 20, [...["14", "15", "16"].map((day) => on(day, "10:00", "15:00", 5)), on("18", "10:00", "16:00", 0)]),
    hand: { ordinaryHours: 15, overtimeHours: 6, wages: 765.7, owedHours: 5, owed: 147.25 },
  },
  {
    id: "G5",
    text: "Restaurant part timer guaranteed 24 hours works two 12 hour days",
    input: week(REST, "L2", 24, ["15", "17"].map((day) => on(day, "08:00", "20:30", undefined, 30))),
    hand: { ordinaryHours: 23, overtimeHours: 1, wages: 663.46, owedHours: 0, owed: 0 },
  },
  {
    id: "G6",
    text: "Retail full timer works 38 hours over 6 days",
    input: week(RETAIL, "L1", null, [...["14", "15", "16", "17", "18"].map((day) => on(day, "09:00", "15:30")), on("19", "09:00", "14:30")]),
    hand: { ordinaryHours: 32.5, overtimeHours: 5.5, wages: 1168.02, owedHours: 5.5, owed: 152.955 },
  },
  {
    id: "G7",
    text: "Retail full timer works 38 hours, 2 of them after the Saturday span",
    input: week(RETAIL, "L1", null, [...["14", "15", "16", "17"].map((day) => on(day, "09:00", "17:00")), on("19", "14:00", "20:00")]),
    hand: { ordinaryHours: 36, overtimeHours: 2, wages: 1112.4, owedHours: 2, owed: 55.62 },
  },
  {
    id: "G8",
    text: "Retail full timer works 37 hours with two 11 hour days",
    input: week(RETAIL, "L1", null, [
      ...["14", "15"].map((day) => on(day, "07:00", "18:00")),
      ...["16", "17", "18"].map((day) => on(day, "09:00", "14:00")),
    ]),
    hand: { ordinaryHours: 35, overtimeHours: 2, wages: 1056.78, owedHours: 3, owed: 83.43 },
  },
  {
    id: "G9",
    text: "Hospitality full timer on 7.6 hour days works four 9.5 hour days",
    input: week(HOSP, "L2", null, ["14", "15", "16", "17"].map((day) => on(day, "08:00", "18:00", undefined, 30))),
    hand: { ordinaryHours: 30.4, overtimeHours: 7.6, wages: 1131.944, owedHours: 7.6, owed: 205.808 },
  },
  {
    id: "G10",
    text: "Fast Food full timer works 38 hours over 6 days",
    input: week(FAST, "L2", null, ["14", "15", "16", "17", "18", "19"].map((day) => on(day, "10:00", "16:20"))),
    hand: { ordinaryHours: 95 / 3, overtimeHours: 19 / 3, wages: 1276.1667, owedHours: 19 / 3, owed: 186.5167 },
  },
  {
    id: "G11",
    text: "Fast Food part timer agreed to 6 days and works exactly those",
    input: week(FAST, "L2", 24, ["14", "15", "16", "17", "18", "20"].map((day) => on(day, "10:00", "14:00", 4))),
    hand: { ordinaryHours: 20, overtimeHours: 4, wages: 824.6, owedHours: 0, owed: 0 },
  },
  {
    id: "G12",
    text: "Retail part timer is sent home 2 hours early on Monday and stays an hour late on Thursday",
    input: week(RETAIL, "L1", 10, [on("14", "10:00", "14:00", 6), on("17", "18:00", "23:00", 4)]),
    hand: { ordinaryHours: 7, overtimeHours: 2, wages: 298.9575, owedHours: 2, owed: 55.62 },
  },
];

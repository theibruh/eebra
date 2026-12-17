// Engine audit gate scenarios (Ticket 7 push 2 step 8, 17 Dec 2026). Each was
// hand costed from the award text by two agents that never saw the engine code.
// The text is what they were given. The expected figures are the engine's,
// within 3 cents of both checkers, except H5 and F12 where a research answer
// changed the reading after they worked (a full timer's recall is overtime,
// and overtime tiers start again at midnight). Those were costed again by
// hand. See the audit notes at the end of sources.md.
import type { WeekCostInput, WeekShiftInput } from "./week-cost.ts";

export type AuditScenario = { id: string; slice: string; text: string; input: WeekCostInput };

const R = "MA000004" as const;
const F = "MA000003" as const;
const ADULT = "1995-01-15";

function s(date: string, start: string, end: string, extra: Partial<WeekShiftInput> = {}): WeekShiftInput {
  return { shiftDate: date, startTime: start, endTime: end, ...extra };
}

function w(partial: Partial<WeekCostInput> & Pick<WeekCostInput, "awardCode" | "employmentType" | "payPeriodStart" | "shifts">): WeekCostInput {
  return {
    classificationId: "L1",
    dateOfBirth: ADULT,
    startDate: "2024-01-01",
    jurisdiction: "NSW",
    ...partial,
  };
}

export const AUDIT_SCENARIOS: AuditScenario[] = [
  // ---------- A: every classification level ----------
  { id: "A1", slice: "A", text: "Retail casual Level 2 adult, NSW. Saturday 19 Dec 2026 09:00-14:00, no break.", input: w({ awardCode: R, employmentType: "casual", classificationId: "L2", payPeriodStart: "2026-12-14", shifts: [s("2026-12-19", "09:00", "14:00")] }) },
  { id: "A2", slice: "A", text: "Retail part time Level 3 adult, 25 agreed hours a week, NSW. Sunday 20 Dec 2026 10:00-15:00, no break. Only shift of the week.", input: w({ awardCode: R, employmentType: "partTime", contractedWeeklyHours: 25, classificationId: "L3", payPeriodStart: "2026-12-14", shifts: [s("2026-12-20", "10:00", "15:00")] }) },
  { id: "A3", slice: "A", text: "Retail full time Level 5 adult, NSW. Tuesday 15 Dec 2026 13:00-21:00 with a 30 minute unpaid meal break taken at 15:00 (before 6pm). Only shift of the week.", input: w({ awardCode: R, employmentType: "fullTime", classificationId: "L5", payPeriodStart: "2026-12-14", shifts: [s("2026-12-15", "13:00", "21:00", { unpaidBreakMinutes: 30 })] }) },
  { id: "A4", slice: "A", text: "Retail casual Level 6 adult, NSW. Wednesday 16 Dec 2026 17:00-21:00, no break.", input: w({ awardCode: R, employmentType: "casual", classificationId: "L6", payPeriodStart: "2026-12-14", shifts: [s("2026-12-16", "17:00", "21:00")] }) },
  { id: "A5", slice: "A", text: "Retail full time Level 7 adult, NSW. Friday 25 Dec 2026 (Christmas Day) 09:00-14:00, no break. Pay period starts Mon 21 Dec. Only shift of the week.", input: w({ awardCode: R, employmentType: "fullTime", classificationId: "L7", payPeriodStart: "2026-12-21", shifts: [s("2026-12-25", "09:00", "14:00")] }) },
  { id: "A6", slice: "A", text: "Retail part time Level 8 adult, 30 agreed hours a week, NSW. Thursday 17 Dec 2026 08:00-13:00, no break.", input: w({ awardCode: R, employmentType: "partTime", contractedWeeklyHours: 30, classificationId: "L8", payPeriodStart: "2026-12-14", shifts: [s("2026-12-17", "08:00", "13:00")] }) },
  { id: "A7", slice: "A", text: "Retail casual Level 4 adult, NSW. Monday 14 Dec 2026 10:00-14:00, no break.", input: w({ awardCode: R, employmentType: "casual", classificationId: "L4", payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "10:00", "14:00")] }) },
  { id: "A8", slice: "A", text: "Fast Food casual Level 1 adult, NSW. Sunday 20 Dec 2026 10:00-15:00, no break.", input: w({ awardCode: F, employmentType: "casual", payPeriodStart: "2026-12-14", shifts: [s("2026-12-20", "10:00", "15:00")] }) },
  { id: "A9", slice: "A", text: "Fast Food full time Level 2 adult, NSW. Sunday 20 Dec 2026 10:00-15:00, no break. Only shift of the week.", input: w({ awardCode: F, employmentType: "fullTime", classificationId: "L2", payPeriodStart: "2026-12-14", shifts: [s("2026-12-20", "10:00", "15:00")] }) },
  { id: "A10", slice: "A", text: "Fast Food part time Level 3 in charge of 1 or no people, adult, 20 agreed hours, NSW. Sunday 20 Dec 2026 10:00-14:00, no break.", input: w({ awardCode: F, employmentType: "partTime", contractedWeeklyHours: 20, classificationId: "L3_upTo1", payPeriodStart: "2026-12-14", shifts: [s("2026-12-20", "10:00", "14:00")] }) },
  { id: "A11", slice: "A", text: "Fast Food casual Level 3 in charge of 2 or more people, adult, NSW. Saturday 19 Dec 2026 10:00-15:00, no break.", input: w({ awardCode: F, employmentType: "casual", classificationId: "L3_2plus", payPeriodStart: "2026-12-14", shifts: [s("2026-12-19", "10:00", "15:00")] }) },
  { id: "A12", slice: "A", text: "Fast Food casual Level 2 adult, NSW. Monday 14 Dec 2026 23:00 to Tuesday 03:00, no break.", input: w({ awardCode: F, employmentType: "casual", classificationId: "L2", payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "23:00", "03:00")] }) },

  // ---------- B: juniors ----------
  { id: "B1", slice: "B", text: "Retail casual Level 1, born 1 March 2011 (aged 15), NSW. Monday 14 Dec 2026 16:00-19:00, no break.", input: w({ awardCode: R, employmentType: "casual", dateOfBirth: "2011-03-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "16:00", "19:00")] }) },
  { id: "B2", slice: "B", text: "Retail casual Level 1, born 1 March 2010 (aged 16), NSW. Saturday 19 Dec 2026 09:00-13:00.", input: w({ awardCode: R, employmentType: "casual", dateOfBirth: "2010-03-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-19", "09:00", "13:00")] }) },
  { id: "B3", slice: "B", text: "Retail part time Level 2, born 1 March 2009 (aged 17), 15 agreed hours, NSW. Sunday 20 Dec 2026 10:00-14:00.", input: w({ awardCode: R, employmentType: "partTime", contractedWeeklyHours: 15, classificationId: "L2", dateOfBirth: "2009-03-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-20", "10:00", "14:00")] }) },
  { id: "B4", slice: "B", text: "Retail casual Level 1, born 1 March 2008 (aged 18), started with this employer 1 Sep 2026 (6 months or less), NSW. Tuesday 15 Dec 2026 10:00-14:00.", input: w({ awardCode: R, employmentType: "casual", dateOfBirth: "2008-03-01", startDate: "2026-09-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-15", "10:00", "14:00")] }) },
  { id: "B5", slice: "B", text: "Retail casual Level 1, born 1 March 2008 (aged 18), started 1 Jan 2025 (more than 6 months), NSW. Tuesday 15 Dec 2026 10:00-14:00.", input: w({ awardCode: R, employmentType: "casual", dateOfBirth: "2008-03-01", startDate: "2025-01-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-15", "10:00", "14:00")] }) },
  { id: "B6", slice: "B", text: "Retail casual Level 3, born 1 March 2007 (aged 19), started 1 Aug 2026 (6 months or less), NSW. Monday 14 Dec 2026 09:00-13:00.", input: w({ awardCode: R, employmentType: "casual", classificationId: "L3", dateOfBirth: "2007-03-01", startDate: "2026-08-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "09:00", "13:00")] }) },
  { id: "B7", slice: "B", text: "Retail casual Level 1, born 1 March 2006 (aged 20), started 1 Jan 2025 (more than 6 months), NSW. Wednesday 16 Dec 2026 18:00-21:00.", input: w({ awardCode: R, employmentType: "casual", dateOfBirth: "2006-03-01", startDate: "2025-01-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-16", "18:00", "21:00")] }) },
  { id: "B8", slice: "B", text: "Retail casual Level 4, born 1 March 2009 (aged 17), NSW. Monday 14 Dec 2026 10:00-14:00. (Check whether junior rates apply to Level 4.)", input: w({ awardCode: R, employmentType: "casual", classificationId: "L4", dateOfBirth: "2009-03-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "10:00", "14:00")] }) },
  { id: "B9", slice: "B", text: "Retail casual Level 1, born 16 Dec 2009 (turns 17 on Wed 16 Dec 2026), NSW. Tuesday 15 Dec 2026 10:00-14:00 and Wednesday 16 Dec 2026 10:00-14:00. Age is taken on each shift's date.", input: w({ awardCode: R, employmentType: "casual", dateOfBirth: "2009-12-16", payPeriodStart: "2026-12-14", shifts: [s("2026-12-15", "10:00", "14:00"), s("2026-12-16", "10:00", "14:00")] }) },
  { id: "B10", slice: "B", text: "Fast Food casual Level 1, born 1 March 2011 (aged 15), NSW. Sunday 20 Dec 2026 10:00-14:00.", input: w({ awardCode: F, employmentType: "casual", dateOfBirth: "2011-03-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-20", "10:00", "14:00")] }) },
  { id: "B11", slice: "B", text: "Fast Food casual Level 1, born 1 March 2009 (aged 17), NSW. Monday 14 Dec 2026 21:00-24:00.", input: w({ awardCode: F, employmentType: "casual", dateOfBirth: "2009-03-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "21:00", "24:00")] }) },
  { id: "B12", slice: "B", text: "Fast Food casual Level 2, born 1 March 2006 (aged 20), started 1 Sep 2026 (6 months or less), NSW. Thursday 17 Dec 2026 10:00-14:00.", input: w({ awardCode: F, employmentType: "casual", classificationId: "L2", dateOfBirth: "2006-03-01", startDate: "2026-09-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-17", "10:00", "14:00")] }) },
  { id: "B13", slice: "B", text: "Fast Food part time Level 1, born 1 March 2008 (aged 18), started 1 Jan 2025, 20 agreed hours, NSW. Saturday 19 Dec 2026 10:00-14:00.", input: w({ awardCode: F, employmentType: "partTime", contractedWeeklyHours: 20, dateOfBirth: "2008-03-01", startDate: "2025-01-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-19", "10:00", "14:00")] }) },

  // ---------- C: public holidays, every state ----------
  { id: "C1", slice: "C", text: "Retail full time Level 1 adult, NSW. Monday 28 Dec 2026 09:00-13:00 (check whether this is a NSW public holiday: Boxing Day 26 Dec 2026 falls on a Saturday). Pay period starts Mon 28 Dec. Only shift.", input: w({ awardCode: R, employmentType: "fullTime", payPeriodStart: "2026-12-28", shifts: [s("2026-12-28", "09:00", "13:00")] }) },
  { id: "C2", slice: "C", text: "Retail casual Level 1 adult, VIC, store in metropolitan Melbourne. Tuesday 3 Nov 2026 (Melbourne Cup) 10:00-14:00. Pay period starts Mon 2 Nov.", input: w({ awardCode: R, employmentType: "casual", jurisdiction: "VIC", includeRegions: new Set(["metro"]), payPeriodStart: "2026-11-02", shifts: [s("2026-11-03", "10:00", "14:00")] }) },
  { id: "C3", slice: "C", text: "Retail casual Level 1 adult, QLD. Thursday 24 Dec 2026 16:00-21:00 (check QLD's Christmas Eve part day holiday hours). Pay period starts Mon 21 Dec.", input: w({ awardCode: R, employmentType: "casual", jurisdiction: "QLD", payPeriodStart: "2026-12-21", shifts: [s("2026-12-24", "16:00", "21:00")] }) },
  { id: "C4", slice: "C", text: "Fast Food casual Level 1 adult, SA. Thursday 31 Dec 2026 17:00-23:00, 30 minute unpaid break taken at 17:30 (check SA's New Year's Eve part day holiday hours). Pay period starts Mon 28 Dec.", input: w({ awardCode: F, employmentType: "casual", jurisdiction: "SA", payPeriodStart: "2026-12-28", shifts: [s("2026-12-31", "17:00", "23:00", { unpaidBreakMinutes: 30 })] }) },
  { id: "C5", slice: "C", text: "Retail full time Level 1 adult, NT. Thursday 24 Dec 2026 15:00-21:00, no break (check NT's Christmas Eve part day holiday hours). Pay period starts Mon 21 Dec. Only shift.", input: w({ awardCode: R, employmentType: "fullTime", jurisdiction: "NT", payPeriodStart: "2026-12-21", shifts: [s("2026-12-24", "15:00", "21:00")] }) },
  { id: "C6", slice: "C", text: "Fast Food part time Level 1 adult, 20 agreed hours, WA, store in Perth. Monday 28 Sep 2026 (King's Birthday) 10:00-14:00. Pay period starts Mon 28 Sep.", input: w({ awardCode: F, employmentType: "partTime", contractedWeeklyHours: 20, jurisdiction: "WA", includeRegions: new Set(["metroPerth"]), payPeriodStart: "2026-09-28", shifts: [s("2026-09-28", "10:00", "14:00")] }) },
  { id: "C7", slice: "C", text: "Retail casual Level 1 adult, TAS, store in Hobart. Monday 8 Feb 2027 (Royal Hobart Regatta) 10:00-14:00. Pay period starts Mon 8 Feb 2027. Use the adult rates in force on 1 Dec 2026.", input: w({ awardCode: R, employmentType: "casual", jurisdiction: "TAS", includeRegions: new Set(["hobart"]), payPeriodStart: "2027-02-08", shifts: [s("2027-02-08", "10:00", "14:00")] }) },
  { id: "C8", slice: "C", text: "Retail casual Level 1 adult, ACT. Monday 8 Mar 2027 (Canberra Day) 10:00-14:00. Pay period starts Mon 8 Mar 2027. Use the adult rates in force on 1 Dec 2026.", input: w({ awardCode: R, employmentType: "casual", jurisdiction: "ACT", payPeriodStart: "2027-03-08", shifts: [s("2027-03-08", "10:00", "14:00")] }) },
  { id: "C9", slice: "C", text: "Fast Food casual Level 1 adult, QLD, store in Brisbane. Wednesday 12 Aug 2026 (Royal Queensland Show, Brisbane area) 10:00-14:00. Pay period starts Mon 10 Aug.", input: w({ awardCode: F, employmentType: "casual", jurisdiction: "QLD", includeRegions: new Set(["brisbane"]), payPeriodStart: "2026-08-10", shifts: [s("2026-08-12", "10:00", "14:00")] }) },
  { id: "C10", slice: "C", text: "Fast Food casual Level 1 adult, QLD, store in Cairns (outside the Brisbane show area). Wednesday 12 Aug 2026 10:00-14:00. Pay period starts Mon 10 Aug.", input: w({ awardCode: F, employmentType: "casual", jurisdiction: "QLD", payPeriodStart: "2026-08-10", shifts: [s("2026-08-12", "10:00", "14:00")] }) },
  { id: "C11", slice: "C", text: "Retail casual Level 1 adult, NSW. Saturday 25 Dec 2027 10:00-14:00 and Monday 27 Dec 2027 10:00-14:00 (check NSW holidays when Christmas falls on a Saturday). Pay period starts Mon 20 Dec 2027. Use the adult rates in force on 1 Dec 2026.", input: w({ awardCode: R, employmentType: "casual", payPeriodStart: "2027-12-20", shifts: [s("2027-12-25", "10:00", "14:00"), s("2027-12-27", "10:00", "14:00")] }) },
  { id: "C12", slice: "C", text: "Fast Food casual Level 1 adult, NSW. Thursday 24 Dec 2026 22:00 to Friday 25 Dec 02:00. Pay period starts Mon 21 Dec.", input: w({ awardCode: F, employmentType: "casual", payPeriodStart: "2026-12-21", shifts: [s("2026-12-24", "22:00", "02:00")] }) },
  { id: "C13", slice: "C", text: "Retail casual Level 1 adult, VIC, store in a regional area that does not observe Melbourne Cup. Tuesday 3 Nov 2026 10:00-14:00. Pay period starts Mon 2 Nov.", input: w({ awardCode: R, employmentType: "casual", jurisdiction: "VIC", payPeriodStart: "2026-11-02", shifts: [s("2026-11-03", "10:00", "14:00")] }) },
  { id: "C14", slice: "C", text: "Retail full time Level 1 adult, SA. Friday 25 Dec 2026 10:00-14:00 and Saturday 26 Dec 2026 10:00-14:00 (check SA's Christmas and Proclamation Day / Boxing Day rules). Pay period starts Mon 21 Dec.", input: w({ awardCode: R, employmentType: "fullTime", jurisdiction: "SA", payPeriodStart: "2026-12-21", shifts: [s("2026-12-25", "10:00", "14:00"), s("2026-12-26", "10:00", "14:00")] }) },

  // ---------- D: Retail overtime ----------
  { id: "D1", slice: "D", text: "Retail full time Level 1 adult, NSW, week of Mon 14 Dec 2026. Tuesday 07:00-18:00 and Wednesday 07:00-18:00, no breaks. No other shifts.", input: w({ awardCode: R, employmentType: "fullTime", payPeriodStart: "2026-12-14", shifts: [s("2026-12-15", "07:00", "18:00"), s("2026-12-16", "07:00", "18:00")] }) },
  { id: "D2", slice: "D", text: "Retail full time Level 1 adult, NSW. Monday to Friday 14-18 Dec 2026, each 08:00-16:30 with a 30 minute unpaid break (8 paid hours a day, 40 for the week).", input: w({ awardCode: R, employmentType: "fullTime", payPeriodStart: "2026-12-14", shifts: ["14", "15", "16", "17", "18"].map(d => s(`2026-12-${d}`, "08:00", "16:30", { unpaidBreakMinutes: 30 })) }) },
  { id: "D3", slice: "D", text: "Retail part time Level 1 adult, 20 guaranteed hours a week, no agreed variation. Monday to Thursday 14-17 Dec 2026, each 09:00-15:00 with no break (24 hours).", input: w({ awardCode: R, employmentType: "partTime", contractedWeeklyHours: 20, payPeriodStart: "2026-12-14", shifts: ["14", "15", "16", "17"].map(d => s(`2026-12-${d}`, "09:00", "15:00")) }) },
  { id: "D4", slice: "D", text: "Retail part time Level 1 adult, 30 guaranteed hours a week, guaranteed 4 hours on Tuesday. Tuesday 15 Dec 2026 09:00-15:00, no break, no agreed variation. Only shift.", input: w({ awardCode: R, employmentType: "partTime", contractedWeeklyHours: 30, payPeriodStart: "2026-12-14", shifts: [s("2026-12-15", "09:00", "15:00", { agreedShiftHours: 4 })] }) },
  { id: "D5", slice: "D", text: "Retail full time Level 1 adult, NSW. Monday 14 Dec 2026 05:00-13:00, no break (normal store, no span exception). Only shift.", input: w({ awardCode: R, employmentType: "fullTime", payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "05:00", "13:00")] }) },
  { id: "D6", slice: "D", text: "Retail casual Level 1 adult, NSW. Sunday 20 Dec 2026 08:00-17:00 with a 30 minute unpaid break taken at 12:00 (normal store).", input: w({ awardCode: R, employmentType: "casual", payPeriodStart: "2026-12-14", shifts: [s("2026-12-20", "08:00", "17:00", { unpaidBreakMinutes: 30 })] }) },
  { id: "D7", slice: "D", text: "Retail full time Level 1 adult, NSW, roster cycle of 2 weeks averaging 38 hours. Last week (first week of the cycle) had 42 ordinary hours. This week Monday to Friday 14-18 Dec 2026, each 09:00-16:00, no breaks (35 hours).", input: w({ awardCode: R, employmentType: "fullTime", rosterCycle: { weeks: 2, ordinaryHoursEarlierInCycle: 42 }, payPeriodStart: "2026-12-14", shifts: ["14", "15", "16", "17", "18"].map(d => s(`2026-12-${d}`, "09:00", "16:00")) }) },
  { id: "D8", slice: "D", text: "Retail casual Level 1 adult, NSW. Monday to Friday 14-18 Dec 2026, each 08:00-16:00, no breaks (40 hours).", input: w({ awardCode: R, employmentType: "casual", payPeriodStart: "2026-12-14", shifts: ["14", "15", "16", "17", "18"].map(d => s(`2026-12-${d}`, "08:00", "16:00")) }) },
  { id: "D9", slice: "D", text: "Retail full time Level 1 adult, NSW. Monday to Friday 14-18 Dec 2026 each 09:00-16:36 (7.6 hours, 38 total), then Saturday 19 Dec 08:00-12:00, no breaks.", input: w({ awardCode: R, employmentType: "fullTime", payPeriodStart: "2026-12-14", shifts: [...["14", "15", "16", "17", "18"].map(d => s(`2026-12-${d}`, "09:00", "16:36")), s("2026-12-19", "08:00", "12:00")] }) },
  { id: "D10", slice: "D", text: "Retail full time Level 1 adult, NSW. Monday 14 Dec 2026 15:00-24:00, no break (normal store, no late trading exception). Only shift.", input: w({ awardCode: R, employmentType: "fullTime", payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "15:00", "24:00")] }) },
  { id: "D11", slice: "D", text: "Retail full time Level 1 adult, NSW, newsagency (span exception). Monday 14 Dec 2026 05:00-13:00, no break. Only shift.", input: w({ awardCode: R, employmentType: "fullTime", storeSpanExceptions: ["newsagency"], payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "05:00", "13:00")] }) },

  // ---------- E: Fast Food overtime ----------
  { id: "E1", slice: "E", text: "Fast Food full time Level 1 adult, NSW. Monday 14 Dec 2026 07:00-20:00 with a 30 minute unpaid break taken at 12:00 (12.5 paid hours). Only shift.", input: w({ awardCode: F, employmentType: "fullTime", payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "07:00", "20:00", { unpaidBreakMinutes: 30 })] }) },
  { id: "E2", slice: "E", text: "Fast Food full time Level 1 adult, NSW. Monday to Saturday 14-19 Dec 2026, each 09:00-15:00, no breaks (36 hours over 6 days). Next week is rostered for 4 days.", input: w({ awardCode: F, employmentType: "fullTime", nextWeekWorkedDays: 4, payPeriodStart: "2026-12-14", shifts: ["14", "15", "16", "17", "18", "19"].map(d => s(`2026-12-${d}`, "09:00", "15:00")) }) },
  { id: "E3", slice: "E", text: "Fast Food full time Level 1 adult, NSW. Monday to Saturday 14-19 Dec 2026, each 09:00-15:00, no breaks (36 hours over 6 days). Next week is rostered for 5 days.", input: w({ awardCode: F, employmentType: "fullTime", nextWeekWorkedDays: 5, payPeriodStart: "2026-12-14", shifts: ["14", "15", "16", "17", "18", "19"].map(d => s(`2026-12-${d}`, "09:00", "15:00")) }) },
  { id: "E4", slice: "E", text: "Fast Food full time Level 1 adult, NSW. Monday to Thursday 14-17 Dec 2026 each 09:00-17:00, Friday 18 Dec 09:00-15:00 (38 hours, no breaks), then Sunday 20 Dec 10:00-11:00 (not next to any ordinary hours).", input: w({ awardCode: F, employmentType: "fullTime", payPeriodStart: "2026-12-14", shifts: [...["14", "15", "16", "17"].map(d => s(`2026-12-${d}`, "09:00", "17:00")), s("2026-12-18", "09:00", "15:00"), s("2026-12-20", "10:00", "11:00")] }) },
  { id: "E5", slice: "E", text: "Fast Food part time Level 1 adult, 15 agreed ordinary hours a week, no recorded variation. Monday to Thursday 14-17 Dec 2026, each 10:00-15:00, no breaks (20 hours).", input: w({ awardCode: F, employmentType: "partTime", contractedWeeklyHours: 15, payPeriodStart: "2026-12-14", shifts: ["14", "15", "16", "17"].map(d => s(`2026-12-${d}`, "10:00", "15:00")) }) },
  { id: "E6", slice: "E", text: "Fast Food part time Level 1 adult, 15 agreed hours. Tuesday 15 Dec 2026 rostered 10:00-14:00, actually worked 09:30-14:45, no break. Only shift.", input: w({ awardCode: F, employmentType: "partTime", contractedWeeklyHours: 15, payPeriodStart: "2026-12-14", shifts: [s("2026-12-15", "09:30", "14:45", { rosteredStartTime: "10:00", rosteredEndTime: "14:00" })] }) },
  { id: "E7", slice: "E", text: "Fast Food casual Level 1 adult, NSW. Monday to Friday 14-18 Dec 2026, each 08:00-16:00, no breaks (40 hours, not on a roster cycle).", input: w({ awardCode: F, employmentType: "casual", payPeriodStart: "2026-12-14", shifts: ["14", "15", "16", "17", "18"].map(d => s(`2026-12-${d}`, "08:00", "16:00")) }) },
  { id: "E8", slice: "E", text: "Fast Food full time Level 1 adult, NSW, 4 week averaging. The first 3 weeks of the cycle had 120 ordinary hours. This (4th) week Monday to Friday 14-18 Dec 2026, each 08:00-16:00, no breaks (40 hours).", input: w({ awardCode: F, employmentType: "fullTime", rosterCycle: { weeks: 4, ordinaryHoursEarlierInCycle: 120 }, payPeriodStart: "2026-12-14", shifts: ["14", "15", "16", "17", "18"].map(d => s(`2026-12-${d}`, "08:00", "16:00")) }) },
  { id: "E9", slice: "E", text: "Fast Food full time Level 2 adult, NSW. Monday to Friday 14-18 Dec 2026 each 09:00-16:36 (38 hours), then Sunday 20 Dec 09:00-15:00 (6 hours), no breaks.", input: w({ awardCode: F, employmentType: "fullTime", classificationId: "L2", payPeriodStart: "2026-12-14", shifts: [...["14", "15", "16", "17", "18"].map(d => s(`2026-12-${d}`, "09:00", "16:36")), s("2026-12-20", "09:00", "15:00")] }) },

  // ---------- F: rest breach, shiftwork, baking ----------
  { id: "F1", slice: "F", text: "Retail part time Level 1 adult, 30 guaranteed hours, NSW. Monday 14 Dec 2026 13:00-21:00 with 30 minute unpaid break at 16:00, then Tuesday 15 Dec 07:00-12:00, no break. No agreement to a shorter rest.", input: w({ awardCode: R, employmentType: "partTime", contractedWeeklyHours: 30, payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "13:00", "21:00", { unpaidBreakMinutes: 30 }), s("2026-12-15", "07:00", "12:00")] }) },
  { id: "F2", slice: "F", text: "Same as F1 but the employee agreed in writing to a 10 hour minimum rest.", input: w({ awardCode: R, employmentType: "partTime", contractedWeeklyHours: 30, useAgreedRestMinimum: true, payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "13:00", "21:00", { unpaidBreakMinutes: 30 }), s("2026-12-15", "07:00", "12:00")] }) },
  { id: "F3", slice: "F", text: "Retail casual Level 1 adult, NSW. Last week's final shift ended Sunday 13 Dec 2026 at 20:00. This week: Monday 14 Dec 07:00-11:00, no break. Cost only this week.", input: w({ awardCode: R, employmentType: "casual", payPeriodStart: "2026-12-14", previousWeekShifts: [s("2026-12-13", "14:00", "20:00")], shifts: [s("2026-12-14", "07:00", "11:00")] }) },
  { id: "F4", slice: "F", text: "Retail full time Level 1 adult employed as a shiftworker (not baking production), NSW. Monday 14 Dec 2026 22:00 to Tuesday 06:00 with a 30 minute meal break. Only shift.", input: w({ awardCode: R, employmentType: "fullTime", isShiftworker: true, payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "22:00", "06:00", { unpaidBreakMinutes: 30 })] }) },
  { id: "F5", slice: "F", text: "Retail full time Level 1 adult shiftworker (not baking), NSW. Saturday 19 Dec 2026 23:00 to Sunday 07:00, no break. Only shift.", input: w({ awardCode: R, employmentType: "fullTime", isShiftworker: true, payPeriodStart: "2026-12-14", shifts: [s("2026-12-19", "23:00", "07:00")] }) },
  { id: "F6", slice: "F", text: "Retail full time Level 1 adult shiftworker (not baking), NSW. Thursday 24 Dec 2026 22:00 to Friday 25 Dec 06:00, no break. Pay period starts Mon 21 Dec. Only shift.", input: w({ awardCode: R, employmentType: "fullTime", isShiftworker: true, payPeriodStart: "2026-12-21", shifts: [s("2026-12-24", "22:00", "06:00")] }) },
  { id: "F7", slice: "F", text: "Retail full time Level 1 adult shiftworker (not baking), NSW. Friday 1 Jan 2027 22:00 to Saturday 2 Jan 06:00, no break. Pay period starts Mon 28 Dec 2026. Only shift.", input: w({ awardCode: R, employmentType: "fullTime", isShiftworker: true, payPeriodStart: "2026-12-28", shifts: [s("2027-01-01", "22:00", "06:00")] }) },
  { id: "F8", slice: "F", text: "Retail full time Level 1 adult baking production shiftworker, NSW. Tuesday 15 Dec 2026 03:00-11:00, no break. Only shift.", input: w({ awardCode: R, employmentType: "fullTime", isShiftworker: true, isBakingProduction: true, payPeriodStart: "2026-12-14", shifts: [s("2026-12-15", "03:00", "11:00")] }) },
  { id: "F9", slice: "F", text: "Retail full time Level 1 adult baking production shiftworker, NSW. Monday 14 Dec 2026 01:00-09:00, no break. Only shift.", input: w({ awardCode: R, employmentType: "fullTime", isShiftworker: true, isBakingProduction: true, payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "01:00", "09:00")] }) },
  { id: "F10", slice: "F", text: "Retail full time Level 1 adult baking production shiftworker, NSW. Saturday 19 Dec 2026 04:00-12:00, no break. Only shift.", input: w({ awardCode: R, employmentType: "fullTime", isShiftworker: true, isBakingProduction: true, payPeriodStart: "2026-12-14", shifts: [s("2026-12-19", "04:00", "12:00")] }) },
  { id: "F11", slice: "F", text: "Retail casual Level 1 adult shiftworker (not baking), NSW. Sunday 20 Dec 2026 20:00 to Monday 21 Dec 04:00, no break. Pay period starts Mon 14 Dec.", input: w({ awardCode: R, employmentType: "casual", isShiftworker: true, payPeriodStart: "2026-12-14", shifts: [s("2026-12-20", "20:00", "04:00")] }) },
  { id: "F12", slice: "F", text: "Retail full time Level 1 adult shiftworker (not baking), NSW. Monday to Friday 14-18 Dec 2026 each 22:00 to 08:00 next morning (10 hours a night, 50 hours), no breaks.", input: w({ awardCode: R, employmentType: "fullTime", isShiftworker: true, payPeriodStart: "2026-12-14", shifts: ["14", "15", "16", "17", "18"].map(d => s(`2026-12-${d}`, "22:00", "08:00")) }) },

  // ---------- G: allowances and super ----------
  { id: "G1", slice: "G", text: "Retail full time Level 1 adult, NSW, holds a first aid certificate and is appointed first aider, holds a liquor licence required by the employer, and launders the employer's required uniform. Monday to Friday 14-18 Dec 2026 each 09:00-16:36 (38 hours), no breaks. Give wages, each allowance, and super (12% of ordinary time earnings).", input: w({ awardCode: R, employmentType: "fullTime", personAllowances: { hasFirstAid: true, hasLiquorLicence: true, launders: true }, payPeriodStart: "2026-12-14", shifts: ["14", "15", "16", "17", "18"].map(d => s(`2026-12-${d}`, "09:00", "16:36")) }) },
  { id: "G2", slice: "G", text: "Retail part time Level 1 adult, 12 agreed hours, launders the required uniform. Monday, Wednesday, Friday 14, 16, 18 Dec 2026 each 10:00-14:00. Give wages, allowances, super.", input: w({ awardCode: R, employmentType: "partTime", contractedWeeklyHours: 12, personAllowances: { launders: true }, payPeriodStart: "2026-12-14", shifts: ["14", "16", "18"].map(d => s(`2026-12-${d}`, "10:00", "14:00")) }) },
  { id: "G3", slice: "G", text: "Retail casual Level 1 adult, NSW. Tuesday 15 Dec 2026 10:00-14:00 working in a cold room below 0 degrees the whole shift. Give wages and cold work allowances.", input: w({ awardCode: R, employmentType: "casual", payPeriodStart: "2026-12-14", shifts: [s("2026-12-15", "10:00", "14:00", { isColdWork: true, isColdWorkBelowZero: true })] }) },
  { id: "G4", slice: "G", text: "Retail casual Level 1 adult, NSW, works in Broken Hill. Wednesday 16 Dec 2026 10:00-14:00, and drove 30 km in their own car at the employer's request. Give wages and allowances.", input: w({ awardCode: R, employmentType: "casual", personAllowances: { inBrokenHillRegion: true }, payPeriodStart: "2026-12-14", shifts: [s("2026-12-16", "10:00", "14:00", { kilometresDriven: 30 })] }) },
  { id: "G5", slice: "G", text: "Fast Food casual Level 1 adult, NSW, works in Broken Hill, launders the required uniform. Thursday 17 Dec 2026 17:00-21:00 delivering to customers, 25 km in their own car. Give wages and allowances.", input: w({ awardCode: F, employmentType: "casual", personAllowances: { inBrokenHillRegion: true, launders: true }, payPeriodStart: "2026-12-14", shifts: [s("2026-12-17", "17:00", "21:00", { kilometresDelivery: 25 })] }) },
  { id: "G6", slice: "G", text: "Retail full time Level 1 adult, NSW. Monday to Thursday 14-17 Dec 2026 each 09:00-16:36 (30.4 h), Friday 18 Dec 07:00-20:00 with a 30 minute unpaid break at 12:00 (12.5 paid hours). The Friday overtime was asked for with less than 24 hours notice and the employee could not go home for a meal. Give wages, overtime hours, overtime meal allowance(s), super.", input: w({ awardCode: R, employmentType: "fullTime", payPeriodStart: "2026-12-14", shifts: [...["14", "15", "16", "17"].map(d => s(`2026-12-${d}`, "09:00", "16:36")), s("2026-12-18", "07:00", "20:00", { unpaidBreakMinutes: 30, overtimeMealEligible: true })] }) },
  { id: "G7", slice: "G", text: "Fast Food full time Level 1 adult, NSW, launders the required uniform. Monday to Friday 14-18 Dec 2026 each 09:00-17:00, no breaks (40 hours). Overtime on Friday asked for with less than 24 hours notice, employee could not go home for a meal. Give wages, overtime hours, allowances, super.", input: w({ awardCode: F, employmentType: "fullTime", personAllowances: { launders: true }, payPeriodStart: "2026-12-14", shifts: [...["14", "15", "16", "17"].map(d => s(`2026-12-${d}`, "09:00", "17:00")), s("2026-12-18", "09:00", "17:00", { overtimeMealEligible: true })] }) },

  // ---------- H: minimum engagement, apprentices, higher duties, recall, guaranteed hours ----------
  { id: "H1", slice: "H", text: "Retail full time apprentice, 4 year apprenticeship started 2026, has not completed year 12, first year, born 1 March 2009 (aged 17), NSW. Saturday 19 Dec 2026 09:00-14:00, no break. Wages for this shift only.", input: w({ awardCode: R, employmentType: "fullTime", dateOfBirth: "2009-03-01", apprentice: { schemeId: "fourYearFrom2014", year: 1, adultApprentice: false, keepsPriorRate: false }, payPeriodStart: "2026-12-14", shifts: [s("2026-12-19", "09:00", "14:00")] }) },
  { id: "H2", slice: "H", text: "Retail full time adult apprentice (aged 30 when the apprenticeship started in 2025), 3 year apprenticeship, second year, NSW. Sunday 20 Dec 2026 10:00-14:00, no break. Wages for this shift only.", input: w({ awardCode: R, employmentType: "fullTime", apprentice: { schemeId: "threeYearFrom2014", year: 2, adultApprentice: true, keepsPriorRate: false }, payPeriodStart: "2026-12-14", shifts: [s("2026-12-20", "10:00", "14:00")] }) },
  { id: "H3", slice: "H", text: "Retail full time Level 1 adult, NSW. Monday 14 Dec 2026 09:00-17:30 with a 30 minute unpaid break, performing Level 5 duties from 10:00 to 13:00. Wages for this shift only.", input: w({ awardCode: R, employmentType: "fullTime", payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "09:00", "17:30", { unpaidBreakMinutes: 30, higherDuties: { classificationId: "L5", startTime: "10:00", endTime: "13:00" } })] }) },
  { id: "H4", slice: "H", text: "Retail casual Level 1 adult, NSW. Tuesday 15 Dec 2026 16:00-21:00, no break, performing Level 5 duties from 19:00 to 20:30.", input: w({ awardCode: R, employmentType: "casual", payPeriodStart: "2026-12-14", shifts: [s("2026-12-15", "16:00", "21:00", { higherDuties: { classificationId: "L5", startTime: "19:00", endTime: "20:30" } })] }) },
  { id: "H5", slice: "H", text: "Retail full time Level 1 adult, NSW. Monday 14 Dec 2026 08:00-16:30 with 30 minute unpaid break (completed roster), then recalled to work 19:00-20:00 that evening (travel time from home and back not known, assume under 3 hours). Wages for both shifts only. Treat the recall hour as ordinary time.", input: w({ awardCode: R, employmentType: "fullTime", payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "08:00", "16:30", { unpaidBreakMinutes: 30 }), s("2026-12-14", "19:00", "20:00", { recall: {} })] }) },
  { id: "H6", slice: "H", text: "Retail casual Level 1 adult, NSW. Sunday 20 Dec 2026, not rostered, recalled to work 11:00-13:00; left home 10:30 and got back 15:00 (4.5 hours home to home).", input: w({ awardCode: R, employmentType: "casual", payPeriodStart: "2026-12-14", shifts: [s("2026-12-20", "11:00", "13:00", { recall: { homeToHomeMinutes: 270 } })] }) },
  { id: "H7", slice: "H", text: "Fast Food casual Level 1, born 1 March 2010 (aged 16), NSW. Sunday 20 Dec 2026 10:00-12:00 (short shift, minimum engagement applies).", input: w({ awardCode: F, employmentType: "casual", dateOfBirth: "2010-03-01", payPeriodStart: "2026-12-14", shifts: [s("2026-12-20", "10:00", "12:00")] }) },
  { id: "H8", slice: "H", text: "Retail part time Level 1 adult, 20 guaranteed hours, NSW. Monday 14 Dec 2026 19:00-20:30 (short shift, minimum engagement applies, top up paid as if the person kept working on).", input: w({ awardCode: R, employmentType: "partTime", contractedWeeklyHours: 20, payPeriodStart: "2026-12-14", shifts: [s("2026-12-14", "19:00", "20:30")] }) },

  // ---------- I: pay period straddles and midnight ----------
  { id: "I1", slice: "I", text: "Retail casual Level 1, born 1 March 2011 (aged 16 in late 2027), NSW. Pay period (roster week) starts Monday 29 Nov 2027. Shifts Monday 29 Nov 2027 10:00-14:00 and Thursday 2 Dec 2027 10:00-14:00. Rate changes take effect from the first full pay period starting on or after the operative date; check which junior percentage (the award publishes phased junior percentages) applies to the whole week. Adult rates as in force 1 Dec 2026.", input: w({ awardCode: R, employmentType: "casual", dateOfBirth: "2011-03-01", payPeriodStart: "2027-11-29", shifts: [s("2027-11-29", "10:00", "14:00"), s("2027-12-02", "10:00", "14:00")] }) },
  { id: "I2", slice: "I", text: "Retail casual Level 1, born 1 March 2009 (aged 17), NSW. Pay period starts Monday 7 Dec 2026. Shift Wednesday 9 Dec 10:00-14:00.", input: w({ awardCode: R, employmentType: "casual", dateOfBirth: "2009-03-01", payPeriodStart: "2026-12-07", shifts: [s("2026-12-09", "10:00", "14:00")] }) },
  { id: "I3", slice: "I", text: "Fast Food casual Level 1, born 1 March 2011 (aged 16 in mid 2027), NSW. Pay period starts Monday 28 June 2027. Shifts Monday 28 June 10:00-14:00 and Thursday 1 July 2027 10:00-14:00. Use the award's published junior phases; adult rates as in force 1 Dec 2026.", input: w({ awardCode: F, employmentType: "casual", dateOfBirth: "2011-03-01", payPeriodStart: "2027-06-28", shifts: [s("2027-06-28", "10:00", "14:00"), s("2027-07-01", "10:00", "14:00")] }) },
  { id: "I4", slice: "I", text: "Fast Food casual Level 1 adult, NSW. Friday 18 Dec 2026 22:00 to Saturday 19 Dec 03:00, no break.", input: w({ awardCode: F, employmentType: "casual", payPeriodStart: "2026-12-14", shifts: [s("2026-12-18", "22:00", "03:00")] }) },
  { id: "I5", slice: "I", text: "Fast Food casual Level 2 adult, NSW. Saturday 19 Dec 2026 22:00 to Sunday 20 Dec 02:00, no break.", input: w({ awardCode: F, employmentType: "casual", classificationId: "L2", payPeriodStart: "2026-12-14", shifts: [s("2026-12-19", "22:00", "02:00")] }) },
  { id: "I6", slice: "I", text: "Fast Food casual Level 1 adult, NSW. Saturday 3 Oct 2026 22:00 to Sunday 4 Oct 06:00 by the clock, no break. NSW daylight saving starts at 2:00am on Sunday 4 Oct 2026 (clocks go forward to 3:00am). Pay for the time actually worked. Pay period starts Mon 28 Sep.", input: w({ awardCode: F, employmentType: "casual", payPeriodStart: "2026-09-28", shifts: [s("2026-10-03", "22:00", "06:00")] }) },
  { id: "I7", slice: "I", text: "Fast Food casual Level 1 adult, NSW. Saturday 3 Apr 2027 22:00 to Sunday 4 Apr 06:00 by the clock, no break. NSW daylight saving ends at 3:00am on Sunday 4 Apr 2027 (clocks go back to 2:00am). Pay for the time actually worked. Pay period starts Mon 29 Mar 2027. Note: check whether Saturday 3 Apr 2027 or Sunday 4 Apr 2027 is a NSW public holiday (Easter 2027). Adult rates as in force 1 Dec 2026.", input: w({ awardCode: F, employmentType: "casual", payPeriodStart: "2027-03-29", shifts: [s("2027-04-03", "22:00", "06:00")] }) },
];

export interface AuditExpected {
  wagesCents: number;
  overtimeHours: number;
  topUpHours: number;
  allowanceCents: number;
  superCents: number;
}

// Agreed figures per scenario: wages before allowances, overtime and topped
// up hours, allowances and super
export const AUDIT_EXPECTED: Record<string, AuditExpected> = {
  A1: { wagesCents: 21338, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2561 },
  A2: { wagesCents: 21668, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2600 },
  A3: { wagesCents: 25295, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3035 },
  A4: { wagesCents: 17889, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2147 },
  A5: { wagesCents: 36754, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 4410 },
  A6: { wagesCents: 16995, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2039 },
  A7: { wagesCents: 14725, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1767 },
  A8: { wagesCents: 20858, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2503 },
  A9: { wagesCents: 22088, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2651 },
  A10: { wagesCents: 17946, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2154 },
  A11: { wagesCents: 22703, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2724 },
  A12: { wagesCents: 16345, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1961 },
  B1: { wagesCents: 5005, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 601 },
  B2: { wagesCents: 8346, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1002 },
  B3: { wagesCents: 10242, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1229 },
  B4: { wagesCents: 9735, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1168 },
  B5: { wagesCents: 10430, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1252 },
  B6: { wagesCents: 11555, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1387 },
  B7: { wagesCents: 12515, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1502 },
  B8: { wagesCents: 14725, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1767 },
  B9: { wagesCents: 15300, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1836 },
  B10: { wagesCents: 6672, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 801 },
  B11: { wagesCents: 6592, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 791 },
  B12: { wagesCents: 13255, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1591 },
  B13: { wagesCents: 10430, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1252 },
  C1: { wagesCents: 25029, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3003 },
  C2: { wagesCents: 27810, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3337 },
  C3: { wagesCents: 27811, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3337 },
  C4: { wagesCents: 33025, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3963 },
  C5: { wagesCents: 24334, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2920 },
  C6: { wagesCents: 25029, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3003 },
  C7: { wagesCents: 27810, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3337 },
  C8: { wagesCents: 27810, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3337 },
  C9: { wagesCents: 27810, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3337 },
  C10: { wagesCents: 13905, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1669 },
  C11: { wagesCents: 55620, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 6674 },
  C12: { wagesCents: 21414, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2570 },
  C13: { wagesCents: 13905, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1669 },
  C14: { wagesCents: 50058, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 6007 },
  D1: { wagesCents: 63963, overtimeHours: 2, topUpHours: 0, allowanceCents: 0, superCents: 6674 },
  D2: { wagesCents: 114021, overtimeHours: 2, topUpHours: 0, allowanceCents: 0, superCents: 12681 },
  D3: { wagesCents: 73697, overtimeHours: 4, topUpHours: 0, allowanceCents: 0, superCents: 6674 },
  D4: { wagesCents: 19467, overtimeHours: 2, topUpHours: 0, allowanceCents: 0, superCents: 1335 },
  D5: { wagesCents: 25029, overtimeHours: 2, topUpHours: 0, allowanceCents: 0, superCents: 2002 },
  D6: { wagesCents: 42758, overtimeHours: 1, topUpHours: 0, allowanceCents: 0, superCents: 4380 },
  D7: { wagesCents: 98726, overtimeHours: 1, topUpHours: 0, allowanceCents: 0, superCents: 11346 },
  D8: { wagesCents: 141832, overtimeHours: 2, topUpHours: 0, allowanceCents: 0, superCents: 15852 },
  D9: { wagesCents: 123757, overtimeHours: 4, topUpHours: 0, allowanceCents: 0, superCents: 12682 },
  D10: { wagesCents: 31287, overtimeHours: 3, topUpHours: 0, allowanceCents: 0, superCents: 2253 },
  D11: { wagesCents: 22248, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2670 },
  E1: { wagesCents: 36848, overtimeHours: 1.5, topUpHours: 0, allowanceCents: 0, superCents: 3671 },
  E2: { wagesCents: 104288, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 12515 },
  E3: { wagesCents: 114021, overtimeHours: 6, topUpHours: 0, allowanceCents: 0, superCents: 10012 },
  E4: { wagesCents: 127926, overtimeHours: 4, topUpHours: 0, allowanceCents: 0, superCents: 12681 },
  E5: { wagesCents: 66744, overtimeHours: 5, topUpHours: 0, allowanceCents: 0, superCents: 5006 },
  E6: { wagesCents: 16339, overtimeHours: 1.25, topUpHours: 0, allowanceCents: 0, superCents: 1335 },
  E7: { wagesCents: 141832, overtimeHours: 2, topUpHours: 0, allowanceCents: 0, superCents: 15852 },
  E8: { wagesCents: 130707, overtimeHours: 8, topUpHours: 0, allowanceCents: 0, superCents: 10679 },
  E9: { wagesCents: 147250, overtimeHours: 6, topUpHours: 0, allowanceCents: 0, superCents: 13429 },
  F1: { wagesCents: 50753, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 6090 },
  F2: { wagesCents: 36848, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 4422 },
  F3: { wagesCents: 25029, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3003 },
  F4: { wagesCents: 28923, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3471 },
  F5: { wagesCents: 38239, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 4589 },
  F6: { wagesCents: 44775, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 5373 },
  F7: { wagesCents: 50059, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 6007 },
  F8: { wagesCents: 25029, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3003 },
  F9: { wagesCents: 28922, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3471 },
  F10: { wagesCents: 33372, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 4005 },
  F11: { wagesCents: 39490, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 4739 },
  F12: { wagesCents: 194395, overtimeHours: 12, topUpHours: 0, allowanceCents: 0, superCents: 16486 },
  G1: { wagesCents: 105680, overtimeHours: 0, topUpHours: 0, allowanceCents: 5566, superCents: 13272 },
  G2: { wagesCents: 33372, overtimeHours: 0, topUpHours: 0, allowanceCents: 384, superCents: 4005 },
  G3: { wagesCents: 13905, overtimeHours: 0, topUpHours: 0, allowanceCents: 388, superCents: 1715 },
  G4: { wagesCents: 13905, overtimeHours: 0, topUpHours: 0, allowanceCents: 3504, superCents: 1729 },
  G5: { wagesCents: 13905, overtimeHours: 0, topUpHours: 0, allowanceCents: 6243, superCents: 2243 },
  G6: { wagesCents: 128761, overtimeHours: 4.9, topUpHours: 0, allowanceCents: 4683, superCents: 12681 },
  G7: { wagesCents: 114021, overtimeHours: 2, topUpHours: 0, allowanceCents: 2375, superCents: 12681 },
  H1: { wagesCents: 9206, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1105 },
  H2: { wagesCents: 16686, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2002 },
  H3: { wagesCents: 24528, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2943 },
  H4: { wagesCents: 20109, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2413 },
  H5: { wagesCents: 34763, overtimeHours: 1, topUpHours: 2, allowanceCents: 0, superCents: 2670 },
  H6: { wagesCents: 21901, overtimeHours: 0, topUpHours: 2.5, allowanceCents: 0, superCents: 1168 },
  H7: { wagesCents: 6260, overtimeHours: 0, topUpHours: 1, allowanceCents: 0, superCents: 751 },
  H8: { wagesCents: 11124, overtimeHours: 0, topUpHours: 1.5, allowanceCents: 0, superCents: 834 },
  I1: { wagesCents: 13910, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1669 },
  I2: { wagesCents: 8345, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1001 },
  I3: { wagesCents: 13910, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1669 },
  I4: { wagesCents: 20024, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2403 },
  I5: { wagesCents: 19143, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2297 },
  I6: { wagesCents: 29201, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3504 },
  I7: { wagesCents: 37544, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 4505 },
};

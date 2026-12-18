// Engine audit gate for the Restaurant (MA000119) and Hospitality (MA000009)
// awards (Ticket 7 push 3B, 19 Dec 2026). Each scenario was hand costed from
// the award text and pay guide by two agents that never saw the engine code.
// The text is what they were given. AUDIT_3B_EXPECTED holds the agreed
// figures; see the push 3B audit notes at the end of sources.md.
import type { WeekCostInput, WeekShiftInput } from "./week-cost.ts";
import type { AuditScenario } from "./oracle-audit-scenarios.ts";

const R = "MA000119" as const;
const H = "MA000009" as const;
const ADULT = "1995-01-15";

function s(date: string, start: string, end: string, extra: Partial<WeekShiftInput> = {}): WeekShiftInput {
  return { shiftDate: date, startTime: start, endTime: end, ...extra };
}

function w(partial: Partial<WeekCostInput> & Pick<WeekCostInput, "awardCode" | "employmentType" | "shifts">): WeekCostInput {
  return {
    classificationId: "L3",
    payPeriodStart: "2026-12-14",
    dateOfBirth: ADULT,
    startDate: "2024-01-01",
    jurisdiction: "NSW",
    ...partial,
  };
}

const monToFri = (start: string, end: string, extra: Partial<WeekShiftInput> = {}) =>
  ["14", "15", "16", "17", "18"].map(d => s(`2026-12-${d}`, start, end, extra));

export const AUDIT_3B_SCENARIOS: AuditScenario[] = [
  // ---------- RA: Restaurant levels, juniors, public holidays ----------
  { id: "RA1", slice: "RA", text: "Restaurant casual Introductory level, adult, NSW. Sunday 20 Dec 2026 10:00-15:00, no break.", input: w({ awardCode: R, employmentType: "casual", classificationId: "intro", shifts: [s("2026-12-20", "10:00", "15:00")] }) },
  { id: "RA2", slice: "RA", text: "Restaurant casual Level 3, adult, NSW. Sunday 20 Dec 2026 10:00-15:00, no break.", input: w({ awardCode: R, employmentType: "casual", shifts: [s("2026-12-20", "10:00", "15:00")] }) },
  { id: "RA3", slice: "RA", text: "Restaurant part time Level 5, adult, NSW. Saturday 19 Dec 2026 09:00-14:00, no break. Only shift of the week.", input: w({ awardCode: R, employmentType: "partTime", classificationId: "L5", shifts: [s("2026-12-19", "09:00", "14:00")] }) },
  { id: "RA4", slice: "RA", text: "Restaurant full time Level 6, adult, NSW. Friday 25 Dec 2026 (Christmas Day, a public holiday) 09:00-14:00, no break. Pay period starts Monday 21 Dec. Only shift of the week.", input: w({ awardCode: R, employmentType: "fullTime", classificationId: "L6", payPeriodStart: "2026-12-21", shifts: [s("2026-12-25", "09:00", "14:00")] }) },
  { id: "RA5", slice: "RA", text: "Restaurant casual Level 1, born 1 March 2010 (aged 16), NSW. Monday 14 Dec 2026 16:00-19:00, no break.", input: w({ awardCode: R, employmentType: "casual", classificationId: "L1", dateOfBirth: "2010-03-01", shifts: [s("2026-12-14", "16:00", "19:00")] }) },
  { id: "RA6", slice: "RA", text: "Restaurant casual Level 2, born 1 March 2009 (aged 17), does not serve alcohol, NSW. Saturday 19 Dec 2026 10:00-14:00, no break.", input: w({ awardCode: R, employmentType: "casual", classificationId: "L2", dateOfBirth: "2009-03-01", shifts: [s("2026-12-19", "10:00", "14:00")] }) },
  { id: "RA7", slice: "RA", text: "Restaurant casual Level 2, born 1 March 2009 (aged 17), serves alcohol to tables, NSW. Saturday 19 Dec 2026 10:00-14:00, no break.", input: w({ awardCode: R, employmentType: "casual", classificationId: "L2", dateOfBirth: "2009-03-01", servesAlcohol: true, shifts: [s("2026-12-19", "10:00", "14:00")] }) },
  { id: "RA8", slice: "RA", text: "Restaurant casual Level 4, born 1 March 2007 (aged 19), not trade qualified, does not serve alcohol, NSW. Sunday 20 Dec 2026 10:00-14:00, no break.", input: w({ awardCode: R, employmentType: "casual", classificationId: "L4", dateOfBirth: "2007-03-01", shifts: [s("2026-12-20", "10:00", "14:00")] }) },
  { id: "RA9", slice: "RA", text: "Restaurant part time Level 2, born 1 March 2008 (aged 18), does not serve alcohol, NSW. Wednesday 16 Dec 2026 22:00 to Thursday 17 Dec 01:30, no break. Only shift of the week. Include the late night and early morning amounts.", input: w({ awardCode: R, employmentType: "partTime", classificationId: "L2", dateOfBirth: "2008-03-01", shifts: [s("2026-12-16", "22:00", "01:30")] }) },
  { id: "RA10", slice: "RA", text: "Restaurant casual Level 3, adult, SA. Thursday 24 Dec 2026 (Christmas Eve; in SA 7pm to midnight is a public holiday) 17:00-22:00, no break. Pay period starts Monday 21 Dec.", input: w({ awardCode: R, employmentType: "casual", jurisdiction: "SA", payPeriodStart: "2026-12-21", shifts: [s("2026-12-24", "17:00", "22:00")] }) },
  { id: "RA11", slice: "RA", text: "Restaurant casual Level 1, adult, VIC. Saturday 26 Dec 2026 (Boxing Day, a public holiday in VIC) 10:00-14:00, no break. Pay period starts Monday 21 Dec.", input: w({ awardCode: R, employmentType: "casual", classificationId: "L1", jurisdiction: "VIC", payPeriodStart: "2026-12-21", shifts: [s("2026-12-26", "10:00", "14:00")] }) },
  { id: "RA12", slice: "RA", text: "Restaurant casual Level 1, born 1 March 2006 (aged 20), NSW. Monday 14 Dec 2026 10:00-14:00, no break.", input: w({ awardCode: R, employmentType: "casual", classificationId: "L1", dateOfBirth: "2006-03-01", shifts: [s("2026-12-14", "10:00", "14:00")] }) },
  { id: "RA13", slice: "RA", text: "Restaurant full time cooking apprentice, second year of a 4 year apprenticeship, born 1 March 2008 (aged 18, started the apprenticeship at 17, not an adult apprentice), NSW. Sunday 20 Dec 2026 10:00-16:00, no break. Only shift of the week.", input: w({ awardCode: R, employmentType: "fullTime", classificationId: "L4", dateOfBirth: "2008-03-01", apprentice: { schemeId: "cookingFourYear", year: 2, adultApprentice: false, keepsPriorRate: false }, shifts: [s("2026-12-20", "10:00", "16:00")] }) },

  // ---------- RB: Restaurant overtime, minimums, flat amounts, allowances ----------
  { id: "RB1", slice: "RB", text: "Restaurant full time Level 3, adult, NSW. Saturday 19 Dec 2026 07:00-21:00, no break. Only shift of the week.", input: w({ awardCode: R, employmentType: "fullTime", shifts: [s("2026-12-19", "07:00", "21:00")] }) },
  { id: "RB2", slice: "RB", text: "Restaurant casual Level 3, adult, NSW. Monday 14 Dec 2026 07:00-19:30, no break. Only shift of the week.", input: w({ awardCode: R, employmentType: "casual", shifts: [s("2026-12-14", "07:00", "19:30")] }) },
  { id: "RB3", slice: "RB", text: "Restaurant part time Level 2, adult, NSW, no roster cycle averaging (38 hours a week). Monday 14 to Friday 18 Dec 2026, 09:00-17:00 each day, no breaks (40 hours, all rostered).", input: w({ awardCode: R, employmentType: "partTime", classificationId: "L2", shifts: monToFri("09:00", "17:00") }) },
  { id: "RB4", slice: "RB", text: "Restaurant full time Level 3, adult, NSW. Monday 14 Dec 2026 07:00-20:00 and Tuesday 15 Dec 2026 03:00-09:00, no breaks. The Tuesday start was rostered and they did not get 8 hours off after Monday's overtime.", input: w({ awardCode: R, employmentType: "fullTime", shifts: [s("2026-12-14", "07:00", "20:00"), s("2026-12-15", "03:00", "09:00")] }) },
  { id: "RB5", slice: "RB", text: "Restaurant casual Level 3, adult, NSW. Sunday 20 Dec 2026 08:00-21:00, no break. Only shift of the week.", input: w({ awardCode: R, employmentType: "casual", shifts: [s("2026-12-20", "08:00", "21:00")] }) },
  { id: "RB6", slice: "RB", text: "Restaurant full time Level 4, adult, NSW. Friday 25 Dec 2026 (Christmas Day, a public holiday) 07:00-20:00, no break. Pay period starts Monday 21 Dec. Only shift of the week.", input: w({ awardCode: R, employmentType: "fullTime", classificationId: "L4", payPeriodStart: "2026-12-21", shifts: [s("2026-12-25", "07:00", "20:00")] }) },
  { id: "RB7", slice: "RB", text: "Restaurant part time Level 3, adult, NSW. Saturday 19 Dec 2026 10:00-13:00, no break, worked on their rostered day off. Only shift of the week.", input: w({ awardCode: R, employmentType: "partTime", shifts: [s("2026-12-19", "10:00", "13:00", { rosteredDayOff: true })] }) },
  { id: "RB8", slice: "RB", text: "Restaurant full time Level 3, adult, NSW. Friday 18 Dec 2026 22:00 to Saturday 19 Dec 05:00, no break. Only shift of the week. Include the late night and early morning amounts.", input: w({ awardCode: R, employmentType: "fullTime", shifts: [s("2026-12-18", "22:00", "05:00")] }) },
  { id: "RB9", slice: "RB", text: "Restaurant casual Level 1, adult, NSW. Tuesday 15 Dec 2026 21:00 to Wednesday 16 Dec 02:30, no break. Include the late night and early morning amounts.", input: w({ awardCode: R, employmentType: "casual", classificationId: "L1", shifts: [s("2026-12-15", "21:00", "02:30")] }) },
  { id: "RB10", slice: "RB", text: "Restaurant full time Level 3, adult, NSW. Monday 14 Dec 2026 split shift: 09:00-12:00 and 17:00-21:00, no breaks. Only work of the week. Include any split shift allowance.", input: w({ awardCode: R, employmentType: "fullTime", shifts: [s("2026-12-14", "09:00", "12:00"), s("2026-12-14", "17:00", "21:00")] }) },
  { id: "RB11", slice: "RB", text: "Restaurant part time Level 2, adult, NSW. Monday 14 Dec 2026 10:00-12:00, no break. Only shift of the week.", input: w({ awardCode: R, employmentType: "partTime", classificationId: "L2", shifts: [s("2026-12-14", "10:00", "12:00")] }) },
  { id: "RB12", slice: "RB", text: "Restaurant casual Level 2, adult, NSW. Wednesday 16 Dec 2026 10:00-11:00, no break.", input: w({ awardCode: R, employmentType: "casual", classificationId: "L2", shifts: [s("2026-12-16", "10:00", "11:00")] }) },
  { id: "RB13", slice: "RB", text: "Restaurant full time Level 3 cook who must provide their own tools, adult, NSW. Monday 14 to Friday 18 Dec 2026, 09:00-15:00 each day, no breaks. Include the tool allowance.", input: w({ awardCode: R, employmentType: "fullTime", personAllowances: { providesOwnTools: true }, shifts: monToFri("09:00", "15:00") }) },
  { id: "RB14", slice: "RB", text: "Restaurant full time Level 3, adult, NSW. Monday 14 Dec 2026 07:00-21:00, no break. Only shift of the week. The overtime was not notified the day before and no meal was supplied: include any overtime meal allowance.", input: w({ awardCode: R, employmentType: "fullTime", shifts: [s("2026-12-14", "07:00", "21:00", { overtimeMealEligible: true })] }) },
  { id: "RB15", slice: "RB", text: "Restaurant full time Level 1, adult, NSW. Monday 14 Dec 2026 09:00-17:00, no break, doing Level 3 duties from 09:00 to 11:00. Only shift of the week.", input: w({ awardCode: R, employmentType: "fullTime", classificationId: "L1", shifts: [s("2026-12-14", "09:00", "17:00", { higherDuties: { classificationId: "L3", startTime: "09:00", endTime: "11:00" } })] }) },

  // ---------- HA: Hospitality levels, juniors, office, casino, apprentices ----------
  { id: "HA1", slice: "HA", text: "Hospitality casual Level 4 cook grade 3 (tradesperson), born 1 March 2009 (aged 17), NSW. Monday 14 Dec 2026 10:00-14:00, no break.", input: w({ awardCode: H, employmentType: "casual", classificationId: "L4trade", dateOfBirth: "2009-03-01", shifts: [s("2026-12-14", "10:00", "14:00")] }) },
  { id: "HA2", slice: "HA", text: "Hospitality casual Level 2 clerical or front office grade 1, born 1 March 2010 (aged 16), NSW. Saturday 19 Dec 2026 10:00-14:00, no break.", input: w({ awardCode: H, employmentType: "casual", classificationId: "L2office", dateOfBirth: "2010-03-01", shifts: [s("2026-12-19", "10:00", "14:00")] }) },
  { id: "HA3", slice: "HA", text: "Hospitality casual casino Level 3A (table gaming grade 2), born 1 March 2007 (aged 19), NSW. Sunday 20 Dec 2026 10:00-14:00, no break.", input: w({ awardCode: H, employmentType: "casual", classificationId: "casinoL3A", dateOfBirth: "2007-03-01", shifts: [s("2026-12-20", "10:00", "14:00")] }) },
  { id: "HA4", slice: "HA", text: "Hospitality part time Level 3 storeperson engaged solely to drive a fork-lift (all purpose fork-lift allowance applies), adult, NSW. Sunday 20 Dec 2026 10:00-15:00, no break. Only shift of the week.", input: w({ awardCode: H, employmentType: "partTime", classificationId: "L3forkLift", shifts: [s("2026-12-20", "10:00", "15:00")] }) },
  { id: "HA5", slice: "HA", text: "Hospitality casual Level 5 supervisor, adult, NSW. Sunday 20 Dec 2026 10:00-15:00, no break.", input: w({ awardCode: H, employmentType: "casual", classificationId: "L5", shifts: [s("2026-12-20", "10:00", "15:00")] }) },
  { id: "HA6", slice: "HA", text: "Hospitality casual Level 1, born 1 March 2008 (aged 18), sells and serves alcohol, NSW. Monday 14 Dec 2026 17:00-21:00, no break. Include the evening amount.", input: w({ awardCode: H, employmentType: "casual", classificationId: "L1", dateOfBirth: "2008-03-01", servesAlcohol: true, shifts: [s("2026-12-14", "17:00", "21:00")] }) },
  { id: "HA7", slice: "HA", text: "Hospitality full time Level 6 cook grade 5, adult, NSW, works 5 days of 7 hours 36 minutes (7.6 ordinary hours a day). Friday 25 Dec 2026 (Christmas Day, a public holiday) 08:00-16:00, no break. Pay period starts Monday 21 Dec. Only shift of the week.", input: w({ awardCode: H, employmentType: "fullTime", classificationId: "L6", fullTimeDailyOrdinaryHours: 7.6, payPeriodStart: "2026-12-21", shifts: [s("2026-12-25", "08:00", "16:00")] }) },
  { id: "HA8", slice: "HA", text: "Hospitality casual Introductory level, adult, NT. Thursday 31 Dec 2026 (New Year's Eve; in NT 7pm to midnight is a public holiday) 17:00-23:00, no break. Pay period starts Monday 28 Dec. Include any evening amount.", input: w({ awardCode: H, employmentType: "casual", classificationId: "intro", jurisdiction: "NT", payPeriodStart: "2026-12-28", shifts: [s("2026-12-31", "17:00", "23:00")] }) },
  { id: "HA9", slice: "HA", text: "Hospitality part time waiting apprentice, in the third 6 months (months 13 to 18) of the 2 year waiting apprenticeship, born 1 March 2007 (aged 19, started at 18, not an adult apprentice), NSW. Monday 14 Dec 2026 10:00-15:00, no break. Only shift of the week.", input: w({ awardCode: H, employmentType: "partTime", classificationId: "L2", dateOfBirth: "2007-03-01", apprentice: { schemeId: "waitingTwoYear", year: 2, stage: 3, adultApprentice: false, keepsPriorRate: false }, shifts: [s("2026-12-14", "10:00", "15:00")] }) },
  { id: "HA10", slice: "HA", text: "Hospitality full time cooking apprentice, first year of a 4 year apprenticeship, adult apprentice (aged 30 when it began in 2026), NSW, 7.6 ordinary hours a day. Saturday 19 Dec 2026 09:00-15:00, no break. Only shift of the week.", input: w({ awardCode: H, employmentType: "fullTime", classificationId: "L4trade", apprentice: { schemeId: "tradeFourYear", year: 1, adultApprentice: true, keepsPriorRate: false }, shifts: [s("2026-12-19", "09:00", "15:00")] }) },
  { id: "HA11", slice: "HA", text: "Hospitality casual Level 3 clerical or front office grade 2, born 1 March 2009 (aged 17), NSW. Wednesday 16 Dec 2026 10:00-14:00, no break.", input: w({ awardCode: H, employmentType: "casual", classificationId: "L3office", dateOfBirth: "2009-03-01", shifts: [s("2026-12-16", "10:00", "14:00")] }) },

  // ---------- HB: Hospitality overtime, minimums, flat amounts, allowances ----------
  { id: "HB1", slice: "HB", text: "Hospitality full time Level 3, adult, NSW, works 5 days of 7 hours 36 minutes (7.6 ordinary hours a day). Monday 14 Dec 2026 07:00-17:00, no break. Only shift of the week.", input: w({ awardCode: H, employmentType: "fullTime", shifts: [s("2026-12-14", "07:00", "17:00")] }) },
  { id: "HB2", slice: "HB", text: "Hospitality full time Level 3, adult, NSW, 38 hours arranged as 4 days of 9.5 ordinary hours. Monday 14 Dec 2026 07:00-17:00, no break. Only shift of the week.", input: w({ awardCode: H, employmentType: "fullTime", fullTimeDailyOrdinaryHours: 9.5, shifts: [s("2026-12-14", "07:00", "17:00")] }) },
  { id: "HB3", slice: "HB", text: "Hospitality full time Level 3, adult, NSW, 7.6 ordinary hours a day. Saturday 19 Dec 2026 09:00-19:00, no break. Only shift of the week.", input: w({ awardCode: H, employmentType: "fullTime", shifts: [s("2026-12-19", "09:00", "19:00")] }) },
  { id: "HB4", slice: "HB", text: "Hospitality casual Level 3, adult, NSW. Saturday 19 Dec 2026 06:00-19:00, no break. Only shift of the week.", input: w({ awardCode: H, employmentType: "casual", shifts: [s("2026-12-19", "06:00", "19:00")] }) },
  { id: "HB5", slice: "HB", text: "Hospitality part time Level 2, adult, NSW, no roster cycle averaging (38 hours a week). Monday 14 to Friday 18 Dec 2026, 08:00-16:00 each day, no breaks (40 hours, all rostered).", input: w({ awardCode: H, employmentType: "partTime", classificationId: "L2", shifts: monToFri("08:00", "16:00") }) },
  { id: "HB6", slice: "HB", text: "Hospitality full time Level 3, adult, NSW, 38 hours averaged so days up to 11.5 ordinary hours. Monday 14 Dec 2026 07:00-20:00 and Tuesday 15 Dec 2026 03:00-09:00, no breaks. Include evening and night amounts.", input: w({ awardCode: H, employmentType: "fullTime", fullTimeDailyOrdinaryHours: 11.5, shifts: [s("2026-12-14", "07:00", "20:00"), s("2026-12-15", "03:00", "09:00")] }) },
  { id: "HB7", slice: "HB", text: "Hospitality part time Level 3, adult, NSW. Monday 14 Dec 2026 09:00-12:00, no break, worked on their rostered day off. Only shift of the week.", input: w({ awardCode: H, employmentType: "partTime", shifts: [s("2026-12-14", "09:00", "12:00", { rosteredDayOff: true })] }) },
  { id: "HB8", slice: "HB", text: "Hospitality full time Level 3, adult, NSW, 7.6 ordinary hours a day. Monday 14 Dec 2026 split shift: 07:00-10:00 and 12:30-16:30, no breaks. Only work of the week. Include any split shift allowance.", input: w({ awardCode: H, employmentType: "fullTime", shifts: [s("2026-12-14", "07:00", "10:00"), s("2026-12-14", "12:30", "16:30")] }) },
  { id: "HB9", slice: "HB", text: "Hospitality part time Level 2, adult, NSW. Monday 14 Dec 2026 split shift: 07:00-10:00 and 14:00-16:00, no breaks. Only work of the week. Include any split shift allowance.", input: w({ awardCode: H, employmentType: "partTime", classificationId: "L2", shifts: [s("2026-12-14", "07:00", "10:00"), s("2026-12-14", "14:00", "16:00")] }) },
  { id: "HB10", slice: "HB", text: "Hospitality casual Level 3, adult, NSW, holds a first aid qualification and is appointed to do first aid. Monday 14 to Friday 18 Dec 2026, 10:00-14:00 each day, no breaks. Include the first aid allowance.", input: w({ awardCode: H, employmentType: "casual", personAllowances: { hasFirstAid: true }, shifts: monToFri("10:00", "14:00") }) },
  { id: "HB11", slice: "HB", text: "Hospitality full time Level 3 cook, adult, NSW, 7.6 ordinary hours a day, appointed first aider and must provide their own tools. Monday 14 to Friday 18 Dec 2026, 09:00-16:30 each day, no breaks. Include the first aid and tool allowances.", input: w({ awardCode: H, employmentType: "fullTime", personAllowances: { hasFirstAid: true, providesOwnTools: true }, shifts: monToFri("09:00", "16:30") }) },
  { id: "HB12", slice: "HB", text: "Hospitality casual Level 1 at a motel, adult, NSW, launders their own uniform (one uniform per day worked). Monday 14 to Thursday 17 Dec 2026, 10:00-14:00 each day, no breaks. Include the laundry allowance.", input: w({ awardCode: H, employmentType: "casual", classificationId: "L1", personAllowances: { launders: true, laundryArrangement: "motel" }, shifts: ["14", "15", "16", "17"].map(d => s(`2026-12-${d}`, "10:00", "14:00")) }) },
  { id: "HB13", slice: "HB", text: "Hospitality part time Level 1 for a catering employer, adult, NSW, launders their own uniform (one uniform per day worked). Monday 14, Tuesday 15 and Wednesday 16 Dec 2026, 10:00-14:00 each day, no breaks. Include the laundry allowance.", input: w({ awardCode: H, employmentType: "partTime", classificationId: "L1", personAllowances: { launders: true, laundryArrangement: "catering" }, shifts: ["14", "15", "16"].map(d => s(`2026-12-${d}`, "10:00", "14:00")) }) },
  { id: "HB14", slice: "HB", text: "Hospitality full time Level 2, adult, NSW, 7.6 ordinary hours a day. Friday 25 Dec 2026 (Christmas Day, a public holiday) 10:00-13:00, no break. Pay period starts Monday 21 Dec. Only shift of the week.", input: w({ awardCode: H, employmentType: "fullTime", classificationId: "L2", payPeriodStart: "2026-12-21", shifts: [s("2026-12-25", "10:00", "13:00")] }) },
  { id: "HB15", slice: "HB", text: "Hospitality casual Level 2, adult, NSW. Friday 25 Dec 2026 (Christmas Day, a public holiday) 10:00-11:30, no break. Pay period starts Monday 21 Dec.", input: w({ awardCode: H, employmentType: "casual", classificationId: "L2", payPeriodStart: "2026-12-21", shifts: [s("2026-12-25", "10:00", "11:30")] }) },
  { id: "HB16", slice: "HB", text: "Hospitality part time Level 4, adult, NSW. Wednesday 16 Dec 2026 23:00 to Thursday 17 Dec 02:00, no break. Only shift of the week. Include the evening and night amounts.", input: w({ awardCode: H, employmentType: "partTime", classificationId: "L4", shifts: [s("2026-12-16", "23:00", "02:00")] }) },
  { id: "HB17", slice: "HB", text: "Hospitality full time Level 1, adult, NSW, 7.6 ordinary hours a day. Monday 14 Dec 2026 09:00-16:30, no break, doing Level 3 duties from 09:00 to 10:30 only. Only shift of the week.", input: w({ awardCode: H, employmentType: "fullTime", classificationId: "L1", shifts: [s("2026-12-14", "09:00", "16:30", { higherDuties: { classificationId: "L3", startTime: "09:00", endTime: "10:30" } })] }) },
  { id: "HB18", slice: "HB", text: "Hospitality full time Level 3, adult, NSW, 7.6 ordinary hours a day. Monday 14 Dec 2026 07:00-20:00, no break. Only shift of the week. The overtime was not notified the day before and no meal was supplied: include any overtime meal allowance. Include any evening amount.", input: w({ awardCode: H, employmentType: "fullTime", shifts: [s("2026-12-14", "07:00", "20:00", { overtimeMealEligible: true })] }) },
];

export const AUDIT_3B_EXPECTED: Record<string, {
  wagesCents: number;
  overtimeHours: number;
  topUpHours: number;
  allowanceCents: number;
  superCents: number;
}> = {
  RA1: { wagesCents: 19305, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2317 },
  RA2: { wagesCents: 24474, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2937 },
  RA3: { wagesCents: 19563, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2348 },
  RA4: { wagesCents: 43375, overtimeHours: 0, topUpHours: 1, allowanceCents: 0, superCents: 5205 },
  RA5: { wagesCents: 4958, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 595 },
  RA6: { wagesCents: 9750, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1170 },
  RA7: { wagesCents: 16248, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1950 },
  RA8: { wagesCents: 17521, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2103 },
  RA9: { wagesCents: 6636, overtimeHours: 0, topUpHours: 0, allowanceCents: 1474, superCents: 973 },
  RA10: { wagesCents: 27971, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3357 },
  RA11: { wagesCents: 26440, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3173 },
  RA12: { wagesCents: 13220, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1586 },
  RA13: { wagesCents: 17226, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2067 },
  RB1: { wagesCents: 52794, overtimeHours: 2.5, topUpHours: 0, allowanceCents: 0, superCents: 4825 },
  RB2: { wagesCents: 44053, overtimeHours: 0.5, topUpHours: 0, allowanceCents: 0, superCents: 5035 },
  RB3: { wagesCents: 111028, overtimeHours: 2, topUpHours: 0, allowanceCents: 0, superCents: 12348 },
  RB4: { wagesCents: 69226, overtimeHours: 7.5, topUpHours: 0, allowanceCents: 0, superCents: 3860 },
  RB5: { wagesCents: 64331, overtimeHours: 1, topUpHours: 0, allowanceCents: 0, superCents: 7048 },
  RB6: { wagesCents: 86141, overtimeHours: 1.5, topUpHours: 0, allowanceCents: 0, superCents: 9144 },
  RB7: { wagesCents: 22376, overtimeHours: 3, topUpHours: 1, allowanceCents: 0, superCents: 0 },
  RB8: { wagesCents: 23075, overtimeHours: 0, topUpHours: 0, allowanceCents: 590, superCents: 2840 },
  RB9: { wagesCents: 18178, overtimeHours: 0, topUpHours: 0, allowanceCents: 1916, superCents: 2411 },
  RB10: { wagesCents: 19579, overtimeHours: 0, topUpHours: 0, allowanceCents: 1120, superCents: 2484 },
  RB11: { wagesCents: 8124, overtimeHours: 0, topUpHours: 1, allowanceCents: 0, superCents: 975 },
  RB12: { wagesCents: 6770, overtimeHours: 0, topUpHours: 1, allowanceCents: 0, superCents: 812 },
  RB13: { wagesCents: 83910, overtimeHours: 0, topUpHours: 0, allowanceCents: 994, superCents: 10069 },
  RB14: { wagesCents: 43354, overtimeHours: 2.5, topUpHours: 0, allowanceCents: 1742, superCents: 3860 },
  RB15: { wagesCents: 22376, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2685 },
  HA1: { wagesCents: 14725, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1767 },
  HA2: { wagesCents: 8934, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1072 },
  HA3: { wagesCents: 18347, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2202 },
  HA4: { wagesCents: 21308, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2557 },
  HA5: { wagesCents: 27388, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3287 },
  HA6: { wagesCents: 13220, overtimeHours: 0, topUpHours: 0, allowanceCents: 590, superCents: 1657 },
  HA7: { wagesCents: 57834, overtimeHours: 0.4, topUpHours: 0, allowanceCents: 0, superCents: 6593 },
  HA8: { wagesCents: 32175, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 3861 },
  HA9: { wagesCents: 14135, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1696 },
  HA10: { wagesCents: 17670, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2120 },
  HA11: { wagesCents: 9090, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 1091 },
  HB1: { wagesCents: 31886, overtimeHours: 2.4, topUpHours: 0, allowanceCents: 0, superCents: 2551 },
  HB2: { wagesCents: 28670, overtimeHours: 0.5, topUpHours: 0, allowanceCents: 0, superCents: 3189 },
  HB3: { wagesCents: 39998, overtimeHours: 2.4, topUpHours: 0, allowanceCents: 0, superCents: 3189 },
  HB4: { wagesCents: 55940, overtimeHours: 1, topUpHours: 0, allowanceCents: 0, superCents: 6042 },
  HB5: { wagesCents: 111028, overtimeHours: 2, topUpHours: 0, allowanceCents: 0, superCents: 12348 },
  HB6: { wagesCents: 55241, overtimeHours: 1.5, topUpHours: 0, allowanceCents: 1768, superCents: 6086 },
  HB7: { wagesCents: 22376, overtimeHours: 3, topUpHours: 1, allowanceCents: 0, superCents: 0 },
  HB8: { wagesCents: 19579, overtimeHours: 0, topUpHours: 0, allowanceCents: 369, superCents: 2394 },
  HB9: { wagesCents: 13540, overtimeHours: 0, topUpHours: 0, allowanceCents: 560, superCents: 1692 },
  HB10: { wagesCents: 69925, overtimeHours: 0, topUpHours: 0, allowanceCents: 1343, superCents: 8552 },
  HB11: { wagesCents: 104890, overtimeHours: 0, topUpHours: 0, allowanceCents: 2337, superCents: 12748 },
  HB12: { wagesCents: 52880, overtimeHours: 0, topUpHours: 0, allowanceCents: 765, superCents: 6346 },
  HB13: { wagesCents: 31728, overtimeHours: 0, topUpHours: 0, allowanceCents: 630, superCents: 3807 },
  HB14: { wagesCents: 36558, overtimeHours: 0, topUpHours: 3, allowanceCents: 0, superCents: 4387 },
  HB15: { wagesCents: 13540, overtimeHours: 0, topUpHours: 0.5, allowanceCents: 0, superCents: 1625 },
  HB16: { wagesCents: 8835, overtimeHours: 0, topUpHours: 0, allowanceCents: 1179, superCents: 1202 },
  HB17: { wagesCents: 20060, overtimeHours: 0, topUpHours: 0, allowanceCents: 0, superCents: 2407 },
  HB18: { wagesCents: 48668, overtimeHours: 5.4, topUpHours: 0, allowanceCents: 1742, superCents: 2551 },
};

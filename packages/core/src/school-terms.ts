// Government school term dates, used to tell the wage engine whether a day is
// a school day for the Retail school student minimum (clause 11.3). A school
// day is Monday to Friday, inside a term, not a listed student free day, and
// not a public holiday.
//
// Checked 17 Dec 2026 by two research agents working apart, from each
// department's own pages. Every date matched. Where a state lists more than
// one start (NSW Eastern and Western divisions, ACT new and continuing
// students), the later start is used, and every listed student free day
// counts as no school, even when only part of the state or some year levels
// get it. Fewer school days means the 3 hour minimum more often, so the
// estimate is never below the real cost. NT's page refused both agents, so
// its dates came from copies of that page and the department's calendar PDFs.

import type { CalendarDate } from "./awards/award-types.ts";
import { holidaysOn, type Jurisdiction } from "./awards/public-holidays.ts";

export interface SchoolTerm {
  firstDay: CalendarDate;
  lastDay: CalendarDate;
}

export interface StateSchoolCalendar {
  terms: SchoolTerm[];
  // Days inside a term with no students, across the state or part of it
  studentFreeDays: CalendarDate[];
  source: string;
}

export const SCHOOL_CALENDARS: Record<Jurisdiction, StateSchoolCalendar> = {
  ACT: {
    source: "https://www.act.gov.au/living-in-the-act/public-holidays-school-terms-and-daylight-saving",
    terms: [
      { firstDay: "2026-02-02", lastDay: "2026-04-02" },
      { firstDay: "2026-04-21", lastDay: "2026-07-03" },
      { firstDay: "2026-07-21", lastDay: "2026-09-25" },
      { firstDay: "2026-10-13", lastDay: "2026-12-18" },
      { firstDay: "2027-02-02", lastDay: "2027-04-09" },
      { firstDay: "2027-04-28", lastDay: "2027-07-02" },
      { firstDay: "2027-07-20", lastDay: "2027-09-24" },
      { firstDay: "2027-10-12", lastDay: "2027-12-17" },
    ],
    studentFreeDays: [],
  },
  NSW: {
    source: "https://education.nsw.gov.au/schooling/calendars/2027",
    terms: [
      // Term 1 is the Western division start, a week after the Eastern
      { firstDay: "2026-02-09", lastDay: "2026-04-02" },
      { firstDay: "2026-04-22", lastDay: "2026-07-03" },
      { firstDay: "2026-07-21", lastDay: "2026-09-25" },
      { firstDay: "2026-10-13", lastDay: "2026-12-17" },
      { firstDay: "2027-02-10", lastDay: "2027-04-09" },
      { firstDay: "2027-04-29", lastDay: "2027-07-02" },
      { firstDay: "2027-07-20", lastDay: "2027-09-24" },
      { firstDay: "2027-10-11", lastDay: "2027-12-17" },
    ],
    studentFreeDays: [],
  },
  NT: {
    source: "https://nt.gov.au/learning/primary-and-secondary-students/school-term-dates-in-nt",
    terms: [
      { firstDay: "2026-01-29", lastDay: "2026-04-02" },
      { firstDay: "2026-04-14", lastDay: "2026-06-19" },
      { firstDay: "2026-07-14", lastDay: "2026-09-18" },
      { firstDay: "2026-10-06", lastDay: "2026-12-10" },
      { firstDay: "2027-01-27", lastDay: "2027-04-02" },
      { firstDay: "2027-04-13", lastDay: "2027-06-18" },
      { firstDay: "2027-07-13", lastDay: "2027-09-17" },
      { firstDay: "2027-10-05", lastDay: "2027-12-09" },
    ],
    studentFreeDays: [],
  },
  QLD: {
    source: "https://education.qld.gov.au/about-us/calendar/term-dates",
    terms: [
      { firstDay: "2026-01-27", lastDay: "2026-04-02" },
      { firstDay: "2026-04-20", lastDay: "2026-06-26" },
      { firstDay: "2026-07-13", lastDay: "2026-09-18" },
      { firstDay: "2026-10-06", lastDay: "2026-12-11" },
      { firstDay: "2027-01-27", lastDay: "2027-03-25" },
      { firstDay: "2027-04-12", lastDay: "2027-06-25" },
      { firstDay: "2027-07-12", lastDay: "2027-09-17" },
      { firstDay: "2027-10-05", lastDay: "2027-12-10" },
    ],
    studentFreeDays: ["2026-09-04", "2027-09-03"],
  },
  SA: {
    source: "https://www.education.sa.gov.au/parents-and-families/term-dates-south-australian-state-schools",
    terms: [
      { firstDay: "2026-01-27", lastDay: "2026-04-10" },
      { firstDay: "2026-04-27", lastDay: "2026-07-03" },
      { firstDay: "2026-07-20", lastDay: "2026-09-25" },
      { firstDay: "2026-10-12", lastDay: "2026-12-11" },
      { firstDay: "2027-01-27", lastDay: "2027-04-09" },
      { firstDay: "2027-04-26", lastDay: "2027-07-02" },
      { firstDay: "2027-07-19", lastDay: "2027-09-24" },
      { firstDay: "2027-10-11", lastDay: "2027-12-10" },
    ],
    studentFreeDays: [],
  },
  TAS: {
    source: "https://www.decyp.tas.gov.au/learning/term-dates/",
    terms: [
      { firstDay: "2026-02-05", lastDay: "2026-04-17" },
      { firstDay: "2026-05-04", lastDay: "2026-07-10" },
      { firstDay: "2026-07-27", lastDay: "2026-10-02" },
      { firstDay: "2026-10-19", lastDay: "2026-12-18" },
      { firstDay: "2027-02-04", lastDay: "2027-04-09" },
      { firstDay: "2027-04-26", lastDay: "2027-07-02" },
      { firstDay: "2027-07-19", lastDay: "2027-09-24" },
      { firstDay: "2027-10-11", lastDay: "2027-12-16" },
    ],
    // 11 June all years; 19 July Kindergarten to Year 10; 22 October south and 29 October north, K to 10
    studentFreeDays: ["2027-06-11", "2027-07-19", "2027-10-22", "2027-10-29"],
  },
  VIC: {
    source: "https://www.vic.gov.au/school-term-dates-and-holidays-victoria",
    terms: [
      // Term 1 officially starts a day earlier, a student free day in every government school
      { firstDay: "2026-01-28", lastDay: "2026-04-02" },
      { firstDay: "2026-04-20", lastDay: "2026-06-26" },
      { firstDay: "2026-07-13", lastDay: "2026-09-18" },
      { firstDay: "2026-10-05", lastDay: "2026-12-18" },
      { firstDay: "2027-01-28", lastDay: "2027-03-25" },
      { firstDay: "2027-04-12", lastDay: "2027-06-25" },
      { firstDay: "2027-07-12", lastDay: "2027-09-17" },
      { firstDay: "2027-10-04", lastDay: "2027-12-17" },
    ],
    studentFreeDays: [],
  },
  WA: {
    source: "https://www.education.wa.edu.au/future-term-dates",
    terms: [
      { firstDay: "2026-02-02", lastDay: "2026-04-02" },
      { firstDay: "2026-04-20", lastDay: "2026-07-03" },
      { firstDay: "2026-07-20", lastDay: "2026-09-25" },
      { firstDay: "2026-10-12", lastDay: "2026-12-17" },
      { firstDay: "2027-02-01", lastDay: "2027-04-09" },
      { firstDay: "2027-04-27", lastDay: "2027-07-02" },
      { firstDay: "2027-07-19", lastDay: "2027-09-24" },
      { firstDay: "2027-10-11", lastDay: "2027-12-16" },
    ],
    studentFreeDays: [],
  },
};

// Every loaded state's dates run to the end of this year. The data test fails
// six months before, so new dates are loaded while there is time.
export const SCHOOL_TERMS_LOADED_THROUGH_YEAR = 2027;

function isWeekday(date: CalendarDate): boolean {
  const jsDay = new Date(`${date}T00:00:00Z`).getUTCDay();
  return jsDay !== 0 && jsDay !== 6;
}

// True on a school day, false when there is no school, and null past the
// loaded dates. The engine reads null as not known and uses the 3 hour minimum.
export function isSchoolDay(
  date: CalendarDate,
  jurisdiction: Jurisdiction,
  includeRegions: ReadonlySet<string>,
): boolean | null {
  if (Number(date.slice(0, 4)) > SCHOOL_TERMS_LOADED_THROUGH_YEAR) return null;
  const calendar = SCHOOL_CALENDARS[jurisdiction];
  if (!isWeekday(date)) return false;
  if (!calendar.terms.some((term) => date >= term.firstDay && date <= term.lastDay)) return false;
  if (calendar.studentFreeDays.includes(date)) return false;
  if (holidaysOn(date, jurisdiction, includeRegions).length > 0) return false;
  return true;
}

import { PAY_RECORD_YEARS } from "./store-removal.ts";

// The rule about keeping employee records, and who holds the ones Eebra never has. Said the same way when an account is
// closed, when a store is deleted, and in the records file. Read against the Act and the Regulations on 29 Dec 2026.
export const RECORDS_RULE = {
  act: "Fair Work Act 2009, section 535",
  // The start of section 535(1), word for word
  quote: "An employer must make, and keep for 7 years, employee records of the kind prescribed by the regulations",
  regulations: "Fair Work Regulations 2009, regulations 3.31 to 3.44",
  actUrl: "https://www.legislation.gov.au/C2009A00028/latest/text",
  regulationsUrl: "https://www.legislation.gov.au/F2009L02356/latest/text",
  guideUrl: "https://www.fairwork.gov.au/pay-and-wages/paying-wages/record-keeping",
} as const;

export const RECORDS_IN_EEBRA = "Rosters, clock times and every change to them, time off requests, staff details and estimated wages";
export const RECORDS_IN_PAYROLL: readonly string[] = ["What you really paid: rates, gross and net pay, and deductions", "Leave taken and leave balances", "Super: amounts, dates and the fund"];
export const RECORDS_ON_PAPER: readonly string[] = ["Signed agreements about hours or pay", "How each job ended, and who ended it"];

const PAYROLL = "Your payroll provider, such as Xero or MYOB";
const YOU = "Your own files";

// One line per kind of record: what it is, the regulation, whether it is in the records file, where, what isn't, and who has that
export const SEVEN_YEAR_CHECKLIST: readonly (readonly [string, string, string, string | null, string | null, string | null])[] = [
  ["Who worked for you", "3.32", "Yes", "Staff and Former staff: name, type of work and start date", "Your business's legal name and ABN. Anyone deleted before Eebra began keeping details has only a name here", YOU],
  ["Hours worked", "3.33", "Yes", "Clock times", "Hours that were never clocked or added in Eebra", YOU],
  ["Overtime hours", "3.34", "Estimate only", "Estimated pay by day splits out overtime. Clock times has when each person started and finished", "The overtime you really paid", PAYROLL],
  ["Pay", "3.33", "Estimate only", "Estimated wages and Estimated pay by day", "What you really paid: the rate, gross and net pay, deductions, bonuses, loadings, penalty rates and allowances", PAYROLL],
  ["Leave", "3.36", "Partly", "Time off requests, and sick days on Roster", "Leave taken and the balance left, and any agreement to cash leave out", PAYROLL],
  ["Super", "3.37", "No", null, "The amounts, the period they cover, the dates paid, the fund, and the person's choice of fund", PAYROLL],
  ["Agreements to average hours", "3.35", "No", null, "The signed agreement", YOU],
  ["Flexibility arrangements", "3.38", "No", null, "The signed arrangement, and anything that ended it", YOU],
  ["Guarantees of yearly earnings", "3.39", "No", null, "The guarantee, and the date of any change to it", YOU],
  ["When a job ends", "3.40", "Partly", "Former staff: the day they were deleted from Eebra", "How it ended, such as by notice or by agreement, and who ended it", YOU],
  ["If a business changes hands", "3.41", "No", null, "The records that moved with the staff", YOU],
  ["Corrections", "3.44", "Yes", "Clock time changes: who, when, why, and what it said before", "Corrections to pay", PAYROLL],
];

export const CHECKLIST_WORDS = `${RECORDS_RULE.act}: employers must make and keep these for ${PAY_RECORD_YEARS} years. A guide, not legal advice`;

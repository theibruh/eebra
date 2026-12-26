import { STORE_STAFF_CEILING } from "./constants.ts";
import type { ExportRow, PayrollExport } from "./wage-report.ts";

// The worked hours as a timesheet file for MYOB Business, laid out the way MYOB's own help page says ("Importing
// timesheets", myob.com/au/support/myob-business/import-export/importing-data/importing-timesheets, read 26 Dec
// 2026): tab separated text, {} in the first cell, headings on the second row, then one line per person, day and
// pay item, with hours as a decimal and dates as DD/MM/YYYY.
//
// MYOB finds the pay item and the person by its own names and employee numbers, which only the store knows. They
// are matched once (PayrollMatch) and kept, and no file is made while one is missing. A timesheet can only carry
// hours, so dollar amounts (allowances, meal break extras) are listed for the payroll person to add in the pay run.
// People Eebra can't cost never go in: a salaried person's hours would be paid on top of their salary, and anyone
// else's Sunday would go in as plain hours.

// The longest each field can be, from the same help page
export const MYOB_LIMITS = { payItem: 31, lastName: 30, firstName: 20, employeeNumber: 15 } as const;
const PAY_ITEMS_CEILING = 200;
const PEOPLE_CEILING = STORE_STAFF_CEILING;
const PAY_KEY_CEILING = 160;
// MYOB's limit for the Notes and Start/Stop Time fields
const TEXT_CEILING = 255;
const STAFF_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export interface MyobPerson {
  lastName: string;
  firstName: string;
  employeeNumber: string;
}

export interface PayrollMatch {
  // payKeyOf(row) to the pay item's name in MYOB
  payItems: Record<string, string>;
  // Staff id to the person as MYOB knows them
  people: Record<string, MyobPerson>;
}

export const EMPTY_PAYROLL_MATCH: PayrollMatch = { payItems: {}, people: {} };

// The same pay type at two percents (a casual's Saturday and a full timer's) can be two pay items in MYOB
export function payKeyOf(row: Pick<ExportRow, "payType" | "percent">): string {
  return `${row.payType}|${row.percent ?? ""}`;
}

// Hours a timesheet can carry. Hours that still need a decision, and amounts of money, are for a person to add.
export function goesInFile(row: ExportRow): boolean {
  return row.hours !== null && row.hours > 0 && row.kind !== "notCosted" && !needsDecision(row);
}

function needsDecision(row: ExportRow): boolean {
  return row.kind === "guaranteedHours" && row.estimateCents === null;
}

export interface MyobPayType {
  key: string;
  payType: string;
  percent: number | null;
  hours: number;
  staffIds: string[];
}

// What has to be matched before this file can be made
export function myobNeeds(exported: PayrollExport): { payTypes: MyobPayType[]; staffIds: string[] } {
  const payTypes = new Map<string, MyobPayType>();
  const staffIds = new Set<string>();
  for (const row of exported.rows) {
    if (!goesInFile(row)) continue;
    const key = payKeyOf(row);
    const entry = payTypes.get(key) ?? { key, payType: row.payType, percent: row.percent, hours: 0, staffIds: [] };
    entry.hours += row.hours!;
    if (!entry.staffIds.includes(row.staffId)) entry.staffIds.push(row.staffId);
    payTypes.set(key, entry);
    staffIds.add(row.staffId);
  }
  return {
    payTypes: [...payTypes.values()].sort((left, right) => (left.percent ?? 0) - (right.percent ?? 0) || left.payType.localeCompare(right.payType)),
    staffIds: [...staffIds],
  };
}

export function myobMissing(exported: PayrollExport, match: PayrollMatch): { payKeys: string[]; staffIds: string[] } {
  const needs = myobNeeds(exported);
  return {
    payKeys: needs.payTypes.filter((entry) => !match.payItems[entry.key]).map((entry) => entry.key),
    staffIds: needs.staffIds.filter((staffId) => !match.people[staffId]),
  };
}

// "Ann Nguyen" is Nguyen, Ann. Only a first guess to save typing: someone checks it against MYOB.
export function splitName(fullName: string): Pick<MyobPerson, "lastName" | "firstName"> {
  const words = fullName.trim().split(/\s+/);
  const lastName = words.pop() ?? "";
  return { lastName: lastName.slice(0, MYOB_LIMITS.lastName), firstName: words.join(" ").slice(0, MYOB_LIMITS.firstName) };
}

const MYOB_HEADINGS = [
  "Employee Co./Last Name",
  "Employee First Name",
  "Payroll Category",
  "Job",
  "Notes",
  "Date",
  "Units",
  "Employee Card ID",
  "Start/Stop Time",
] as const;

export interface MyobByHand {
  staffId: string;
  date: string;
  words: string;
  amountCents: number | null;
  hours: number | null;
}

export interface MyobFile {
  text: string;
  lineCount: number;
  // The hours in the file, to check against MYOB after the import
  hours: number;
  // The part of them nobody worked: paid leave, guaranteed hours still owed, and short shift top ups
  notWorkedHours: number;
}

// Last names in the file that someone else matched to MYOB shares, whether or not they worked this time. MYOB's import
// matches people by last name, so these are worth a look there.
export function myobSharedLastNames(exported: PayrollExport, match: PayrollMatch): string[] {
  const everyone = Object.values(match.people);
  const shared = new Map<string, string>();
  for (const staffId of myobNeeds(exported).staffIds) {
    const person = match.people[staffId];
    if (!person) continue;
    const key = person.lastName.toLowerCase();
    // Someone taken off the Staff list and added again is two entries here and one person in MYOB
    if (everyone.some((other) => other.lastName.toLowerCase() === key && other.employeeNumber !== person.employeeNumber)) shared.set(key, person.lastName);
  }
  return [...shared.values()];
}

// What the file can't carry: dollar amounts, and guaranteed hours someone has to decide on
export function myobByHand(exported: PayrollExport): MyobByHand[] {
  return exported.rows
    // A cent or two either way on a shift is only rounding, not something to pay someone
    .filter((row) => (row.amountCents !== null && !(row.kind === "adjustment" && Math.abs(row.amountCents) <= 2)) || needsDecision(row))
    .map((row) => ({ staffId: row.staffId, date: row.date, words: row.kind === "adjustment" ? "Top up for how the unpaid break or higher duties are paid" : row.payType, amountCents: row.amountCents, hours: row.hours }));
}

// People whose hours stay out of the file, with why Eebra can't cost them
export function myobLeftOut(exported: PayrollExport): { staffId: string; hours: number; reason: string }[] {
  const people = new Map<string, { staffId: string; hours: number; reason: string }>();
  for (const row of exported.rows) {
    if (row.kind !== "notCosted") continue;
    const entry = people.get(row.staffId) ?? { staffId: row.staffId, hours: 0, reason: row.note.split("Not costed: ")[1] ?? "" };
    entry.hours += row.hours ?? 0;
    people.set(row.staffId, entry);
  }
  return [...people.values()];
}

function auDate(date: string): string {
  const [year, month, day] = date.split("-");
  return `${day}/${month}/${year}`;
}

function freeText(parts: ReadonlySet<string>): string {
  return [...parts].join(", ").replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, TEXT_CEILING);
}

// The file, or null while something still has to be matched
export function myobTimesheets(exported: PayrollExport, match: PayrollMatch): MyobFile | null {
  const missing = myobMissing(exported, match);
  if (missing.payKeys.length > 0 || missing.staffIds.length > 0) return null;
  // Two shifts in a day, or two pay types that are one pay item in MYOB, are one line
  const lines = new Map<string, { staffId: string; date: string; payItem: string; hours: number; times: Set<string>; notes: Set<string> }>();
  let notWorkedHours = 0;
  for (const row of exported.rows) {
    if (!goesInFile(row)) continue;
    const payItem = match.payItems[payKeyOf(row)]!;
    const key = `${row.date}|${row.staffId}|${payItem}`;
    const line = lines.get(key) ?? { staffId: row.staffId, date: row.date, payItem, hours: 0, times: new Set(), notes: new Set() };
    line.hours += row.hours!;
    if (row.kind === "leave" || row.kind === "guaranteedHours") notWorkedHours += row.hours!;
    else notWorkedHours += row.topUpHours ?? 0;
    // The clocked times go in MYOB's own column for them; anything else worth knowing is a note
    if (row.note) (row.kind === "hours" ? line.times : line.notes).add(row.note);
    lines.set(key, line);
  }
  const table: string[][] = [["{}"], [...MYOB_HEADINGS]];
  let hundredths = 0;
  for (const line of lines.values()) {
    // MYOB takes 2 decimal places
    const units = Math.round(line.hours * 100);
    if (units === 0) continue;
    hundredths += units;
    const person = match.people[line.staffId]!;
    table.push([person.lastName, person.firstName, line.payItem, "", freeText(line.notes), auDate(line.date), (units / 100).toFixed(2), person.employeeNumber, freeText(line.times)]);
  }
  return { text: `${table.map((cells) => cells.join("\t")).join("\r\n")}\r\n`, lineCount: table.length - 2, hours: hundredths / 100, notWorkedHours };
}

// ---------------------------------------------------------------- saving the match

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw);
}

// A trimmed value that fits MYOB's field, or what is wrong with it. A tab or line break would break the file, and a
// spreadsheet would run a value starting with = + - @ as a formula.
function readField(raw: unknown, label: string, ceiling: number, optional = false): { value: string } | { error: string } {
  if (typeof raw !== "string") return { error: `${label} must be text` };
  const value = raw.trim();
  if (value === "") return optional ? { value } : { error: `${label} can't be blank` };
  if (value.length > ceiling) return { error: `${label} can be up to ${ceiling} characters in MYOB` };
  if (/[\u0000-\u001f\u007f]/.test(value)) return { error: `${label} has a character MYOB can't read` };
  if (/^[=+@-]/.test(value)) return { error: `${label} can't start with ${value[0]}` };
  return { value };
}

// Whether one employee number on two entries is a mistake. Someone taken off the Staff list and added again has two
// entries and one number, which is right; two different names with one number would share a payslip.
export function numberClash(left: MyobPerson, right: MyobPerson): boolean {
  const plain = (words: string) => words.trim().toLowerCase();
  return plain(left.employeeNumber) === plain(right.employeeNumber) && (plain(left.lastName) !== plain(right.lastName) || plain(left.firstName) !== plain(right.firstName));
}

// A whole match as sent by the browser, checked field by field
export function readPayrollMatch(raw: unknown): { match: PayrollMatch } | { error: string } {
  if (!isPlainObject(raw)) return { error: "match must be an object" };
  const extra = Object.keys(raw).find((key) => key !== "payItems" && key !== "people");
  if (extra !== undefined) return { error: `Unknown field: ${extra.slice(0, 40)}` };
  if (!isPlainObject(raw.payItems)) return { error: "payItems must be an object" };
  if (!isPlainObject(raw.people)) return { error: "people must be an object" };
  const payEntries = Object.entries(raw.payItems);
  const personEntries = Object.entries(raw.people);
  if (payEntries.length > PAY_ITEMS_CEILING) return { error: `Up to ${PAY_ITEMS_CEILING} pay items can be saved` };
  if (personEntries.length > PEOPLE_CEILING) return { error: `Up to ${PEOPLE_CEILING} people can be saved` };

  const payItems: [string, string][] = [];
  for (const [key, value] of payEntries) {
    if (key.length > PAY_KEY_CEILING || !/^[^|]+\|(\d+(\.\d+)?)?$/.test(key)) return { error: "Unknown pay type" };
    const read = readField(value, "Pay item", MYOB_LIMITS.payItem);
    if ("error" in read) return read;
    payItems.push([key, read.value]);
  }
  const people: [string, MyobPerson][] = [];
  const byNumber = new Map<string, MyobPerson>();
  for (const [staffId, value] of personEntries) {
    if (!STAFF_ID_PATTERN.test(staffId)) return { error: "Invalid staff id" };
    if (!isPlainObject(value)) return { error: "Each person must be an object" };
    const unknown = Object.keys(value).find((key) => key !== "lastName" && key !== "firstName" && key !== "employeeNumber");
    if (unknown !== undefined) return { error: `Unknown field: ${unknown.slice(0, 40)}` };
    const lastName = readField(value.lastName, "Last name", MYOB_LIMITS.lastName);
    if ("error" in lastName) return lastName;
    const firstName = readField(value.firstName, "First name", MYOB_LIMITS.firstName, true);
    if ("error" in firstName) return firstName;
    const employeeNumber = readField(value.employeeNumber, "Employee number", MYOB_LIMITS.employeeNumber);
    if ("error" in employeeNumber) return employeeNumber;
    // One number on two people would put both people's hours on one payslip
    const person: MyobPerson = { lastName: lastName.value, firstName: firstName.value, employeeNumber: employeeNumber.value };
    const holder = byNumber.get(person.employeeNumber.toLowerCase());
    if (holder && numberClash(holder, person)) return { error: `Employee number ${person.employeeNumber} is on two people` };
    byNumber.set(person.employeeNumber.toLowerCase(), person);
    people.push([staffId, person]);
  }
  return { match: { payItems: Object.fromEntries(payItems), people: Object.fromEntries(people) } };
}

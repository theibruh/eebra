import { STORE_STAFF_CEILING } from "./constants.ts";
import { goesInFile, myobByHand, myobLeftOut, myobNeeds, payKeyOf, type MyobByHand, type MyobPayType } from "./myob-timesheets.ts";
import { addDays } from "./roster-week.ts";
import type { ExportRow, PayrollExport } from "./wage-report.ts";

// The worked hours as draft timesheets in Xero. Xero keeps one timesheet per person per pay period, with a line for each
// pay item and a number of hours for every day of the period (xero-payroll-au.yaml in github.com/XeroAPI/Xero-OpenAPI, read
// 27 Dec 2026). The hours are the same export the MYOB file uses. Pure, shared by the API and the browser.
//
// A timesheet only carries hours, so dollar amounts are listed for a person to add. Personal leave is listed too: Xero
// takes leave off someone's balance through a leave request, and hours on a timesheet wouldn't.

// Xero's free plan covers this many connected businesses across the whole of Eebra
export const XERO_CONNECTIONS_CEILING = 5;
const PAY_ITEMS_CEILING = 200;
const PAY_KEY_PATTERN = /^[^|\p{Cc}]{1,140}\|\d{0,4}(\.\d{1,4})?$/u;
const STAFF_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const XERO_ID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const LEAVE_PAY_TYPE = "Paid personal leave";
// Someone on the Staff list who isn't paid through this Xero
export const NOT_IN_XERO = "none";

export type XeroCalendarType = "WEEKLY" | "FORTNIGHTLY" | "FOURWEEKLY" | "MONTHLY";
export interface XeroPayItem {
  id: string;
  name: string;
  // 1.5 for time and a half, null when the item has its own rate
  multiplier: number | null;
}
export interface XeroPerson {
  id: string;
  name: string;
  calendarId: string | null;
}
export interface XeroCalendar {
  id: string;
  name: string;
  // Null for a kind of pay period Eebra can't send
  type: XeroCalendarType | null;
  startDate: string;
}
// Everything Eebra keeps from Xero: names, ids and pay types, never a birthday, an address, a tax file number or a bank account
export interface XeroLists {
  people: XeroPerson[];
  payItems: XeroPayItem[];
  calendars: XeroCalendar[];
}

export interface XeroMatch {
  // payKeyOf(row) to the pay item's id in Xero
  payItems: Record<string, string>;
  // Staff id to the employee's id in Xero, or NOT_IN_XERO
  people: Record<string, string>;
}
export const EMPTY_XERO_MATCH: XeroMatch = { payItems: {}, people: {} };

export interface XeroPeriod {
  from: string;
  to: string;
}

// ---------------------------------------------------------------- reading what Xero says

type Raw = Record<string, unknown>;
const listOf = (raw: unknown): Raw[] => (Array.isArray(raw) ? raw.filter((item): item is Raw => typeof item === "object" && item !== null) : []);
const text = (raw: unknown): string => (typeof raw === "string" ? raw.replace(/\p{Cc}+/gu, " ").trim().slice(0, 100) : "");
const isId = (raw: unknown): raw is string => typeof raw === "string" && XERO_ID_PATTERN.test(raw);

// "/Date(1573171200000+0000)/", always midnight UTC of the day meant
export function readXeroDate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const found = /^\/Date\((-?\d{1,15})([+-]\d{4})?\)\/$/.exec(raw);
  const millis = found ? Number(found[1]) : /^\d{4}-\d{2}-\d{2}(T|$)/.test(raw) ? Date.parse(`${raw.slice(0, 10)}T00:00:00Z`) : NaN;
  return Number.isFinite(millis) && Math.abs(millis) < 4e12 ? new Date(millis).toISOString().slice(0, 10) : null;
}
export function xeroDate(date: string): string {
  return `/Date(${Date.parse(`${date}T00:00:00Z`)}+0000)/`;
}

// Only current employees, and only their name, id and pay calendar. Everything else in the answer is dropped here.
export function readXeroPeople(raw: unknown): XeroPerson[] {
  return listOf(raw).flatMap((item) => {
    if (!isId(item.EmployeeID) || (item.Status !== undefined && item.Status !== "ACTIVE")) return [];
    const name = [text(item.FirstName), text(item.LastName)].filter(Boolean).join(" ") || "No name";
    return [{ id: item.EmployeeID, name, calendarId: isId(item.PayrollCalendarID) ? item.PayrollCalendarID : null }];
  });
}

// Pay items hours can go on: ordinary time, overtime and allowances paid by the hour, never a fixed amount or a lump sum
export function readXeroPayItems(raw: unknown): XeroPayItem[] {
  const usable = ["ORDINARYTIMEEARNINGS", "OVERTIMEEARNINGS", "ALLOWANCE"];
  return listOf(raw).flatMap((item) => {
    if (!isId(item.EarningsRateID) || item.CurrentRecord === false || !usable.includes(String(item.EarningsType))) return [];
    if (item.RateType !== "MULTIPLE" && item.RateType !== "RATEPERUNIT") return [];
    const multiplier = item.RateType === "MULTIPLE" && typeof item.Multiplier === "number" && Number.isFinite(item.Multiplier) ? item.Multiplier : null;
    return [{ id: item.EarningsRateID, name: text(item.Name) || "No name", multiplier }];
  });
}

export function readXeroCalendars(raw: unknown): XeroCalendar[] {
  const known: XeroCalendarType[] = ["WEEKLY", "FORTNIGHTLY", "FOURWEEKLY", "MONTHLY"];
  return listOf(raw).flatMap((item) => {
    const startDate = readXeroDate(item.StartDate);
    if (!isId(item.PayrollCalendarID) || startDate === null) return [];
    const type = known.find((kind) => kind === item.CalendarType) ?? null;
    // A month that starts on the 29th, 30th or 31st has no same day in February
    return [{ id: item.PayrollCalendarID, name: text(item.Name) || "No name", type: type === "MONTHLY" && Number(startDate.slice(8)) > 28 ? null : type, startDate }];
  });
}

export interface XeroTimesheetView {
  id: string;
  employeeId: string;
  from: string;
  to: string;
  lines: XeroLine[];
}
export function readXeroTimesheets(raw: unknown): XeroTimesheetView[] {
  return listOf(raw).flatMap((item) => {
    const from = readXeroDate(item.StartDate);
    const to = readXeroDate(item.EndDate);
    if (!isId(item.TimesheetID) || !isId(item.EmployeeID) || !from || !to) return [];
    const lines = listOf(item.TimesheetLines).flatMap((line) =>
      isId(line.EarningsRateID) ? [{ payItemId: line.EarningsRateID, units: Array.isArray(line.NumberOfUnits) ? line.NumberOfUnits.map((units) => Number(units) || 0) : [] }] : [],
    );
    return [{ id: item.TimesheetID, employeeId: item.EmployeeID, from, to, lines }];
  });
}

// ---------------------------------------------------------------- pay periods

const DAYS: Partial<Record<XeroCalendarType, number>> = { WEEKLY: 7, FORTNIGHTLY: 14, FOURWEEKLY: 28 };
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 864e5;

function sameDayOfMonth(date: string, months: number): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCMonth(day.getUTCMonth() + months);
  return day.toISOString().slice(0, 10);
}

// The pay period a day falls in, on this pay calendar. Xero's start date is one period's first day; the rest follow from it.
export function xeroPeriodOf(calendar: XeroCalendar, date: string): XeroPeriod | null {
  if (calendar.type === null) return null;
  const length = DAYS[calendar.type];
  if (length !== undefined) {
    const from = addDays(calendar.startDate, Math.floor((dayNumber(date) - dayNumber(calendar.startDate)) / length) * length);
    return { from, to: addDays(from, length - 1) };
  }
  const startDay = calendar.startDate.slice(8);
  const from = date.slice(8) >= startDay ? `${date.slice(0, 8)}${startDay}` : sameDayOfMonth(`${date.slice(0, 8)}${startDay}`, -1);
  return { from, to: addDays(sameDayOfMonth(from, 1), -1) };
}

export function periodDays(period: XeroPeriod): number {
  return dayNumber(period.to) - dayNumber(period.from) + 1;
}

// ---------------------------------------------------------------- matching

export function readXeroMatch(raw: unknown): { match: XeroMatch } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { error: "match must be an object" };
  const { payItems, people, ...others } = raw as Raw;
  const extra = Object.keys(others)[0];
  if (extra !== undefined) return { error: `Unknown field: ${extra}` };
  const isMap = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);
  if (!isMap(payItems) || Object.keys(payItems).length > PAY_ITEMS_CEILING) return { error: "payItems must be pay types and Xero ids" };
  if (!isMap(people) || Object.keys(people).length > STORE_STAFF_CEILING) return { error: "people must be staff ids and Xero ids" };
  for (const [key, id] of Object.entries(payItems)) {
    if (!PAY_KEY_PATTERN.test(key)) return { error: "Unknown pay type" };
    if (!isId(id)) return { error: "Pick a Xero pay item for each pay type" };
  }
  const taken = new Set<string>();
  for (const [staffId, id] of Object.entries(people)) {
    if (!STAFF_ID_PATTERN.test(staffId)) return { error: "Invalid staff id" };
    if (id === NOT_IN_XERO) continue;
    if (!isId(id)) return { error: "Pick a Xero employee for each person" };
    // Two people's hours on one employee would pay one of them for both
    if (taken.has(id)) return { error: "Two people are matched to the same Xero employee" };
    taken.add(id);
  }
  return { match: { payItems: { ...payItems } as Record<string, string>, people: { ...people } as Record<string, string> } };
}

const plainName = (name: string) => name.normalize("NFKD").replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim().toLowerCase();

// A first guess for people nobody matched yet: exactly one person here and one in Xero with the same name. Someone checks it.
export function guessPeople(staff: readonly { staffId: string; fullName: string }[], people: readonly XeroPerson[], match: XeroMatch): Record<string, string> {
  const used = new Set(Object.values(match.people));
  const guesses: Record<string, string> = {};
  for (const member of staff) {
    if (match.people[member.staffId]) continue;
    const name = plainName(member.fullName);
    const there = people.filter((person) => plainName(person.name) === name);
    if (there.length === 1 && !used.has(there[0]!.id) && staff.filter((other) => plainName(other.fullName) === name).length === 1) guesses[member.staffId] = there[0]!.id;
  }
  return guesses;
}

// ---------------------------------------------------------------- what would be sent

const isLeave = (row: Pick<ExportRow, "payType">) => row.payType === LEAVE_PAY_TYPE;
const withoutLeave = (exported: PayrollExport): PayrollExport => ({ ...exported, rows: exported.rows.filter((row) => !isLeave(row)) });

export interface XeroLine {
  payItemId: string;
  // Hours for each day of the period, first day first
  units: number[];
}
export interface XeroDraft {
  staffId: string;
  employeeId: string;
  lines: XeroLine[];
  hours: number;
}

export type XeroBlock =
  | { kind: "noState" }
  // The roster week holding the end of the pay period isn't over, or someone is still clocked in
  | { kind: "notFinished"; weekStart: string }
  | { kind: "waiting"; count: number }
  | { kind: "undecided"; count: number }
  | { kind: "payTypes"; payKeys: string[] }
  | { kind: "people"; staffIds: string[] }
  | { kind: "nothing" };

export interface XeroPreview {
  drafts: XeroDraft[];
  // Why nothing can be sent yet. Empty when it can.
  blocks: XeroBlock[];
  payTypes: MyobPayType[];
  // Everyone with hours in the period, whatever pay calendar they are on
  staffIds: string[];
  // Left out on purpose or because Eebra can't: each has a reason to show
  notInXero: string[];
  otherCalendar: string[];
  notCosted: { staffId: string; hours: number; reason: string }[];
  byHand: MyobByHand[];
  // Weeks in the period with no clock times at all, so nothing is sent for them
  emptyWeeks: string[];
}

const round2 = (value: number) => Math.round(value * 100) / 100;
export const hoursOf = (lines: readonly XeroLine[]) => round2(lines.reduce((sum, line) => sum + line.units.reduce((one, units) => one + units, 0), 0));

// exported must be cut to the period. A pay item or a person that has since gone from Xero counts as not matched.
export function xeroPreview(input: { exported: PayrollExport; match: XeroMatch; lists: XeroLists; calendarId: string; period: XeroPeriod }): XeroPreview {
  const { match, lists, calendarId, period } = input;
  const exported = withoutLeave(input.exported);
  const needs = myobNeeds(exported);
  const itemIds = new Set(lists.payItems.map((item) => item.id));
  const people = new Map(lists.people.map((person) => [person.id, person]));
  const matchedTo = (staffId: string) => people.get(match.people[staffId] ?? "");
  const notInXero = needs.staffIds.filter((staffId) => match.people[staffId] === NOT_IN_XERO);
  const unmatched = needs.staffIds.filter((staffId) => match.people[staffId] !== NOT_IN_XERO && !matchedTo(staffId));
  const otherCalendar = needs.staffIds.filter((staffId) => matchedTo(staffId) && matchedTo(staffId)!.calendarId !== calendarId);
  const going = new Set(needs.staffIds.filter((staffId) => matchedTo(staffId)?.calendarId === calendarId));

  const payKeys = needs.payTypes.filter((type) => !itemIds.has(match.payItems[type.key] ?? "") && type.staffIds.some((staffId) => going.has(staffId))).map((type) => type.key);
  const days = periodDays(period);
  const sums = new Map<string, Map<string, number[]>>();
  for (const row of exported.rows) {
    const payItemId = match.payItems[payKeyOf(row)];
    if (!goesInFile(row) || !going.has(row.staffId) || !payItemId || row.date < period.from || row.date > period.to) continue;
    const lines = sums.get(row.staffId) ?? new Map<string, number[]>();
    const units = lines.get(payItemId) ?? new Array<number>(days).fill(0);
    units[dayNumber(row.date) - dayNumber(period.from)]! += row.hours!;
    lines.set(payItemId, units);
    sums.set(row.staffId, lines);
  }
  const drafts = [...sums].flatMap(([staffId, lines]) => {
    const rounded = [...lines].map(([payItemId, units]) => ({ payItemId, units: units.map(round2) })).filter((line) => line.units.some((units) => units > 0));
    rounded.sort((left, right) => left.payItemId.localeCompare(right.payItemId));
    return rounded.length === 0 ? [] : [{ staffId, employeeId: match.people[staffId]!, lines: rounded, hours: hoursOf(rounded) }];
  });

  const blocks: XeroBlock[] = [];
  if (exported.weeksLeftOut.some((week) => week.reason === "noState")) blocks.push({ kind: "noState" });
  for (const week of exported.weeksLeftOut) if (week.reason === "notFinished") blocks.push({ kind: "notFinished", weekStart: week.weekStart });
  // A question on another day of a week that is partly in this period can still move its overtime
  const waiting = exported.waitingRecords + (exported.besideRange?.waiting ?? 0);
  const undecided = exported.undecidedRecords + (exported.besideRange?.undecided ?? 0);
  if (waiting > 0) blocks.push({ kind: "waiting", count: waiting });
  if (undecided > 0) blocks.push({ kind: "undecided", count: undecided });
  if (unmatched.length > 0) blocks.push({ kind: "people", staffIds: unmatched });
  if (payKeys.length > 0) blocks.push({ kind: "payTypes", payKeys });
  if (blocks.length === 0 && drafts.length === 0) blocks.push({ kind: "nothing" });
  return {
    drafts,
    blocks,
    payTypes: needs.payTypes,
    staffIds: needs.staffIds,
    notInXero,
    otherCalendar,
    notCosted: myobLeftOut(exported),
    byHand: [
      ...input.exported.rows.filter((row) => isLeave(row)).map((row) => ({ staffId: row.staffId, date: row.date, words: LEAVE_PAY_TYPE, amountCents: null, hours: row.hours })),
      ...myobByHand(exported),
    ],
    emptyWeeks: exported.weeksLeftOut.filter((week) => week.reason === "noClockTimes").map((week) => week.weekStart),
  };
}

// ---------------------------------------------------------------- after sending

// Waiting: not sent. Sending: the call to Xero is under way. Unsure: the answer never came, so Xero may or may not have it.
export type XeroSendState = "waiting" | "sending" | "sent" | "failed" | "unsure";

// The same hours on the same pay items and days. Order, empty lines and trailing zeros don't matter.
export function sameLines(left: readonly XeroLine[], right: readonly XeroLine[]): boolean {
  const plain = (lines: readonly XeroLine[]) => {
    const sums = new Map<string, number>();
    for (const line of lines) line.units.forEach((units, day) => sums.set(`${line.payItemId.toLowerCase()}|${day}`, round2((sums.get(`${line.payItemId.toLowerCase()}|${day}`) ?? 0) + units)));
    return JSON.stringify([...sums].filter(([, units]) => units !== 0).sort(([a], [b]) => (a < b ? -1 : 1)));
  };
  return plain(left) === plain(right);
}

// Any timesheet in Xero for this person that shares a day with the period, so sending another could pay them twice
export function timesheetInTheWay(timesheets: readonly XeroTimesheetView[], employeeId: string, period: XeroPeriod): XeroTimesheetView | undefined {
  return timesheets.find((sheet) => sheet.employeeId.toLowerCase() === employeeId.toLowerCase() && sheet.from <= period.to && sheet.to >= period.from);
}

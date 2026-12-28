// Weekly availability: the hours a person says they can work on each weekday. Pure rules shared by the
// backend routes and the browser.
//
// A person with no approved availability on record can work any time. A change takes effect on a date at
// least the store's notice days ahead; a change inside that notice is flagged short notice and only an
// owner or manager can approve it, with a reason kept on the record (same trail as time off requests).

import { addDays, isCalendarDate, isoWeekday } from "./roster-week.ts";
import { isClockTime, minuteOfDay } from "./shift-math.ts";
import { daysBetween, checkNotice, type StorePolicies } from "./store-policies.ts";
import type { RosterWarning } from "./roster-rules.ts";
import type { RequestOverride, RequestStatus } from "./staff-requests.ts";
import { REQUEST_NOTE_CEILING } from "./staff-requests.ts";

export const WEEKDAY_KEYS_AVAILABILITY = ["1", "2", "3", "4", "5", "6", "7"] as const;
export type AvailabilityDayKey = (typeof WEEKDAY_KEYS_AVAILABILITY)[number];

// One window a day. "24:00" is allowed as the end, meaning midnight.
export interface AvailabilityWindow {
  from: string;
  to: string;
}

// Null means not available that day
export type WeekAvailability = Record<AvailabilityDayKey, AvailabilityWindow | null>;

export const ANY_TIME_WINDOW: AvailabilityWindow = { from: "00:00", to: "24:00" };
export const MIDNIGHT_END = "24:00";
// How far ahead a change can be set
export const AVAILABILITY_HORIZON_DAYS = 366;

export const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

function endMinute(clockTime: string): number {
  return clockTime === MIDNIGHT_END ? 24 * 60 : minuteOfDay(clockTime);
}

export type DaysReading = { ok: true; days: WeekAvailability } | { ok: false; message: string };

// Reads the seven days from a request body. Every day must be present: a window or null.
export function readAvailabilityDays(raw: unknown): DaysReading {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, message: "Availability must list all seven days" };
  }
  const body = raw as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!(WEEKDAY_KEYS_AVAILABILITY as readonly string[]).includes(key)) {
      return { ok: false, message: `Availability has an unknown day: ${key}` };
    }
  }
  const days = {} as WeekAvailability;
  for (const [index, key] of WEEKDAY_KEYS_AVAILABILITY.entries()) {
    const dayName = DAY_NAMES[index] ?? key;
    if (!(key in body)) return { ok: false, message: `Availability is missing ${dayName}` };
    const value = body[key];
    if (value === null) {
      days[key] = null;
      continue;
    }
    if (typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, message: `${dayName} must be hours or null for not available` };
    }
    const window = value as Record<string, unknown>;
    for (const windowKey of Object.keys(window)) {
      if (windowKey !== "from" && windowKey !== "to") return { ok: false, message: `${dayName} has an unknown field: ${windowKey}` };
    }
    const { from, to } = window;
    if (typeof from !== "string" || !isClockTime(from)) return { ok: false, message: `${dayName} start time must be HH:MM` };
    if (typeof to !== "string" || (to !== MIDNIGHT_END && !isClockTime(to))) {
      return { ok: false, message: `${dayName} end time must be HH:MM, or 24:00 for midnight` };
    }
    if (endMinute(to) <= minuteOfDay(from)) return { ok: false, message: `${dayName} must end after it starts` };
    days[key] = { from, to };
  }
  return { ok: true, days };
}

// Whether two weeks say the same. Null is nothing on record, which means any time.
export function sameAvailability(left: WeekAvailability | null, right: WeekAvailability | null): boolean {
  const windowOf = (days: WeekAvailability | null, key: AvailabilityDayKey) => {
    const window = days === null ? ANY_TIME_WINDOW : days[key];
    return window === null ? "off" : `${window.from}|${window.to}`;
  };
  return WEEKDAY_KEYS_AVAILABILITY.every((key) => windowOf(left, key) === windowOf(right, key));
}

export interface AvailabilityDraft {
  days: WeekAvailability;
  effectiveFrom: string;
  note: string | null;
}

export type AvailabilityDraftReading = { ok: true; draft: AvailabilityDraft } | { ok: false; message: string };

export function readAvailabilityDraft(body: Record<string, unknown>, today: string): AvailabilityDraftReading {
  const daysReading = readAvailabilityDays(body.days);
  if (!daysReading.ok) return daysReading;
  const { effectiveFrom, note } = body;
  if (typeof effectiveFrom !== "string" || !isCalendarDate(effectiveFrom)) {
    return { ok: false, message: "Pick a start date" };
  }
  if (effectiveFrom < today) return { ok: false, message: "The start date can't be in the past" };
  if (daysBetween(today, effectiveFrom) > AVAILABILITY_HORIZON_DAYS) {
    return { ok: false, message: "The start date can be at most a year ahead" };
  }
  let cleanNote: string | null = null;
  if (note !== undefined && note !== null) {
    if (typeof note !== "string") return { ok: false, message: "The note must be text" };
    const trimmed = note.trim();
    if (trimmed.length > REQUEST_NOTE_CEILING) return { ok: false, message: `The note can be up to ${REQUEST_NOTE_CEILING} characters` };
    cleanNote = trimmed.length === 0 ? null : trimmed;
  }
  return { ok: true, draft: { days: daysReading.days, effectiveFrom, note: cleanNote } };
}

export interface AvailabilityNoticePlan {
  daysGiven: number;
  daysRequired: number;
  shortNotice: boolean;
}

export function planAvailabilityNotice(effectiveFrom: string, today: string, policies: StorePolicies): AvailabilityNoticePlan {
  const check = checkNotice(today, effectiveFrom, policies.availabilityNoticeDays);
  return { daysGiven: check.daysGiven, daysRequired: check.daysRequired, shortNotice: !check.enough };
}

// What is saved under STORE#<storeId> with the sort key AVAIL#<staffId>#<effectiveFrom>#<availabilityId>
export interface AvailabilityRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  availabilityId: string;
  staffId: string;
  days: WeekAvailability;
  effectiveFrom: string;
  note: string | null;
  status: RequestStatus;
  daysGiven: number;
  daysRequired: number;
  shortNotice: boolean;
  createdAt: string;
  createdByUserId: string;
  createdByEmail: string;
  createdByManager: boolean;
  decidedAt?: string;
  decidedByUserId?: string;
  decidedByEmail?: string;
  decisionNote?: string;
  override?: RequestOverride;
  cancelledAt?: string;
  cancelledByEmail?: string;
  updatedAt: string;
}

export function buildAvailabilityRecord(input: {
  orgId: string;
  storeId: string;
  staffId: string;
  availabilityId: string;
  draft: AvailabilityDraft;
  notice: AvailabilityNoticePlan;
  at: string;
  byUserId: string;
  byEmail: string;
  byManager: boolean;
}): AvailabilityRecord {
  return {
    PK: `STORE#${input.storeId}`,
    SK: `AVAIL#${input.staffId}#${input.draft.effectiveFrom}#${input.availabilityId}`,
    orgId: input.orgId,
    storeId: input.storeId,
    availabilityId: input.availabilityId,
    staffId: input.staffId,
    days: input.draft.days,
    effectiveFrom: input.draft.effectiveFrom,
    note: input.draft.note,
    status: "pending",
    daysGiven: input.notice.daysGiven,
    daysRequired: input.notice.daysRequired,
    shortNotice: input.notice.shortNotice,
    createdAt: input.at,
    createdByUserId: input.byUserId,
    createdByEmail: input.byEmail,
    createdByManager: input.byManager,
    updatedAt: input.at,
  };
}

// What the roster week and the staff page work from: only the pattern and when it starts
export interface AvailabilityPattern {
  staffId: string;
  effectiveFrom: string;
  days: WeekAvailability;
}

// The approved pattern in force for a person on a date: the latest one that has started. Null means nothing
// on record, so any time is fine.
export function availabilityFor(patterns: readonly AvailabilityPattern[], staffId: string, date: string): WeekAvailability | null {
  let best: AvailabilityPattern | null = null;
  for (const pattern of patterns) {
    if (pattern.staffId !== staffId || pattern.effectiveFrom > date) continue;
    if (best === null || pattern.effectiveFrom > best.effectiveFrom) best = pattern;
  }
  return best?.days ?? null;
}

export function windowForDate(days: WeekAvailability, date: string): AvailabilityWindow | null {
  return days[String(isoWeekday(date)) as AvailabilityDayKey];
}

function insideWindow(window: AvailabilityWindow | null, fromMinute: number, toMinute: number): boolean {
  if (window === null) return false;
  return fromMinute >= minuteOfDay(window.from) && toMinute <= endMinute(window.to);
}

export interface AvailabilityShift {
  staffId: string;
  date: string;
  startTime: string;
  endTime: string;
}

// True when a shift sits wholly inside the hours the person said they can work. A shift past midnight has
// its second part checked against the next day.
export function shiftInsideAvailability(shift: AvailabilityShift, patterns: readonly AvailabilityPattern[]): boolean {
  const start = minuteOfDay(shift.startTime);
  const end = minuteOfDay(shift.endTime);
  const pastMidnight = end <= start;
  const firstDay = availabilityFor(patterns, shift.staffId, shift.date);
  if (firstDay !== null && !insideWindow(windowForDate(firstDay, shift.date), start, pastMidnight ? 24 * 60 : end)) return false;
  if (pastMidnight && end > 0) {
    const nextDate = addDays(shift.date, 1);
    const nextDay = availabilityFor(patterns, shift.staffId, nextDate);
    if (nextDay !== null && !insideWindow(windowForDate(nextDay, nextDate), 0, end)) return false;
  }
  return true;
}

export function describeWindowTimes(window: AvailabilityWindow | null): string {
  if (window === null) return "Not available";
  if (window.from === "00:00" && window.to === MIDNIGHT_END) return "Any time";
  return `${clockWords(window.from)} to ${clockWords(window.to)}`;
}

export function clockWords(clockTime: string): string {
  if (clockTime === MIDNIGHT_END) return "midnight";
  const hour = Number(clockTime.slice(0, 2));
  const minutes = clockTime.slice(3, 5);
  const suffix = hour >= 12 ? "pm" : "am";
  const twelveHour = hour % 12 === 0 ? 12 : hour % 12;
  return minutes === "00" ? `${twelveHour}${suffix}` : `${twelveHour}:${minutes}${suffix}`;
}

export interface AvailabilityPerson {
  staffId: string;
  employmentType: "casual" | "partTime" | "fullTime" | null;
}

// Restaurant and Hospitality part timers (clause 10.7(a) in both, as recorded in sources.md): extra hours only inside
// the availability they agreed, so a shift outside it is something to fix. For everyone else a shift outside what
// they said is a check.
const PART_TIME_AVAILABILITY_AWARDS = ["MA000119", "MA000009"];

// True when working outside approved availability is something to fix for this person, not just a check
export function availabilityIsMustFix(employmentType: AvailabilityPerson["employmentType"], awardCode: string | null): boolean {
  return employmentType === "partTime" && awardCode !== null && PART_TIME_AVAILABILITY_AWARDS.includes(awardCode);
}

// A warning for each worked shift outside the person's approved availability. Never a cost.
export function availabilityConflicts(
  shifts: readonly AvailabilityShift[],
  patterns: readonly AvailabilityPattern[],
  people: readonly AvailabilityPerson[],
  awardCode: string | null,
): RosterWarning[] {
  const typeById = new Map(people.map((person) => [person.staffId, person.employmentType]));
  const warnings: RosterWarning[] = [];
  for (const shift of shifts) {
    if (shiftInsideAvailability(shift, patterns)) continue;
    const mustFix = availabilityIsMustFix(typeById.get(shift.staffId) ?? null, awardCode);
    warnings.push({
      staffId: shift.staffId,
      date: shift.date,
      kind: "outsideAvailability",
      severity: mustFix ? "mustFix" : "check",
      text: "is rostered outside the hours they said they can work",
      clause: mustFix ? `${awardCode} 10.7(a)` : "Availability",
    });
  }
  return warnings;
}

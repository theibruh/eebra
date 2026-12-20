// Store policies: how much notice staff give for leave, for days they can't work and for a change to
// their weekly availability. The owner sets them per store. Pure, used by the stores route to check
// an edit and later by the requests routes and the browser to work out whether notice was enough.

export const NOTICE_DAYS_FLOOR = 0;
export const NOTICE_DAYS_CEILING = 90;
// Agreed with Ibrahim 20 Dec 2026: 14 days for all three unless the owner changes it
export const DEFAULT_NOTICE_DAYS = 14;

export const POLICY_KEYS = ["leaveNoticeDays", "unavailableNoticeDays", "availabilityNoticeDays"] as const;
export type PolicyKey = (typeof POLICY_KEYS)[number];

export type StorePolicies = Record<PolicyKey, number>;

export const POLICY_LABELS: Record<PolicyKey, string> = {
  leaveNoticeDays: "Leave notice",
  unavailableNoticeDays: "Days they can't work notice",
  availabilityNoticeDays: "Availability change notice",
};

export const DEFAULT_STORE_POLICIES: StorePolicies = {
  leaveNoticeDays: DEFAULT_NOTICE_DAYS,
  unavailableNoticeDays: DEFAULT_NOTICE_DAYS,
  availabilityNoticeDays: DEFAULT_NOTICE_DAYS,
};

// What is saved on a store item. Missing keys (or a missing object) read as the defaults.
export type SavedStorePolicies = Partial<Record<PolicyKey, number>>;

function isNoticeDays(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= NOTICE_DAYS_FLOOR && value <= NOTICE_DAYS_CEILING;
}

// The policies a store runs on, with defaults filled in. Anything saved that is not a valid number reads as the default.
export function storePoliciesOf(record: { policies?: SavedStorePolicies | null }): StorePolicies {
  const saved = record.policies ?? {};
  const read = { ...DEFAULT_STORE_POLICIES };
  for (const key of POLICY_KEYS) {
    const value = saved[key];
    if (isNoticeDays(value)) read[key] = value;
  }
  return read;
}

export type PoliciesPatchReading = { ok: true; patch: SavedStorePolicies } | { ok: false; message: string };

// Reads the "policies" part of a request body: an object with only the keys being changed.
export function readStorePoliciesPatch(raw: unknown): PoliciesPatchReading {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, message: "Policies must be an object" };
  }
  const body = raw as Record<string, unknown>;
  const allowed = new Set<string>(POLICY_KEYS);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) return { ok: false, message: `Policies has an unknown field: ${key}` };
  }
  const patch: SavedStorePolicies = {};
  for (const key of POLICY_KEYS) {
    if (!(key in body)) continue;
    const value = body[key];
    if (!isNoticeDays(value)) {
      return {
        ok: false,
        message: `${POLICY_LABELS[key]} must be a whole number of days from ${NOTICE_DAYS_FLOOR} to ${NOTICE_DAYS_CEILING}`,
      };
    }
    patch[key] = value;
  }
  if (Object.keys(patch).length === 0) return { ok: false, message: "Policies has nothing to change" };
  return { ok: true, patch };
}

// The saved object after a patch: every key written, so a later change to the defaults never moves a store
export function mergeStorePolicies(saved: { policies?: SavedStorePolicies | null }, patch: SavedStorePolicies): StorePolicies {
  return { ...storePoliciesOf(saved), ...patch };
}

// Whole days between two YYYY-MM-DD dates (later minus earlier), counted on the calendar
export function daysBetween(fromDate: string, toDate: string): number {
  const from = Date.UTC(Number(fromDate.slice(0, 4)), Number(fromDate.slice(5, 7)) - 1, Number(fromDate.slice(8, 10)));
  const to = Date.UTC(Number(toDate.slice(0, 4)), Number(toDate.slice(5, 7)) - 1, Number(toDate.slice(8, 10)));
  return Math.round((to - from) / 86_400_000);
}

export interface NoticeCheck {
  // Days from the day the request is made to the first day it covers
  daysGiven: number;
  daysRequired: number;
  enough: boolean;
}

// Notice is counted from the request date to the first day affected. Asking today for tomorrow gives 1 day.
export function checkNotice(requestDate: string, firstAffectedDate: string, daysRequired: number): NoticeCheck {
  const daysGiven = daysBetween(requestDate, firstAffectedDate);
  return { daysGiven, daysRequired, enough: daysGiven >= daysRequired };
}

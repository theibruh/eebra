// Staff requests: days someone can't work, annual leave, personal (sick or carer's) leave and other leave.
// Pure rules used by the backend routes and by the browser. Dates are whole days, YYYY-MM-DD.
//
// Notice (agreed with Ibrahim 20 Dec 2026, option A): a request inside the store's notice days is still
// accepted and flagged short notice. Only an owner or manager can approve it, and must give a reason,
// which is kept on the request for good as the paper trail.

import { addDays, isCalendarDate } from "./roster-week.ts";
import { checkNotice, daysBetween, type StorePolicies } from "./store-policies.ts";
import type { RosterWarning } from "./roster-rules.ts";

export const REQUEST_KINDS = ["unavailable", "annualLeave", "personalLeave", "other"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

export const REQUEST_STATUSES = ["pending", "approved", "rejected", "cancelled"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const REQUEST_KIND_LABELS: Record<RequestKind, string> = {
  unavailable: "Can't work",
  annualLeave: "Annual leave",
  personalLeave: "Sick or carer's leave",
  other: "Other leave",
};

export const REQUEST_NOTE_CEILING = 200;
export const REASON_CEILING = 200;
// Longest single request, in days
export const REQUEST_SPAN_CEILING = 366;
// Sick leave is often recorded after the fact, so it may start this many days back
export const PERSONAL_LEAVE_LOOKBACK_DAYS = 14;
// Most requests a person can have waiting at once, so nobody can fill a store's inbox
export const PENDING_REQUEST_CEILING = 30;

// The proof an owner or manager approved a request that came in too late
export interface RequestOverride {
  reason: string;
  byUserId: string;
  byEmail: string;
  at: string;
  daysRequired: number;
  daysGiven: number;
}

// What is saved under STORE#<storeId> with the sort key REQUEST#<startDate>#<requestId>
export interface StaffRequestRecord {
  PK: string;
  SK: string;
  // GSI1PK REQ#<storeId>#<staffId>, GSI1SK <startDate>#<requestId>: one person's requests in date order
  GSI1PK: string;
  GSI1SK: string;
  orgId: string;
  storeId: string;
  requestId: string;
  staffId: string;
  kind: RequestKind;
  startDate: string;
  endDate: string;
  note: string | null;
  status: RequestStatus;
  // Notice the person gave and the store needed, counted when the request was made
  daysGiven: number;
  daysRequired: number;
  shortNotice: boolean;
  createdAt: string;
  createdByUserId: string;
  createdByEmail: string;
  // A manager or owner entered it for the person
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

// The notice a kind of request needs. Sick and carer's leave can't be planned, so it has none.
export function noticeDaysFor(kind: RequestKind, policies: StorePolicies): number {
  if (kind === "unavailable") return policies.unavailableNoticeDays;
  if (kind === "personalLeave") return 0;
  return policies.leaveNoticeDays;
}

export interface RequestDraft {
  kind: RequestKind;
  startDate: string;
  endDate: string;
  note: string | null;
}

export type DraftReading = { ok: true; draft: RequestDraft } | { ok: false; message: string };

function isRequestKind(value: unknown): value is RequestKind {
  return typeof value === "string" && (REQUEST_KINDS as readonly string[]).includes(value);
}

function isDate(value: unknown): value is string {
  return typeof value === "string" && isCalendarDate(value);
}

// Checks the parts of a request body that describe the days off. `today` is the browser's date.
export function readRequestDraft(body: Record<string, unknown>, today: string): DraftReading {
  const { kind, startDate, endDate, note } = body;
  if (!isRequestKind(kind)) return { ok: false, message: "Pick what kind of request this is" };
  if (!isDate(startDate)) return { ok: false, message: "Pick the first day" };
  if (!isDate(endDate)) return { ok: false, message: "Pick the last day" };
  if (endDate < startDate) return { ok: false, message: "The last day can't be before the first day" };
  if (daysBetween(startDate, endDate) + 1 > REQUEST_SPAN_CEILING) {
    return { ok: false, message: `A request can cover at most ${REQUEST_SPAN_CEILING} days` };
  }
  const earliest = kind === "personalLeave" ? addDays(today, -PERSONAL_LEAVE_LOOKBACK_DAYS) : today;
  if (startDate < earliest) {
    return {
      ok: false,
      message:
        kind === "personalLeave"
          ? `Sick or carer's leave can start at most ${PERSONAL_LEAVE_LOOKBACK_DAYS} days ago`
          : "The first day can't be in the past",
    };
  }
  let cleanNote: string | null = null;
  if (note !== undefined && note !== null) {
    if (typeof note !== "string") return { ok: false, message: "The note must be text" };
    const trimmed = note.trim();
    if (trimmed.length > REQUEST_NOTE_CEILING) {
      return { ok: false, message: `The note can be up to ${REQUEST_NOTE_CEILING} characters` };
    }
    cleanNote = trimmed.length === 0 ? null : trimmed;
  }
  return { ok: true, draft: { kind, startDate, endDate, note: cleanNote } };
}

// A first day more than this far ahead is allowed, but is more likely the wrong year
export const FAR_AHEAD_DAYS = 366;

export function isFarAhead(startDate: string, today: string): boolean {
  return daysBetween(today, startDate) > FAR_AHEAD_DAYS;
}

export interface NoticePlan {
  daysGiven: number;
  daysRequired: number;
  shortNotice: boolean;
}

// Works out the notice a new request gives against the store's rule
export function planNotice(draft: RequestDraft, today: string, policies: StorePolicies): NoticePlan {
  const daysRequired = noticeDaysFor(draft.kind, policies);
  const check = checkNotice(today, draft.startDate, daysRequired);
  // Sick leave recorded after the day has no notice rule, so it is never short notice
  const shortNotice = draft.kind === "personalLeave" ? false : !check.enough;
  return { daysGiven: check.daysGiven, daysRequired, shortNotice };
}

export function isActiveStatus(status: RequestStatus): boolean {
  return status === "pending" || status === "approved";
}

export function requestsOverlap(left: { startDate: string; endDate: string }, right: { startDate: string; endDate: string }): boolean {
  return left.startDate <= right.endDate && right.startDate <= left.endDate;
}

export function requestCoversDate(request: { startDate: string; endDate: string }, date: string): boolean {
  return request.startDate <= date && date <= request.endDate;
}

export type ReasonReading = { ok: true; reason: string | null } | { ok: false; message: string };

// A reason is optional text up to the ceiling. Blank reads as none.
export function readReason(raw: unknown, label = "The reason"): ReasonReading {
  if (raw === undefined || raw === null) return { ok: true, reason: null };
  if (typeof raw !== "string") return { ok: false, message: `${label} must be text` };
  const trimmed = raw.trim();
  if (trimmed.length > REASON_CEILING) return { ok: false, message: `${label} can be up to ${REASON_CEILING} characters` };
  return { ok: true, reason: trimmed.length === 0 ? null : trimmed };
}

export type DecisionAction = "approve" | "reject" | "cancel";

export interface Decider {
  userId: string;
  email: string;
  at: string;
}

export type DecisionPlan =
  | { ok: true; status: RequestStatus; override: RequestOverride | null; decisionNote: string | null }
  | { ok: false; code: "notPending" | "cannotCancel" | "reasonNeeded"; message: string };

// What a decision does to a request. Approving a short notice request needs a reason, kept as the override.
export function planDecision(
  request: Pick<StaffRequestRecord, "status" | "shortNotice" | "daysGiven" | "daysRequired">,
  action: DecisionAction,
  reason: string | null,
  decider: Decider,
): DecisionPlan {
  if (action === "cancel") {
    if (!isActiveStatus(request.status)) {
      return { ok: false, code: "cannotCancel", message: "That request is already closed" };
    }
    return { ok: true, status: "cancelled", override: null, decisionNote: reason };
  }
  if (request.status !== "pending") {
    return { ok: false, code: "notPending", message: "Someone already decided this request. Reload to see it." };
  }
  if (action === "reject") {
    return { ok: true, status: "rejected", override: null, decisionNote: reason };
  }
  if (request.shortNotice) {
    if (reason === null) {
      return {
        ok: false,
        code: "reasonNeeded",
        message: `This request gave ${request.daysGiven} days' notice and the store needs ${request.daysRequired}. Give a reason to approve it anyway.`,
      };
    }
    return {
      ok: true,
      status: "approved",
      decisionNote: reason,
      override: {
        reason,
        byUserId: decider.userId,
        byEmail: decider.email,
        at: decider.at,
        daysRequired: request.daysRequired,
        daysGiven: request.daysGiven,
      },
    };
  }
  return { ok: true, status: "approved", override: null, decisionNote: reason };
}

export type StaffCancelPlan = { ok: true } | { ok: false; message: string };

// Staff can cancel their own request while it is pending, or an approved one that hasn't started yet.
// Once approved leave has started, only a manager can change it.
export function planStaffCancel(request: Pick<StaffRequestRecord, "status" | "startDate">, today: string): StaffCancelPlan {
  if (!isActiveStatus(request.status)) return { ok: false, message: "That request is already closed" };
  if (request.status === "approved" && request.startDate <= today) {
    return { ok: false, message: "That leave has already started. Ask your manager to change it." };
  }
  return { ok: true };
}

// Builds the saved record for a new request
export function buildRequestRecord(input: {
  orgId: string;
  storeId: string;
  staffId: string;
  requestId: string;
  draft: RequestDraft;
  notice: NoticePlan;
  at: string;
  byUserId: string;
  byEmail: string;
  byManager: boolean;
}): StaffRequestRecord {
  const { draft, notice } = input;
  return {
    PK: `STORE#${input.storeId}`,
    SK: `REQUEST#${draft.startDate}#${input.requestId}`,
    GSI1PK: `REQ#${input.storeId}#${input.staffId}`,
    GSI1SK: `${draft.startDate}#${input.requestId}`,
    orgId: input.orgId,
    storeId: input.storeId,
    requestId: input.requestId,
    staffId: input.staffId,
    kind: draft.kind,
    startDate: draft.startDate,
    endDate: draft.endDate,
    note: draft.note,
    status: "pending",
    daysGiven: notice.daysGiven,
    daysRequired: notice.daysRequired,
    shortNotice: notice.shortNotice,
    createdAt: input.at,
    createdByUserId: input.byUserId,
    createdByEmail: input.byEmail,
    createdByManager: input.byManager,
    updatedAt: input.at,
  };
}

// ---------------------------------------------------------------- time off on the roster

// What the roster week sends about a request: no note, no names of who decided
export interface TimeOffItem {
  requestId: string;
  staffId: string;
  kind: RequestKind;
  startDate: string;
  endDate: string;
  status: RequestStatus;
  shortNotice: boolean;
}

const KIND_NOUNS: Record<RequestKind, string> = {
  unavailable: "time they can't work",
  annualLeave: "annual leave",
  personalLeave: "sick or carer's leave",
  other: "other leave",
};

// Short words for a grid cell
const KIND_CELL_WORDS: Record<RequestKind, string> = {
  unavailable: "Can't work",
  annualLeave: "Annual leave",
  personalLeave: "Sick leave",
  other: "On leave",
};

// The time off that covers a person's day. An approved request wins over one still waiting.
export function timeOffOn(items: readonly TimeOffItem[], staffId: string, date: string): TimeOffItem | null {
  let waiting: TimeOffItem | null = null;
  for (const item of items) {
    if (item.staffId !== staffId || !requestCoversDate(item, date) || !isActiveStatus(item.status)) continue;
    if (item.status === "approved") return item;
    waiting = item;
  }
  return waiting;
}

// The shifts someone is expected to turn up for: approved time off means they won't, even while the shift is still on the
// roster. Used for cover, so a day is never called covered by a person who has the day off.
export function withoutApprovedLeave<S extends { staffId: string; date: string }>(shifts: readonly S[], items: readonly TimeOffItem[]): S[] {
  return shifts.filter((shift) => timeOffOn(items, shift.staffId, shift.date)?.status !== "approved");
}

// "Annual leave" for approved time off, "Asked: Annual leave" while it waits
export function timeOffCellWords(item: TimeOffItem): string {
  return item.status === "approved" ? KIND_CELL_WORDS[item.kind] : `Asked: ${KIND_CELL_WORDS[item.kind]}`;
}

// A warning for every worked shift that falls on a day of approved or waiting time off. Approved is
// something to fix (red), waiting is something to check (amber). Never a cost.
export function timeOffConflicts(
  shifts: readonly { staffId: string; date: string }[],
  items: readonly TimeOffItem[],
): RosterWarning[] {
  const warnings: RosterWarning[] = [];
  for (const shift of shifts) {
    const item = timeOffOn(items, shift.staffId, shift.date);
    if (!item) continue;
    const approved = item.status === "approved";
    warnings.push({
      staffId: shift.staffId,
      date: shift.date,
      kind: "timeOff",
      severity: approved ? "mustFix" : "check",
      text: approved
        ? `has an approved request for ${KIND_NOUNS[item.kind]}, and a shift on that day`
        : `has asked for ${KIND_NOUNS[item.kind]} (not answered yet), and a shift on that day`,
      clause: "Time off request",
    });
  }
  return warnings;
}

import type { PlannedBreak } from "@eebra/core/shift-breaks";
import type { AgreeRefusal } from "@eebra/core/my-roster";
import type { RecordsEarlierRequests, RecordsRequest, StoreRecordsDays, StoreRecordsStart } from "@eebra/core/store-records";
import type { PayrollMatch } from "@eebra/core/myob-timesheets";
import type { ActivityKind } from "@eebra/core/activity";
import type { AddedBy, ClockTimes, TimeCorrection, TypedTimes } from "@eebra/core/clock-corrections";
import type { StorePolicies } from "@eebra/core/store-policies";
import type { KioskSettings } from "@eebra/core/clock-times";
import type { RecordPayStatus } from "@eebra/core/clock-pay";
import type { StoreTimeZone } from "@eebra/core/kiosk";
import type { AvailabilityPattern, WeekAvailability } from "@eebra/core/staff-availability";
import type { RequestKind, RequestOverride, RequestStatus, TimeOffItem } from "@eebra/core/staff-requests";
import { fetchAuthSession } from "aws-amplify/auth";
import type { EmploymentType, OpeningHours, PublishedCopy, RosterStatus, StandingShifts } from "@eebra/core/types";
import type { RosteredShift, RosteredWeekInfo } from "@eebra/core/rostered-side";
import type { FillSource, SkippedShift } from "@eebra/core/standing-shifts";
import type { AttentionStoreInput } from "@eebra/core/attention";
import type { BreakKind, ClockAction } from "@eebra/core/clock-times";
import type { BreakLengths } from "@eebra/core/kiosk-countdown";
import type { PublishedChange } from "@eebra/core/roster-lifecycle";
import type { AbsenceDraft, AbsenceReason, ShiftAbsence } from "@eebra/core/shift-absence";
import type { StoreWageSettings, StoreWageSettingsPatch } from "@eebra/core/store-wage-settings";
import type { StaffClassification, StaffWageExtras } from "@eebra/core/staff-wage-settings";

export interface WhoAmIPayload {
  orgId: string;
  userId: string;
  email: string;
  role: string;
  storeIds: string[];
  // The org owner's email, so managers know who to ask. Owners get their own
  ownerEmail: string | null;
  // Where they work as staff, with their name there. Empty for owners and managers who don't work shifts.
  staffPlaces: StaffPlace[];
  // Managers only, given by the owner: they may decide their own requests and clock times and unlock a week
  adminAccess?: boolean;
  // First time tips this person dismissed, on any device. Older answers may leave it out.
  seenTips?: string[];
  // Settings page: whether tips show, and the store the store pages open on (null for the first one)
  showTips?: boolean;
  homeStoreId?: string | null;
}

export interface StaffPlace {
  storeId: string;
  storeName: string;
  staffId: string;
  fullName: string;
}

// Whether a person on the Staff list can sign in: none, invited (not signed in yet) or active
export type StaffAccessStatus = "none" | "invited" | "active";

export interface StaffAccess {
  status: StaffAccessStatus;
  // The email they sign in with, null when they have no sign in
  email: string | null;
}

// What pressing Invite did: a new sign in, a link to the sign in they already have, or the email sent again
export type StaffInviteOutcome = "invited" | "linked" | "resent";

export interface StoreDetails {
  name: string;
  address: string | null;
  // First day of the roster week, 1 is Monday up to 7 is Sunday
  weekStartDay: number;
  // Null means not set yet, so the roster skips the cover check
  openingHours: OpeningHours | null;
}

// The award, state and holiday region ride along on create and edit
export type StoreChanges = Partial<StoreDetails> &
  StoreWageSettingsPatch & { policies?: Partial<StorePolicies>; kioskSettings?: Partial<KioskSettings> };

// Older stores come back with a null award and state
export interface StoreView extends StoreDetails, StoreWageSettings {
  storeId: string;
  // Notice days, with the defaults filled in
  policies: StorePolicies;
  // Kiosk window and overstay minutes, with defaults. Older API answers may leave it out.
  kioskSettings?: KioskSettings;
  createdAt: string;
  updatedAt: string;
}

export interface StaffDetails {
  fullName: string;
  dateOfBirth: string;
  positionTitle: string | null;
  maxWeeklyHours: number | null;
  employmentType: EmploymentType;
  contactEmail: string | null;
  contactPhone: string | null;
}

// The level, start date and the other things the wage engine reads about a person
export interface StaffPay extends StaffWageExtras {
  // Null when not set, or when it was picked under an award the store no longer uses
  classification: StaffClassification | null;
  startDate: string | null;
}

export type StaffChanges = Partial<StaffDetails> & Partial<StaffPay>;

// People added before employment types existed come back with a null type
export interface StaffView extends Omit<StaffDetails, "employmentType">, StaffPay {
  employmentType: EmploymentType | null;
  // All seven days, null where they have no standing shift
  standingShifts: StandingShifts;
  access: StaffAccess;
  staffId: string;
  storeId: string;
  createdAt: string;
  updatedAt: string;
}

export type ShiftPeriod = "AM" | "PM";

export interface ShiftTemplateDetails {
  name: string;
  startTime: string;
  endTime: string;
  // The unpaid total follows from the meal breaks
  breaks: PlannedBreak[];
}

export type ShiftTemplateChanges = Partial<ShiftTemplateDetails>;

export interface ShiftTemplateView extends Omit<ShiftTemplateDetails, "breaks"> {
  unpaidBreakMinutes: number;
  // Null on a shift saved before breaks had kinds and times: only the total is known
  breaks: PlannedBreak[] | null;
  templateId: string;
  storeId: string;
  period: ShiftPeriod;
  paidMinutes: number;
  crossesMidnight: boolean;
  createdAt: string;
  updatedAt: string;
}

export class ApiRejection extends Error {
  readonly statusCode: number;
  // Set when a staff delete is refused because the person is still rostered
  readonly nextShiftDate: string | null;

  constructor(statusCode: number, message: string, nextShiftDate: string | null = null) {
    super(message);
    this.statusCode = statusCode;
    this.nextShiftDate = nextShiftDate;
  }
}

const apiRoot = import.meta.env.VITE_API_URL.replace(/\/+$/, "");

const READ_RETRY_MS = 800;
const UNREACHABLE_MESSAGE = "Couldn't reach Eebra. Check your connection and try again.";

// What the person sees. Refusals such as 400 or 409 carry a message written for them, so those pass through.
function messageForUser(status: number, serverMessage: string | undefined): string {
  if (status === 401) return "Your sign in has expired. Sign out and sign in again.";
  // A 429 from Eebra itself (such as the daily invite email limit) explains itself
  if (status === 429) return serverMessage ?? "Eebra is temporarily unavailable. Try again in a minute.";
  // A busy or switched off service answers 502, 503 or 504 before any of our code runs
  if (status === 502 || status === 503 || status === 504) return "Eebra is temporarily unavailable. Try again in a minute.";
  if (status >= 500) return "Something went wrong on our end. Try again.";
  // Signed in before the sign up finished saving, which takes a few seconds
  if (status === 403 && serverMessage === "User not provisioned in database") return "Your account is still being set up. Wait a few seconds, then try again.";
  return serverMessage ?? "That didn't work. Try again.";
}

async function buildBearerHeader(): Promise<Record<string, string>> {
  const liveSession = await fetchAuthSession();
  const accessToken = liveSession.tokens?.accessToken?.toString();
  if (!accessToken) {
    throw new ApiRejection(401, "You are signed out.");
  }
  return { Authorization: `Bearer ${accessToken}` };
}

async function callApi<ReplyShape>(
  route: string,
  verb: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" = "GET",
  jsonPayload?: unknown,
): Promise<ReplyShape> {
  // The console keeps the technical detail for debugging. Never log tokens or request bodies.
  const callName = `${verb} ${route}`;
  let reply: Response;
  try {
    const outgoingHeaders = await buildBearerHeader();
    if (jsonPayload !== undefined) {
      outgoingHeaders["Content-Type"] = "application/json";
    }
    const send = () =>
      fetch(`${apiRoot}${route}`, {
        method: verb,
        headers: outgoingHeaders,
        body: jsonPayload !== undefined ? JSON.stringify(jsonPayload) : undefined,
      });
    // A dropped connection is tried once more, for reads only: a save might have landed before its reply was lost
    reply =
      verb === "GET"
        ? await send().catch(async () => {
            await new Promise((resume) => setTimeout(resume, READ_RETRY_MS));
            return send();
          })
        : await send();
  } catch (cause) {
    console.error(`[api] ${callName} got no reply`, cause);
    if (cause instanceof ApiRejection) throw cause;
    throw new ApiRejection(0, UNREACHABLE_MESSAGE);
  }

  if (!reply.ok) {
    const failureBody = await reply.json().catch(() => null);
    console.error(`[api] ${callName} failed with status ${reply.status}`, failureBody);
    throw new ApiRejection(
      reply.status,
      messageForUser(reply.status, failureBody?.error),
      failureBody?.nextShiftDate ?? null,
    );
  }

  // A 204 reply has no body to parse
  if (reply.status === 204) {
    return undefined as ReplyShape;
  }
  return (await reply.json()) as ReplyShape;
}

// The page and the role check in App ask at almost the same moment, so they share one request.
// A reply is reused for a few seconds only, and forgotten on sign out.
const WHO_AM_I_REUSE_MS = 5000;
let recentWhoAmI: { promise: Promise<WhoAmIPayload>; askedAt: number } | null = null;

export function fetchWhoAmI(): Promise<WhoAmIPayload> {
  const now = Date.now();
  if (recentWhoAmI && now - recentWhoAmI.askedAt < WHO_AM_I_REUSE_MS) return recentWhoAmI.promise;
  const promise = callApi<WhoAmIPayload>("/me");
  const entry = { promise, askedAt: now };
  recentWhoAmI = entry;
  // A failed answer is never reused
  promise.catch(() => {
    if (recentWhoAmI === entry) recentWhoAmI = null;
  });
  return promise;
}

export function forgetWhoAmI(): void {
  recentWhoAmI = null;
}

// Remembers on the person's login that they dismissed a first time tip. Safe to send twice.
export function markTipSeen(tipId: string): Promise<void> {
  return callApi<void>("/me/seen-tips", "POST", { tipId });
}

export interface MySettings {
  showTips: boolean;
  homeStoreId: string | null;
  seenTips: string[];
}

// Changes the signed in person's own settings. The next page asks who they are again, so it sees the change.
export async function saveMySettings(change: { showTips?: boolean; homeStoreId?: string | null; restartTips?: true }): Promise<MySettings> {
  const saved = await callApi<MySettings>("/me/settings", "PATCH", change);
  forgetWhoAmI();
  return saved;
}

export async function fetchStores(): Promise<StoreView[]> {
  const listing = await callApi<{ stores: StoreView[] }>("/stores");
  return listing.stores;
}

export function createStore(
  draft: StoreDetails & StoreWageSettingsPatch & { policies?: Partial<StorePolicies>; kioskSettings?: Partial<KioskSettings> },
): Promise<StoreView> {
  return callApi<StoreView>("/stores", "POST", draft);
}

export function updateStore(storeId: string, changes: StoreChanges): Promise<StoreView> {
  return callApi<StoreView>(`/stores/${encodeURIComponent(storeId)}`, "PATCH", changes);
}

// A store the owner removed: hidden everywhere, nothing deleted yet
export interface RemovedStoreView {
  storeId: string;
  name: string;
  address: string | null;
  createdAt: string;
  removedAt: string;
  removedByEmail: string | null;
  hasClockRecords: boolean;
  // Null when it doesn't have to wait
  deletableFrom: string | null;
  canDeleteNow: boolean;
  // Set when a delete for good was started and hasn't finished
  deletingSince: string | null;
  deletingByEmail: string | null;
}

export interface StoreDeletionStep {
  done: boolean;
  removedCount: number;
  waitSeconds: number;
}

export async function fetchRemovedStores(): Promise<RemovedStoreView[]> {
  const listing = await callApi<{ stores: RemovedStoreView[] }>("/stores/removed");
  return listing.stores;
}

export async function removeStore(storeId: string): Promise<void> {
  await callApi(`/stores/${encodeURIComponent(storeId)}/remove`, "POST", {});
}

export async function restoreStore(storeId: string): Promise<StoreView> {
  const reply = await callApi<{ store: StoreView }>(`/stores/${encodeURIComponent(storeId)}/restore`, "POST", {});
  return reply.store;
}

// Deletes one part of a removed store for good. Call again until done. The name is only needed to start.
export function deleteRemovedStore(storeId: string, confirmName: string | null): Promise<StoreDeletionStep> {
  return callApi(`/stores/${encodeURIComponent(storeId)}/delete`, "POST", confirmName === null ? {} : { confirmName });
}

// invited until they choose their own password, missing when the Cognito sign in is gone
export type ManagerStatus = "invited" | "active" | "missing";

export interface ManagerView {
  userId: string;
  email: string;
  storeIds: string[];
  status: ManagerStatus;
  invitedAt: string;
  adminAccess: boolean;
  adminAccessSince: string | null;
}

export async function fetchManagers(): Promise<ManagerView[]> {
  const listing = await callApi<{ managers: ManagerView[] }>("/managers");
  return listing.managers;
}

// promoted is true when the email already signed in as staff and now manages these stores too
export function inviteManager(email: string, storeIds: string[]): Promise<{ manager: ManagerView; promoted?: boolean }> {
  return callApi<{ manager: ManagerView; promoted?: boolean }>("/managers", "POST", { email, storeIds });
}

export async function updateManagerStores(userId: string, storeIds: string[]): Promise<ManagerView> {
  const reply = await callApi<{ manager: ManagerView }>(`/managers/${encodeURIComponent(userId)}`, "PATCH", {
    storeIds,
  });
  return reply.manager;
}

export async function setManagerAdminAccess(userId: string, adminAccess: boolean): Promise<ManagerView> {
  const reply = await callApi<{ manager: ManagerView }>(`/managers/${encodeURIComponent(userId)}`, "PATCH", { adminAccess });
  return reply.manager;
}

// One line of the activity history. `what` reads on from the name: "approved their own annual leave, 4 to 6 Jan".
export interface ActivityEntry {
  id: string;
  at: string;
  kind: ActivityKind;
  action: string;
  storeId: string | null;
  storeName: string | null;
  byUserId: string;
  byEmail: string;
  byRole: string;
  what: string;
  before: string | null;
  after: string | null;
  ownItem: boolean;
  usedAdminAccess: boolean;
}

export interface ActivityPerson {
  userId: string;
  email: string;
  role: string;
  name: string | null;
}

export interface ActivityFilters {
  store: string;
  by: string;
  kind: string;
}

export interface ActivityPagePayload {
  entries: ActivityEntry[];
  // Where the next page starts. Set with few or no entries when there was a lot to look through.
  nextBefore: string | null;
  // Only with the first page
  people?: ActivityPerson[];
}

export function fetchActivity(filters: ActivityFilters, before: string | null): Promise<ActivityPagePayload> {
  const query = new URLSearchParams();
  if (filters.store) query.set("store", filters.store);
  if (filters.by) query.set("by", filters.by);
  if (filters.kind) query.set("kind", filters.kind);
  if (before) query.set("before", before);
  const text = query.toString();
  return callApi<ActivityPagePayload>(`/activity${text ? `?${text}` : ""}`);
}

// A new temporary password by email, for a manager who hasn't signed in yet
export async function resendManagerInvite(userId: string): Promise<void> {
  await callApi<{ email: string }>(`/managers/${encodeURIComponent(userId)}/invite`, "POST");
}

export async function removeManager(userId: string): Promise<void> {
  await callApi<void>(`/managers/${encodeURIComponent(userId)}`, "DELETE");
}

function staffRoute(storeId: string): string {
  return `/stores/${encodeURIComponent(storeId)}/staff`;
}

export async function fetchStaff(storeId: string): Promise<StaffView[]> {
  const listing = await callApi<{ staff: StaffView[] }>(staffRoute(storeId));
  return listing.staff;
}

export function createStaffMember(storeId: string, details: StaffDetails & Partial<StaffPay>): Promise<StaffView> {
  return callApi<StaffView>(staffRoute(storeId), "POST", details);
}

export function updateStaffMember(storeId: string, staffId: string, changes: StaffChanges): Promise<StaffView> {
  return callApi<StaffView>(`${staffRoute(storeId)}/${encodeURIComponent(staffId)}`, "PATCH", changes);
}

// Sends only the days being changed. The server merges them into the saved week.
export function updateStandingShifts(
  storeId: string,
  staffId: string,
  changedDays: Partial<StandingShifts>,
): Promise<StaffView> {
  return callApi<StaffView>(`${staffRoute(storeId)}/${encodeURIComponent(staffId)}`, "PATCH", {
    standingShifts: changedDays,
  });
}

export async function removeStaffMember(storeId: string, staffId: string): Promise<void> {
  await callApi<void>(`${staffRoute(storeId)}/${encodeURIComponent(staffId)}`, "DELETE");
}

// Gives them their own sign in, links the one they have, or sends the invite email again
export function inviteStaffAccess(
  storeId: string,
  staffId: string,
  email: string,
): Promise<{ outcome: StaffInviteOutcome; staff: StaffView }> {
  return callApi(`${staffRoute(storeId)}/${encodeURIComponent(staffId)}/access`, "POST", { email });
}

export async function removeStaffAccess(storeId: string, staffId: string): Promise<void> {
  await callApi<void>(`${staffRoute(storeId)}/${encodeURIComponent(staffId)}/access`, "DELETE");
}

function shiftTemplateRoute(storeId: string): string {
  return `/stores/${encodeURIComponent(storeId)}/shift-templates`;
}

export async function fetchShiftTemplates(storeId: string): Promise<ShiftTemplateView[]> {
  const listing = await callApi<{ templates: ShiftTemplateView[] }>(shiftTemplateRoute(storeId));
  return listing.templates;
}

export function createShiftTemplate(storeId: string, details: ShiftTemplateDetails): Promise<ShiftTemplateView> {
  return callApi<ShiftTemplateView>(shiftTemplateRoute(storeId), "POST", details);
}

export function updateShiftTemplate(
  storeId: string,
  templateId: string,
  changes: ShiftTemplateChanges,
): Promise<ShiftTemplateView> {
  return callApi<ShiftTemplateView>(
    `${shiftTemplateRoute(storeId)}/${encodeURIComponent(templateId)}`,
    "PATCH",
    changes,
  );
}

export async function removeShiftTemplate(storeId: string, templateId: string): Promise<void> {
  await callApi<void>(`${shiftTemplateRoute(storeId)}/${encodeURIComponent(templateId)}`, "DELETE");
}

export interface RosterShiftView {
  staffId: string;
  date: string;
  // Null for a shift with its own times, made or changed by hand
  templateId: string | null;
  // Copied from the template when the shift was assigned, so it can differ from the template today
  templateName: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  breaks: PlannedBreak[] | null;
  // A note the person sees too
  staffNote: string | null;
  paidMinutes: number;
  crossesMidnight: boolean;
  period: ShiftPeriod;
  // Wage estimate ticks, false when never set
  extraHoursAgreed: boolean;
  noSchoolToday: boolean;
  dayOffMoved: boolean;
  // A sick call or other absence, null while they are coming in
  absence: ShiftAbsence | null;
  // On a replacement shift, the person it covers for
  coversStaffId: string | null;
  updatedAt: string;
}

// A shift outside the week on screen, with only what the wage estimate needs
export interface NearbyShiftView {
  staffId: string;
  date: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  breaks: PlannedBreak[] | null;
  extraHoursAgreed: boolean;
  noSchoolToday: boolean;
  dayOffMoved: boolean;
  absence: { reason: AbsenceReason; paidLeave: boolean } | null;
  // To copy last week into this one
  templateId: string | null;
  templateName: string;
  coversStaffId: string | null;
}

// Where a roster week is in its life. Status is null until the first shift is added or the week is published.
export interface RosterWeekStatusView {
  status: RosterStatus | null;
  // Sent back when publishing, so a week changed meanwhile is never published unseen
  updatedAt: string | null;
  // The copy staff see, null until first published
  published: PublishedCopy | null;
  lockedAt: string | null;
  lockedByEmail: string | null;
}

export interface RosterWeekView extends RosterWeekStatusView {
  weekStart: string;
  weekStartDay: number;
  days: string[];
  shifts: RosterShiftView[];
  // Shifts from the day before the week that run past midnight, used only for cover
  previousOvernight: RosterShiftView[];
  // Every shift from three weeks before this week to the end of the week after
  nearbyShifts: NearbyShiftView[];
  // Approved and waiting time off that touches the week
  timeOff: TimeOffItem[];
  // Approved availability patterns in force this week
  availability: AvailabilityPattern[];
}

function rosterRoute(storeId: string, weekStart: string): string {
  return `/stores/${encodeURIComponent(storeId)}/rosters/${encodeURIComponent(weekStart)}`;
}

function rosterShiftRoute(storeId: string, weekStart: string, date: string, staffId: string): string {
  return `${rosterRoute(storeId, weekStart)}/shifts/${encodeURIComponent(date)}/${encodeURIComponent(staffId)}`;
}

export function fetchRosterWeek(storeId: string, weekStart: string): Promise<RosterWeekView> {
  return callApi<RosterWeekView>(rosterRoute(storeId, weekStart));
}

export function assignRosterShift(
  storeId: string,
  weekStart: string,
  date: string,
  staffId: string,
  templateId: string,
  // The note already in that box, which stays when the person's shift is swapped for another
  staffNote: string | null,
): Promise<RosterShiftView> {
  return callApi<RosterShiftView>(rosterShiftRoute(storeId, weekStart, date, staffId), "PUT", { templateId, ...(staffNote === null ? {} : { staffNote }) });
}

// Gives someone the same shift as a person marked absent that day. The box must still be empty.
export function assignCoverShift(storeId: string, weekStart: string, date: string, staffId: string, coversStaffId: string): Promise<RosterShiftView> {
  return callApi<RosterShiftView>(rosterShiftRoute(storeId, weekStart, date, staffId), "PUT", { coversStaffId });
}

export interface ShiftDetailsChange {
  times?: { startTime: string; endTime: string; breaks: PlannedBreak[] };
  // Null takes the note off
  staffNote?: string | null;
}

// A shift with its own times, for this one day. The box must still be empty.
export function addOneOffShift(storeId: string, weekStart: string, date: string, staffId: string, details: ShiftDetailsChange): Promise<RosterShiftView> {
  return callApi<RosterShiftView>(rosterShiftRoute(storeId, weekStart, date, staffId), "PUT", { ...details, expectUpdatedAt: null });
}

// For changes worked out from an earlier view of the week: expectUpdatedAt null means the box must still be
// empty, a stamp means the shift there must still be that one, otherwise the server answers 409
export function assignRosterShiftIfUnchanged(
  storeId: string,
  weekStart: string,
  date: string,
  staffId: string,
  templateId: string,
  expectUpdatedAt: string | null,
): Promise<RosterShiftView> {
  return callApi<RosterShiftView>(rosterShiftRoute(storeId, weekStart, date, staffId), "PUT", { templateId, expectUpdatedAt });
}

export async function clearRosterShiftIfUnchanged(
  storeId: string,
  weekStart: string,
  date: string,
  staffId: string,
  expectUpdatedAt: string,
): Promise<void> {
  await callApi<void>(`${rosterShiftRoute(storeId, weekStart, date, staffId)}?expectUpdatedAt=${encodeURIComponent(expectUpdatedAt)}`, "DELETE");
}

export interface ShiftTickChange {
  extraHoursAgreed?: boolean;
  noSchoolToday?: boolean;
  dayOffMoved?: boolean;
  // A sick call to save, or null to undo it
  absence?: AbsenceDraft | null;
  // null removes the "covering for" link
  coversStaffId?: null;
}

// Saves a wage estimate tick, a sick call or a cover link change. updatedAt is the shift as last seen,
// so a shift changed meanwhile gets a 409.
export function tickRosterShift(
  storeId: string,
  weekStart: string,
  date: string,
  staffId: string,
  updatedAt: string,
  ticks: ShiftTickChange,
): Promise<RosterShiftView> {
  return callApi<RosterShiftView>(rosterShiftRoute(storeId, weekStart, date, staffId), "PATCH", { updatedAt, ...ticks });
}

// Changes one shift's times, breaks or note for that person and day only. Staff see them once the changes are published.
export function changeShiftDetails(storeId: string, weekStart: string, shift: Pick<RosterShiftView, "date" | "staffId" | "updatedAt">, details: ShiftDetailsChange): Promise<RosterShiftView> {
  return callApi<RosterShiftView>(`${rosterShiftRoute(storeId, weekStart, shift.date, shift.staffId)}/details`, "PATCH", { updatedAt: shift.updatedAt, ...details });
}

export async function clearRosterShift(
  storeId: string,
  weekStart: string,
  date: string,
  staffId: string,
): Promise<void> {
  await callApi<void>(rosterShiftRoute(storeId, weekStart, date, staffId), "DELETE");
}

// Publishes the week, or the changes since it was last published. updatedAt is the week as last loaded
// (null for a week never started); a week changed since then gets a 409.
export function publishRosterWeek(storeId: string, weekStart: string, updatedAt: string | null): Promise<RosterWeekStatusView> {
  return callApi<RosterWeekStatusView>(`${rosterRoute(storeId, weekStart)}/publish`, "POST", { updatedAt });
}

// One publish of a week, as the history list shows it
export interface PublishHistoryEntryView {
  at: string;
  byEmail: string;
  // Nothing was published before, so no changes are listed
  firstPublish: boolean;
  shiftCount: number;
  // Every change in that publish; changes holds at most 300 of them
  changeCount: number;
  changes: PublishedChange[];
  // Names at publish time, for people since removed from the store
  names: Record<string, string>;
  // "date|staffId" to when that person agreed to their change in this publish
  agreements: Record<string, string>;
}

export interface PublishHistoryPage {
  // Newest first
  entries: PublishHistoryEntryView[];
  // Pass back as before to load older publishes, null when there are none
  nextBefore: string | null;
}

// A week's publishes, newest first, a page at a time
export function fetchPublishHistory(storeId: string, weekStart: string, before: string | null = null): Promise<PublishHistoryPage> {
  const query = before === null ? "" : `?before=${encodeURIComponent(before)}`;
  return callApi<PublishHistoryPage>(`${rosterRoute(storeId, weekStart)}/history${query}`);
}

// My roster (a staff member's own shifts)

export interface MyShiftView {
  date: string;
  // The manager has recorded them as not working it, such as a sick call
  away?: boolean;
  templateName: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  breaks: PlannedBreak[] | null;
  // From the manager
  staffNote: string | null;
  paidMinutes: number;
  crossesMidnight: boolean;
  period: "AM" | "PM";
}

export interface MyRosterPlace {
  storeId: string;
  storeName: string;
  staffId: string;
  fullName: string;
  weekStartDay: number;
  // Oldest first: two weeks back, the week holding today, six ahead
  weekStarts: string[];
}

// A published week, with only this person's shifts
export interface MyRosterWeek {
  storeId: string;
  weekStart: string;
  status: "published" | "locked";
  publishedAt: string;
  shifts: MyShiftView[];
}

export interface MyRosterChange {
  storeId: string;
  weekStart: string;
  publishAt: string;
  kind: "added" | "removed" | "changed";
  date: string;
  before: MyShiftView | null;
  after: MyShiftView | null;
  // Still what the published roster says for that day
  current: boolean;
  agreedAt: string | null;
  // Null when they can still agree. noNeed: only the break times moved.
  cannotAgree: AgreeRefusal | null;
}

export interface MyRosterPayload {
  today: string;
  places: MyRosterPlace[];
  weeks: MyRosterWeek[];
  // Newest publish first
  changes: MyRosterChange[];
}

export function fetchMyRoster(today: string): Promise<MyRosterPayload> {
  return callApi<MyRosterPayload>(`/my/roster?today=${encodeURIComponent(today)}`);
}

export function agreeToChange(change: MyRosterChange, today: string): Promise<{ agreedAt: string }> {
  return callApi<{ agreedAt: string }>("/my/roster/agreements", "POST", {
    storeId: change.storeId,
    weekStart: change.weekStart,
    publishAt: change.publishAt,
    date: change.date,
    today,
  });
}

// Locks a published week with no unpublished changes once it has ended, so nothing in it can change.
// today is this device's date (the server refuses a week that hasn't ended).
export function lockRosterWeek(storeId: string, weekStart: string, today: string): Promise<RosterWeekStatusView> {
  return callApi<RosterWeekStatusView>(`${rosterRoute(storeId, weekStart)}/lock`, "POST", { today });
}

// Owners only: puts a locked week back to published
export function unlockRosterWeek(storeId: string, weekStart: string): Promise<RosterWeekStatusView> {
  return callApi<RosterWeekStatusView>(`${rosterRoute(storeId, weekStart)}/unlock`, "POST", {});
}

export interface RosterFillResult {
  added: RosterShiftView[];
  skipped: SkippedShift[];
}

// Copies standing shifts, or last week's roster, into the week's empty cells. today is the browser's date, so past days are skipped.
export function fillRosterWeek(storeId: string, weekStart: string, today: string, from: FillSource): Promise<RosterFillResult> {
  return callApi<RosterFillResult>(`${rosterRoute(storeId, weekStart)}/fill`, "POST", { today, from });
}

export interface AttentionPayload {
  today: string;
  // Every store the caller can access: owners all of them, managers their own
  stores: AttentionStoreInput[];
}

// today is the browser's own date, so "this week" matches what the person sees
export function fetchAttention(today: string): Promise<AttentionPayload> {
  return callApi<AttentionPayload>(`/attention?today=${encodeURIComponent(today)}`);
}


// ---------------------------------------------------------------- time off requests

export interface RequestView {
  requestId: string;
  storeId: string;
  staffId: string;
  // Only on the manager's list
  staffName?: string;
  kind: RequestKind;
  startDate: string;
  endDate: string;
  note: string | null;
  status: RequestStatus;
  daysGiven: number;
  daysRequired: number;
  shortNotice: boolean;
  createdAt: string;
  createdByEmail: string;
  createdByManager: boolean;
  decidedAt: string | null;
  decidedByEmail: string | null;
  decisionNote: string | null;
  override: RequestOverride | null;
  cancelledAt: string | null;
  cancelledByEmail: string | null;
  updatedAt: string;
}

export interface MyRequestPlace {
  storeId: string;
  storeName: string;
  staffId: string;
  fullName: string;
  policies: StorePolicies;
}

export interface RequestDraftBody {
  kind: RequestKind;
  startDate: string;
  endDate: string;
  note?: string | null;
}

export function fetchMyRequests(): Promise<{ places: MyRequestPlace[]; requests: RequestView[] }> {
  return callApi("/my/requests");
}

export function submitMyRequest(storeId: string, draft: RequestDraftBody, today: string): Promise<RequestView> {
  return callApi<RequestView>("/my/requests", "POST", { storeId, ...draft, today });
}

export function cancelMyRequest(request: RequestView, today: string): Promise<RequestView> {
  return callApi<RequestView>(
    `/my/requests/${encodeURIComponent(request.storeId)}/${request.startDate}/${request.requestId}/cancel`,
    "POST",
    { today },
  );
}

export async function fetchStoreRequests(storeId: string, today: string): Promise<RequestView[]> {
  const listing = await callApi<{ requests: RequestView[] }>(`/stores/${encodeURIComponent(storeId)}/requests?today=${today}`);
  return listing.requests;
}

export function createStoreRequest(storeId: string, staffId: string, draft: RequestDraftBody, today: string, reason: string | null): Promise<RequestView> {
  return callApi<RequestView>(`/stores/${encodeURIComponent(storeId)}/requests`, "POST", {
    staffId,
    ...draft,
    today,
    ...(reason ? { reason } : {}),
  });
}

export function decideStoreRequest(request: RequestView, action: "approve" | "reject" | "cancel", reason: string | null): Promise<RequestView> {
  return callApi<RequestView>(
    `/stores/${encodeURIComponent(request.storeId)}/requests/${request.startDate}/${request.requestId}/decision`,
    "POST",
    { action, ...(reason ? { reason } : {}) },
  );
}


// ---------------------------------------------------------------- availability

export interface AvailabilityView {
  availabilityId: string;
  storeId: string;
  staffId: string;
  // Only on the manager's list
  staffName?: string;
  days: WeekAvailability;
  effectiveFrom: string;
  note: string | null;
  status: RequestStatus;
  daysGiven: number;
  daysRequired: number;
  shortNotice: boolean;
  createdAt: string;
  createdByEmail: string;
  createdByManager: boolean;
  decidedAt: string | null;
  decidedByEmail: string | null;
  decisionNote: string | null;
  override: RequestOverride | null;
  cancelledAt: string | null;
  cancelledByEmail: string | null;
  updatedAt: string;
}

export interface AvailabilityDraftBody {
  days: WeekAvailability;
  effectiveFrom: string;
  note?: string | null;
}

export function fetchMyAvailability(): Promise<{ places: MyRequestPlace[]; changes: AvailabilityView[] }> {
  return callApi("/my/availability");
}

export function submitMyAvailability(storeId: string, draft: AvailabilityDraftBody, today: string): Promise<AvailabilityView> {
  return callApi<AvailabilityView>("/my/availability", "POST", { storeId, ...draft, today });
}

export function cancelMyAvailability(change: AvailabilityView, today: string): Promise<AvailabilityView> {
  return callApi<AvailabilityView>(
    `/my/availability/${encodeURIComponent(change.storeId)}/${change.effectiveFrom}/${change.availabilityId}/cancel`,
    "POST",
    { today },
  );
}

export async function fetchStoreAvailability(storeId: string, today: string): Promise<AvailabilityView[]> {
  const listing = await callApi<{ changes: AvailabilityView[] }>(`/stores/${encodeURIComponent(storeId)}/availability?today=${today}`);
  return listing.changes;
}

export function createStoreAvailability(storeId: string, staffId: string, draft: AvailabilityDraftBody, today: string, reason: string | null): Promise<AvailabilityView> {
  return callApi<AvailabilityView>(`/stores/${encodeURIComponent(storeId)}/availability`, "POST", {
    staffId,
    ...draft,
    today,
    ...(reason ? { reason } : {}),
  });
}

export function decideStoreAvailability(change: AvailabilityView, action: "approve" | "reject" | "cancel", reason: string | null): Promise<AvailabilityView> {
  return callApi<AvailabilityView>(
    `/stores/${encodeURIComponent(change.storeId)}/availability/${change.staffId}/${change.effectiveFrom}/${change.availabilityId}/decision`,
    "POST",
    { action, ...(reason ? { reason } : {}) },
  );
}

// Kiosk devices: wall tablets that only show the clock in screen for one store
export interface KioskView {
  deviceId: string;
  label: string;
  createdAt: string;
  createdByEmail: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  revokedByEmail: string | null;
}

function kioskRoute(storeId: string): string {
  return `/stores/${encodeURIComponent(storeId)}/kiosks`;
}

export async function fetchKiosks(storeId: string): Promise<KioskView[]> {
  const listing = await callApi<{ kiosks: KioskView[] }>(kioskRoute(storeId));
  return listing.kiosks;
}

// The key comes back once only. The caller must save it on the tablet straight away.
export function createKiosk(storeId: string, label: string): Promise<{ kiosk: KioskView; key: string }> {
  return callApi<{ kiosk: KioskView; key: string }>(kioskRoute(storeId), "POST", { label });
}

export async function revokeKiosk(storeId: string, deviceId: string): Promise<KioskView> {
  const reply = await callApi<{ kiosk: KioskView }>(
    `${kioskRoute(storeId)}/${encodeURIComponent(deviceId)}/revoke`,
    "POST",
    {},
  );
  return reply.kiosk;
}

// Kiosk PINs. The list says who has one, never what it is.
export interface PinInfo {
  staffId: string;
  setAt: string;
  setByEmail: string;
}

export interface PinSaved extends PinInfo {
  // Only present when Eebra made the PIN, and only this once
  pin?: string;
}

function pinRoute(storeId: string): string {
  return `/stores/${encodeURIComponent(storeId)}/pins`;
}

export async function fetchPins(storeId: string): Promise<PinInfo[]> {
  const listing = await callApi<{ pins: PinInfo[] }>(pinRoute(storeId));
  return listing.pins;
}

export function savePin(storeId: string, staffId: string, choice: { pin: string } | { generate: true }): Promise<PinSaved> {
  return callApi<PinSaved>(`${pinRoute(storeId)}/${encodeURIComponent(staffId)}`, "PUT", choice);
}

export async function clearPin(storeId: string, staffId: string): Promise<void> {
  await callApi<void>(`${pinRoute(storeId)}/${encodeURIComponent(staffId)}`, "DELETE");
}

export interface KioskMe {
  // Older API answers may leave these two out
  orgId?: string;
  serverTime?: string;
  storeId: string;
  storeName: string;
  timeZone: string | null;
  label: string;
  staff: { staffId: string; displayName: string }[];
}

// The kiosk has no Cognito sign in, only its own key
export async function fetchKioskMe(key: string): Promise<KioskMe> {
  let reply: Response;
  try {
    reply = await fetchWithTimeout(`${apiRoot}/kiosk/me`, { headers: { "X-Eebra-Kiosk": key }, cache: "no-store" });
  } catch (cause) {
    console.error("[api] GET /kiosk/me got no reply", cause);
    throw new ApiRejection(0, UNREACHABLE_MESSAGE);
  }
  if (!reply.ok) {
    const failureBody = await reply.json().catch(() => null);
    throw new ApiRejection(reply.status, failureBody?.error ?? "That didn't work. Try again.");
  }
  return (await reply.json()) as KioskMe;
}

// Clocking in and out on the kiosk. Every call sends the PIN again; the server's time is the only time.
export type KioskClockAction = ClockAction;
export type KioskClockState = "out" | "in" | "onBreak";

export interface KioskClockSummary {
  // How long a break of each kind is, for the time left the kiosk shows. Missing from an older API.
  breakMinutes?: BreakLengths;
  date: string;
  inAt: string;
  // kind is missing on breaks taken before the kiosk asked which one it was
  breaks: { startAt: string; endAt: string | null; kind?: BreakKind }[];
  outAt: string | null;
  workedMinutes: number;
  rostered: { date: string; startTime: string; endTime: string; templateName: string; breaks: PlannedBreak[] | null } | null;
  earlyStartMinutes: number | null;
  lateFinishMinutes: number | null;
  needsDecision: string[];
}

export interface KioskStatus {
  staffId: string;
  displayName: string;
  state: KioskClockState;
  allowedActions: KioskClockAction[];
  open: KioskClockSummary | null;
  shift: { date: string; startTime: string; endTime: string; templateName: string; unpaidBreakMinutes: number; breaks: PlannedBreak[] | null; staffNote: string | null; startAt: string; endAt: string } | null;
  missedClockOut: string | null;
  serverTime: string;
  timeZone: string;
}

export interface KioskClockDone {
  action: KioskClockAction;
  at: string;
  localTime: string;
  displayName: string;
  state: KioskClockState;
  allowedActions: KioskClockAction[];
  record: KioskClockSummary;
  missedClockOut: string | null;
}

// A kiosk refusal keeps the server's reason (wrongPin, alreadyIn and so on) so the screen can pick its words,
// and where the person stands now when the server sent it (a clash or a move that doesn't fit)
export class KioskRejection extends ApiRejection {
  readonly reason: string | null;
  readonly standing: Pick<KioskStatus, "state" | "allowedActions" | "open"> | null;
  constructor(statusCode: number, message: string, reason: string | null, standing: Pick<KioskStatus, "state" | "allowedActions" | "open"> | null = null) {
    super(statusCode, message);
    this.reason = reason;
    this.standing = standing;
  }
}

// A wall tablet on weak Wi-Fi can wait a long time for nothing, so kiosk calls give up after 15 seconds
const KIOSK_TIMEOUT_MS = 15_000;
async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), KIOSK_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

async function kioskPost<T>(key: string, path: string, body: unknown): Promise<T> {
  let reply: Response;
  try {
    reply = await fetchWithTimeout(`${apiRoot}${path}`, {
      method: "POST",
      headers: { "X-Eebra-Kiosk": key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    // Never log the body: it holds a PIN
    throw new KioskRejection(0, "No connection", null);
  }
  const parsed = await reply.json().catch(() => null);
  if (!reply.ok) {
    const standing =
      parsed && typeof parsed.state === "string" && Array.isArray(parsed.allowedActions)
        ? { state: parsed.state, allowedActions: parsed.allowedActions, open: parsed.open ?? null }
        : null;
    throw new KioskRejection(reply.status, parsed?.error ?? "That didn't work. Try again.", typeof parsed?.reason === "string" ? parsed.reason : null, standing);
  }
  return parsed as T;
}

export function fetchKioskStatus(key: string, staffId: string, pin: string): Promise<KioskStatus> {
  return kioskPost<KioskStatus>(key, "/kiosk/status", { staffId, pin });
}

export function sendKioskClock(key: string, staffId: string, pin: string, action: KioskClockAction): Promise<KioskClockDone> {
  return kioskPost<KioskClockDone>(key, "/kiosk/clock", { staffId, pin, action });
}

// The clock time inbox (owners and managers)

export type InboxNoteKind = "earlyStart" | "lateFinish" | "unrostered" | "missingClockOut" | "noMealBreak" | "personHeld" | "lateMealBreak";
export type ClockDecisionKind = Exclude<InboxNoteKind, "personHeld" | "lateMealBreak">;
export type ClockDecisionChoice = "clockIn" | "clockOut" | "rostered" | "approve" | "reject" | "setFinish" | "notGiven" | "declined";
// hadBreak is not a saved answer: it adds the break to the clock times as a correction
export type ClockAnswerChoice = ClockDecisionChoice | "hadBreak";

export interface InboxNote {
  storeId: string;
  storeName: string;
  noteId: string;
  createdAt: string;
  kind: InboxNoteKind;
  staffId: string;
  fullName: string;
  timeZone: StoreTimeZone;
  // The clock record it is about, null for a kiosk lockout
  time: { date: string; staffId: string; timeId: string } | null;
  inAt: string | null;
  outAt: string | null;
  rosteredStartAt: string | null;
  rosteredEndAt: string | null;
  unread: boolean;
  waiting: boolean;
  // The viewer's own clock time, which only the owner decides
  ownerDecides?: boolean;
  words: {
    title: string;
    detail: string;
    question: string | null;
    hint: string | null;
    choices: { choice: ClockAnswerChoice; label: string }[];
  };
  // answered: someone picked an answer, rather than the times changing or the question going away
  resolved: { at: string; byEmail: string | null; answered: boolean; words: string } | null;
}

export interface InboxOverstay {
  storeId: string;
  storeName: string;
  staffId: string;
  fullName: string;
  inAt: string;
  rosteredEndAt: string;
  minutesPast: number;
  words: string;
}

export interface InboxPayload {
  notes: InboxNote[];
  live: InboxOverstay[];
  unreadCount: number;
  waitingCount: number;
  serverTime: string;
}

// The bell and the inbox page share one answer for a few seconds, so moving between pages doesn't ask again
const INBOX_REUSE_MS = 60000;
let recentInbox: { promise: Promise<InboxPayload>; askedAt: number } | null = null;
const INBOX_CHANGED = "eebra:inboxChanged";

export function fetchInbox(fresh = false): Promise<InboxPayload> {
  const now = Date.now();
  if (!fresh && recentInbox && now - recentInbox.askedAt < INBOX_REUSE_MS) return recentInbox.promise;
  const promise = callApi<InboxPayload>("/inbox");
  const entry = { promise, askedAt: now };
  recentInbox = entry;
  promise.catch(() => {
    if (recentInbox === entry) recentInbox = null;
  });
  return promise;
}

// Tells the bell the inbox changed (notes read, a decision made), so it asks again
export function announceInboxChange(): void {
  recentInbox = null;
  window.dispatchEvent(new Event(INBOX_CHANGED));
}

export function onInboxChange(listener: () => void): () => void {
  window.addEventListener(INBOX_CHANGED, listener);
  return () => window.removeEventListener(INBOX_CHANGED, listener);
}

// The bell's last count, kept between pages, gone on sign out
let rememberedInboxCount: number | null = null;

export function rememberInboxCount(count: number): void {
  rememberedInboxCount = count;
}

export function lastInboxCount(): number | null {
  return rememberedInboxCount;
}

export function forgetInbox(): void {
  recentInbox = null;
  rememberedInboxCount = null;
}

export function markNotesRead(notes: Pick<InboxNote, "storeId" | "createdAt" | "noteId">[]): Promise<{ marked: number }> {
  return callApi<{ marked: number }>("/inbox/read", "POST", {
    notes: notes.map((note) => ({ storeId: note.storeId, createdAt: note.createdAt, noteId: note.noteId })),
  });
}

export interface ClockDecisionView {
  kind: ClockDecisionKind;
  // 1 for the first answer, counting up each time it is changed
  number: number;
  choice: ClockDecisionChoice;
  reason: string | null;
  finishAt: string | null;
  decidedAt: string;
  decidedByEmail: string;
}

export interface ClockAnswerBody {
  kind: ClockDecisionKind;
  choice: ClockAnswerChoice;
  reason?: string;
  finishDate?: string;
  finishTime?: string;
  breakStart?: string;
  breakEnd?: string;
  // The number of the answer being changed
  replaces?: number;
}

// Which clock record of which store
export interface ClockRecordPlace {
  storeId: string;
  date: string;
  staffId: string;
  timeId: string;
}

function clockRecordPath(place: ClockRecordPlace): string {
  return `/stores/${encodeURIComponent(place.storeId)}/times/${encodeURIComponent(place.date)}/${encodeURIComponent(place.staffId)}/${encodeURIComponent(place.timeId)}`;
}

export function answerClockQuestion(place: ClockRecordPlace, body: ClockAnswerBody): Promise<unknown> {
  return callApi<unknown>(`${clockRecordPath(place)}/decision`, "POST", body);
}

// Corrects a record beside what the kiosk saved: new times, or that it wasn't worked at all
export function correctClockTime(place: ClockRecordPlace, version: number, reason: string, change: TypedTimes | { notWorked: true }): Promise<unknown> {
  return callApi<unknown>(`${clockRecordPath(place)}/corrections`, "POST", { version, reason, ...change });
}

// Adds the times of someone who forgot to clock in
export function addClockTimes(storeId: string, staffId: string, reason: string, times: TypedTimes): Promise<unknown> {
  return callApi<unknown>(`/stores/${encodeURIComponent(storeId)}/times`, "POST", { staffId, reason, ...times });
}

// Clock times for a store's week (owners and managers): the records and the decisions made on them
export interface ClockTimeRecordView {
  date: string;
  staffId: string;
  timeId: string;
  fullName: string;
  inAt: string;
  // kind is missing on breaks taken before the kiosk asked which one it was
  breaks: { startAt: string; endAt: string | null; kind?: BreakKind }[];
  outAt: string | null;
  status: "open" | "closed" | "noClockOut";
  // Open 16 hours or more: a forgotten clock out
  forgotten: boolean;
  rostered: {
    date: string;
    startTime: string;
    endTime: string;
    unpaidBreakMinutes: number;
    templateName: string;
    startAt: string;
    endAt: string;
  } | null;
  earlyStartMinutes: number | null;
  lateFinishMinutes: number | null;
  needsDecision: ClockDecisionKind[];
  overstayMinutesNow: number | null;
  // Null with no clock out
  workedMinutes: number | null;
  version: number;
  // A manager marked it as not worked: kept, never paid
  notWorked: boolean;
  // Added by a manager, never clocked on a kiosk
  added: boolean;
  addedBy: AddedBy | null;
  // What the kiosk saved (or was first added), never changed. The times above are the ones in force.
  original: ClockTimes;
  corrections: Omit<TimeCorrection, "timeId">[];
}

export interface ClockTimeDecisionView extends ClockDecisionView {
  date: string;
  staffId: string;
  timeId: string;
}

export interface ClockTimesWeekView {
  weekStart: string;
  timeZone: StoreTimeZone | null;
  serverTime: string;
  // The published copy once the week is published, the draft until then
  rosterWeek: RosteredWeekInfo;
  // 3 weeks before to the week after, for the wage estimate
  shifts: RosteredShift[];
  // Added since their week was published, not published yet
  notPublished: RosteredShift[];
  // The week's roster is locked. Clock times can still be corrected
  rosterLocked: boolean;
  records: ClockTimeRecordView[];
  decisions: ClockTimeDecisionView[];
  // Answers since changed, or about times since corrected
  pastDecisions: ClockTimeDecisionView[];
}

export function fetchClockTimes(storeId: string, weekStart: string): Promise<ClockTimesWeekView> {
  return callApi<ClockTimesWeekView>(`/stores/${encodeURIComponent(storeId)}/times?weekStart=${encodeURIComponent(weekStart)}`);
}

// Raw data for the wage cost report: up to 6 whole roster weeks, costed in the browser
export interface CostReportView {
  from: string;
  weekStarts: string[];
  timeZone: StoreTimeZone | null;
  serverTime: string;
  // One per week asked for: whether its shifts are the published copy or the draft
  rosterWeeks: RosteredWeekInfo[];
  shifts: RosteredShift[];
  notPublished: RosteredShift[];
  records: (Omit<ClockTimeRecordView, "forgotten" | "earlyStartMinutes" | "lateFinishMinutes" | "overstayMinutesNow" | "workedMinutes" | "rostered" | "version" | "addedBy" | "original" | "corrections"> & {
    rostered: Omit<NonNullable<ClockTimeRecordView["rostered"]>, "templateName"> | null;
  })[];
  decisions: { timeId: string; kind: ClockDecisionKind; choice: ClockDecisionChoice; finishAt: string | null }[];
}

export function fetchCostReport(storeId: string, from: string, weeks: number): Promise<CostReportView> {
  return callApi<CostReportView>(`/stores/${encodeURIComponent(storeId)}/reports/costs?from=${encodeURIComponent(from)}&weeks=${weeks}`);
}

// The owner's download of a store's records: what the store is now, then the dated records a few weeks at a time
export function fetchStoreRecords(storeId: string): Promise<StoreRecordsStart> {
  return callApi<StoreRecordsStart>(`/stores/${encodeURIComponent(storeId)}/records`);
}

export function fetchStoreRecordsDays(storeId: string, from: string, to: string): Promise<StoreRecordsDays> {
  return callApi<StoreRecordsDays>(`/stores/${encodeURIComponent(storeId)}/records/days?from=${from}&to=${to}`);
}

// Time off that began before the day and runs into it
export async function fetchEarlierRequests(storeId: string, from: string): Promise<RecordsRequest[]> {
  return (await callApi<RecordsEarlierRequests>(`/stores/${encodeURIComponent(storeId)}/records/earlier-requests?from=${from}`)).requests;
}

// The caller's own kiosk PIN at each store they work at. Never the PIN itself.
export interface MyPinPlace {
  storeId: string;
  storeName: string;
  pin: { setAt: string; setByYou: boolean; setByEmail: string } | null;
}

export async function fetchMyPins(): Promise<MyPinPlace[]> {
  return (await callApi<{ places: MyPinPlace[] }>("/my/pins")).places;
}

export function saveMyPin(storeId: string, pin: string): Promise<MyPinPlace> {
  return callApi<MyPinPlace>(`/my/pins/${encodeURIComponent(storeId)}`, "PUT", { pin });
}

// What this store's pay types and people are called in MYOB. updatedAt is null until someone saves it.
export interface PayrollMatchView {
  match: PayrollMatch;
  updatedAt: string | null;
}

export function fetchPayrollMatch(storeId: string): Promise<PayrollMatchView> {
  return callApi<PayrollMatchView>(`/stores/${encodeURIComponent(storeId)}/payroll-match`);
}

export function savePayrollMatch(storeId: string, match: PayrollMatch, expectUpdatedAt: string | null): Promise<PayrollMatchView> {
  return callApi<PayrollMatchView>(`/stores/${encodeURIComponent(storeId)}/payroll-match`, "PUT", { match, expectUpdatedAt });
}

// A staff member's own clocked hours against the published roster, hours only
export interface MyClockedTime {
  date: string;
  timeId: string;
  inAt: string;
  // kind is missing on breaks taken before the kiosk asked which one it was
  breaks: { startAt: string; endAt: string | null; kind?: BreakKind }[];
  outAt: string | null;
  stillIn: boolean;
  // A manager added it: the person never clocked in
  added: boolean;
  // Each time a manager corrected it and the times before, oldest first. Not who or why.
  changes: { at: string; before: ClockTimes; beforeNotWorked: boolean; after: ClockTimes | null }[];
  // Null with no clock out
  workedMinutes: number | null;
  pay: {
    status: RecordPayStatus;
    paidMinutes: number;
    paidStartAt: string | null;
    paidEndAt: string | null;
    startFrom: "clockIn" | "rostered";
    endFrom: "clockOut" | "rostered" | "setFinish" | null;
    waitingOnManager: boolean;
  };
}

export interface MyTimesWeek {
  weekStart: string;
  published: boolean;
  shifts: { date: string; templateName: string; startTime: string; endTime: string; unpaidBreakMinutes: number; paidMinutes: number }[];
  times: MyClockedTime[];
}

export interface MyTimesPlace {
  storeId: string;
  storeName: string;
  staffId: string;
  timeZone: StoreTimeZone | null;
  weeks: MyTimesWeek[];
}

export function fetchMyTimes(today: string): Promise<{ today: string; places: MyTimesPlace[] }> {
  return callApi<{ today: string; places: MyTimesPlace[] }>(`/my/times?today=${encodeURIComponent(today)}`);
}

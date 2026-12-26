import type { JobArea } from "@eebra/core/job-areas";
import type { PlannedBreak } from "@eebra/core/shift-breaks";
import type { AvailabilityPattern } from "@eebra/core/staff-availability";
import type { TimeOffItem } from "@eebra/core/staff-requests";
import type { PublishedCopy, RosterStatus } from "@eebra/core/types";
import type { FillSource, SkippedShift } from "@eebra/core/standing-shifts";
import type { PublishedChange } from "@eebra/core/roster-lifecycle";
import type { AbsenceDraft, AbsenceReason, ShiftAbsence } from "@eebra/core/shift-absence";
import type { ShiftPeriod } from "./shift-templates";
import { callApi } from "./core";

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
  // Where in the store they work. The name is from when it was set, areaNameOf gives today's.
  area: JobArea | null;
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
  // Undefined leaves the area to the saved shift or the person
  areaId?: string,
): Promise<RosterShiftView> {
  return callApi<RosterShiftView>(rosterShiftRoute(storeId, weekStart, date, staffId), "PUT", { templateId, areaId, ...(staffNote === null ? {} : { staffNote }) });
}

// Gives someone the same shift as a person marked absent that day. The box must still be empty.
export function assignCoverShift(storeId: string, weekStart: string, date: string, staffId: string, coversStaffId: string): Promise<RosterShiftView> {
  return callApi<RosterShiftView>(rosterShiftRoute(storeId, weekStart, date, staffId), "PUT", { coversStaffId });
}

export interface ShiftDetailsChange {
  times?: { startTime: string; endTime: string; breaks: PlannedBreak[] };
  // Null takes the area off
  areaId?: string | null;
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

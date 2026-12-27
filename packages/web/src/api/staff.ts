import type { Certificate } from "@eebra/core/certificates";
import type { EmploymentType, StandingShifts } from "@eebra/core/types";
import type { StaffClassification, StaffWageExtras } from "@eebra/core/staff-wage-settings";
import { callApi } from "./core";
import { forgetWhoAmI } from "./me";

function staffRoute(storeId: string): string {
  return `/stores/${encodeURIComponent(storeId)}/staff`;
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

export interface StaffDetails {
  fullName: string;
  dateOfBirth: string;
  positionTitle: string | null;
  maxWeeklyHours: number | null;
  // The store's areas they can work in, empty for anywhere
  areaIds: string[];
  certificates: Certificate[];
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

export async function fetchStaff(storeId: string): Promise<StaffView[]> {
  const listing = await callApi<{ staff: StaffView[] }>(staffRoute(storeId));
  return listing.staff;
}

export function createStaffMember(storeId: string, details: Omit<StaffDetails, "certificates"> & Partial<Pick<StaffDetails, "certificates">> & Partial<StaffPay>): Promise<StaffView> {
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

// Someone can be on the Staff list of the store they manage, so these three may change where the signed in person works
export async function removeStaffMember(storeId: string, staffId: string): Promise<void> {
  await callApi<void>(`${staffRoute(storeId)}/${encodeURIComponent(staffId)}`, "DELETE").finally(forgetWhoAmI);
}

// Gives them their own sign in, links the one they have, or sends the invite email again
export function inviteStaffAccess(
  storeId: string,
  staffId: string,
  email: string,
): Promise<{ outcome: StaffInviteOutcome; staff: StaffView }> {
  return callApi<{ outcome: StaffInviteOutcome; staff: StaffView }>(`${staffRoute(storeId)}/${encodeURIComponent(staffId)}/access`, "POST", { email }).finally(forgetWhoAmI);
}

export async function removeStaffAccess(storeId: string, staffId: string): Promise<void> {
  await callApi<void>(`${staffRoute(storeId)}/${encodeURIComponent(staffId)}/access`, "DELETE").finally(forgetWhoAmI);
}

import type { Request, Response } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import type { StaffRecord, StoreRecord } from "@eebra/core/types";
import { normalizeStandingShifts } from "@eebra/core/standing-shifts";
import { liveAreaIds } from "@eebra/core/job-areas";
import { isOwnEntry } from "@eebra/core/manager-access";
import { readGatedStore, readGatedStoreId } from "../middleware/store-gate";
import { classificationForStore, staffWageExtrasOf } from "@eebra/core/staff-wage-settings";
import type { AwardCode } from "@eebra/core/awards/award-types";
import type { AuthenticatedContext } from "@eebra/core/types";
import { NO_ACCESS, accessViewOf, readLogin, type StaffAccessView } from "../staff-logins";
import { ULID_SHAPE } from "./staff-fields";

// What every Staff list route shares: reading an entry, and how it looks to the browser.

export const staffDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
export const staffTableName = process.env.EEBRA_TABLE_NAME!;

// A saved level from an award the store no longer pays under reads as not set
export function toStaffView(record: StaffRecord, store: Pick<StoreRecord, "awardCode" | "areas">, access: StaffAccessView) {
  return {
    staffId: record.staffId,
    storeId: record.storeId,
    fullName: record.fullName,
    dateOfBirth: record.dateOfBirth,
    positionTitle: record.positionTitle,
    maxWeeklyHours: record.maxWeeklyHours,
    // Records made before employment types existed have none
    employmentType: record.employmentType ?? null,
    // One taken off the store's list since stops counting
    areaIds: liveAreaIds(record.areaIds, store.areas),
    certificates: record.certificates ?? [],
    standingShifts: normalizeStandingShifts(record.standingShifts),
    classificationLevel: record.classificationLevel,
    classification: classificationForStore(record.classification, store.awardCode ?? null),
    // Records made before start dates existed have none, which reads as not set
    startDate: record.startDate ?? null,
    ...staffWageExtrasOf(record),
    contactEmail: record.contactEmail,
    contactPhone: record.contactPhone,
    // Whether they can sign in: none, invited (not signed in yet) or active
    access,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

// The access of one saved entry, reading its login only when it has one
export async function accessOfRecord(orgId: string, record: StaffRecord): Promise<StaffAccessView> {
  if (!record.userId) return NO_ACCESS;
  return accessViewOf(await readLogin(orgId, record.userId));
}

export function storeIdFrom(res: Response): string {
  return readGatedStoreId(res);
}

// Stores made before wage settings existed have no award, which reads as not set
export function storeAwardFrom(res: Response): AwardCode | null {
  return readGatedStore(res).awardCode ?? null;
}

// No manager can cut the link that says which requests and clock times are theirs, admin access or not: without it
// they could decide those as if they were someone else's, off the record and even after the access is taken away
export function cutsOwnLink(caller: AuthenticatedContext, storeId: string, staffId: string): boolean {
  return caller.role !== "owner" && isOwnEntry(caller, storeId, staffId);
}

// The link is also what stops a manager deciding their own hours, so one manager can't cut it for another
export async function isManagersLink(caller: AuthenticatedContext, userId: string): Promise<boolean> {
  if (caller.role === "owner" || caller.adminAccess) return false;
  const login = await readLogin(caller.orgId, userId);
  return login !== undefined && login.role !== "staff";
}

export function readStaffIdParam(req: Request): string | undefined {
  const rawStaffId = req.params.staffId;
  return typeof rawStaffId === "string" && ULID_SHAPE.test(rawStaffId) ? rawStaffId : undefined;
}

export async function readStaffRecord(storeId: string, staffId: string): Promise<StaffRecord | undefined> {
  const found = await staffDocClient.send(
    new GetCommand({
      TableName: staffTableName,
      Key: { PK: `STORE#${storeId}`, SK: `STAFF#${staffId}` },
      ConsistentRead: true,
    }),
  );
  return found.Item as StaffRecord | undefined;
}

import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import type { StaffRecord, StoreRecord } from "@eebra/core/types";
import { liveAreaIds } from "@eebra/core/job-areas";
import { localMomentIn, storeTimeZone } from "@eebra/core/kiosk";
import { staffWageExtrasOf } from "@eebra/core/staff-wage-settings";
import type { PlacementPerson, PlacementShift } from "@eebra/core/roster-placement";
import { offerBlock, offerSortKey, type OfferBlock, type ShiftOfferRecord } from "@eebra/core/shift-offers";
import type { TransactItem } from "./activity-log";
import { queryEvery, readWeekAndAround, rosterDocClient, rosterTableName } from "./routes/roster-store";

// Reading and writing shift offers, shared by the manager's routes and the staff member's own (routes/shift-offers.ts and
// routes/my-shift-offers.ts).

export type WeekAround = Awaited<ReturnType<typeof readWeekAndAround>>;

// The date and time at the store now. A store with no state yet goes by UTC, which is behind Australia.
export function storeNow(store: Parameters<typeof storeTimeZone>[0]): { date: string; time: string } {
  const zone = storeTimeZone(store);
  if (zone) return localMomentIn(zone, Date.now());
  const now = new Date().toISOString();
  return { date: now.slice(0, 10), time: now.slice(11, 16) };
}

// Every offer for a shift on this day or later
export function readOffersFrom(storeId: string, date: string): Promise<ShiftOfferRecord[]> {
  return queryEvery<ShiftOfferRecord>({
    TableName: rosterTableName,
    KeyConditionExpression: "PK = :storePartition AND SK BETWEEN :fromKey AND :toKey",
    ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":fromKey": `OFFER#${date}`, ":toKey": "OFFER#~" },
  });
}

export async function readOffer(storeId: string, date: string, offerId: string): Promise<ShiftOfferRecord | undefined> {
  const found = await rosterDocClient.send(
    new GetCommand({ TableName: rosterTableName, Key: { PK: `STORE#${storeId}`, SK: offerSortKey(date, offerId) }, ConsistentRead: true }),
  );
  return found.Item as ShiftOfferRecord | undefined;
}

export async function readPerson(storeId: string, staffId: string): Promise<StaffRecord | undefined> {
  const found = await rosterDocClient.send(
    new GetCommand({ TableName: rosterTableName, Key: { PK: `STORE#${storeId}`, SK: `STAFF#${staffId}` }, ConsistentRead: true }),
  );
  return found.Item as StaffRecord | undefined;
}

export function readTeam(storeId: string): Promise<StaffRecord[]> {
  return queryEvery<StaffRecord>({
    TableName: rosterTableName,
    KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
    ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":prefix": "STAFF#" },
  });
}

// Saves the offer over the version it was read at. seen is null when there must be none yet.
export function offerPut(record: ShiftOfferRecord, seen: number | null): TransactItem {
  return {
    Put: {
      TableName: rosterTableName,
      Item: record,
      ...(seen === null
        ? { ConditionExpression: "attribute_not_exists(PK)" }
        : { ConditionExpression: "#version = :seen", ExpressionAttributeNames: { "#version": "version" }, ExpressionAttributeValues: { ":seen": seen } }),
    },
  };
}

// Refused because one of the things it depends on changed between reading and saving
export function changedMeanwhile(caught: unknown): boolean {
  return (
    caught instanceof TransactionCanceledException &&
    (caught.CancellationReasons ?? []).some((reason) => reason.Code === "ConditionalCheckFailed" || reason.Code === "TransactionConflict")
  );
}

// Why this person can't take the shift, from the roster as it is now
export function blockFor(store: StoreRecord, around: WeekAround, person: StaffRecord, offer: Pick<ShiftOfferRecord, "weekStart" | "date" | "shift">): OfferBlock | null {
  const extras = staffWageExtrasOf(person);
  const placed: PlacementPerson = {
    staffId: person.staffId,
    dateOfBirth: person.dateOfBirth,
    employmentType: person.employmentType ?? null,
    isShiftworker: extras.isShiftworker,
    dayOffPattern: extras.dayOffPattern,
    maxWeeklyHours: person.maxWeeklyHours ?? null,
    areaIds: liveAreaIds(person.areaIds, store.areas),
  };
  const shift: PlacementShift = {
    staffId: person.staffId,
    date: offer.date,
    startTime: offer.shift.startTime,
    endTime: offer.shift.endTime,
    unpaidBreakMinutes: offer.shift.unpaidBreakMinutes,
    // One taken off the store's list no longer keeps anyone out
    areaId: liveAreaIds(offer.shift.area ? [offer.shift.area.areaId] : [], store.areas)[0] ?? null,
  };
  const own = [...around.shifts, ...around.otherShifts].filter((other) => other.staffId === person.staffId);
  return offerBlock({ awardCode: store.awardCode ?? null, weekStart: offer.weekStart, timeOff: around.timeOff, availability: around.availability }, placed, shift, own);
}

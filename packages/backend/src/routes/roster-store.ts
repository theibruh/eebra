import type { AvailabilityRecord } from "@eebra/core/staff-availability";
import { isActiveStatus, type StaffRequestRecord } from "@eebra/core/staff-requests";
import type { Response } from "express";
import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand, type QueryCommandInput } from "@aws-sdk/lib-dynamodb";
import type { RosterRecord, RosterShiftRecord } from "@eebra/core/types";
import { measureShift } from "@eebra/core/shift-math";
import { WEEKDAY_NAMES, addDays, isCalendarDate, isoWeekday } from "@eebra/core/roster-week";
import { localMomentIn, storeTimeZone } from "@eebra/core/kiosk";
import { readGatedStore } from "../middleware/store-gate";

// What every roster route shares: the keys, the refusals, and reading a week.

export const rosterDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
export const rosterTableName = process.env.EEBRA_TABLE_NAME!;

export const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
// Stores created before the setting existed read as Monday
export const DEFAULT_WEEK_START_DAY = 1;

export function rosterHeaderKey(weekStart: string): string {
  return `ROSTER#${weekStart}`;
}

export function rosterShiftKey(weekStart: string, date: string, staffId: string): string {
  return `ROSTER#${weekStart}#SHIFT#${date}#${staffId}`;
}

export const LOCKED_MESSAGE = "This week is locked. Ask the owner to unlock it before changing it";
export const CHANGED_MESSAGE = "This week changed since you loaded it. Reload and check it before publishing";
export const SHIFT_CHANGED_MESSAGE = "This shift was just changed somewhere else. Reload and try again";
export const CLASH_MESSAGE = "Someone else changed this week at the same moment. Try again";
// "status" is a DynamoDB reserved word, so every expression that reads it uses this alias
export const STATUS_NAME = { "#rosterStatus": "status" };
// True when the week has no header yet or is not locked
export const NOT_LOCKED = "(attribute_not_exists(#rosterStatus) OR #rosterStatus <> :locked)";

// Creates the week header on the first shift of a week, and after that only moves its updatedAt.
// Refused when the week is locked.
export function headerTouch(storePartition: string, weekStart: string, orgId: string, storeId: string, stamp: string) {
  return {
    TableName: rosterTableName,
    Key: { PK: storePartition, SK: rosterHeaderKey(weekStart) },
    ConditionExpression: NOT_LOCKED,
    UpdateExpression:
      "SET #rosterStatus = if_not_exists(#rosterStatus, :draft), orgId = if_not_exists(orgId, :orgId), " +
      "storeId = if_not_exists(storeId, :storeId), weekStart = if_not_exists(weekStart, :weekStart), " +
      "createdAt = if_not_exists(createdAt, :stamp), updatedAt = :stamp",
    // "status" is a DynamoDB reserved word, so it needs an alias
    ExpressionAttributeNames: { "#rosterStatus": "status" },
    ExpressionAttributeValues: {
      ":draft": "draft",
      ":locked": "locked",
      ":orgId": orgId,
      ":storeId": storeId,
      ":weekStart": weekStart,
      ":stamp": stamp,
    },
  };
}

// When a transaction was refused, says whether the item at this position failed its condition, and whether
// that item existed. Null when it was refused for another reason or the error is something else.
export function conditionFailedAt(caught: unknown, position: number): { existed: boolean } | null {
  if (!(caught instanceof TransactionCanceledException)) return null;
  const reason = caught.CancellationReasons?.[position];
  if (reason?.Code !== "ConditionalCheckFailed") return null;
  return { existed: reason.Item !== undefined };
}

// Two writes to the same items at the same moment make DynamoDB refuse one of them
export function isTransactionClash(caught: unknown): boolean {
  return (
    caught instanceof TransactionCanceledException &&
    (caught.CancellationReasons ?? []).some((reason) => reason.Code === "TransactionConflict")
  );
}

// The week's lifecycle fields as the browser sees them. Null status means no shift was ever added.
export function toWeekStatusView(header: RosterRecord | undefined) {
  return {
    status: header?.status ?? null,
    // The browser sends this back when publishing, so a week changed meanwhile is never published unseen
    updatedAt: header?.updatedAt ?? null,
    published: header?.published ?? null,
    lockedAt: header?.lockedAt ?? null,
    lockedByEmail: header?.lockedByEmail ?? null,
  };
}

// Follows every page of a Query, so nothing is ever dropped
export async function queryEvery<T>(input: QueryCommandInput): Promise<T[]> {
  const items: T[] = [];
  let resumeKey: Record<string, unknown> | undefined;
  do {
    const page = await rosterDocClient.send(new QueryCommand({ ...input, ExclusiveStartKey: resumeKey }));
    items.push(...((page.Items ?? []) as T[]));
    resumeKey = page.LastEvaluatedKey;
  } while (resumeKey);
  return items;
}

export function toShiftView(record: RosterShiftRecord) {
  const span = measureShift(record.startTime, record.endTime, record.unpaidBreakMinutes);
  return {
    staffId: record.staffId,
    date: record.date,
    templateId: record.templateId,
    templateName: record.templateName,
    startTime: record.startTime,
    endTime: record.endTime,
    unpaidBreakMinutes: record.unpaidBreakMinutes,
    // Null on a shift saved before breaks had kinds and times
    breaks: record.breaks ?? null,
    // What the manager wants this person to know, which they see too
    staffNote: record.staffNote ?? null,
    area: record.area ?? null,
    // Calculated from the copied times, never stored
    paidMinutes: span.paidMinutes,
    crossesMidnight: span.crossesMidnight,
    period: span.period,
    // Wage estimate ticks, old shifts read as false
    extraHoursAgreed: record.extraHoursAgreed === true,
    noSchoolToday: record.noSchoolToday === true,
    dayOffMoved: record.dayOffMoved === true,
    // Null when they worked it (or will)
    absence: record.absence ?? null,
    // The person this shift covers for, null for an ordinary shift
    coversStaffId: record.coversStaffId ?? null,
    updatedAt: record.updatedAt,
  };
}

// A store with no state set yet goes by UTC, which is behind Australia, so today is never read as passed
export function storeToday(store: Parameters<typeof storeTimeZone>[0]): string {
  const zone = storeTimeZone(store);
  return zone ? localMomentIn(zone, Date.now()).date : new Date().toISOString().slice(0, 10);
}

// Plain Request types a param as string or string[], so keep only a real string
export function textParam(raw: unknown): string | undefined {
  return typeof raw === "string" ? raw : undefined;
}

// Sends a 400 and returns null when the week start is not a real date on the store's week start day
export function checkWeekStart(raw: unknown, res: Response): string | null {
  const weekStart = textParam(raw);
  if (!weekStart || !isCalendarDate(weekStart)) {
    res.status(400).json({ error: "Week start must be a date like 2026-12-14" });
    return null;
  }
  const weekStartDay = readGatedStore(res).weekStartDay ?? DEFAULT_WEEK_START_DAY;
  if (isoWeekday(weekStart) !== weekStartDay) {
    res.status(400).json({ error: `This store's weeks start on ${WEEKDAY_NAMES[weekStartDay - 1]}` });
    return null;
  }
  return weekStart;
}

// The cost check looks this many weeks back: a 4 week roster cycle needs the 3 weeks before, and the
// week before also feeds the rest check and the 6th day rule. The week after feeds the 6th day rule.
const NEARBY_WEEKS_BEFORE = 3;

// The week, the weeks around it, and who is away or unavailable. The week load sends this to the browser and the fill
// plans from it, so the browser's "It will skip" line and the fill itself always work from the same things.
export async function readWeekAndAround(storePartition: string, weekStart: string, consistent = false) {
  const headerKey = rosterHeaderKey(weekStart);
  const weekShiftPrefix = `${headerKey}#SHIFT#`;
  // The morning after the week too: an overnight shift on the last day runs into it
  const dayAfter = addDays(weekStart, 7);
  const between = (fromKey: string, toKey: string): QueryCommandInput => ({
    TableName: rosterTableName,
    KeyConditionExpression: "PK = :storePartition AND SK BETWEEN :fromKey AND :toKey",
    ExpressionAttributeValues: { ":storePartition": storePartition, ":fromKey": fromKey, ":toKey": toKey },
    ...(consistent ? { ConsistentRead: true } : {}),
  });
  const [items, requestItems, availabilityItems] = await Promise.all([
    // One Query from three weeks before to the week after. The week start day is locked once rosters exist, so every
    // week key in this range is one of those weeks. "~" sorts after "#", so the last week's shifts are in.
    queryEvery<RosterRecord | RosterShiftRecord>(
      between(rosterHeaderKey(addDays(weekStart, -7 * NEARBY_WEEKS_BEFORE)), `${rosterHeaderKey(dayAfter)}#~`),
    ),
    // Time off that touches these days. A request is at most a year long, so it started no earlier than that before the week.
    queryEvery<StaffRequestRecord>(between(`REQUEST#${addDays(weekStart, -366)}`, `REQUEST#${dayAfter}#~`)),
    // Approved weekly availability. Pending and closed changes don't count for the roster.
    queryEvery<AvailabilityRecord>(between("AVAIL#", "AVAIL#~")),
  ]);

  // Per person, the pattern in force at the start of the week plus any that start up to the morning after it
  const inForceFrom = new Map<string, string>();
  for (const record of availabilityItems) {
    if (record.status !== "approved" || record.effectiveFrom > weekStart) continue;
    const best = inForceFrom.get(record.staffId);
    if (best === undefined || record.effectiveFrom > best) inForceFrom.set(record.staffId, record.effectiveFrom);
  }
  const availability = availabilityItems
    .filter(
      (record) =>
        record.status === "approved" &&
        record.effectiveFrom <= dayAfter &&
        (record.effectiveFrom > weekStart || inForceFrom.get(record.staffId) === record.effectiveFrom),
    )
    .map((record) => ({ staffId: record.staffId, effectiveFrom: record.effectiveFrom, days: record.days }));
  // Waiting and approved requests, from the night before the week, since that shift can run into its first morning.
  // Rejected and cancelled ones are over.
  const timeOff = requestItems
    .filter((request) => isActiveStatus(request.status) && request.endDate >= addDays(weekStart, -1))
    .map((request) => ({
      requestId: request.requestId,
      staffId: request.staffId,
      kind: request.kind,
      startDate: request.startDate,
      endDate: request.endDate,
      status: request.status,
      shortNotice: request.shortNotice,
    }));

  const allShifts = items.filter((item): item is RosterShiftRecord => item.SK.includes("#SHIFT#"));
  return {
    header: items.find((item): item is RosterRecord => item.SK === headerKey),
    shifts: allShifts.filter((shift) => shift.SK.startsWith(weekShiftPrefix)),
    otherShifts: allShifts.filter((shift) => !shift.SK.startsWith(weekShiftPrefix)),
    timeOff,
    availability,
  };
}

import type { AvailabilityRecord } from "@eebra/core/staff-availability";
import { isActiveStatus, type StaffRequestRecord } from "@eebra/core/staff-requests";
import { Router, type Response } from "express";
import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  type QueryCommandInput,
} from "@aws-sdk/lib-dynamodb";
import type {
  AuthenticatedContext,
  PublishHistoryRecord,
  RosterRecord,
  RosterShiftRecord,
  ShiftTemplateRecord,
  StaffRecord,
} from "@eebra/core/types";
import { measureShift } from "@eebra/core/shift-math";
import { WEEKDAY_NAMES, addDays, isCalendarDate, isWithinWeek, isoWeekday, weekDates } from "@eebra/core/roster-week";
import { planStandingFill, planLastWeekCopy, FILL_SOURCES, type FillSource, type SkippedShift } from "@eebra/core/standing-shifts";
import { staffWageExtrasOf } from "@eebra/core/staff-wage-settings";
import {
  PUBLISH_HISTORY_PAGE_SIZE,
  buildPublishHistoryEntry,
  canLockWeek,
  publishedChanges,
  savedBytes,
  toPublishedShift,
} from "@eebra/core/roster-lifecycle";
import { readAbsenceDraft, type AbsenceDraft, type ShiftAbsence } from "@eebra/core/shift-absence";
import type { ChangeAgreementRecord } from "@eebra/core/my-roster";
import { copiedBreaks, sameBreaks } from "@eebra/core/shift-breaks";
import { ONE_OFF_NAME, readShiftTimes, readStaffNote, type ShiftTimes } from "@eebra/core/one-off-shift";
import { activityOf, shiftWords } from "@eebra/core/activity";
import { UNLOCK_MESSAGE, mayUnlockWeek, ownShiftProblem } from "@eebra/core/manager-access";
import { localMomentIn, storeTimeZone } from "@eebra/core/kiosk";
import { ADMIN_GONE_REFUSAL, activityPut, adminAccessCheck, adminAccessGone, ownItemRuling, saveTogether, type TransactItem } from "../activity-log";
import { requireStoreAccess, readGatedStore } from "../middleware/store-gate";
import { readBrowserToday } from "../browser-today";
import { readBody, unknownKey } from "../route-helpers";

const rosterDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const rosterTableName = process.env.EEBRA_TABLE_NAME!;

const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
// Stores created before the setting existed read as Monday
const DEFAULT_WEEK_START_DAY = 1;

function rosterHeaderKey(weekStart: string): string {
  return `ROSTER#${weekStart}`;
}

// One per publish. Outside the ROSTER# keys, so the week load, the Dashboard and the week start day lock
// never read it. The ISO time sorts in order, so the newest is last.
function publishHistoryPrefix(weekStart: string): string {
  return `PUBLISH#${weekStart}#`;
}

// The exact shape of new Date().toISOString(), used as the "show older" cursor
const ISO_STAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function rosterShiftKey(weekStart: string, date: string, staffId: string): string {
  return `ROSTER#${weekStart}#SHIFT#${date}#${staffId}`;
}

const LOCKED_MESSAGE = "This week is locked. Ask the owner to unlock it before changing it";
const CHANGED_MESSAGE = "This week changed since you loaded it. Reload and check it before publishing";
const SHIFT_CHANGED_MESSAGE = "This shift was just changed somewhere else. Reload and try again";
const CLASH_MESSAGE = "Someone else changed this week at the same moment. Try again";
// "status" is a DynamoDB reserved word, so every expression that reads it uses this alias
const STATUS_NAME = { "#rosterStatus": "status" };
// True when the week has no header yet or is not locked
const NOT_LOCKED = "(attribute_not_exists(#rosterStatus) OR #rosterStatus <> :locked)";

// A published copy is saved on the week header, which DynamoDB caps at 400 KB. About 120 bytes a shift,
// so this leaves plenty of room (over 280 people a day in one store). Shifts with many breaks are bigger, so the
// copy is measured too.
const PUBLISH_SHIFT_CEILING = 2000;
const PUBLISH_BYTE_CEILING = 350_000;

// Creates the week header on the first shift of a week, and after that only moves its updatedAt.
// Refused when the week is locked.
function headerTouch(storePartition: string, weekStart: string, orgId: string, storeId: string, stamp: string) {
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
function conditionFailedAt(caught: unknown, position: number): { existed: boolean } | null {
  if (!(caught instanceof TransactionCanceledException)) return null;
  const reason = caught.CancellationReasons?.[position];
  if (reason?.Code !== "ConditionalCheckFailed") return null;
  return { existed: reason.Item !== undefined };
}

// Two writes to the same items at the same moment make DynamoDB refuse one of them
function isTransactionClash(caught: unknown): boolean {
  return (
    caught instanceof TransactionCanceledException &&
    (caught.CancellationReasons ?? []).some((reason) => reason.Code === "TransactionConflict")
  );
}

// The week's lifecycle fields as the browser sees them. Null status means no shift was ever added.
function toWeekStatusView(header: RosterRecord | undefined) {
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
async function queryEvery<T>(input: QueryCommandInput): Promise<T[]> {
  const items: T[] = [];
  let resumeKey: Record<string, unknown> | undefined;
  do {
    const page = await rosterDocClient.send(new QueryCommand({ ...input, ExclusiveStartKey: resumeKey }));
    items.push(...((page.Items ?? []) as T[]));
    resumeKey = page.LastEvaluatedKey;
  } while (resumeKey);
  return items;
}

// How many shift writes run at once during a fill
const FILL_WRITE_BATCH = 10;
// How many times one fill write is tried when another edit to the week lands at the same moment
const FILL_CLASH_ATTEMPTS = 3;

function toShiftView(record: RosterShiftRecord) {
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

const SHIFT_TICK_KEYS = ["extraHoursAgreed", "noSchoolToday", "dayOffMoved"] as const;
type ShiftTicks = Partial<Record<(typeof SHIFT_TICK_KEYS)[number], boolean>>;

interface ShiftChange {
  seenStamp: string;
  ticks: ShiftTicks;
  // Undefined: unchanged. Null: cleared.
  absence?: AbsenceDraft | null;
  coversStaffId?: string | null;
}

// Reads { coversStaffId }: a staff id other than the shift's own person, or null to clear the link
function readCoversStaffId(raw: unknown, ownStaffId: string): { ok: true; value: string | null } | { ok: false; message: string } {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== "string" || !ULID_PATTERN.test(raw)) return { ok: false, message: "coversStaffId must be a staff id or null" };
  if (raw === ownStaffId) return { ok: false, message: "A shift can't cover for its own person" };
  return { ok: true, value: raw };
}

// Reads a shift change: the shift's updatedAt as the browser saw it, plus at least one tick, an absence or a cover link
function readShiftChange(body: unknown, ownStaffId: string): { ok: true; change: ShiftChange } | { ok: false; message: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, message: "Send the shift's updatedAt and at least one change" };
  }
  const fields = body as Record<string, unknown>;
  const allowed = new Set<string>(["updatedAt", "absence", "coversStaffId", ...SHIFT_TICK_KEYS]);
  const unknownKey = Object.keys(fields).find((key) => !allowed.has(key));
  if (unknownKey !== undefined) return { ok: false, message: `Unknown field: ${unknownKey}` };
  if (typeof fields.updatedAt !== "string" || fields.updatedAt.length === 0) {
    return { ok: false, message: "updatedAt is required" };
  }
  const change: ShiftChange = { seenStamp: fields.updatedAt, ticks: {} };
  for (const key of SHIFT_TICK_KEYS) {
    const value = fields[key];
    if (value === undefined) continue;
    if (typeof value !== "boolean") return { ok: false, message: `${key} must be true or false` };
    change.ticks[key] = value;
  }
  if ("absence" in fields) {
    const reading = readAbsenceDraft(fields.absence);
    if (!reading.ok) return { ok: false, message: reading.message };
    change.absence = reading.draft;
  }
  if ("coversStaffId" in fields) {
    const reading = readCoversStaffId(fields.coversStaffId, ownStaffId);
    if (!reading.ok) return { ok: false, message: reading.message };
    change.coversStaffId = reading.value;
  }
  if (Object.keys(change.ticks).length === 0 && change.absence === undefined && change.coversStaffId === undefined) {
    return { ok: false, message: "Send at least one change" };
  }
  return { ok: true, change };
}

// A cover link is only kept while the person covered for is marked absent that day
function coveredShiftCheck(storePartition: string, weekStart: string, date: string, coveredStaffId: string) {
  return {
    ConditionCheck: {
      TableName: rosterTableName,
      Key: { PK: storePartition, SK: rosterShiftKey(weekStart, date, coveredStaffId) },
      ConditionExpression: "attribute_exists(absence)",
    },
  };
}

// A store with no state set yet goes by UTC, which is behind Australia, so today is never read as passed
function storeToday(store: Parameters<typeof storeTimeZone>[0]): string {
  const zone = storeTimeZone(store);
  return zone ? localMomentIn(zone, Date.now()).date : new Date().toISOString().slice(0, 10);
}

// What the caller may do to this shift when it is their own (ownShiftProblem). `checks` goes at the end of the
// transaction, so admin access taken away a moment ago counts too.
function ownShiftRuling(caller: AuthenticatedContext, res: Response, path: { date: string; staffId: string }, marksPay = false) {
  const store = readGatedStore(res);
  const ruling = ownItemRuling(caller, { storeId: store.storeId, staffId: path.staffId });
  const change = { marksPay, dayPassed: path.date < storeToday(store) };
  const usesAdminAccess = ruling.usesAdminAccess && (change.marksPay || change.dayPassed);
  return {
    problem: ownShiftProblem(ruling, change),
    history: { own: ruling.own, usesAdminAccess },
    checks: usesAdminAccess ? [adminAccessCheck(caller)] : [],
  };
}

function adminGone(caught: unknown, own: { checks: TransactItem[] }): boolean {
  // The check is always last, so its place is found from the end
  if (own.checks.length === 0 || !(caught instanceof TransactionCanceledException)) return false;
  return caught.CancellationReasons?.at(-1)?.Code === "ConditionalCheckFailed";
}

const NOT_ABSENT_MESSAGE = "The person being covered isn't marked as away that day. Reload and try again";

// The shift a cell holds, in the words the activity history keeps, or null for an empty cell
function cellWords(shift: RosterShiftRecord | undefined): string | null {
  return shift ? shiftWords({ name: shift.templateName, startTime: shift.startTime, endTime: shift.endTime }) + (shift.absence ? ", marked as away" : "") : null;
}

// The cell and the person's name, for the activity history
async function readCell(storePartition: string, weekStart: string, date: string, staffId: string) {
  const [shiftLookup, staffLookup] = await Promise.all([
    rosterDocClient.send(new GetCommand({ TableName: rosterTableName, Key: { PK: storePartition, SK: rosterShiftKey(weekStart, date, staffId) }, ConsistentRead: true })),
    rosterDocClient.send(new GetCommand({ TableName: rosterTableName, Key: { PK: storePartition, SK: `STAFF#${staffId}` } })),
  ]);
  const staffMember = staffLookup.Item as StaffRecord | undefined;
  return { shift: shiftLookup.Item as RosterShiftRecord | undefined, staffMember, person: { staffId, name: staffMember?.fullName ?? "a removed person" } };
}

// Plain Request types a param as string or string[], so keep only a real string
function textParam(raw: unknown): string | undefined {
  return typeof raw === "string" ? raw : undefined;
}

// Sends a 400 and returns null when the week start is not a real date on the store's week start day
function checkWeekStart(raw: unknown, res: Response): string | null {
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

// Sends a 400 and returns null when the date or staff id in the shift path is not valid for the week
function checkShiftPath(rawDate: unknown, rawStaffId: unknown, weekStart: string, res: Response) {
  const date = textParam(rawDate);
  if (!date || !isCalendarDate(date)) {
    res.status(400).json({ error: "Shift date must be a date like 2026-12-14" });
    return null;
  }
  if (!isWithinWeek(date, weekStart)) {
    res.status(400).json({ error: "Shift date must be within this roster week" });
    return null;
  }
  const staffId = textParam(rawStaffId);
  if (!staffId || !ULID_PATTERN.test(staffId)) {
    res.status(400).json({ error: "Invalid staff id" });
    return null;
  }
  return { date, staffId };
}

// The cost check looks this many weeks back: a 4 week roster cycle needs the 3 weeks before, and the
// week before also feeds the rest check and the 6th day rule. The week after feeds the 6th day rule.
const NEARBY_WEEKS_BEFORE = 3;

// Only what the wage estimate and copying last week need from a shift outside the week being shown
function toNearbyShift(record: RosterShiftRecord) {
  return {
    // Which shift it was, and whether it covered for someone, to copy last week into this one
    templateId: record.templateId,
    templateName: record.templateName,
    coversStaffId: record.coversStaffId ?? null,
    staffId: record.staffId,
    date: record.date,
    startTime: record.startTime,
    endTime: record.endTime,
    unpaidBreakMinutes: record.unpaidBreakMinutes,
    // For cover across midnight
    breaks: record.breaks ?? null,
    extraHoursAgreed: record.extraHoursAgreed === true,
    noSchoolToday: record.noSchoolToday === true,
    dayOffMoved: record.dayOffMoved === true,
    // A shift they didn't work is left out of rest, days worked and cover; the note stays private to its week
    absence: record.absence ? { reason: record.absence.reason, paidLeave: record.absence.paidLeave === true } : null,
  };
}

// The week, the weeks around it, and who is away or unavailable. The week load sends this to the browser and the fill
// plans from it, so the browser's "It will skip" line and the fill itself always work from the same things.
async function readWeekAndAround(storePartition: string, weekStart: string, consistent = false) {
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
  // Waiting and approved requests. Rejected and cancelled ones are over.
  const timeOff = requestItems
    .filter((request) => isActiveStatus(request.status) && request.endDate >= weekStart)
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

export const rostersRouter = Router({ mergeParams: true });
rostersRouter.use(requireStoreAccess);

rostersRouter.get("/:weekStart", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;

  const store = readGatedStore(res);
  const { header, shifts, otherShifts, timeOff, availability } = await readWeekAndAround(`STORE#${store.storeId}`, weekStart);
  const dayBefore = addDays(weekStart, -1);

  res.json({
    weekStart,
    weekStartDay: store.weekStartDay ?? DEFAULT_WEEK_START_DAY,
    days: weekDates(weekStart),
    // Status is null until the first shift is assigned in this week
    ...toWeekStatusView(header),
    shifts: shifts.map(toShiftView),
    // Shifts from the day before that run past midnight, for the first morning's cover.
    // Kept apart from shifts so they never count toward this week's hours.
    previousOvernight: otherShifts
      .filter((shift) => shift.date === dayBefore)
      .map(toShiftView)
      .filter((shift) => shift.crossesMidnight),
    // Every shift from three weeks before this week to the end of the week after, for the wage estimate
    nearbyShifts: otherShifts.map(toNearbyShift),
    // Approved and waiting time off that touches this week or the morning after it, for the blocked days on the grid
    timeOff,
    // Approved availability patterns in force this week (and from the morning after it), for the roster's
    // outside availability warnings and the fill banner
    availability,
  });
});

const STAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

type ExpectedStamp = { ok: true; stamp: string | null | undefined } | { ok: false; message: string };

// Reads an optional expectUpdatedAt: missing (no check), null (the cell must be empty) or a saved updatedAt
function readExpectedStamp(raw: unknown): ExpectedStamp {
  if (raw === undefined) return { ok: true, stamp: undefined };
  if (raw === null) return { ok: true, stamp: null };
  if (typeof raw === "string" && STAMP_PATTERN.test(raw)) return { ok: true, stamp: raw };
  return { ok: false, message: "expectUpdatedAt must be null or the shift's updatedAt" };
}

// Puts a shift in one cell: a saved shift ({ templateId }), one with its own times ({ times }), or, with coversStaffId and
// neither, the same shift the covered person had that day. staffNote is optional. With coversStaffId the cell must be empty and the covered person's
// shift that day must be marked absent, both checked in the same transaction.
rostersRouter.put("/:weekStart/shifts/:date/:staffId", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  const shiftPath = checkShiftPath(req.params.date, req.params.staffId, weekStart, res);
  if (!shiftPath) return;

  const body: unknown = req.body;
  const fields = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const { templateId } = fields;
  let times: ShiftTimes | null = null;
  if (fields.times !== undefined) {
    if (templateId !== undefined) {
      res.status(400).json({ error: "Send templateId or times, not both" });
      return;
    }
    const reading = readShiftTimes(fields.times);
    if (!reading.ok) {
      res.status(400).json({ error: reading.message });
      return;
    }
    times = reading.times;
  }
  const sameAsCovered = times === null && templateId === undefined && typeof fields.coversStaffId === "string";
  if (times === null && !sameAsCovered && (typeof templateId !== "string" || !ULID_PATTERN.test(templateId))) {
    res.status(400).json({ error: "A valid template id is required" });
    return;
  }
  const noteReading = readStaffNote(fields.staffNote ?? null);
  if (!noteReading.ok) {
    res.status(400).json({ error: noteReading.message });
    return;
  }
  const unknownKey = Object.keys(fields).find((key) => !["templateId", "times", "staffNote", "coversStaffId", "expectUpdatedAt"].includes(key));
  if (unknownKey !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknownKey}` });
    return;
  }
  // Optional, for changes made from an older view of the week (Suggest cheapest roster): null means the cell
  // must still be empty, a stamp means the shift there must still be the one with that updatedAt
  const expected = readExpectedStamp(fields.expectUpdatedAt);
  if (!expected.ok) {
    res.status(400).json({ error: expected.message });
    return;
  }
  if (expected.stamp !== undefined && expected.stamp !== null && fields.coversStaffId !== undefined) {
    res.status(400).json({ error: "A cover shift goes into an empty box, so it can't replace a shift" });
    return;
  }
  // Optional: this new shift covers for someone away that day. Then the cell must be empty, so cover
  // never silently replaces a shift added meanwhile.
  let coversStaffId: string | null = null;
  if (fields.coversStaffId !== undefined) {
    const reading = readCoversStaffId(fields.coversStaffId, shiftPath.staffId);
    if (!reading.ok) {
      res.status(400).json({ error: reading.message });
      return;
    }
    coversStaffId = reading.value;
  }

  const store = readGatedStore(res);
  const storePartition = `STORE#${store.storeId}`;
  // The saved shift, or the shift of the person being covered
  const sourceKey = sameAsCovered ? rosterShiftKey(weekStart, shiftPath.date, coversStaffId!) : `TEMPLATE#${templateId as string}`;
  const [cell, sourceLookup] = await Promise.all([
    readCell(storePartition, weekStart, shiftPath.date, shiftPath.staffId),
    times === null
      ? rosterDocClient.send(new GetCommand({ TableName: rosterTableName, Key: { PK: storePartition, SK: sourceKey }, ConsistentRead: sameAsCovered }))
      : null,
  ]);
  const own = ownShiftRuling(req.auth!, res, shiftPath);
  if (own.problem) {
    res.status(403).json({ error: own.problem, ownerDecides: true });
    return;
  }
  const { staffMember } = cell;
  if (!staffMember) {
    res.status(404).json({ error: "Staff member not found in this store" });
    return;
  }
  let filling: Pick<RosterShiftRecord, "templateId" | "templateName" | "startTime" | "endTime" | "unpaidBreakMinutes" | "breaks">;
  if (times !== null) {
    filling = { templateId: null, templateName: ONE_OFF_NAME, ...times };
  } else if (sameAsCovered) {
    const covered = sourceLookup?.Item as RosterShiftRecord | undefined;
    if (!covered?.absence) {
      res.status(409).json({ error: NOT_ABSENT_MESSAGE });
      return;
    }
    // Their note stays with them: it may have been meant for them only
    filling = covered;
  } else {
    const template = sourceLookup?.Item as ShiftTemplateRecord | undefined;
    if (!template) {
      res.status(404).json({ error: "Shift template not found in this store" });
      return;
    }
    filling = { ...template, templateName: template.name };
  }

  const stamp = new Date().toISOString();
  const shiftRecord: RosterShiftRecord = {
    PK: storePartition,
    SK: rosterShiftKey(weekStart, shiftPath.date, shiftPath.staffId),
    orgId: req.auth!.orgId,
    storeId: store.storeId,
    weekStart,
    date: shiftPath.date,
    staffId: shiftPath.staffId,
    templateId: filling.templateId,
    templateName: filling.templateName,
    startTime: filling.startTime,
    endTime: filling.endTime,
    unpaidBreakMinutes: filling.unpaidBreakMinutes,
    ...copiedBreaks(filling),
    ...(noteReading.note === null ? {} : { staffNote: noteReading.note }),
    ...(coversStaffId !== null ? { coversStaffId } : {}),
    createdAt: stamp,
    updatedAt: stamp,
  };

  // A Put on the shift replaces whatever the cell held before (and so clears any absence or ticks),
  // except a cover shift, which needs the cell empty and the covered person still away
  try {
    await rosterDocClient.send(
      new TransactWriteCommand({
        TransactItems: [
          { Update: headerTouch(storePartition, weekStart, req.auth!.orgId, store.storeId, stamp) },
          {
            Put: {
              TableName: rosterTableName,
              Item: shiftRecord,
              ...(coversStaffId !== null || expected.stamp === null
                ? { ConditionExpression: "attribute_not_exists(PK)" }
                : typeof expected.stamp === "string"
                  ? { ConditionExpression: "updatedAt = :expected", ExpressionAttributeValues: { ":expected": expected.stamp } }
                  : {}),
            },
          },
          ...(coversStaffId !== null ? [coveredShiftCheck(storePartition, weekStart, shiftPath.date, coversStaffId)] : []),
          activityPut(
            req.auth!,
            store,
            activityOf.shiftAssigned(cell.person, shiftPath.date, cellWords(cell.shift), cellWords(shiftRecord)!, coversStaffId !== null, stamp),
            stamp,
            own.history,
          ),
          ...own.checks,
        ],
      }),
    );
  } catch (caught) {
    if (adminGone(caught, own)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return;
    }
    if (conditionFailedAt(caught, 0)) {
      res.status(409).json({ error: LOCKED_MESSAGE });
      return;
    }
    if (conditionFailedAt(caught, 1)) {
      res.status(409).json({
        error:
          typeof expected.stamp === "string"
            ? `${staffMember.fullName}'s shift that day was just changed somewhere else. Reload to see it`
            : `${staffMember.fullName} already has a shift that day. Reload to see it`,
      });
      return;
    }
    if (coversStaffId !== null && conditionFailedAt(caught, 2)) {
      res.status(409).json({ error: NOT_ABSENT_MESSAGE });
      return;
    }
    if (isTransactionClash(caught)) {
      res.status(409).json({ error: CLASH_MESSAGE });
      return;
    }
    throw caught;
  }

  res.json(toShiftView(shiftRecord));
});

// Saves changes on one shift that keep its times: the wage estimate ticks, a sick call (absence, or null
// to undo it) and the "covering for" link. Locked on updatedAt, so a cell changed or cleared meanwhile is
// never changed by mistake. None of these move the week's updatedAt, so they never count as a roster
// change needing a publish. The ticks are kept whatever the person's type; the cost ignores a tick that
// does not apply to them.
rostersRouter.patch("/:weekStart/shifts/:date/:staffId", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  const shiftPath = checkShiftPath(req.params.date, req.params.staffId, weekStart, res);
  if (!shiftPath) return;
  const reading = readShiftChange(req.body, shiftPath.staffId);
  if (!reading.ok) {
    res.status(400).json({ error: reading.message });
    return;
  }
  const change = reading.change;
  const editStamp = new Date().toISOString();
  const setClauses = ["updatedAt = :editStamp"];
  const removeClauses: string[] = [];
  const valueMap: Record<string, unknown> = { ":editStamp": editStamp, ":seenStamp": change.seenStamp };
  for (const [key, value] of Object.entries(change.ticks)) {
    setClauses.push(`${key} = :${key}`);
    valueMap[`:${key}`] = value;
  }
  if (change.absence === null) removeClauses.push("absence");
  else if (change.absence !== undefined) {
    const absence: ShiftAbsence = { ...change.absence, recordedAt: editStamp, recordedByEmail: req.auth!.email };
    setClauses.push("absence = :absence");
    valueMap[":absence"] = absence;
  }
  if (change.coversStaffId === null) removeClauses.push("coversStaffId");
  else if (change.coversStaffId !== undefined) {
    setClauses.push("coversStaffId = :coversStaffId");
    valueMap[":coversStaffId"] = change.coversStaffId;
  }
  const updateExpression = `SET ${setClauses.join(", ")}${removeClauses.length > 0 ? ` REMOVE ${removeClauses.join(", ")}` : ""}`;

  const storePartition = `STORE#${readGatedStore(res).storeId}`;
  const shiftKey = { PK: storePartition, SK: rosterShiftKey(weekStart, shiftPath.date, shiftPath.staffId) };
  const { person, shift: before } = await readCell(storePartition, weekStart, shiftPath.date, shiftPath.staffId);
  // Marking themselves away unpaid is fine: a manager who is sick has to be able to find cover. So is changing the
  // reason on leave the owner already made paid.
  const marksPay = Object.keys(change.ticks).length > 0 || (change.absence?.paidLeave === true && before?.absence?.paidLeave !== true);
  const own = ownShiftRuling(req.auth!, res, shiftPath, marksPay);
  if (own.problem) {
    res.status(403).json({ error: own.problem, ownerDecides: true });
    return;
  }
  const event = activityOf.shiftMarked(
    person,
    shiftPath.date,
    {
      ticks: change.ticks,
      ...(change.absence !== undefined ? { absence: change.absence } : {}),
      ...(change.coversStaffId !== undefined ? { covering: change.coversStaffId !== null } : {}),
    },
    editStamp,
    before,
  );
  // Ticks change the wage estimate, not what staff see, so they do not move the week's updatedAt.
  // They are still refused in a locked week.
  try {
    await rosterDocClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: rosterTableName,
              Key: shiftKey,
              UpdateExpression: updateExpression,
              ExpressionAttributeValues: valueMap,
              ConditionExpression: "attribute_exists(PK) AND updatedAt = :seenStamp",
              // On a failed check this hands back the saved shift, which tells changed apart from gone
              ReturnValuesOnConditionCheckFailure: "ALL_OLD",
            },
          },
          {
            ConditionCheck: {
              TableName: rosterTableName,
              Key: { PK: storePartition, SK: rosterHeaderKey(weekStart) },
              ConditionExpression: NOT_LOCKED,
              ExpressionAttributeNames: STATUS_NAME,
              ExpressionAttributeValues: { ":locked": "locked" },
            },
          },
          ...(typeof change.coversStaffId === "string"
            ? [coveredShiftCheck(storePartition, weekStart, shiftPath.date, change.coversStaffId)]
            : []),
          activityPut(req.auth!, readGatedStore(res), event, editStamp, own.history),
          ...own.checks,
        ],
      }),
    );
  } catch (caught) {
    if (adminGone(caught, own)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return;
    }
    if (conditionFailedAt(caught, 1)) {
      res.status(409).json({ error: LOCKED_MESSAGE });
      return;
    }
    if (typeof change.coversStaffId === "string" && conditionFailedAt(caught, 2)) {
      res.status(409).json({ error: NOT_ABSENT_MESSAGE });
      return;
    }
    const shiftFailure = conditionFailedAt(caught, 0);
    if (shiftFailure) {
      if (shiftFailure.existed) {
        res.status(409).json({ error: SHIFT_CHANGED_MESSAGE });
        return;
      }
      res.status(404).json({ error: "There is no shift in this cell" });
      return;
    }
    if (isTransactionClash(caught)) {
      res.status(409).json({ error: CLASH_MESSAGE });
      return;
    }
    throw caught;
  }

  // A transaction cannot hand back the new item, so read it once more
  const saved = await rosterDocClient.send(new GetCommand({ TableName: rosterTableName, Key: shiftKey, ConsistentRead: true }));
  res.json(toShiftView(saved.Item as RosterShiftRecord));
});

// Changes one person's shift on one day by hand: its times and breaks, the note they see, or both. Body
// { updatedAt, times?: { startTime, endTime, breaks }, staffNote? }. Staff see all of it, so unlike the ticks this moves the
// week's updatedAt and waits for "Publish changes". A shift with changed times or breaks keeps its name but no longer
// points at its saved shift, so nothing later puts the old times back. Everything else on the shift stays, except the
// "extra hours agreed" tick when the times or paid hours change: that was agreed for other hours.
rostersRouter.patch("/:weekStart/shifts/:date/:staffId/details", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  const shiftPath = checkShiftPath(req.params.date, req.params.staffId, weekStart, res);
  if (!shiftPath) return;
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    res.status(400).json({ error: "Send the shift's updatedAt with its times or note" });
    return;
  }
  const fields = body as Record<string, unknown>;
  const unknownKey = Object.keys(fields).find((key) => key !== "updatedAt" && key !== "times" && key !== "staffNote");
  if (unknownKey !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknownKey}` });
    return;
  }
  const seenStamp = fields.updatedAt;
  if (typeof seenStamp !== "string" || !STAMP_PATTERN.test(seenStamp)) {
    res.status(400).json({ error: "updatedAt must be the shift's updatedAt" });
    return;
  }
  if (fields.times === undefined && fields.staffNote === undefined) {
    res.status(400).json({ error: "Send at least one change" });
    return;
  }
  const timesReading = fields.times === undefined ? null : readShiftTimes(fields.times);
  if (timesReading && !timesReading.ok) {
    res.status(400).json({ error: timesReading.message });
    return;
  }
  const noteReading = fields.staffNote === undefined ? null : readStaffNote(fields.staffNote);
  if (noteReading && !noteReading.ok) {
    res.status(400).json({ error: noteReading.message });
    return;
  }

  const store = readGatedStore(res);
  const storePartition = `STORE#${store.storeId}`;
  const { shift, person } = await readCell(storePartition, weekStart, shiftPath.date, shiftPath.staffId);
  // Paid leave is paid for the shift's own hours, so longer times would be more leave
  const own = ownShiftRuling(req.auth!, res, shiftPath, timesReading !== null && shift?.absence?.paidLeave === true);
  if (own.problem) {
    res.status(403).json({ error: own.problem, ownerDecides: true });
    return;
  }
  if (!shift) {
    res.status(404).json({ error: "There is no shift in this cell" });
    return;
  }
  if (shift.updatedAt !== seenStamp) {
    res.status(409).json({ error: SHIFT_CHANGED_MESSAGE });
    return;
  }

  const stamp = new Date().toISOString();
  const after: RosterShiftRecord = { ...shift, updatedAt: stamp };
  if (timesReading) {
    const { times } = timesReading;
    const timesMoved = times.startTime !== shift.startTime || times.endTime !== shift.endTime;
    // An old shift with only a total gets its breaks written down even when they read the same
    if (timesMoved || !shift.breaks || !sameBreaks(shift, times)) {
      Object.assign(after, times);
      if (timesMoved || !sameBreaks(shift, times)) after.templateId = null;
      if (timesMoved || times.unpaidBreakMinutes !== shift.unpaidBreakMinutes) delete after.extraHoursAgreed;
    }
  }
  if (noteReading) {
    if (noteReading.note === null) delete after.staffNote;
    else after.staffNote = noteReading.note;
  }
  // Nothing different, so nothing to publish and no line in the history
  if (after.breaks === shift.breaks && after.staffNote === shift.staffNote) {
    res.json(toShiftView(shift));
    return;
  }
  try {
    await rosterDocClient.send(
      new TransactWriteCommand({
        TransactItems: [
          { Update: headerTouch(storePartition, weekStart, req.auth!.orgId, store.storeId, stamp) },
          {
            Put: {
              TableName: rosterTableName,
              Item: after,
              // Every save moves updatedAt, so nothing saved meanwhile can be lost by writing the whole shift
              ConditionExpression: "attribute_exists(PK) AND updatedAt = :seenStamp",
              ExpressionAttributeValues: { ":seenStamp": seenStamp },
            },
          },
          activityPut(req.auth!, store, activityOf.shiftChanged(person, shiftPath.date, shift, after, stamp), stamp, own.history),
          ...own.checks,
        ],
      }),
    );
  } catch (caught) {
    if (adminGone(caught, own)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return;
    }
    if (conditionFailedAt(caught, 0)) {
      res.status(409).json({ error: LOCKED_MESSAGE });
      return;
    }
    if (conditionFailedAt(caught, 1)) {
      res.status(409).json({ error: SHIFT_CHANGED_MESSAGE });
      return;
    }
    if (isTransactionClash(caught)) {
      res.status(409).json({ error: CLASH_MESSAGE });
      return;
    }
    throw caught;
  }
  res.json(toShiftView(after));
});

rostersRouter.delete("/:weekStart/shifts/:date/:staffId", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  const shiftPath = checkShiftPath(req.params.date, req.params.staffId, weekStart, res);
  if (!shiftPath) return;

  // Optional ?expectUpdatedAt=<stamp>: only clear the shift if it is still the one with that updatedAt
  // (Suggest cheapest roster), so a shift changed meanwhile is never cleared by mistake
  const unknownQuery = Object.keys(req.query).find((key) => key !== "expectUpdatedAt");
  if (unknownQuery !== undefined) {
    res.status(400).json({ error: `Unknown query field: ${unknownQuery}` });
    return;
  }
  const expected = readExpectedStamp(req.query.expectUpdatedAt);
  if (!expected.ok || expected.stamp === null) {
    res.status(400).json({ error: expected.ok ? "expectUpdatedAt must be the shift's updatedAt" : expected.message });
    return;
  }
  const expectedStamp = expected.stamp;

  const own = ownShiftRuling(req.auth!, res, shiftPath);
  if (own.problem) {
    res.status(403).json({ error: own.problem, ownerDecides: true });
    return;
  }
  const storePartition = `STORE#${readGatedStore(res).storeId}`;
  const clearStamp = new Date().toISOString();
  const cell = await readCell(storePartition, weekStart, shiftPath.date, shiftPath.staffId);
  // Clearing a shift moves the week's updatedAt, so a publish can tell the week changed. Clearing an
  // empty cell is not an error, so the grid can retry safely, and it leaves the week untouched.
  try {
    await rosterDocClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: rosterTableName,
              Key: { PK: storePartition, SK: rosterHeaderKey(weekStart) },
              UpdateExpression: "SET updatedAt = :stamp",
              ConditionExpression: "attribute_exists(PK) AND #rosterStatus <> :locked",
              ExpressionAttributeNames: STATUS_NAME,
              ExpressionAttributeValues: { ":stamp": clearStamp, ":locked": "locked" },
              // Tells a locked week apart from a week with no header (and so no shifts)
              ReturnValuesOnConditionCheckFailure: "ALL_OLD",
            },
          },
          {
            Delete: {
              TableName: rosterTableName,
              Key: { PK: storePartition, SK: rosterShiftKey(weekStart, shiftPath.date, shiftPath.staffId) },
              ...(expectedStamp === undefined
                ? { ConditionExpression: "attribute_exists(PK)" }
                : { ConditionExpression: "updatedAt = :expected", ExpressionAttributeValues: { ":expected": expectedStamp } }),
            },
          },
          activityPut(req.auth!, readGatedStore(res), activityOf.shiftCleared(cell.person, shiftPath.date, cellWords(cell.shift), clearStamp), clearStamp, own.history),
          ...own.checks,
        ],
      }),
    );
  } catch (caught) {
    if (adminGone(caught, own)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return;
    }
    if (conditionFailedAt(caught, 0)?.existed) {
      res.status(409).json({ error: LOCKED_MESSAGE });
      return;
    }
    if (expectedStamp !== undefined && conditionFailedAt(caught, 1)) {
      res.status(409).json({ error: "This shift was just changed or cleared somewhere else. Reload to see it" });
      return;
    }
    if (conditionFailedAt(caught, 0) || conditionFailedAt(caught, 1)) {
      res.status(204).end();
      return;
    }
    if (isTransactionClash(caught)) {
      res.status(409).json({ error: CLASH_MESSAGE });
      return;
    }
    throw caught;
  }
  res.status(204).end();
});

function isFillSource(value: unknown): value is FillSource {
  return FILL_SOURCES.some((source) => source === value);
}

// Writes one filled shift only while the cell is empty and the week is not locked. Another edit to the week
// at the same moment can make DynamoDB refuse the write, so that is tried again a couple of times.
async function writeFilledShift(
  storePartition: string,
  weekStart: string,
  shiftRecord: RosterShiftRecord,
): Promise<"added" | "filled" | "locked"> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rosterDocClient.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              ConditionCheck: {
                TableName: rosterTableName,
                Key: { PK: storePartition, SK: rosterHeaderKey(weekStart) },
                ConditionExpression: NOT_LOCKED,
                ExpressionAttributeNames: STATUS_NAME,
                ExpressionAttributeValues: { ":locked": "locked" },
              },
            },
            { Put: { TableName: rosterTableName, Item: shiftRecord, ConditionExpression: "attribute_not_exists(PK)" } },
          ],
        }),
      );
      return "added";
    } catch (caught) {
      if (conditionFailedAt(caught, 0)) return "locked";
      // A shift assigned to this cell meanwhile is kept as it is
      if (conditionFailedAt(caught, 1)) return "filled";
      if (isTransactionClash(caught) && attempt < FILL_CLASH_ATTEMPTS) continue;
      throw caught;
    }
  }
}

// Copies each person's standing shifts, or the shifts of the week before (from: "lastWeek"), into the week's empty cells,
// from tomorrow on. Shifts already there are never replaced, and a shift is skipped for the same reasons Suggest cheapest roster would not use it (planStandingFill):
// time off approved or waiting, availability, day off, max hours, an overlap, or a must fix roster rule. Returns what
// was added and what was skipped, with why. Another manager's edit to a different day in the same second is not seen,
// so the week can still end up past someone's hours; the roster shows that as a warning, as for any edit.
rostersRouter.post("/:weekStart/fill", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;

  const body: unknown = req.body;
  const rawToday = typeof body === "object" && body !== null ? (body as Record<string, unknown>).today : undefined;
  const todayReading = readBrowserToday(rawToday);
  if ("error" in todayReading) {
    res.status(400).json({ error: todayReading.error });
    return;
  }

  // Missing means standing shifts, as a page opened before there was a choice sends it
  const extra = unknownKey(body as Record<string, unknown>, ["today", "from"]);
  if (extra !== null) {
    res.status(400).json({ error: `Unknown field: ${extra}` });
    return;
  }
  const from = (body as { from?: unknown }).from ?? "standing";
  if (!isFillSource(from)) {
    res.status(400).json({ error: "from must be standing or lastWeek" });
    return;
  }

  const store = readGatedStore(res);
  const storePartition = `STORE#${store.storeId}`;
  // Read as they are right now, so a shift or a time off answer saved a moment ago counts
  const [around, staffItems, templateItems] = await Promise.all([
    readWeekAndAround(storePartition, weekStart, true),
    queryEvery<StaffRecord>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": "STAFF#" },
      ConsistentRead: true,
    }),
    queryEvery<ShiftTemplateRecord>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": "TEMPLATE#" },
    }),
  ]);

  if (around.header?.status === "locked") {
    res.status(409).json({ error: LOCKED_MESSAGE });
    return;
  }

  const templates = new Map(templateItems.map((template) => [template.templateId, template]));
  const planInput = {
    weekStart,
    // The browser's day can be one behind, so a day that has passed at the store is never filled
    today: storeToday(store) > todayReading.today ? storeToday(store) : todayReading.today,
    awardCode: store.awardCode ?? null,
    openingHours: store.openingHours ?? null,
    people: staffItems.map((member) => {
      const extras = staffWageExtrasOf(member);
      return {
        staffId: member.staffId,
        standingShifts: member.standingShifts,
        dateOfBirth: member.dateOfBirth,
        employmentType: member.employmentType ?? null,
        maxWeeklyHours: member.maxWeeklyHours ?? null,
        isShiftworker: extras.isShiftworker,
        dayOffPattern: extras.dayOffPattern,
      };
    }),
    templates,
    shifts: [...around.shifts, ...around.otherShifts],
    timeOff: around.timeOff,
    availability: around.availability,
  };
  const plan = from === "standing" ? planStandingFill(planInput) : planLastWeekCopy({ ...planInput, lastWeek: around.otherShifts });

  const skipped: SkippedShift[] = [...plan.skipped];
  const added: RosterShiftRecord[] = [];
  // Set when the week is locked part way through a fill, which stops the rest
  let lockedPartWay = false;
  if (plan.add.length > 0) {
    const stamp = new Date().toISOString();
    try {
      // The history gets the fill as it starts, in the write every filled shift waits for, so shifts are never
      // added without it. The shifts themselves are separate writes (a big week is past one transaction's limit).
      await saveTogether([
        { Update: headerTouch(storePartition, weekStart, req.auth!.orgId, store.storeId, stamp) },
        activityPut(req.auth!, store, activityOf.weekFilled(weekStart, plan.add.length, stamp, from), stamp),
      ]);
    } catch (caught) {
      if (conditionFailedAt(caught, 0)) {
        res.status(409).json({ error: LOCKED_MESSAGE });
        return;
      }
      if (isTransactionClash(caught)) {
        res.status(409).json({ error: CLASH_MESSAGE });
        return;
      }
      throw caught;
    }

    // A few writes at a time. Each only lands if the cell is still empty, so a shift assigned meanwhile is kept,
    // and only while the week is not locked.
    for (let start = 0; start < plan.add.length && !lockedPartWay; start += FILL_WRITE_BATCH) {
      const batch = plan.add.slice(start, start + FILL_WRITE_BATCH);
      await Promise.all(
        batch.map(async (planned) => {
          const { shift: filling } = planned;
          const shiftRecord: RosterShiftRecord = {
            PK: storePartition,
            SK: rosterShiftKey(weekStart, planned.date, planned.staffId),
            orgId: req.auth!.orgId,
            storeId: store.storeId,
            weekStart,
            date: planned.date,
            staffId: planned.staffId,
            templateId: planned.templateId,
            templateName: planned.templateName ?? templates.get(planned.templateId ?? "")?.name ?? ONE_OFF_NAME,
            startTime: filling.startTime,
            endTime: filling.endTime,
            unpaidBreakMinutes: filling.unpaidBreakMinutes,
            ...copiedBreaks(filling),
            createdAt: stamp,
            updatedAt: stamp,
          };
          const outcome = await writeFilledShift(storePartition, weekStart, shiftRecord);
          if (outcome === "added") added.push(shiftRecord);
          else if (outcome === "locked") lockedPartWay = true;
          else skipped.push({ date: planned.date, staffId: planned.staffId, templateId: planned.templateId, reason: "filled" });
        }),
      );
    }
  }

  // Some boxes were taken or the week was locked meanwhile, so say how many really went in
  if (added.length < plan.add.length) {
    const doneAt = new Date().toISOString();
    try {
      await saveTogether([activityPut(req.auth!, store, activityOf.weekFillShort(weekStart, added.length, plan.add.length, doneAt), doneAt)]);
    } catch (caught) {
      // The shifts are saved and the fill itself is on the history, so the answer must not turn into an error
      console.error("Could not record a short fill", caught instanceof Error ? caught.name : "unknown");
    }
  }

  if (lockedPartWay) {
    res.status(409).json({
      error: `This week was locked during the fill, after ${added.length} shifts were added. Reload to see them`,
    });
    return;
  }
  res.json({ added: added.map(toShiftView), skipped });
});

// Reads the week header and the week's shifts in one Query (the header key starts every shift key)
async function readWeek(storePartition: string, weekStart: string) {
  const headerKey = rosterHeaderKey(weekStart);
  const items = await queryEvery<RosterRecord | RosterShiftRecord>({
    TableName: rosterTableName,
    KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :weekKey)",
    ExpressionAttributeValues: { ":storePartition": storePartition, ":weekKey": headerKey },
    ConsistentRead: true,
  });
  const header = items.find((item): item is RosterRecord => item.SK === headerKey);
  const shifts = items.filter((item): item is RosterShiftRecord => item.SK.startsWith(`${headerKey}#SHIFT#`));
  return { header, shifts };
}

// Reads { updatedAt } from a publish: the week's updatedAt as the browser saw it, null for a week never started
function readSeenWeekStamp(body: unknown): { ok: true; seen: string | null } | { ok: false; message: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, message: "Send the week's updatedAt, or null for a week with no shifts yet" };
  }
  const fields = body as Record<string, unknown>;
  const unknownKey = Object.keys(fields).find((key) => key !== "updatedAt");
  if (unknownKey !== undefined) return { ok: false, message: `Unknown field: ${unknownKey}` };
  if (fields.updatedAt === null) return { ok: true, seen: null };
  if (typeof fields.updatedAt !== "string" || fields.updatedAt.length === 0) {
    return { ok: false, message: "updatedAt must be the week's updatedAt, or null for a week with no shifts yet" };
  }
  return { ok: true, seen: fields.updatedAt };
}

// Publishes the week, or publishes the changes made since it was last published. Saves a copy of every
// shift as it is now, which is what staff will see. Refused if the week changed since the browser loaded it,
// so nobody publishes a roster they have not seen. Owners and managers can publish.
rostersRouter.post("/:weekStart/publish", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  const seenReading = readSeenWeekStamp(req.body);
  if (!seenReading.ok) {
    res.status(400).json({ error: seenReading.message });
    return;
  }

  const store = readGatedStore(res);
  const storePartition = `STORE#${store.storeId}`;
  const { header, shifts } = await readWeek(storePartition, weekStart);
  if (header?.status === "locked") {
    res.status(409).json({ error: LOCKED_MESSAGE });
    return;
  }
  if ((header?.updatedAt ?? null) !== seenReading.seen) {
    res.status(409).json({ error: CHANGED_MESSAGE });
    return;
  }
  if (shifts.length > PUBLISH_SHIFT_CEILING) {
    res.status(400).json({ error: `A week can hold at most ${PUBLISH_SHIFT_CEILING} shifts to publish` });
    return;
  }

  // Names as they are now, kept on the history record so a person removed later still reads by name.
  // Only read when something changed, since a first publish lists no changes.
  const changedSincePublish = header?.published ? publishedChanges(header.published.shifts, shifts) : [];
  const staffNames = new Map<string, string>();
  if (changedSincePublish.length > 0) {
    const staffRecords = await queryEvery<Pick<StaffRecord, "staffId" | "fullName">>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :staffPrefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":staffPrefix": "STAFF#" },
      ProjectionExpression: "staffId, fullName",
    });
    for (const record of staffRecords) staffNames.set(record.staffId, record.fullName);
  }

  const stamp = new Date().toISOString();
  const copy = {
    at: stamp,
    byUserId: req.auth!.userId,
    byEmail: req.auth!.email,
    shifts: shifts
      .map(toPublishedShift)
      .sort((left, right) => (left.date === right.date ? left.staffId.localeCompare(right.staffId) : left.date.localeCompare(right.date))),
  };
  if (savedBytes(copy) > PUBLISH_BYTE_CEILING) {
    res.status(400).json({ error: "This week has too many shifts and breaks to publish at once" });
    return;
  }
  // A week with no shifts can be published too (for example a week the store is shut), so the header may be new
  const values: Record<string, unknown> = {
    ":published": "published",
    ":copy": copy,
    ":stamp": stamp,
    ":orgId": req.auth!.orgId,
    ":storeId": store.storeId,
    ":weekStart": weekStart,
  };
  let condition = "attribute_not_exists(PK)";
  if (seenReading.seen !== null) {
    condition = "updatedAt = :seen AND #rosterStatus <> :locked";
    values[":seen"] = seenReading.seen;
    values[":locked"] = "locked";
  }

  const history: PublishHistoryRecord = {
    PK: storePartition,
    SK: `${publishHistoryPrefix(weekStart)}${stamp}`,
    orgId: req.auth!.orgId,
    storeId: store.storeId,
    weekStart,
    ...buildPublishHistoryEntry({
      previous: header?.published?.shifts ?? null,
      current: copy.shifts,
      at: stamp,
      byUserId: req.auth!.userId,
      byEmail: req.auth!.email,
      nameOf: (staffId) => staffNames.get(staffId) ?? null,
    }),
  };

  // The header and its history record are written together or not at all, so every publish staff
  // could see has a record, and a refused publish leaves none
  try {
    await rosterDocClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: rosterTableName,
              Key: { PK: storePartition, SK: rosterHeaderKey(weekStart) },
              UpdateExpression:
                "SET #rosterStatus = :published, published = :copy, updatedAt = :stamp, orgId = if_not_exists(orgId, :orgId), " +
                "storeId = if_not_exists(storeId, :storeId), weekStart = if_not_exists(weekStart, :weekStart), " +
                "createdAt = if_not_exists(createdAt, :stamp)",
              ConditionExpression: condition,
              ExpressionAttributeNames: STATUS_NAME,
              ExpressionAttributeValues: values,
            },
          },
          {
            Put: {
              TableName: rosterTableName,
              Item: history,
              // Two publishes in the same millisecond would share a key; the second is refused, never overwritten
              ConditionExpression: "attribute_not_exists(PK)",
            },
          },
          activityPut(req.auth!, store, activityOf.weekPublished(weekStart, history, stamp), stamp),
        ],
      }),
    );
  } catch (caught) {
    // A shift added, changed or cleared between the read and this write moves updatedAt, so it lands here
    if (conditionFailedAt(caught, 0)) {
      res.status(409).json({ error: CHANGED_MESSAGE });
      return;
    }
    if (conditionFailedAt(caught, 1) || isTransactionClash(caught)) {
      res.status(409).json({ error: CLASH_MESSAGE });
      return;
    }
    throw caught;
  }

  // A transaction can't hand back the saved item. The week was not locked (the condition above), and
  // unlocking removes the lock fields, so this is exactly what was saved.
  res.json({ status: "published", updatedAt: stamp, published: copy, lockedAt: null, lockedByEmail: null });
});

// One publish as the browser sees it. agreements maps "date|staffId" to when that person agreed to the change.
function toPublishHistoryView(record: PublishHistoryRecord, agreements: Record<string, string>) {
  return {
    at: record.at,
    byEmail: record.byEmail,
    firstPublish: record.firstPublish === true,
    shiftCount: record.shiftCount ?? 0,
    changeCount: record.changeCount ?? 0,
    changes: record.changes ?? [],
    names: record.names ?? {},
    agreements,
  };
}

// The week's publishes, newest first, PUBLISH_HISTORY_PAGE_SIZE at a time. ?before=<at> gives the ones
// older than that publish. nextBefore is set when older ones exist. Owners and managers can read it.
rostersRouter.get("/:weekStart/history", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  const unknownKey = Object.keys(req.query).find((key) => key !== "before");
  if (unknownKey !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknownKey}` });
    return;
  }
  const rawBefore = req.query.before;
  let before: string | null = null;
  if (rawBefore !== undefined) {
    if (typeof rawBefore !== "string" || !ISO_STAMP_PATTERN.test(rawBefore) || Number.isNaN(Date.parse(rawBefore))) {
      res.status(400).json({ error: "before must be the time of a publish, like 2026-12-20T04:04:00.000Z" });
      return;
    }
    before = rawBefore;
  }

  const storePartition = `STORE#${readGatedStore(res).storeId}`;
  const prefix = publishHistoryPrefix(weekStart);
  const input: QueryCommandInput =
    before === null
      ? {
          TableName: rosterTableName,
          KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
          ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": prefix },
        }
      : {
          TableName: rosterTableName,
          // BETWEEN includes the cursor's own record, which is dropped below
          KeyConditionExpression: "PK = :storePartition AND SK BETWEEN :prefix AND :cursorKey",
          ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": prefix, ":cursorKey": `${prefix}${before}` },
        };

  // Newest first. One more than a page is read to know whether older ones exist.
  const wanted = PUBLISH_HISTORY_PAGE_SIZE + 1;
  const records: PublishHistoryRecord[] = [];
  let resumeKey: Record<string, unknown> | undefined;
  do {
    const page = await rosterDocClient.send(
      new QueryCommand({ ...input, ScanIndexForward: false, Limit: wanted + 1, ExclusiveStartKey: resumeKey }),
    );
    for (const item of (page.Items ?? []) as PublishHistoryRecord[]) {
      if (item.at !== before) records.push(item);
    }
    resumeKey = page.LastEvaluatedKey;
  } while (resumeKey && records.length < wanted);

  const entries = records.slice(0, PUBLISH_HISTORY_PAGE_SIZE);
  const hasOlder = records.length > PUBLISH_HISTORY_PAGE_SIZE;
  // Staff agreements to the changes on this page, so managers see who agreed to what
  const agreementsByPublish = new Map<string, Record<string, string>>();
  if (entries.some((entry) => (entry.changes ?? []).length > 0)) {
    const agreementRecords = await queryEvery<Pick<ChangeAgreementRecord, "staffId" | "publishAt" | "date" | "agreedAt">>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
      // Only who and when; "date" is a DynamoDB reserved word
      ProjectionExpression: "staffId, publishAt, #date, agreedAt",
      ExpressionAttributeNames: { "#date": "date" },
      ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": `AGREE#${weekStart}#` },
    });
    for (const agreement of agreementRecords) {
      const forPublish = agreementsByPublish.get(agreement.publishAt) ?? {};
      forPublish[`${agreement.date}|${agreement.staffId}`] = agreement.agreedAt;
      agreementsByPublish.set(agreement.publishAt, forPublish);
    }
  }
  res.json({
    entries: entries.map((entry) => toPublishHistoryView(entry, agreementsByPublish.get(entry.at) ?? {})),
    nextBefore: hasOlder ? entries[entries.length - 1]!.at : null,
  });
});

// Locks a published week so nothing in it can change. Refused while it has unpublished changes, so the
// locked week is always the one staff saw, and until the week is over, so a sick call or a replacement can
// still be recorded while it runs. Owners and managers can lock. Locking twice is fine. Body { today }.
rostersRouter.post("/:weekStart/lock", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    res.status(400).json({ error: "Send today's date as today" });
    return;
  }
  const unknownKey = Object.keys(body).find((key) => key !== "today");
  if (unknownKey !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknownKey}` });
    return;
  }
  const todayReading = readBrowserToday((body as { today?: unknown }).today);
  if ("error" in todayReading) {
    res.status(400).json({ error: todayReading.error });
    return;
  }

  const storePartition = `STORE#${readGatedStore(res).storeId}`;
  const { header, shifts } = await readWeek(storePartition, weekStart);
  if (!header || header.status === "draft") {
    res.status(409).json({ error: "Publish this week before locking it" });
    return;
  }
  if (header.status === "locked") {
    res.json(toWeekStatusView(header));
    return;
  }
  if (!canLockWeek(weekStart, todayReading.today)) {
    res.status(409).json({ error: `This week can be locked once it has ended, after ${addDays(weekStart, 6)}` });
    return;
  }
  const changes = publishedChanges(header.published?.shifts ?? [], shifts);
  if (changes.length > 0) {
    const count = changes.length === 1 ? "1 unpublished change" : `${changes.length} unpublished changes`;
    res.status(409).json({ error: `This week has ${count}. Publish them before locking it` });
    return;
  }

  const stamp = new Date().toISOString();
  try {
    await saveTogether([
      {
        Update: {
          TableName: rosterTableName,
          Key: { PK: storePartition, SK: rosterHeaderKey(weekStart) },
          UpdateExpression: "SET #rosterStatus = :locked, lockedAt = :stamp, lockedByEmail = :email, updatedAt = :stamp",
          // Only if nothing changed since the read above
          ConditionExpression: "updatedAt = :seen AND #rosterStatus = :published",
          ExpressionAttributeNames: STATUS_NAME,
          ExpressionAttributeValues: {
            ":locked": "locked",
            ":published": "published",
            ":stamp": stamp,
            ":email": req.auth!.email,
            ":seen": header.updatedAt,
          },
        },
      },
      activityPut(req.auth!, readGatedStore(res), activityOf.weekLocked(weekStart, stamp), stamp),
    ]);
    // The condition means nothing else changed, so this is what was saved
    res.json(toWeekStatusView({ ...header, status: "locked", lockedAt: stamp, lockedByEmail: req.auth!.email, updatedAt: stamp }));
  } catch (caught) {
    if (caught instanceof TransactionCanceledException) {
      res.status(409).json({ error: "This week changed while locking. Reload and try again" });
      return;
    }
    throw caught;
  }
});

// Unlocks a locked week, which puts it back to published. Owners, and managers the owner gave admin access. Unlocking a published week is fine.
rostersRouter.post("/:weekStart/unlock", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  if (!mayUnlockWeek(req.auth!)) {
    res.status(403).json({ error: UNLOCK_MESSAGE });
    return;
  }
  if (req.body !== undefined && !readBody(req, res, [])) return;
  const usesAdminAccess = req.auth!.role !== "owner";

  const storePartition = `STORE#${readGatedStore(res).storeId}`;
  const headerKey = { PK: storePartition, SK: rosterHeaderKey(weekStart) };
  const lookup = await rosterDocClient.send(new GetCommand({ TableName: rosterTableName, Key: headerKey, ConsistentRead: true }));
  const header = lookup.Item as RosterRecord | undefined;
  if (header?.status === "published") {
    res.json(toWeekStatusView(header));
    return;
  }
  if (header?.status !== "locked") {
    res.status(409).json({ error: "This week isn't locked" });
    return;
  }

  const stamp = new Date().toISOString();
  const items: TransactItem[] = [
    {
      Update: {
        TableName: rosterTableName,
        Key: headerKey,
        UpdateExpression: "SET #rosterStatus = :published, updatedAt = :stamp REMOVE lockedAt, lockedByEmail",
        ConditionExpression: "#rosterStatus = :locked",
        ExpressionAttributeNames: STATUS_NAME,
        ExpressionAttributeValues: { ":published": "published", ":locked": "locked", ":stamp": stamp },
      },
    },
    activityPut(req.auth!, readGatedStore(res), activityOf.weekUnlocked(weekStart, stamp), stamp, { own: false, usesAdminAccess }),
    ...(usesAdminAccess ? [adminAccessCheck(req.auth!)] : []),
  ];
  try {
    await saveTogether(items);
    const saved = await rosterDocClient.send(new GetCommand({ TableName: rosterTableName, Key: headerKey, ConsistentRead: true }));
    res.json(toWeekStatusView(saved.Item as RosterRecord | undefined));
  } catch (caught) {
    if (adminAccessGone(caught, items)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return;
    }
    // Someone else unlocked it at the same moment
    if (conditionFailedAt(caught, 0)) {
      const again = await rosterDocClient.send(new GetCommand({ TableName: rosterTableName, Key: headerKey, ConsistentRead: true }));
      res.json(toWeekStatusView(again.Item as RosterRecord | undefined));
      return;
    }
    throw caught;
  }
});

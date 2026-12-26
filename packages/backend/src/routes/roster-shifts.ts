import { Router, type Response } from "express";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { AuthenticatedContext, RosterShiftRecord, ShiftTemplateRecord, StaffRecord } from "@eebra/core/types";
import { isCalendarDate, isWithinWeek } from "@eebra/core/roster-week";
import { readAbsenceDraft, type AbsenceDraft, type ShiftAbsence } from "@eebra/core/shift-absence";
import { copiedBreaks, sameBreaks } from "@eebra/core/shift-breaks";
import { copiedArea, defaultArea, sameArea } from "@eebra/core/job-areas";
import { ONE_OFF_NAME, readShiftTimes, readStaffNote, type ShiftTimes } from "@eebra/core/one-off-shift";
import { activityOf, shiftWords } from "@eebra/core/activity";
import { ownShiftProblem } from "@eebra/core/manager-access";
import { ADMIN_GONE_REFUSAL, activityPut, adminAccessCheck, ownItemRuling, type TransactItem } from "../activity-log";
import { readGatedStore } from "../middleware/store-gate";
import { readShiftArea } from "../shift-area";
import {
  rosterDocClient,
  rosterTableName,
  ULID_PATTERN,
  rosterHeaderKey,
  rosterShiftKey,
  LOCKED_MESSAGE,
  SHIFT_CHANGED_MESSAGE,
  CLASH_MESSAGE,
  STATUS_NAME,
  NOT_LOCKED,
  headerTouch,
  conditionFailedAt,
  isTransactionClash,
  toShiftView,
  storeToday,
  textParam,
  checkWeekStart,
} from "./roster-store";

// One person's shift on one day: put, mark, change and clear.

export const rosterShiftsRouter = Router({ mergeParams: true });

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
export function coveredShiftCheck(storePartition: string, weekStart: string, date: string, coveredStaffId: string) {
  return {
    ConditionCheck: {
      TableName: rosterTableName,
      Key: { PK: storePartition, SK: rosterShiftKey(weekStart, date, coveredStaffId) },
      ConditionExpression: "attribute_exists(absence)",
    },
  };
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
  return shift ? shiftWords({ name: shift.templateName, startTime: shift.startTime, endTime: shift.endTime, area: shift.area }) + (shift.absence ? ", marked as away" : "") : null;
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
// neither, the same shift the covered person had that day. staffNote is optional, and so is areaId (left out, the shift gets
// the area of the saved or covered shift, or the person's only one). With coversStaffId the cell must be empty and the
// covered person's shift that day must be marked absent, both checked in the same transaction.
rosterShiftsRouter.put("/:weekStart/shifts/:date/:staffId", async (req, res) => {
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
  const unknownKey = Object.keys(fields).find((key) => !["templateId", "times", "staffNote", "areaId", "coversStaffId", "expectUpdatedAt"].includes(key));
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
  const pickedArea = readShiftArea(fields.areaId, store, res);
  if (pickedArea === false) return;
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
  let filling: Pick<RosterShiftRecord, "templateId" | "templateName" | "startTime" | "endTime" | "unpaidBreakMinutes" | "breaks" | "area">;
  if (times !== null) {
    filling = { templateId: null, templateName: ONE_OFF_NAME, ...times, area: defaultArea(store.areas, null, staffMember.areaIds) };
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
    filling = { ...template, templateName: template.name, area: defaultArea(store.areas, template.areaId, staffMember.areaIds) };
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
    ...copiedArea(pickedArea === undefined ? filling : { area: pickedArea }),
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
rosterShiftsRouter.patch("/:weekStart/shifts/:date/:staffId", async (req, res) => {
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

// Changes one person's shift on one day by hand: its times and breaks, its area, the note they see, or all of them. Body
// { updatedAt, times?: { startTime, endTime, breaks }, areaId?, staffNote? }. Staff see all of it, so unlike the ticks this moves the
// week's updatedAt and waits for "Publish changes". A shift with changed times or breaks keeps its name but no longer
// points at its saved shift, so nothing later puts the old times back. Everything else on the shift stays, except the
// "extra hours agreed" tick when the times or paid hours change: that was agreed for other hours.
rosterShiftsRouter.patch("/:weekStart/shifts/:date/:staffId/details", async (req, res) => {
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
  const unknownKey = Object.keys(fields).find((key) => key !== "updatedAt" && key !== "times" && key !== "areaId" && key !== "staffNote");
  if (unknownKey !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknownKey}` });
    return;
  }
  const seenStamp = fields.updatedAt;
  if (typeof seenStamp !== "string" || !STAMP_PATTERN.test(seenStamp)) {
    res.status(400).json({ error: "updatedAt must be the shift's updatedAt" });
    return;
  }
  if (fields.times === undefined && fields.staffNote === undefined && fields.areaId === undefined) {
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
  const pickedArea = readShiftArea(fields.areaId, store, res);
  if (pickedArea === false) return;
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
  if (pickedArea === null) delete after.area;
  else if (pickedArea !== undefined) after.area = copiedArea({ area: pickedArea }).area;
  // Nothing different, so nothing to publish and no line in the history
  if (after.breaks === shift.breaks && after.staffNote === shift.staffNote && sameArea(after, shift)) {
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

rosterShiftsRouter.delete("/:weekStart/shifts/:date/:staffId", async (req, res) => {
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

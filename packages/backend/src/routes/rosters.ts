import { Router, type Response } from "express";
import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  DeleteCommand,
  TransactWriteCommand,
  UpdateCommand,
  type QueryCommandInput,
} from "@aws-sdk/lib-dynamodb";
import type {
  RosterRecord,
  RosterShiftRecord,
  ShiftTemplateRecord,
  StaffRecord,
} from "@eebra/core/types";
import { measureShift } from "@eebra/core/shift-math";
import { WEEKDAY_NAMES, addDays, isCalendarDate, isWithinWeek, isoWeekday, weekDates } from "@eebra/core/roster-week";
import { fillCellKey, planStandingFill, type SkippedShift } from "@eebra/core/standing-shifts";
import { requireStoreAccess, readGatedStore } from "../middleware/store-gate";
import { readBrowserToday } from "../browser-today";

const rosterDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const rosterTableName = process.env.EEBRA_TABLE_NAME!;

const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
// Stores created before the setting existed read as Monday
const DEFAULT_WEEK_START_DAY = 1;

function rosterHeaderKey(weekStart: string): string {
  return `ROSTER#${weekStart}`;
}

function rosterShiftKey(weekStart: string, date: string, staffId: string): string {
  return `ROSTER#${weekStart}#SHIFT#${date}#${staffId}`;
}

// Creates the week header on the first shift of a week, and after that only moves its updatedAt
function headerTouch(storePartition: string, weekStart: string, orgId: string, storeId: string, stamp: string) {
  return {
    TableName: rosterTableName,
    Key: { PK: storePartition, SK: rosterHeaderKey(weekStart) },
    UpdateExpression:
      "SET #rosterStatus = if_not_exists(#rosterStatus, :draft), orgId = if_not_exists(orgId, :orgId), " +
      "storeId = if_not_exists(storeId, :storeId), weekStart = if_not_exists(weekStart, :weekStart), " +
      "createdAt = if_not_exists(createdAt, :stamp), updatedAt = :stamp",
    // "status" is a DynamoDB reserved word, so it needs an alias
    ExpressionAttributeNames: { "#rosterStatus": "status" },
    ExpressionAttributeValues: {
      ":draft": "draft",
      ":orgId": orgId,
      ":storeId": storeId,
      ":weekStart": weekStart,
      ":stamp": stamp,
    },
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
    // Calculated from the copied times, never stored
    paidMinutes: span.paidMinutes,
    crossesMidnight: span.crossesMidnight,
    period: span.period,
    updatedAt: record.updatedAt,
  };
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

// Shifts from the day before the week that run past midnight, so they count toward cover on the first morning.
// That day belongs to the previous week. The week start day is locked once rosters exist, so it began 7 days earlier.
async function loadPreviousOvernight(storeId: string, weekStart: string) {
  const dayBefore = addDays(weekStart, -1);
  const found = await rosterDocClient.send(
    new QueryCommand({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :dayPrefix)",
      ExpressionAttributeValues: {
        ":storePartition": `STORE#${storeId}`,
        ":dayPrefix": rosterShiftKey(addDays(weekStart, -7), dayBefore, ""),
      },
    }),
  );
  const records = (found.Items ?? []) as RosterShiftRecord[];
  return records.map(toShiftView).filter((shift) => shift.crossesMidnight);
}

export const rostersRouter = Router({ mergeParams: true });
rostersRouter.use(requireStoreAccess);

rostersRouter.get("/:weekStart", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;

  const store = readGatedStore(res);
  const headerKey = rosterHeaderKey(weekStart);
  const items: Array<RosterRecord | RosterShiftRecord> = [];
  let resumeKey: Record<string, unknown> | undefined;

  // One page holds thousands of shifts, but follow the pages anyway so nothing is ever dropped
  do {
    const page = await rosterDocClient.send(
      new QueryCommand({
        TableName: rosterTableName,
        KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :weekPrefix)",
        ExpressionAttributeValues: {
          ":storePartition": `STORE#${store.storeId}`,
          ":weekPrefix": headerKey,
        },
        ExclusiveStartKey: resumeKey,
      }),
    );
    items.push(...((page.Items ?? []) as Array<RosterRecord | RosterShiftRecord>));
    resumeKey = page.LastEvaluatedKey;
  } while (resumeKey);

  const header = items.find((item): item is RosterRecord => item.SK === headerKey);
  const shifts = items.filter((item): item is RosterShiftRecord => item.SK !== headerKey);

  res.json({
    weekStart,
    weekStartDay: store.weekStartDay ?? DEFAULT_WEEK_START_DAY,
    days: weekDates(weekStart),
    // Null until the first shift is assigned in this week
    status: header?.status ?? null,
    shifts: shifts.map(toShiftView),
    // Kept apart from shifts so they never count toward this week's hours
    previousOvernight: await loadPreviousOvernight(store.storeId, weekStart),
  });
});

rostersRouter.put("/:weekStart/shifts/:date/:staffId", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  const shiftPath = checkShiftPath(req.params.date, req.params.staffId, weekStart, res);
  if (!shiftPath) return;

  const body: unknown = req.body;
  const templateId =
    typeof body === "object" && body !== null ? (body as Record<string, unknown>).templateId : undefined;
  if (typeof templateId !== "string" || !ULID_PATTERN.test(templateId)) {
    res.status(400).json({ error: "A valid template id is required" });
    return;
  }

  const store = readGatedStore(res);
  const storePartition = `STORE#${store.storeId}`;
  const [staffLookup, templateLookup] = await Promise.all([
    rosterDocClient.send(
      new GetCommand({ TableName: rosterTableName, Key: { PK: storePartition, SK: `STAFF#${shiftPath.staffId}` } }),
    ),
    rosterDocClient.send(
      new GetCommand({ TableName: rosterTableName, Key: { PK: storePartition, SK: `TEMPLATE#${templateId}` } }),
    ),
  ]);
  const staffMember = staffLookup.Item as StaffRecord | undefined;
  if (!staffMember) {
    res.status(404).json({ error: "Staff member not found in this store" });
    return;
  }
  const template = templateLookup.Item as ShiftTemplateRecord | undefined;
  if (!template) {
    res.status(404).json({ error: "Shift template not found in this store" });
    return;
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
    templateId: template.templateId,
    templateName: template.name,
    startTime: template.startTime,
    endTime: template.endTime,
    unpaidBreakMinutes: template.unpaidBreakMinutes,
    createdAt: stamp,
    updatedAt: stamp,
  };

  // A Put on the shift replaces whatever the cell held before
  await rosterDocClient.send(
    new TransactWriteCommand({
      TransactItems: [
        { Update: headerTouch(storePartition, weekStart, req.auth!.orgId, store.storeId, stamp) },
        { Put: { TableName: rosterTableName, Item: shiftRecord } },
      ],
    }),
  );

  res.json(toShiftView(shiftRecord));
});

rostersRouter.delete("/:weekStart/shifts/:date/:staffId", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  const shiftPath = checkShiftPath(req.params.date, req.params.staffId, weekStart, res);
  if (!shiftPath) return;

  // Clearing an empty cell is not an error, so the grid can retry safely
  await rosterDocClient.send(
    new DeleteCommand({
      TableName: rosterTableName,
      Key: {
        PK: `STORE#${readGatedStore(res).storeId}`,
        SK: rosterShiftKey(weekStart, shiftPath.date, shiftPath.staffId),
      },
    }),
  );
  res.status(204).end();
});

// Copies each person's standing shifts into the week's empty cells. Shifts already there are never replaced,
// and closed days, past days and deleted templates are skipped. Returns what was added and what was skipped.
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

  const store = readGatedStore(res);
  const storePartition = `STORE#${store.storeId}`;
  const [staffItems, templateItems, weekShifts] = await Promise.all([
    queryEvery<StaffRecord>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": "STAFF#" },
    }),
    queryEvery<ShiftTemplateRecord>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": "TEMPLATE#" },
    }),
    queryEvery<RosterShiftRecord>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": `${rosterHeaderKey(weekStart)}#SHIFT#` },
    }),
  ]);

  const templates = new Map(templateItems.map((template) => [template.templateId, template]));
  const plan = planStandingFill({
    days: weekDates(weekStart),
    today: todayReading.today,
    openingHours: store.openingHours ?? null,
    staff: staffItems.map((member) => ({ staffId: member.staffId, standingShifts: member.standingShifts })),
    templateIds: new Set(templates.keys()),
    filledCells: new Set(weekShifts.map((shift) => fillCellKey(shift.date, shift.staffId))),
  });

  const skipped: SkippedShift[] = [...plan.skipped];
  const added: RosterShiftRecord[] = [];
  if (plan.add.length > 0) {
    const stamp = new Date().toISOString();
    await rosterDocClient.send(
      new UpdateCommand(headerTouch(storePartition, weekStart, req.auth!.orgId, store.storeId, stamp)),
    );

    // A few writes at a time. Each only lands if the cell is still empty, so a shift assigned meanwhile is kept.
    for (let start = 0; start < plan.add.length; start += FILL_WRITE_BATCH) {
      const batch = plan.add.slice(start, start + FILL_WRITE_BATCH);
      await Promise.all(
        batch.map(async (planned) => {
          const template = templates.get(planned.templateId)!;
          const shiftRecord: RosterShiftRecord = {
            PK: storePartition,
            SK: rosterShiftKey(weekStart, planned.date, planned.staffId),
            orgId: req.auth!.orgId,
            storeId: store.storeId,
            weekStart,
            date: planned.date,
            staffId: planned.staffId,
            templateId: template.templateId,
            templateName: template.name,
            startTime: template.startTime,
            endTime: template.endTime,
            unpaidBreakMinutes: template.unpaidBreakMinutes,
            createdAt: stamp,
            updatedAt: stamp,
          };
          try {
            await rosterDocClient.send(
              new PutCommand({
                TableName: rosterTableName,
                Item: shiftRecord,
                ConditionExpression: "attribute_not_exists(PK)",
              }),
            );
            added.push(shiftRecord);
          } catch (caught) {
            if (caught instanceof ConditionalCheckFailedException) {
              skipped.push({ ...planned, reason: "filled" });
              return;
            }
            throw caught;
          }
        }),
      );
    }
  }

  res.json({ added: added.map(toShiftView), skipped });
});

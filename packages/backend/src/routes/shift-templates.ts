import { Router } from "express";
import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import { unknownKey } from "../route-helpers";
import { STORE_TEMPLATE_CEILING } from "@eebra/core/constants";
import type { ShiftTemplateRecord } from "@eebra/core/types";
import { isClockTime, measureShift } from "@eebra/core/shift-math";
import { breaksProblem, readPlannedBreaks, unpaidMinutesOf, type PlannedBreak } from "@eebra/core/shift-breaks";
import { readAreaId, type JobArea } from "@eebra/core/job-areas";
import { activityOf } from "@eebra/core/activity";
import { activityPut, saveTogether } from "../activity-log";
import { requireStoreAccess, readGatedStore, readGatedStoreId } from "../middleware/store-gate";
import { holdsAtLeast, queryAllPages } from "../query-pages";

const templateDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const templateTableName = process.env.EEBRA_TABLE_NAME!;

const TEMPLATE_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const NAME_CEILING = 60;
const BREAK_MINUTES_CEILING = 120;

interface ParsedTemplateFields {
  name?: string;
  startTime?: string;
  endTime?: string;
  unpaidBreakMinutes?: number;
  breaks?: PlannedBreak[];
  areaId?: string | null;
}

type ParseOutcome = { ok: true; fields: ParsedTemplateFields } | { ok: false; message: string };

function fail(message: string): ParseOutcome {
  return { ok: false, message };
}

// The area as it is on the store now, null for none or one taken off the list since
function areaOf(store: { areas?: JobArea[] }, areaId: string | null | undefined): JobArea | null {
  return store.areas?.find((area) => area.areaId === areaId) ?? null;
}

function toTemplateView(record: ShiftTemplateRecord, store: { areas?: JobArea[] }) {
  const span = measureShift(record.startTime, record.endTime, record.unpaidBreakMinutes);
  return {
    templateId: record.templateId,
    storeId: record.storeId,
    name: record.name,
    startTime: record.startTime,
    endTime: record.endTime,
    unpaidBreakMinutes: record.unpaidBreakMinutes,
    // Null on a shift saved before breaks had kinds and times: only its total is known
    breaks: record.breaks ?? null,
    areaId: areaOf(store, record.areaId)?.areaId ?? null,
    // Calculated from the times, never stored, so they cannot go stale
    period: span.period,
    paidMinutes: span.paidMinutes,
    crossesMidnight: span.crossesMidnight,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function describeShiftProblem(startTime: string, endTime: string, unpaidBreakMinutes: number, breaks: PlannedBreak[] | undefined): string | null {
  if (startTime === endTime) {
    return "Start and end times must be different";
  }
  const span = measureShift(startTime, endTime, unpaidBreakMinutes);
  if (unpaidBreakMinutes >= span.grossMinutes) {
    return "The unpaid break must be shorter than the shift";
  }
  return breaks ? breaksProblem(startTime, endTime, breaks) : null;
}

function readTemplateFields(rawBody: unknown): ParseOutcome {
  if (typeof rawBody !== "object" || rawBody === null) {
    return fail("Request body must be a JSON object");
  }
  const body = rawBody as Record<string, unknown>;
  const extra = unknownKey(body, ["name", "startTime", "endTime", "unpaidBreakMinutes", "breaks", "areaId"]);
  if (extra !== null) return fail(`Unknown field: ${extra}`);
  const fields: ParsedTemplateFields = {};

  if ("name" in body) {
    if (typeof body.name !== "string") return fail("Name must be text");
    const trimmedName = body.name.trim();
    if (trimmedName.length === 0 || trimmedName.length > NAME_CEILING) {
      return fail(`Name must be 1 to ${NAME_CEILING} characters`);
    }
    fields.name = trimmedName;
  }

  if ("startTime" in body) {
    if (typeof body.startTime !== "string" || !isClockTime(body.startTime)) {
      return fail("Start time must look like 06:00 on a 24 hour clock");
    }
    fields.startTime = body.startTime;
  }

  if ("endTime" in body) {
    if (typeof body.endTime !== "string" || !isClockTime(body.endTime)) {
      return fail("End time must look like 14:00 on a 24 hour clock");
    }
    fields.endTime = body.endTime;
  }

  if ("unpaidBreakMinutes" in body) {
    const rawBreak = body.unpaidBreakMinutes;
    if (
      typeof rawBreak !== "number" ||
      !Number.isInteger(rawBreak) ||
      rawBreak < 0 ||
      rawBreak > BREAK_MINUTES_CEILING
    ) {
      return fail(`Unpaid break must be a whole number of minutes from 0 to ${BREAK_MINUTES_CEILING}`);
    }
    fields.unpaidBreakMinutes = rawBreak;
  }

  // Each break with its kind, length and time. The unpaid total always follows from them.
  if ("breaks" in body) {
    if ("unpaidBreakMinutes" in body) return fail("Send breaks or unpaidBreakMinutes, not both");
    const reading = readPlannedBreaks(body.breaks);
    if (!reading.ok) return fail(reading.message);
    fields.breaks = reading.breaks;
    fields.unpaidBreakMinutes = unpaidMinutesOf(reading.breaks);
  }

  if ("areaId" in body) {
    const reading = readAreaId(body.areaId);
    if (!reading.ok) return fail(reading.message);
    fields.areaId = reading.areaId;
  }

  return { ok: true, fields };
}

const AREA_GONE_MESSAGE = "That area is not in this store any more. Reload and try again";

export const shiftTemplatesRouter = Router({ mergeParams: true });
shiftTemplatesRouter.use(requireStoreAccess);

shiftTemplatesRouter.get("/", async (_req, res) => {
  const records = await queryAllPages<ShiftTemplateRecord>(templateDocClient, {
    TableName: templateTableName,
    KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :templatePrefix)",
    ExpressionAttributeValues: {
      ":storePartition": `STORE#${readGatedStoreId(res)}`,
      ":templatePrefix": "TEMPLATE#",
    },
  });
  records.sort((left, right) => left.startTime.localeCompare(right.startTime) || left.name.localeCompare(right.name));
  res.json({ templates: records.map((record) => toTemplateView(record, readGatedStore(res))) });
});

shiftTemplatesRouter.post("/", async (req, res) => {
  const outcome = readTemplateFields(req.body);
  if (!outcome.ok) {
    res.status(400).json({ error: outcome.message });
    return;
  }
  const { name, startTime, endTime } = outcome.fields;
  if (name === undefined || startTime === undefined || endTime === undefined) {
    res.status(400).json({ error: "Name, start time and end time are required" });
    return;
  }
  const unpaidBreakMinutes = outcome.fields.unpaidBreakMinutes ?? 0;

  const shiftProblem = describeShiftProblem(startTime, endTime, unpaidBreakMinutes, outcome.fields.breaks);
  if (shiftProblem) {
    res.status(400).json({ error: shiftProblem });
    return;
  }

  const areaId = outcome.fields.areaId ?? null;
  if (areaId !== null && !areaOf(readGatedStore(res), areaId)) {
    res.status(400).json({ error: AREA_GONE_MESSAGE });
    return;
  }

  const storeId = readGatedStoreId(res);
  if (await holdsAtLeast(templateDocClient, templateTableName, `STORE#${storeId}`, "TEMPLATE#", STORE_TEMPLATE_CEILING)) {
    res.status(409).json({ error: `A store can have up to ${STORE_TEMPLATE_CEILING} saved shifts. Delete some you no longer use first` });
    return;
  }
  const templateId = ulid();
  const stamp = new Date().toISOString();
  const freshRecord: ShiftTemplateRecord = {
    PK: `STORE#${storeId}`,
    SK: `TEMPLATE#${templateId}`,
    orgId: req.auth!.orgId,
    storeId,
    templateId,
    name,
    startTime,
    endTime,
    unpaidBreakMinutes,
    ...(outcome.fields.breaks ? { breaks: outcome.fields.breaks } : {}),
    ...(areaId === null ? {} : { areaId }),
    createdAt: stamp,
    updatedAt: stamp,
  };

  await saveTogether([
    { Put: { TableName: templateTableName, Item: freshRecord, ConditionExpression: "attribute_not_exists(PK)" } },
    activityPut(req.auth!, readGatedStore(res), activityOf.templateAdded({ ...freshRecord, area: areaOf(readGatedStore(res), areaId) }), stamp),
  ]);
  res.status(201).json(toTemplateView(freshRecord, readGatedStore(res)));
});

shiftTemplatesRouter.patch("/:templateId", async (req, res) => {
  const templateId = req.params.templateId;
  if (!templateId || !TEMPLATE_ID_PATTERN.test(templateId)) {
    res.status(400).json({ error: "Invalid template id" });
    return;
  }

  const outcome = readTemplateFields(req.body);
  if (!outcome.ok) {
    res.status(400).json({ error: outcome.message });
    return;
  }
  if (Object.keys(outcome.fields).length === 0) {
    res.status(400).json({ error: "Nothing to update" });
    return;
  }

  const store = readGatedStore(res);
  if (outcome.fields.areaId && !areaOf(store, outcome.fields.areaId)) {
    res.status(400).json({ error: AREA_GONE_MESSAGE });
    return;
  }
  const storeKey = `STORE#${store.storeId}`;
  const itemKey = { PK: storeKey, SK: `TEMPLATE#${templateId}` };

  // A change to any timing field must be checked against the stored values for the other two, and only
  // written if nobody changed the template since it was read, so two quick edits can't combine into a
  // break longer than the shift
  const { startTime, endTime, unpaidBreakMinutes } = outcome.fields;
  let savedStamp: string | null = null;
  const existing = await templateDocClient.send(new GetCommand({ TableName: templateTableName, Key: itemKey, ConsistentRead: true }));
  if (!existing.Item) {
    res.status(404).json({ error: "Shift template not found" });
    return;
  }
  const current = existing.Item as ShiftTemplateRecord;
  // A page from before breaks had times sends only the total. The same total keeps the breaks, another one replaces them.
  const dropsBreaks = outcome.fields.breaks === undefined && unpaidBreakMinutes !== undefined && unpaidBreakMinutes !== current.unpaidBreakMinutes;
  const breaks = dropsBreaks ? undefined : (outcome.fields.breaks ?? current.breaks);
  if (startTime !== undefined || endTime !== undefined || unpaidBreakMinutes !== undefined) {
    const shiftProblem = describeShiftProblem(
      startTime ?? current.startTime,
      endTime ?? current.endTime,
      unpaidBreakMinutes ?? current.unpaidBreakMinutes,
      breaks,
    );
    if (shiftProblem) {
      res.status(400).json({ error: shiftProblem });
      return;
    }
    savedStamp = current.updatedAt;
  }

  const setClauses = ["updatedAt = :editStamp"];
  const aliasMap: Record<string, string> = {};
  const editStamp = new Date().toISOString();
  const valueMap: Record<string, unknown> = { ":editStamp": editStamp };
  if (savedStamp !== null) valueMap[":savedStamp"] = savedStamp;

  Object.entries(outcome.fields).forEach(([fieldName, fieldValue], position) => {
    if (fieldValue === undefined) return;
    setClauses.push(`#field${position} = :value${position}`);
    aliasMap[`#field${position}`] = fieldName;
    valueMap[`:value${position}`] = fieldValue;
  });

  const after = {
    name: outcome.fields.name ?? current.name,
    startTime: startTime ?? current.startTime,
    endTime: endTime ?? current.endTime,
    unpaidBreakMinutes: unpaidBreakMinutes ?? current.unpaidBreakMinutes,
    ...(breaks ? { breaks } : {}),
  };
  const event = activityOf.templateEdited(
    { ...current, area: areaOf(store, current.areaId) },
    { ...after, area: areaOf(store, outcome.fields.areaId === undefined ? current.areaId : outcome.fields.areaId) },
  );
  try {
    await saveTogether([
      {
        Update: {
          TableName: templateTableName,
          Key: itemKey,
          UpdateExpression: `SET ${setClauses.join(", ")}${dropsBreaks ? " REMOVE breaks" : ""}`,
          ExpressionAttributeNames: aliasMap,
          ExpressionAttributeValues: valueMap,
          ConditionExpression: savedStamp === null ? "attribute_exists(PK)" : "attribute_exists(PK) AND updatedAt = :savedStamp",
        },
      },
      // Saving the form with nothing different is not worth a line in the history
      ...(event ? [activityPut(req.auth!, readGatedStore(res), event, editStamp)] : []),
    ]);
    const saved = await templateDocClient.send(new GetCommand({ TableName: templateTableName, Key: itemKey, ConsistentRead: true }));
    res.json(toTemplateView((saved.Item as ShiftTemplateRecord | undefined) ?? { ...current, ...after, breaks, updatedAt: editStamp }, store));
  } catch (caught) {
    if (caught instanceof TransactionCanceledException) {
      // Having just read the template, a failed check means it was changed or deleted meanwhile
      if (savedStamp !== null || caught.CancellationReasons?.[0]?.Code !== "ConditionalCheckFailed") {
        res.status(409).json({ error: "This shift was just changed somewhere else. Reload and try again" });
        return;
      }
      res.status(404).json({ error: "Shift template not found" });
      return;
    }
    throw caught;
  }
});

shiftTemplatesRouter.delete("/:templateId", async (req, res) => {
  const templateId = req.params.templateId;
  if (!templateId || !TEMPLATE_ID_PATTERN.test(templateId)) {
    res.status(400).json({ error: "Invalid template id" });
    return;
  }

  const itemKey = { PK: `STORE#${readGatedStoreId(res)}`, SK: `TEMPLATE#${templateId}` };
  const existing = await templateDocClient.send(new GetCommand({ TableName: templateTableName, Key: itemKey, ConsistentRead: true }));
  if (!existing.Item) {
    res.status(404).json({ error: "Shift template not found" });
    return;
  }
  try {
    await saveTogether([
      { Delete: { TableName: templateTableName, Key: itemKey, ConditionExpression: "attribute_exists(PK)" } },
      activityPut(req.auth!, readGatedStore(res), activityOf.templateDeleted(existing.Item as ShiftTemplateRecord), new Date().toISOString()),
    ]);
    res.status(204).end();
  } catch (caught) {
    if (caught instanceof TransactionCanceledException) {
      if (caught.CancellationReasons?.[0]?.Code !== "ConditionalCheckFailed") {
        res.status(409).json({ error: "This shift was just changed somewhere else. Reload and try again" });
        return;
      }
      res.status(404).json({ error: "Shift template not found" });
      return;
    }
    throw caught;
  }
});
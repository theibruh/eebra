import { Router, type Request, type Response, type NextFunction } from "express";
import { DynamoDBClient, ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
} from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import type { StoreRecord } from "@eebra/core/types";

const storeDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const storeTableName = process.env.EEBRA_TABLE_NAME!;

const NAME_CEILING = 80;
const ADDRESS_CEILING = 200;
const STORE_ID_SHAPE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const FIRST_WEEK_DAY = 1;
const LAST_WEEK_DAY = 7;
// Monday, so stores created before the setting existed keep behaving the same
const DEFAULT_WEEK_START_DAY = 1;

interface ParsedStoreFields {
  name?: string;
  address?: string | null;
  weekStartDay?: number;
}

type ParseOutcome =
  | { ok: true; fields: ParsedStoreFields }
  | { ok: false; message: string };

function toStoreView(record: StoreRecord) {
  return {
    storeId: record.storeId,
    name: record.name,
    address: record.address,
    weekStartDay: record.weekStartDay ?? DEFAULT_WEEK_START_DAY,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function readStoreFields(rawBody: unknown): ParseOutcome {
  if (typeof rawBody !== "object" || rawBody === null) {
    return { ok: false, message: "Request body must be a JSON object" };
  }
  const body = rawBody as Record<string, unknown>;
  const fields: ParsedStoreFields = {};

  if ("name" in body) {
    if (typeof body.name !== "string") {
      return { ok: false, message: "Name must be text" };
    }
    const trimmedName = body.name.trim();
    if (trimmedName.length === 0 || trimmedName.length > NAME_CEILING) {
      return { ok: false, message: `Name must be 1 to ${NAME_CEILING} characters` };
    }
    fields.name = trimmedName;
  }

  if ("address" in body) {
    if (body.address === null) {
      fields.address = null;
    } else if (typeof body.address === "string") {
      const trimmedAddress = body.address.trim();
      if (trimmedAddress.length > ADDRESS_CEILING) {
        return { ok: false, message: `Address must be at most ${ADDRESS_CEILING} characters` };
      }
      fields.address = trimmedAddress.length === 0 ? null : trimmedAddress;
    } else {
      return { ok: false, message: "Address must be text or null" };
    }
  }

  if ("weekStartDay" in body) {
    const rawDay = body.weekStartDay;
    if (
      typeof rawDay !== "number" ||
      !Number.isInteger(rawDay) ||
      rawDay < FIRST_WEEK_DAY ||
      rawDay > LAST_WEEK_DAY
    ) {
      return {
        ok: false,
        message: `Week start must be a whole number from ${FIRST_WEEK_DAY} (Monday) to ${LAST_WEEK_DAY} (Sunday)`,
      };
    }
    fields.weekStartDay = rawDay;
  }

  return { ok: true, fields };
}

function ownersOnly(req: Request, res: Response, next: NextFunction): void {
  if (req.auth?.role !== "owner") {
    res.status(403).json({ error: "Only owners can manage stores" });
    return;
  }
  next();
}

export const storesRouter = Router();
storesRouter.use(ownersOnly);

// Stores are few per org, so one Query page is enough for now
storesRouter.get("/", async (req, res) => {
  const orgPartition = `ORG#${req.auth!.orgId}`;
  const found = await storeDocClient.send(
    new QueryCommand({
      TableName: storeTableName,
      KeyConditionExpression: "PK = :orgPartition AND begins_with(SK, :storePrefix)",
      ExpressionAttributeValues: {
        ":orgPartition": orgPartition,
        ":storePrefix": "STORE#",
      },
    }),
  );
  const records = (found.Items ?? []) as StoreRecord[];
  res.json({ stores: records.map(toStoreView) });
});

storesRouter.post("/", async (req, res) => {
  const outcome = readStoreFields(req.body);
  if (!outcome.ok) {
    res.status(400).json({ error: outcome.message });
    return;
  }
  if (outcome.fields.name === undefined) {
    res.status(400).json({ error: "Name is required" });
    return;
  }

  const orgId = req.auth!.orgId;
  const storeId = ulid();
  const stamp = new Date().toISOString();
  const freshRecord: StoreRecord = {
    PK: `ORG#${orgId}`,
    SK: `STORE#${storeId}`,
    orgId,
    storeId,
    name: outcome.fields.name,
    address: outcome.fields.address ?? null,
    weekStartDay: outcome.fields.weekStartDay ?? DEFAULT_WEEK_START_DAY,
    createdAt: stamp,
    updatedAt: stamp,
  };

  await storeDocClient.send(
    new PutCommand({
      TableName: storeTableName,
      Item: freshRecord,
      ConditionExpression: "attribute_not_exists(PK)",
    }),
  );
  res.status(201).json(toStoreView(freshRecord));
});

storesRouter.patch("/:id", async (req, res) => {
  const storeId = req.params.id;
  if (!storeId || !STORE_ID_SHAPE.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }

  const outcome = readStoreFields(req.body);
  if (!outcome.ok) {
    res.status(400).json({ error: outcome.message });
    return;
  }
  const { name, address, weekStartDay } = outcome.fields;
  if (name === undefined && address === undefined && weekStartDay === undefined) {
    res.status(400).json({ error: "Nothing to update" });
    return;
  }

  const storeKey = { PK: `ORG#${req.auth!.orgId}`, SK: `STORE#${storeId}` };

  // Saved rosters are keyed by their week start date, so the week start day is fixed once any exist.
  // The edit form always sends the field, so only a real change is refused.
  if (weekStartDay !== undefined) {
    const rosterProbe = await storeDocClient.send(
      new QueryCommand({
        TableName: storeTableName,
        KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :rosterPrefix)",
        ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":rosterPrefix": "ROSTER#" },
        Limit: 1,
      }),
    );
    if ((rosterProbe.Items?.length ?? 0) > 0) {
      const current = await storeDocClient.send(new GetCommand({ TableName: storeTableName, Key: storeKey }));
      if (!current.Item) {
        res.status(404).json({ error: "Store not found" });
        return;
      }
      const currentDay = (current.Item as StoreRecord).weekStartDay ?? DEFAULT_WEEK_START_DAY;
      if (weekStartDay !== currentDay) {
        res.status(409).json({ error: "This store already has rosters, so its week start day can't change" });
        return;
      }
    }
  }

  const setClauses = ["updatedAt = :editStamp"];
  const aliasMap: Record<string, string> = {};
  const valueMap: Record<string, unknown> = { ":editStamp": new Date().toISOString() };

  // "name" is a DynamoDB reserved word, so it needs an alias
  if (name !== undefined) {
    setClauses.push("#storeName = :storeName");
    aliasMap["#storeName"] = "name";
    valueMap[":storeName"] = name;
  }
  if (address !== undefined) {
    setClauses.push("address = :storeAddress");
    valueMap[":storeAddress"] = address;
  }
  if (weekStartDay !== undefined) {
    setClauses.push("weekStartDay = :storeWeekStart");
    valueMap[":storeWeekStart"] = weekStartDay;
  }

  try {
    const changed = await storeDocClient.send(
      new UpdateCommand({
        TableName: storeTableName,
        Key: storeKey,
        UpdateExpression: `SET ${setClauses.join(", ")}`,
        ExpressionAttributeNames: Object.keys(aliasMap).length > 0 ? aliasMap : undefined,
        ExpressionAttributeValues: valueMap,
        ConditionExpression: "attribute_exists(PK)",
        ReturnValues: "ALL_NEW",
      }),
    );
    res.json(toStoreView(changed.Attributes as StoreRecord));
  } catch (caught) {
    if (caught instanceof ConditionalCheckFailedException) {
      res.status(404).json({ error: "Store not found" });
      return;
    }
    throw caught;
  }
});

storesRouter.delete("/:id", async (req, res) => {
  const storeId = req.params.id;
  if (!storeId || !STORE_ID_SHAPE.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }

  // Anything stored under STORE#<id> (staff, shifts, and later rosters) blocks the delete
  const childProbe = await storeDocClient.send(
    new QueryCommand({
      TableName: storeTableName,
      KeyConditionExpression: "PK = :storePartition",
      ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}` },
      Limit: 1,
    }),
  );
  if ((childProbe.Items?.length ?? 0) > 0) {
    res.status(409).json({ error: "This store still has staff, shifts or roster data. Remove that first." });
    return;
  }

  try {
    await storeDocClient.send(
      new DeleteCommand({
        TableName: storeTableName,
        Key: { PK: `ORG#${req.auth!.orgId}`, SK: `STORE#${storeId}` },
        ConditionExpression: "attribute_exists(PK)",
      }),
    );
    res.status(204).end();
  } catch (caught) {
    if (caught instanceof ConditionalCheckFailedException) {
      res.status(404).json({ error: "Store not found" });
      return;
    }
    throw caught;
  }
});
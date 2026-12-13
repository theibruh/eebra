import type { Request, Response, NextFunction } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import type { StoreRecord } from "@eebra/core/types";

const gateDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const gateTableName = process.env.EEBRA_TABLE_NAME!;

const STORE_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

// Runs before store scoped routes: role check, manager store scope, then proof the store is in the caller's org
export async function requireStoreAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
  const caller = req.auth!;
  if (caller.role !== "owner" && caller.role !== "manager") {
    res.status(403).json({ error: "Only owners and managers can manage this" });
    return;
  }

  // Plain Request types a param as string or string[], so keep only a real string
  const rawStoreId = req.params.storeId;
  const storeId = typeof rawStoreId === "string" ? rawStoreId : undefined;
  if (!storeId || !STORE_ID_PATTERN.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }

  if (caller.role === "manager" && !caller.storeIds.includes(storeId)) {
    res.status(403).json({ error: "You do not manage this store" });
    return;
  }

  const storeLookup = await gateDocClient.send(
    new GetCommand({
      TableName: gateTableName,
      Key: { PK: `ORG#${caller.orgId}`, SK: `STORE#${storeId}` },
    }),
  );
  if (!storeLookup.Item) {
    res.status(404).json({ error: "Store not found" });
    return;
  }

  res.locals.storeId = storeId;
  res.locals.store = storeLookup.Item as StoreRecord;
  next();
}

// Only call this after requireStoreAccess has run on the route
export function readGatedStoreId(res: Response): string {
  return res.locals.storeId as string;
}

// The store item the gate already read, so routes need no second read. Only call after requireStoreAccess.
export function readGatedStore(res: Response): StoreRecord {
  return res.locals.store as StoreRecord;
}
import { Router, type Request, type Response } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import {
  CLOCK_RECORD_WAIT_DAYS,
  daysToWait,
  deletableFrom,
  isRemovedStore,
  settleSecondsLeft,
  storeNameMatches,
} from "@eebra/core/store-removal";
import type { AuthenticatedContext, StoreRecord } from "@eebra/core/types";
import { activityOf } from "@eebra/core/activity";
import { activityPut, saveTogether } from "../activity-log";
import { listStoresEvenRemoved, readStoreEvenRemoved } from "../live-stores";
import { describeError } from "../safe-log";
import { dropConnection } from "../xero/xero-connection";
import type { KioskDeviceRecord } from "../middleware/kiosk-guard";
import { queryAllPages } from "../query-pages";
import { ID_PATTERN, readBody, readParam } from "../route-helpers";
import { refusedAt } from "../staff-logins";
import { deleteStoreStep } from "../store-deletion";
import { ownersOnly, toStoreView } from "./stores";

const removalDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const removalTableName = process.env.EEBRA_TABLE_NAME!;

// Remove a store (hidden everywhere, nothing deleted), restore it, or delete it for good. Owner only.
// Mounted at /stores, before the stores routes. These are the only routes that work on a removed store.
export const removedStoresRouter = Router();

function storeKeyOf(orgId: string, storeId: string) {
  return { PK: `ORG#${orgId}`, SK: `STORE#${storeId}` };
}

// The caller's own store, removed or not. Another business's store looks the same as a missing one.
async function readOwnStore(req: Request, res: Response): Promise<StoreRecord | null> {
  const storeId = readParam(req, "storeId");
  if (!storeId || !ID_PATTERN.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return null;
  }
  const store = await readStoreEvenRemoved(req.auth!.orgId, storeId);
  if (!store) {
    res.status(404).json({ error: "Store not found" });
    return null;
  }
  return store;
}

async function hasClockRecords(storeId: string): Promise<boolean> {
  const probe = await removalDocClient.send(
    new QueryCommand({
      TableName: removalTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :timePrefix)",
      ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":timePrefix": "TIME#" },
      ProjectionExpression: "SK",
      ConsistentRead: true,
      Limit: 1,
    }),
  );
  return (probe.Items?.length ?? 0) > 0;
}

async function toRemovedView(store: StoreRecord, now: number) {
  const removedAt = store.removedAt!;
  const clocked = await hasClockRecords(store.storeId);
  const deleting = typeof store.deletingSince === "string";
  return {
    storeId: store.storeId,
    name: store.name,
    address: store.address,
    createdAt: store.createdAt,
    removedAt,
    removedByEmail: store.removedByEmail ?? null,
    hasClockRecords: clocked,
    // Null when it doesn't have to wait
    deletableFrom: deletableFrom(removedAt, clocked),
    canDeleteNow: deleting || daysToWait(removedAt, clocked, now) === 0,
    // Set when a delete was started and hasn't finished. It can only be carried on, not restored.
    deletingSince: store.deletingSince ?? null,
    deletingByEmail: store.deletingByEmail ?? null,
  };
}

// Switches off every kiosk of the store for good. The kiosk guard already refuses them while the store is
// removed; this makes sure a restore never brings a forgotten tablet back to life.
export async function switchOffKiosks(store: StoreRecord, by: AuthenticatedContext): Promise<void> {
  const { storeId } = store;
  const kiosks = await queryAllPages<KioskDeviceRecord>(removalDocClient, {
    TableName: removalTableName,
    KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :kioskPrefix)",
    ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":kioskPrefix": "KIOSK#" },
    ConsistentRead: true,
  });
  for (const kiosk of kiosks.filter((record) => !record.revokedAt)) {
    try {
      const now = new Date().toISOString();
      await saveTogether([
        {
          Update: {
            TableName: removalTableName,
            Key: { PK: kiosk.PK, SK: kiosk.SK },
            UpdateExpression: "SET revokedAt = :now, revokedByUserId = :who, revokedByEmail = :email",
            ConditionExpression: "attribute_exists(PK) AND revokedAt = :never",
            ExpressionAttributeValues: { ":now": now, ":who": by.userId, ":email": by.email, ":never": null },
          },
        },
        activityPut(by, store, activityOf.kioskOff(kiosk.label), now),
      ]);
    } catch (caught) {
      // Switched off by someone else a moment ago
      if (!refusedAt(caught, 0)) throw caught;
    }
  }
}

removedStoresRouter.get("/removed", ownersOnly, async (req, res) => {
  const now = Date.now();
  const removed = (await listStoresEvenRemoved(req.auth!.orgId)).filter(isRemovedStore);
  const views = await Promise.all(removed.map((store) => toRemovedView(store, now)));
  // Newest removal first
  views.sort((left, right) => right.removedAt.localeCompare(left.removedAt));
  res.set("Cache-Control", "no-store");
  res.json({ stores: views });
});

removedStoresRouter.post("/:storeId/remove", ownersOnly, async (req, res) => {
  const body = readBody(req, res, []);
  if (!body) return;
  const store = await readOwnStore(req, res);
  if (!store) return;
  const { orgId, userId, email } = req.auth!;
  let removed = store;
  if (!isRemovedStore(store)) {
    try {
      const now = new Date().toISOString();
      await saveTogether([
        {
          Update: {
            TableName: removalTableName,
            Key: storeKeyOf(orgId, store.storeId),
            UpdateExpression: "SET removedAt = :now, removedByUserId = :who, removedByEmail = :email",
            ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(removedAt)",
            ExpressionAttributeValues: { ":now": now, ":who": userId, ":email": email },
          },
        },
        activityPut(req.auth!, store, activityOf.storeRemoved(store.name), now),
      ]);
      removed = { ...store, removedAt: now, removedByUserId: userId, removedByEmail: email };
    } catch (caught) {
      if (!refusedAt(caught, 0)) throw caught;
      // A second tap landed at the same moment. The first removal stands.
      const saved = await readStoreEvenRemoved(orgId, store.storeId);
      if (!saved || !isRemovedStore(saved)) {
        res.status(409).json({ error: "This store was just changed somewhere else. Reload and try again" });
        return;
      }
      removed = saved;
    }
  }
  // Also on a repeat, so a removal cut off half way still switches the last kiosk off
  await switchOffKiosks(store, req.auth!);
  // Its Xero connection ends too, and stops counting as one of the few there are. If Xero can't be reached now, deleting
  // the store for good tries again.
  await dropConnection(store, false).catch((caught) => console.error("Xero wasn't disconnected:", describeError(caught)));
  res.json({ store: await toRemovedView(removed, Date.now()) });
});

removedStoresRouter.post("/:storeId/restore", ownersOnly, async (req, res) => {
  const body = readBody(req, res, []);
  if (!body) return;
  const store = await readOwnStore(req, res);
  if (!store) return;
  // Already back (a second tap): the same answer as the first time
  if (!isRemovedStore(store)) {
    res.json({ store: toStoreView(store) });
    return;
  }
  const { orgId } = req.auth!;
  const beingDeleted = () => res.status(409).json({ error: "This store is already being deleted, so it can't be restored" });
  if (store.deletingSince) {
    beingDeleted();
    return;
  }
  // Before it comes back, so there is never a moment where an old tablet works again
  await switchOffKiosks(store, req.auth!);
  try {
    await saveTogether([
      {
        Update: {
          TableName: removalTableName,
          Key: storeKeyOf(orgId, store.storeId),
          UpdateExpression: "REMOVE removedAt, removedByUserId, removedByEmail",
          ConditionExpression: "attribute_exists(removedAt) AND attribute_not_exists(deletingSince)",
        },
      },
      activityPut(req.auth!, store, activityOf.storeRestored(store.name), new Date().toISOString()),
    ]);
    // Nothing else about a removed store can change, so the rest is as it was read
    res.json({ store: toStoreView(store) });
  } catch (caught) {
    if (!refusedAt(caught, 0)) throw caught;
    const saved = await readStoreEvenRemoved(orgId, store.storeId);
    if (saved && !isRemovedStore(saved)) res.json({ store: toStoreView(saved) });
    else if (saved) beingDeleted();
    else res.status(404).json({ error: "Store not found" });
  }
});

// Deletes a removed store for good, a part at a time. The website calls it again until done is true. The name is
// needed to start; once started there is no way back, so carrying on needs nothing.
removedStoresRouter.post("/:storeId/delete", ownersOnly, async (req, res) => {
  const body = readBody(req, res, ["confirmName"]);
  if (!body) return;
  const store = await readOwnStore(req, res);
  if (!store) return;
  if (!isRemovedStore(store)) {
    res.status(409).json({ error: "Remove the store first. It can be deleted for good from Removed stores after that" });
    return;
  }
  const { orgId, userId, email } = req.auth!;
  const { storeId } = store;
  res.set("Cache-Control", "no-store");

  if (!store.deletingSince) {
    if (!storeNameMatches(body.confirmName, store.name)) {
      res.status(400).json({ error: "That isn't the store's name. Type it exactly as it is shown, with the same capital letters" });
      return;
    }
    const now = Date.now();
    const removedAt = store.removedAt!;
    const waitDays = daysToWait(removedAt, await hasClockRecords(storeId), now);
    if (waitDays > 0) {
      res.status(409).json({
        error: `This store has clock in records, so it can only be deleted ${CLOCK_RECORD_WAIT_DAYS} days after it was removed. ${waitDays === 1 ? "1 day" : `${waitDays} days`} to go`,
      });
      return;
    }
    // Anything still being saved when the store was removed (a clock in, a new sign in) has to land first,
    // otherwise it could slip past the clock record check above or be left behind by the delete
    const waitSeconds = settleSecondsLeft(removedAt, now);
    if (waitSeconds > 0) {
      res.json({ done: false, removedCount: 0, waitSeconds });
      return;
    }
    try {
      const startedAt = new Date(now).toISOString();
      await saveTogether([
        {
          Update: {
            TableName: removalTableName,
            Key: storeKeyOf(orgId, storeId),
            UpdateExpression: "SET deletingSince = :now, deletingByUserId = :who, deletingByEmail = :email",
            // Refused when it was restored since the read, even if it was then removed again (a new 30 days)
            ConditionExpression: "removedAt = :seen AND attribute_not_exists(deletingSince)",
            ExpressionAttributeValues: { ":now": startedAt, ":who": userId, ":email": email, ":seen": removedAt },
          },
        },
        activityPut(req.auth!, store, activityOf.storeDeleteStarted(store.name), startedAt),
      ]);
    } catch (caught) {
      if (!refusedAt(caught, 0)) throw caught;
      const saved = await readStoreEvenRemoved(orgId, storeId);
      if (!saved) {
        res.status(404).json({ error: "Store not found" });
        return;
      }
      // Started in another tab at the same moment is fine: both carry on with the same delete
      if (!saved.deletingSince) {
        res.status(409).json({ error: "This store was just changed somewhere else. Reload and try again" });
        return;
      }
    }
  }
  res.json(await deleteStoreStep(req.auth!, store));
});

import type { Request, Response, NextFunction } from "express";
import { DynamoDBClient, ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { parseKioskKey, type LockoutState } from "@eebra/core/kiosk";
import type { StoreRecord } from "@eebra/core/types";
import { kioskSecretMatches } from "../kiosk-secrets";
import { readLiveStore } from "../live-stores";

const guardDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const guardTableName = process.env.EEBRA_TABLE_NAME!;

export const KIOSK_HEADER = "x-eebra-kiosk";

// Stored as PK STORE#<storeId>, SK KIOSK#<deviceId>. Never deleted: switching a kiosk off sets revokedAt,
// so the store keeps a record of every tablet that could clock people in.
export interface KioskDeviceRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  deviceId: string;
  label: string;
  // SHA-256 of the key's secret, never returned
  keyHash: string;
  createdAt: string;
  createdByUserId: string;
  createdByEmail: string;
  // Updated at most every few minutes while the kiosk is in use
  lastSeenAt: string | null;
  revokedAt: string | null;
  revokedByUserId: string | null;
  revokedByEmail: string | null;
  // The pair a PIN is locked with while there is no connection. The private half is never returned. Missing on a tablet
  // from before these existed, until it next opens its name list.
  sealPublic?: string;
  sealPrivate?: string;
  // How many kept taps became Inbox notes today, so a tablet can't flood the Inbox
  heldNotes?: { date: string; count: number };
  // Wrong PINs typed on this tablet, over everyone
  pinLockout?: LockoutState;
}

export interface KioskContext {
  orgId: string;
  storeId: string;
  deviceId: string;
  device: KioskDeviceRecord;
  store: StoreRecord;
}

// How often the last used time is written, so a busy kiosk doesn't write on every tap
const LAST_SEEN_EVERY_MS = 5 * 60 * 1000;

function refuse(res: Response, message: string): void {
  res.status(401).json({ error: message });
}

// Runs before every /kiosk route. A kiosk proves itself with its own key in the X-Eebra-Kiosk header,
// never a person's sign in, and reaches only its own store. The key is never logged or echoed back.
export async function kioskGuard(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const parts = parseKioskKey(req.header(KIOSK_HEADER));
    if (!parts) {
      refuse(res, "This kiosk has no valid key. Turn kiosk mode on again from a manager's sign in");
      return;
    }

    const deviceLookup = await guardDocClient.send(
      new GetCommand({
        TableName: guardTableName,
        Key: { PK: `STORE#${parts.storeId}`, SK: `KIOSK#${parts.deviceId}` },
        // A kiosk that was just switched off must stop at once
        ConsistentRead: true,
      }),
    );
    const device = deviceLookup.Item as KioskDeviceRecord | undefined;
    // The same answer for an unknown kiosk and a wrong secret, so nothing hints which part was wrong
    if (!device || !kioskSecretMatches(parts.secret, device.keyHash) || device.storeId !== parts.storeId) {
      refuse(res, "This kiosk has no valid key. Turn kiosk mode on again from a manager's sign in");
      return;
    }
    if (device.revokedAt) {
      refuse(res, "This kiosk was switched off. A manager can turn kiosk mode on again");
      return;
    }

    // Also stops every kiosk of a store the moment it is removed
    const [store, closed] = await Promise.all([readLiveStore(device.orgId, device.storeId), accountIsClosed(device.orgId)]);
    if (closed) {
      refuse(res, "Your workplace closed its Eebra account, so this kiosk no longer works");
      return;
    }
    if (!store) {
      refuse(res, "This kiosk's store was removed, so the kiosk no longer works");
      return;
    }

    const kiosk: KioskContext = { orgId: device.orgId, storeId: device.storeId, deviceId: device.deviceId, device, store };
    res.locals.kiosk = kiosk;
    await noteLastSeen(device);
    next();
  } catch (err) {
    next(err);
  }
}

// Only call after kioskGuard has run
export function readKiosk(res: Response): KioskContext {
  return res.locals.kiosk as KioskContext;
}

async function accountIsClosed(orgId: string): Promise<boolean> {
  const found = await guardDocClient.send(
    new GetCommand({ TableName: guardTableName, Key: { PK: `ORG#${orgId}`, SK: "META" }, ProjectionExpression: "closedAt", ConsistentRead: true }),
  );
  return typeof found.Item?.closedAt === "string";
}

async function noteLastSeen(device: KioskDeviceRecord): Promise<void> {
  const now = Date.now();
  if (device.lastSeenAt && now - Date.parse(device.lastSeenAt) < LAST_SEEN_EVERY_MS) return;
  const stamp = new Date(now).toISOString();
  try {
    await guardDocClient.send(
      new UpdateCommand({
        TableName: guardTableName,
        Key: { PK: device.PK, SK: device.SK },
        UpdateExpression: "SET lastSeenAt = :now",
        // Never brings back a kiosk deleted or switched off a moment ago
        ConditionExpression: "attribute_exists(PK) AND revokedAt = :never",
        ExpressionAttributeValues: { ":now": stamp, ":never": null },
      }),
    );
  } catch (caught) {
    // Only a note for managers, so a failed write never stops anyone clocking in
    if (!(caught instanceof ConditionalCheckFailedException)) console.error("Could not note a kiosk's last used time");
  }
}

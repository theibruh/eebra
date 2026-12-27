import { Router } from "express";
import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import { ACTIVE_KIOSK_CEILING, KIOSK_RECORD_CEILING, buildKioskKey, readKioskLabel } from "@eebra/core/kiosk";
import { SUPPORT_EMAIL } from "@eebra/core/constants";
import { activityOf } from "@eebra/core/activity";
import { activityPut, saveTogether } from "../activity-log";
import { requireStoreAccess, readGatedStore, readGatedStoreId } from "../middleware/store-gate";
import type { KioskDeviceRecord } from "../middleware/kiosk-guard";
import { hashKioskSecret, newKioskSecret, newSealKeys } from "../kiosk-secrets";
import { queryAllPages } from "../query-pages";
import { ID_PATTERN, readBody, readParam } from "../route-helpers";

const kioskDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const kioskTableName = process.env.EEBRA_TABLE_NAME!;

// Owners and managers of the store turn tablets into kiosks, list them and switch them off.
// Mounted at /stores/:storeId/kiosks.
export const kiosksRouter = Router({ mergeParams: true });
kiosksRouter.use(requireStoreAccess);

// What the website sees of a kiosk: never its key or key hash
function toKioskView(record: KioskDeviceRecord) {
  return {
    deviceId: record.deviceId,
    label: record.label,
    createdAt: record.createdAt,
    createdByEmail: record.createdByEmail,
    lastSeenAt: record.lastSeenAt ?? null,
    revokedAt: record.revokedAt ?? null,
    revokedByEmail: record.revokedByEmail ?? null,
  };
}

async function readStoreKiosks(storeId: string): Promise<KioskDeviceRecord[]> {
  return queryAllPages<KioskDeviceRecord>(kioskDocClient, {
    TableName: kioskTableName,
    KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :kioskPrefix)",
    ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":kioskPrefix": "KIOSK#" },
  });
}

kiosksRouter.get("/", async (_req, res) => {
  const records = await readStoreKiosks(readGatedStoreId(res));
  // Newest first; device ids are time ordered
  records.sort((left, right) => right.deviceId.localeCompare(left.deviceId));
  res.json({ kiosks: records.map(toKioskView) });
});

kiosksRouter.post("/", async (req, res) => {
  const body = readBody(req, res, ["label"]);
  if (!body) return;
  const label = readKioskLabel(body.label);
  if ("error" in label) {
    res.status(400).json({ error: label.error });
    return;
  }

  const storeId = readGatedStoreId(res);
  const existing = await readStoreKiosks(storeId);
  if (existing.filter((record) => !record.revokedAt).length >= ACTIVE_KIOSK_CEILING) {
    res.status(409).json({ error: `This store already has ${ACTIVE_KIOSK_CEILING} kiosks switched on. Switch one off first` });
    return;
  }
  if (existing.length >= KIOSK_RECORD_CEILING) {
    res.status(409).json({ error: `This store has made ${KIOSK_RECORD_CEILING} kiosks. Contact Eebra support at ${SUPPORT_EMAIL}` });
    return;
  }

  const caller = req.auth!;
  const deviceId = ulid();
  const secret = newKioskSecret();
  const now = new Date().toISOString();
  const record: KioskDeviceRecord = {
    PK: `STORE#${storeId}`,
    SK: `KIOSK#${deviceId}`,
    orgId: caller.orgId,
    storeId,
    deviceId,
    label: label.value,
    keyHash: hashKioskSecret(secret),
    createdAt: now,
    createdByUserId: caller.userId,
    createdByEmail: caller.email,
    lastSeenAt: null,
    revokedAt: null,
    revokedByUserId: null,
    revokedByEmail: null,
    ...(await newSealKeys()),
  };
  await saveTogether([
    { Put: { TableName: kioskTableName, Item: record, ConditionExpression: "attribute_not_exists(PK)" } },
    activityPut(caller, readGatedStore(res), activityOf.kioskOn(record.label), now),
  ]);
  // The key is shown this once and only its hash is kept, so a lost key means a new kiosk
  res.set("Cache-Control", "no-store");
  res.status(201).json({ kiosk: toKioskView(record), key: buildKioskKey({ storeId, deviceId, secret }) });
});

kiosksRouter.post("/:deviceId/revoke", async (req, res) => {
  const deviceId = readParam(req, "deviceId");
  if (!deviceId || !ID_PATTERN.test(deviceId)) {
    res.status(400).json({ error: "Invalid kiosk id" });
    return;
  }
  const body = readBody(req, res, []);
  if (!body) return;

  const storeId = readGatedStoreId(res);
  const key = { PK: `STORE#${storeId}`, SK: `KIOSK#${deviceId}` };
  const caller = req.auth!;
  const now = new Date().toISOString();
  const readSaved = async () => {
    const lookup = await kioskDocClient.send(new GetCommand({ TableName: kioskTableName, Key: key, ConsistentRead: true }));
    return lookup.Item as KioskDeviceRecord | undefined;
  };
  const found = await readSaved();
  // Already switched off: the same answer as the first time, and nothing new on the history
  if (found && !found.revokedAt) {
    try {
      await saveTogether([
        {
          Update: {
            TableName: kioskTableName,
            Key: key,
            UpdateExpression: "SET revokedAt = :now, revokedByUserId = :who, revokedByEmail = :email",
            // Only the first switch off is recorded; a second tap leaves the first one's time and name
            ConditionExpression: "attribute_exists(PK) AND revokedAt = :never",
            ExpressionAttributeValues: { ":now": now, ":who": caller.userId, ":email": caller.email, ":never": null },
          },
        },
        activityPut(caller, readGatedStore(res), activityOf.kioskOff(found.label), now),
      ]);
    } catch (caught) {
      // Someone else switched it off at that moment, which is what was asked for
      if (!(caught instanceof TransactionCanceledException) || caught.CancellationReasons?.[0]?.Code !== "ConditionalCheckFailed") throw caught;
    }
  }
  const saved = found ? await readSaved() : undefined;
  if (!saved) {
    res.status(404).json({ error: "Kiosk not found" });
    return;
  }
  res.json({ kiosk: toKioskView(saved) });
});

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { activityOf } from "@eebra/core/activity";
import type { AuthenticatedContext, StoreRecord } from "@eebra/core/types";
import { activityPut, saveTogether } from "./activity-log";
import type { KioskDeviceRecord } from "./middleware/kiosk-guard";
import { queryAllPages } from "./query-pages";
import { refusedAt } from "./staff-logins";

const kioskDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const kioskTableName = process.env.EEBRA_TABLE_NAME!;

// Switches off every kiosk of the store for good. The kiosk guard already refuses them while the store is
// removed; this makes sure a restore never brings a forgotten tablet back to life.
export async function switchOffKiosks(store: StoreRecord, by: AuthenticatedContext): Promise<void> {
  const { storeId } = store;
  const kiosks = await queryAllPages<KioskDeviceRecord>(kioskDocClient, {
    TableName: kioskTableName,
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
            TableName: kioskTableName,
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

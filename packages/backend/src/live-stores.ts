import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { isRemovedStore } from "@eebra/core/store-removal";
import type { StoreRecord } from "@eebra/core/types";
import { queryAllPages } from "./query-pages";

// The one place store items are read. A removed store keeps all its data, so a route that read the item on its
// own could show it or write to it. Routes use the live readers; only the Removed stores routes use the others.
// Reads are consistent, so a store stops working everywhere the moment it is removed.

const liveDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const liveTableName = process.env.EEBRA_TABLE_NAME!;

export const REMOVED_STORE_MESSAGE = "This store was removed. The owner can restore it from Removed stores on the Stores page";

export async function readStoreEvenRemoved(orgId: string, storeId: string): Promise<StoreRecord | undefined> {
  const found = await liveDocClient.send(
    new GetCommand({ TableName: liveTableName, Key: { PK: `ORG#${orgId}`, SK: `STORE#${storeId}` }, ConsistentRead: true }),
  );
  return found.Item as StoreRecord | undefined;
}

export async function listStoresEvenRemoved(orgId: string): Promise<StoreRecord[]> {
  return queryAllPages<StoreRecord>(liveDocClient, {
    TableName: liveTableName,
    KeyConditionExpression: "PK = :orgPartition AND begins_with(SK, :storePrefix)",
    ExpressionAttributeValues: { ":orgPartition": `ORG#${orgId}`, ":storePrefix": "STORE#" },
    ConsistentRead: true,
  });
}

// A removed store reads as missing
export async function readLiveStore(orgId: string, storeId: string): Promise<StoreRecord | undefined> {
  const store = await readStoreEvenRemoved(orgId, storeId);
  return store && !isRemovedStore(store) ? store : undefined;
}

export async function listLiveStores(orgId: string): Promise<StoreRecord[]> {
  return (await listStoresEvenRemoved(orgId)).filter((store) => !isRemovedStore(store));
}

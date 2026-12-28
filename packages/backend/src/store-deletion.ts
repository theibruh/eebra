import { DynamoDBClient, ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { BatchWriteCommand, DynamoDBDocumentClient, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { activityOf } from "@eebra/core/activity";
import type { AuthenticatedContext, StaffRecord, StoreRecord, UserRecord } from "@eebra/core/types";
import { activityPut, saveTogether } from "./activity-log";
import { queryAllPages } from "./query-pages";
import { forgetSenders, type SendRecord } from "./send-records";
import { dropConnection } from "./xero/xero-connection";
import { refusedAt, removeStaffAccess } from "./staff-logins";

// Deletes a removed store a part at a time, since one request has 20 seconds at most. Each step starts from what
// is still there, never from a saved position, so a step can be repeated, cut off, or run in two tabs at once.
// The order matters: sign ins first (they need the Staff list entries), then everything in the store partition,
// then the org's pointers to the store, and the store item itself last, so there is always something to resume from.

const deletionDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const deletionTableName = process.env.EEBRA_TABLE_NAME!;

// Well inside the 20 seconds, so a slow last write still finishes
const STEP_MS = 5000;
// Each sign in can take two Cognito calls and a transaction
const SIGN_INS_PER_STEP = 10;
const ITEMS_PER_STEP = 400;
// DynamoDB's own limit for one BatchWriteItem
const BATCH_WRITE_CEILING = 25;
const BATCHES_AT_ONCE = 4;
const BUSY_WAIT_SECONDS = 2;

export interface DeleteStepResult {
  // True once the store item itself is gone
  done: boolean;
  // Records this step deleted
  removedCount: number;
  // Ask again after this long, 0 for straight away
  waitSeconds: number;
}

// AWS asking to slow down, rather than something being wrong
const BUSY_ERRORS = new Set([
  "TooManyRequestsException",
  "ThrottlingException",
  "ProvisionedThroughputExceededException",
  "RequestLimitExceeded",
  "TransactionInProgressException",
]);

function isBusy(caught: unknown): boolean {
  return caught instanceof Error && BUSY_ERRORS.has(caught.name);
}

// Only call on a store with deletingSince set: every other route refuses it, so nothing new is written meanwhile
export async function deleteStoreStep(caller: AuthenticatedContext, store: StoreRecord): Promise<DeleteStepResult> {
  const { orgId } = caller;
  const { storeId } = store;
  const progress: DeleteStepResult = { done: false, removedCount: 0, waitSeconds: 0 };
  const deadline = Date.now() + STEP_MS;
  try {
    if (!(await removeSignIns(orgId, storeId, progress, deadline))) return progress;
    await dropConnection(store, true);
    if (!(await emptyPartition(storeId, progress, deadline))) return progress;
    if (!(await dropOrgPointers(orgId, storeId))) return progress;
    await deleteStoreItem(caller, store);
    progress.done = true;
    return progress;
  } catch (caught) {
    if (!isBusy(caught)) throw caught;
    return { ...progress, waitSeconds: BUSY_WAIT_SECONDS };
  }
}

// Takes this store off every sign in on its Staff list. A staff login with no store left is deleted with it;
// owners and managers only lose the link. True once no entry has a sign in.
async function removeSignIns(orgId: string, storeId: string, progress: DeleteStepResult, deadline: number): Promise<boolean> {
  const staff = await queryAllPages<Pick<StaffRecord, "staffId" | "userId">>(deletionDocClient, {
    TableName: deletionTableName,
    KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :staffPrefix)",
    ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":staffPrefix": "STAFF#" },
    ProjectionExpression: "staffId, userId",
    ConsistentRead: true,
  });
  const linked = staff.filter((person) => typeof person.userId === "string");
  let finished = 0;
  for (const person of linked.slice(0, SIGN_INS_PER_STEP)) {
    if (Date.now() >= deadline) break;
    // Changed at the same moment (another tab, or a link added at another store): the next step reads it again
    if ((await removeStaffAccess(orgId, { storeId, staffId: person.staffId }, person.userId!)) === "removed") {
      finished += 1;
      progress.removedCount += 1;
    }
  }
  return finished === linked.length;
}

async function emptyPartition(storeId: string, progress: DeleteStepResult, deadline: number): Promise<boolean> {
  for (;;) {
    const page = await deletionDocClient.send(
      new QueryCommand({
        TableName: deletionTableName,
        KeyConditionExpression: "PK = :storePartition",
        ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}` },
        ProjectionExpression: "PK, SK, #from, theirId, pastIds",
        ExpressionAttributeNames: { "#from": "from" },
        ConsistentRead: true,
        Limit: BATCH_WRITE_CEILING * BATCHES_AT_ONCE,
      }),
    );
    const keys = (page.Items ?? []) as { PK: string; SK: string }[];
    if (keys.length === 0) return page.LastEvaluatedKey === undefined;
    if (progress.removedCount >= ITEMS_PER_STEP || Date.now() >= deadline) return false;

    await forgetSenders(storeId, (keys as SendRecord<unknown>[]).filter((item) => item.SK.startsWith("SEND#")));
    const batches: { PK: string; SK: string }[][] = [];
    for (let start = 0; start < keys.length; start += BATCH_WRITE_CEILING) batches.push(keys.slice(start, start + BATCH_WRITE_CEILING));
    // Every batch is waited for, so one being refused never hides what the others did
    const outcomes = await Promise.allSettled(batches.map(deleteBatch));
    let leftOver = 0;
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") continue;
      progress.removedCount += outcome.value.removed;
      leftOver += outcome.value.leftOver;
    }
    const failed = outcomes.find((outcome) => outcome.status === "rejected");
    if (failed) throw failed.reason;
    // The table was too busy for some of them. They are still there, so the next step picks them up.
    if (leftOver > 0) {
      progress.waitSeconds = BUSY_WAIT_SECONDS;
      return false;
    }
  }
}

async function deleteBatch(keys: { PK: string; SK: string }[]): Promise<{ removed: number; leftOver: number }> {
  const reply = await deletionDocClient.send(
    new BatchWriteCommand({ RequestItems: { [deletionTableName]: keys.map(({ PK, SK }) => ({ DeleteRequest: { Key: { PK, SK } } })) } }),
  );
  const leftOver = reply.UnprocessedItems?.[deletionTableName]?.length ?? 0;
  return { removed: keys.length - leftOver, leftOver };
}

// Takes the store off every manager who had it, and off any login still linked to a Staff list entry that is
// already gone. False when one was changed at the same moment, so the next step reads it again.
async function dropOrgPointers(orgId: string, storeId: string): Promise<boolean> {
  const logins = await queryAllPages<UserRecord>(deletionDocClient, {
    TableName: deletionTableName,
    KeyConditionExpression: "PK = :orgPartition AND begins_with(SK, :userPrefix)",
    ExpressionAttributeValues: { ":orgPartition": `ORG#${orgId}`, ":userPrefix": "USER#" },
    ConsistentRead: true,
  });
  let clean = true;
  for (const login of logins) {
    if (login.storeIds?.includes(storeId)) {
      try {
        await deletionDocClient.send(
          new UpdateCommand({
            TableName: deletionTableName,
            Key: { PK: login.PK, SK: login.SK },
            UpdateExpression: "SET storeIds = :remaining, updatedAt = :now",
            // Only over the list that was read, so stores the owner gives them at this moment are never lost
            ConditionExpression: "attribute_exists(PK) AND storeIds = :seen",
            ExpressionAttributeValues: {
              ":remaining": login.storeIds.filter((held) => held !== storeId),
              ":seen": login.storeIds,
              ":now": new Date().toISOString(),
            },
          }),
        );
      } catch (caught) {
        if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
        clean = false;
      }
    }
    for (const link of login.staffLinks ?? []) {
      if (link.storeId !== storeId) continue;
      if ((await removeStaffAccess(orgId, link, login.userId, { entryGone: true })) !== "removed") clean = false;
    }
  }
  return clean;
}

// The last write, with its history record. The history sits with the business, not in the store, so it outlives it.
async function deleteStoreItem(caller: AuthenticatedContext, store: StoreRecord): Promise<void> {
  try {
    await saveTogether([
      {
        Delete: {
          TableName: deletionTableName,
          Key: { PK: `ORG#${caller.orgId}`, SK: `STORE#${store.storeId}` },
          ConditionExpression: "attribute_exists(deletingSince)",
        },
      },
      activityPut(caller, store, activityOf.storeDeleted(store.name), new Date().toISOString()),
    ]);
  } catch (caught) {
    // Another tab finished it a moment ago
    if (!refusedAt(caught, 0)) throw caught;
  }
}

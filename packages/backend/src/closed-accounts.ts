import { DynamoDBClient, ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { CLOSED_ACCOUNTS_KEY, closedLongEnough } from "@eebra/core/account-closing";
import type { AuthenticatedContext, OrgRecord, StoreRecord, UserRecord } from "@eebra/core/types";
import { saveTogether } from "./activity-log";
import { listStoresEvenRemoved } from "./live-stores";
import { queryAllPages } from "./query-pages";
import { describeError } from "./safe-log";
import { deleteCognitoLogin } from "./staff-logins";
import { deleteStoreStep } from "./store-deletion";

// Deletes every business whose account has been closed for 90 days. Run once a day by a timer, never by a request.
// Each run starts from what is still there, so one that is cut off is simply finished by the next. The order matters:
// stores first (the same delete an owner can do), then everyone's sign in, then the rest of the business, then the
// owner, and META last, since META is what the next run finds it by.

const purgeDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const purgeTableName = process.env.EEBRA_TABLE_NAME!;

// Steps in a row that deleted nothing before a store is left for tomorrow
const STUCK_CEILING = 8;

export interface PurgeResult {
  due: number;
  deleted: number;
  // Still to finish: out of time, or something failed. The next run carries on.
  unfinished: number;
}

const pause = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

export async function deleteClosedAccounts(now: number, deadline: number): Promise<PurgeResult> {
  // Oldest first. "~" sorts after "#", so an account closed at that very moment is in.
  const due = await queryAllPages<OrgRecord>(purgeDocClient, {
    TableName: purgeTableName,
    IndexName: "gsi1",
    KeyConditionExpression: "GSI1PK = :closed AND GSI1SK <= :cutOff",
    ExpressionAttributeValues: { ":closed": CLOSED_ACCOUNTS_KEY, ":cutOff": `${closedLongEnough(now)}~` },
  });
  const result: PurgeResult = { due: due.length, deleted: 0, unfinished: 0 };
  for (const { orgId } of due) {
    if (Date.now() >= deadline) {
      result.unfinished += 1;
      continue;
    }
    try {
      const outcome = await deleteBusiness(orgId, now, deadline);
      if (outcome === "deleted") result.deleted += 1;
      if (outcome === "unfinished") result.unfinished += 1;
    } catch (caught) {
      // One business in trouble never holds up the others
      console.error("A closed account wasn't fully deleted:", describeError(caught));
      result.unfinished += 1;
    }
  }
  return result;
}

async function deleteBusiness(orgId: string, now: number, deadline: number): Promise<"deleted" | "unfinished" | "notDue"> {
  const metaKey = { PK: `ORG#${orgId}`, SK: "META" };
  // The index can run a moment behind, so the business itself is asked
  const found = await purgeDocClient.send(new GetCommand({ TableName: purgeTableName, Key: metaKey, ConsistentRead: true }));
  const org = found.Item as OrgRecord | undefined;
  if (!org?.closedAt || org.closedAt > closedLongEnough(now)) return "notDue";
  const closedAt = org.closedAt;
  if (!org.purgingSince) {
    try {
      await purgeDocClient.send(
        new UpdateCommand({
          TableName: purgeTableName,
          Key: metaKey,
          UpdateExpression: "SET purgingSince = :now",
          // Refused when the owner opened the account again since the read
          ConditionExpression: "closedAt = :seen AND attribute_not_exists(purgingSince)",
          ExpressionAttributeValues: { ":now": new Date(now).toISOString(), ":seen": closedAt },
        }),
      );
    } catch (caught) {
      if (caught instanceof ConditionalCheckFailedException) return "notDue";
      throw caught;
    }
  }

  const by: AuthenticatedContext = {
    orgId,
    userId: "eebra",
    cognitoSub: "eebra",
    email: org.closedByEmail ?? "Eebra",
    role: "owner",
    storeIds: [],
    staffLinks: [],
    adminAccess: false,
    firstSignedInAt: null,
    seenTips: [],
    showTips: false,
    homeStoreId: null,
    agreedTerms: null,
    seenNotice: null,
    orgCreatedAt: null,
    accountClosedAt: closedAt,
  };
  for (const store of await listStoresEvenRemoved(orgId)) {
    if (!(await deleteWholeStore(by, store, now, deadline))) return "unfinished";
  }

  const rest = await queryAllPages<Pick<UserRecord, "PK" | "SK" | "email" | "cognitoSub" | "role">>(purgeDocClient, {
    TableName: purgeTableName,
    KeyConditionExpression: "PK = :org",
    ExpressionAttributeNames: { "#role": "role" },
    ExpressionAttributeValues: { ":org": `ORG#${orgId}` },
    ProjectionExpression: "PK, SK, email, cognitoSub, #role",
    ConsistentRead: true,
  });
  const isLogin = (item: { SK: string }) => item.SK.startsWith("USER#");
  const isOwner = (item: { SK: string; role?: string }) => isLogin(item) && item.role === "owner";
  const ordered = [...rest.filter((item) => isLogin(item) && !isOwner(item)), ...rest.filter((item) => !isLogin(item) && item.SK !== "META"), ...rest.filter(isOwner)];
  for (const item of ordered) {
    if (Date.now() >= deadline) return "unfinished";
    // The sign in goes before its record, so a cut off run still knows whose sign in is left
    if (isLogin(item)) await deleteCognitoLogin(item.email, item.cognitoSub);
    await purgeDocClient.send(new DeleteCommand({ TableName: purgeTableName, Key: { PK: item.PK, SK: item.SK } }));
  }

  // One line that it happened, with nobody's name in it, in the same write that ends the business
  const deletedAt = new Date().toISOString();
  await saveTogether([
    { Delete: { TableName: purgeTableName, Key: metaKey, ConditionExpression: "attribute_exists(purgingSince)" } },
    { Put: { TableName: purgeTableName, Item: { PK: "DELETEDACCOUNTS", SK: `${deletedAt}#${orgId}`, orgId, closedAt, deletedAt } } },
  ]);
  return "deleted";
}

// The same delete as "Delete for good" on a removed store, started without its 30 day wait, which is long over
async function deleteWholeStore(by: AuthenticatedContext, store: StoreRecord, now: number, deadline: number): Promise<boolean> {
  if (!store.deletingSince) {
    await purgeDocClient.send(
      new UpdateCommand({
        TableName: purgeTableName,
        Key: { PK: store.PK, SK: store.SK },
        UpdateExpression: "SET removedAt = if_not_exists(removedAt, :now), deletingSince = :now, deletingByEmail = :email",
        ConditionExpression: "attribute_exists(PK)",
        ExpressionAttributeValues: { ":now": new Date(now).toISOString(), ":email": by.email },
      }),
    );
  }
  let stuck = 0;
  while (Date.now() < deadline && stuck < STUCK_CEILING) {
    const step = await deleteStoreStep(by, store);
    if (step.done) return true;
    stuck = step.removedCount > 0 ? 0 : stuck + 1;
    if (step.waitSeconds > 0) await pause(step.waitSeconds);
  }
  return false;
}

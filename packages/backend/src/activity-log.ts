import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, TransactWriteCommand, type TransactWriteCommandInput } from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import { buildActivityRecord, type ActivityEvent } from "@eebra/core/activity";
import { ADMIN_ACCESS_GONE_MESSAGE, OWN_ITEM_MESSAGE, isOwnEntry, rulingOn, type ItemRuling } from "@eebra/core/manager-access";
import type { AuthenticatedContext } from "@eebra/core/types";

// The activity history helper. A route adds activityPut(...) to the transaction that makes its change and sends
// it with saveTogether, so the record and the change are saved together or not at all: a refused or failed change
// leaves no record, and a saved change always has one. Nothing in the app edits or deletes these records.
//
//   await saveTogether([
//     { Update: theChange },
//     activityPut(req.auth!, readGatedStore(res), activityOf.pinRemoved({ staffId, name }), at),
//   ]);

const activityDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const activityTableName = process.env.EEBRA_TABLE_NAME!;

export type TransactItem = NonNullable<TransactWriteCommandInput["TransactItems"]>[number];

// How many times a write is tried when another write touches the same item at the same moment
const CLASH_ATTEMPTS = 3;

// The history record as one more write for a transaction. `store` is null for things that belong to the whole
// business (managers), which only the owner sees. The person's own items are marked by their linked Staff entries;
// pass `ruling` when rulingOn was asked, so the use of admin access is on the record too.
export function activityPut(
  caller: AuthenticatedContext,
  store: { storeId: string; name: string } | null,
  event: ActivityEvent,
  at: string,
  ruling?: Pick<ItemRuling, "own" | "usesAdminAccess">,
): TransactItem {
  const linked = store !== null && event.about?.staffId !== undefined && isOwnEntry(caller, store.storeId, event.about.staffId);
  const record = buildActivityRecord({
    actor: caller,
    store,
    event,
    at,
    activityId: ulid(),
    ownItem: ruling?.own ?? linked,
    usedAdminAccess: ruling?.usesAdminAccess ?? false,
  });
  return { Put: { TableName: activityTableName, Item: record, ConditionExpression: "attribute_not_exists(PK)" } };
}

export function isClashOnly(caught: unknown): boolean {
  if (!(caught instanceof TransactionCanceledException)) return false;
  const codes = (caught.CancellationReasons ?? []).map((reason) => reason.Code);
  return codes.includes("TransactionConflict") && codes.every((code) => code === "TransactionConflict" || code === "None" || code === undefined);
}

// One transaction. A plain write waits its turn when two people save at once, a transaction is refused instead,
// so a refusal for that reason alone is tried again. Nothing was saved by a refused one, so that is safe.
export async function saveTogether(items: TransactItem[]): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await activityDocClient.send(new TransactWriteCommand({ TransactItems: items }));
      return;
    } catch (caught) {
      if (attempt >= CLASH_ATTEMPTS || !isClashOnly(caught)) throw caught;
      await new Promise((resolve) => setTimeout(resolve, 15 * attempt + Math.random() * 25));
    }
  }
}

// ---------------------------------------------------------------- own items and admin access

// May the caller decide this person's request, availability or clock time?
export function ownItemRuling(caller: AuthenticatedContext, item: { storeId: string; staffId: string; askedByUserId?: string | null }): ItemRuling {
  return rulingOn(caller, item);
}

export const OWN_ITEM_REFUSAL = { error: OWN_ITEM_MESSAGE, ownerDecides: true } as const;
export const ADMIN_GONE_REFUSAL = { error: ADMIN_ACCESS_GONE_MESSAGE, ownerDecides: true } as const;

// The sign in check reads the login through an index that can run a moment behind, so a write that is only
// allowed by admin access also checks the login itself. Taking the access away stops the very next write.
export function adminAccessCheck(caller: AuthenticatedContext): TransactItem {
  return {
    ConditionCheck: {
      TableName: activityTableName,
      Key: { PK: `ORG#${caller.orgId}`, SK: `USER#${caller.userId}` },
      ConditionExpression: "#role = :manager AND adminAccess = :yes",
      ExpressionAttributeNames: { "#role": "role" },
      ExpressionAttributeValues: { ":manager": "manager", ":yes": true },
    },
  };
}

// True when a transaction was refused because the admin access was gone
export function adminAccessGone(caught: unknown, items: readonly TransactItem[]): boolean {
  if (!(caught instanceof TransactionCanceledException)) return false;
  const position = items.findIndex((item) => String(item.ConditionCheck?.Key?.SK ?? "").startsWith("USER#"));
  return position >= 0 && caught.CancellationReasons?.[position]?.Code === "ConditionalCheckFailed";
}

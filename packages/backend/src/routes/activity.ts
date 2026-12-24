import { Router } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { BatchGetCommand, DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ACTIVITY_PAGE_SIZE, ACTIVITY_PREFIX, activityStoreKey, isActivityKind, type ActivityRecord } from "@eebra/core/activity";
import type { AuthenticatedContext, StoreRecord, UserRecord } from "@eebra/core/types";
import { queryAllPages } from "../query-pages";
import { ID_PATTERN } from "../route-helpers";

const historyDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const historyTableName = process.env.EEBRA_TABLE_NAME!;

// The last entry already shown: its time and id
const CURSOR_SHAPE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\|([0-9A-HJKMNP-TV-Z]{26})$/;
const USER_ID_PATTERN = /^[0-9A-Za-z-]{1,64}$/;
const QUERY_FIELDS = new Set(["store", "by", "kind", "before"]);
// A narrow filter can skip many records, so one call reads at most this many and hands back where it got to
const READ_BATCH = 200;
const READ_CEILING = 1000;
const NAMES_CEILING = 100;

function toEntryView(record: ActivityRecord) {
  return {
    id: record.activityId,
    at: record.at,
    kind: record.kind,
    action: record.action,
    storeId: record.storeId,
    storeName: record.storeName,
    byUserId: record.byUserId,
    byEmail: record.byEmail,
    byRole: record.byRole,
    what: record.what,
    before: record.before,
    after: record.after,
    ownItem: record.ownItem,
    usedAdminAccess: record.usedAdminAccess,
  };
}

function cursorOf(record: ActivityRecord): string {
  return `${record.at}|${record.activityId}`;
}

// The owner and managers whose actions can show up, named from their Staff list entry where they have one.
// A manager is only told about the owner and managers who share a store with them.
async function readPeople(caller: AuthenticatedContext, seenStoreIds: Set<string> | null) {
  const users = await queryAllPages<UserRecord>(historyDocClient, {
    TableName: historyTableName,
    KeyConditionExpression: "PK = :org AND begins_with(SK, :users)",
    ExpressionAttributeValues: { ":org": `ORG#${caller.orgId}`, ":users": "USER#" },
  });
  const team = users.filter(
    (user) =>
      user.role === "owner" ||
      (user.role === "manager" &&
        (seenStoreIds === null || user.userId === caller.userId || user.storeIds.some((storeId) => seenStoreIds.has(storeId)))),
  );
  const keyOf = new Map<string, string>();
  for (const user of team) {
    const link = (user.staffLinks ?? []).find((entry) => seenStoreIds === null || seenStoreIds.has(entry.storeId));
    if (link && keyOf.size < NAMES_CEILING) keyOf.set(user.userId, `STORE#${link.storeId}|STAFF#${link.staffId}`);
  }
  const names = new Map<string, string>();
  if (keyOf.size > 0) {
    const keys = [...new Set(keyOf.values())].map((key) => ({ PK: key.split("|")[0], SK: key.split("|")[1] }));
    const found = await historyDocClient.send(new BatchGetCommand({ RequestItems: { [historyTableName]: { Keys: keys } } }));
    // A name left unread when the table is busy falls back to the email
    for (const item of found.Responses?.[historyTableName] ?? []) names.set(`${item.PK}|${item.SK}`, String(item.fullName));
  }
  return team
    .map((user) => ({ userId: user.userId, email: user.email, role: user.role, name: names.get(keyOf.get(user.userId) ?? "") ?? null }))
    .sort((left, right) => (left.name ?? left.email).localeCompare(right.name ?? right.email));
}

export const activityRouter = Router();

// What owners and managers did, newest first. Read only: no route changes or deletes a record.
activityRouter.get("/", async (req, res) => {
  const caller = req.auth!;
  if (caller.role !== "owner" && caller.role !== "manager") {
    res.status(403).json({ error: "Only owners and managers can see the activity history" });
    return;
  }
  const query = req.query as Record<string, unknown>;
  if (Object.keys(query).some((key) => !QUERY_FIELDS.has(key))) {
    res.status(400).json({ error: "Unknown filter" });
    return;
  }
  const { store, by, kind, before } = query;
  if (store !== undefined && (typeof store !== "string" || !ID_PATTERN.test(store))) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }
  if (by !== undefined && (typeof by !== "string" || !USER_ID_PATTERN.test(by))) {
    res.status(400).json({ error: "Invalid person" });
    return;
  }
  if (kind !== undefined && !isActivityKind(kind)) {
    res.status(400).json({ error: "Unknown kind of activity" });
    return;
  }
  const cursor = before === undefined ? null : typeof before === "string" ? CURSOR_SHAPE.exec(before) : undefined;
  if (cursor === undefined || (before !== undefined && cursor === null)) {
    res.status(400).json({ error: "Invalid place in the list" });
    return;
  }

  const orgStores = await queryAllPages<StoreRecord & { removedAt?: string | null }>(historyDocClient, {
    TableName: historyTableName,
    KeyConditionExpression: "PK = :org AND begins_with(SK, :stores)",
    ExpressionAttributeValues: { ":org": `ORG#${caller.orgId}`, ":stores": "STORE#" },
  });
  // A manager sees their own stores that are still there. Null means every store, and the managers' records too.
  const seenStoreIds =
    caller.role === "owner"
      ? null
      : new Set(orgStores.filter((entry) => !entry.removedAt && caller.storeIds.includes(entry.storeId)).map((entry) => entry.storeId));
  if (store !== undefined && seenStoreIds !== null && !seenStoreIds.has(store)) {
    res.status(403).json({ error: "You do not manage this store" });
    return;
  }

  const isWanted = (record: ActivityRecord): boolean => {
    if (record.orgId !== caller.orgId) return false;
    if (seenStoreIds !== null && (record.kind === "managers" || record.storeId === null || !seenStoreIds.has(record.storeId))) return false;
    if (store !== undefined && record.storeId !== store) return false;
    if (by !== undefined && record.byUserId !== by) return false;
    return kind === undefined || record.kind === kind;
  };

  // One store of this business reads its own index. Any other id (a deleted store) is looked for in this
  // business's own records only, so another business's store answers the same as one that never existed.
  const storeIndex = store !== undefined && orgStores.some((entry) => entry.storeId === store) ? store : null;
  const edge = cursor ? `${cursor[1]}#${cursor[2]}` : "~";
  const range = storeIndex
    ? {
        IndexName: "gsi1",
        KeyConditionExpression: "GSI1PK = :part AND GSI1SK BETWEEN :floor AND :edge",
        ExpressionAttributeValues: { ":part": activityStoreKey(storeIndex), ":floor": "0", ":edge": edge },
      }
    : {
        KeyConditionExpression: "PK = :part AND SK BETWEEN :floor AND :edge",
        ExpressionAttributeValues: { ":part": `ORG#${caller.orgId}`, ":floor": ACTIVITY_PREFIX, ":edge": `${ACTIVITY_PREFIX}${edge}` },
      };

  const entries: ActivityRecord[] = [];
  let nextBefore: string | null = null;
  let readCount = 0;
  let resumeKey: Record<string, unknown> | undefined;
  read: for (;;) {
    const page = await historyDocClient.send(
      new QueryCommand({ TableName: historyTableName, ...range, ScanIndexForward: false, Limit: READ_BATCH, ExclusiveStartKey: resumeKey }),
    );
    const records = (page.Items ?? []) as ActivityRecord[];
    for (const record of records) {
      // The range includes the last entry already shown
      if (cursor && record.at === cursor[1] && record.activityId === cursor[2]) continue;
      if (!isWanted(record)) continue;
      if (entries.length === ACTIVITY_PAGE_SIZE) {
        // There is at least one more
        nextBefore = cursorOf(entries[entries.length - 1]!);
        break read;
      }
      entries.push(record);
    }
    readCount += records.length;
    resumeKey = page.LastEvaluatedKey;
    if (!resumeKey) break;
    if (readCount >= READ_CEILING) {
      const last = records[records.length - 1];
      nextBefore = last ? cursorOf(last) : null;
      break;
    }
  }

  res.set("Cache-Control", "no-store").json({
    entries: entries.map(toEntryView),
    nextBefore,
    ...(cursor ? {} : { people: await readPeople(caller, seenStoreIds) }),
  });
});

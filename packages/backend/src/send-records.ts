import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { queryAllPages } from "./query-pages";

// What was sent to a payroll product, one item for each person and pay period, whatever the product is. Nothing here knows
// about Xero. The rule it keeps: before anything is sent for a person, their item says "sending" and holds what is about to
// go. If the answer never comes, it still says so, and whoever tries next has to look in the payroll product first.
//
// PK STORE#<storeId>, SK SEND#<product>#<accountId>#<from>#<staffId>. The account is the business in that product, so
// connecting a different one never reads as already sent.

const sendDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sendTableName = process.env.EEBRA_TABLE_NAME!;

// How long one call can take before "sending" means nobody knows
const CLAIM_MS = 30_000;

export interface SendRecord<Lines> {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  staffId: string;
  from: string;
  to: string;
  status: "waiting" | "sending" | "sent" | "failed" | "unsure";
  // Who it went to over there, and the hours, never an amount of money
  theirId: string;
  // Anyone else over there it was once meant for, before the match was changed
  pastIds?: string[];
  lines: Lines;
  hours: number;
  // The timesheet's id over there, once sent
  sentId: string | null;
  // The hours that product says it holds, when last looked at
  theirHours: number | null;
  // Why it failed, in words for the manager
  reason: string | null;
  // Goes up after a clear no, so a new try isn't taken for a repeat of the old one
  attempt: number;
  claimUntil: number;
  version: number;
  at: string;
  byEmail: string;
}

const prefixOf = (product: string, accountId: string, from: string) => `SEND#${product}#${accountId}#${from}#`;

export async function readSendRecords<Lines>(storeId: string, product: string, accountId: string, from: string): Promise<Map<string, SendRecord<Lines>>> {
  const found = await queryAllPages<SendRecord<Lines>>(sendDocClient, {
    TableName: sendTableName,
    KeyConditionExpression: "PK = :store AND begins_with(SK, :prefix)",
    ExpressionAttributeValues: { ":store": `STORE#${storeId}`, ":prefix": prefixOf(product, accountId, from) },
    ConsistentRead: true,
  });
  return new Map(found.map((record) => [record.staffId, record]));
}

// "sending" left behind by a call that never came back is the same as not knowing
export function stateNow(record: Pick<SendRecord<unknown>, "status" | "claimUntil">, now = Date.now()): SendRecord<unknown>["status"] {
  return record.status === "sending" && record.claimUntil <= now ? "unsure" : record.status;
}

export type SendChange<Lines> = Partial<Pick<SendRecord<Lines>, "status" | "theirId" | "lines" | "hours" | "sentId" | "theirHours" | "reason" | "attempt" | "claimUntil" | "to" | "byEmail">>;

export function newSendRecord<Lines>(place: { orgId: string; storeId: string; staffId: string; product: string; accountId: string; from: string; to: string }, start: { theirId: string; lines: Lines; hours: number; byEmail: string }): SendRecord<Lines> {
  return {
    PK: `STORE#${place.storeId}`,
    SK: `${prefixOf(place.product, place.accountId, place.from)}${place.staffId}`,
    orgId: place.orgId,
    storeId: place.storeId,
    staffId: place.staffId,
    from: place.from,
    to: place.to,
    status: "waiting",
    sentId: null,
    theirHours: null,
    reason: null,
    attempt: 1,
    claimUntil: 0,
    version: 0,
    at: new Date().toISOString(),
    ...start,
  };
}

// Saves a change only if nobody else changed this person's item since it was read. Null when somebody did, which is how a
// double tap, or two managers sending at once, ends up with one of them doing nothing.
export async function saveSendRecord<Lines>(record: SendRecord<Lines>, change: SendChange<Lines>): Promise<SendRecord<Lines> | null> {
  const next: SendRecord<Lines> = { ...record, ...change, version: record.version + 1, at: new Date().toISOString() };
  if (record.version > 0 && next.theirId !== record.theirId) next.pastIds = [...new Set([...(record.pastIds ?? []), record.theirId])];
  try {
    await sendDocClient.send(
      new PutCommand({
        TableName: sendTableName,
        Item: next,
        ...(record.version === 0
          ? { ConditionExpression: "attribute_not_exists(PK)" }
          : { ConditionExpression: "#version = :seen", ExpressionAttributeNames: { "#version": "version" }, ExpressionAttributeValues: { ":seen": record.version } }),
      }),
    );
    return next;
  } catch (caught) {
    if (caught instanceof ConditionalCheckFailedException) return null;
    throw caught;
  }
}

export const claimEnd = () => Date.now() + CLAIM_MS;

// ---------------------------------------------------------------- one sender for each person over there

// Two stores can be paid from the same business in that product, and someone can work in both. So before a timesheet goes to
// a person there, who sends it is written down once for everybody: PK SENDTO#<product>#<accountId>, SK <theirId>#<from>.
// It only counts while the sender's own item (above) says the timesheet went, is going, or may have, so nothing clears it
// until the store itself is deleted (forgetSenders).
interface SenderRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  storeName: string;
  staffId: string;
  at: number;
}

export interface Sender {
  orgId: string;
  storeId: string;
  storeName: string;
  staffId: string;
}

// mine: this store may send for this person. busy: someone else is starting right now. Otherwise who already did.
export type SenderAnswer = "mine" | "busy" | Sender;

const senderKey = (record: Pick<SendRecord<unknown>, "from">, product: string, accountId: string, theirId: string) => ({ PK: `SENDTO#${product}#${accountId}`, SK: `${theirId.toLowerCase()}#${record.from}` });

async function readSender(product: string, accountId: string, theirId: string, from: string): Promise<{ saved: SenderRecord | undefined; counts: boolean }> {
  const saved = (await sendDocClient.send(new GetCommand({ TableName: sendTableName, Key: senderKey({ from }, product, accountId, theirId), ConsistentRead: true }))).Item as SenderRecord | undefined;
  if (!saved) return { saved, counts: false };
  const key = { PK: `STORE#${saved.storeId}`, SK: `${prefixOf(product, accountId, from)}${saved.staffId}` };
  const theirs = (await sendDocClient.send(new GetCommand({ TableName: sendTableName, Key: key, ConsistentRead: true }))).Item as SendRecord<unknown> | undefined;
  const went = theirs !== undefined && theirs.theirId.toLowerCase() === theirId.toLowerCase() && ["sending", "sent", "unsure"].includes(stateNow(theirs));
  return { saved, counts: went };
}

// Who else sent this person's timesheet for the period, if anyone did
export async function otherSender(product: string, accountId: string, theirId: string, from: string, me: Pick<Sender, "storeId" | "staffId">): Promise<Sender | null> {
  const { saved, counts } = await readSender(product, accountId, theirId, from);
  return saved && counts && (saved.storeId !== me.storeId || saved.staffId !== me.staffId) ? saved : null;
}

export async function claimSender(product: string, accountId: string, theirId: string, from: string, me: Sender): Promise<SenderAnswer> {
  const { saved, counts } = await readSender(product, accountId, theirId, from);
  if (saved && (saved.storeId !== me.storeId || saved.staffId !== me.staffId)) {
    if (counts) return saved;
    // Written down a moment ago, and their own item comes next
    if (Date.now() - saved.at < CLAIM_MS) return "busy";
  }
  const item: SenderRecord = { ...senderKey({ from }, product, accountId, theirId), ...me, at: Math.max(Date.now(), (saved?.at ?? 0) + 1) };
  try {
    await sendDocClient.send(
      new PutCommand({
        TableName: sendTableName,
        Item: item,
        ...(saved ? { ConditionExpression: "#at = :seen", ExpressionAttributeNames: { "#at": "at" }, ExpressionAttributeValues: { ":seen": saved.at } } : { ConditionExpression: "attribute_not_exists(PK)" }),
      }),
    );
    return "mine";
  } catch (caught) {
    if (caught instanceof ConditionalCheckFailedException) return "busy";
    throw caught;
  }
}

// Part of deleting a store for good: these items sit outside the store's own partition, so they have to be found from the
// store's send items before those go. One that another store has taken over since is left alone.
export async function forgetSenders(storeId: string, items: Pick<SendRecord<unknown>, "SK" | "from" | "theirId" | "pastIds">[]): Promise<void> {
  const keys = items.flatMap((item) => {
    const [, product, accountId] = item.SK.split("#");
    return [item.theirId, ...(item.pastIds ?? [])].map((theirId) => senderKey(item, product!, accountId!, theirId));
  });
  await Promise.all(
    keys.map(async (Key) => {
      try {
        await sendDocClient.send(new DeleteCommand({ TableName: sendTableName, Key, ConditionExpression: "storeId = :store", ExpressionAttributeValues: { ":store": storeId } }));
      } catch (caught) {
        if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
      }
    }),
  );
}

import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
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

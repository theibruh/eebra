import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { ASKS_PER_DAY } from "@eebra/core/constants";
import type { TransactItem } from "./activity-log";

// PK STORE#<storeId>, SK ASK#<staffId>: a number that goes up with every new time off request or availability change for
// one person. Whoever saves one reads it first, checks the person's others, then puts the next number in the same
// transaction, so a double tap or two managers at once can't save two for the same days. It also counts what the
// person themselves sent today (UTC), cancelled ones included, so nobody can bury a manager's list.

const askDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const askTableName = process.env.EEBRA_TABLE_NAME!;

export interface AskState {
  version: number;
  // What the person sent themselves on `day`
  day: string;
  sent: number;
  // The request saved last, since the per person index can run a moment behind
  lastRequestSK: string | null;
}

export async function readAskState(storeId: string, staffId: string): Promise<AskState> {
  const today = new Date().toISOString().slice(0, 10);
  const found = await askDocClient.send(new GetCommand({ TableName: askTableName, Key: { PK: `STORE#${storeId}`, SK: `ASK#${staffId}` }, ConsistentRead: true }));
  const saved = found.Item as AskState | undefined;
  return { version: saved?.version ?? 0, day: today, sent: saved?.day === today ? saved.sent : 0, lastRequestSK: saved?.lastRequestSK ?? null };
}

export function askedTooMuch(state: AskState): boolean {
  return state.sent >= ASKS_PER_DAY;
}

export const ASKED_TOO_MUCH_MESSAGE = "You've sent a lot of requests today. Try again tomorrow, or talk to your manager.";
export const ASK_CLASH_MESSAGE = "Another request was just saved for the same person. Reload to see it";

export function askPut(state: AskState, person: { storeId: string; orgId: string; staffId: string }, ask: { bySelf: boolean; requestSK?: string }): TransactItem {
  return {
    Put: {
      TableName: askTableName,
      Item: {
        PK: `STORE#${person.storeId}`,
        SK: `ASK#${person.staffId}`,
        orgId: person.orgId,
        storeId: person.storeId,
        staffId: person.staffId,
        version: state.version + 1,
        day: state.day,
        sent: state.sent + (ask.bySelf ? 1 : 0),
        lastRequestSK: ask.requestSK ?? state.lastRequestSK,
      },
      ...(state.version === 0
        ? { ConditionExpression: "attribute_not_exists(PK)" }
        : { ConditionExpression: "#version = :seen", ExpressionAttributeNames: { "#version": "version" }, ExpressionAttributeValues: { ":seen": state.version } }),
    },
  };
}

// Refused because someone else saved one at the same moment
export function isAskClash(caught: unknown): boolean {
  return (
    caught instanceof TransactionCanceledException &&
    (caught.CancellationReasons ?? []).some((reason) => reason.Code === "ConditionalCheckFailed" || reason.Code === "TransactionConflict")
  );
}

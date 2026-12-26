import { Router } from "express";
import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { activityOf } from "@eebra/core/activity";
import { EMPTY_PAYROLL_MATCH, readPayrollMatch, type PayrollMatch } from "@eebra/core/myob-timesheets";
import { activityPut, saveTogether } from "../activity-log";
import { requireStoreAccess, readGatedStore, readGatedStoreId } from "../middleware/store-gate";
import { readBody } from "../route-helpers";

const matchDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const matchTableName = process.env.EEBRA_TABLE_NAME!;

const CHANGED_MESSAGE = "Someone else changed these a moment ago. Reload the page and try again";

// What a store's pay types and people are called in MYOB, for the timesheet file made in the browser on the Reports
// page (@eebra/core/myob-timesheets). One item per store: PK STORE#<storeId>, SK PAYROLL#MYOB. Names and employee
// numbers only, no money. Someone taken off the Staff list stays in it, since last week's file can still need them;
// it goes when the store is deleted.
interface PayrollMatchRecord extends PayrollMatch {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  updatedAt: string;
  updatedByEmail: string;
}

// Store scoped: GET and PUT /stores/:storeId/payroll-match. Owners reach every store, managers only theirs.
export const payrollMatchRouter = Router({ mergeParams: true });
payrollMatchRouter.use(requireStoreAccess);

function keyFor(storeId: string) {
  return { PK: `STORE#${storeId}`, SK: "PAYROLL#MYOB" };
}

payrollMatchRouter.get("/", async (_req, res) => {
  const found = await matchDocClient.send(new GetCommand({ TableName: matchTableName, Key: keyFor(readGatedStoreId(res)), ConsistentRead: true }));
  const record = found.Item as PayrollMatchRecord | undefined;
  res.json({
    match: record ? { payItems: record.payItems, people: record.people } : EMPTY_PAYROLL_MATCH,
    updatedAt: record?.updatedAt ?? null,
  });
});

// The whole match replaces the saved one, only if nobody saved another since it was read (expectUpdatedAt)
payrollMatchRouter.put("/", async (req, res) => {
  const body = readBody(req, res, ["match", "expectUpdatedAt"]);
  if (!body) return;
  const { expectUpdatedAt } = body;
  if (expectUpdatedAt !== null && typeof expectUpdatedAt !== "string") {
    res.status(400).json({ error: "expectUpdatedAt must be the time these were last saved, or null" });
    return;
  }
  const read = readPayrollMatch(body.match);
  if ("error" in read) {
    res.status(400).json({ error: read.error });
    return;
  }
  const storeId = readGatedStoreId(res);
  const caller = req.auth!;
  // For the history. The write below is refused unless this is still what is saved.
  const saved = (await matchDocClient.send(new GetCommand({ TableName: matchTableName, Key: keyFor(storeId), ConsistentRead: true }))).Item as PayrollMatchRecord | undefined;
  const now = new Date().toISOString();
  // Never the same stamp twice, even for two saves in one millisecond
  const updatedAt = expectUpdatedAt !== null && now <= expectUpdatedAt ? new Date(Date.parse(expectUpdatedAt) + 1 || Date.now()).toISOString() : now;
  const record: PayrollMatchRecord = { ...keyFor(storeId), orgId: caller.orgId, storeId, ...read.match, updatedAt, updatedByEmail: caller.email };
  try {
    await saveTogether([
      {
        Put: {
          TableName: matchTableName,
          Item: record,
          ...(expectUpdatedAt === null
            ? { ConditionExpression: "attribute_not_exists(PK)" }
            : { ConditionExpression: "updatedAt = :expected", ExpressionAttributeValues: { ":expected": expectUpdatedAt } }),
        },
      },
      activityPut(caller, readGatedStore(res), activityOf.payrollMatchSaved(saved ?? EMPTY_PAYROLL_MATCH, read.match), updatedAt),
    ]);
  } catch (caught) {
    if (!(caught instanceof TransactionCanceledException) || caught.CancellationReasons?.[0]?.Code !== "ConditionalCheckFailed") throw caught;
    res.status(409).json({ error: CHANGED_MESSAGE });
    return;
  }
  res.json({ match: read.match, updatedAt });
});

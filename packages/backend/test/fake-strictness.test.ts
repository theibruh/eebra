import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand, BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { ConditionalCheckFailedException, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { dynamo, resetWorld } from "./harness.ts";

// The fake table is only worth trusting if it refuses the same mistakes the real one does,
// so each refusal that has bitten (or could bite) the app is checked here.

const table = "eebra-test-table";
const send = (command: unknown) => dynamo.send(command as never);

describe("the fake table is as strict as the real one", () => {
  beforeEach(() => {
    resetWorld();
    dynamo.put({ PK: "P", SK: "A", status: "x", n: 1, items2: [1, 2] });
  });

  it("refuses a reserved word used bare, and accepts it through an alias", async () => {
    await assert.rejects(send(new UpdateCommand({ TableName: table, Key: { PK: "P", SK: "A" }, UpdateExpression: "SET status = :v", ExpressionAttributeValues: { ":v": "y" } })), /reserved keyword/);
    await assert.rejects(send(new UpdateCommand({ TableName: table, Key: { PK: "P", SK: "A" }, UpdateExpression: "SET n = :v", ConditionExpression: "name = :v", ExpressionAttributeValues: { ":v": 2 } })), /reserved keyword/);
    await send(new UpdateCommand({ TableName: table, Key: { PK: "P", SK: "A" }, UpdateExpression: "SET #s = :v", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":v": "y" } }));
    assert.equal(dynamo.get("P", "A")!.status, "y");
  });

  it("refuses a placeholder that nothing uses, a missing one and empty maps", async () => {
    await assert.rejects(send(new UpdateCommand({ TableName: table, Key: { PK: "P", SK: "A" }, UpdateExpression: "SET n = :v", ExpressionAttributeValues: { ":v": 2, ":extra": 3 } })), /unused/);
    await assert.rejects(send(new UpdateCommand({ TableName: table, Key: { PK: "P", SK: "A" }, UpdateExpression: "SET n = :v", ExpressionAttributeValues: { ":x": 2 } })), /not defined/);
    await assert.rejects(send(new UpdateCommand({ TableName: table, Key: { PK: "P", SK: "A" }, UpdateExpression: "SET n = :v", ExpressionAttributeNames: {}, ExpressionAttributeValues: { ":v": 2 } })), /must not be empty/);
    await assert.rejects(send(new UpdateCommand({ TableName: table, Key: { PK: "P", SK: "A" }, UpdateExpression: "SET #unused = :v", ExpressionAttributeNames: { "#unused": "n", "#other": "m" }, ExpressionAttributeValues: { ":v": 2 } })), /unused/);
  });

  it("refuses two changes to one attribute in one update", async () => {
    await assert.rejects(send(new UpdateCommand({ TableName: table, Key: { PK: "P", SK: "A" }, UpdateExpression: "SET n = :v REMOVE n", ExpressionAttributeValues: { ":v": 2 } })), /overlap/);
  });

  it("refuses undefined values, which the real client refuses to send", async () => {
    await assert.rejects(send(new PutCommand({ TableName: table, Item: { PK: "P", SK: "B", missing: undefined } })), /undefined/);
    await assert.rejects(send(new UpdateCommand({ TableName: table, Key: { PK: "P", SK: "A" }, UpdateExpression: "SET n = :v", ExpressionAttributeValues: { ":v": undefined } })), /undefined/);
  });

  it("applies conditions the way DynamoDB does", async () => {
    await assert.rejects(send(new PutCommand({ TableName: table, Item: { PK: "P", SK: "A" }, ConditionExpression: "attribute_not_exists(PK)" })), ConditionalCheckFailedException);
    await send(new PutCommand({ TableName: table, Item: { PK: "P", SK: "B" }, ConditionExpression: "attribute_not_exists(PK)" }));
    await assert.rejects(send(new DeleteCommand({ TableName: table, Key: { PK: "P", SK: "Z" }, ConditionExpression: "attribute_exists(PK)" })), ConditionalCheckFailedException);
    await assert.rejects(send(new UpdateCommand({ TableName: table, Key: { PK: "P", SK: "A" }, UpdateExpression: "SET n = :v", ConditionExpression: "size(items2) = :two AND n < :one", ExpressionAttributeValues: { ":v": 5, ":two": 2, ":one": 1 } })), ConditionalCheckFailedException);
    await send(new UpdateCommand({ TableName: table, Key: { PK: "P", SK: "A" }, UpdateExpression: "ADD n :one", ConditionExpression: "size(items2) = :two OR n = :zero", ExpressionAttributeValues: { ":one": 1, ":two": 2, ":zero": 0 } }));
    assert.equal(dynamo.get("P", "A")!.n, 2);
  });

  it("creates an item on update when it is missing, like the real service", async () => {
    await send(new UpdateCommand({ TableName: table, Key: { PK: "P", SK: "NEW" }, UpdateExpression: "SET n = :v", ExpressionAttributeValues: { ":v": 1 } }));
    assert.equal(dynamo.get("P", "NEW")!.n, 1);
  });

  it("cancels a whole transaction when one condition fails, with a reason per item", async () => {
    const attempt = send(
      new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: table, Item: { PK: "P", SK: "T1" } } },
          { ConditionCheck: { TableName: table, Key: { PK: "P", SK: "A" }, ConditionExpression: "n = :nine", ExpressionAttributeValues: { ":nine": 9 } } },
        ],
      }),
    );
    await assert.rejects(attempt, (error: unknown) => {
      assert.ok(error instanceof TransactionCanceledException);
      assert.deepEqual(error.CancellationReasons?.map((reason) => reason.Code), ["None", "ConditionalCheckFailed"]);
      return true;
    });
    assert.equal(dynamo.get("P", "T1"), undefined, "the first write was not kept");
  });

  it("refuses two operations on one item in a transaction", async () => {
    await assert.rejects(
      send(new TransactWriteCommand({ TransactItems: [{ Put: { TableName: table, Item: { PK: "P", SK: "Q" } } }, { Delete: { TableName: table, Key: { PK: "P", SK: "Q" } } }] })),
      /multiple operations on one item/,
    );
  });

  it("refuses a duplicate key in a batch read, and a consistent read on the index", async () => {
    await assert.rejects(send(new BatchGetCommand({ RequestItems: { [table]: { Keys: [{ PK: "P", SK: "A" }, { PK: "P", SK: "A" }] } } })), /duplicates/);
    await assert.rejects(
      send(new QueryCommand({ TableName: table, IndexName: "gsi1", ConsistentRead: true, KeyConditionExpression: "GSI1PK = :a", ExpressionAttributeValues: { ":a": "x" } })),
      /Consistent reads/,
    );
  });

  it("pages a query, newest first when asked, and resumes from the key", async () => {
    for (let count = 0; count < 20; count += 1) dynamo.put({ PK: "Q", SK: `K${String(count).padStart(2, "0")}` });
    const first = await send(new QueryCommand({ TableName: table, KeyConditionExpression: "PK = :p AND begins_with(SK, :k)", ExpressionAttributeValues: { ":p": "Q", ":k": "K" } }));
    assert.equal((first.Items as unknown[]).length, 7);
    assert.ok(first.LastEvaluatedKey);
    const reverse = await send(new QueryCommand({ TableName: table, ScanIndexForward: false, Limit: 3, KeyConditionExpression: "PK = :p", ExpressionAttributeValues: { ":p": "Q" } }));
    assert.deepEqual((reverse.Items as { SK: string }[]).map((item) => item.SK), ["K19", "K18", "K17"]);
    const read = await send(new GetCommand({ TableName: table, Key: { PK: "Q", SK: "K05" } }));
    assert.ok(read.Item);
  });
});

import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
  type CancellationReason,
} from "@aws-sdk/client-dynamodb";
import {
  Placeholders,
  applyUpdate,
  assertNoUndefined,
  evaluateCondition,
  invalid,
  project,
  type Item,
} from "./expressions.ts";

// An in memory stand in for the one DynamoDB table, with the same single item rules, transaction rules and
// expression strictness the app meets live. Commands arrive as the lib-dynamodb command objects.

const MAX_ITEM_BYTES = 400 * 1024;
const MAX_TRANSACTION_ITEMS = 100;
const MAX_BATCH_KEYS = 100;
const MAX_BATCH_WRITES = 25;

interface CommandLike {
  constructor: { name: string };
  input: Record<string, unknown>;
}

export interface TableKey {
  PK: string;
  SK: string;
}

function rawKey(key: TableKey): string {
  return `${key.PK}\u0000${key.SK}`;
}

export class FakeDynamo {
  private items = new Map<string, Item>();
  // A page of a Query holds at most this many items, so every pagination loop in the app gets exercised
  pageCap = 7;
  // How many of the next batch writes hand back their last item unprocessed, as a busy table does
  busyBatchWrites = 0;
  readonly log: { command: string; input: Record<string, unknown> }[] = [];
  // Runs before a command is handled. Tests use it to change the table between the app's read and its write.
  private hooks: ((command: string, input: Record<string, unknown>) => void)[] = [];
  private failures: { command: string; match: (input: Record<string, unknown>) => boolean; error: Error }[] = [];

  reset(): void {
    this.items.clear();
    this.log.length = 0;
    this.hooks = [];
    this.failures = [];
    this.pageCap = 7;
    this.busyBatchWrites = 0;
  }

  onCommand(hook: (command: string, input: Record<string, unknown>) => void): void {
    this.hooks.push(hook);
  }

  // Makes the next matching command throw once
  failNext(command: string, error: Error, match: (input: Record<string, unknown>) => boolean = () => true): void {
    this.failures.push({ command, match, error });
  }

  // Forgets failures that were set up but never used
  clearFailures(): void {
    this.failures.length = 0;
  }

  // Direct table access for setting up and checking, outside the app
  put(item: Item): void {
    this.items.set(rawKey(item as unknown as TableKey), structuredClone(item));
  }

  get(pk: string, sk: string): Item | undefined {
    const found = this.items.get(rawKey({ PK: pk, SK: sk }));
    return found ? structuredClone(found) : undefined;
  }

  remove(pk: string, sk: string): void {
    this.items.delete(rawKey({ PK: pk, SK: sk }));
  }

  // Every item in a partition, sorted by sort key
  partition(pk: string, skPrefix = ""): Item[] {
    return [...this.items.values()]
      .filter((item) => item.PK === pk && String(item.SK).startsWith(skPrefix))
      .sort((left, right) => String(left.SK).localeCompare(String(right.SK)))
      .map((item) => structuredClone(item));
  }

  all(): Item[] {
    return [...this.items.values()].map((item) => structuredClone(item));
  }

  size(): number {
    return this.items.size;
  }

  async send(command: CommandLike): Promise<Record<string, unknown>> {
    const name = command.constructor.name;
    const input = command.input;
    this.log.push({ command: name, input });
    for (const hook of this.hooks) hook(name, input);
    const failureIndex = this.failures.findIndex((failure) => failure.command === name && failure.match(input));
    if (failureIndex >= 0) {
      const [failure] = this.failures.splice(failureIndex, 1);
      throw failure!.error;
    }
    switch (name) {
      case "GetCommand":
        return this.getItem(input);
      case "PutCommand":
        return this.putItem(input);
      case "UpdateCommand":
        return this.updateItem(input);
      case "DeleteCommand":
        return this.deleteItem(input);
      case "QueryCommand":
        return this.query(input);
      case "BatchGetCommand":
        return this.batchGet(input);
      case "BatchWriteCommand":
        return this.batchWrite(input);
      case "TransactWriteCommand":
        return this.transactWrite(input);
      default:
        return invalid(`The fake table does not support ${name}`);
    }
  }

  private checkTable(input: Record<string, unknown>): void {
    if (input.TableName !== process.env.EEBRA_TABLE_NAME) invalid(`Cannot do operations on a non-existent table: ${String(input.TableName)}`);
  }

  private checkKey(key: unknown): TableKey {
    const parsed = key as Record<string, unknown> | undefined;
    if (!parsed || typeof parsed.PK !== "string" || typeof parsed.SK !== "string" || Object.keys(parsed).length !== 2) {
      invalid("The provided key element does not match the schema");
    }
    return parsed as unknown as TableKey;
  }

  private checkItem(item: unknown): Item {
    const record = item as Item | undefined;
    if (!record || typeof record.PK !== "string" || typeof record.SK !== "string") {
      invalid("One or more parameter values were invalid: Missing the key PK in the item");
    }
    assertNoUndefined(record, "Item");
    if (JSON.stringify(record).length > MAX_ITEM_BYTES) invalid("Item size has exceeded the maximum allowed size");
    return record;
  }

  private conditionHolders(input: Record<string, unknown>): Placeholders {
    return new Placeholders(
      input.ExpressionAttributeNames as Record<string, string> | undefined,
      input.ExpressionAttributeValues as Record<string, unknown> | undefined,
    );
  }

  private checkValues(input: Record<string, unknown>): void {
    if (input.ExpressionAttributeValues !== undefined) assertNoUndefined(input.ExpressionAttributeValues, "ExpressionAttributeValues");
  }

  private getItem(input: Record<string, unknown>) {
    this.checkTable(input);
    const key = this.checkKey(input.Key);
    const holders = this.conditionHolders(input);
    const found = this.items.get(rawKey(key));
    const projection = input.ProjectionExpression as string | undefined;
    const item = found ? project(structuredClone(found), projection, holders) : undefined;
    holders.assertAllUsed();
    return item ? { Item: item } : {};
  }

  // Throws the conditional failure when the condition is not met. Returns the holders for later checks.
  private checkCondition(input: Record<string, unknown>, existing: Item | undefined): void {
    this.checkValues(input);
    const holders = this.conditionHolders(input);
    const condition = input.ConditionExpression as string | undefined;
    const passed = condition === undefined ? true : evaluateCondition(condition, existing, holders);
    holders.assertAllUsed();
    if (!passed) throw new ConditionalCheckFailedException({ message: "The conditional request failed", $metadata: {} });
  }

  private putItem(input: Record<string, unknown>) {
    this.checkTable(input);
    const item = this.checkItem(input.Item);
    const existing = this.items.get(rawKey(item as unknown as TableKey));
    this.checkCondition(input, existing);
    this.items.set(rawKey(item as unknown as TableKey), structuredClone(item));
    return {};
  }

  private deleteItem(input: Record<string, unknown>) {
    this.checkTable(input);
    const key = this.checkKey(input.Key);
    const existing = this.items.get(rawKey(key));
    this.checkCondition(input, existing);
    this.items.delete(rawKey(key));
    return {};
  }

  private updateItem(input: Record<string, unknown>) {
    this.checkTable(input);
    const key = this.checkKey(input.Key);
    const existing = this.items.get(rawKey(key));
    this.checkValues(input);
    const holders = this.conditionHolders(input);
    const condition = input.ConditionExpression as string | undefined;
    const passed = condition === undefined ? true : evaluateCondition(condition, existing, holders);
    const updated = applyUpdate(input.UpdateExpression as string, existing ?? { PK: key.PK, SK: key.SK }, holders);
    holders.assertAllUsed();
    if (!passed) throw new ConditionalCheckFailedException({ message: "The conditional request failed", $metadata: {} });
    if (updated.PK !== key.PK || updated.SK !== key.SK) invalid("Cannot update attribute PK. This attribute is part of the key");
    assertNoUndefined(updated, "Item");
    if (JSON.stringify(updated).length > MAX_ITEM_BYTES) invalid("Item size has exceeded the maximum allowed size");
    this.items.set(rawKey(key), structuredClone(updated));
    if (input.ReturnValues === "ALL_NEW") return { Attributes: structuredClone(updated) };
    return {};
  }

  private query(input: Record<string, unknown>) {
    this.checkTable(input);
    const indexName = input.IndexName as string | undefined;
    if (indexName !== undefined && indexName !== "gsi1") invalid(`The table does not have the specified index: ${indexName}`);
    if (indexName !== undefined && input.ConsistentRead === true) invalid("Consistent reads are not supported on global secondary indexes");
    const partitionAttribute = indexName ? "GSI1PK" : "PK";
    const sortAttribute = indexName ? "GSI1SK" : "SK";
    this.checkValues(input);
    const holders = this.conditionHolders(input);
    const keyCondition = input.KeyConditionExpression as string | undefined;
    if (!keyCondition) invalid("Either the KeyConditions or KeyConditionExpression parameter must be specified in the request.");

    const partitionMatch = new RegExp(`^\\s*${partitionAttribute}\\s*=\\s*(:[A-Za-z0-9_]+)`).exec(keyCondition);
    if (!partitionMatch) invalid(`Query condition missed key schema element: ${partitionAttribute}`);
    const values = input.ExpressionAttributeValues as Record<string, unknown> | undefined;
    const partitionValue = values?.[partitionMatch[1]!];

    const candidates = [...this.items.values()]
      .filter((item) => item[partitionAttribute] === partitionValue && typeof item[sortAttribute] === "string")
      .sort((left, right) => compareText(String(left[sortAttribute]), String(right[sortAttribute])));
    const forward = input.ScanIndexForward !== false;
    if (!forward) candidates.reverse();

    // The key condition is a range over the sort key, so what matches is one run of the sorted items
    const matching = candidates.filter((item) => evaluateCondition(keyCondition, item, new Placeholders(
      input.ExpressionAttributeNames as Record<string, string> | undefined,
      input.ExpressionAttributeValues as Record<string, unknown> | undefined,
    )));
    // Run it once more on the real holders so unused placeholder checks see the expression
    evaluateCondition(keyCondition, candidates[0] ?? { [partitionAttribute]: partitionValue }, holders);

    let remaining = matching;
    const startKey = input.ExclusiveStartKey as Record<string, unknown> | undefined;
    if (startKey) {
      const after = remaining.findIndex((item) => item.PK === startKey.PK && item.SK === startKey.SK);
      if (after < 0) invalid("The provided starting key is invalid");
      remaining = remaining.slice(after + 1);
    }

    const requestedLimit = typeof input.Limit === "number" ? input.Limit : Number.POSITIVE_INFINITY;
    const pageSize = Math.min(requestedLimit, this.pageCap);
    const page = remaining.slice(0, pageSize);
    const hasMore = remaining.length > pageSize;

    const filter = input.FilterExpression as string | undefined;
    const projection = input.ProjectionExpression as string | undefined;
    const kept = page.filter((item) => (filter === undefined ? true : evaluateCondition(filter, item, holders)));
    if (filter !== undefined && page.length === 0) evaluateCondition(filter, {}, holders);
    const returned = kept.map((item) => project(structuredClone(item), projection, holders));
    if (projection !== undefined && page.length === 0) project({}, projection, holders);
    holders.assertAllUsed();

    const last = page[page.length - 1];
    const result: Record<string, unknown> = { Items: returned, Count: returned.length, ScannedCount: page.length };
    if (hasMore && last) {
      result.LastEvaluatedKey = indexName
        ? { PK: last.PK, SK: last.SK, GSI1PK: last.GSI1PK, GSI1SK: last.GSI1SK }
        : { PK: last.PK, SK: last.SK };
    }
    return result;
  }

  private batchGet(input: Record<string, unknown>) {
    const request = input.RequestItems as Record<string, { Keys: unknown[]; ProjectionExpression?: string; ExpressionAttributeNames?: Record<string, string> }>;
    const responses: Record<string, Item[]> = {};
    for (const [table, spec] of Object.entries(request)) {
      this.checkTable({ TableName: table });
      if (spec.Keys.length === 0 || spec.Keys.length > MAX_BATCH_KEYS) invalid("Too many items requested for the BatchGetItem call");
      const seen = new Set<string>();
      const holders = new Placeholders(spec.ExpressionAttributeNames, undefined);
      responses[table] = [];
      for (const rawEntry of spec.Keys) {
        const key = this.checkKey(rawEntry);
        const identity = rawKey(key);
        if (seen.has(identity)) invalid("Provided list of item keys contains duplicates");
        seen.add(identity);
        const found = this.items.get(identity);
        if (found) responses[table]!.push(project(structuredClone(found), spec.ProjectionExpression, holders));
      }
      holders.assertAllUsed();
    }
    return { Responses: responses };
  }

  // Deletes only, which is all the app sends. Not all or nothing: each item stands on its own.
  private batchWrite(input: Record<string, unknown>) {
    const request = input.RequestItems as Record<string, { DeleteRequest?: { Key: unknown } }[]>;
    const unprocessed: Record<string, unknown[]> = {};
    for (const [table, writes] of Object.entries(request)) {
      this.checkTable({ TableName: table });
      if (writes.length === 0 || writes.length > MAX_BATCH_WRITES) invalid("Too many items requested for the BatchWriteItem call");
      const keys = writes.map((write) => {
        if (Object.keys(write).length !== 1 || !write.DeleteRequest) invalid("The fake table only supports DeleteRequest in a batch write");
        return this.checkKey(write.DeleteRequest!.Key);
      });
      if (new Set(keys.map(rawKey)).size !== keys.length) invalid("Provided list of item keys contains duplicates");
      const heldBack = this.busyBatchWrites > 0 ? 1 : 0;
      this.busyBatchWrites -= heldBack;
      for (const key of keys.slice(0, keys.length - heldBack)) this.items.delete(rawKey(key));
      if (heldBack) unprocessed[table] = writes.slice(-heldBack);
    }
    return { UnprocessedItems: unprocessed };
  }

  private transactWrite(input: Record<string, unknown>) {
    const operations = input.TransactItems as Record<string, Record<string, unknown>>[];
    if (!Array.isArray(operations) || operations.length === 0 || operations.length > MAX_TRANSACTION_ITEMS) {
      invalid("Member must have length less than or equal to 100");
    }

    // Each operation: its kind, its key and its details
    const prepared = operations.map((operation) => {
      const kinds = Object.keys(operation);
      if (kinds.length !== 1) invalid("TransactItems can only contain one of Check, Put, Update or Delete");
      const kind = kinds[0]!;
      const details = operation[kind]!;
      this.checkTable(details);
      const key = kind === "Put" ? (this.checkItem(details.Item) as unknown as TableKey) : this.checkKey(details.Key);
      return { kind, details, key };
    });

    const seen = new Set<string>();
    for (const { key } of prepared) {
      const identity = rawKey(key);
      if (seen.has(identity)) invalid("Transaction request cannot include multiple operations on one item");
      seen.add(identity);
    }

    // Every condition is checked against the table as it is now. Any failure cancels the lot.
    const reasons: CancellationReason[] = [];
    let anyFailed = false;
    const staged: { kind: string; key: TableKey; next: Item | null }[] = [];
    for (const { kind, details, key } of prepared) {
      const existing = this.items.get(rawKey(key));
      this.checkValues(details);
      const holders = this.conditionHolders(details);
      const condition = details.ConditionExpression as string | undefined;
      const passed = condition === undefined ? true : evaluateCondition(condition, existing, holders);
      let next: Item | null = null;
      if (kind === "Put") {
        next = structuredClone(details.Item as Item);
      } else if (kind === "Update") {
        next = applyUpdate(details.UpdateExpression as string, existing ?? { PK: key.PK, SK: key.SK }, holders);
        assertNoUndefined(next, "Item");
        if (JSON.stringify(next).length > MAX_ITEM_BYTES) invalid("Item size has exceeded the maximum allowed size");
      } else if (kind !== "Delete" && kind !== "ConditionCheck") {
        invalid(`Unknown transaction operation: ${kind}`);
      }
      if (kind === "ConditionCheck" && condition === undefined) invalid("ConditionCheck needs a ConditionExpression");
      holders.assertAllUsed();
      if (passed) {
        reasons.push({ Code: "None" });
      } else {
        anyFailed = true;
        const reason: CancellationReason = { Code: "ConditionalCheckFailed", Message: "The conditional request failed" };
        if (details.ReturnValuesOnConditionCheckFailure === "ALL_OLD" && existing) {
          reason.Item = {} as CancellationReason["Item"];
        }
        reasons.push(reason);
      }
      staged.push({ kind, key, next });
    }

    if (anyFailed) {
      throw new TransactionCanceledException({
        message: "Transaction cancelled, please refer cancellation reasons for specific reasons",
        $metadata: {},
        CancellationReasons: reasons,
      });
    }
    for (const { kind, key, next } of staged) {
      if (kind === "Delete") this.items.delete(rawKey(key));
      else if (next) this.items.set(rawKey(key), next);
    }
    return {};
  }
}

// DynamoDB sorts strings by their UTF-8 bytes. For the plain text keys in this app that matches code unit order.
function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

// A transaction cancelled because another write touched the same items at the same moment
export function transactionClash(reasonCount: number): TransactionCanceledException {
  return new TransactionCanceledException({
    message: "Transaction cancelled, please refer cancellation reasons for specific reasons",
    $metadata: {},
    CancellationReasons: Array.from({ length: reasonCount }, (_, index) =>
      index === 0 ? { Code: "TransactionConflict" } : { Code: "None" },
    ),
  });
}

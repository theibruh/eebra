import { QueryCommand, type DynamoDBDocumentClient, type QueryCommandInput } from "@aws-sdk/lib-dynamodb";

// Follows every page of a Query, so a long list is never cut short. DynamoDB hands back at most 1 MB a page.
export async function queryAllPages<Item>(client: DynamoDBDocumentClient, input: QueryCommandInput): Promise<Item[]> {
  const items: Item[] = [];
  let resumeKey: Record<string, unknown> | undefined;
  do {
    const page = await client.send(new QueryCommand({ ...input, ExclusiveStartKey: resumeKey }));
    items.push(...((page.Items ?? []) as Item[]));
    resumeKey = page.LastEvaluatedKey;
  } while (resumeKey);
  return items;
}

// The first `ceiling` items of a Query, following pages until it has them. Limit alone isn't enough: a page can end
// early at 1 MB, which would quietly cut the list short.
export async function queryUpTo<Item>(client: DynamoDBDocumentClient, input: QueryCommandInput, ceiling: number): Promise<Item[]> {
  const items: Item[] = [];
  let resumeKey: Record<string, unknown> | undefined;
  do {
    const page = await client.send(new QueryCommand({ ...input, Limit: ceiling - items.length, ExclusiveStartKey: resumeKey }));
    items.push(...((page.Items ?? []) as Item[]));
    resumeKey = page.LastEvaluatedKey;
  } while (resumeKey && items.length < ceiling);
  return items;
}

// True when a partition already holds `ceiling` items under a prefix. Two people adding at once can end one past it,
// which is fine for a limit that only stops a list growing without end.
export async function holdsAtLeast(client: DynamoDBDocumentClient, tableName: string, partition: string, prefix: string, ceiling: number): Promise<boolean> {
  const keys = await queryUpTo<{ SK: string }>(
    client,
    {
      TableName: tableName,
      KeyConditionExpression: "PK = :partition AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":partition": partition, ":prefix": prefix },
      ProjectionExpression: "SK",
    },
    ceiling,
  );
  return keys.length >= ceiling;
}

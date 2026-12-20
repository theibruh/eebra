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

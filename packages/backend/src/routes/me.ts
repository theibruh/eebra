import { Router } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";

const meDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const meTableName = process.env.EEBRA_TABLE_NAME!;

// Finds the org's one owner, so managers know who to ask. Null if the org somehow has none
async function readOwnerEmail(orgId: string): Promise<string | null> {
  let startKey: Record<string, unknown> | undefined;
  do {
    const found = await meDocClient.send(
      new QueryCommand({
        TableName: meTableName,
        KeyConditionExpression: "PK = :orgPartition AND begins_with(SK, :userPrefix)",
        FilterExpression: "#role = :owner",
        ExpressionAttributeNames: { "#role": "role" },
        ExpressionAttributeValues: { ":orgPartition": `ORG#${orgId}`, ":userPrefix": "USER#", ":owner": "owner" },
        ProjectionExpression: "email",
        ExclusiveStartKey: startKey,
      }),
    );
    const owner = found.Items?.[0];
    if (owner && typeof owner.email === "string") {
      return owner.email;
    }
    startKey = found.LastEvaluatedKey;
  } while (startKey);
  return null;
}

export const meRouter = Router();

meRouter.get("/", async (req, res) => {
  const authContext = req.auth!;
  // Owners are their own owner, which saves a read
  const ownerEmail = authContext.role === "owner" ? authContext.email : await readOwnerEmail(authContext.orgId);
  res.json({
    orgId: authContext.orgId,
    userId: authContext.userId,
    email: authContext.email,
    role: authContext.role,
    storeIds: authContext.storeIds,
    ownerEmail,
  });
});

import { CognitoJwtVerifier } from "aws-jwt-verify";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { Request, Response, NextFunction } from "express";
import type { UserRecord } from "@eebra/core/types";
import { readSeenTips } from "@eebra/core/first-time-help";

const jwtVerifier = CognitoJwtVerifier.create({
  userPoolId: process.env.USER_POOL_ID!,
  tokenUse: "access",
  clientId: process.env.USER_POOL_CLIENT_ID!,
});

const rawClient = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(rawClient);
const tableName = process.env.EEBRA_TABLE_NAME!;

export async function authGuard(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.header("authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Missing bearer token" });
      return;
    }

    const token = authHeader.substring(7);

    let payload;
    try {
      payload = await jwtVerifier.verify(token);
    } catch {
      res.status(401).json({ error: "Invalid token" });
      return;
    }

    const cognitoSub = payload.sub;

    const queryResult = await docClient.send(
      new QueryCommand({
        TableName: tableName,
        IndexName: "gsi1",
        KeyConditionExpression: "GSI1PK = :sub AND GSI1SK = :userSort",
        ExpressionAttributeValues: {
          ":sub": `SUB#${cognitoSub}`,
          ":userSort": "USER",
        },
      })
    );

    const userRecord = queryResult.Items?.[0] as UserRecord | undefined;
    if (!userRecord) {
      res.status(403).json({ error: "User not provisioned in database" });
      return;
    }

    req.auth = {
      orgId: userRecord.orgId,
      userId: userRecord.userId,
      cognitoSub: userRecord.cognitoSub,
      email: userRecord.email,
      role: userRecord.role,
      storeIds: userRecord.storeIds,
      // Older records have no links, which means none
      staffLinks: userRecord.staffLinks ?? [],
      // Given by the owner, and read from the login record on every request
      adminAccess: userRecord.role === "manager" && userRecord.adminAccess === true,
      firstSignedInAt: userRecord.firstSignedInAt ?? null,
      seenTips: readSeenTips(userRecord.seenTips),
      showTips: userRecord.showTips !== false,
      homeStoreId: userRecord.homeStoreId ?? null,
    };

    next();
  } catch (err) {
    next(err);
  }
}
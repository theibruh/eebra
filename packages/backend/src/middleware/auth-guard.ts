import { CognitoJwtVerifier } from "aws-jwt-verify";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { Request, Response, NextFunction } from "express";
import type { UserRecord } from "@eebra/core/types";
import { ACCOUNT_CLOSED_MESSAGE, ACCOUNT_DELETING_MESSAGE, ACCOUNT_READ_ONLY_MESSAGE } from "@eebra/core/account-closing";
import { readSeenTips } from "@eebra/core/first-time-help";
import { stripeSettings } from "../stripe/settings";

const jwtVerifier = CognitoJwtVerifier.create({
  userPoolId: process.env.USER_POOL_ID!,
  tokenUse: "access",
  clientId: process.env.USER_POOL_CLIENT_ID!,
});

const rawClient = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(rawClient);
const tableName = process.env.EEBRA_TABLE_NAME!;

// All a closed account's owner can still send. Everything else they do there is reading.
const OPEN_WHILE_CLOSED = /^\/(account\/(close|reopen)|billing\/[a-z/]+)$/;
// And all an owner can send before their card is saved and the trial begins
const OPEN_BEFORE_TRIAL = /^\/(me|account|billing)\//;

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

    // Read fresh every time, so closing the account stops everyone at once
    const orgLookup = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: { PK: `ORG#${userRecord.orgId}`, SK: "META" },
        ProjectionExpression: "createdAt, closedAt, purgingSince, billingStartedAt",
        ConsistentRead: true,
      })
    );
    const org = orgLookup.Item as { createdAt?: string; closedAt?: string; purgingSince?: string; billingStartedAt?: string } | undefined;
    // Sign up makes both together, so a sign in without its business is one that was just deleted
    if (!org) {
      res.status(403).json({ error: "User not provisioned in database" });
      return;
    }
    if (org.closedAt) {
      const refuse = (error: string) => res.status(403).json({ error, accountClosed: true });
      if (userRecord.role !== "owner") {
        refuse(ACCOUNT_CLOSED_MESSAGE);
        return;
      }
      if (org.purgingSince) {
        refuse(ACCOUNT_DELETING_MESSAGE);
        return;
      }
      if (req.method !== "GET" && !OPEN_WHILE_CLOSED.test(req.originalUrl.split("?")[0]!)) {
        refuse(ACCOUNT_READ_ONLY_MESSAGE);
        return;
      }
    }

    // Their team can't exist yet, so only the owner is asked
    if (userRecord.role === "owner" && !org.closedAt && !org.billingStartedAt && req.method !== "GET" && stripeSettings() && !OPEN_BEFORE_TRIAL.test(req.originalUrl)) {
      res.status(403).json({ error: "Add a card to start your free trial first", cardNeeded: true });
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
      agreedTerms: userRecord.agreedTerms?.version ?? null,
      seenNotice: userRecord.seenNotice?.version ?? null,
      orgCreatedAt: org.createdAt ?? null,
      accountClosedAt: org.closedAt ?? null,
    };

    next();
  } catch (err) {
    next(err);
  }
}
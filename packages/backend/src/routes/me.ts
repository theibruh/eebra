import { Router } from "express";
import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { BatchGetCommand, DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { AuthenticatedContext, StaffLink } from "@eebra/core/types";

const meDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const meTableName = process.env.EEBRA_TABLE_NAME!;

// The old way: look through the org's logins for the owner. Only runs once per org, for orgs made
// before the owner's email was saved on the org record.
async function findOwnerEmail(orgId: string): Promise<string | null> {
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

// One read of the org record. Older orgs get the email saved there the first time, so later calls stay one read.
async function readOwnerEmail(orgId: string): Promise<string | null> {
  const meta = await meDocClient.send(
    new GetCommand({ TableName: meTableName, Key: { PK: `ORG#${orgId}`, SK: "META" }, ProjectionExpression: "ownerEmail" }),
  );
  const saved = meta.Item?.ownerEmail;
  if (typeof saved === "string") return saved;

  const found = await findOwnerEmail(orgId);
  if (found) {
    await meDocClient
      .send(
        new UpdateCommand({
          TableName: meTableName,
          Key: { PK: `ORG#${orgId}`, SK: "META" },
          UpdateExpression: "SET ownerEmail = :email",
          ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(ownerEmail)",
          ExpressionAttributeValues: { ":email": found },
        }),
      )
      .catch((err: unknown) => {
        if (!(err instanceof ConditionalCheckFailedException)) console.error("Could not save the owner email:", err);
      });
  }
  return found;
}

// Getting this far means they chose their own password, so an invited person is now active
async function recordFirstSignIn(auth: AuthenticatedContext): Promise<void> {
  if (auth.firstSignedInAt) return;
  await meDocClient
    .send(
      new UpdateCommand({
        TableName: meTableName,
        Key: { PK: `ORG#${auth.orgId}`, SK: `USER#${auth.userId}` },
        UpdateExpression: "SET firstSignedInAt = :now",
        ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(firstSignedInAt)",
        ExpressionAttributeValues: { ":now": new Date().toISOString() },
      }),
    )
    .catch((err: unknown) => {
      if (!(err instanceof ConditionalCheckFailedException)) console.error("Could not record the first sign in:", err);
    });
}

interface StaffPlace {
  storeId: string;
  storeName: string;
  staffId: string;
  fullName: string;
}

// The stores this login works at as staff, with the store's name and their name there.
// An entry that was deleted, or now points at another login, is left out.
async function readStaffPlaces(auth: AuthenticatedContext): Promise<StaffPlace[]> {
  const links: StaffLink[] = auth.staffLinks.slice(0, 50);
  if (links.length === 0) return [];
  // BatchGetItem refuses the same key twice, and several links can share a store
  const keyByIdentity = new Map<string, Record<string, unknown>>();
  for (const link of links) {
    keyByIdentity.set(`ORG#${auth.orgId}|STORE#${link.storeId}`, { PK: `ORG#${auth.orgId}`, SK: `STORE#${link.storeId}` });
    keyByIdentity.set(`STORE#${link.storeId}|STAFF#${link.staffId}`, { PK: `STORE#${link.storeId}`, SK: `STAFF#${link.staffId}` });
  }
  const keys = [...keyByIdentity.values()];
  const items: Record<string, unknown>[] = [];
  let pending: Record<string, unknown>[] | undefined = keys;
  while (pending && pending.length > 0) {
    const batch = await meDocClient.send(
      new BatchGetCommand({
        RequestItems: {
          [meTableName]: {
            Keys: pending,
            ProjectionExpression: "PK, SK, #storeName, fullName, userId",
            ExpressionAttributeNames: { "#storeName": "name" },
          },
        },
      }),
    );
    items.push(...(batch.Responses?.[meTableName] ?? []));
    pending = batch.UnprocessedKeys?.[meTableName]?.Keys as Record<string, unknown>[] | undefined;
  }
  const byKey = new Map(items.map((item) => [`${item.PK as string}|${item.SK as string}`, item]));

  const places: StaffPlace[] = [];
  for (const link of links) {
    const store = byKey.get(`ORG#${auth.orgId}|STORE#${link.storeId}`);
    const staff = byKey.get(`STORE#${link.storeId}|STAFF#${link.staffId}`);
    if (!store || !staff || staff.userId !== auth.userId) continue;
    places.push({ storeId: link.storeId, storeName: store.name as string, staffId: link.staffId, fullName: staff.fullName as string });
  }
  return places.sort((left, right) => left.storeName.localeCompare(right.storeName));
}

export const meRouter = Router();

meRouter.get("/", async (req, res) => {
  const authContext = req.auth!;
  // Owners are their own owner, which saves a read
  const [ownerEmail, staffPlaces] = await Promise.all([
    authContext.role === "owner" ? Promise.resolve(authContext.email) : readOwnerEmail(authContext.orgId),
    readStaffPlaces(authContext),
    recordFirstSignIn(authContext),
  ]);
  res.json({
    orgId: authContext.orgId,
    userId: authContext.userId,
    email: authContext.email,
    role: authContext.role,
    storeIds: authContext.storeIds,
    ownerEmail,
    // Where they work as staff. Empty for owners and managers who don't also work shifts.
    staffPlaces,
  });
});

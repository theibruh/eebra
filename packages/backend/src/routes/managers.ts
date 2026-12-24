import { describeError } from "../safe-log";
import { Router, type Request, type Response, type NextFunction } from "express";
import { DynamoDBClient, ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  UsernameExistsException,
  UserNotFoundException,
  LimitExceededException,
  TooManyRequestsException,
} from "@aws-sdk/client-cognito-identity-provider";
import { isRemovedStore } from "@eebra/core/store-removal";
import type { UserRecord } from "@eebra/core/types";
import { MANAGER_CEILING, SUPPORT_EMAIL } from "@eebra/core/constants";
import { listStoresEvenRemoved } from "../live-stores";
import { queryAllPages } from "../query-pages";
import {
  clearLinksOfDeletedLogin,
  deleteCognitoLogin,
  findLoginByEmail,
  isTransactionRefusal,
  LOGIN_NOT_DELETING,
  loginHoldOver,
} from "../staff-logins";

const managerDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const managerTableName = process.env.EEBRA_TABLE_NAME!;
const cognito = new CognitoIdentityProviderClient({});
const userPoolId = process.env.USER_POOL_ID!;

// Cognito status reads run this many at a time so a big org doesn't get throttled
const STATUS_BATCH = 10;
const EMAIL_CEILING = 254;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STORE_ID_SHAPE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
// Manager user IDs are Cognito subs, which are UUIDs rather than ULIDs
const USER_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type ManagerStatus = "invited" | "active" | "missing";

interface ManagerView {
  userId: string;
  email: string;
  storeIds: string[];
  status: ManagerStatus;
  invitedAt: string;
}

// removedStoreIds: the org's removed stores, which nobody can pick but a manager keeps for a restore
type StoreIdsOutcome = { ok: true; storeIds: string[]; removedStoreIds: Set<string> } | { ok: false; message: string };

function ownersOnly(req: Request, res: Response, next: NextFunction): void {
  if (req.auth?.role !== "owner") {
    res.status(403).json({ error: "Only owners can manage managers" });
    return;
  }
  next();
}

function readUserIdParam(req: Request): string | undefined {
  const rawUserId = req.params.userId;
  if (typeof rawUserId !== "string" || !USER_ID_SHAPE.test(rawUserId)) {
    return undefined;
  }
  return rawUserId;
}

async function readRemovedStoreIds(orgId: string): Promise<Set<string>> {
  return new Set((await listStoresEvenRemoved(orgId)).filter(isRemovedStore).map((store) => store.storeId));
}

// The list must name at least one store, each a store in the caller's org that isn't removed, with no repeats
async function readStoreIds(orgId: string, raw: unknown): Promise<StoreIdsOutcome> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, message: "Pick at least one store" };
  }
  if (!raw.every((entry) => typeof entry === "string" && STORE_ID_SHAPE.test(entry))) {
    return { ok: false, message: "Invalid store id" };
  }
  const wanted = [...new Set(raw as string[])];

  const orgStores = await listStoresEvenRemoved(orgId);
  const removedStoreIds = new Set(orgStores.filter(isRemovedStore).map((store) => store.storeId));
  if (wanted.some((storeId) => removedStoreIds.has(storeId))) {
    return { ok: false, message: "One of those stores was removed. Reload and pick again" };
  }
  const orgStoreIds = new Set(orgStores.map((store) => store.storeId));
  if (!wanted.every((storeId) => orgStoreIds.has(storeId))) {
    return { ok: false, message: "One of those stores is not in your organisation" };
  }
  return { ok: true, storeIds: wanted, removedStoreIds };
}

// Pages through every user in the org, so the count stays right as orgs grow
async function listOrgManagers(orgId: string): Promise<UserRecord[]> {
  const users = await queryAllPages<UserRecord>(managerDocClient, {
    TableName: managerTableName,
    KeyConditionExpression: "PK = :orgPartition AND begins_with(SK, :userPrefix)",
    ExpressionAttributeValues: { ":orgPartition": `ORG#${orgId}`, ":userPrefix": "USER#" },
  });
  return users.filter((record) => record.role === "manager");
}

async function readStatusesInBatches(managers: UserRecord[]): Promise<ManagerStatus[]> {
  const statuses: ManagerStatus[] = [];
  for (let start = 0; start < managers.length; start += STATUS_BATCH) {
    const batch = managers.slice(start, start + STATUS_BATCH);
    statuses.push(...(await Promise.all(batch.map((record) => readCognitoStatus(record)))));
  }
  return statuses;
}

// Reads the manager's org item, and only counts it when it really is a manager
async function readOrgManager(orgId: string, userId: string): Promise<UserRecord | undefined> {
  const found = await managerDocClient.send(
    new GetCommand({
      TableName: managerTableName,
      Key: { PK: `ORG#${orgId}`, SK: `USER#${userId}` },
      ConsistentRead: true,
    }),
  );
  const record = found.Item as UserRecord | undefined;
  return record?.role === "manager" ? record : undefined;
}

// Invited until they choose their own password on first sign in
async function readCognitoStatus(manager: Pick<UserRecord, "email" | "cognitoSub">): Promise<ManagerStatus> {
  try {
    const found = await cognito.send(new AdminGetUserCommand({ UserPoolId: userPoolId, Username: manager.email }));
    // The email now belongs to a newer account, maybe another business's, so this manager's own sign in is gone
    if (found.UserAttributes?.find((attribute) => attribute.Name === "sub")?.Value !== manager.cognitoSub) return "missing";
    return found.UserStatus === "FORCE_CHANGE_PASSWORD" ? "invited" : "active";
  } catch (err) {
    if (err instanceof UserNotFoundException) {
      return "missing";
    }
    throw err;
  }
}

// A removed store stays on the manager's record, so a restore gives it back, but is never shown
function toManagerView(record: UserRecord, status: ManagerStatus, removedStoreIds: ReadonlySet<string>): ManagerView {
  return {
    userId: record.userId,
    email: record.email,
    storeIds: record.storeIds.filter((storeId) => !removedStoreIds.has(storeId)),
    status,
    invitedAt: record.createdAt,
  };
}

export const managersRouter = Router();
managersRouter.use(ownersOnly);

managersRouter.get("/", async (req, res) => {
  const [managers, removedStoreIds] = await Promise.all([listOrgManagers(req.auth!.orgId), readRemovedStoreIds(req.auth!.orgId)]);
  const statuses = await readStatusesInBatches(managers);
  const views = managers.map((record, index) => toManagerView(record, statuses[index] ?? "missing", removedStoreIds));
  views.sort((left, right) => left.email.localeCompare(right.email));
  res.json({ managers: views });
});

managersRouter.post("/", async (req, res) => {
  const caller = req.auth!;
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    res.status(400).json({ error: "Send a JSON object" });
    return;
  }
  const fields = body as Record<string, unknown>;

  const rawEmail = fields.email;
  const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
  if (!email || email.length > EMAIL_CEILING || !EMAIL_SHAPE.test(email)) {
    res.status(400).json({ error: "Enter a valid email address" });
    return;
  }

  const storeOutcome = await readStoreIds(caller.orgId, fields.storeIds);
  if (!storeOutcome.ok) {
    res.status(400).json({ error: storeOutcome.message });
    return;
  }

  const existing = await listOrgManagers(caller.orgId);
  if (existing.length >= MANAGER_CEILING) {
    res.status(409).json({
      error: `An organisation can have up to ${MANAGER_CEILING} managers. To add more, contact Eebra support at ${SUPPORT_EMAIL}`,
    });
    return;
  }

  // An email that already signs in here as staff becomes a manager: same login and password,
  // their shift links stay, no email is sent, and the staff count goes down by one
  const existingLogin = await findLoginByEmail(email);
  if (existingLogin !== null && existingLogin !== "noRecord") {
    if (existingLogin.orgId !== caller.orgId) {
      res.status(409).json({
        error: `That email already has an Eebra account with another business. Use a different email, or contact Eebra support at ${SUPPORT_EMAIL} if that's a problem`,
      });
      return;
    }
    if (existingLogin.role !== "staff") {
      res.status(409).json({ error: `That email is already ${existingLogin.role === "owner" ? "the owner" : "a manager"} here` });
      return;
    }
    try {
      await managerDocClient.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: managerTableName,
                Key: { PK: `ORG#${caller.orgId}`, SK: `USER#${existingLogin.userId}` },
                UpdateExpression: "SET #role = :manager, storeIds = :storeIds, updatedAt = :now",
                ConditionExpression: `#role = :staff AND ${LOGIN_NOT_DELETING}`,
                ExpressionAttributeNames: { "#role": "role" },
                ExpressionAttributeValues: {
                  ":manager": "manager",
                  ":staff": "staff",
                  ":holdOver": loginHoldOver(),
                  ":storeIds": storeOutcome.storeIds,
                  ":now": new Date().toISOString(),
                },
              },
            },
            {
              Update: {
                TableName: managerTableName,
                Key: { PK: `ORG#${caller.orgId}`, SK: "META" },
                UpdateExpression: "ADD staffAccountCount :minusOne",
                ConditionExpression: "attribute_exists(PK)",
                ExpressionAttributeValues: { ":minusOne": -1 },
              },
            },
          ],
        }),
      );
    } catch (caught) {
      if (isTransactionRefusal(caught)) {
        res.status(409).json({ error: "That person's sign in was just changed somewhere else. Try again" });
        return;
      }
      throw caught;
    }
    const promoted: UserRecord = { ...existingLogin, role: "manager", storeIds: storeOutcome.storeIds };
    res.status(200).json({ manager: toManagerView(promoted, await readCognitoStatus(promoted), storeOutcome.removedStoreIds), promoted: true });
    return;
  }

  // Cognito emails the temporary password itself
  let cognitoSub: string | undefined;
  try {
    const created = await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: userPoolId,
        Username: email,
        UserAttributes: [
          { Name: "email", Value: email },
          { Name: "email_verified", Value: "true" },
        ],
        DesiredDeliveryMediums: ["EMAIL"],
      }),
    );
    cognitoSub = created.User?.Attributes?.find((attribute) => attribute.Name === "sub")?.Value;
  } catch (err) {
    if (err instanceof UsernameExistsException) {
      res.status(409).json({ error: "That email already has an Eebra account" });
      return;
    }
    // The default Cognito sender allows about 50 emails a day until SES is set up
    if (err instanceof LimitExceededException || err instanceof TooManyRequestsException) {
      res.status(429).json({
        error: `Eebra has sent as many invite emails as it can for now. Try again tomorrow, or contact Eebra support at ${SUPPORT_EMAIL}`,
      });
      return;
    }
    throw err;
  }
  if (!cognitoSub) {
    throw new Error("Cognito created the user without a sub");
  }

  const timestamp = new Date().toISOString();
  const record: UserRecord = {
    PK: `ORG#${caller.orgId}`,
    SK: `USER#${cognitoSub}`,
    GSI1PK: `SUB#${cognitoSub}`,
    GSI1SK: "USER",
    orgId: caller.orgId,
    userId: cognitoSub,
    cognitoSub,
    email,
    name: null,
    role: "manager",
    storeIds: storeOutcome.storeIds,
    createdAt: timestamp,
  };

  try {
    await managerDocClient.send(
      new PutCommand({
        TableName: managerTableName,
        Item: record,
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
  } catch (err) {
    // Undo the Cognito account so the email can be invited again
    await cognito.send(new AdminDeleteUserCommand({ UserPoolId: userPoolId, Username: email })).catch((undoErr) => {
      console.error("Could not undo the Cognito user after a failed invite:", describeError(undoErr));
    });
    throw err;
  }

  res.status(201).json({ manager: toManagerView(record, "invited", storeOutcome.removedStoreIds) });
});

managersRouter.patch("/:userId", async (req, res) => {
  const caller = req.auth!;
  const userId = readUserIdParam(req);
  if (!userId) {
    res.status(400).json({ error: "Invalid manager id" });
    return;
  }
  const body: unknown = req.body;
  const rawStoreIds = typeof body === "object" && body !== null ? (body as Record<string, unknown>).storeIds : undefined;
  const storeOutcome = await readStoreIds(caller.orgId, rawStoreIds);
  if (!storeOutcome.ok) {
    res.status(400).json({ error: storeOutcome.message });
    return;
  }

  const current = await readOrgManager(caller.orgId, userId);
  if (!current) {
    res.status(404).json({ error: "Manager not found" });
    return;
  }
  // The owner can't see removed stores here, so the ones this manager holds are kept rather than quietly dropped
  const heldRemoved = current.storeIds.filter((storeId) => storeOutcome.removedStoreIds.has(storeId));

  try {
    const updated = await managerDocClient.send(
      new UpdateCommand({
        TableName: managerTableName,
        Key: { PK: `ORG#${caller.orgId}`, SK: `USER#${userId}` },
        UpdateExpression: "SET storeIds = :storeIds, updatedAt = :now",
        // Only over the list that was read, so a store being deleted for good meanwhile can't come back on it
        ConditionExpression: "attribute_exists(PK) AND #role = :manager AND storeIds = :seen",
        ExpressionAttributeNames: { "#role": "role" },
        ExpressionAttributeValues: {
          ":storeIds": [...storeOutcome.storeIds, ...heldRemoved],
          ":now": new Date().toISOString(),
          ":manager": "manager",
          ":seen": current.storeIds,
        },
        ReturnValues: "ALL_NEW",
      }),
    );
    const record = updated.Attributes as UserRecord;
    const status = await readCognitoStatus(record);
    res.json({ manager: toManagerView(record, status, storeOutcome.removedStoreIds) });
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException) {
      if (await readOrgManager(caller.orgId, userId)) {
        res.status(409).json({ error: "This manager's stores were just changed somewhere else. Reload and try again" });
        return;
      }
      res.status(404).json({ error: "Manager not found" });
      return;
    }
    throw err;
  }
});

// Cognito first, then the table, so a retry after any failure still finishes the job
managersRouter.delete("/:userId", async (req, res) => {
  const caller = req.auth!;
  const userId = readUserIdParam(req);
  if (!userId) {
    res.status(400).json({ error: "Invalid manager id" });
    return;
  }

  const record = await readOrgManager(caller.orgId, userId);
  if (!record) {
    res.status(204).end();
    return;
  }

  // Only this manager's own login. If a removal was cut off half way, the same email may since have signed up as
  // the owner of another business, and that login must be left alone.
  await deleteCognitoLogin(record.email, record.cognitoSub);

  await managerDocClient.send(
    new DeleteCommand({
      TableName: managerTableName,
      Key: { PK: `ORG#${caller.orgId}`, SK: `USER#${userId}` },
      ConditionExpression: "#role = :manager",
      ExpressionAttributeNames: { "#role": "role" },
      ExpressionAttributeValues: { ":manager": "manager" },
    }),
  ).catch((err) => {
    if (!(err instanceof ConditionalCheckFailedException)) {
      throw err;
    }
  });

  // A manager who also worked shifts leaves pointers on their Staff list entries, which go too
  await clearLinksOfDeletedLogin(record);

  res.status(204).end();
});

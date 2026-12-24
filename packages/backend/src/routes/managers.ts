import { describeError } from "../safe-log";
import { Router, type Request, type Response, type NextFunction } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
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
import type { UserRecord } from "@eebra/core/types";
import { MANAGER_CEILING, SUPPORT_EMAIL } from "@eebra/core/constants";
import { queryAllPages } from "../query-pages";
import { activityOf } from "@eebra/core/activity";
import { activityPut, saveTogether, type TransactItem } from "../activity-log";
import { clearLinksOfDeletedLogin, findLoginByEmail, isTransactionRefusal, refusedAt } from "../staff-logins";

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
  // May decide their own time off, availability and clock times and unlock a week, at their own stores
  adminAccess: boolean;
  adminAccessSince: string | null;
}

type StoreIdsOutcome = { ok: true; storeIds: string[]; names: Map<string, string> } | { ok: false; message: string };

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

// Every store in the org by id, with its name for the activity history
async function readStoreNames(orgId: string): Promise<Map<string, string>> {
  const orgStores = await queryAllPages<{ storeId: string; name?: string }>(managerDocClient, {
    TableName: managerTableName,
    KeyConditionExpression: "PK = :orgPartition AND begins_with(SK, :storePrefix)",
    ExpressionAttributeValues: { ":orgPartition": `ORG#${orgId}`, ":storePrefix": "STORE#" },
    ProjectionExpression: "storeId, #storeName",
    ExpressionAttributeNames: { "#storeName": "name" },
  });
  return new Map(orgStores.map((item) => [item.storeId, item.name ?? "A store"]));
}

function namesOf(storeIds: readonly string[], names: Map<string, string>): string[] {
  return storeIds.map((storeId) => names.get(storeId) ?? "a removed store");
}

// The list must name at least one store, each a store in the caller's org, with no repeats
async function readStoreIds(orgId: string, raw: unknown): Promise<StoreIdsOutcome> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, message: "Pick at least one store" };
  }
  if (!raw.every((entry) => typeof entry === "string" && STORE_ID_SHAPE.test(entry))) {
    return { ok: false, message: "Invalid store id" };
  }
  const wanted = [...new Set(raw as string[])];

  const orgStoreIds = await readStoreNames(orgId);
  if (!wanted.every((storeId) => orgStoreIds.has(storeId))) {
    return { ok: false, message: "One of those stores is not in your organisation" };
  }
  return { ok: true, storeIds: wanted, names: orgStoreIds };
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
    statuses.push(...(await Promise.all(batch.map((record) => readCognitoStatus(record.email)))));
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
async function readCognitoStatus(email: string): Promise<ManagerStatus> {
  try {
    const found = await cognito.send(new AdminGetUserCommand({ UserPoolId: userPoolId, Username: email }));
    return found.UserStatus === "FORCE_CHANGE_PASSWORD" ? "invited" : "active";
  } catch (err) {
    if (err instanceof UserNotFoundException) {
      return "missing";
    }
    throw err;
  }
}

function toManagerView(record: UserRecord, status: ManagerStatus): ManagerView {
  return {
    userId: record.userId,
    email: record.email,
    storeIds: record.storeIds,
    status,
    invitedAt: record.createdAt,
    adminAccess: record.adminAccess === true,
    adminAccessSince: record.adminAccess === true ? (record.adminAccessSince ?? null) : null,
  };
}

const PATCH_ATTEMPTS = 3;

function sameStores(left: readonly string[], right: readonly string[]): boolean {
  const wanted = new Set(right);
  return left.length === wanted.size && left.every((storeId) => wanted.has(storeId));
}

export const managersRouter = Router();
managersRouter.use(ownersOnly);

managersRouter.get("/", async (req, res) => {
  const managers = await listOrgManagers(req.auth!.orgId);
  const statuses = await readStatusesInBatches(managers);
  const views = managers.map((record, index) => toManagerView(record, statuses[index] ?? "missing"));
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
    const promotedAt = new Date().toISOString();
    try {
      await saveTogether([
        {
          Update: {
            TableName: managerTableName,
            Key: { PK: `ORG#${caller.orgId}`, SK: `USER#${existingLogin.userId}` },
            // Admin access is only ever given on purpose, never carried in
            UpdateExpression: "SET #role = :manager, storeIds = :storeIds, updatedAt = :now REMOVE adminAccess, adminAccessSince",
            ConditionExpression: "#role = :staff",
            ExpressionAttributeNames: { "#role": "role" },
            ExpressionAttributeValues: {
              ":manager": "manager",
              ":staff": "staff",
              ":storeIds": storeOutcome.storeIds,
              ":now": promotedAt,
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
        activityPut(caller, null, activityOf.managerInvited(existingLogin, namesOf(storeOutcome.storeIds, storeOutcome.names), true), promotedAt),
      ]);
    } catch (caught) {
      if (isTransactionRefusal(caught)) {
        res.status(409).json({ error: "That person's sign in was just changed somewhere else. Try again" });
        return;
      }
      throw caught;
    }
    const promoted: UserRecord = { ...existingLogin, role: "manager", storeIds: storeOutcome.storeIds, adminAccess: false };
    res.status(200).json({ manager: toManagerView(promoted, await readCognitoStatus(email)), promoted: true });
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
    await saveTogether([
      { Put: { TableName: managerTableName, Item: record, ConditionExpression: "attribute_not_exists(PK)" } },
      activityPut(caller, null, activityOf.managerInvited(record, namesOf(storeOutcome.storeIds, storeOutcome.names), false), timestamp),
    ]);
  } catch (err) {
    // Undo the Cognito account so the email can be invited again
    await cognito.send(new AdminDeleteUserCommand({ UserPoolId: userPoolId, Username: email })).catch((undoErr) => {
      console.error("Could not undo the Cognito user after a failed invite:", describeError(undoErr));
    });
    throw err;
  }

  res.status(201).json({ manager: toManagerView(record, "invited") });
});

managersRouter.patch("/:userId", async (req, res) => {
  const caller = req.auth!;
  const userId = readUserIdParam(req);
  if (!userId) {
    res.status(400).json({ error: "Invalid manager id" });
    return;
  }
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    res.status(400).json({ error: "Send a JSON object" });
    return;
  }
  const fields = body as Record<string, unknown>;
  if (Object.keys(fields).some((key) => key !== "storeIds" && key !== "adminAccess")) {
    res.status(400).json({ error: "Only the stores and admin access can be changed" });
    return;
  }
  if (fields.adminAccess !== undefined && typeof fields.adminAccess !== "boolean") {
    res.status(400).json({ error: "Admin access must be true or false" });
    return;
  }
  const wantedAccess = fields.adminAccess as boolean | undefined;
  const storeOutcome = wantedAccess !== undefined && fields.storeIds === undefined ? null : await readStoreIds(caller.orgId, fields.storeIds);
  if (storeOutcome && !storeOutcome.ok) {
    res.status(400).json({ error: storeOutcome.message });
    return;
  }

  // Locked on the version read, so what the history says changed is what changed. Two saves at once: the second
  // reads again and finds only what is still different, so a double tap never leaves two records.
  for (let attempt = 1; attempt <= PATCH_ATTEMPTS; attempt += 1) {
    const current = await readOrgManager(caller.orgId, userId);
    if (!current) {
      res.status(404).json({ error: "Manager not found" });
      return;
    }
    const stamp = new Date().toISOString();
    const next: UserRecord = { ...current };
    const setParts = ["updatedAt = :now"];
    const values: Record<string, unknown> = { ":now": stamp, ":manager": "manager" };
    const history: TransactItem[] = [];

    if (storeOutcome && !sameStores(current.storeIds, storeOutcome.storeIds)) {
      next.storeIds = storeOutcome.storeIds;
      setParts.push("storeIds = :storeIds");
      values[":storeIds"] = storeOutcome.storeIds;
      history.push(
        activityPut(
          caller,
          null,
          activityOf.managerStoresChanged(current, namesOf(current.storeIds, storeOutcome.names), namesOf(storeOutcome.storeIds, storeOutcome.names)),
          stamp,
        ),
      );
    }
    if (wantedAccess !== undefined && wantedAccess !== (current.adminAccess === true)) {
      next.adminAccess = wantedAccess;
      next.adminAccessSince = wantedAccess ? stamp : null;
      setParts.push("adminAccess = :adminAccess", "adminAccessSince = :adminAccessSince");
      values[":adminAccess"] = wantedAccess;
      values[":adminAccessSince"] = next.adminAccessSince;
      history.push(activityPut(caller, null, activityOf.adminAccessChanged(current, wantedAccess), stamp));
    }

    if (history.length > 0) {
      if (current.updatedAt) values[":seen"] = current.updatedAt;
      try {
        await saveTogether([
          {
            Update: {
              TableName: managerTableName,
              Key: { PK: `ORG#${caller.orgId}`, SK: `USER#${userId}` },
              UpdateExpression: `SET ${setParts.join(", ")}`,
              ConditionExpression: `#role = :manager AND ${current.updatedAt ? "updatedAt = :seen" : "attribute_not_exists(updatedAt)"}`,
              ExpressionAttributeNames: { "#role": "role" },
              ExpressionAttributeValues: values,
            },
          },
          ...history,
        ]);
      } catch (caught) {
        if (isTransactionRefusal(caught)) continue;
        throw caught;
      }
    }
    res.json({ manager: toManagerView(next, await readCognitoStatus(next.email)) });
    return;
  }
  res.status(409).json({ error: "This manager was just changed somewhere else. Reload and try again" });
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

  try {
    await cognito.send(new AdminDeleteUserCommand({ UserPoolId: userPoolId, Username: record.email }));
  } catch (err) {
    if (!(err instanceof UserNotFoundException)) {
      throw err;
    }
  }

  try {
    await saveTogether([
      {
        Delete: {
          TableName: managerTableName,
          Key: { PK: `ORG#${caller.orgId}`, SK: `USER#${userId}` },
          ConditionExpression: "#role = :manager",
          ExpressionAttributeNames: { "#role": "role" },
          ExpressionAttributeValues: { ":manager": "manager" },
        },
      },
      activityPut(caller, null, activityOf.managerRemoved(record), new Date().toISOString()),
    ]);
  } catch (caught) {
    // Already removed by a tap at the same moment
    if (!refusedAt(caught, 0)) throw caught;
  }

  // A manager who also worked shifts leaves pointers on their Staff list entries, which go too
  await clearLinksOfDeletedLogin(record);

  res.status(204).end();
});

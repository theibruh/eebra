import { describeError } from "../safe-log";
import { unknownKey } from "../route-helpers";
import { Router, type Request, type Response, type NextFunction } from "express";
import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  CognitoIdentityProviderClient,
  AdminGetUserCommand,
  UsernameExistsException,
  UserNotFoundException,
  UnsupportedUserStateException,
} from "@aws-sdk/client-cognito-identity-provider";
import { isRemovedStore } from "@eebra/core/store-removal";
import type { UserRecord } from "@eebra/core/types";
import { MANAGER_CEILING, STAFF_ACCOUNT_CEILING, SUPPORT_EMAIL } from "@eebra/core/constants";
import { listStoresEvenRemoved } from "../live-stores";
import { queryAllPages } from "../query-pages";
import { activityOf } from "@eebra/core/activity";
import { activityPut, saveTogether, type TransactItem } from "../activity-log";
import {
  clearLinksOfDeletedLogin,
  deleteCognitoLogin,
  findLoginByEmail,
  isTransactionRefusal,
  LOGIN_NOT_DELETING,
  loginHoldOver,
  readLogin,
  inviteLimitMessage,
  INVITE_BUSY_MESSAGE,
  InviteBusyError,
  refusedAt,
  INVITE_JUST_SENT_MESSAGE,
  createCognitoLogin,
  isInviteLimit,
  resendInvite,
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
  // May decide their own time off, availability and clock times and unlock a week, at their own stores
  adminAccess: boolean;
  adminAccessSince: string | null;
  // On a Staff list too, so they can go back to being staff
  worksShifts: boolean;
}

// removedStoreIds: the org's removed stores, which nobody can pick but a manager keeps for a restore
type StoreIdsOutcome = ({ ok: true; storeIds: string[] } & OrgStores) | { ok: false; message: string };

interface OrgStores {
  // Every store's name, removed ones too, for the activity history
  names: Map<string, string>;
  removedStoreIds: Set<string>;
}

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

async function readOrgStores(orgId: string): Promise<OrgStores> {
  const orgStores = await listStoresEvenRemoved(orgId);
  return {
    names: new Map(orgStores.map((store) => [store.storeId, store.name])),
    removedStoreIds: new Set(orgStores.filter(isRemovedStore).map((store) => store.storeId)),
  };
}

function namesOf(storeIds: readonly string[], names: Map<string, string>): string[] {
  return storeIds.map((storeId) => names.get(storeId) ?? "a deleted store");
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

  const orgStores = await readOrgStores(orgId);
  if (wanted.some((storeId) => orgStores.removedStoreIds.has(storeId))) {
    return { ok: false, message: "One of those stores was removed. Reload and pick again" };
  }
  if (!wanted.every((storeId) => orgStores.names.has(storeId))) {
    return { ok: false, message: "One of those stores is not in your organisation" };
  }
  return { ok: true, storeIds: wanted, ...orgStores };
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

// On the Staff list of a store that isn't removed, so as staff they would still have something to see
function worksSomewhere(record: UserRecord, removedStoreIds: ReadonlySet<string>): boolean {
  return (record.staffLinks ?? []).some((link) => !removedStoreIds.has(link.storeId));
}

// A removed store stays on the manager's record, so a restore gives it back, but is never shown
function toManagerView(record: UserRecord, status: ManagerStatus, removedStoreIds: ReadonlySet<string>): ManagerView {
  return {
    userId: record.userId,
    email: record.email,
    storeIds: record.storeIds.filter((storeId) => !removedStoreIds.has(storeId)),
    status,
    invitedAt: record.createdAt,
    adminAccess: record.adminAccess === true,
    adminAccessSince: record.adminAccess === true ? (record.adminAccessSince ?? null) : null,
    worksShifts: worksSomewhere(record, removedStoreIds),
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
  const [managers, { removedStoreIds }] = await Promise.all([listOrgManagers(req.auth!.orgId), readOrgStores(req.auth!.orgId)]);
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
  const extra = unknownKey(fields, ["email", "storeIds"]);
  if (extra !== null) {
    res.status(400).json({ error: `Unknown field: ${extra}` });
    return;
  }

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
  if (existingLogin === "noRecord") {
    res.status(409).json({ error: `That email has an Eebra sign up that was never finished. Use a different email, or contact Eebra support at ${SUPPORT_EMAIL}` });
    return;
  }
  if (existingLogin !== null) {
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
            ConditionExpression: `#role = :staff AND ${LOGIN_NOT_DELETING}`,
            ExpressionAttributeNames: { "#role": "role" },
            ExpressionAttributeValues: {
              ":manager": "manager",
              ":staff": "staff",
              ":holdOver": loginHoldOver(),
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
    res.status(200).json({ manager: toManagerView(promoted, await readCognitoStatus(promoted), storeOutcome.removedStoreIds), promoted: true });
    return;
  }

  // Cognito emails the temporary password itself
  let cognitoSub: string;
  try {
    cognitoSub = await createCognitoLogin(caller.orgId, email);
  } catch (err) {
    if (err instanceof UsernameExistsException) {
      res.status(409).json({ error: "That email already has an Eebra account" });
      return;
    }
    if (isInviteLimit(err)) {
      res.status(429).json({ error: inviteLimitMessage(err) });
      return;
    }
    if (err instanceof InviteBusyError) {
      res.status(409).json({ error: INVITE_BUSY_MESSAGE });
      return;
    }
    throw err;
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
    await deleteCognitoLogin(email, cognitoSub).catch((undoErr: unknown) => {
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

  const { names, removedStoreIds } = storeOutcome ?? (await readOrgStores(caller.orgId));

  // Locked on the version read, so what the history says changed is what changed. Two saves at once: the second
  // reads again and finds only what is still different, so a double tap never leaves two records.
  let firstSeenStores: string[] | null = null;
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

    // The owner can't see removed stores here, so the ones this manager holds are kept rather than quietly dropped
    const heldRemoved = current.storeIds.filter((storeId) => removedStoreIds.has(storeId));
    const shownBefore = current.storeIds.filter((storeId) => !removedStoreIds.has(storeId));
    firstSeenStores ??= current.storeIds;
    if (storeOutcome && !sameStores(shownBefore, storeOutcome.storeIds)) {
      // Someone else changed the same list, so this pick was made from an old one
      if (!sameStores(current.storeIds, firstSeenStores)) break;
      next.storeIds = [...storeOutcome.storeIds, ...heldRemoved];
      setParts.push("storeIds = :storeIds");
      values[":storeIds"] = next.storeIds;
      history.push(
        activityPut(
          caller,
          null,
          activityOf.managerStoresChanged(current, namesOf(shownBefore, names), namesOf(storeOutcome.storeIds, names)),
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
      values[":seenStores"] = current.storeIds;
      if (current.updatedAt) values[":seen"] = current.updatedAt;
      try {
        await saveTogether([
          {
            Update: {
              TableName: managerTableName,
              Key: { PK: `ORG#${caller.orgId}`, SK: `USER#${userId}` },
              UpdateExpression: `SET ${setParts.join(", ")}`,
              ConditionExpression: `#role = :manager AND storeIds = :seenStores AND ${current.updatedAt ? "updatedAt = :seen" : "attribute_not_exists(updatedAt)"}`,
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
    res.json({ manager: toManagerView(next, await readCognitoStatus(next), removedStoreIds) });
    return;
  }
  res.status(409).json({ error: "This manager's stores were just changed somewhere else. Reload and try again" });
});

// POST /managers/:userId/make-staff: the other way round from inviting someone who is already staff. Same login and
// password, their shifts, clock times and Staff list entries stay, and they lose the manager pages straight away.
managersRouter.post("/:userId/make-staff", async (req, res) => {
  const caller = req.auth!;
  const userId = readUserIdParam(req);
  if (!userId) {
    res.status(400).json({ error: "Invalid manager id" });
    return;
  }
  const extra = unknownKey((req.body ?? {}) as Record<string, unknown>, []);
  if (extra !== null) {
    res.status(400).json({ error: `Unknown field: ${extra}` });
    return;
  }
  const current = await readOrgManager(caller.orgId, userId);
  if (!current) {
    res.status(404).json({ error: "Manager not found" });
    return;
  }
  const { names, removedStoreIds } = await readOrgStores(caller.orgId);
  if (!worksSomewhere(current, removedStoreIds)) {
    res.status(409).json({ error: "They aren't on any store's Staff list, so they'd have nothing to see. Add them on the Staff page first, or remove them" });
    return;
  }
  if ((await readCognitoStatus(current)) === "missing") {
    res.status(409).json({ error: "Their sign in was deleted. Remove them, then invite them again from the Staff page" });
    return;
  }
  const stamp = new Date().toISOString();
  try {
    await saveTogether([
      {
        Update: {
          TableName: managerTableName,
          Key: { PK: `ORG#${caller.orgId}`, SK: `USER#${userId}` },
          UpdateExpression: "SET #role = :staff, storeIds = :none, updatedAt = :now REMOVE adminAccess, adminAccessSince",
          ConditionExpression: `#role = :manager AND staffLinks = :links AND storeIds = :seenStores AND ${LOGIN_NOT_DELETING}`,
          ExpressionAttributeNames: { "#role": "role" },
          ExpressionAttributeValues: { ":staff": "staff", ":manager": "manager", ":none": [], ":links": current.staffLinks, ":seenStores": current.storeIds, ":holdOver": loginHoldOver(), ":now": stamp },
        },
      },
      {
        Update: {
          TableName: managerTableName,
          Key: { PK: `ORG#${caller.orgId}`, SK: "META" },
          UpdateExpression: "ADD staffAccountCount :one",
          ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(staffAccountCount) OR staffAccountCount < :ceiling)",
          ExpressionAttributeValues: { ":one": 1, ":ceiling": STAFF_ACCOUNT_CEILING },
        },
      },
      activityPut(caller, null, activityOf.managerMadeStaff(current, namesOf(current.storeIds, names)), stamp),
    ]);
  } catch (caught) {
    if (refusedAt(caught, 1)) {
      res.status(409).json({ error: `An organisation can have up to ${STAFF_ACCOUNT_CEILING} staff sign ins. To add more, contact Eebra support at ${SUPPORT_EMAIL}` });
      return;
    }
    if (isTransactionRefusal(caught)) {
      res.status(409).json({ error: "That person's sign in was just changed somewhere else. Reload and try again" });
      return;
    }
    throw caught;
  }
  res.status(204).end();
});

// POST /managers/:userId/invite: a new temporary password by email, for someone who lost the first one or let its 7 days
// run out. Refused once they have chosen their own password.
managersRouter.post("/:userId/invite", async (req, res) => {
  const caller = req.auth!;
  const userId = readUserIdParam(req);
  if (!userId) {
    res.status(400).json({ error: "Invalid manager id" });
    return;
  }
  const record = await readOrgManager(caller.orgId, userId);
  if (!record) {
    res.status(404).json({ error: "Manager not found" });
    return;
  }
  // The email may belong to a newer account by now, which must not be sent anything
  const status = await readCognitoStatus(record);
  if (status !== "invited") {
    res.status(409).json({
      error: status === "active" ? `${record.email} has already set their password and can sign in` : "Their sign in was deleted. Remove them, then invite them again",
    });
    return;
  }
  try {
    if (!(await resendInvite(record))) {
      res.status(409).json({ error: INVITE_JUST_SENT_MESSAGE });
      return;
    }
  } catch (err) {
    // They chose their password in the last moment
    if (err instanceof UnsupportedUserStateException) {
      res.status(409).json({ error: `${record.email} has already set their password and can sign in` });
      return;
    }
    if (isInviteLimit(err)) {
      res.status(429).json({ error: inviteLimitMessage(err) });
      return;
    }
    if (err instanceof InviteBusyError) {
      res.status(409).json({ error: INVITE_BUSY_MESSAGE });
      return;
    }
    throw err;
  }
  // The email can't be taken back, so a failure to record it is logged, not shown as a failed invite
  await saveTogether([activityPut(caller, null, activityOf.managerInviteResent(record), new Date().toISOString())]).catch((err: unknown) => {
    console.error("Could not record a resent manager invite on the activity history:", describeError(err));
  });
  res.json({ email: record.email });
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

  // Marked first, and only while they are still a manager. Deleting the sign in can't be undone, so someone changed to
  // staff a moment ago must never get that far, and nobody can be changed to staff once this has started.
  try {
    await managerDocClient.send(
      new UpdateCommand({
        TableName: managerTableName,
        Key: { PK: `ORG#${caller.orgId}`, SK: `USER#${userId}` },
        UpdateExpression: "SET loginDeletingAt = :now",
        ConditionExpression: "#role = :manager",
        ExpressionAttributeNames: { "#role": "role" },
        ExpressionAttributeValues: { ":now": new Date().toISOString(), ":manager": "manager" },
      }),
    );
  } catch (caught) {
    if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
    if (!(await readLogin(caller.orgId, userId))) {
      // Already removed by a tap at the same moment
      res.status(204).end();
      return;
    }
    res.status(409).json({ error: "That person was just changed somewhere else. Reload and try again" });
    return;
  }

  // Only this manager's own login. If a removal was cut off half way, the same email may since have signed up as
  // the owner of another business, and that login must be left alone.
  await deleteCognitoLogin(record.email, record.cognitoSub);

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

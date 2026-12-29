import { describeError } from "../safe-log";
import { Router, type Request, type Response } from "express";
import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { BatchGetCommand, DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { AuthenticatedContext, StaffLink } from "@eebra/core/types";
import { deletesAt, trialEndsAt } from "@eebra/core/account-closing";
import { billingViewOf } from "@eebra/core/billing";
import { isTipId } from "@eebra/core/first-time-help";
import { NOTICE_VERSION, TERMS_VERSION, type SeenWording, type TermsAgreementRecord } from "@eebra/core/legal-versions";
import { isRemovedStore } from "@eebra/core/store-removal";
import { saveTogether } from "../activity-log";
import { readLiveStore } from "../live-stores";
import { refusedAt } from "../staff-logins";
import { ID_PATTERN, readBody } from "../route-helpers";
import { readBilling } from "../billing/billing-store";
import { stripeSettings } from "../stripe/settings";
import { xeroSettings } from "../xero/settings";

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
        if (!(err instanceof ConditionalCheckFailedException)) console.error("Could not save the owner email:", describeError(err));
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
      if (!(err instanceof ConditionalCheckFailedException)) console.error("Could not record the first sign in:", describeError(err));
    });
}

interface StaffPlace {
  storeId: string;
  storeName: string;
  staffId: string;
  fullName: string;
}

// The stores this login works at as staff, with the store's name and their name there.
// An entry that was deleted, or now points at another login, or whose store was removed, is left out.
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
            ProjectionExpression: "PK, SK, #storeName, fullName, userId, removedAt",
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
    if (!store || isRemovedStore(store) || !staff || staff.userId !== auth.userId) continue;
    places.push({ storeId: link.storeId, storeName: store.name as string, staffId: link.staffId, fullName: staff.fullName as string });
  }
  return places.sort((left, right) => left.storeName.localeCompare(right.storeName));
}

// What the owner's pages need to know about their trial or plan, on every page: whether a card is still needed, what to
// remind them of, and what one more store costs
async function readOwnBilling(auth: AuthenticatedContext) {
  if (auth.role !== "owner" || !stripeSettings()) return null;
  const found = await readBilling(auth.orgId);
  const { state, plan, trialEndsAt: endsAt, payBy, ended } = billingViewOf(found, 0, auth.accountClosedAt !== null, Date.now());
  return { state, plan, trialEndsAt: endsAt, payBy, ended };
}

export const meRouter = Router();

meRouter.get("/", async (req, res) => {
  const authContext = req.auth!;
  // Owners are their own owner, which saves a read
  const [ownerEmail, staffPlaces, billing] = await Promise.all([
    authContext.role === "owner" ? Promise.resolve(authContext.email) : readOwnerEmail(authContext.orgId),
    readStaffPlaces(authContext),
    readOwnBilling(authContext),
    recordFirstSignIn(authContext),
  ]);
  res.json({
    orgId: authContext.orgId,
    userId: authContext.userId,
    email: authContext.email,
    role: authContext.role,
    storeIds: authContext.storeIds,
    // A manager the owner trusts with their own time off, availability and clock times, and unlocking weeks
    adminAccess: authContext.adminAccess,
    ownerEmail,
    // Where they work as staff. Empty for owners and managers who don't also work shifts.
    staffPlaces,
    // First time tips they said "Got it" to, on any device. Those come back only as a short reminder.
    seenTips: authContext.seenTips,
    // Settings page: whether tips show at all, and the store pages open on. A store since taken away is ignored by the pages.
    // A closed account has nothing left to learn, and "Got it" couldn't be saved.
    showTips: authContext.showTips && !authContext.accountClosedAt,
    homeStoreId: authContext.homeStoreId,
    // The terms this owner still has to agree to, or the privacy notice anyone else hasn't seen. Null when there is none.
    termsToAgree: authContext.role === "owner" && authContext.agreedTerms !== TERMS_VERSION ? TERMS_VERSION : null,
    noticeToSee: authContext.role !== "owner" && authContext.seenNotice !== NOTICE_VERSION ? NOTICE_VERSION : null,
    // The owner's business only: when its free trial ends, and when a closed account is deleted
    trialEndsAt: billing ? billing.trialEndsAt : authContext.role === "owner" && authContext.orgCreatedAt ? trialEndsAt(authContext.orgCreatedAt) : null,
    // Null for everyone but the owner, and until billing is switched on
    billing,
    closedAt: authContext.accountClosedAt,
    deletesAt: authContext.accountClosedAt ? deletesAt(authContext.accountClosedAt) : null,
    // Whether this Eebra has its Xero keys, so nothing about Xero shows until it does
    xero: authContext.role !== "staff" && xeroSettings() !== null,
  });
});

// Marks one first time tip as seen. Safe to send twice (two tabs, a retry): the id is only added when missing.
// Every role can call it, since everyone has a login record. Only known tip ids are taken, so the list stays small.
meRouter.post("/seen-tips", async (req, res) => {
  const authContext = req.auth!;
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    res.status(400).json({ error: "Send the tip id" });
    return;
  }
  const keys = Object.keys(body);
  if (keys.some((key) => key !== "tipId")) {
    res.status(400).json({ error: "Only tipId can be sent" });
    return;
  }
  const tipId = (body as { tipId?: unknown }).tipId;
  if (!isTipId(tipId)) {
    res.status(400).json({ error: "Unknown tip" });
    return;
  }
  if (authContext.seenTips.includes(tipId)) {
    res.status(204).end();
    return;
  }
  try {
    await meDocClient.send(
      new UpdateCommand({
        TableName: meTableName,
        Key: { PK: `ORG#${authContext.orgId}`, SK: `USER#${authContext.userId}` },
        UpdateExpression: "SET seenTips = list_append(if_not_exists(seenTips, :none), :tip)",
        // Another tab may have added it a moment ago; the login may also have been removed since the sign in check
        ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(seenTips) OR NOT contains(seenTips, :tipId))",
        ExpressionAttributeValues: { ":none": [], ":tip": [tipId], ":tipId": tipId },
      }),
    );
  } catch (err) {
    if (!(err instanceof ConditionalCheckFailedException)) throw err;
  }
  res.status(204).end();
});

// The caller's own settings: { showTips?, homeStoreId?, restartTips? }. Every role has them, and nobody can change
// anyone else's. restartTips forgets every "Got it", so tips and the Get started list show as they did the first time.
meRouter.patch("/settings", async (req, res) => {
  const authContext = req.auth!;
  const body = readBody(req, res, ["showTips", "homeStoreId", "restartTips"]);
  if (!body) return;
  const { showTips, homeStoreId, restartTips } = body;
  if (showTips !== undefined && typeof showTips !== "boolean") {
    res.status(400).json({ error: "showTips must be true or false" });
    return;
  }
  if (restartTips !== undefined && restartTips !== true) {
    res.status(400).json({ error: "restartTips can only be true" });
    return;
  }
  if (homeStoreId !== undefined && homeStoreId !== null && (typeof homeStoreId !== "string" || !ID_PATTERN.test(homeStoreId))) {
    res.status(400).json({ error: "Pick a store" });
    return;
  }
  if (showTips === undefined && homeStoreId === undefined && restartTips === undefined) {
    res.status(400).json({ error: "Nothing to change" });
    return;
  }
  if (typeof homeStoreId === "string") {
    const runsIt = authContext.role === "owner" || (authContext.role === "manager" && authContext.storeIds.includes(homeStoreId));
    if (!runsIt || !(await readLiveStore(authContext.orgId, homeStoreId))) {
      res.status(404).json({ error: "Store not found" });
      return;
    }
  }

  const sets: string[] = [];
  const values: Record<string, unknown> = {};
  if (showTips !== undefined) {
    sets.push("showTips = :showTips");
    values[":showTips"] = showTips;
  }
  if (homeStoreId !== undefined) {
    sets.push("homeStoreId = :homeStoreId");
    values[":homeStoreId"] = homeStoreId;
  }
  if (restartTips) {
    sets.push("seenTips = :none");
    values[":none"] = [];
  }
  try {
    await meDocClient.send(
      new UpdateCommand({
        TableName: meTableName,
        Key: { PK: `ORG#${authContext.orgId}`, SK: `USER#${authContext.userId}` },
        UpdateExpression: `SET ${sets.join(", ")}`,
        ConditionExpression: "attribute_exists(PK)",
        ExpressionAttributeValues: values,
      }),
    );
  } catch (err) {
    if (!(err instanceof ConditionalCheckFailedException)) throw err;
    // The login was removed since the sign in check: never written back as half a record
    res.status(403).json({ error: "This login was removed" });
    return;
  }
  res.json({
    showTips: showTips ?? authContext.showTips,
    homeStoreId: homeStoreId === undefined ? authContext.homeStoreId : homeStoreId,
    seenTips: restartTips ? [] : authContext.seenTips,
  });
});

// The wording on their screen must be the one in force, or they would agree to words they never saw
function readWording(req: Request, res: Response, current: string): boolean {
  const body = readBody(req, res, ["version"]);
  if (!body) return false;
  if (typeof body.version !== "string" || body.version === "") {
    res.status(400).json({ error: "Say which version" });
    return false;
  }
  if (body.version !== current) {
    res.status(409).json({ error: "These words were just updated. Reload the page to read the new ones" });
    return false;
  }
  return true;
}

// The owner agrees to the terms for their business. Who, which version and when is saved for good, beside a short note
// on their login so /me knows. A second tap changes nothing: the first moment stands.
meRouter.post("/agreement", async (req, res) => {
  const authContext = req.auth!;
  if (authContext.role !== "owner") {
    res.status(403).json({ error: "Only the owner can agree to the terms for the business" });
    return;
  }
  if (!readWording(req, res, TERMS_VERSION)) return;
  if (authContext.agreedTerms === TERMS_VERSION) {
    res.status(204).end();
    return;
  }
  const at = new Date().toISOString();
  const agreement: TermsAgreementRecord = {
    PK: `ORG#${authContext.orgId}`,
    SK: `AGREED#${TERMS_VERSION}#${authContext.userId}`,
    orgId: authContext.orgId,
    userId: authContext.userId,
    email: authContext.email,
    version: TERMS_VERSION,
    agreedAt: at,
  };
  const note: SeenWording = { version: TERMS_VERSION, at };
  try {
    await saveTogether([
      { Put: { TableName: meTableName, Item: agreement, ConditionExpression: "attribute_not_exists(PK)" } },
      {
        Update: {
          TableName: meTableName,
          Key: { PK: `ORG#${authContext.orgId}`, SK: `USER#${authContext.userId}` },
          UpdateExpression: "SET agreedTerms = :note",
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeValues: { ":note": note },
        },
      },
    ]);
  } catch (err) {
    if (refusedAt(err, 1)) {
      res.status(403).json({ error: "This login was removed" });
      return;
    }
    // Agreed in another tab a moment ago
    if (!refusedAt(err, 0)) throw err;
  }
  res.status(204).end();
});

// Staff and managers were shown what Eebra keeps about them. Told, not asked: it isn't an agreement.
meRouter.post("/notice-seen", async (req, res) => {
  const authContext = req.auth!;
  if (!readWording(req, res, NOTICE_VERSION)) return;
  if (authContext.seenNotice !== NOTICE_VERSION) {
    const note: SeenWording = { version: NOTICE_VERSION, at: new Date().toISOString() };
    try {
      await meDocClient.send(
        new UpdateCommand({
          TableName: meTableName,
          Key: { PK: `ORG#${authContext.orgId}`, SK: `USER#${authContext.userId}` },
          UpdateExpression: "SET seenNotice = :note",
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeValues: { ":note": note },
        }),
      );
    } catch (err) {
      if (!(err instanceof ConditionalCheckFailedException)) throw err;
      res.status(403).json({ error: "This login was removed" });
      return;
    }
  }
  res.status(204).end();
});

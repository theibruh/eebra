import { Router, type Request, type Response } from "express";
import { DynamoDBClient, ConditionalCheckFailedException, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import type { StaffRecord } from "@eebra/core/types";
import { addDays, isCalendarDate } from "@eebra/core/roster-week";
import { storePoliciesOf } from "@eebra/core/store-policies";
import {
  buildAvailabilityRecord,
  planAvailabilityNotice,
  readAvailabilityDraft,
  type AvailabilityRecord,
} from "@eebra/core/staff-availability";
import { planDecision, planStaffCancel, readReason, isActiveStatus, type DecisionAction } from "@eebra/core/staff-requests";
import { activityOf } from "@eebra/core/activity";
import { ADMIN_GONE_REFUSAL, OWN_ITEM_REFUSAL, activityPut, adminAccessCheck, adminAccessGone, ownItemRuling, saveTogether, type TransactItem } from "../activity-log";
import { requireStoreAccess, readGatedStore, readGatedStoreId } from "../middleware/store-gate";
import { readBrowserToday } from "../browser-today";
import { readLiveStore } from "../live-stores";
import { queryAllPages } from "../query-pages";
import { ID_PATTERN, readBody, readParam } from "../route-helpers";
import { ASKED_TOO_MUCH_MESSAGE, ASK_CLASH_MESSAGE, askPut, askedTooMuch, isAskClash, readAskState } from "../ask-guard";

const availabilityDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const availabilityTableName = process.env.EEBRA_TABLE_NAME!;

const DRAFT_KEYS = ["days", "effectiveFrom", "note"];
// The manager screen shows closed changes (not approved, or cancelled) for this long
const CLOSED_HISTORY_DAYS = 30;
const LIST_CEILING = 1000;

export function toAvailabilityView(record: AvailabilityRecord, staffName?: string) {
  return {
    availabilityId: record.availabilityId,
    storeId: record.storeId,
    staffId: record.staffId,
    ...(staffName !== undefined ? { staffName } : {}),
    days: record.days,
    effectiveFrom: record.effectiveFrom,
    note: record.note,
    status: record.status,
    daysGiven: record.daysGiven,
    daysRequired: record.daysRequired,
    shortNotice: record.shortNotice,
    createdAt: record.createdAt,
    createdByEmail: record.createdByEmail,
    createdByManager: record.createdByManager,
    decidedAt: record.decidedAt ?? null,
    decidedByEmail: record.decidedByEmail ?? null,
    decisionNote: record.decisionNote ?? null,
    override: record.override ?? null,
    cancelledAt: record.cancelledAt ?? null,
    cancelledByEmail: record.cancelledByEmail ?? null,
    updatedAt: record.updatedAt,
  };
}

function readKeyParams(req: Request, res: Response): { effectiveFrom: string; availabilityId: string } | null {
  const effectiveFrom = readParam(req, "effectiveFrom");
  const availabilityId = readParam(req, "availabilityId");
  if (!effectiveFrom || !isCalendarDate(effectiveFrom) || !availabilityId || !ID_PATTERN.test(availabilityId)) {
    res.status(400).json({ error: "Invalid availability id" });
    return null;
  }
  return { effectiveFrom, availabilityId };
}

async function loadAvailability(storeId: string, staffId: string, effectiveFrom: string, availabilityId: string): Promise<AvailabilityRecord | undefined> {
  const found = await availabilityDocClient.send(
    new GetCommand({
      TableName: availabilityTableName,
      Key: { PK: `STORE#${storeId}`, SK: `AVAIL#${staffId}#${effectiveFrom}#${availabilityId}` },
      ConsistentRead: true,
    }),
  );
  return found.Item as AvailabilityRecord | undefined;
}

async function personsChanges(storeId: string, staffId: string): Promise<AvailabilityRecord[]> {
  return queryAllPages<AvailabilityRecord>(availabilityDocClient, {
    TableName: availabilityTableName,
    KeyConditionExpression: "PK = :store AND begins_with(SK, :person)",
    ExpressionAttributeValues: { ":store": `STORE#${storeId}`, ":person": `AVAIL#${staffId}#` },
    ConsistentRead: true,
  });
}

// Null when fine, otherwise the plain reason the change can't be saved
async function findProblem(storeId: string, staffId: string, effectiveFrom: string): Promise<string | null> {
  const existing = await personsChanges(storeId, staffId);
  if (existing.some((other) => other.status === "pending")) {
    return "There is already a change waiting for an answer. Decide it or cancel it first.";
  }
  if (existing.some((other) => isActiveStatus(other.status) && other.effectiveFrom === effectiveFrom)) {
    return "There is already availability starting on that day";
  }
  return null;
}

// ---------------------------------------------------------------- staff: their own availability

export const myAvailabilityRouter = Router();

myAvailabilityRouter.get("/", async (req, res) => {
  const { orgId, staffLinks } = req.auth!;
  const places = [];
  const changes = [];
  for (const link of staffLinks) {
    const [store, staffLookup] = await Promise.all([
      readLiveStore(orgId, link.storeId),
      availabilityDocClient.send(new GetCommand({ TableName: availabilityTableName, Key: { PK: `STORE#${link.storeId}`, SK: `STAFF#${link.staffId}` } })),
    ]);
    const person = staffLookup.Item as StaffRecord | undefined;
    if (!store || !person) continue;
    places.push({
      storeId: store.storeId,
      storeName: store.name,
      staffId: person.staffId,
      fullName: person.fullName,
      policies: storePoliciesOf(store),
    });
    for (const record of await personsChanges(link.storeId, link.staffId)) changes.push(toAvailabilityView(record));
  }
  changes.sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom) || right.createdAt.localeCompare(left.createdAt));
  res.json({ places, changes });
});

myAvailabilityRouter.post("/", async (req, res) => {
  const body = readBody(req, res, ["storeId", ...DRAFT_KEYS, "today"]);
  if (!body) return;
  const todayReading = readBrowserToday(body.today);
  if ("error" in todayReading) {
    res.status(400).json({ error: todayReading.error });
    return;
  }
  const { today } = todayReading;
  const storeId = body.storeId;
  if (typeof storeId !== "string" || !ID_PATTERN.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }
  const { orgId, staffLinks, userId, email } = req.auth!;
  const link = staffLinks.find((candidate) => candidate.storeId === storeId);
  if (!link) {
    res.status(404).json({ error: "You are not on that store's Staff list" });
    return;
  }
  const draftReading = readAvailabilityDraft(body, today);
  if (!draftReading.ok) {
    res.status(400).json({ error: draftReading.message });
    return;
  }
  const [store, staffLookup] = await Promise.all([
    readLiveStore(orgId, storeId),
    availabilityDocClient.send(new GetCommand({ TableName: availabilityTableName, Key: { PK: `STORE#${storeId}`, SK: `STAFF#${link.staffId}` } })),
  ]);
  if (!store || (staffLookup.Item as StaffRecord | undefined)?.userId !== userId) {
    res.status(404).json({ error: "You are not on that store's Staff list" });
    return;
  }
  const asked = await readAskState(storeId, link.staffId);
  if (askedTooMuch(asked)) {
    res.status(429).json({ error: ASKED_TOO_MUCH_MESSAGE });
    return;
  }
  const problem = await findProblem(storeId, link.staffId, draftReading.draft.effectiveFrom);
  if (problem) {
    res.status(409).json({ error: problem });
    return;
  }
  const record = buildAvailabilityRecord({
    orgId,
    storeId,
    staffId: link.staffId,
    availabilityId: ulid(),
    draft: draftReading.draft,
    notice: planAvailabilityNotice(draftReading.draft.effectiveFrom, today, storePoliciesOf(store)),
    at: new Date().toISOString(),
    byUserId: userId,
    byEmail: email,
    byManager: false,
  });
  try {
    await saveTogether([
      { Put: { TableName: availabilityTableName, Item: record, ConditionExpression: "attribute_not_exists(PK)" } },
      askPut(asked, record, { bySelf: true }),
    ]);
  } catch (caught) {
    if (!isAskClash(caught)) throw caught;
    res.status(409).json({ error: ASK_CLASH_MESSAGE });
    return;
  }
  res.status(201).json(toAvailabilityView(record));
});

myAvailabilityRouter.post("/:storeId/:effectiveFrom/:availabilityId/cancel", async (req, res) => {
  const body = readBody(req, res, ["today"]);
  if (!body) return;
  const todayReading = readBrowserToday(body.today);
  if ("error" in todayReading) {
    res.status(400).json({ error: todayReading.error });
    return;
  }
  const storeId = readParam(req, "storeId");
  const keyParts = readKeyParams(req, res);
  if (!keyParts) return;
  if (!storeId || !ID_PATTERN.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }
  const { staffLinks, email, orgId } = req.auth!;
  // The person always comes from the sign in's own links, so someone else's change looks like a missing one
  const link = staffLinks.find((candidate) => candidate.storeId === storeId);
  const record = link ? await loadAvailability(storeId, link.staffId, keyParts.effectiveFrom, keyParts.availabilityId) : undefined;
  // Nothing changes at a removed store, not even by the person who asked
  if (!record || record.orgId !== orgId || !(await readLiveStore(orgId, storeId))) {
    res.status(404).json({ error: "Availability change not found" });
    return;
  }
  const plan = planStaffCancel({ status: record.status, startDate: record.effectiveFrom }, todayReading.today);
  if (!plan.ok) {
    res.status(409).json({ error: record.status === "approved" ? "That availability has already started. Ask your manager to change it." : plan.message });
    return;
  }
  const at = new Date().toISOString();
  try {
    const changed = await availabilityDocClient.send(
      new UpdateCommand({
        TableName: availabilityTableName,
        Key: { PK: record.PK, SK: record.SK },
        UpdateExpression: "SET #st = :cancelled, cancelledAt = :at, cancelledByEmail = :by, updatedAt = :at",
        ConditionExpression: "attribute_exists(PK) AND #st = :readStatus",
        ExpressionAttributeNames: { "#st": "status" },
        ExpressionAttributeValues: { ":cancelled": "cancelled", ":at": at, ":by": email, ":readStatus": record.status },
        ReturnValues: "ALL_NEW",
      }),
    );
    res.json(toAvailabilityView(changed.Attributes as AvailabilityRecord));
  } catch (caught) {
    if (caught instanceof ConditionalCheckFailedException) {
      res.status(409).json({ error: "That change just moved on. Reload to see it." });
      return;
    }
    throw caught;
  }
});

// ---------------------------------------------------------------- managers: everyone's availability

export const storeAvailabilityRouter = Router({ mergeParams: true });
storeAvailabilityRouter.use(requireStoreAccess);

storeAvailabilityRouter.get("/", async (req, res) => {
  for (const key of Object.keys(req.query)) {
    if (key !== "today") {
      res.status(400).json({ error: `Unknown field: ${key}` });
      return;
    }
  }
  const todayReading = readBrowserToday(req.query.today);
  if ("error" in todayReading) {
    res.status(400).json({ error: todayReading.error });
    return;
  }
  const { today } = todayReading;
  const storeId = readGatedStoreId(res);
  const [records, staffItems] = await Promise.all([
    queryAllPages<AvailabilityRecord>(availabilityDocClient, {
      TableName: availabilityTableName,
      KeyConditionExpression: "PK = :store AND begins_with(SK, :avail)",
      ExpressionAttributeValues: { ":store": `STORE#${storeId}`, ":avail": "AVAIL#" },
    }),
    queryAllPages<StaffRecord>(availabilityDocClient, {
      TableName: availabilityTableName,
      KeyConditionExpression: "PK = :store AND begins_with(SK, :staff)",
      ExpressionAttributeValues: { ":store": `STORE#${storeId}`, ":staff": "STAFF#" },
    }),
  ]);
  const names = new Map(staffItems.map((person) => [person.staffId, person.fullName]));
  // Per person, the approved pattern in force today is the latest one that has started. Older approved ones are history.
  const inForce = new Map<string, string>();
  for (const record of records) {
    if (record.status !== "approved" || record.effectiveFrom > today) continue;
    const best = inForce.get(record.staffId);
    if (best === undefined || record.effectiveFrom > best) inForce.set(record.staffId, record.effectiveFrom);
  }
  const closedFrom = addDays(today, -CLOSED_HISTORY_DAYS);
  const shown = records
    .filter((record) => {
      if (record.status === "pending") return true;
      if (record.status === "approved") return record.effectiveFrom > today || inForce.get(record.staffId) === record.effectiveFrom;
      return record.updatedAt.slice(0, 10) >= closedFrom;
    })
    // Waiting ones first, so a long list never hides one that needs an answer
    .sort((left, right) => Number(right.status === "pending") - Number(left.status === "pending") || left.effectiveFrom.localeCompare(right.effectiveFrom) || left.availabilityId.localeCompare(right.availabilityId));
  const listed = shown.slice(0, LIST_CEILING);
  listed.sort((left, right) => left.effectiveFrom.localeCompare(right.effectiveFrom) || left.availabilityId.localeCompare(right.availabilityId));
  res.json({ changes: listed.map((record) => toAvailabilityView(record, names.get(record.staffId) ?? "Removed person")) });
});

// An owner or manager sets someone's availability (a chat at the counter). It is approved straight away.
// A short notice one needs the reason, which becomes the recorded override.
storeAvailabilityRouter.post("/", async (req, res) => {
  const body = readBody(req, res, ["staffId", ...DRAFT_KEYS, "today", "reason"]);
  if (!body) return;
  const todayReading = readBrowserToday(body.today);
  if ("error" in todayReading) {
    res.status(400).json({ error: todayReading.error });
    return;
  }
  const { today } = todayReading;
  const staffId = body.staffId;
  if (typeof staffId !== "string" || !ID_PATTERN.test(staffId)) {
    res.status(400).json({ error: "Invalid person id" });
    return;
  }
  const draftReading = readAvailabilityDraft(body, today);
  if (!draftReading.ok) {
    res.status(400).json({ error: draftReading.message });
    return;
  }
  const reasonReading = readReason(body.reason);
  if (!reasonReading.ok) {
    res.status(400).json({ error: reasonReading.message });
    return;
  }
  const storeId = readGatedStoreId(res);
  const store = readGatedStore(res);
  const { orgId, userId, email } = req.auth!;
  const staffLookup = await availabilityDocClient.send(
    new GetCommand({ TableName: availabilityTableName, Key: { PK: `STORE#${storeId}`, SK: `STAFF#${staffId}` } }),
  );
  if (!staffLookup.Item) {
    res.status(404).json({ error: "Person not found" });
    return;
  }
  // Setting availability approves it, so a manager can't set their own without admin access
  const ruling = ownItemRuling(req.auth!, { storeId, staffId });
  if (!ruling.allowed) {
    res.status(403).json(OWN_ITEM_REFUSAL);
    return;
  }
  const asked = await readAskState(storeId, staffId);
  const problem = await findProblem(storeId, staffId, draftReading.draft.effectiveFrom);
  if (problem) {
    res.status(409).json({ error: problem });
    return;
  }
  const at = new Date().toISOString();
  const record = buildAvailabilityRecord({
    orgId,
    storeId,
    staffId,
    availabilityId: ulid(),
    draft: draftReading.draft,
    notice: planAvailabilityNotice(draftReading.draft.effectiveFrom, today, storePoliciesOf(store)),
    at,
    byUserId: userId,
    byEmail: email,
    byManager: true,
  });
  const plan = planDecision(record, "approve", reasonReading.reason, { userId, email, at });
  if (!plan.ok) {
    res.status(400).json({ error: plan.message });
    return;
  }
  record.status = plan.status;
  record.decidedAt = at;
  record.decidedByUserId = userId;
  record.decidedByEmail = email;
  if (plan.decisionNote !== null) record.decisionNote = plan.decisionNote;
  if (plan.override) record.override = plan.override;
  const person = { staffId, name: (staffLookup.Item as StaffRecord).fullName };
  const items: TransactItem[] = [
    { Put: { TableName: availabilityTableName, Item: record, ConditionExpression: "attribute_not_exists(PK)" } },
    askPut(asked, record, { bySelf: false }),
    activityPut(req.auth!, store, activityOf.availabilitySet(person, record.effectiveFrom, record.shortNotice, at), at, ruling),
    ...(ruling.usesAdminAccess ? [adminAccessCheck(req.auth!)] : []),
  ];
  try {
    await saveTogether(items);
  } catch (caught) {
    if (adminAccessGone(caught, items)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return;
    }
    if (caught instanceof TransactionCanceledException) {
      res.status(409).json({ error: ASK_CLASH_MESSAGE });
      return;
    }
    throw caught;
  }
  res.status(201).json(toAvailabilityView(record));
});

storeAvailabilityRouter.post("/:staffId/:effectiveFrom/:availabilityId/decision", async (req, res) => {
  const body = readBody(req, res, ["action", "reason"]);
  if (!body) return;
  const keyParts = readKeyParams(req, res);
  if (!keyParts) return;
  const staffId = readParam(req, "staffId");
  if (!staffId || !ID_PATTERN.test(staffId)) {
    res.status(400).json({ error: "Invalid person id" });
    return;
  }
  const action = body.action;
  if (action !== "approve" && action !== "reject" && action !== "cancel") {
    res.status(400).json({ error: "Action must be approve, reject or cancel" });
    return;
  }
  const reasonReading = readReason(body.reason);
  if (!reasonReading.ok) {
    res.status(400).json({ error: reasonReading.message });
    return;
  }
  const storeId = readGatedStoreId(res);
  const { orgId, userId, email } = req.auth!;
  const record = await loadAvailability(storeId, staffId, keyParts.effectiveFrom, keyParts.availabilityId);
  if (!record || record.orgId !== orgId) {
    res.status(404).json({ error: "Availability change not found" });
    return;
  }
  // A change they sent themselves is theirs even if their Staff entry was unlinked since
  const ruling = ownItemRuling(req.auth!, { storeId, staffId: record.staffId, askedByUserId: record.createdByManager ? null : record.createdByUserId });
  if (!ruling.allowed) {
    res.status(403).json(OWN_ITEM_REFUSAL);
    return;
  }
  const at = new Date().toISOString();
  const plan = planDecision(record, action as DecisionAction, reasonReading.reason, { userId, email, at });
  if (!plan.ok) {
    res.status(plan.code === "reasonNeeded" ? 400 : 409).json({ error: plan.message });
    return;
  }
  const setParts = ["#st = :status", "updatedAt = :at"];
  const values: Record<string, unknown> = { ":status": plan.status, ":at": at, ":readStatus": record.status, ":by": email };
  if (action === "cancel") {
    setParts.push("cancelledAt = :at", "cancelledByEmail = :by");
  } else {
    setParts.push("decidedAt = :at", "decidedByUserId = :userId", "decidedByEmail = :by");
    values[":userId"] = userId;
  }
  if (plan.decisionNote !== null) {
    setParts.push("decisionNote = :note");
    values[":note"] = plan.decisionNote;
  }
  if (plan.override) {
    setParts.push("#ov = :override");
    values[":override"] = plan.override;
  }
  const found = await availabilityDocClient.send(
    new GetCommand({ TableName: availabilityTableName, Key: { PK: `STORE#${storeId}`, SK: `STAFF#${staffId}` }, ProjectionExpression: "fullName" }),
  );
  const person = { staffId, name: typeof found.Item?.fullName === "string" ? found.Item.fullName : "a removed person" };
  const items: TransactItem[] = [
    {
      Update: {
        TableName: availabilityTableName,
        Key: { PK: record.PK, SK: record.SK },
        UpdateExpression: `SET ${setParts.join(", ")}`,
        ConditionExpression: "attribute_exists(PK) AND #st = :readStatus",
        ExpressionAttributeNames: plan.override ? { "#st": "status", "#ov": "override" } : { "#st": "status" },
        ExpressionAttributeValues: values,
      },
    },
    activityPut(req.auth!, readGatedStore(res), activityOf.availabilityDecided(person, action, record.effectiveFrom, record.shortNotice, at), at, ruling),
    ...(ruling.usesAdminAccess ? [adminAccessCheck(req.auth!)] : []),
  ];
  try {
    await saveTogether(items);
    const saved = await loadAvailability(storeId, staffId, keyParts.effectiveFrom, keyParts.availabilityId);
    res.json(toAvailabilityView(saved ?? record));
  } catch (caught) {
    if (adminAccessGone(caught, items)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return;
    }
    if (caught instanceof TransactionCanceledException) {
      res.status(409).json({ error: "Someone just changed this. Reload to see it." });
      return;
    }
    throw caught;
  }
});

import { Router, type Request, type Response } from "express";
import { DynamoDBClient, ConditionalCheckFailedException, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import type { RosterShiftRecord, StaffRecord } from "@eebra/core/types";
import { addDays, isCalendarDate } from "@eebra/core/roster-week";
import { storePoliciesOf } from "@eebra/core/store-policies";
import {
  PENDING_REQUEST_CEILING,
  REQUEST_STATUSES,
  buildRequestRecord,
  isActiveStatus,
  planDecision,
  planNotice,
  planStaffCancel,
  readReason,
  readRequestDraft,
  requestsOverlap,
  type DecisionAction,
  type RequestDraft,
  type StaffRequestRecord,
} from "@eebra/core/staff-requests";
import { activityOf } from "@eebra/core/activity";
import { ADMIN_GONE_REFUSAL, OWN_ITEM_REFUSAL, activityPut, adminAccessCheck, adminAccessGone, ownItemRuling, saveTogether, type TransactItem } from "../activity-log";
import { requireStoreAccess, readGatedStore, readGatedStoreId } from "../middleware/store-gate";
import { readBrowserToday } from "../browser-today";
import { readLiveStore } from "../live-stores";
import { queryAllPages } from "../query-pages";
import { ID_PATTERN, readBody, readParam } from "../route-helpers";
import { ASKED_TOO_MUCH_MESSAGE, ASK_CLASH_MESSAGE, askPut, askedTooMuch, isAskClash, readAskState, type AskState } from "../ask-guard";

const requestDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const requestTableName = process.env.EEBRA_TABLE_NAME!;

// A request can cover 366 days, so one that overlaps a day started at most this long before it
const LOOKBACK_DAYS = 366;
// The manager inbox shows requests that ended up to this many days ago, and everything still to come
const INBOX_HISTORY_DAYS = 30;
const INBOX_CEILING = 500;

const DRAFT_KEYS = ["kind", "startDate", "endDate", "note"];

export function toRequestView(record: StaffRequestRecord, staffName?: string) {
  return {
    requestId: record.requestId,
    storeId: record.storeId,
    staffId: record.staffId,
    ...(staffName !== undefined ? { staffName } : {}),
    kind: record.kind,
    startDate: record.startDate,
    endDate: record.endDate,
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

// The key parts in a path: a start date and a request id
function readRequestKeyParams(req: Request, res: Response): { startDate: string; requestId: string } | null {
  const startDate = readParam(req, "startDate");
  const requestId = readParam(req, "requestId");
  if (!startDate || !isCalendarDate(startDate) || !requestId || !ID_PATTERN.test(requestId)) {
    res.status(400).json({ error: "Invalid request id" });
    return null;
  }
  return { startDate, requestId };
}

async function loadRequest(storeId: string, startDate: string, requestId: string): Promise<StaffRequestRecord | undefined> {
  const found = await requestDocClient.send(
    new GetCommand({ TableName: requestTableName, Key: { PK: `STORE#${storeId}`, SK: `REQUEST#${startDate}#${requestId}` }, ConsistentRead: true }),
  );
  return found.Item as StaffRequestRecord | undefined;
}

// Who the request is about, for the activity history. Someone deleted since reads as a removed person.
async function personOf(storeId: string, staffId: string): Promise<{ staffId: string; name: string }> {
  const found = await requestDocClient.send(
    new GetCommand({ TableName: requestTableName, Key: { PK: `STORE#${storeId}`, SK: `STAFF#${staffId}` }, ProjectionExpression: "fullName" }),
  );
  return { staffId, name: typeof found.Item?.fullName === "string" ? found.Item.fullName : "a removed person" };
}

// One person's requests that could touch the given days, newest first not guaranteed
async function personsRequestsNear(storeId: string, staffId: string, draft: RequestDraft): Promise<StaffRequestRecord[]> {
  return queryAllPages<StaffRequestRecord>(requestDocClient, {
    TableName: requestTableName,
    IndexName: "gsi1",
    KeyConditionExpression: "GSI1PK = :person AND GSI1SK BETWEEN :from AND :to",
    ExpressionAttributeValues: {
      ":person": `REQ#${storeId}#${staffId}`,
      ":from": addDays(draft.startDate, -LOOKBACK_DAYS),
      ":to": `${draft.endDate}#~`,
    },
  });
}

// Null when fine, otherwise the plain reason the request can't be saved
async function findProblemWithOthers(storeId: string, staffId: string, draft: RequestDraft, asked: AskState): Promise<string | null> {
  const [near, last] = await Promise.all([
    personsRequestsNear(storeId, staffId, draft),
    asked.lastRequestSK === null
      ? null
      : requestDocClient.send(new GetCommand({ TableName: requestTableName, Key: { PK: `STORE#${storeId}`, SK: asked.lastRequestSK }, ConsistentRead: true })),
  ]);
  const newest = last?.Item as StaffRequestRecord | undefined;
  if ([...near.filter((other) => other.SK !== newest?.SK), ...(newest ? [newest] : [])].some((other) => isActiveStatus(other.status) && requestsOverlap(other, draft))) {
    return "There is already a request for some of those days";
  }
  return null;
}

async function countPending(storeId: string, staffId: string): Promise<number> {
  const all = await queryAllPages<StaffRequestRecord>(requestDocClient, {
    TableName: requestTableName,
    IndexName: "gsi1",
    KeyConditionExpression: "GSI1PK = :person",
    ExpressionAttributeValues: { ":person": `REQ#${storeId}#${staffId}` },
  });
  return all.filter((record) => record.status === "pending").length;
}

// The days each request covers, from today on, that the person still has a shift on, so a manager sees them before they
// approve and for as long as the shift stays. From the roster as it stands now, published or not.
async function rosteredDaysOf(storeId: string, today: string, requests: readonly Pick<StaffRequestRecord, "requestId" | "staffId" | "status" | "startDate" | "endDate">[]): Promise<Map<string, string[]>> {
  const coming = requests.filter((request) => isActiveStatus(request.status) && request.endDate >= today);
  const days = new Map<string, string[]>();
  if (coming.length === 0) return days;
  const from = coming.reduce((first, request) => (request.startDate < first ? request.startDate : first), coming[0]!.startDate);
  const to = coming.reduce((last, request) => (request.endDate > last ? request.endDate : last), coming[0]!.endDate);
  const shifts = await queryAllPages<Pick<RosterShiftRecord, "staffId" | "date" | "absence">>(requestDocClient, {
    TableName: requestTableName,
    KeyConditionExpression: "PK = :store AND SK BETWEEN :from AND :to",
    ProjectionExpression: "staffId, #date, absence",
    ExpressionAttributeNames: { "#date": "date" },
    ExpressionAttributeValues: {
      ":store": `STORE#${storeId}`,
      // A week is named by its first day, up to six days before the day itself
      ":from": `ROSTER#${addDays(from < today ? today : from, -6)}`,
      ":to": `ROSTER#${to}#~`,
    },
  });
  for (const request of coming) {
    const mine = shifts.filter((shift) => shift.staffId === request.staffId && !shift.absence && shift.date >= today && shift.date >= request.startDate && shift.date <= request.endDate);
    if (mine.length > 0) days.set(request.requestId, mine.map((shift) => shift.date).sort());
  }
  return days;
}

// ---------------------------------------------------------------- staff: their own requests

export const myRequestsRouter = Router();

// Staff reach only the Staff list entries linked to their sign in. The store and the person always come from
// those links, never from anything the browser claims about the org.
myRequestsRouter.get("/", async (req, res) => {
  const { orgId, staffLinks } = req.auth!;
  const places = [];
  const requests = [];
  for (const link of staffLinks) {
    const [store, staffLookup] = await Promise.all([
      readLiveStore(orgId, link.storeId),
      requestDocClient.send(new GetCommand({ TableName: requestTableName, Key: { PK: `STORE#${link.storeId}`, SK: `STAFF#${link.staffId}` } })),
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
    const own = await queryAllPages<StaffRequestRecord>(requestDocClient, {
      TableName: requestTableName,
      IndexName: "gsi1",
      KeyConditionExpression: "GSI1PK = :person",
      ExpressionAttributeValues: { ":person": `REQ#${link.storeId}#${link.staffId}` },
    });
    for (const record of own) requests.push(toRequestView(record));
  }
  requests.sort((left, right) => (left.startDate === right.startDate ? right.createdAt.localeCompare(left.createdAt) : right.startDate.localeCompare(left.startDate)));
  res.json({ places, requests });
});

myRequestsRouter.post("/", async (req, res) => {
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
  const draftReading = readRequestDraft(body, today);
  if (!draftReading.ok) {
    res.status(400).json({ error: draftReading.message });
    return;
  }
  const [store, staffLookup] = await Promise.all([
    readLiveStore(orgId, storeId),
    requestDocClient.send(new GetCommand({ TableName: requestTableName, Key: { PK: `STORE#${storeId}`, SK: `STAFF#${link.staffId}` } })),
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
  const problem = await findProblemWithOthers(storeId, link.staffId, draftReading.draft, asked);
  if (problem) {
    res.status(409).json({ error: problem });
    return;
  }
  if ((await countPending(storeId, link.staffId)) >= PENDING_REQUEST_CEILING) {
    res.status(409).json({ error: "You have a lot of requests waiting. Wait for some to be answered first." });
    return;
  }

  const record = buildRequestRecord({
    orgId,
    storeId,
    staffId: link.staffId,
    requestId: ulid(),
    draft: draftReading.draft,
    notice: planNotice(draftReading.draft, today, storePoliciesOf(store)),
    at: new Date().toISOString(),
    byUserId: userId,
    byEmail: email,
    byManager: false,
  });
  try {
    await saveTogether([
      { Put: { TableName: requestTableName, Item: record, ConditionExpression: "attribute_not_exists(PK)" } },
      askPut(asked, record, { bySelf: true, requestSK: record.SK }),
    ]);
  } catch (caught) {
    if (!isAskClash(caught)) throw caught;
    res.status(409).json({ error: ASK_CLASH_MESSAGE });
    return;
  }
  res.status(201).json(toRequestView(record));
});

myRequestsRouter.post("/:storeId/:startDate/:requestId/cancel", async (req, res) => {
  const body = readBody(req, res, ["today"]);
  if (!body) return;
  const todayReading = readBrowserToday(body.today);
  if ("error" in todayReading) {
    res.status(400).json({ error: todayReading.error });
    return;
  }
  const storeId = readParam(req, "storeId");
  const keyParts = readRequestKeyParams(req, res);
  if (!keyParts) return;
  if (!storeId || !ID_PATTERN.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }
  const { staffLinks, email } = req.auth!;
  const record = await loadRequest(storeId, keyParts.startDate, keyParts.requestId);
  // Someone else's request looks the same as one that doesn't exist
  const mine = record !== undefined && staffLinks.some((link) => link.storeId === storeId && link.staffId === record.staffId);
  // Nothing changes at a removed store, not even by the person who asked
  if (!record || !mine || record.orgId !== req.auth!.orgId || !(await readLiveStore(req.auth!.orgId, storeId))) {
    res.status(404).json({ error: "Request not found" });
    return;
  }
  const plan = planStaffCancel(record, todayReading.today);
  if (!plan.ok) {
    res.status(409).json({ error: plan.message });
    return;
  }
  const at = new Date().toISOString();
  try {
    const changed = await requestDocClient.send(
      new UpdateCommand({
        TableName: requestTableName,
        Key: { PK: record.PK, SK: record.SK },
        UpdateExpression: "SET #st = :cancelled, cancelledAt = :at, cancelledByEmail = :by, updatedAt = :at",
        ConditionExpression: "attribute_exists(PK) AND #st = :readStatus",
        ExpressionAttributeNames: { "#st": "status" },
        ExpressionAttributeValues: { ":cancelled": "cancelled", ":at": at, ":by": email, ":readStatus": record.status },
        ReturnValues: "ALL_NEW",
      }),
    );
    res.json(toRequestView(changed.Attributes as StaffRequestRecord));
  } catch (caught) {
    if (caught instanceof ConditionalCheckFailedException) {
      res.status(409).json({ error: "That request just changed. Reload to see it." });
      return;
    }
    throw caught;
  }
});

// ---------------------------------------------------------------- managers: the inbox

export const storeRequestsRouter = Router({ mergeParams: true });
storeRequestsRouter.use(requireStoreAccess);

storeRequestsRouter.get("/", async (req, res) => {
  const allowedQuery = ["today", "status"];
  for (const key of Object.keys(req.query)) {
    if (!allowedQuery.includes(key)) {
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
  const statusFilter = req.query.status;
  if (statusFilter !== undefined && !(typeof statusFilter === "string" && (REQUEST_STATUSES as readonly string[]).includes(statusFilter))) {
    res.status(400).json({ error: "Unknown status" });
    return;
  }
  const storeId = readGatedStoreId(res);
  const [records, staffItems] = await Promise.all([
    queryAllPages<StaffRequestRecord>(requestDocClient, {
      TableName: requestTableName,
      KeyConditionExpression: "PK = :store AND SK BETWEEN :from AND :to",
      ExpressionAttributeValues: {
        ":store": `STORE#${storeId}`,
        ":from": `REQUEST#${addDays(today, -(LOOKBACK_DAYS + INBOX_HISTORY_DAYS))}`,
        ":to": "REQUEST#9999-12-31#~",
      },
    }),
    queryAllPages<StaffRecord>(requestDocClient, {
      TableName: requestTableName,
      KeyConditionExpression: "PK = :store AND begins_with(SK, :staff)",
      ExpressionAttributeValues: { ":store": `STORE#${storeId}`, ":staff": "STAFF#" },
    }),
  ]);
  const names = new Map(staffItems.map((person) => [person.staffId, person.fullName]));
  const recentFrom = addDays(today, -INBOX_HISTORY_DAYS);
  const shown = records
    .filter((record) => record.endDate >= recentFrom && (statusFilter === undefined || record.status === statusFilter))
    // Waiting ones first, so a long list never hides one that needs an answer
    .sort((left, right) => Number(right.status === "pending") - Number(left.status === "pending") || left.startDate.localeCompare(right.startDate) || left.requestId.localeCompare(right.requestId));
  const listed = shown.slice(0, INBOX_CEILING);
  listed.sort((left, right) => left.startDate.localeCompare(right.startDate) || left.requestId.localeCompare(right.requestId));
  const rosteredDays = await rosteredDaysOf(storeId, today, listed);
  res.json({ requests: listed.map((record) => ({ ...toRequestView(record, names.get(record.staffId) ?? "Removed person"), rosteredOn: rosteredDays.get(record.requestId) ?? [] })) });
});

// An owner or manager enters a request for someone (a phone call, a note on the fridge). It is approved straight away.
// A short notice one needs the reason, which becomes the recorded override.
storeRequestsRouter.post("/", async (req, res) => {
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
  const draftReading = readRequestDraft(body, today);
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
  const staffLookup = await requestDocClient.send(
    new GetCommand({ TableName: requestTableName, Key: { PK: `STORE#${storeId}`, SK: `STAFF#${staffId}` } }),
  );
  if (!staffLookup.Item) {
    res.status(404).json({ error: "Person not found" });
    return;
  }
  // Entering a request approves it, so a manager can't enter their own without admin access
  const ruling = ownItemRuling(req.auth!, { storeId, staffId });
  if (!ruling.allowed) {
    res.status(403).json(OWN_ITEM_REFUSAL);
    return;
  }
  const asked = await readAskState(storeId, staffId);
  const problem = await findProblemWithOthers(storeId, staffId, draftReading.draft, asked);
  if (problem) {
    res.status(409).json({ error: problem });
    return;
  }

  const at = new Date().toISOString();
  const record = buildRequestRecord({
    orgId,
    storeId,
    staffId,
    requestId: ulid(),
    draft: draftReading.draft,
    notice: planNotice(draftReading.draft, today, storePoliciesOf(store)),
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
    { Put: { TableName: requestTableName, Item: record, ConditionExpression: "attribute_not_exists(PK)" } },
    askPut(asked, record, { bySelf: false, requestSK: record.SK }),
    activityPut(req.auth!, store, activityOf.requestEntered(person, record, at), at, ruling),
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
  const rosteredDays = await rosteredDaysOf(storeId, today, [record]);
  res.status(201).json({ ...toRequestView(record), rosteredOn: rosteredDays.get(record.requestId) ?? [] });
});

storeRequestsRouter.post("/:startDate/:requestId/decision", async (req, res) => {
  const body = readBody(req, res, ["action", "reason"]);
  if (!body) return;
  const keyParts = readRequestKeyParams(req, res);
  if (!keyParts) return;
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
  const record = await loadRequest(storeId, keyParts.startDate, keyParts.requestId);
  if (!record || record.orgId !== orgId) {
    res.status(404).json({ error: "Request not found" });
    return;
  }
  // A request they sent themselves is theirs even if their Staff entry was unlinked since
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
  const values: Record<string, unknown> = { ":status": plan.status, ":at": at, ":readStatus": record.status };
  if (action === "cancel") {
    setParts.push("cancelledAt = :at", "cancelledByEmail = :by");
    values[":by"] = email;
  } else {
    setParts.push("decidedAt = :at", "decidedByUserId = :userId", "decidedByEmail = :by");
    values[":userId"] = userId;
    values[":by"] = email;
  }
  if (plan.decisionNote !== null) {
    setParts.push("decisionNote = :note");
    values[":note"] = plan.decisionNote;
  }
  if (plan.override) {
    setParts.push("#ov = :override");
    values[":override"] = plan.override;
  }
  const items: TransactItem[] = [
    {
      Update: {
        TableName: requestTableName,
        Key: { PK: record.PK, SK: record.SK },
        UpdateExpression: `SET ${setParts.join(", ")}`,
        ConditionExpression: "attribute_exists(PK) AND #st = :readStatus",
        ExpressionAttributeNames: plan.override ? { "#st": "status", "#ov": "override" } : { "#st": "status" },
        ExpressionAttributeValues: values,
      },
    },
    activityPut(req.auth!, readGatedStore(res), activityOf.requestDecided(await personOf(storeId, record.staffId), action, record, at), at, ruling),
    ...(ruling.usesAdminAccess ? [adminAccessCheck(req.auth!)] : []),
  ];
  try {
    await saveTogether(items);
    const saved = await loadRequest(storeId, keyParts.startDate, keyParts.requestId);
    res.json(toRequestView(saved ?? record));
  } catch (caught) {
    if (adminAccessGone(caught, items)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return;
    }
    if (caught instanceof TransactionCanceledException) {
      res.status(409).json({ error: "Someone just changed this request. Reload to see it." });
      return;
    }
    throw caught;
  }
});

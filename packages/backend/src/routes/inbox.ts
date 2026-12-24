import { Router, type Request, type Response } from "express";
import { DynamoDBClient, ConditionalCheckFailedException, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { BatchGetCommand, DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  INBOX_NOTES_PER_STORE,
  MARK_READ_CEILING,
  READ_BY_CEILING,
  decidedWords,
  decisionGsiKey,
  noteWords,
  overstayNow,
  overstayWords,
  planFinish,
  readClockDecision,
  readTimeKey,
  type ClockNoteRecord,
  type DecisionChoice,
} from "@eebra/core/clock-inbox";
import { isStaleOpen, type DecisionKind } from "@eebra/core/clock-times";
import type { AuthenticatedContext, StoreRecord } from "@eebra/core/types";
import { activityOf } from "@eebra/core/activity";
import { ADMIN_GONE_REFUSAL, OWN_ITEM_REFUSAL, activityPut, adminAccessCheck, adminAccessGone, ownItemRuling, saveTogether, type TransactItem } from "../activity-log";
import { readGatedStore, readGatedStoreId, requireStoreAccess } from "../middleware/store-gate";
import { queryAllPages } from "../query-pages";
import { ID_PATTERN, readBody, readParam } from "../route-helpers";
import { closeWithoutClockOut, type ClockRecord } from "./kiosk";

const inboxDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const inboxTableName = process.env.EEBRA_TABLE_NAME!;

// A note's created time in a path or body: an ISO time as the server writes it
const ISO_MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// Waiting notes shown from each store beyond its newest notes. The count is always the full number.
const WAITING_NOTES_PER_STORE = 200;

// PK STORE#<storeId>, SK DECISION#<date>#<staffId>#<timeId>#<kind>: one manager decision on a clock record,
// never edited or deleted. The clock record keeps its real times untouched; pay reads both.
export interface ClockDecisionRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  staffId: string;
  timeId: string;
  timeSK: string;
  date: string;
  kind: DecisionKind;
  choice: DecisionChoice;
  reason: string | null;
  // Only for a missing clock out: the finish the manager set
  finishAt: string | null;
  decidedAt: string;
  decidedByUserId: string;
  decidedByEmail: string;
}

function refuseStaff(req: Request, res: Response): boolean {
  const role = req.auth!.role;
  if (role === "owner" || role === "manager") return false;
  res.status(403).json({ error: "Only owners and managers can see this" });
  return true;
}

// The stores the caller can see: every store for an owner, the given ones for a manager. The org is the token's.
async function visibleStores(req: Request): Promise<Pick<StoreRecord, "storeId" | "name">[]> {
  const caller = req.auth!;
  const stores = await queryAllPages<Pick<StoreRecord, "storeId" | "name">>(inboxDocClient, {
    TableName: inboxTableName,
    KeyConditionExpression: "PK = :orgPartition AND begins_with(SK, :storePrefix)",
    ExpressionAttributeValues: { ":orgPartition": `ORG#${caller.orgId}`, ":storePrefix": "STORE#" },
    ProjectionExpression: "storeId, #storeName",
    ExpressionAttributeNames: { "#storeName": "name" },
  });
  return caller.role === "owner" ? stores : stores.filter((store) => caller.storeIds.includes(store.storeId));
}

// The store's open clock records. One left open 16 hours is closed here as missing a clock out, so the
// manager hears about it even if the person never comes back to the kiosk.
async function readOpenRecords(storeId: string, nowIso: string): Promise<ClockRecord[]> {
  const pointers = await queryAllPages<{ timeSK: string }>(inboxDocClient, {
    TableName: inboxTableName,
    KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :openPrefix)",
    ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":openPrefix": "OPENTIME#" },
    ProjectionExpression: "timeSK",
  });
  const records: ClockRecord[] = [];
  for (let start = 0; start < pointers.length; start += 100) {
    let pending: Record<string, unknown>[] | undefined = pointers.slice(start, start + 100).map((pointer) => ({ PK: `STORE#${storeId}`, SK: pointer.timeSK }));
    for (let round = 0; pending && pending.length > 0; round += 1) {
      // Never quietly miss someone's overstay or forgotten clock out because the table was too busy
      if (round >= 5) throw new Error("Could not read the open clock records");
      const batch = await inboxDocClient.send(new BatchGetCommand({ RequestItems: { [inboxTableName]: { Keys: pending } } }));
      records.push(...((batch.Responses?.[inboxTableName] ?? []) as ClockRecord[]));
      pending = batch.UnprocessedKeys?.[inboxTableName]?.Keys as Record<string, unknown>[] | undefined;
    }
  }
  const open: ClockRecord[] = [];
  for (const record of records) {
    if (record.status !== "open") continue;
    if (isStaleOpen(record, Date.parse(nowIso))) {
      // Someone else may have closed it a moment ago; either way it is no longer open. A failed close is
      // tried again on the next read or kiosk tap, so it never stops the inbox loading.
      try {
        await closeWithoutClockOut(record, nowIso);
      } catch (caught) {
        console.error("Could not close a forgotten clock out from the inbox", caught instanceof Error ? caught.name : "unknown");
      }
      continue;
    }
    open.push(record);
  }
  return open;
}

// Notes about the caller's own clock times that only the owner can decide never count as waiting for them
async function readStoreNotes(storeId: string, caller: AuthenticatedContext): Promise<{ notes: ClockNoteRecord[]; waitingCount: number }> {
  const [newest, waiting, waitingKeys] = await Promise.all([
    inboxDocClient.send(
      new QueryCommand({
        TableName: inboxTableName,
        KeyConditionExpression: "PK = :storePartition AND SK BETWEEN :from AND :to",
        ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":from": "NOTE#", ":to": "NOTE#~" },
        ScanIndexForward: false,
        Limit: INBOX_NOTES_PER_STORE,
      }),
    ),
    // Notes still waiting for a decision, however old, so they don't drop off the list (the newest ones, capped)
    inboxDocClient.send(
      new QueryCommand({
        TableName: inboxTableName,
        IndexName: "gsi1",
        KeyConditionExpression: "GSI1PK = :waiting",
        ExpressionAttributeValues: { ":waiting": decisionGsiKey(storeId) },
        ScanIndexForward: false,
        Limit: WAITING_NOTES_PER_STORE,
      }),
    ),
    // And how many there are, who they are about only
    queryAllPages<{ staffId: string }>(inboxDocClient, {
      TableName: inboxTableName,
      IndexName: "gsi1",
      KeyConditionExpression: "GSI1PK = :waiting",
      ExpressionAttributeValues: { ":waiting": decisionGsiKey(storeId) },
      ProjectionExpression: "staffId",
    }),
  ]);
  const byId = new Map<string, ClockNoteRecord>();
  // The table read is the latest; the index can lag a moment behind a decision
  // (the index can lag a moment behind a decision; deciding again then answers "already decided")
  for (const note of (waiting.Items ?? []) as ClockNoteRecord[]) byId.set(note.noteId, note);
  for (const note of (newest.Items ?? []) as ClockNoteRecord[]) byId.set(note.noteId, note);
  return { notes: [...byId.values()], waitingCount: waitingKeys.filter((note) => ownItemRuling(caller, { storeId, staffId: note.staffId }).allowed).length };
}

function timeKeyParts(timeSK: string | null): { date: string; staffId: string; timeId: string } | null {
  if (!timeSK) return null;
  const [, date, staffId, timeId] = timeSK.split("#");
  return date && staffId && timeId ? { date, staffId, timeId } : null;
}

function noteView(note: ClockNoteRecord, storeName: string, caller: AuthenticatedContext) {
  const waiting = note.needsDecision && !note.resolvedAt;
  return {
    // True when this is about the caller's own clock time and only the owner can decide it
    ownerDecides: note.needsDecision && !ownItemRuling(caller, { storeId: note.storeId, staffId: note.staffId }).allowed,
    storeId: note.storeId,
    storeName,
    noteId: note.noteId,
    createdAt: note.createdAt,
    kind: note.kind,
    staffId: note.staffId,
    fullName: note.fullName,
    timeZone: note.timeZone,
    time: timeKeyParts(note.timeSK),
    inAt: note.inAt,
    outAt: note.outAt,
    rosteredStartAt: note.rosteredStartAt,
    rosteredEndAt: note.rosteredEndAt,
    unread: !(note.readBy ?? []).includes(caller.userId),
    waiting,
    words: noteWords(note),
    resolved: note.resolvedAt
      ? { at: note.resolvedAt, byEmail: note.resolvedByEmail ?? null, words: note.resolvedChoice ? decidedWords(note, note.resolvedChoice, note.resolvedFinishAt ?? null) : "Decided" }
      : null,
  };
}

export const inboxRouter = Router();

// The inbox: clock time notes from every store the caller can see, newest first, plus who is still clocked in
// past their finish (worked out now, never stored). Fetched when a page loads and when the tab comes back,
// never on a timer.
inboxRouter.get("/", async (req, res) => {
  if (refuseStaff(req, res)) return;
  if (Object.keys(req.query).length > 0) {
    res.status(400).json({ error: "The inbox takes no query" });
    return;
  }
  const caller = req.auth!;
  const stores = await visibleStores(req);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const perStore = await Promise.all(
    stores.map(async (store) => {
      const open = await readOpenRecords(store.storeId, nowIso);
      const { notes, waitingCount } = await readStoreNotes(store.storeId, caller);
      const live = open.flatMap((record) => {
        const past = overstayNow(record, now);
        if (past === null || !record.rostered) return [];
        return [
          {
            storeId: store.storeId,
            storeName: store.name,
            staffId: record.staffId,
            fullName: record.fullName,
            inAt: record.inAt,
            rosteredEndAt: record.rostered.endAt,
            minutesPast: past,
            words: overstayWords(record.fullName, record.timeZone, record.rostered.endAt, past),
          },
        ];
      });
      return { notes: notes.map((note) => noteView(note, store.name, caller)), live, waitingCount };
    }),
  );
  const notes = perStore.flatMap((part) => part.notes).sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.noteId.localeCompare(left.noteId));
  const live = perStore.flatMap((part) => part.live).sort((left, right) => right.minutesPast - left.minutesPast);
  res.set("Cache-Control", "no-store");
  res.json({
    notes,
    live,
    unreadCount: notes.filter((note) => note.unread && !(note.waiting && note.ownerDecides)).length,
    waitingCount: perStore.reduce((sum, part) => sum + part.waitingCount, 0),
    serverTime: nowIso,
  });
});

// Marks notes as read by the caller. Notes from stores the caller can't see, or that don't exist, are skipped.
inboxRouter.post("/read", async (req, res) => {
  if (refuseStaff(req, res)) return;
  const body = readBody(req, res, ["notes"]);
  if (!body) return;
  const raw = body.notes;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MARK_READ_CEILING) {
    res.status(400).json({ error: `Notes must be a list of 1 to ${MARK_READ_CEILING}` });
    return;
  }
  const keys: { storeId: string; createdAt: string; noteId: string }[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      res.status(400).json({ error: "Each note is { storeId, createdAt, noteId }" });
      return;
    }
    const { storeId, createdAt, noteId, ...rest } = entry as Record<string, unknown>;
    if (Object.keys(rest).length > 0 || typeof storeId !== "string" || !ID_PATTERN.test(storeId) || typeof noteId !== "string" || !ID_PATTERN.test(noteId) || typeof createdAt !== "string" || !ISO_MOMENT.test(createdAt)) {
      res.status(400).json({ error: "Each note is { storeId, createdAt, noteId }" });
      return;
    }
    keys.push({ storeId, createdAt, noteId });
  }
  const caller = req.auth!;
  const allowed = new Set((await visibleStores(req)).map((store) => store.storeId));
  let marked = 0;
  for (const key of keys) {
    if (!allowed.has(key.storeId)) continue;
    try {
      await inboxDocClient.send(
        new UpdateCommand({
          TableName: inboxTableName,
          Key: { PK: `STORE#${key.storeId}`, SK: `NOTE#${key.createdAt}#${key.noteId}` },
          UpdateExpression: "SET readBy = list_append(if_not_exists(readBy, :none), :me)",
          // The org check keeps a store id from another business out, even if one ever matched
          ConditionExpression: "attribute_exists(PK) AND orgId = :org AND NOT contains(readBy, :userId) AND size(readBy) < :ceiling",
          ExpressionAttributeValues: { ":none": [], ":me": [caller.userId], ":org": caller.orgId, ":userId": caller.userId, ":ceiling": READ_BY_CEILING },
        }),
      );
      marked += 1;
    } catch (caught) {
      // Already read, gone, or not this business: nothing to do
      if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
    }
  }
  res.json({ marked });
});

// Decisions on clock records, mounted at /stores/:storeId/times behind the store gate
export const clockTimesRouter = Router({ mergeParams: true });
clockTimesRouter.use(requireStoreAccess);

clockTimesRouter.post("/:date/:staffId/:timeId/decision", async (req, res) => {
  const body = readBody(req, res, ["kind", "choice", "reason", "finishDate", "finishTime"]);
  if (!body) return;
  const timeSK = readTimeKey(readParam(req, "date"), readParam(req, "staffId"), readParam(req, "timeId"), ID_PATTERN);
  if (!timeSK) {
    res.status(400).json({ error: "Invalid clock record" });
    return;
  }
  const reading = readClockDecision(body);
  if (!reading.ok) {
    res.status(400).json({ error: reading.message });
    return;
  }
  const { kind, choice, reason, finishDate, finishTime } = reading.input;
  const storeId = readGatedStoreId(res);
  const { orgId, userId, email } = req.auth!;
  const partition = `STORE#${storeId}`;

  const found = await inboxDocClient.send(new GetCommand({ TableName: inboxTableName, Key: { PK: partition, SK: timeSK }, ConsistentRead: true }));
  const record = found.Item as ClockRecord | undefined;
  if (!record || record.orgId !== orgId) {
    res.status(404).json({ error: "Clock record not found" });
    return;
  }
  // A manager who also works shifts doesn't decide their own pay, unless the owner gave them admin access.
  // The owner, who answers to nobody in Eebra, can.
  const caller = req.auth!;
  const ruling = ownItemRuling(caller, { storeId, staffId: record.staffId });
  if (!ruling.allowed) {
    res.status(403).json(OWN_ITEM_REFUSAL);
    return;
  }
  if (!record.needsDecision.includes(kind)) {
    res.status(409).json({ error: "This clock time doesn't need that decision" });
    return;
  }

  let finishAt: string | null = null;
  if (choice === "setFinish") {
    if (record.status !== "noClockOut") {
      res.status(409).json({ error: "A finish time is only set for a clock in with no clock out" });
      return;
    }
    const finish = planFinish(record, record.timeZone, finishDate!, finishTime!, Date.now());
    if (!finish.ok) {
      res.status(400).json({ error: finish.message });
      return;
    }
    finishAt = finish.finishAt;
  }

  const decidedAt = new Date().toISOString();
  const decision: ClockDecisionRecord = {
    PK: partition,
    SK: `DECISION#${record.date}#${record.staffId}#${record.timeId}#${kind}`,
    orgId,
    storeId,
    staffId: record.staffId,
    timeId: record.timeId,
    timeSK,
    date: record.date,
    kind,
    choice,
    reason,
    finishAt,
    decidedAt,
    decidedByUserId: userId,
    decidedByEmail: email,
  };
  const noteSK = record.noteKeys?.[kind];
  const person = { staffId: record.staffId, name: record.fullName };
  const items: TransactItem[] = [
    // One decision per kind per record, never replaced: a second manager deciding at the same moment is refused
    { Put: { TableName: inboxTableName, Item: decision, ConditionExpression: "attribute_not_exists(PK)" } },
    {
      ConditionCheck: {
        TableName: inboxTableName,
        Key: { PK: partition, SK: timeSK },
        ConditionExpression: "attribute_exists(PK) AND contains(needsDecision, :kind)",
        ExpressionAttributeValues: { ":kind": kind },
      },
    },
    ...(noteSK
      ? [
          {
            Update: {
              TableName: inboxTableName,
              Key: { PK: partition, SK: noteSK },
              UpdateExpression: "SET resolvedAt = :at, resolvedByEmail = :by, resolvedChoice = :choice, resolvedFinishAt = :finish REMOVE GSI1PK, GSI1SK",
              ConditionExpression: "attribute_exists(PK)",
              ExpressionAttributeValues: { ":at": decidedAt, ":by": email, ":choice": choice, ":finish": finishAt },
            },
          },
        ]
      : []),
    activityPut(caller, readGatedStore(res), activityOf.clockDecided(person, record, kind, choice, finishAt, decidedAt), decidedAt, ruling),
    ...(ruling.usesAdminAccess ? [adminAccessCheck(caller)] : []),
  ];
  try {
    await saveTogether(items);
  } catch (caught) {
    if (adminAccessGone(caught, items)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return;
    }
    if (!(caught instanceof TransactionCanceledException)) throw caught;
    const earlier = await inboxDocClient.send(new GetCommand({ TableName: inboxTableName, Key: { PK: partition, SK: decision.SK }, ConsistentRead: true }));
    const made = earlier.Item as ClockDecisionRecord | undefined;
    res.status(409).json({
      error: made ? `${made.decidedByEmail} already decided this` : "Something changed at the same moment. Reload and try again",
      decision: made ? decisionView(made) : null,
    });
    return;
  }
  res.status(201).json({ decision: decisionView(decision) });
});

function decisionView(decision: ClockDecisionRecord) {
  return {
    kind: decision.kind,
    choice: decision.choice,
    reason: decision.reason,
    finishAt: decision.finishAt,
    decidedAt: decision.decidedAt,
    decidedByEmail: decision.decidedByEmail,
  };
}

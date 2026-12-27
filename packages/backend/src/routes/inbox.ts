import { Router, type Request, type Response } from "express";
import { DynamoDBClient, ConditionalCheckFailedException, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { BatchGetCommand, DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { clockTimesWords, lastTimeOf,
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
} from "@eebra/core/clock-inbox";
import { ANSWER_CEILING, answerNumber, type ClockTimes } from "@eebra/core/clock-corrections";
import { heldTapDay } from "@eebra/core/held-taps";
import { isStaleOpen } from "@eebra/core/clock-times";
import { localMomentIn } from "@eebra/core/kiosk";
import { plainHourlyCents, type RosterCostPerson } from "@eebra/core/roster-cost";
import { classificationForStore, staffWageExtrasOf } from "@eebra/core/staff-wage-settings";
import { normalizeStandingShifts } from "@eebra/core/standing-shifts";
import type { AuthenticatedContext, StaffRecord, StoreRecord } from "@eebra/core/types";
import { activityOf } from "@eebra/core/activity";
import { ADMIN_GONE_REFUSAL, OWN_ITEM_REFUSAL, activityPut, adminAccessCheck, adminAccessGone, ownItemRuling, saveTogether, type TransactItem } from "../activity-log";
import {
  answerKey,
  editCountPut,
  findClash,
  questionsNow,
  readShiftSiblings,
  readClockEntry,
  readEditCount,
  readIsShiftworker,
  settleItems,
  timesOf,
  type ClockDecisionRecord,
  type ClockEntry,
} from "../clock-records";
import { addMealBreak } from "./clock-corrections";
import { readGatedStore, readGatedStoreId, requireStoreAccess } from "../middleware/store-gate";
import { listLiveStores } from "../live-stores";
import { queryAllPages, queryUpTo } from "../query-pages";
import { ID_PATTERN, readBody, readParam } from "../route-helpers";
import { closeWithoutClockOut, type ClockRecord } from "./kiosk";

const inboxDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const inboxTableName = process.env.EEBRA_TABLE_NAME!;

// A note's created time in a path or body: an ISO time as the server writes it
const ISO_MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// Waiting notes shown from each store beyond its newest notes. The count is always the full number.
const WAITING_NOTES_PER_STORE = 200;

function refuseStaff(req: Request, res: Response): boolean {
  const role = req.auth!.role;
  if (role === "owner" || role === "manager") return false;
  res.status(403).json({ error: "Only owners and managers can see this" });
  return true;
}

// The stores the caller can see: every store for an owner, the given ones for a manager, never a removed one.
// The org is the token's.
async function visibleStores(req: Request): Promise<StoreRecord[]> {
  const caller = req.auth!;
  const stores = await listLiveStores(caller.orgId);
  return caller.role === "owner" ? stores : stores.filter((store) => caller.storeIds.includes(store.storeId));
}

// Every clock record the store's open pointers lead to, forgotten ones included. Reads only.
export async function readPointedRecords(storeId: string): Promise<ClockRecord[]> {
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
  return records.filter((record) => record.status === "open");
}

// The store's open clock records. One left open 16 hours is closed here as missing a clock out, so the
// manager hears about it even if the person never comes back to the kiosk.
async function readOpenRecords(storeId: string, nowIso: string): Promise<ClockRecord[]> {
  const open: ClockRecord[] = [];
  for (const record of await readPointedRecords(storeId)) {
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
    queryUpTo<ClockNoteRecord>(
      inboxDocClient,
      {
        TableName: inboxTableName,
        KeyConditionExpression: "PK = :storePartition AND SK BETWEEN :from AND :to",
        ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":from": "NOTE#", ":to": "NOTE#~" },
        ScanIndexForward: false,
      },
      INBOX_NOTES_PER_STORE,
    ),
    // Notes still waiting for a decision, however old, so they don't drop off the list (the newest ones, capped)
    queryUpTo<ClockNoteRecord>(
      inboxDocClient,
      {
        TableName: inboxTableName,
        IndexName: "gsi1",
        KeyConditionExpression: "GSI1PK = :waiting",
        ExpressionAttributeValues: { ":waiting": decisionGsiKey(storeId) },
        ScanIndexForward: false,
      },
      WAITING_NOTES_PER_STORE,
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
  for (const note of waiting) byId.set(note.noteId, note);
  for (const note of newest) byId.set(note.noteId, note);
  return { notes: [...byId.values()], waitingCount: waitingKeys.filter((note) => ownItemRuling(caller, { storeId, staffId: note.staffId }).allowed).length };
}

function timeKeyParts(timeSK: string | null): { date: string; staffId: string; timeId: string } | null {
  if (!timeSK) return null;
  const [, date, staffId, timeId] = timeSK.split("#");
  return date && staffId && timeId ? { date, staffId, timeId } : null;
}

// What each late meal break's extra comes to, by note id: the minutes at the award's percent of the person's plain rate,
// the same sum as the wage engine. Worked out here on every read, never saved. A note is left out when its times or pay
// changed since, or the person is gone or can't be costed; it then says the rest without an amount.
async function lateBreakCents(store: StoreRecord, notes: readonly ClockNoteRecord[]): Promise<Map<string, number>> {
  const cents = new Map<string, number>();
  const late = notes.filter((note) => note.kind === "lateMealBreak" && !note.resolvedAt && note.inAt);
  const ids = [...new Set(late.map((note) => note.staffId))];
  const people = new Map<string, StaffRecord>();
  for (let start = 0; start < ids.length; start += 100) {
    const Keys = ids.slice(start, start + 100).map((staffId) => ({ PK: `STORE#${store.storeId}`, SK: `STAFF#${staffId}` }));
    const batch = await inboxDocClient.send(new BatchGetCommand({ RequestItems: { [inboxTableName]: { Keys } } }));
    // One the table was too busy to send only leaves the amount off
    for (const found of (batch.Responses?.[inboxTableName] ?? []) as StaffRecord[]) people.set(found.staffId, found);
  }
  const awardCode = store.awardCode ?? null;
  for (const note of late) {
    const staff = people.get(note.staffId);
    if (!staff) continue;
    const person: RosterCostPerson = {
      ...staffWageExtrasOf(staff),
      staffId: staff.staffId,
      dateOfBirth: staff.dateOfBirth,
      employmentType: staff.employmentType ?? null,
      classification: classificationForStore(staff.classification, awardCode),
      startDate: staff.startDate ?? null,
      standingShifts: normalizeStandingShifts(staff.standingShifts),
    };
    const rate = plainHourlyCents({ awardCode, weekStartDay: store.weekStartDay ?? 1 }, person, localMomentIn(note.timeZone, Date.parse(note.inAt!)).date);
    if (rate !== null) cents.set(note.noteId, Math.round((rate * (note.minutes ?? 0) * (note.extraPercent ?? 0)) / 6000));
  }
  return cents;
}

// Most waiting clock ins with no shift, or with times a tablet kept, whose times is looked up from each store at once
const FINISH_LOOKUPS_PER_STORE = 40;

// When people waiting for approval finished, by note id: the note was written at clock in, and "Approve these hours?"
// can't be answered without knowing the hours. Corrections count. One past the ceiling, or that
// couldn't be read, is left out: the inbox still loads and only says less.
async function finishesFor(store: StoreRecord, notes: readonly ClockNoteRecord[]): Promise<Map<string, { outAt: string | null; stillIn: boolean; times: ClockTimes }>> {
  const asking = notes
    .filter((note) => (note.kind === "unrostered" || note.kind === "tabletTime") && note.needsDecision && !note.resolvedAt && note.timeSK)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, FINISH_LOOKUPS_PER_STORE);
  const found = await Promise.all(
    asking.map(async (note) => {
      try {
        return await readClockEntry(store.storeId, store.orgId, note.timeSK!);
      } catch (caught) {
        console.error("Could not look up a finish for the inbox", caught instanceof Error ? caught.name : "unknown");
        return undefined;
      }
    }),
  );
  const finishes = new Map<string, { outAt: string | null; stillIn: boolean; times: ClockTimes }>();
  asking.forEach((note, index) => {
    const entry = found[index];
    if (entry) finishes.set(note.noteId, { outAt: timesOf(entry).outAt, stillIn: entry.record.status === "open", times: timesOf(entry) });
  });
  return finishes;
}

// What a closed note says: the answer, whether it was changed, and whether the times were corrected since
function resolvedWords(note: ClockNoteRecord): string {
  if (note.kind === "lateMealBreak") return note.correctedAt ? "Times corrected" : "Paid hours changed";
  if (!note.resolvedChoice) return note.correctedAt ? "Times corrected" : note.closedUnasked ? "No longer needs an answer" : "Decided";
  const words = decidedWords(note, note.resolvedChoice, note.resolvedFinishAt ?? null);
  return `${words}${note.resolvedChanged ? " (changed)" : ""}${note.correctedAt ? ". The times were corrected since" : ""}`;
}

function noteView(note: ClockNoteRecord & { stillIn?: boolean; times?: ClockTimes }, storeName: string, caller: AuthenticatedContext, extraCents: number | null) {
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
    // The day to look at on Clock times, for a tap that has no clock record
    day: note.tapAt ? heldTapDay(note.timeZone, note.tapAt) : null,
    // Kept by a tablet: every time as it is now, and the latest of them, sent back with the answer
    timesWords: note.kind === "tabletTime" && note.times ? clockTimesWords(note.timeZone, note.times).replace("no clock out", "still in").replace(", no breaks", "") : null,
    seenAt: note.kind === "tabletTime" && note.times ? lastTimeOf(note.times) : null,
    inAt: note.inAt,
    outAt: note.outAt,
    rosteredStartAt: note.rosteredStartAt,
    rosteredEndAt: note.rosteredEndAt,
    unread: !(note.readBy ?? []).includes(caller.userId),
    waiting,
    words: noteWords(note, extraCents),
    resolved: note.resolvedAt
      ? { at: note.resolvedAt, byEmail: note.resolvedByEmail ?? null, answered: Boolean(note.resolvedChoice), words: resolvedWords(note) }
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
      const [extras, finishes] = await Promise.all([lateBreakCents(store, notes), finishesFor(store, notes)]);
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
      return { notes: notes.map((note) => noteView({ ...note, ...finishes.get(note.noteId) }, store.name, caller, extras.get(note.noteId) ?? null)), live, waitingCount };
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
  const body = readBody(req, res, ["kind", "choice", "reason", "finishDate", "finishTime", "replaces", "breakStart", "breakEnd", "seenAt"]);
  if (!body) return;
  const timeSK = readTimeKey(readParam(req, "date"), readParam(req, "staffId"), readParam(req, "timeId"), ID_PATTERN);
  if (!timeSK) {
    res.status(400).json({ error: "Invalid clock record" });
    return;
  }
  // "They had one" is a correction, not an answer: the break is added to the times (clock-corrections.ts)
  if (body.kind === "noMealBreak" && body.choice === "hadBreak") {
    await addMealBreak(req, res, timeSK, body);
    return;
  }
  if (body.breakStart !== undefined || body.breakEnd !== undefined) {
    res.status(400).json({ error: "Break times are only for a meal break they had" });
    return;
  }
  const reading = readClockDecision(body);
  if (!reading.ok) {
    res.status(400).json({ error: reading.message });
    return;
  }
  const { kind, choice, reason, finishDate, finishTime } = reading.input;
  const storeId = readGatedStoreId(res);
  const store = readGatedStore(res);
  const { orgId, userId, email } = req.auth!;
  const partition = `STORE#${storeId}`;
  const replaces = readReplaces(body.replaces);
  if (replaces === undefined) {
    res.status(400).json({ error: "replaces must be the number of the answer it changes" });
    return;
  }

  const entry = await readClockEntry(storeId, orgId, timeSK);
  if (!entry) {
    res.status(404).json({ error: "Clock record not found" });
    return;
  }
  const { saved } = entry;
  // A manager who also works shifts doesn't decide their own pay, unless the owner gave them admin access.
  // The owner, who answers to nobody in Eebra, can.
  const caller = req.auth!;
  const ruling = ownItemRuling(caller, { storeId, staffId: saved.staffId });
  if (!ruling.allowed) {
    res.status(403).json(OWN_ITEM_REFUSAL);
    return;
  }
  const now = Date.now();
  const decidedAt = new Date(now).toISOString();
  const [isShiftworker, siblings] = await Promise.all([readIsShiftworker(storeId, saved.staffId), readShiftSiblings(saved)]);
  const asked = new Set([...(entry.corrections.length === 0 ? saved.needsDecision : []), ...questionsNow(entry, store, isShiftworker, decidedAt, siblings)]);
  if (entry.record.notWorked || !asked.has(kind)) {
    res.status(409).json({ error: entry.record.notWorked ? "This clock time is marked as not worked" : "This clock time doesn't need that decision" });
    return;
  }
  // More kept taps can arrive while a manager reads: nobody confirms a finish they never saw
  if (kind === "tabletTime" && body.seenAt !== undefined && body.seenAt !== lastTimeOf(timesOf(entry))) {
    res.status(409).json({ error: "More times came in from the tablet since you opened this. Check them again" });
    return;
  }
  // The answer that counts now, if any. Changing it has to name it, so two managers never answer over each other.
  const standing = entry.decisions.find((made) => made.kind === kind);
  if (standing && replaces === null) {
    res.status(409).json({ error: `${standing.decidedByEmail} already decided this`, decision: decisionView(standing) });
    return;
  }
  if (replaces !== null && (!standing || answerNumber(standing) !== replaces)) {
    res.status(409).json({ error: "That answer changed since you opened this. Reload to see the latest", decision: standing ? decisionView(standing) : null });
    return;
  }

  let finishAt: string | null = null;
  if (choice === "setFinish") {
    const finish = planFinish(entry.record, saved.timeZone, finishDate!, finishTime!, now);
    if (!finish.ok) {
      res.status(400).json({ error: finish.message });
      return;
    }
    finishAt = finish.finishAt;
  }
  if (standing) {
    if (standing.choice === choice && standing.finishAt === finishAt) {
      res.status(400).json({ error: "That's already the answer" });
      return;
    }
    if (reason === null) {
      res.status(400).json({ error: "Say why the answer changed" });
      return;
    }
  }
  const number = Math.max(0, ...entry.answers.filter((made) => made.kind === kind).map(answerNumber)) + 1;
  if (number > ANSWER_CEILING) {
    res.status(409).json({ error: `This has been answered ${ANSWER_CEILING} times, the most Eebra keeps. Edit the times instead` });
    return;
  }
  // A finish time must not run into the person's next shift
  const edits = finishAt ? await readEditCount(storeId, saved.staffId) : 0;
  if (finishAt) {
    const clash = await findClash(saved, { inAt: entry.record.inAt, outAt: finishAt });
    if (clash) {
      res.status(409).json({ error: clash });
      return;
    }
  }

  const decision: ClockDecisionRecord = {
    PK: partition,
    SK: answerKey(saved, kind, number),
    orgId,
    storeId,
    staffId: saved.staffId,
    timeId: saved.timeId,
    timeSK,
    date: saved.date,
    kind,
    choice,
    reason,
    finishAt,
    decidedAt,
    decidedByUserId: userId,
    decidedByEmail: email,
    ...(number > 1 ? { number } : {}),
    about: timesOf(entry),
  };
  const was = standing ? decidedWords({ ...noteTimes(entry), kind }, standing.choice, standing.finishAt) : null;
  const items: TransactItem[] = [
    // Every answer is its own item, never replaced: a second manager answering at the same moment is refused
    { Put: { TableName: inboxTableName, Item: decision, ConditionExpression: "attribute_not_exists(PK)" } },
    // What is asked now, and the notes that ask it
    ...settleItems({ before: entry, answer: decision, siblings, store, isShiftworker, at: decidedAt, byEmail: email }).items,
    ...(finishAt ? [editCountPut(storeId, orgId, saved.staffId, edits)] : []),
    activityPut(caller, store, activityOf.clockDecided({ staffId: saved.staffId, name: saved.fullName }, entry.record, kind, choice, finishAt, decidedAt, was), decidedAt, ruling),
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

// The number of the answer being changed, null when none is, undefined when it isn't one
function readReplaces(raw: unknown): number | null | undefined {
  if (raw === undefined || raw === null) return null;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= ANSWER_CEILING ? raw : undefined;
}

function noteTimes(entry: ClockEntry) {
  const { record } = entry;
  return { timeZone: record.timeZone, inAt: record.inAt, outAt: record.outAt, rosteredStartAt: record.rostered?.startAt ?? null, rosteredEndAt: record.rostered?.endAt ?? null };
}

function decisionView(decision: ClockDecisionRecord) {
  return {
    kind: decision.kind,
    number: answerNumber(decision),
    choice: decision.choice,
    reason: decision.reason,
    finishAt: decision.finishAt,
    decidedAt: decision.decidedAt,
    decidedByEmail: decision.decidedByEmail,
  };
}

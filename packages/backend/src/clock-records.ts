import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import type { ClockNoteRecord, DecisionChoice } from "@eebra/core/clock-inbox";
import {
  clashWith,
  finishInForce,
  inForce,
  lateMealBreakOf,
  mealBreakExtraFrom,
  questionsFor,
  shiftStartAt,
  type ClockTimes,
  type InForce,
  type LateMealBreak,
  type TimeAnswer,
  type TimeCorrection,
} from "@eebra/core/clock-corrections";
import type { DecisionKind } from "@eebra/core/clock-times";
import { localMomentIn } from "@eebra/core/kiosk";
import { addDays } from "@eebra/core/roster-week";
import type { StaffRecord, StoreRecord } from "@eebra/core/types";
import type { TransactItem } from "./activity-log";
import { lateMealBreakNote, noteKeysOf, notePuts, notesForRecord } from "./clock-notes";
import { queryAllPages } from "./query-pages";
import type { ClockRecord } from "./routes/kiosk";

// Clock records as everything outside the kiosk reads them: the saved record, every correction beside it and every
// answer, turned into the times in force by the one core function (inForce). A route that read a TIME# item on its own
// would miss a correction, so all of them come through here.

const recordsDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const recordsTableName = process.env.EEBRA_TABLE_NAME!;

// PK STORE#<storeId>, SK CORRECT#<date>#<staffId>#<timeId>#<number>: one correction by a manager, never edited or
// deleted. The clock record keeps what the kiosk saved.
export interface ClockCorrectionRecord extends TimeCorrection {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  staffId: string;
  date: string;
  byUserId: string;
}

// PK STORE#<storeId>, SK DECISION#<date>#<staffId>#<timeId>#<kind>, and #<kind>#<number> from the second answer on:
// one manager answer about a clock record, never edited or deleted. The latest one counts while it is still about the
// times in force.
export interface ClockDecisionRecord extends TimeAnswer {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  staffId: string;
  timeSK: string;
  date: string;
  choice: DecisionChoice;
  reason: string | null;
  // Only for a missing clock out: the finish the manager set
  finishAt: string | null;
  decidedAt: string;
  decidedByUserId: string;
  decidedByEmail: string;
}

export interface ClockEntry extends InForce<ClockRecord, ClockDecisionRecord> {
  // As the kiosk (or whoever added it) saved it
  saved: ClockRecord;
  corrections: ClockCorrectionRecord[];
  // Every answer ever given, latest last, whether or not it still counts
  answers: ClockDecisionRecord[];
}

function entryOf(saved: ClockRecord, corrections: readonly ClockCorrectionRecord[], answers: readonly ClockDecisionRecord[]): ClockEntry {
  const now = inForce(saved, corrections, answers);
  return {
    ...now,
    saved,
    corrections: now.corrections as ClockCorrectionRecord[],
    answers: answers.filter((answer) => answer.timeId === saved.timeId).sort((left, right) => left.decidedAt.localeCompare(right.decidedAt)),
  };
}

// Every clock record of a store with a record date from `from` to `to`, or only one person's. A record's date is the
// rostered day (or the store date at clock in), and its shift can start the day before or the day after, so a week
// reads one day either side.
export async function readClockEntries(range: { storeId: string; orgId: string; from: string; to: string; staffId?: string; consistent?: boolean }): Promise<ClockEntry[]> {
  const { storeId, orgId, from, to, staffId, consistent } = range;
  const query = (prefix: string) => ({
    TableName: recordsTableName,
    KeyConditionExpression: "PK = :store AND SK BETWEEN :fromKey AND :toKey",
    ExpressionAttributeValues: {
      ":store": `STORE#${storeId}`,
      ":fromKey": `${prefix}#${from}#`,
      ":toKey": `${prefix}#${to}#~`,
      ...(staffId ? { ":person": staffId } : {}),
    },
    ...(staffId ? { FilterExpression: "staffId = :person" } : {}),
    ...(consistent ? { ConsistentRead: true } : {}),
  });
  const [records, corrections, answers] = await Promise.all([
    queryAllPages<ClockRecord>(recordsDocClient, query("TIME")),
    queryAllPages<ClockCorrectionRecord>(recordsDocClient, query("CORRECT")),
    queryAllPages<ClockDecisionRecord>(recordsDocClient, query("DECISION")),
  ]);
  const correctionsById = groupByRecord(corrections, orgId);
  const answersById = groupByRecord(answers, orgId);
  return records.filter((record) => record.orgId === orgId).map((record) => entryOf(record, correctionsById.get(record.timeId) ?? [], answersById.get(record.timeId) ?? []));
}

function groupByRecord<T extends { orgId: string; timeId: string }>(items: readonly T[], orgId: string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    if (item.orgId !== orgId) continue;
    const group = groups.get(item.timeId);
    if (group) group.push(item);
    else groups.set(item.timeId, [item]);
  }
  return groups;
}

function besideKey(prefix: "CORRECT" | "DECISION", record: Pick<ClockRecord, "date" | "staffId" | "timeId">): string {
  return `${prefix}#${record.date}#${record.staffId}#${record.timeId}#`;
}

function readBeside<T>(prefix: "CORRECT" | "DECISION", record: ClockRecord): Promise<T[]> {
  return queryAllPages<T>(recordsDocClient, {
    TableName: recordsTableName,
    KeyConditionExpression: "PK = :store AND begins_with(SK, :prefix)",
    ExpressionAttributeValues: { ":store": record.PK, ":prefix": besideKey(prefix, record) },
    ConsistentRead: true,
  });
}

// The answers given about one record, for the kiosk at clock out
export function readAnswers(record: ClockRecord): Promise<ClockDecisionRecord[]> {
  return readBeside<ClockDecisionRecord>("DECISION", record);
}

// One record, read consistently for a change. Undefined when it isn't there or isn't this business's.
export async function readClockEntry(storeId: string, orgId: string, timeSK: string): Promise<ClockEntry | undefined> {
  const found = await recordsDocClient.send(new GetCommand({ TableName: recordsTableName, Key: { PK: `STORE#${storeId}`, SK: timeSK }, ConsistentRead: true }));
  const saved = found.Item as ClockRecord | undefined;
  if (!saved || saved.orgId !== orgId) return undefined;
  const [corrections, answers] = await Promise.all([readBeside<ClockCorrectionRecord>("CORRECT", saved), readAnswers(saved)]);
  return entryOf(saved, corrections, answers);
}

export function correctionKey(record: Pick<ClockRecord, "date" | "staffId" | "timeId">, number: number): string {
  return `${besideKey("CORRECT", record)}${String(number).padStart(2, "0")}`;
}

// The first answer keeps the key answers always had, so an older record is never answered twice
export function answerKey(record: Pick<ClockRecord, "date" | "staffId" | "timeId">, kind: DecisionKind, number: number): string {
  return `${besideKey("DECISION", record)}${kind}${number === 1 ? "" : `#${String(number).padStart(2, "0")}`}`;
}

// The times in force with the finish known so far: what an answer is about, and what a correction starts from
export function timesOf(entry: Pick<ClockEntry, "record" | "decisions">): ClockTimes {
  return { inAt: entry.record.inAt, outAt: finishInForce(entry.record, entry.decisions), breaks: entry.record.breaks };
}

// Retail shiftworkers have paid meal breaks. Someone since removed from the Staff list reads as not one.
export async function readIsShiftworker(storeId: string, staffId: string): Promise<boolean> {
  const found = await recordsDocClient.send(
    new GetCommand({ TableName: recordsTableName, Key: { PK: `STORE#${storeId}`, SK: `STAFF#${staffId}` }, ProjectionExpression: "isShiftworker" }),
  );
  return (found.Item as Pick<StaffRecord, "isShiftworker"> | undefined)?.isShiftworker === true;
}

// The person's other records of the same rostered shift (clocked out for lunch and back in). A meal break is asked about
// once for the shift, so every change to one of them looks at the others too.
export async function readShiftSiblings(record: Pick<ClockRecord, "storeId" | "orgId" | "staffId" | "date" | "timeId" | "rostered">): Promise<ClockEntry[]> {
  const { storeId, orgId, staffId, date, timeId, rostered } = record;
  if (!rostered) return [];
  const entries = await readClockEntries({ storeId, orgId, from: date, to: date, staffId, consistent: true });
  return entries.filter((entry) => entry.saved.timeId !== timeId && entry.saved.rostered?.startAt === rostered.startAt);
}

export function questionsNow(entry: Pick<ClockEntry, "record" | "decisions">, store: StoreRecord, isShiftworker: boolean, at: string, siblings: readonly ClockEntry[]): DecisionKind[] {
  // Someone still clocked in is only asked about what the kiosk has already noted
  if (entry.record.status === "open") return entry.record.needsDecision;
  return questionsFor(entry.record, entry.decisions, { awardCode: store.awardCode ?? null, windowMinutes: entry.record.earlyLateWindowMinutes, isShiftworker }, Date.parse(at), siblings);
}

// The writes that keep a record's questions and its inbox notes right after a correction or an answer: what still
// needs a decision is worked out again from the times in force, notes that no longer ask anything are closed, and a
// question that is new, or asked again about different times, gets a fresh note. The record's version goes up, so two
// changes at the same moment are never both saved.
export function settleItems(input: {
  before: ClockEntry;
  // The one thing just added
  correction?: ClockCorrectionRecord;
  answer?: ClockDecisionRecord;
  // The person's other records of the same rostered shift: what they ask can change with this one
  siblings: readonly ClockEntry[];
  store: StoreRecord;
  isShiftworker: boolean;
  at: string;
  byEmail: string;
}): { items: TransactItem[]; after: ClockEntry; needs: DecisionKind[] } {
  const { before, correction, answer, siblings, store, isShiftworker, at, byEmail } = input;
  const { saved } = before;
  const after = entryOf(saved, correction ? [...before.corrections, correction] : before.corrections, answer ? [...before.answers, answer] : before.answers);
  const needs = questionsNow(after, store, isShiftworker, at, siblings);
  const lateBreak = settleLateBreak(input, after);
  const items = settleRecord({ before, after, needs, correction, answer, shiftStart: shiftStartAt(after.record, after.decisions, siblings, Date.parse(at)), store, at, byEmail, lateBreakNote: lateBreak.note });
  return { items: [...items, ...settleSiblings(after, siblings, store, isShiftworker, at, byEmail), ...lateBreak.closing], after, needs };
}

// The late meal break of the whole shift this record belongs to, as told to a manager: past the store's own window
function toldLateBreak(entry: Pick<ClockEntry, "saved" | "record" | "decisions">, siblings: readonly ClockEntry[], store: StoreRecord, at: string): LateMealBreak | null {
  const all = [entry, ...siblings];
  for (const one of all) {
    const late = lateMealBreakOf(one.record, one.decisions, store.awardCode ?? null, Date.parse(at), all.filter((other) => other !== one));
    if (late) return late.minutes > entry.saved.earlyLateWindowMinutes ? late : null;
  }
  return null;
}

// A late meal break is read again after every answer and correction. The same as before: its note is still true and
// stays. Different, or nothing owed any more: the note is closed as history. A new one is written when an answer made the
// extra owed (a shift approved, a forgotten finish set) or changed how late it was, and when a correction moved one
// already told. A break time a manager typed never makes the first note: they already know.
function settleLateBreak(input: Parameters<typeof settleItems>[0], after: ClockEntry): { note: ClockNoteRecord | null; closing: TransactItem[] } {
  const { before, correction, siblings, store, at, byEmail } = input;
  const was = toldLateBreak(before, siblings, store, at);
  const now = toldLateBreak(after, siblings, store, at);
  if (was?.minutes === now?.minutes && was?.dueAt === now?.dueAt && was?.breakAt === now?.breakAt) return { note: null, closing: [] };
  const keys = [before.saved, ...siblings.map((entry) => entry.saved)].flatMap((saved) => (saved.noteKeys?.lateMealBreak ? [saved.noteKeys.lateMealBreak] : []));
  const told = was !== null && keys.length > 0;
  return {
    note: now && (!correction || told) ? lateMealBreakNote({ ...after.record, earlyStartMinutes: null, lateFinishMinutes: null }, now, at) : null,
    closing: told ? keys.map((SK) => closeLateNote(before.saved.PK, SK, at, byEmail, correction !== undefined)) : [],
  };
}

// A note about a late meal break stays as what was true then, and says the times or the pay changed since
function closeLateNote(PK: string, SK: string, at: string, byEmail: string, corrected: boolean): TransactItem {
  return {
    Update: {
      TableName: recordsTableName,
      Key: { PK, SK },
      UpdateExpression: `SET ${corrected ? "correctedAt = :at" : "closedUnasked = :yes"}, resolvedAt = if_not_exists(resolvedAt, :at), resolvedByEmail = if_not_exists(resolvedByEmail, :by)`,
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeValues: { ":at": at, ":by": byEmail, ...(corrected ? {} : { ":yes": true }) },
    },
  };
}

// The meal break question of the other records of a shift, once one of them has changed. changed is the record as it
// will be saved. Nothing else about them is touched, and most often nothing is written.
export function settleSiblings(
  changed: Pick<ClockEntry, "record" | "decisions">,
  siblings: readonly ClockEntry[],
  store: StoreRecord,
  isShiftworker: boolean,
  at: string,
  byEmail: string,
): TransactItem[] {
  return siblings.flatMap((entry) => {
    if (entry.record.status === "open") return [];
    const others = [changed, ...siblings.filter((other) => other !== entry)] as ClockEntry[];
    const asked = entry.saved.needsDecision.includes("noMealBreak");
    const asks = questionsNow(entry, store, isShiftworker, at, others).includes("noMealBreak");
    if (asked === asks) return [];
    const needs: DecisionKind[] = asks ? [...entry.saved.needsDecision, "noMealBreak"] : entry.saved.needsDecision.filter((kind) => kind !== "noMealBreak");
    return settleRecord({ before: entry, after: entry, needs, shiftStart: shiftStartAt(entry.record, entry.decisions, others, Date.parse(at)), store, at, byEmail });
  });
}

function settleRecord(input: {
  before: ClockEntry;
  after: ClockEntry;
  needs: DecisionKind[];
  correction?: ClockCorrectionRecord;
  answer?: ClockDecisionRecord;
  // When the whole shift started, for the words and the extra of a missing meal break
  shiftStart: string;
  store: StoreRecord;
  at: string;
  byEmail: string;
  // The new note about a late meal break, if there is one to write
  lateBreakNote?: ClockNoteRecord | null;
}): TransactItem[] {
  const { before, after, needs, correction, answer, shiftStart, store, at, byEmail, lateBreakNote } = input;
  const { saved } = before;
  const waitingOf = (entry: ClockEntry, kinds: readonly DecisionKind[]) => kinds.filter((kind) => !entry.decisions.some((made) => made.kind === kind));
  const wasWaiting = new Set(waitingOf(before, saved.needsDecision));
  const nowWaiting = waitingOf(after, needs);
  // Notes carry the times they are about, so any change of times writes them again
  const timesMoved = correction !== undefined || answer?.kind === "missingClockOut";
  const noteKeys = { ...(saved.noteKeys ?? {}) };
  const items: TransactItem[] = [];

  const updateNote = (kind: DecisionKind, set: string, values: Record<string, unknown>) => {
    const SK = noteKeys[kind];
    if (!SK) return;
    items.push({
      Update: {
        TableName: recordsTableName,
        Key: { PK: saved.PK, SK },
        UpdateExpression: `SET ${set} REMOVE GSI1PK, GSI1SK`,
        ConditionExpression: "attribute_exists(PK)",
        ExpressionAttributeValues: values,
      },
    });
  };
  for (const kind of Object.keys(noteKeys) as (DecisionKind | "lateMealBreak")[]) {
    // Settled on its own (settleLateBreak)
    if (kind === "lateMealBreak") continue;
    if (answer?.kind === kind) {
      updateNote(kind, "resolvedAt = :at, resolvedByEmail = :by, resolvedChoice = :choice, resolvedFinishAt = :finish, resolvedChanged = :changed", {
        ":at": at,
        ":by": byEmail,
        ":choice": answer.choice,
        ":finish": answer.finishAt,
        ":changed": (answer.number ?? 1) > 1,
      });
    } else if (correction) {
      // An answered note keeps its answer and says the times were corrected since. A waiting one is closed.
      updateNote(kind, "correctedAt = :at, resolvedAt = if_not_exists(resolvedAt, :at), resolvedByEmail = if_not_exists(resolvedByEmail, :by)", { ":at": at, ":by": byEmail });
    } else if (wasWaiting.has(kind) && (timesMoved || !nowWaiting.includes(kind))) {
      updateNote(kind, "closedUnasked = :yes, resolvedAt = :at, resolvedByEmail = :by", { ":yes": true, ":at": at, ":by": byEmail });
    }
  }

  const asked = nowWaiting.filter((kind) => timesMoved || !wasWaiting.has(kind));
  const times = timesOf(after);
  const notes = notesForRecord(
    { ...after.record, outAt: times.outAt, earlyStartMinutes: after.record.earlyStartMinutes ?? null, lateFinishMinutes: after.record.lateFinishMinutes ?? null },
    asked,
    at,
    times.outAt ? mealBreakExtraFrom(store.awardCode ?? null, shiftStart, times.outAt) : null,
    shiftStart,
  );
  if (lateBreakNote) notes.push(lateBreakNote);
  items.push(
    {
      Update: {
        TableName: recordsTableName,
        Key: { PK: saved.PK, SK: saved.SK },
        UpdateExpression: "SET needsDecision = :needs, noteKeys = :noteKeys, version = :next, updatedAt = :at",
        ConditionExpression: "version = :seen",
        ExpressionAttributeValues: { ":needs": needs, ":noteKeys": { ...noteKeys, ...noteKeysOf(notes) }, ":next": saved.version + 1, ":at": at, ":seen": saved.version },
      },
    },
    ...notePuts(notes),
  );
  return items;
}

// ---------------------------------------------------------------- one person's times never overlap

// PK STORE#<storeId>, SK TIMEEDIT#<staffId>: counts the changes managers make to a person's times here. Whoever adds or
// moves a time reads it, checks the person's other records, then puts the next number in the same transaction, so two
// managers adding the same forgotten shift at the same moment can't both be saved.
export async function readEditCount(storeId: string, staffId: string): Promise<number> {
  const found = await recordsDocClient.send(new GetCommand({ TableName: recordsTableName, Key: { PK: `STORE#${storeId}`, SK: `TIMEEDIT#${staffId}` }, ConsistentRead: true }));
  return typeof found.Item?.count === "number" ? found.Item.count : 0;
}

export function editCountPut(storeId: string, orgId: string, staffId: string, seen: number): TransactItem {
  return {
    Put: {
      TableName: recordsTableName,
      Item: { PK: `STORE#${storeId}`, SK: `TIMEEDIT#${staffId}`, orgId, storeId, staffId, count: seen + 1 },
      ...(seen === 0
        ? { ConditionExpression: "attribute_not_exists(PK)" }
        : { ConditionExpression: "#count = :seen", ExpressionAttributeNames: { "#count": "count" }, ExpressionAttributeValues: { ":seen": seen } }),
    },
  };
}

// What else the person has at this store that these times run into, in words, or null
export async function findClash(record: Pick<ClockRecord, "storeId" | "orgId" | "staffId" | "timeZone"> & { timeId: string | null }, times: { inAt: string; outAt: string }): Promise<string | null> {
  const { timeZone: zone, storeId, orgId, staffId } = record;
  // A shift is at most a day long and starts within a day of its record's date
  const from = addDays(localMomentIn(zone, Date.parse(times.inAt)).date, -3);
  const to = addDays(localMomentIn(zone, Date.parse(times.outAt)).date, 2);
  const entries = await readClockEntries({ storeId, orgId, from, to, staffId, consistent: true });
  return clashWith(zone, times, entries.filter((entry) => entry.saved.timeId !== record.timeId));
}

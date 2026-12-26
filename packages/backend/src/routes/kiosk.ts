import { Router, type Response } from "express";
import { DynamoDBClient, ConditionalCheckFailedException, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import {
  DEVICE_LOCKOUT,
  EMPTY_LOCKOUT,
  PERSON_LOCKOUT,
  afterWrongTry,
  kioskDisplayName,
  lockSecondsLeft,
  readLockout,
  storeTimeZone,
  triesLeft,
  PIN_SHAPE,
  localMomentIn,
  type LockoutRule,
  type LockoutState,
  type StoreTimeZone,
} from "@eebra/core/kiosk";
import {
  allowedActions,
  candidateDates,
  clockStateOf,
  decisionsNeeded,
  earlyStartMinutes,
  isClockAction,
  isStaleOpen,
  kioskSettingsOf,
  lateFinishMinutes,
  matchRosteredShift,
  rosterCandidateFor,
  planClockAction,
  sinceWords,
  workedMinutes,
  type ClockAction,
  type ClockBreak,
  type DecisionKind,
  type RosteredCandidate,
  type RosteredMatch,
  type SavedPunchAction,
} from "@eebra/core/clock-times";
import { addDays, weekStartFor } from "@eebra/core/roster-week";
import { areaNameOf } from "@eebra/core/job-areas";
import type { RosterRecord, RosterShiftRecord, StaffRecord } from "@eebra/core/types";
import { kioskGuard, readKiosk, type KioskContext } from "../middleware/kiosk-guard";
import { pinMatches } from "../kiosk-secrets";
import { queryAllPages } from "../query-pages";
import { ID_PATTERN, readBody } from "../route-helpers";
import { readStorePins } from "./kiosk-pins";
import type { AwardCode } from "@eebra/core/awards/award-types";
import { measureShift } from "@eebra/core/shift-math";
import { breakLengths, inForce, lateMealBreakOf, mealBreakExtraFrom, questionsFor, shiftStartAt } from "@eebra/core/clock-corrections";
import type { TransactItem } from "../activity-log";
import { readAnswers, readShiftSiblings, settleSiblings } from "../clock-records";
import { buildNote, lateMealBreakNote, noteKeysOf, notePuts, notesForRecord, type NoteKeys } from "../clock-notes";

const kioskRouteDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const kioskRouteTableName = process.env.EEBRA_TABLE_NAME!;

// What a kiosk tablet itself calls, with its own key and never a person's sign in. Mounted at /kiosk.
export const kioskRouter = Router();
kioskRouter.use(kioskGuard);

// The store's name and time zone, and who can clock in here (people with a PIN), as first name and initial
kioskRouter.get("/me", async (_req, res) => {
  const kiosk = readKiosk(res);
  const partition = `STORE#${kiosk.storeId}`;
  const [staff, pins] = await Promise.all([
    queryAllPages<StaffRecord>(kioskRouteDocClient, {
      TableName: kioskRouteTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :staffPrefix)",
      ExpressionAttributeValues: { ":storePartition": partition, ":staffPrefix": "STAFF#" },
      // Only what the name list needs, so no dates of birth or contact details leave the table here
      ProjectionExpression: "staffId, fullName",
    }),
    readStorePins(kiosk.storeId),
  ]);
  const withPin = new Set(pins.map((pin) => pin.staffId));
  const people = staff
    .filter((person) => withPin.has(person.staffId))
    .map((person) => ({ staffId: person.staffId, displayName: kioskDisplayName(person.fullName) }))
    .sort((left, right) => left.displayName.localeCompare(right.displayName));
  res.set("Cache-Control", "no-store");
  res.json({
    // The org, so leaving kiosk mode can check the person signing in belongs to this business
    orgId: kiosk.orgId,
    storeId: kiosk.storeId,
    storeName: kiosk.store.name,
    // Eebra's own clock, so the wall clock shows the time punches are saved with, not the tablet's
    serverTime: new Date().toISOString(),
    timeZone: storeTimeZone(kiosk.store),
    label: kiosk.device.label,
    staff: people,
  });
});

export type PinCheck =
  | { ok: true; staffId: string; displayName: string; fullName: string; isShiftworker: boolean }
  | { ok: false; status: number; body: Record<string, unknown> };

type ItemKey = { PK: string; SK: string };

// Counts a try before the PIN is checked, so tries sent at the same moment are each counted.
// Each write is conditional on the version read, and a clash reads again.
type Claim =
  | { kind: "claimed"; before: LockoutState; after: LockoutState; version: number }
  | { kind: "locked"; state: LockoutState; seconds: number }
  | { kind: "missing" }
  | { kind: "busy" };

const CLAIM_ATTEMPTS = 5;

async function claimTry(key: ItemKey, rule: LockoutRule, now: number): Promise<Claim> {
  for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
    const lookup = await kioskRouteDocClient.send(
      new GetCommand({ TableName: kioskRouteTableName, Key: key, ConsistentRead: true, ProjectionExpression: "PK, pinLockout, pinLockVersion" }),
    );
    if (!lookup.Item) return { kind: "missing" };
    const before = readLockout(lookup.Item.pinLockout);
    const seconds = lockSecondsLeft(before, now);
    if (seconds > 0) return { kind: "locked", state: before, seconds };
    const seen = typeof lookup.Item.pinLockVersion === "number" ? lookup.Item.pinLockVersion : 0;
    const after = afterWrongTry(before, rule, now);
    try {
      await kioskRouteDocClient.send(
        new UpdateCommand({
          TableName: kioskRouteTableName,
          Key: key,
          UpdateExpression: "SET pinLockout = :after, pinLockVersion = :next",
          ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(pinLockVersion) OR pinLockVersion = :seen)",
          ExpressionAttributeValues: { ":after": after, ":next": seen + 1, ":seen": seen },
        }),
      );
      return { kind: "claimed", before, after, version: seen + 1 };
    } catch (caught) {
      if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
    }
  }
  return { kind: "busy" };
}

// Puts a counted try back after the right PIN, unless another try was counted since (then it stays counted)
async function releaseTry(key: ItemKey, state: LockoutState, claimedVersion: number): Promise<void> {
  try {
    await kioskRouteDocClient.send(
      new UpdateCommand({
        TableName: kioskRouteTableName,
        Key: key,
        UpdateExpression: "SET pinLockout = :state, pinLockVersion = :next",
        ConditionExpression: "pinLockVersion = :claimed",
        ExpressionAttributeValues: { ":state": state, ":next": claimedVersion + 1, ":claimed": claimedVersion },
      }),
    );
  } catch (caught) {
    if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
  }
}

function lockedAnswer(state: LockoutState, seconds: number, who: "person" | "kiosk"): PinCheck {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  const wait = `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  if (who === "person" && state.heldForManager) {
    return {
      ok: false,
      status: 423,
      body: { error: "Too many wrong PINs today. Ask a manager for a new PIN. If you sign in to Eebra, you can choose one under Settings", reason: "personHeld", retryAfterSeconds: seconds },
    };
  }
  const error =
    who === "person"
      ? `Too many wrong PINs. Try again in ${wait}, or ask a manager for a new PIN. If you sign in to Eebra, you can choose one under Settings`
      : `This kiosk is paused after too many wrong PINs. Try again in ${wait}`;
  return { ok: false, status: 423, body: { error, reason: who === "person" ? "personLocked" : "kioskLocked", retryAfterSeconds: seconds } };
}

const BUSY: PinCheck = { ok: false, status: 409, body: { error: "The kiosk is busy. Try again", reason: "busy" } };
const NO_PIN: PinCheck = {
  ok: false,
  status: 404,
  body: { error: "You don't have a PIN yet. Ask a manager for one. If you sign in to Eebra, you can choose one under Settings", reason: "noPin" },
};

// Checks one person's PIN on this kiosk, counting wrong tries per person and per kiosk.
// Clock in, breaks and clock out call this first. The PIN is never logged or saved.
export async function checkKioskPin(kiosk: KioskContext, staffId: unknown, pin: unknown): Promise<PinCheck> {
  if (typeof staffId !== "string" || !ID_PATTERN.test(staffId)) {
    return { ok: false, status: 400, body: { error: "Pick your name first" } };
  }
  if (typeof pin !== "string" || !PIN_SHAPE.test(pin)) {
    return { ok: false, status: 400, body: { error: "A PIN is 4 to 6 digits" } };
  }
  const now = Date.now();
  const partition = `STORE#${kiosk.storeId}`;
  const deviceKey = { PK: partition, SK: `KIOSK#${kiosk.deviceId}` };
  const pinKey = { PK: partition, SK: `PIN#${staffId}` };

  // Nobody to guess for: not counted, since there is no PIN to find (and the name list shows who has one)
  const staffLookup = await kioskRouteDocClient.send(
    new GetCommand({ TableName: kioskRouteTableName, Key: { PK: partition, SK: `STAFF#${staffId}` }, ProjectionExpression: "staffId, fullName, isShiftworker" }),
  );
  const person = staffLookup.Item as Pick<StaffRecord, "staffId" | "fullName" | "isShiftworker"> | undefined;
  if (!person) return NO_PIN;

  const deviceClaim = await claimTry(deviceKey, DEVICE_LOCKOUT, now);
  if (deviceClaim.kind === "busy") return BUSY;
  // The guard has just read the kiosk, so missing means switched off and removed a moment ago
  if (deviceClaim.kind === "missing") return { ok: false, status: 401, body: { error: "This kiosk was switched off" } };
  if (deviceClaim.kind === "locked") return lockedAnswer(deviceClaim.state, deviceClaim.seconds, "kiosk");

  const personClaim = await claimTry(pinKey, PERSON_LOCKOUT, now);
  if (personClaim.kind !== "claimed") {
    // Not a real guess, so the kiosk's count goes back
    await releaseTry(deviceKey, deviceClaim.before, deviceClaim.version);
    if (personClaim.kind === "busy") return BUSY;
    if (personClaim.kind === "missing") return NO_PIN;
    return lockedAnswer(personClaim.state, personClaim.seconds, "person");
  }

  const pinLookup = await kioskRouteDocClient.send(
    new GetCommand({ TableName: kioskRouteTableName, Key: pinKey, ConsistentRead: true, ProjectionExpression: "pinHash, pinSalt, pinScheme" }),
  );
  if (pinLookup.Item && (await pinMatches(pin, pinLookup.Item))) {
    // A right PIN clears the person's wrong tries and gives the kiosk its try back
    await Promise.all([
      releaseTry(pinKey, { ...EMPTY_LOCKOUT, recentLocks: personClaim.before.recentLocks, firstLockAt: personClaim.before.firstLockAt }, personClaim.version),
      releaseTry(deviceKey, deviceClaim.before, deviceClaim.version),
    ]);
    return { ok: true, staffId, displayName: kioskDisplayName(person.fullName), fullName: person.fullName, isShiftworker: person.isShiftworker === true };
  }

  // A person held for the day goes to the manager's inbox, once, when the hold starts
  if (personClaim.after.heldForManager && !personClaim.before.heldForManager) await noteHeldPerson(kiosk, staffId, person.fullName, now);
  const personWait = lockSecondsLeft(personClaim.after, now);
  if (personWait > 0) return lockedAnswer(personClaim.after, personWait, "person");
  const deviceWait = lockSecondsLeft(deviceClaim.after, now);
  if (deviceWait > 0) return lockedAnswer(deviceClaim.after, deviceWait, "kiosk");
  const left = Math.min(triesLeft(personClaim.after, PERSON_LOCKOUT, now), triesLeft(deviceClaim.after, DEVICE_LOCKOUT, now));
  return {
    ok: false,
    status: 403,
    body: { error: `That PIN isn't right. ${left} ${left === 1 ? "try" : "tries"} left`, reason: "wrongPin", triesLeft: left },
  };
}
// Best effort: the lockout itself is already saved, so a failed note never turns a wrong PIN into an error
async function noteHeldPerson(kiosk: KioskContext, staffId: string, fullName: string, now: number): Promise<void> {
  const zone = storeTimeZone(kiosk.store);
  if (!zone) return;
  const note = buildNote({ orgId: kiosk.orgId, storeId: kiosk.storeId, kind: "personHeld", staffId, fullName, timeZone: zone, createdAt: new Date(now).toISOString() });
  try {
    await kioskRouteDocClient.send(new TransactWriteCommand({ TransactItems: notePuts([note]) }));
  } catch (caught) {
    console.error("Could not save a kiosk lockout note", caught instanceof Error ? caught.name : "unknown");
  }
}

function sendPinCheck(res: Response, check: PinCheck): boolean {
  if (check.ok) return true;
  res.status(check.status).json(check.body);
  return false;
}

// Checks a PIN without clocking anything, so the kiosk can greet the person before they pick an action
kioskRouter.post("/check-pin", async (req, res) => {
  const body = readBody(req, res, ["staffId", "pin"]);
  if (!body) return;
  const check = await checkKioskPin(readKiosk(res), body.staffId, body.pin);
  if (!sendPinCheck(res, check) || !check.ok) return;
  res.json({ staffId: check.staffId, displayName: check.displayName });
});

// Clock in, breaks and clock out

// One clock record per shift worked: PK STORE#<storeId>, SK TIME#<date>#<staffId>#<timeId>. The date is the day of
// the rostered shift it belongs to, or the store's own date at clock in when there is none, so a night shift
// stays on the day it started. Every time is the server's UTC time, saved as it happened and never rounded.
export interface ClockRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  staffId: string;
  timeId: string;
  date: string;
  // Name at clock in, so the record still reads right if the person is later deleted
  fullName: string;
  timeZone: StoreTimeZone;
  inAt: string;
  breaks: ClockBreak[];
  outAt: string | null;
  // noClockOut: closed with no clock out (forgotten for 16 hours, or the person was deleted); outAt stays null
  status: "open" | "closed" | "noClockOut";
  // Every tap, with the kiosk it came from, in order. Empty on a record a manager added.
  punches: { action: SavedPunchAction; at: string; deviceId: string }[];
  // The roster shift at clock in (the roster as it stood then, draft or published), or null when unrostered
  rostered: RosteredMatch | null;
  // Whole minutes before the rostered start, and after the rostered finish once clocked out
  earlyStartMinutes: number | null;
  lateFinishMinutes: number | null;
  // What a manager has to decide (the inbox reads this)
  needsDecision: DecisionKind[];
  // The inbox note each decision kind settles, and the one about a late meal break (missing on records made before the inbox)
  noteKeys?: NoteKeys;
  // The store's settings at clock in, so a later change never moves an old record
  earlyLateWindowMinutes: number;
  overstayMinutes: number;
  // A manager added the whole record because nobody clocked in on a kiosk (missing on every other record)
  addedBy?: { at: string; byUserId: string; byEmail: string; reason: string };
  // Goes up with every change around the record (a tap, a correction, an answer), so two at once are never both saved.
  // The times above are what the kiosk saved and are never changed by a manager: clock-records.ts reads corrections.
  version: number;
  createdAt: string;
  updatedAt: string;
}

// PK STORE#<storeId>, SK OPENTIME#<staffId>: points at the person's one open record. Written with the record
// at clock in (only if none exists), deleted at clock out, so two taps can never open two records.
interface OpenTimePointer {
  PK: string;
  SK: string;
  staffId: string;
  timeSK: string;
  inAt: string;
}

const NO_TIME_ZONE = {
  error: "This store has no state set, so the kiosk can't tell the local time. Ask the owner to set it on the Stores page",
  reason: "noTimeZone",
};
const CLASH = { error: "Something changed at the same moment. Try again", reason: "busy" };

// The person's open record, if any. One left open 16 hours (a forgotten clock out) is closed here as missing a
// clock out, with no finish time guessed, and handed back as staleClosed so the kiosk can say so.
async function readOpenState(storeId: string, staffId: string, nowIso: string): Promise<{ open: ClockRecord | null; staleClosed: ClockRecord | null }> {
  const open = await readOpenRecord(storeId, staffId);
  if (!open || !isStaleOpen(open, Date.parse(nowIso))) return { open, staleClosed: null };
  const closed = await closeWithoutClockOut(open, nowIso);
  // Someone else changed it a moment ago: read again and go with what is there now
  if (!closed) return { open: await readOpenRecord(storeId, staffId), staleClosed: null };
  return { open: null, staleClosed: closed };
}

// The two writes that close an open record with no clock out and free the person to clock in again.
// Used for a forgotten clock out and when a manager deletes someone who is clocked in.
export function closeWithoutClockOutItems(record: ClockRecord, nowIso: string) {
  const { needs, noteKeys, notes } = missingClockOutChange(record, nowIso);
  return [
    {
      Update: {
        TableName: kioskRouteTableName,
        Key: { PK: record.PK, SK: record.SK },
        UpdateExpression: "SET #status = :closedStatus, needsDecision = :needs, noteKeys = :noteKeys, version = :next, updatedAt = :now",
        ConditionExpression: "version = :seen AND #status = :open",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":closedStatus": "noClockOut",
          ":needs": needs,
          ":noteKeys": noteKeys,
          ":next": record.version + 1,
          ":now": nowIso,
          ":seen": record.version,
          ":open": "open",
        },
      },
    },
    {
      Delete: {
        TableName: kioskRouteTableName,
        Key: { PK: record.PK, SK: `OPENTIME#${record.staffId}` },
        ConditionExpression: "timeSK = :timeSK",
        ExpressionAttributeValues: { ":timeSK": record.SK },
      },
    },
    // The manager's inbox note asking for the finish time
    ...notePuts(notes),
  ];
}

// Who closed a note when the answer came from the kiosk (they clocked back in after lunch), not from a manager
const SETTLED_BY_KIOSK = "the kiosk";

// The decision kinds, note keys and new note for closing a record with no clock out
function missingClockOutChange(record: ClockRecord, nowIso: string) {
  const already = record.needsDecision.includes("missingClockOut");
  const needs: DecisionKind[] = already ? record.needsDecision : [...record.needsDecision, "missingClockOut"];
  const notes = already ? [] : notesForRecord(record, ["missingClockOut"], nowIso);
  return { needs, notes, noteKeys: { ...(record.noteKeys ?? {}), ...noteKeysOf(notes) } };
}

// Closes a record left open 16 hours as missing a clock out. Null when someone changed it a moment ago.
// The inbox calls this too, so a forgotten clock out reaches a manager even if the person never taps again.
export async function closeWithoutClockOut(record: ClockRecord, nowIso: string): Promise<ClockRecord | null> {
  try {
    await kioskRouteDocClient.send(new TransactWriteCommand({ TransactItems: closeWithoutClockOutItems(record, nowIso) }));
  } catch (caught) {
    if (caught instanceof TransactionCanceledException) return null;
    throw caught;
  }
  // Worked out again only for the answer: the notes written above carry their own ids
  const needs: DecisionKind[] = record.needsDecision.includes("missingClockOut") ? record.needsDecision : [...record.needsDecision, "missingClockOut"];
  return { ...record, status: "noClockOut", needsDecision: needs, version: record.version + 1, updatedAt: nowIso };
}

// The person's latest record closed in the last few minutes, so a second Clock out tap hears what the first did
const RECENT_OUT_MINUTES = 10;
async function readRecentClockOut(kiosk: KioskContext, staffId: string, zone: StoreTimeZone, now: number): Promise<ClockRecord | null> {
  const today = localMomentIn(zone, now).date;
  const found: ClockRecord[] = [];
  for (const date of [addDays(today, -1), today, addDays(today, 1)]) {
    const page = await kioskRouteDocClient.send(
      new QueryCommand({
        TableName: kioskRouteTableName,
        KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
        ExpressionAttributeValues: { ":storePartition": `STORE#${kiosk.storeId}`, ":prefix": `TIME#${date}#${staffId}#` },
        ConsistentRead: true,
      }),
    );
    found.push(...((page.Items ?? []) as ClockRecord[]));
  }
  const recent = found
    // The times the kiosk saved, since this answers a tap. A record a manager added was never one.
    .filter((record) => !record.addedBy && record.outAt !== null && now - Date.parse(record.outAt) <= RECENT_OUT_MINUTES * 60000)
    .sort((left, right) => Date.parse(right.outAt!) - Date.parse(left.outAt!));
  return recent[0] ?? null;
}

async function readOpenRecord(storeId: string, staffId: string): Promise<ClockRecord | null> {
  const partition = `STORE#${storeId}`;
  const pointerLookup = await kioskRouteDocClient.send(
    new GetCommand({ TableName: kioskRouteTableName, Key: { PK: partition, SK: `OPENTIME#${staffId}` }, ConsistentRead: true }),
  );
  const pointer = pointerLookup.Item as OpenTimePointer | undefined;
  if (!pointer) return null;
  const recordLookup = await kioskRouteDocClient.send(
    new GetCommand({ TableName: kioskRouteTableName, Key: { PK: partition, SK: pointer.timeSK }, ConsistentRead: true }),
  );
  const record = recordLookup.Item as ClockRecord | undefined;
  if (record && record.status === "open") return record;
  // A pointer left with no open record behind it would block every clock in, so it goes
  await kioskRouteDocClient.send(
    new DeleteCommand({
      TableName: kioskRouteTableName,
      Key: { PK: partition, SK: `OPENTIME#${staffId}` },
      ConditionExpression: "timeSK = :timeSK",
      ExpressionAttributeValues: { ":timeSK": pointer.timeSK },
    }),
  ).catch((caught: unknown) => {
    if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
  });
  return null;
}

// The person's roster shifts on the store days a clock in now could belong to (yesterday, today, tomorrow).
// A published week holds them to its published copy (what they were told); see rosterCandidateFor.
export async function readNearbyShifts(kiosk: Pick<KioskContext, "store" | "storeId">, staffId: string, zone: StoreTimeZone, now: number): Promise<RosteredCandidate[]> {
  const weekStartDay = kiosk.store.weekStartDay ?? 1;
  const partition = `STORE#${kiosk.storeId}`;
  const days = candidateDates(zone, now).map((date) => ({ date, weekStart: weekStartFor(date, weekStartDay) }));
  const headerKeys = [...new Set(days.map((day) => day.weekStart))].map((weekStart) => ({ PK: partition, SK: `ROSTER#${weekStart}` }));
  const shiftKeys = days.map((day) => ({ PK: partition, SK: `ROSTER#${day.weekStart}#SHIFT#${day.date}#${staffId}` }));
  const found: Record<string, unknown>[] = [];
  let pending: Record<string, unknown>[] | undefined = [...headerKeys, ...shiftKeys];
  for (let round = 0; pending && pending.length > 0; round += 1) {
    // Never quietly treat someone as unrostered because the table was too busy to answer
    if (round >= 5) throw new Error("Could not read the roster for a clock in");
    const batch = await kioskRouteDocClient.send(new BatchGetCommand({ RequestItems: { [kioskRouteTableName]: { Keys: pending } } }));
    found.push(...((batch.Responses?.[kioskRouteTableName] ?? []) as Record<string, unknown>[]));
    pending = batch.UnprocessedKeys?.[kioskRouteTableName]?.Keys as Record<string, unknown>[] | undefined;
  }
  const bySK = new Map(found.map((item) => [item.SK as string, item]));
  const candidates: RosteredCandidate[] = [];
  for (const day of days) {
    const draft = (bySK.get(`ROSTER#${day.weekStart}#SHIFT#${day.date}#${staffId}`) as RosterShiftRecord | undefined) ?? null;
    const header = bySK.get(`ROSTER#${day.weekStart}`) as RosterRecord | undefined;
    const isPublished = !!header?.published && (header.status === "published" || header.status === "locked");
    const published = isPublished
      ? header!.published!.shifts.find((shift) => shift.staffId === staffId && shift.date === day.date) ?? null
      : null;
    const candidate = rosterCandidateFor(draft, published);
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

// What the kiosk shows about a record: never the device ids or anything about other people
function recordSummary(record: ClockRecord, nowIso: string, awardCode: AwardCode | null) {
  // Meal breaks finished before the one they may be on now
  const mealsBefore = record.breaks.filter((piece) => piece.kind === "meal" && piece.endAt !== null).length;
  const restsBefore = record.breaks.filter((piece) => piece.kind === "rest" && piece.endAt !== null).length;
  const shift = record.rostered;
  const paidPlanned = shift ? measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes).paidMinutes : 0;
  return {
    // What the kiosk counts a break down from
    breakMinutes: breakLengths(awardCode, shift?.unpaidBreakMinutes ?? null, mealsBefore, paidPlanned, shift?.breaks ? { startTime: shift.startTime, breaks: shift.breaks, restsBefore } : undefined),
    date: record.date,
    inAt: record.inAt,
    breaks: record.breaks,
    outAt: record.outAt,
    workedMinutes: workedMinutes(record, nowIso),
    rostered: record.rostered
      ? { date: record.rostered.date, startTime: record.rostered.startTime, endTime: record.rostered.endTime, templateName: record.rostered.templateName, breaks: record.rostered.breaks ?? null }
      : null,
    earlyStartMinutes: record.earlyStartMinutes,
    lateFinishMinutes: record.lateFinishMinutes,
    needsDecision: record.needsDecision,
  };
}

// After the PIN: who they are, whether they're clocked in or on a break, what they can do, and their shift
kioskRouter.post("/status", async (req, res) => {
  const body = readBody(req, res, ["staffId", "pin"]);
  if (!body) return;
  const kiosk = readKiosk(res);
  const zone = storeTimeZone(kiosk.store);
  if (!zone) {
    res.status(409).json(NO_TIME_ZONE);
    return;
  }
  const check = await checkKioskPin(kiosk, body.staffId, body.pin);
  if (!sendPinCheck(res, check) || !check.ok) return;
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const [{ open, staleClosed }, nearby] = await Promise.all([
    readOpenState(kiosk.storeId, check.staffId, nowIso),
    readNearbyShifts(kiosk, check.staffId, zone, now),
  ]);
  const matched = open ? open.rostered : matchRosteredShift(zone, now, nearby);
  res.set("Cache-Control", "no-store");
  res.json({
    staffId: check.staffId,
    displayName: check.displayName,
    state: clockStateOf(open),
    allowedActions: allowedActions(open),
    open: open ? recordSummary(open, nowIso, kiosk.store.awardCode ?? null) : null,
    shift: matched
      ? {
          date: matched.date,
          startTime: matched.startTime,
          endTime: matched.endTime,
          templateName: matched.templateName,
          unpaidBreakMinutes: matched.unpaidBreakMinutes,
          breaks: matched.breaks ?? null,
          // Read from the roster each time, so a note taken off is gone for someone already clocked in too
          staffNote: nearby.find((shift) => shift.date === matched.date)?.staffNote ?? null,
          areaName: areaNameOf(nearby.find((shift) => shift.date === matched.date)?.area, kiosk.store.areas),
          // The real moments, so the kiosk can draw the shift against the time worked
          startAt: matched.startAt,
          endAt: matched.endAt,
        }
      : null,
    missedClockOut: staleClosed ? missedClockOutWords(zone, staleClosed, nowIso) : null,
    serverTime: nowIso,
    timeZone: zone,
  });
});

function missedClockOutWords(zone: StoreTimeZone, record: ClockRecord, nowIso: string): string {
  return `Your clock in from ${sinceWords(zone, record.inAt, nowIso)} had no clock out, so a manager will set the finish time`;
}

// Clock in, start a meal or rest break, end the break or clock out. The PIN is checked every time and the time is the server's.
kioskRouter.post("/clock", async (req, res) => {
  const body = readBody(req, res, ["staffId", "pin", "action"]);
  if (!body) return;
  if (!isClockAction(body.action)) {
    res.status(400).json({ error: "Action must be clockIn, mealStart, restStart, breakEnd or clockOut" });
    return;
  }
  const action = body.action;
  const kiosk = readKiosk(res);
  const zone = storeTimeZone(kiosk.store);
  if (!zone) {
    res.status(409).json(NO_TIME_ZONE);
    return;
  }
  const check = await checkKioskPin(kiosk, body.staffId, body.pin);
  if (!sendPinCheck(res, check) || !check.ok) return;
  const staffId = check.staffId;
  const partition = `STORE#${kiosk.storeId}`;
  res.set("Cache-Control", "no-store");

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const { open, staleClosed } = await readOpenState(kiosk.storeId, staffId, nowIso);
  const plan = planClockAction(open, action, nowIso, zone);
  if (!plan.ok) {
    let error = plan.message;
    let reason: string = plan.reason;
    if (plan.reason === "notIn" && staleClosed) {
      error = `${missedClockOutWords(zone, staleClosed, nowIso)}. You're not clocked in now`;
      reason = "missedClockOut";
    } else if (plan.reason === "notIn" && action === "clockOut") {
      // A second Clock out tap: say what the first one did, not "clock in first"
      const recent = await readRecentClockOut(kiosk, staffId, zone, now);
      if (recent) {
        error = `You clocked out at ${sinceWords(zone, recent.outAt!, nowIso)}`;
        reason = "alreadyOut";
      }
    }
    res.status(409).json({
      error,
      reason,
      state: clockStateOf(open),
      allowedActions: allowedActions(open),
      open: open ? recordSummary(open, nowIso, kiosk.store.awardCode ?? null) : null,
    });
    return;
  }
  const punch = { action, at: nowIso, deviceId: kiosk.deviceId };

  if (plan.kind === "open") {
    const settings = kioskSettingsOf(kiosk.store);
    const rostered = matchRosteredShift(zone, now, await readNearbyShifts(kiosk, staffId, zone, now));
    const timeId = ulid();
    const date = rostered ? rostered.date : localMomentIn(zone, now).date;
    const timeSK = `TIME#${date}#${staffId}#${timeId}`;
    const fullName = check.fullName;
    const record: ClockRecord = {
      PK: partition,
      SK: timeSK,
      orgId: kiosk.orgId,
      storeId: kiosk.storeId,
      staffId,
      timeId,
      date,
      fullName,
      timeZone: zone,
      inAt: nowIso,
      breaks: [],
      outAt: null,
      status: "open",
      punches: [punch],
      rostered,
      earlyStartMinutes: rostered ? earlyStartMinutes(nowIso, rostered.startAt) : null,
      lateFinishMinutes: null,
      needsDecision: [],
      earlyLateWindowMinutes: settings.earlyLateWindowMinutes,
      overstayMinutes: settings.overstayMinutes,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    record.needsDecision = decisionsNeeded(
      { inAt: nowIso, outAt: null, rosteredStartAt: rostered?.startAt ?? null, rosteredEndAt: rostered?.endAt ?? null },
      settings.earlyLateWindowMinutes,
    );
    // An early start or a clock in with no shift goes to the manager's inbox in the same write
    const notes = notesForRecord(record, record.needsDecision, nowIso);
    record.noteKeys = noteKeysOf(notes);
    const pointer: OpenTimePointer = { PK: partition, SK: `OPENTIME#${staffId}`, staffId, timeSK, inAt: nowIso };
    // Back from lunch: whether the shift had a meal break is asked when they finish, so a question from before goes
    const siblings = await readShiftSiblings(record);
    const settled = settleSiblings({ record: inForce(record, [], []).record, decisions: [] }, siblings, kiosk.store, check.isShiftworker, nowIso, SETTLED_BY_KIOSK);
    try {
      await kioskRouteDocClient.send(
        new TransactWriteCommand({
          TransactItems: [
            // The person must still be on the Staff list, and the kiosk still switched on
            { ConditionCheck: { TableName: kioskRouteTableName, Key: { PK: partition, SK: `STAFF#${staffId}` }, ConditionExpression: "attribute_exists(PK)" } },
            {
              ConditionCheck: {
                TableName: kioskRouteTableName,
                Key: { PK: partition, SK: `KIOSK#${kiosk.deviceId}` },
                ConditionExpression: "attribute_exists(PK) AND revokedAt = :never",
                ExpressionAttributeValues: { ":never": null },
              },
            },
            { Put: { TableName: kioskRouteTableName, Item: pointer, ConditionExpression: "attribute_not_exists(PK)" } },
            { Put: { TableName: kioskRouteTableName, Item: record, ConditionExpression: "attribute_not_exists(PK)" } },
            ...notePuts(notes),
            ...settled,
          ],
        }),
      );
    } catch (caught) {
      if (!(caught instanceof TransactionCanceledException)) throw caught;
      const reasons = caught.CancellationReasons ?? [];
      if (reasons[0]?.Code === "ConditionalCheckFailed") {
        res.status(404).json({ error: "You're no longer on this store's staff list", reason: "noPin" });
        return;
      }
      if (reasons[1]?.Code === "ConditionalCheckFailed") {
        res.status(401).json({ error: "This kiosk was switched off. A manager can turn kiosk mode on again" });
        return;
      }
      // Most likely a second tap that opened a record a moment ago
      const now2 = await readOpenRecord(kiosk.storeId, staffId);
      if (now2) {
        res.status(409).json({
          error: `You're already clocked in, since ${sinceWords(zone, now2.inAt, nowIso)}`,
          reason: "alreadyIn",
          state: clockStateOf(now2),
          allowedActions: allowedActions(now2),
          open: recordSummary(now2, nowIso, kiosk.store.awardCode ?? null),
        });
        return;
      }
      res.status(409).json(CLASH);
      return;
    }
    sendClockAnswer(res, action, record, zone, check.displayName, nowIso, staleClosed, kiosk.store.awardCode ?? null);
    return;
  }

  // A break or a clock out changes the open record, only if nobody changed it since it was read
  const current = open!;
  const next: ClockRecord = {
    ...current,
    breaks: plan.breaks,
    punches: [...current.punches, punch],
    version: current.version + 1,
    updatedAt: nowIso,
  };
  let closeNotes: ReturnType<typeof notesForRecord> = [];
  let settled: TransactItem[] = [];
  if (plan.kind === "close") {
    next.outAt = plan.outAt;
    next.status = "closed";
    next.lateFinishMinutes = current.rostered ? lateFinishMinutes(plan.outAt, current.rostered.endAt) : null;
    // Whether they missed a meal break depends on what is paid, so an answer already given while they worked counts
    const awardCode = kiosk.store.awardCode ?? null;
    const [answers, siblings] = awardCode === null ? [[], []] : await Promise.all([readAnswers(current), readShiftSiblings(current)]);
    next.needsDecision = questionsFor(next, answers, { awardCode, windowMinutes: current.earlyLateWindowMinutes, isShiftworker: check.isShiftworker }, now, siblings);
    const shiftStart = shiftStartAt(next, answers, siblings, now);
    // A late finish or a missing meal break is new at clock out; anything noted at clock in already has its note
    const gained = next.needsDecision.filter((kind) => !current.needsDecision.includes(kind));
    closeNotes = notesForRecord(next, gained, nowIso, mealBreakExtraFrom(awardCode, shiftStart, plan.outAt), shiftStart);
    // A break that came late costs extra whatever anyone decides, so the manager is only told, once a shift. Within the
    // store's own window it isn't worth a note: Clock times still shows it.
    const late = lateMealBreakOf(next, answers, awardCode, now, siblings);
    const told = siblings.some((entry) => entry.saved.noteKeys?.lateMealBreak);
    if (late && late.minutes > current.earlyLateWindowMinutes && !told) closeNotes.push(lateMealBreakNote(next, late, nowIso));
    settled = settleSiblings(inForce(next, [], answers), siblings, kiosk.store, check.isShiftworker, nowIso, SETTLED_BY_KIOSK);
    next.noteKeys = { ...(current.noteKeys ?? {}), ...noteKeysOf(closeNotes) };
  }
  const recordUpdate = {
    TableName: kioskRouteTableName,
    Key: { PK: partition, SK: current.SK },
    UpdateExpression:
      "SET breaks = :breaks, punches = :punches, version = :next, updatedAt = :now, outAt = :outAt, #status = :status, lateFinishMinutes = :late, needsDecision = :needs, noteKeys = :noteKeys",
    ConditionExpression: "version = :seen AND #status = :open",
    ExpressionAttributeNames: { "#status": "status" },
    ExpressionAttributeValues: {
      ":breaks": next.breaks,
      ":punches": next.punches,
      ":next": next.version,
      ":now": nowIso,
      ":outAt": next.outAt,
      ":status": next.status,
      ":late": next.lateFinishMinutes,
      ":needs": next.needsDecision,
      ":noteKeys": next.noteKeys ?? {},
      ":seen": current.version,
      ":open": "open",
    },
  };
  try {
    if (plan.kind === "close") {
      await kioskRouteDocClient.send(
        new TransactWriteCommand({
          TransactItems: [
            { Update: recordUpdate },
            {
              Delete: {
                TableName: kioskRouteTableName,
                Key: { PK: partition, SK: `OPENTIME#${staffId}` },
                ConditionExpression: "timeSK = :timeSK",
                ExpressionAttributeValues: { ":timeSK": current.SK },
              },
            },
            ...notePuts(closeNotes),
            ...settled,
          ],
        }),
      );
    } else {
      await kioskRouteDocClient.send(new UpdateCommand(recordUpdate));
    }
  } catch (caught) {
    if (!(caught instanceof ConditionalCheckFailedException) && !(caught instanceof TransactionCanceledException)) throw caught;
    // Two taps at the same moment: answer with where the person stands now
    const latest = await readOpenRecord(kiosk.storeId, staffId);
    res.status(409).json({
      ...CLASH,
      state: clockStateOf(latest),
      allowedActions: allowedActions(latest),
      open: latest ? recordSummary(latest, nowIso, kiosk.store.awardCode ?? null) : null,
    });
    return;
  }
  sendClockAnswer(res, action, next, zone, check.displayName, nowIso, null, kiosk.store.awardCode ?? null);
});

function sendClockAnswer(
  res: Response,
  action: ClockAction,
  record: ClockRecord,
  zone: StoreTimeZone,
  displayName: string,
  nowIso: string,
  staleClosed: ClockRecord | null,
  awardCode: AwardCode | null,
): void {
  const stillOpen = record.status === "open" ? record : null;
  res.status(action === "clockIn" ? 201 : 200).json({
    action,
    at: nowIso,
    localTime: localMomentIn(zone, Date.parse(nowIso)).time,
    displayName,
    state: clockStateOf(stillOpen),
    allowedActions: allowedActions(stillOpen),
    record: recordSummary(record, nowIso, awardCode),
    missedClockOut: staleClosed ? missedClockOutWords(zone, staleClosed, nowIso) : null,
  });
}

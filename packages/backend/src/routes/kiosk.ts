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
  PERSON_LOCKOUT,
  afterRightPin,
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
  laterShiftToday,
  matchRosteredShift,
  rosterCandidateFor,
  planClockAction,
  sinceWords,
  workedMinutes,
  type ClockAction,
  type ClockBreak,
  type ClockPlan,
  type DecisionKind,
  type RosteredCandidate,
  type RosteredMatch,
  type SavedPunchAction,
} from "@eebra/core/clock-times";
import { addDays, weekStartFor } from "@eebra/core/roster-week";
import { areaNameOf } from "@eebra/core/job-areas";
import type { RosterRecord, RosterShiftRecord, StaffRecord } from "@eebra/core/types";
import type { StaffRequestRecord } from "@eebra/core/staff-requests";
import { wallDayOf, type WallDay } from "@eebra/core/wall-day";
import { describeError } from "../safe-log";
import { kioskGuard, readKiosk, type KioskContext } from "../middleware/kiosk-guard";
import { newSealKeys, openSeal, pinMatches } from "../kiosk-secrets";
import { queryAllPages } from "../query-pages";
import { ID_PATTERN, readBody } from "../route-helpers";
import { readStorePins } from "./kiosk-pins";
import { isOnLeave, readApprovedLeave } from "./my-roster";
import type { AwardCode } from "@eebra/core/awards/award-types";
import { measureShift } from "@eebra/core/shift-math";
import { breakLengths, finishInForce, inForce, lateMealBreakOf, mealBreakExtraFrom, questionsFor, shiftStartAt } from "@eebra/core/clock-corrections";
import type { TransactItem } from "../activity-log";
import { heldTapTooOld, heldTapDay, pinFromSeal, readHeldTap, ruleHeldTap, type HeldTap, type HeldTapWhy } from "@eebra/core/held-taps";
import { type ClockEntry, readAnswers, readClockEntries, readShiftSiblings, settleSiblings } from "../clock-records";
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
  const [staff, pins, sealKey] = await Promise.all([
    queryAllPages<StaffRecord>(kioskRouteDocClient, {
      TableName: kioskRouteTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :staffPrefix)",
      ExpressionAttributeValues: { ":storePartition": partition, ":staffPrefix": "STAFF#" },
      // Only what the name list needs, so no dates of birth or contact details leave the table here
      ProjectionExpression: "staffId, fullName",
    }),
    readStorePins(kiosk.storeId),
    sealKeyOf(kiosk),
  ]);
  const withPin = new Set(pins.map((pin) => pin.staffId));
  // The names are what people need to clock in, so trouble reading the roster never takes them away
  const days = await readWallDays(kiosk, withPin).catch((caught: unknown) => {
    console.error("Could not read the times for the tablet", describeError(caught));
    return new Map<string, WallDay>();
  });
  const people = staff
    .filter((person) => withPin.has(person.staffId))
    .map((person) => {
      const day = days.get(person.staffId);
      return { staffId: person.staffId, displayName: kioskDisplayName(person.fullName), ...(day ? { day } : {}) };
    })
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
    // Locks a PIN on the tablet while there is no connection. Only Eebra can open it.
    sealKey,
    staff: people,
  });
});

// The shift, time worked and breaks shown under each name. Only times: never a shift's name, note or area, or why someone is off.
async function readWallDays(kiosk: KioskContext, staffIds: ReadonlySet<string>): Promise<Map<string, WallDay>> {
  const zone = storeTimeZone(kiosk.store);
  if (!zone || staffIds.size === 0) return new Map();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const today = localMomentIn(zone, now).date;
  const partition = `STORE#${kiosk.storeId}`;
  // Yesterday's too, for a night that isn't over, and tomorrow's, for someone early for a shift just after midnight
  const tomorrow = addDays(today, 1);
  const dates = [addDays(today, -1), today, tomorrow].map((date) => ({ date, weekStart: weekStartFor(date, kiosk.store.weekStartDay ?? 1) }));
  const [drafts, headers, timeOff, entries] = await Promise.all([
    Promise.all(
      dates.map(({ date, weekStart }) =>
        queryAllPages<RosterShiftRecord>(kioskRouteDocClient, {
          TableName: kioskRouteTableName,
          KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :day)",
          ExpressionAttributeValues: { ":storePartition": partition, ":day": `ROSTER#${weekStart}#SHIFT#${date}#` },
        }),
      ),
    ),
    Promise.all(
      [...new Set(dates.map((day) => day.weekStart))].map((weekStart) =>
        kioskRouteDocClient.send(new GetCommand({ TableName: kioskRouteTableName, Key: { PK: partition, SK: `ROSTER#${weekStart}` } })).then((found) => found.Item as RosterRecord | undefined),
      ),
    ),
    // One request can cover 366 days, so any that touches today started at most that long ago
    queryAllPages<Pick<StaffRequestRecord, "staffId" | "status" | "startDate" | "endDate">>(kioskRouteDocClient, {
      TableName: kioskRouteTableName,
      KeyConditionExpression: "PK = :storePartition AND SK BETWEEN :fromKey AND :toKey",
      ProjectionExpression: "staffId, #status, startDate, endDate",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":storePartition": partition, ":fromKey": `REQUEST#${addDays(today, -367)}`, ":toKey": `REQUEST#${tomorrow}#~` },
    }),
    // Tomorrow's too: someone early for a shift just after midnight is clocked in for that day. Read as saved this moment,
    // since the tablet asks again right after a tap.
    readClockEntries({ storeId: kiosk.storeId, orgId: kiosk.orgId, from: dates[0]!.date, to: tomorrow, consistent: true }),
  ]);
  const awardCode = kiosk.store.awardCode ?? null;
  const days = new Map<string, WallDay>();
  for (const staffId of staffIds) {
    const shifts = dates.flatMap(({ date, weekStart }, index) => {
      const header = headers.find((one) => one?.weekStart === weekStart);
      const isPublished = !!header?.published && (header.status === "published" || header.status === "locked");
      const published = isPublished ? (header.published!.shifts.find((shift) => shift.staffId === staffId && shift.date === date) ?? null) : null;
      const draft = drafts[index]!.find((shift) => shift.staffId === staffId) ?? null;
      // Everyone can read this screen, so only what the person was shown, the same rule as who is late on the Dashboard: a
      // shift nobody published, or one taken off since, never shows. Someone covering was asked directly.
      if (!draft || (!published && !draft.coversStaffId)) return [];
      const candidate = rosterCandidateFor(draft, published);
      return candidate ? [candidate] : [];
    });
    const mine = entries.filter((entry) => entry.record.staffId === staffId).map((entry) => entry.record);
    const record = mine.find((one) => one.status === "open" && one.outAt === null && one.notWorked !== true);
    days.set(
      staffId,
      wallDayOf({
        timeZone: zone,
        nowMillis: now,
        shifts,
        open: record ? { ...record, breakMinutes: recordSummary(record, nowIso, awardCode).breakMinutes } : null,
        clocked: mine.map((one) => ({ date: one.date, outAt: one.outAt, notWorked: one.notWorked === true })),
        isAway: (date) => timeOff.some((one) => one.staffId === staffId && one.status === "approved" && one.startDate <= date && one.endDate >= date),
      }),
    );
  }
  return days;
}

// The tablet's public key, made now for a tablet from before these existed
async function sealKeyOf(kiosk: KioskContext): Promise<string | null> {
  if (kiosk.device.sealPublic) return kiosk.device.sealPublic;
  const keys = await newSealKeys();
  try {
    await kioskRouteDocClient.send(
      new UpdateCommand({
        TableName: kioskRouteTableName,
        Key: { PK: kiosk.device.PK, SK: kiosk.device.SK },
        UpdateExpression: "SET sealPublic = :open, sealPrivate = :secret",
        ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(sealPublic)",
        ExpressionAttributeValues: { ":open": keys.sealPublic, ":secret": keys.sealPrivate },
      }),
    );
    return keys.sealPublic;
  } catch (caught) {
    if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
    // Made by another request a moment ago: the tablet gets it with its next list
    return null;
  }
}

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
      releaseTry(pinKey, afterRightPin(personClaim.before), personClaim.version),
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
  // sentAt: when a tap the tablet kept without a connection reached Eebra (missing on every other)
  punches: { action: SavedPunchAction; at: string; deviceId: string; sentAt?: string }[];
  // The time of the latest tap a tablet kept itself. Missing when every time is the server's own.
  tabletUntil?: string;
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
// savedIso: the real time, when nowIso is that of a tap kept earlier.
async function readOpenState(storeId: string, staffId: string, nowIso: string, savedIso = nowIso): Promise<{ open: ClockRecord | null; staleClosed: ClockRecord | null }> {
  const open = await readOpenRecord(storeId, staffId);
  if (!open || !isStaleOpen(open, Date.parse(nowIso))) return { open, staleClosed: null };
  const closed = await closeWithoutClockOut(open, savedIso);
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
  return (await readNearby(kiosk, staffId, zone, now)).candidates;
}

// toldDates: the days whose shift the person was shown, published or asked to cover
async function readNearby(kiosk: Pick<KioskContext, "store" | "storeId">, staffId: string, zone: StoreTimeZone, now: number): Promise<{ candidates: RosteredCandidate[]; toldDates: Set<string> }> {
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
  const toldDates = new Set<string>();
  for (const day of days) {
    const draft = (bySK.get(`ROSTER#${day.weekStart}#SHIFT#${day.date}#${staffId}`) as RosterShiftRecord | undefined) ?? null;
    const header = bySK.get(`ROSTER#${day.weekStart}`) as RosterRecord | undefined;
    const isPublished = !!header?.published && (header.status === "published" || header.status === "locked");
    const published = isPublished
      ? header!.published!.shifts.find((shift) => shift.staffId === staffId && shift.date === day.date) ?? null
      : null;
    const candidate = rosterCandidateFor(draft, published);
    if (candidate) candidates.push(candidate);
    if (draft && (published || draft.coversStaffId)) toldDates.add(day.date);
  }
  return { candidates, toldDates };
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
  const [{ open, staleClosed }, { candidates: nearby, toldDates }] = await Promise.all([
    readOpenState(kiosk.storeId, check.staffId, nowIso),
    readNearby(kiosk, check.staffId, zone, now),
  ]);
  const matched = open ? open.rostered : matchRosteredShift(zone, now, nearby);
  // Too early to clock in for, so the screen can say when it is and not that they have no shift. The same rule as the names
  // on the wall: only a shift they were told about, and not on a day off.
  const today = localMomentIn(zone, now).date;
  let laterToday = open || matched || !toldDates.has(today) ? null : laterShiftToday(zone, now, nearby);
  if (laterToday && isOnLeave(await readApprovedLeave(kiosk.storeId, check.staffId, today), today)) laterToday = null;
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
    laterToday,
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
  res.set("Cache-Control", "no-store");
  const nowIso = new Date().toISOString();
  const awardCode = kiosk.store.awardCode ?? null;
  const standing = (open: ClockRecord | null) => ({ state: clockStateOf(open), allowedActions: allowedActions(open), open: open ? recordSummary(open, nowIso, awardCode) : null });
  const outcome = await saveClock(kiosk, zone, check, action, nowIso, null);
  if (outcome.kind === "saved") {
    sendClockAnswer(res, action, outcome.record, zone, check.displayName, nowIso, outcome.staleClosed, awardCode);
    return;
  }
  if (outcome.kind === "gone") {
    res.status(404).json({ error: "You're no longer on this store's staff list", reason: "noPin" });
    return;
  }
  if (outcome.kind === "switchedOff") {
    res.status(401).json({ error: "This kiosk was switched off. A manager can turn kiosk mode on again" });
    return;
  }
  if (outcome.kind === "clash") {
    // Two taps at the same moment: answer with where the person stands now
    const latest = await readOpenRecord(kiosk.storeId, check.staffId);
    if (latest && action === "clockIn") {
      res.status(409).json({ error: `You're already clocked in, since ${sinceWords(zone, latest.inAt, nowIso)}`, reason: "alreadyIn", ...standing(latest) });
      return;
    }
    res.status(409).json({ ...CLASH, ...standing(latest) });
    return;
  }
  const { plan, open, staleClosed } = outcome;
  let error = plan.message;
  let reason: string = plan.reason;
  if (plan.reason === "notIn" && staleClosed) {
    error = `${missedClockOutWords(zone, staleClosed, nowIso)}. You're not clocked in now`;
    reason = "missedClockOut";
  } else if (plan.reason === "notIn" && action === "clockOut") {
    // A second Clock out tap: say what the first one did, not "clock in first"
    const recent = await readRecentClockOut(kiosk, check.staffId, zone, Date.parse(nowIso));
    if (recent) {
      error = `You clocked out at ${sinceWords(zone, recent.outAt!, nowIso)}`;
      reason = "alreadyOut";
    }
  }
  res.status(409).json({ error, reason, ...standing(open) });
});

type ClockOutcome =
  | { kind: "saved"; record: ClockRecord; staleClosed: ClockRecord | null }
  | { kind: "refused"; plan: Extract<ClockPlan, { ok: false }>; open: ClockRecord | null; staleClosed: ClockRecord | null }
  // Off the staff list since the PIN was checked, or the kiosk switched off
  | { kind: "gone" }
  | { kind: "switchedOff" }
  // Something else changed at the same moment
  | { kind: "clash" };

// Saves one tap on the person's clock times. atIso is when they tapped. held: a tap the tablet kept until now, with the
// writes that go in the same transaction so it can never be saved twice.
async function saveClock(
  kiosk: KioskContext,
  zone: StoreTimeZone,
  person: Extract<PinCheck, { ok: true }>,
  action: ClockAction,
  atIso: string,
  held: { items: TransactItem[] } | null,
): Promise<ClockOutcome> {
  const { staffId, fullName, isShiftworker } = person;
  const partition = `STORE#${kiosk.storeId}`;
  const at = Date.parse(atIso);
  const savedIso = held ? new Date().toISOString() : atIso;
  const awardCode = kiosk.store.awardCode ?? null;
  const { open, staleClosed } = await readOpenState(kiosk.storeId, staffId, atIso, savedIso);
  const plan = planClockAction(open, action, atIso, zone);
  if (!plan.ok) return { kind: "refused", plan, open, staleClosed };
  const punch = { action, at: atIso, deviceId: kiosk.deviceId, ...(held ? { sentAt: savedIso } : {}) };
  // The person must still be on the Staff list, and the kiosk still switched on
  const stillAllowed: TransactItem[] = [
    { ConditionCheck: { TableName: kioskRouteTableName, Key: { PK: partition, SK: `STAFF#${staffId}` }, ConditionExpression: "attribute_exists(PK)" } },
    {
      ConditionCheck: {
        TableName: kioskRouteTableName,
        Key: { PK: partition, SK: `KIOSK#${kiosk.deviceId}` },
        ConditionExpression: "attribute_exists(PK) AND revokedAt = :never",
        ExpressionAttributeValues: { ":never": null },
      },
    },
  ];

  if (plan.kind === "open") {
    const settings = kioskSettingsOf(kiosk.store);
    const rostered = matchRosteredShift(zone, at, await readNearbyShifts(kiosk, staffId, zone, at));
    const timeId = ulid();
    const date = rostered ? rostered.date : localMomentIn(zone, at).date;
    const timeSK = `TIME#${date}#${staffId}#${timeId}`;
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
      inAt: atIso,
      breaks: [],
      outAt: null,
      status: "open",
      punches: [punch],
      ...(held ? { tabletUntil: atIso } : {}),
      rostered,
      earlyStartMinutes: rostered ? earlyStartMinutes(atIso, rostered.startAt) : null,
      lateFinishMinutes: null,
      needsDecision: [],
      earlyLateWindowMinutes: settings.earlyLateWindowMinutes,
      overstayMinutes: settings.overstayMinutes,
      version: 1,
      createdAt: savedIso,
      updatedAt: savedIso,
    };
    record.needsDecision = [
      ...decisionsNeeded({ inAt: atIso, outAt: null, rosteredStartAt: rostered?.startAt ?? null, rosteredEndAt: rostered?.endAt ?? null }, settings.earlyLateWindowMinutes),
      ...(held ? (["tabletTime"] as const) : []),
    ];
    // An early start or a clock in with no shift goes to the manager's inbox in the same write
    const notes = notesForRecord(record, record.needsDecision, savedIso);
    record.noteKeys = noteKeysOf(notes);
    const pointer: OpenTimePointer = { PK: partition, SK: `OPENTIME#${staffId}`, staffId, timeSK, inAt: atIso };
    // Back from lunch: whether the shift had a meal break is asked when they finish, so a question from before goes
    const siblings = await readShiftSiblings(record);
    const settled = settleSiblings({ record: inForce(record, [], []).record, decisions: [] }, siblings, kiosk.store, isShiftworker, savedIso, SETTLED_BY_KIOSK);
    try {
      await kioskRouteDocClient.send(
        new TransactWriteCommand({
          TransactItems: [
            ...stillAllowed,
            { Put: { TableName: kioskRouteTableName, Item: pointer, ConditionExpression: "attribute_not_exists(PK)" } },
            { Put: { TableName: kioskRouteTableName, Item: record, ConditionExpression: "attribute_not_exists(PK)" } },
            ...notePuts(notes),
            ...settled,
            ...(held?.items ?? []),
          ],
        }),
      );
    } catch (caught) {
      if (!(caught instanceof TransactionCanceledException)) throw caught;
      const reasons = caught.CancellationReasons ?? [];
      if (reasons[0]?.Code === "ConditionalCheckFailed") return { kind: "gone" };
      if (reasons[1]?.Code === "ConditionalCheckFailed") return { kind: "switchedOff" };
      // Most likely a second tap that opened a record a moment ago
      return { kind: "clash" };
    }
    return { kind: "saved", record, staleClosed };
  }

  // A break or a clock out changes the open record, only if nobody changed it since it was read
  const current = open!;
  const next: ClockRecord = {
    ...current,
    breaks: plan.breaks,
    punches: [...current.punches, punch],
    version: current.version + 1,
    updatedAt: savedIso,
    ...(held ? { tabletUntil: atIso } : {}),
  };
  const closing = plan.kind === "close";
  const [answers, siblings] = await Promise.all([
    held || next.tabletUntil || (closing && awardCode !== null) ? readAnswers(current) : [],
    closing && awardCode !== null ? readShiftSiblings(current) : [],
  ]);
  let notes: ReturnType<typeof notesForRecord> = [];
  let settled: TransactItem[] = [];
  if (closing) {
    next.outAt = plan.outAt;
    next.status = "closed";
    next.lateFinishMinutes = current.rostered ? lateFinishMinutes(plan.outAt, current.rostered.endAt) : null;
    // Whether they missed a meal break depends on what is paid, so an answer already given while they worked counts
    const { record: standingNow, decisions } = inForce(next, [], answers);
    next.needsDecision = questionsFor(standingNow, decisions, { awardCode, windowMinutes: current.earlyLateWindowMinutes, isShiftworker }, Date.parse(savedIso), siblings);
    const shiftStart = shiftStartAt(next, answers, siblings, Date.parse(savedIso));
    // A late finish or a missing meal break is new at clock out; anything noted at clock in already has its note
    const gained = next.needsDecision.filter((kind) => !current.needsDecision.includes(kind));
    notes = notesForRecord(next, gained, savedIso, mealBreakExtraFrom(awardCode, shiftStart, plan.outAt), shiftStart);
    // A break that came late costs extra whatever anyone decides, so the manager is only told, once a shift. Within the
    // store's own window it isn't worth a note: Clock times still shows it.
    const late = lateMealBreakOf(next, answers, awardCode, Date.parse(savedIso), siblings);
    const told = siblings.some((entry) => entry.saved.noteKeys?.lateMealBreak);
    if (late && late.minutes > current.earlyLateWindowMinutes && !told) notes.push(lateMealBreakNote(next, late, savedIso));
    settled = settleSiblings(inForce(next, [], answers), siblings, kiosk.store, isShiftworker, savedIso, SETTLED_BY_KIOSK);
  } else if (held && !next.needsDecision.includes("tabletTime")) {
    next.needsDecision = [...next.needsDecision, "tabletTime"];
    notes = notesForRecord(next, ["tabletTime"], savedIso);
  }
  // Already confirmed, and now another kept tap came in: asked again
  const confirmed = held && inForce(current, [], answers).decisions.some((made) => made.kind === "tabletTime");
  if (confirmed && !notes.some((note) => note.kind === "tabletTime")) notes.push(...notesForRecord(next, ["tabletTime"], savedIso));
  next.noteKeys = { ...(current.noteKeys ?? {}), ...noteKeysOf(notes) };
  const recordUpdate = {
    TableName: kioskRouteTableName,
    Key: { PK: partition, SK: current.SK },
    UpdateExpression: `SET breaks = :breaks, punches = :punches, version = :next, updatedAt = :now, outAt = :outAt, #status = :status, lateFinishMinutes = :late, needsDecision = :needs, noteKeys = :noteKeys${held ? ", tabletUntil = :kept" : ""}`,
    ConditionExpression: "version = :seen AND #status = :open",
    ExpressionAttributeNames: { "#status": "status" },
    ExpressionAttributeValues: {
      ":breaks": next.breaks,
      ":punches": next.punches,
      ":next": next.version,
      ":now": savedIso,
      ":outAt": next.outAt,
      ":status": next.status,
      ":late": next.lateFinishMinutes,
      ":needs": next.needsDecision,
      ":noteKeys": next.noteKeys,
      ":seen": current.version,
      ":open": "open",
      ...(held ? { ":kept": atIso } : {}),
    },
  };
  try {
    if (!closing && !held) {
      await kioskRouteDocClient.send(new UpdateCommand(recordUpdate));
    } else {
      await kioskRouteDocClient.send(
        new TransactWriteCommand({
          TransactItems: [
            { Update: recordUpdate },
            ...(closing
              ? [
                  {
                    Delete: {
                      TableName: kioskRouteTableName,
                      Key: { PK: partition, SK: `OPENTIME#${staffId}` },
                      ConditionExpression: "timeSK = :timeSK",
                      ExpressionAttributeValues: { ":timeSK": current.SK },
                    },
                  },
                ]
              : []),
            ...notePuts(notes),
            ...settled,
            ...(held?.items ?? []),
          ],
        }),
      );
    }
  } catch (caught) {
    if (!(caught instanceof ConditionalCheckFailedException) && !(caught instanceof TransactionCanceledException)) throw caught;
    return { kind: "clash" };
  }
  return { kind: "saved", record: next, staleClosed: null };
}

// ---------------------------------------------------------------- taps a tablet kept without a connection

// A day's notes from one tablet, more than any real shop could make by mistake
const HELD_NOTES_A_DAY = 100;

// PK STORE#<storeId>, SK HELD#<deviceId>#<tapId>: this tap was dealt with, so sending it again does nothing
const heldKey = (kiosk: KioskContext, tap: HeldTap) => ({ PK: `STORE#${kiosk.storeId}`, SK: `HELD#${kiosk.deviceId}#${tap.tapId}` });

function heldPut(kiosk: KioskContext, tap: HeldTap, outcome: "used" | "same" | HeldTapWhy): TransactItem {
  return {
    Put: {
      TableName: kioskRouteTableName,
      Item: { ...heldKey(kiosk, tap), orgId: kiosk.orgId, storeId: kiosk.storeId, staffId: tap.staffId, action: tap.action, at: tap.at, receivedAt: new Date().toISOString(), outcome },
      ConditionExpression: "attribute_not_exists(PK)",
    },
  };
}

// One tap the tablet kept: { tapId, staffId, action, at, sealed }. The answer is the same whatever came of it, so nobody
// learns from it whether a PIN was right. 409 means keep it and try again later.
kioskRouter.post("/held", async (req, res) => {
  const body = readBody(req, res, ["tapId", "staffId", "action", "at", "sealed"]);
  if (!body) return;
  const tap = readHeldTap(body, ID_PATTERN);
  if (!tap) {
    res.status(400).json({ error: "A kept tap has a tapId, staffId, action, at and sealed PIN" });
    return;
  }
  const kiosk = readKiosk(res);
  const zone = storeTimeZone(kiosk.store);
  if (!zone) {
    res.status(409).json(NO_TIME_ZONE);
    return;
  }
  const done = await kioskRouteDocClient.send(new GetCommand({ TableName: kioskRouteTableName, Key: heldKey(kiosk, tap), ConsistentRead: true }));
  if (done.Item || (await takeHeldTap(kiosk, zone, tap))) res.json({ received: true });
  else res.status(409).json(CLASH);
});

// True once the tap is saved, or is a note for the manager. False when it should be sent again later.
async function takeHeldTap(kiosk: KioskContext, zone: StoreTimeZone, tap: HeldTap): Promise<boolean> {
  const text = openSeal(tap.sealed, kiosk.device.sealPrivate);
  const pin = text === null ? null : pinFromSeal(text, tap);
  const check = pin !== null && PIN_SHAPE.test(pin) ? await checkKioskPin(kiosk, tap.staffId, pin) : null;
  if (check && !check.ok) {
    // The whole tablet is paused or busy: that says nothing about this tap
    if (check.body.reason === "kioskLocked" || check.body.reason === "busy" || check.status === 401) return false;
  }
  if (!check?.ok) return noteHeldTap(kiosk, zone, tap, check?.status === 404 ? "gone" : "pin");
  const now = Date.now();
  // Too old to look anything up for. Anything newer is checked against what is there from the day before it.
  const day = heldTapDay(zone, tap.at);
  const entries = heldTapTooOld(tap.at, now)
    ? []
    : await readClockEntries({ storeId: kiosk.storeId, orgId: kiosk.orgId, from: addDays(day, -1), to: addDays(heldTapDay(zone, new Date(now).toISOString()), 1), staffId: tap.staffId, consistent: true });
  const ruling = ruleHeldTap(
    tap,
    entries.map(({ record, saved, decisions }) => ({ open: record.status === "open", notWorked: record.notWorked, inAt: record.inAt, breaks: record.breaks, outAt: finishInForce(record, decisions), punches: saved.punches })),
    now,
  );
  if (ruling.kind === "same") return saveHeld([heldPut(kiosk, tap, "same")]);
  if (ruling.kind === "note") return noteHeldTap(kiosk, zone, tap, ruling.why, check.fullName);
  if (!(await reopenFor(zone, tap, entries))) return false;
  // A tablet a few seconds ahead of Eebra never makes a time that hasn't happened yet
  const outcome = await saveClock(kiosk, zone, check, tap.action, new Date(Math.min(Date.parse(tap.at), now)).toISOString(), { items: [heldPut(kiosk, tap, "used")] });
  if (outcome.kind === "saved") return true;
  return outcome.kind === "refused" ? noteHeldTap(kiosk, zone, tap, "fit", check.fullName) : false;
}

// An outage that runs overnight: Eebra closed the shift as missing a clock out before the kept break or finish could
// arrive. It is opened again for them, as long as no manager has answered or corrected it. False when it just changed.
async function reopenFor(zone: StoreTimeZone, tap: HeldTap, entries: readonly ClockEntry[]): Promise<boolean> {
  if (tap.action === "clockIn") return true;
  const latest = [...entries].sort((left, right) => right.saved.inAt.localeCompare(left.saved.inAt))[0];
  if (!latest || latest.saved.status !== "noClockOut" || latest.saved.addedBy || latest.corrections.length > 0) return true;
  if (latest.decisions.some((made) => made.kind === "missingClockOut") || isStaleOpen(latest.saved, Date.parse(tap.at))) return true;
  const { saved } = latest;
  if (!planClockAction(saved, tap.action, tap.at, zone).ok) return true;
  const { missingClockOut: noteSK, ...noteKeys } = saved.noteKeys ?? {};
  const at = new Date().toISOString();
  return saveHeld([
    {
      Put: {
        TableName: kioskRouteTableName,
        Item: { PK: saved.PK, SK: `OPENTIME#${saved.staffId}`, staffId: saved.staffId, timeSK: saved.SK, inAt: saved.inAt } satisfies OpenTimePointer,
        ConditionExpression: "attribute_not_exists(PK)",
      },
    },
    {
      Update: {
        TableName: kioskRouteTableName,
        Key: { PK: saved.PK, SK: saved.SK },
        UpdateExpression: "SET #status = :open, needsDecision = :needs, noteKeys = :noteKeys, version = :next, updatedAt = :at",
        ConditionExpression: "version = :seen AND #status = :closed",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":open": "open", ":closed": "noClockOut", ":needs": saved.needsDecision.filter((kind) => kind !== "missingClockOut"), ":noteKeys": noteKeys, ":next": saved.version + 1, ":seen": saved.version, ":at": at },
      },
    },
    ...(noteSK
      ? [
          {
            Update: {
              TableName: kioskRouteTableName,
              Key: { PK: saved.PK, SK: noteSK },
              UpdateExpression: "SET closedUnasked = :yes, resolvedAt = :at, resolvedByEmail = :by REMOVE GSI1PK, GSI1SK",
              ConditionExpression: "attribute_exists(PK)",
              ExpressionAttributeValues: { ":yes": true, ":at": at, ":by": SETTLED_BY_KIOSK },
            },
          },
        ]
      : []),
  ]);
}

async function saveHeld(items: TransactItem[]): Promise<boolean> {
  try {
    await kioskRouteDocClient.send(new TransactWriteCommand({ TransactItems: items }));
    return true;
  } catch (caught) {
    // Another request for the same tap, or another note, a moment ago. The next try finds out.
    if (caught instanceof TransactionCanceledException) return false;
    throw caught;
  }
}

// Someone deleted from the Staff list is still named on their clock times
async function lastNameOf(kiosk: KioskContext, zone: StoreTimeZone, tap: HeldTap): Promise<string | undefined> {
  if (heldTapTooOld(tap.at, Date.now())) return undefined;
  const day = heldTapDay(zone, tap.at);
  const found = await readClockEntries({ storeId: kiosk.storeId, orgId: kiosk.orgId, from: addDays(day, -14), to: addDays(day, 1), staffId: tap.staffId });
  return found.at(-1)?.saved.fullName;
}

async function noteHeldTap(kiosk: KioskContext, zone: StoreTimeZone, tap: HeldTap, why: HeldTapWhy, knownName?: string): Promise<boolean> {
  const createdAt = new Date().toISOString();
  const today = createdAt.slice(0, 10);
  const deviceKey = { PK: kiosk.device.PK, SK: kiosk.device.SK };
  const lookup = await kioskRouteDocClient.send(new GetCommand({ TableName: kioskRouteTableName, Key: deviceKey, ConsistentRead: true, ProjectionExpression: "heldNotes" }));
  const seen = lookup.Item?.heldNotes as { date: string; count: number } | undefined;
  const count = seen?.date === today ? seen.count + 1 : 1;
  if (count > HELD_NOTES_A_DAY) return false;
  const fullName =
    knownName ??
    ((await kioskRouteDocClient.send(new GetCommand({ TableName: kioskRouteTableName, Key: { PK: deviceKey.PK, SK: `STAFF#${tap.staffId}` }, ProjectionExpression: "fullName" }))).Item?.fullName as string | undefined) ??
    (await lastNameOf(kiosk, zone, tap)) ??
    "Someone no longer on the staff list";
  const note = buildNote({ orgId: kiosk.orgId, storeId: kiosk.storeId, kind: "heldTap", staffId: tap.staffId, fullName, timeZone: zone, createdAt, tap: { action: tap.action, at: tap.at, why } });
  return saveHeld([
    ...notePuts([note]),
    heldPut(kiosk, tap, why),
    {
      Update: {
        TableName: kioskRouteTableName,
        Key: deviceKey,
        UpdateExpression: "SET heldNotes = :now",
        ConditionExpression: seen ? "heldNotes = :seen" : "attribute_not_exists(heldNotes)",
        ExpressionAttributeValues: { ":now": { date: today, count }, ...(seen ? { ":seen": seen } : {}) },
      },
    },
  ]);
}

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

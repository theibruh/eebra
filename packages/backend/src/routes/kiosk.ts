import { Router, type Response } from "express";
import { DynamoDBClient, ConditionalCheckFailedException, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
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
  kioskSettingsOf,
  lateFinishMinutes,
  matchRosteredShift,
  planClockAction,
  workedMinutes,
  type ClockAction,
  type ClockBreak,
  type DecisionKind,
  type RosteredCandidate,
  type RosteredMatch,
} from "@eebra/core/clock-times";
import { weekStartFor } from "@eebra/core/roster-week";
import { formatClockTime } from "@eebra/core/shift-math";
import type { RosterShiftRecord, StaffRecord } from "@eebra/core/types";
import { kioskGuard, readKiosk, type KioskContext } from "../middleware/kiosk-guard";
import { pinMatches } from "../kiosk-secrets";
import { queryAllPages } from "../query-pages";
import { ID_PATTERN, readBody } from "../route-helpers";
import { readStorePins, type KioskPinRecord } from "./kiosk-pins";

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
  res.json({
    storeId: kiosk.storeId,
    storeName: kiosk.store.name,
    timeZone: storeTimeZone(kiosk.store),
    label: kiosk.device.label,
    staff: people,
  });
});

export type PinCheck =
  | { ok: true; staffId: string; displayName: string }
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
      body: { error: "Too many wrong PINs today. Ask a manager to set a new PIN for you", reason: "personHeld", retryAfterSeconds: seconds },
    };
  }
  const error =
    who === "person"
      ? `Too many wrong PINs. Try again in ${wait} or ask a manager to set a new PIN`
      : `This kiosk is paused after too many wrong PINs. Try again in ${wait}`;
  return { ok: false, status: 423, body: { error, reason: who === "person" ? "personLocked" : "kioskLocked", retryAfterSeconds: seconds } };
}

const BUSY: PinCheck = { ok: false, status: 409, body: { error: "The kiosk is busy. Try again", reason: "busy" } };
const NO_PIN: PinCheck = {
  ok: false,
  status: 404,
  body: { error: "You don't have a kiosk PIN yet. Ask a manager to set one", reason: "noPin" },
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
    new GetCommand({ TableName: kioskRouteTableName, Key: { PK: partition, SK: `STAFF#${staffId}` }, ProjectionExpression: "staffId, fullName" }),
  );
  const person = staffLookup.Item as Pick<StaffRecord, "staffId" | "fullName"> | undefined;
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
    return { ok: true, staffId, displayName: kioskDisplayName(person.fullName) };
  }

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

// ---------------------------------------------------------------- clock in, breaks and clock out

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
  status: "open" | "closed";
  // Every tap, with the kiosk it came from, in order
  punches: { action: ClockAction; at: string; deviceId: string }[];
  // The roster shift at clock in (the roster as it stood then, draft or published), or null when unrostered
  rostered: RosteredMatch | null;
  // Whole minutes before the rostered start, and after the rostered finish once clocked out
  earlyStartMinutes: number | null;
  lateFinishMinutes: number | null;
  // What a manager has to decide (the inbox reads this)
  needsDecision: DecisionKind[];
  // The store's settings at clock in, so a later change never moves an old record
  earlyLateWindowMinutes: number;
  overstayMinutes: number;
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

// The person's roster shifts on the store days a clock in now could belong to (yesterday, today, tomorrow)
async function readNearbyShifts(kiosk: KioskContext, staffId: string, zone: StoreTimeZone, now: number): Promise<RosteredCandidate[]> {
  const weekStartDay = kiosk.store.weekStartDay ?? 1;
  const keys = candidateDates(zone, now).map((date) => ({
    PK: `STORE#${kiosk.storeId}`,
    SK: `ROSTER#${weekStartFor(date, weekStartDay)}#SHIFT#${date}#${staffId}`,
  }));
  const found: RosterShiftRecord[] = [];
  let pending: Record<string, unknown>[] | undefined = keys;
  for (let round = 0; pending && pending.length > 0 && round < 5; round += 1) {
    const batch = await kioskRouteDocClient.send(new BatchGetCommand({ RequestItems: { [kioskRouteTableName]: { Keys: pending } } }));
    found.push(...((batch.Responses?.[kioskRouteTableName] ?? []) as RosterShiftRecord[]));
    pending = batch.UnprocessedKeys?.[kioskRouteTableName]?.Keys as Record<string, unknown>[] | undefined;
  }
  return found.map((shift) => ({
    date: shift.date,
    startTime: shift.startTime,
    endTime: shift.endTime,
    unpaidBreakMinutes: shift.unpaidBreakMinutes,
    templateName: shift.templateName,
    absent: shift.absence !== undefined && shift.absence !== null,
  }));
}

// What the kiosk shows about a record: never the device ids or anything about other people
function recordSummary(record: ClockRecord, nowIso: string) {
  return {
    date: record.date,
    inAt: record.inAt,
    breaks: record.breaks,
    outAt: record.outAt,
    workedMinutes: workedMinutes(record, nowIso),
    rostered: record.rostered
      ? { date: record.rostered.date, startTime: record.rostered.startTime, endTime: record.rostered.endTime, templateName: record.rostered.templateName }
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
  const [open, nearby] = await Promise.all([readOpenRecord(kiosk.storeId, check.staffId), readNearbyShifts(kiosk, check.staffId, zone, now)]);
  const matched = open ? open.rostered : matchRosteredShift(zone, now, nearby);
  res.set("Cache-Control", "no-store");
  res.json({
    staffId: check.staffId,
    displayName: check.displayName,
    state: clockStateOf(open),
    allowedActions: allowedActions(open),
    open: open ? recordSummary(open, nowIso) : null,
    shift: matched ? { date: matched.date, startTime: matched.startTime, endTime: matched.endTime, templateName: matched.templateName } : null,
    serverTime: nowIso,
    timeZone: zone,
  });
});

// Clock in, start a break, end a break or clock out. The PIN is checked every time and the time is the server's.
kioskRouter.post("/clock", async (req, res) => {
  const body = readBody(req, res, ["staffId", "pin", "action"]);
  if (!body) return;
  if (!isClockAction(body.action)) {
    res.status(400).json({ error: "Action must be clockIn, breakStart, breakEnd or clockOut" });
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

  const open = await readOpenRecord(kiosk.storeId, staffId);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const plan = planClockAction(open, action, nowIso, zone);
  if (!plan.ok) {
    res.status(409).json({
      error: plan.message,
      reason: plan.reason,
      state: clockStateOf(open),
      allowedActions: allowedActions(open),
      open: open ? recordSummary(open, nowIso) : null,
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
    const staffLookup = await kioskRouteDocClient.send(
      new GetCommand({ TableName: kioskRouteTableName, Key: { PK: partition, SK: `STAFF#${staffId}` }, ProjectionExpression: "fullName" }),
    );
    const fullName = typeof staffLookup.Item?.fullName === "string" ? staffLookup.Item.fullName : check.displayName;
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
    const pointer: OpenTimePointer = { PK: partition, SK: `OPENTIME#${staffId}`, staffId, timeSK, inAt: nowIso };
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
          error: `You're already clocked in, since ${formatClockTime(localMomentIn(zone, Date.parse(now2.inAt)).time)}`,
          reason: "alreadyIn",
          state: clockStateOf(now2),
          allowedActions: allowedActions(now2),
          open: recordSummary(now2, nowIso),
        });
        return;
      }
      res.status(409).json(CLASH);
      return;
    }
    sendClockAnswer(res, action, record, zone, check.displayName, nowIso);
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
  if (plan.kind === "close") {
    next.outAt = plan.outAt;
    next.status = "closed";
    next.lateFinishMinutes = current.rostered ? lateFinishMinutes(plan.outAt, current.rostered.endAt) : null;
    next.needsDecision = decisionsNeeded(
      { inAt: current.inAt, outAt: plan.outAt, rosteredStartAt: current.rostered?.startAt ?? null, rosteredEndAt: current.rostered?.endAt ?? null },
      current.earlyLateWindowMinutes,
    );
  }
  const recordUpdate = {
    TableName: kioskRouteTableName,
    Key: { PK: partition, SK: current.SK },
    UpdateExpression:
      "SET breaks = :breaks, punches = :punches, version = :next, updatedAt = :now, outAt = :outAt, #status = :status, lateFinishMinutes = :late, needsDecision = :needs",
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
          ],
        }),
      );
    } else {
      await kioskRouteDocClient.send(new UpdateCommand(recordUpdate));
    }
  } catch (caught) {
    if (!(caught instanceof ConditionalCheckFailedException) && !(caught instanceof TransactionCanceledException)) throw caught;
    res.status(409).json(CLASH);
    return;
  }
  sendClockAnswer(res, action, next, zone, check.displayName, nowIso);
});

function sendClockAnswer(res: Response, action: ClockAction, record: ClockRecord, zone: StoreTimeZone, displayName: string, nowIso: string): void {
  const stillOpen = record.status === "open" ? record : null;
  res.status(action === "clockIn" ? 201 : 200).json({
    action,
    at: nowIso,
    localTime: localMomentIn(zone, Date.parse(nowIso)).time,
    displayName,
    state: clockStateOf(stillOpen),
    allowedActions: allowedActions(stillOpen),
    record: recordSummary(record, nowIso),
  });
}

import { Router, type Response } from "express";
import { DynamoDBClient, ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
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
  type LockoutRule,
  type LockoutState,
} from "@eebra/core/kiosk";
import type { StaffRecord } from "@eebra/core/types";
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

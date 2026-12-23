import { Router, type Response } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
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

async function saveLockout(key: { PK: string; SK: string }, state: LockoutState): Promise<void> {
  await kioskRouteDocClient.send(
    new UpdateCommand({
      TableName: kioskRouteTableName,
      Key: key,
      UpdateExpression: "SET pinLockout = :state",
      // Never brings back a PIN or kiosk removed a moment ago
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeValues: { ":state": state },
    }),
  ).catch((caught: unknown) => {
    if ((caught as { name?: string }).name !== "ConditionalCheckFailedException") throw caught;
  });
}

function lockedAnswer(seconds: number, who: "person" | "kiosk"): PinCheck {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  const error =
    who === "person"
      ? `Too many wrong PINs. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"} or ask a manager to reset your PIN`
      : `This kiosk is paused after too many wrong PINs. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  return { ok: false, status: 423, body: { error, reason: who === "person" ? "personLocked" : "kioskLocked", retryAfterSeconds: seconds } };
}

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

  // The kiosk's own count is read fresh, since the guard's copy may be a moment old
  const deviceKey = { PK: `STORE#${kiosk.storeId}`, SK: `KIOSK#${kiosk.deviceId}` };
  const [deviceLookup, pinLookup, staffLookup] = await Promise.all([
    kioskRouteDocClient.send(new GetCommand({ TableName: kioskRouteTableName, Key: deviceKey, ConsistentRead: true })),
    kioskRouteDocClient.send(
      new GetCommand({ TableName: kioskRouteTableName, Key: { PK: `STORE#${kiosk.storeId}`, SK: `PIN#${staffId}` }, ConsistentRead: true }),
    ),
    kioskRouteDocClient.send(
      new GetCommand({
        TableName: kioskRouteTableName,
        Key: { PK: `STORE#${kiosk.storeId}`, SK: `STAFF#${staffId}` },
        ProjectionExpression: "staffId, fullName",
      }),
    ),
  ]);
  const deviceLockout = readLockout(deviceLookup.Item?.pinLockout);
  const deviceWait = lockSecondsLeft(deviceLockout, now);
  if (deviceWait > 0) return lockedAnswer(deviceWait, "kiosk");

  const pinRecord = pinLookup.Item as KioskPinRecord | undefined;
  const person = staffLookup.Item as Pick<StaffRecord, "staffId" | "fullName"> | undefined;
  if (!pinRecord || !person) {
    return { ok: false, status: 404, body: { error: "You don't have a kiosk PIN yet. Ask a manager to set one", reason: "noPin" } };
  }
  const personLockout = readLockout(pinRecord.pinLockout);
  const personWait = lockSecondsLeft(personLockout, now);
  if (personWait > 0) return lockedAnswer(personWait, "person");

  if (await pinMatches(pin, pinRecord)) {
    if (personLockout.failures > 0) await saveLockout({ PK: pinRecord.PK, SK: pinRecord.SK }, EMPTY_LOCKOUT);
    return { ok: true, staffId, displayName: kioskDisplayName(person.fullName) };
  }

  const nextPerson = afterWrongTry(personLockout, PERSON_LOCKOUT, now);
  const nextDevice = afterWrongTry(deviceLockout, DEVICE_LOCKOUT, now);
  await Promise.all([saveLockout({ PK: pinRecord.PK, SK: pinRecord.SK }, nextPerson), saveLockout(deviceKey, nextDevice)]);
  const personNowWait = lockSecondsLeft(nextPerson, now);
  if (personNowWait > 0) return lockedAnswer(personNowWait, "person");
  const deviceNowWait = lockSecondsLeft(nextDevice, now);
  if (deviceNowWait > 0) return lockedAnswer(deviceNowWait, "kiosk");
  const left = Math.min(triesLeft(nextPerson, PERSON_LOCKOUT, now), triesLeft(nextDevice, DEVICE_LOCKOUT, now));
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

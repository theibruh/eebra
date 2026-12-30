import { Router } from "express";
import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { EMPTY_LOCKOUT, pinProblem, type LockoutState } from "@eebra/core/kiosk";
import { activityOf } from "@eebra/core/activity";
import type { AuthenticatedContext } from "@eebra/core/types";
import { activityPut, saveTogether } from "../activity-log";
import { requireStoreAccess, readGatedStore, readGatedStoreId } from "../middleware/store-gate";
import { generatePin, hashPin } from "../kiosk-secrets";
import { queryAllPages } from "../query-pages";
import { ID_PATTERN, readBody, readParam } from "../route-helpers";
import { wasRefused } from "../table-busy";

const pinDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const pinTableName = process.env.EEBRA_TABLE_NAME!;

// Stored as PK STORE#<storeId>, SK PIN#<staffId>, apart from the Staff list entry so no staff read
// can ever return the hash, and so wrong PIN counts never clash with edits to the person's details.
export interface KioskPinRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  staffId: string;
  pinHash: string;
  pinSalt: string;
  pinScheme: string;
  setAt: string;
  setByUserId: string;
  setByEmail: string;
  // Wrong PINs for this person, over every kiosk of the store
  pinLockout?: LockoutState;
  // Moves on every lockout write, so two writes at once never land over each other
  pinLockVersion?: number;
}

// Owners and managers of the store set, reset and clear kiosk PINs. Mounted at /stores/:storeId/pins.
export const kioskPinsRouter = Router({ mergeParams: true });
kioskPinsRouter.use(requireStoreAccess);

function toPinView(record: KioskPinRecord) {
  return { staffId: record.staffId, setAt: record.setAt, setByEmail: record.setByEmail };
}

export const PIN_CLASH_MESSAGE = "Something else changed at the same moment. Try again";

// Saves a person's new PIN with its line in the activity history. "gone" when they left the Staff list meanwhile, or
// when ownUserId is given and the entry no longer belongs to that login.
export async function writePin(
  caller: AuthenticatedContext,
  store: { storeId: string; name: string },
  person: { staffId: string; name: string },
  pin: string,
  ownUserId?: string,
): Promise<KioskPinRecord | "gone" | "clash"> {
  const { storeId } = store;
  const { staffId } = person;
  const record: KioskPinRecord = {
    PK: `STORE#${storeId}`,
    SK: `PIN#${staffId}`,
    orgId: caller.orgId,
    storeId,
    staffId,
    ...(await hashPin(pin)),
    setAt: new Date().toISOString(),
    setByUserId: caller.userId,
    setByEmail: caller.email,
    // A new PIN also lifts a lockout, which is how someone locked out gets back in: whoever was guessing the old one
    // has to start again
    pinLockout: EMPTY_LOCKOUT,
    // A fresh version, so a wrong PIN counted at this same moment can't write its old count over the reset
    pinLockVersion: Date.now(),
  };
  try {
    // Saved only while the person is still on the Staff list, so a PIN is never left for someone deleted
    await saveTogether([
      {
        ConditionCheck: {
          TableName: pinTableName,
          Key: { PK: `STORE#${storeId}`, SK: `STAFF#${staffId}` },
          ...(ownUserId === undefined
            ? { ConditionExpression: "attribute_exists(PK)" }
            : { ConditionExpression: "userId = :own", ExpressionAttributeValues: { ":own": ownUserId } }),
        },
      },
      { Put: { TableName: pinTableName, Item: record } },
      // Says a PIN was set, never the PIN
      activityPut(caller, store, activityOf.pinSet(person), record.setAt),
    ]);
    return record;
  } catch (caught) {
    if (!wasRefused(caught)) throw caught;
    return caught.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed" ? "gone" : "clash";
  }
}

export async function readStorePins(storeId: string): Promise<KioskPinRecord[]> {
  return queryAllPages<KioskPinRecord>(pinDocClient, {
    TableName: pinTableName,
    KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :pinPrefix)",
    ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":pinPrefix": "PIN#" },
  });
}

// Whose PIN it is, for the activity history
async function readFullName(storeId: string, staffId: string): Promise<string | null> {
  const found = await pinDocClient.send(
    new GetCommand({ TableName: pinTableName, Key: { PK: `STORE#${storeId}`, SK: `STAFF#${staffId}` }, ProjectionExpression: "fullName", ConsistentRead: true }),
  );
  return typeof found.Item?.fullName === "string" ? found.Item.fullName : null;
}

// Who has a PIN, never the PIN or its hash
kioskPinsRouter.get("/", async (_req, res) => {
  const records = await readStorePins(readGatedStoreId(res));
  res.json({ pins: records.map(toPinView) });
});

kioskPinsRouter.put("/:staffId", async (req, res) => {
  const staffId = readParam(req, "staffId");
  if (!staffId || !ID_PATTERN.test(staffId)) {
    res.status(400).json({ error: "Invalid staff id" });
    return;
  }
  const body = readBody(req, res, ["pin", "generate"]);
  if (!body) return;
  const generate = body.generate === true;
  if ("generate" in body && typeof body.generate !== "boolean") {
    res.status(400).json({ error: "generate must be true or false" });
    return;
  }
  if (generate === ("pin" in body)) {
    res.status(400).json({ error: "Send a PIN, or ask for one to be made" });
    return;
  }
  let pin: string;
  if (generate) {
    pin = generatePin();
  } else {
    const problem = pinProblem(body.pin);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
    pin = body.pin as string;
  }

  const storeId = readGatedStoreId(res);
  const name = await readFullName(storeId, staffId);
  if (name === null) {
    res.status(404).json({ error: "Staff member not found" });
    return;
  }

  const record = await writePin(req.auth!, readGatedStore(res), { staffId, name }, pin);
  if (record === "gone") {
    res.status(404).json({ error: "Staff member not found" });
    return;
  }
  if (record === "clash") {
    res.status(409).json({ error: PIN_CLASH_MESSAGE });
    return;
  }
  // A PIN the manager typed is never sent back. A made one is shown this once, to tell the person.
  res.set("Cache-Control", "no-store");
  res.json(generate ? { ...toPinView(record), pin } : toPinView(record));
});

// Always 204, so clearing twice is fine
kioskPinsRouter.delete("/:staffId", async (req, res) => {
  const staffId = readParam(req, "staffId");
  if (!staffId || !ID_PATTERN.test(staffId)) {
    res.status(400).json({ error: "Invalid staff id" });
    return;
  }
  const storeId = readGatedStoreId(res);
  const name = (await readFullName(storeId, staffId)) ?? "a removed person";
  try {
    await saveTogether([
      { Delete: { TableName: pinTableName, Key: { PK: `STORE#${storeId}`, SK: `PIN#${staffId}` }, ConditionExpression: "attribute_exists(PK)" } },
      activityPut(req.auth!, readGatedStore(res), activityOf.pinRemoved({ staffId, name }), new Date().toISOString()),
    ]);
  } catch (caught) {
    // They had no PIN: nothing changed, so nothing goes on the history
    if (!(caught instanceof TransactionCanceledException) || caught.CancellationReasons?.[0]?.Code !== "ConditionalCheckFailed") throw caught;
  }
  res.status(204).end();
});

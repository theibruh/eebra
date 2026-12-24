import { describeError } from "../safe-log";
import { WEEKDAY_NAMES } from "@eebra/core/roster-week";
import { Router, type Request, type Response, type NextFunction } from "express";
import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  UpdateCommand,
  DeleteCommand,
} from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import { queryAllPages } from "../query-pages";
import { activityOf } from "@eebra/core/activity";
import { activityPut, saveTogether } from "../activity-log";
import { WEEKDAY_KEYS, type DayOpeningHours, type OpeningHours, type StoreRecord, type UserRecord } from "@eebra/core/types";
import { isClockTime, minuteOfDay } from "@eebra/core/shift-math";
import {
  NO_WAGE_SETTINGS,
  hasWageSettings,
  mergeStoreWageSettings,
  readStoreWageSettingsPatch,
  storeWageSettingsOf,
  type StoreWageSettingsPatch,
} from "@eebra/core/store-wage-settings";
import { mergeStorePolicies, readStorePoliciesPatch, storePoliciesOf, type SavedStorePolicies } from "@eebra/core/store-policies";
import { kioskSettingsOf, mergeKioskSettings, readKioskSettingsPatch, type SavedKioskSettings } from "@eebra/core/clock-times";
import { storeTimeZone } from "@eebra/core/kiosk";
import { SUPPORT_EMAIL } from "@eebra/core/constants";

const storeDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const storeTableName = process.env.EEBRA_TABLE_NAME!;

const NAME_CEILING = 80;
const ADDRESS_CEILING = 200;
const STORE_ID_SHAPE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const FIRST_WEEK_DAY = 1;
const LAST_WEEK_DAY = 7;
// Monday, so stores created before the setting existed keep behaving the same
const DEFAULT_WEEK_START_DAY = 1;
const MIN_STAFF_FLOOR = 1;
const MIN_STAFF_CEILING = 20;
const DEFAULT_MIN_STAFF = 1;
// Allowed as a closing time only, so a store can trade right up to midnight
const MIDNIGHT_CLOSE = "24:00";
const DAY_HOURS_KEYS = new Set(["open", "close", "minStaff"]);

interface ParsedStoreFields {
  name?: string;
  address?: string | null;
  weekStartDay?: number;
  // Null means clear the hours back to not set
  openingHours?: OpeningHours | null;
  // Award, state, region, store type, Broken Hill and the Hospitality business type. Only the keys sent.
  wage: StoreWageSettingsPatch;
  // Only the notice settings sent; merged into the saved ones
  policies?: SavedStorePolicies;
  // Only the kiosk settings sent; merged into the saved ones
  kioskSettings?: SavedKioskSettings;
}

type ParseOutcome =
  | { ok: true; fields: ParsedStoreFields }
  | { ok: false; message: string };

function toStoreView(record: StoreRecord) {
  return {
    storeId: record.storeId,
    name: record.name,
    address: record.address,
    weekStartDay: record.weekStartDay ?? DEFAULT_WEEK_START_DAY,
    openingHours: record.openingHours ?? null,
    ...storeWageSettingsOf(record),
    policies: storePoliciesOf(record),
    kioskSettings: kioskSettingsOf(record),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

type HoursOutcome =
  | { ok: true; hours: OpeningHours | null }
  | { ok: false; message: string };

function closeMinute(clockTime: string): number {
  return clockTime === MIDNIGHT_CLOSE ? 24 * 60 : minuteOfDay(clockTime);
}

function readDayHours(rawDay: unknown, dayName: string): { ok: true; day: DayOpeningHours | null } | { ok: false; message: string } {
  if (rawDay === null) {
    return { ok: true, day: null };
  }
  if (typeof rawDay !== "object" || Array.isArray(rawDay)) {
    return { ok: false, message: `${dayName} must be opening hours or null for closed` };
  }
  const day = rawDay as Record<string, unknown>;
  for (const key of Object.keys(day)) {
    if (!DAY_HOURS_KEYS.has(key)) {
      return { ok: false, message: `${dayName} has an unknown field: ${key}` };
    }
  }

  const { open, close } = day;
  if (typeof open !== "string" || !isClockTime(open)) {
    return { ok: false, message: `${dayName} opening time must be HH:MM` };
  }
  if (typeof close !== "string" || (close !== MIDNIGHT_CLOSE && !isClockTime(close))) {
    return { ok: false, message: `${dayName} closing time must be HH:MM, or 24:00 for midnight` };
  }
  // No overnight trading for now, so close must come after open on the same day
  if (closeMinute(close) <= minuteOfDay(open)) {
    return { ok: false, message: `${dayName} closing time must be after the opening time` };
  }

  let minStaff = DEFAULT_MIN_STAFF;
  if ("minStaff" in day) {
    const rawMin = day.minStaff;
    if (
      typeof rawMin !== "number" ||
      !Number.isInteger(rawMin) ||
      rawMin < MIN_STAFF_FLOOR ||
      rawMin > MIN_STAFF_CEILING
    ) {
      return {
        ok: false,
        message: `${dayName} minimum staff must be a whole number from ${MIN_STAFF_FLOOR} to ${MIN_STAFF_CEILING}`,
      };
    }
    minStaff = rawMin;
  }

  return { ok: true, day: { open, close, minStaff } };
}

// The whole week is sent together, so every weekday key must be present
function readOpeningHours(rawHours: unknown): HoursOutcome {
  if (rawHours === null) {
    return { ok: true, hours: null };
  }
  if (typeof rawHours !== "object" || Array.isArray(rawHours)) {
    return { ok: false, message: "Opening hours must be an object keyed 1 (Monday) to 7 (Sunday), or null" };
  }
  const week = rawHours as Record<string, unknown>;
  const allowedKeys = new Set<string>(WEEKDAY_KEYS);
  for (const key of Object.keys(week)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, message: `Opening hours has an unknown day: ${key}` };
    }
  }

  const hours = {} as OpeningHours;
  for (const [index, key] of WEEKDAY_KEYS.entries()) {
    const dayName = WEEKDAY_NAMES[index] ?? `Day ${key}`;
    if (!(key in week)) {
      return { ok: false, message: `Opening hours is missing ${dayName}` };
    }
    const outcome = readDayHours(week[key], dayName);
    if (!outcome.ok) {
      return outcome;
    }
    hours[key] = outcome.day;
  }
  return { ok: true, hours };
}

function readStoreFields(rawBody: unknown): ParseOutcome {
  if (typeof rawBody !== "object" || rawBody === null) {
    return { ok: false, message: "Request body must be a JSON object" };
  }
  const body = rawBody as Record<string, unknown>;
  const wageReading = readStoreWageSettingsPatch(body);
  if (!wageReading.ok) {
    return wageReading;
  }
  const fields: ParsedStoreFields = { wage: wageReading.patch };

  if ("name" in body) {
    if (typeof body.name !== "string") {
      return { ok: false, message: "Name must be text" };
    }
    const trimmedName = body.name.trim();
    if (trimmedName.length === 0 || trimmedName.length > NAME_CEILING) {
      return { ok: false, message: `Name must be 1 to ${NAME_CEILING} characters` };
    }
    fields.name = trimmedName;
  }

  if ("address" in body) {
    if (body.address === null) {
      fields.address = null;
    } else if (typeof body.address === "string") {
      const trimmedAddress = body.address.trim();
      if (trimmedAddress.length > ADDRESS_CEILING) {
        return { ok: false, message: `Address must be at most ${ADDRESS_CEILING} characters` };
      }
      fields.address = trimmedAddress.length === 0 ? null : trimmedAddress;
    } else {
      return { ok: false, message: "Address must be text or null" };
    }
  }

  if ("weekStartDay" in body) {
    const rawDay = body.weekStartDay;
    if (
      typeof rawDay !== "number" ||
      !Number.isInteger(rawDay) ||
      rawDay < FIRST_WEEK_DAY ||
      rawDay > LAST_WEEK_DAY
    ) {
      return {
        ok: false,
        message: `Week start must be a whole number from ${FIRST_WEEK_DAY} (Monday) to ${LAST_WEEK_DAY} (Sunday)`,
      };
    }
    fields.weekStartDay = rawDay;
  }

  if ("openingHours" in body) {
    const hoursOutcome = readOpeningHours(body.openingHours);
    if (!hoursOutcome.ok) {
      return hoursOutcome;
    }
    fields.openingHours = hoursOutcome.hours;
  }

  if ("policies" in body) {
    const policiesReading = readStorePoliciesPatch(body.policies);
    if (!policiesReading.ok) {
      return policiesReading;
    }
    fields.policies = policiesReading.patch;
  }

  if ("kioskSettings" in body) {
    const kioskReading = readKioskSettingsPatch(body.kioskSettings);
    if (!kioskReading.ok) {
      return kioskReading;
    }
    fields.kioskSettings = kioskReading.patch;
  }

  return { ok: true, fields };
}

// Takes a deleted store off every manager who had it. A leftover id grants nothing, so a failure is only logged.
async function dropStoreFromManagers(orgId: string, storeId: string): Promise<void> {
  try {
    const users = await queryAllPages<UserRecord>(storeDocClient, {
      TableName: storeTableName,
      KeyConditionExpression: "PK = :orgPartition AND begins_with(SK, :userPrefix)",
      ExpressionAttributeValues: { ":orgPartition": `ORG#${orgId}`, ":userPrefix": "USER#" },
    });
    const holders = users.filter(
      (record) => record.role === "manager" && record.storeIds.includes(storeId),
    );
    await Promise.all(
      holders.map((record) =>
        storeDocClient.send(
          new UpdateCommand({
            TableName: storeTableName,
            Key: { PK: record.PK, SK: record.SK },
            UpdateExpression: "SET storeIds = :remaining, updatedAt = :now",
            ConditionExpression: "attribute_exists(PK)",
            ExpressionAttributeValues: {
              ":remaining": record.storeIds.filter((heldId) => heldId !== storeId),
              ":now": new Date().toISOString(),
            },
          }),
        ),
      ),
    );
  } catch (err) {
    console.error("Could not remove a deleted store from managers:", describeError(err));
  }
}

function ownersOnly(req: Request, res: Response, next: NextFunction): void {
  if (req.auth?.role !== "owner") {
    res.status(403).json({ error: "Only owners can manage stores" });
    return;
  }
  next();
}

export const storesRouter = Router();

// Owners see every store in the org, managers only the stores the owner gave them, view only
storesRouter.get("/", async (req, res) => {
  const caller = req.auth!;
  if (caller.role !== "owner" && caller.role !== "manager") {
    res.status(403).json({ error: "Only owners and managers can view stores" });
    return;
  }
  const orgPartition = `ORG#${caller.orgId}`;
  const records = await queryAllPages<StoreRecord>(storeDocClient, {
    TableName: storeTableName,
    KeyConditionExpression: "PK = :orgPartition AND begins_with(SK, :storePrefix)",
    ExpressionAttributeValues: {
      ":orgPartition": orgPartition,
      ":storePrefix": "STORE#",
    },
  });
  const visible = caller.role === "owner" ? records : records.filter((record) => caller.storeIds.includes(record.storeId));
  res.json({ stores: visible.map(toStoreView) });
});

storesRouter.post("/", ownersOnly, async (req, res) => {
  const outcome = readStoreFields(req.body);
  if (!outcome.ok) {
    res.status(400).json({ error: outcome.message });
    return;
  }
  if (outcome.fields.name === undefined) {
    res.status(400).json({ error: "Name is required" });
    return;
  }

  const wageOutcome = mergeStoreWageSettings(NO_WAGE_SETTINGS, outcome.fields.wage, "create");
  if (!wageOutcome.ok) {
    res.status(400).json({ error: wageOutcome.message });
    return;
  }

  const orgId = req.auth!.orgId;
  const storeId = ulid();
  const stamp = new Date().toISOString();
  const freshRecord: StoreRecord = {
    PK: `ORG#${orgId}`,
    SK: `STORE#${storeId}`,
    orgId,
    storeId,
    name: outcome.fields.name,
    address: outcome.fields.address ?? null,
    weekStartDay: outcome.fields.weekStartDay ?? DEFAULT_WEEK_START_DAY,
    ...wageOutcome.settings,
    createdAt: stamp,
    updatedAt: stamp,
  };
  // Left off the item when not set, so missing always means not set
  if (outcome.fields.openingHours) {
    freshRecord.openingHours = outcome.fields.openingHours;
  }
  if (outcome.fields.policies) {
    freshRecord.policies = mergeStorePolicies({}, outcome.fields.policies);
  }
  if (outcome.fields.kioskSettings) {
    freshRecord.kioskSettings = mergeKioskSettings({}, outcome.fields.kioskSettings);
  }

  await saveTogether([
    { Put: { TableName: storeTableName, Item: freshRecord, ConditionExpression: "attribute_not_exists(PK)" } },
    activityPut(req.auth!, freshRecord, activityOf.storeAdded(freshRecord.name), stamp),
  ]);
  res.status(201).json(toStoreView(freshRecord));
});

storesRouter.patch("/:id", ownersOnly, async (req, res) => {
  const rawStoreId = req.params.id;
  const storeId = typeof rawStoreId === "string" ? rawStoreId : undefined;
  if (!storeId || !STORE_ID_SHAPE.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }

  const outcome = readStoreFields(req.body);
  if (!outcome.ok) {
    res.status(400).json({ error: outcome.message });
    return;
  }
  const { name, address, weekStartDay, openingHours, wage, policies, kioskSettings } = outcome.fields;
  const wageSent = hasWageSettings(wage);
  if (
    name === undefined &&
    address === undefined &&
    weekStartDay === undefined &&
    openingHours === undefined &&
    policies === undefined &&
    kioskSettings === undefined &&
    !wageSent
  ) {
    res.status(400).json({ error: "Nothing to update" });
    return;
  }

  const storeKey = { PK: `ORG#${req.auth!.orgId}`, SK: `STORE#${storeId}` };

  // The wage fields depend on each other (a region belongs to a state, a store
  // type to the Retail award), so they are checked against the saved store
  let savedRecord: StoreRecord | undefined;
  async function loadSaved(): Promise<StoreRecord | undefined> {
    if (!savedRecord) {
      const current = await storeDocClient.send(new GetCommand({ TableName: storeTableName, Key: storeKey, ConsistentRead: true }));
      savedRecord = current.Item as StoreRecord | undefined;
    }
    return savedRecord;
  }

  // Saved rosters are keyed by their week start date, so the week start day is fixed once any exist.
  // The edit form always sends the field, so only a real change is refused.
  if (weekStartDay !== undefined) {
    const rosterProbe = await storeDocClient.send(
      new QueryCommand({
        TableName: storeTableName,
        KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :rosterPrefix)",
        ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":rosterPrefix": "ROSTER#" },
        Limit: 1,
      }),
    );
    if ((rosterProbe.Items?.length ?? 0) > 0) {
      const current = await loadSaved();
      if (!current) {
        res.status(404).json({ error: "Store not found" });
        return;
      }
      const currentDay = current.weekStartDay ?? DEFAULT_WEEK_START_DAY;
      if (weekStartDay !== currentDay) {
        res.status(409).json({ error: "This store already has rosters, so its week start day can't change" });
        return;
      }
    }
  }

  const setClauses = ["updatedAt = :editStamp"];
  const aliasMap: Record<string, string> = {};
  const editStamp = new Date().toISOString();
  const valueMap: Record<string, unknown> = { ":editStamp": editStamp };
  // What was sent, as it will read once saved, so the history names only the settings that really changed
  const sent: Record<string, unknown> & { name?: string } = { name, address, weekStartDay, openingHours };
  let lockedOnVersion = false;

  if (wageSent) {
    const current = await loadSaved();
    if (!current) {
      res.status(404).json({ error: "Store not found" });
      return;
    }
    const wageOutcome = mergeStoreWageSettings(storeWageSettingsOf(current), wage, "update");
    if (!wageOutcome.ok) {
      res.status(400).json({ error: wageOutcome.message });
      return;
    }
    // All six are written together, so a cleared dependant (say Broken Hill
    // after a move out of NSW) is saved as well
    const settings = wageOutcome.settings;
    // Clock records are read in the store's time zone (from its state), so once anyone has clocked in
    // a change of zone would move every saved shift by hours and change its pay
    if (storeTimeZone(current) !== storeTimeZone(settings)) {
      const clockProbe = await storeDocClient.send(
        new QueryCommand({
          TableName: storeTableName,
          KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :timePrefix)",
          ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":timePrefix": "TIME#" },
          Limit: 1,
        }),
      );
      if ((clockProbe.Items?.length ?? 0) > 0) {
        res.status(409).json({
          error: `People have clocked in at this store, so its state (and time zone) can't change. If the state is wrong, contact Eebra support at ${SUPPORT_EMAIL}`,
        });
        return;
      }
    }
    setClauses.push(
      "awardCode = :awardCode",
      "jurisdiction = :jurisdiction",
      "holidayRegion = :holidayRegion",
      "spanException = :spanException",
      "inBrokenHill = :inBrokenHill",
      "hospitalityBusiness = :hospitalityBusiness",
    );
    Object.assign(sent, settings);
    valueMap[":awardCode"] = settings.awardCode;
    valueMap[":jurisdiction"] = settings.jurisdiction;
    valueMap[":holidayRegion"] = settings.holidayRegion;
    valueMap[":spanException"] = settings.spanException;
    valueMap[":inBrokenHill"] = settings.inBrokenHill;
    valueMap[":hospitalityBusiness"] = settings.hospitalityBusiness;
    // Only write if nobody changed the store since it was read
    valueMap[":readVersion"] = current.updatedAt;
    lockedOnVersion = true;
  }

  // The notice settings are merged into the saved ones, so the write is locked on the version read
  if (policies !== undefined) {
    const current = await loadSaved();
    if (!current) {
      res.status(404).json({ error: "Store not found" });
      return;
    }
    setClauses.push("policies = :storePolicies");
    const mergedPolicies = mergeStorePolicies(current, policies);
    sent.policies = storePoliciesOf({ policies: mergedPolicies });
    valueMap[":storePolicies"] = mergedPolicies;
    valueMap[":readVersion"] = current.updatedAt;
    lockedOnVersion = true;
  }

  // The kiosk settings are merged the same way. Records already clocked keep the settings they started with.
  if (kioskSettings !== undefined) {
    const current = await loadSaved();
    if (!current) {
      res.status(404).json({ error: "Store not found" });
      return;
    }
    setClauses.push("kioskSettings = :kioskSettings");
    const mergedKiosk = mergeKioskSettings(current, kioskSettings);
    sent.kioskSettings = kioskSettingsOf({ kioskSettings: mergedKiosk });
    valueMap[":kioskSettings"] = mergedKiosk;
    valueMap[":readVersion"] = current.updatedAt;
    lockedOnVersion = true;
  }

  // "name" is a DynamoDB reserved word, so it needs an alias
  if (name !== undefined) {
    setClauses.push("#storeName = :storeName");
    aliasMap["#storeName"] = "name";
    valueMap[":storeName"] = name;
  }
  if (address !== undefined) {
    setClauses.push("address = :storeAddress");
    valueMap[":storeAddress"] = address;
  }
  if (weekStartDay !== undefined) {
    setClauses.push("weekStartDay = :storeWeekStart");
    valueMap[":storeWeekStart"] = weekStartDay;
  }
  // Null removes the attribute, so the store reads as not set again
  const removeClauses: string[] = [];
  if (openingHours === null) {
    removeClauses.push("openingHours");
  } else if (openingHours !== undefined) {
    setClauses.push("openingHours = :storeHours");
    valueMap[":storeHours"] = openingHours;
  }
  const removePart = removeClauses.length > 0 ? ` REMOVE ${removeClauses.join(", ")}` : "";

  const before = await loadSaved();
  if (!before) {
    res.status(404).json({ error: "Store not found" });
    return;
  }
  const event = activityOf.storeEdited(
    {
      ...before,
      ...storeWageSettingsOf(before),
      weekStartDay: before.weekStartDay ?? DEFAULT_WEEK_START_DAY,
      openingHours: before.openingHours ?? null,
      policies: storePoliciesOf(before),
      kioskSettings: kioskSettingsOf(before),
    },
    sent,
  );
  try {
    await saveTogether([
      {
        Update: {
          TableName: storeTableName,
          Key: storeKey,
          UpdateExpression: `SET ${setClauses.join(", ")}${removePart}`,
          ExpressionAttributeNames: Object.keys(aliasMap).length > 0 ? aliasMap : undefined,
          ExpressionAttributeValues: valueMap,
          ConditionExpression: lockedOnVersion ? "attribute_exists(PK) AND updatedAt = :readVersion" : "attribute_exists(PK)",
        },
      },
      ...(event ? [activityPut(req.auth!, before, event, editStamp)] : []),
    ]);
    const saved = await storeDocClient.send(new GetCommand({ TableName: storeTableName, Key: storeKey, ConsistentRead: true }));
    if (!saved.Item) {
      res.status(404).json({ error: "Store not found" });
      return;
    }
    res.json(toStoreView(saved.Item as StoreRecord));
  } catch (caught) {
    if (caught instanceof TransactionCanceledException) {
      if (lockedOnVersion || caught.CancellationReasons?.[0]?.Code !== "ConditionalCheckFailed") {
        res.status(409).json({ error: "This store was changed by someone else just now. Reload and try again." });
        return;
      }
      res.status(404).json({ error: "Store not found" });
      return;
    }
    throw caught;
  }
});

storesRouter.delete("/:id", ownersOnly, async (req, res) => {
  const rawStoreId = req.params.id;
  const storeId = typeof rawStoreId === "string" ? rawStoreId : undefined;
  if (!storeId || !STORE_ID_SHAPE.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }

  // The store must be in the caller's own org before anything else is read, so another business's store
  // id can never be told apart from one that doesn't exist
  const ownStore = await storeDocClient.send(
    new GetCommand({
      TableName: storeTableName,
      Key: { PK: `ORG#${req.auth!.orgId}`, SK: `STORE#${storeId}` },
    }),
  );
  if (!ownStore.Item) {
    res.status(404).json({ error: "Store not found" });
    return;
  }

  // A kiosk still switched on blocks the delete. Switched off kiosks are only a record, and go with the store.
  const kiosks = await queryAllPages<{ PK: string; SK: string; revokedAt?: string | null }>(storeDocClient, {
    TableName: storeTableName,
    KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :kioskPrefix)",
    ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":kioskPrefix": "KIOSK#" },
    ProjectionExpression: "PK, SK, revokedAt",
  });
  if (kiosks.some((kiosk) => !kiosk.revokedAt)) {
    res.status(409).json({ error: "This store still has a kiosk switched on. Switch it off first." });
    return;
  }

  // Clock in records are time and wage records Eebra keeps, so a store that has any stays
  const clockProbe = await storeDocClient.send(
    new QueryCommand({
      TableName: storeTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :timePrefix)",
      ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":timePrefix": "TIME#" },
      Limit: 1,
    }),
  );
  if ((clockProbe.Items?.length ?? 0) > 0) {
    res.status(409).json({ error: "This store has clock in records, which Eebra keeps as time and wage records, so it can't be deleted." });
    return;
  }

  // Anything else stored under STORE#<id> (staff, shifts, rosters) blocks the delete: probes around the
  // kiosk records and the inbox notes, which go with the store
  const probes = await Promise.all(
    [
      { condition: "PK = :storePartition AND SK < :edge", values: { ":edge": "KIOSK#" } },
      { condition: "PK = :storePartition AND SK BETWEEN :low AND :high", values: { ":low": "KIOSK#~", ":high": "NOTE#" } },
      { condition: "PK = :storePartition AND SK > :edge", values: { ":edge": "NOTE#~" } },
    ].map(({ condition, values }) =>
      storeDocClient.send(
        new QueryCommand({
          TableName: storeTableName,
          KeyConditionExpression: condition,
          ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ...values },
          Limit: 1,
        }),
      ),
    ),
  );
  if (probes.some((probe) => (probe.Items?.length ?? 0) > 0)) {
    res.status(409).json({ error: "This store still has staff, shifts or roster data. Remove that first." });
    return;
  }
  for (const kiosk of kiosks) {
    // A switched off kiosk is never switched on again, so no condition is needed
    await storeDocClient.send(new DeleteCommand({ TableName: storeTableName, Key: { PK: kiosk.PK, SK: kiosk.SK } }));
  }


  try {
    const deleted = ownStore.Item as StoreRecord;
    await saveTogether([
      {
        Delete: {
          TableName: storeTableName,
          Key: { PK: `ORG#${req.auth!.orgId}`, SK: `STORE#${storeId}` },
          ConditionExpression: "attribute_exists(PK)",
        },
      },
      // The history sits with the business, not in the store, so it outlives the store
      activityPut(req.auth!, deleted, activityOf.storeDeleted(deleted.name), new Date().toISOString()),
    ]);
    await dropStoreFromManagers(req.auth!.orgId, storeId);
    await dropStoreNotes(storeId);
    res.status(204).end();
  } catch (caught) {
    if (caught instanceof TransactionCanceledException && caught.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed") {
      res.status(404).json({ error: "Store not found" });
      return;
    }
    throw caught;
  }
});

// Inbox notes left with no clock records (a kiosk lockout) go once the store is gone. Nobody can read them then,
// so a failure here only leaves unreachable notes behind.
async function dropStoreNotes(storeId: string): Promise<void> {
  try {
    const notes = await queryAllPages<{ PK: string; SK: string }>(storeDocClient, {
      TableName: storeTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :notePrefix)",
      ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":notePrefix": "NOTE#" },
      ProjectionExpression: "PK, SK",
    });
    for (const note of notes) {
      await storeDocClient.send(new DeleteCommand({ TableName: storeTableName, Key: { PK: note.PK, SK: note.SK } }));
    }
  } catch (caught) {
    console.error("Could not remove a deleted store's inbox notes", caught instanceof Error ? caught.name : "unknown");
  }
}

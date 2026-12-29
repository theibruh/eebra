import { WEEKDAY_NAMES } from "@eebra/core/roster-week";
import { Router, type Request, type Response, type NextFunction } from "express";
import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  QueryCommand,
} from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import { unknownKey } from "../route-helpers";
import { listLiveStores, readStoreEvenRemoved } from "../live-stores";
import { activityOf } from "@eebra/core/activity";
import { activityPut, saveTogether } from "../activity-log";
import { readGatedStore, requireStoreAccess } from "../middleware/store-gate";
import { WEEKDAY_KEYS, type DayOpeningHours, type OpeningHours, type StoreRecord } from "@eebra/core/types";
import { isClockTime, minuteOfDay } from "@eebra/core/shift-math";
import {
  NO_WAGE_SETTINGS,
  hasWageSettings,
  mergeStoreWageSettings,
  readStoreWageSettingsPatch,
  storeWageSettingsOf,
  type StoreWageSettingsPatch,
} from "@eebra/core/store-wage-settings";
import { readWageTarget, type WageTarget } from "@eebra/core/wage-target";
import { mergeStorePolicies, readStorePoliciesPatch, storePoliciesOf, type SavedStorePolicies } from "@eebra/core/store-policies";
import { kioskSettingsOf, mergeKioskSettings, readKioskSettingsPatch, type SavedKioskSettings } from "@eebra/core/clock-times";
import { STORE_AREAS_CEILING, readStoreAreas, type JobArea } from "@eebra/core/job-areas";
import { storeTimeZone } from "@eebra/core/kiosk";
import { STORE_CEILING, SUPPORT_EMAIL } from "@eebra/core/constants";
import { readOffersFrom, storeNow } from "../shift-offer-store";
import { holdsAtLeast } from "../query-pages";
import { matchStores } from "../billing/billing-store";
import { stripeSettings } from "../stripe/settings";

const storeDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const storeTableName = process.env.EEBRA_TABLE_NAME!;

const NAME_CEILING = 80;
const ADDRESS_CEILING = 200;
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
  // Null takes it off
  wageTarget?: WageTarget | null;
  // Only the kiosk settings sent; merged into the saved ones
  kioskSettings?: SavedKioskSettings;
  // The whole list, new ones with their id already
  areas?: JobArea[];
}

type ParseOutcome =
  | { ok: true; fields: ParsedStoreFields }
  // changed: someone else saved something newer than this was read from, a 409
  | { ok: false; message: string; changed?: true };

export function toStoreView(record: StoreRecord) {
  return {
    storeId: record.storeId,
    name: record.name,
    address: record.address,
    weekStartDay: record.weekStartDay ?? DEFAULT_WEEK_START_DAY,
    openingHours: record.openingHours ?? null,
    ...storeWageSettingsOf(record),
    policies: storePoliciesOf(record),
    wageTarget: record.wageTarget ?? null,
    kioskSettings: kioskSettingsOf(record),
    areas: record.areas ?? [],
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

const STORE_FIELDS = [
  "name", "address", "weekStartDay", "openingHours", "policies", "kioskSettings", "areas", "areaIdsSeen", "wageTarget",
  "awardCode", "jurisdiction", "holidayRegion", "spanException", "inBrokenHill", "hospitalityBusiness",
];

function readStoreFields(rawBody: unknown, saved: Pick<StoreRecord, "areas"> | null): ParseOutcome {
  if (typeof rawBody !== "object" || rawBody === null) {
    return { ok: false, message: "Request body must be a JSON object" };
  }
  const body = rawBody as Record<string, unknown>;
  const extra = unknownKey(body, STORE_FIELDS);
  if (extra !== null) return { ok: false, message: `Unknown field: ${extra}` };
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

  if ("wageTarget" in body) {
    const targetReading = readWageTarget(body.wageTarget);
    if (!targetReading.ok) return targetReading;
    fields.wageTarget = targetReading.target;
  }

  if ("kioskSettings" in body) {
    const kioskReading = readKioskSettingsPatch(body.kioskSettings);
    if (!kioskReading.ok) {
      return kioskReading;
    }
    fields.kioskSettings = kioskReading.patch;
  }

  // The areas on the list the person was looking at. Someone else's newer area would vanish from an older list otherwise,
  // and everyone's link to it with it.
  if (("areas" in body && saved) || "areaIdsSeen" in body) {
    const seen = body.areaIdsSeen;
    if (!saved || !("areas" in body) || !Array.isArray(seen) || seen.length > STORE_AREAS_CEILING || seen.some((id) => typeof id !== "string")) {
      return { ok: false, message: "Send areaIdsSeen, the ids of the areas as they were loaded, with areas" };
    }
    if (seen.length !== (saved.areas ?? []).length || !(saved.areas ?? []).every((area) => seen.includes(area.areaId))) {
      return { ok: false, changed: true, message: "Someone changed this store's areas a moment ago. Reload the page and try again" };
    }
  }

  if ("areas" in body) {
    const areasReading = readStoreAreas(body.areas, saved?.areas ?? [], ulid);
    if (!areasReading.ok) {
      return areasReading;
    }
    fields.areas = areasReading.areas;
  }

  return { ok: true, fields };
}

export function ownersOnly(req: Request, res: Response, next: NextFunction): void {
  if (req.auth?.role !== "owner") {
    res.status(403).json({ error: "Only owners can manage stores" });
    return;
  }
  next();
}

export const storesRouter = Router();

// Owners see every store in the org, managers only the stores the owner gave them, view only. A removed store
// is left out; routes/removed-stores.ts lists those and handles removing, restoring and deleting for good.
storesRouter.get("/", async (req, res) => {
  const caller = req.auth!;
  if (caller.role !== "owner" && caller.role !== "manager") {
    res.status(403).json({ error: "Only owners and managers can view stores" });
    return;
  }
  const records = await listLiveStores(caller.orgId);
  const visible = caller.role === "owner" ? records : records.filter((record) => caller.storeIds.includes(record.storeId));
  res.json({ stores: visible.map(toStoreView) });
});

storesRouter.post("/", ownersOnly, async (req, res) => {
  const outcome = readStoreFields(req.body, null);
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
  if (await holdsAtLeast(storeDocClient, storeTableName, `ORG#${orgId}`, "STORE#", STORE_CEILING)) {
    res.status(409).json({ error: `A business can have up to ${STORE_CEILING} stores. To add more, contact Eebra support at ${SUPPORT_EMAIL}` });
    return;
  }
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
  if (outcome.fields.wageTarget) {
    freshRecord.wageTarget = outcome.fields.wageTarget;
  }
  if (outcome.fields.kioskSettings) {
    freshRecord.kioskSettings = mergeKioskSettings({}, outcome.fields.kioskSettings);
  }

  if (outcome.fields.areas && outcome.fields.areas.length > 0) {
    freshRecord.areas = outcome.fields.areas;
  }

  await saveTogether([
    { Put: { TableName: storeTableName, Item: freshRecord, ConditionExpression: "attribute_not_exists(PK)" } },
    activityPut(req.auth!, freshRecord, activityOf.storeAdded(freshRecord.name), stamp),
  ]);
  // One more store on the plan, when there is one
  await matchStores(stripeSettings(), orgId);
  res.status(201).json(toStoreView(freshRecord));
});

storesRouter.patch("/:storeId", ownersOnly, requireStoreAccess, async (req, res) => {
  // The wage fields depend on each other (a region belongs to a state, a store
  // type to the Retail award), so they are checked against the saved store
  const current = readGatedStore(res);
  const storeId = current.storeId;

  const outcome = readStoreFields(req.body, current);
  if (!outcome.ok) {
    res.status(outcome.changed ? 409 : 400).json({ error: outcome.message });
    return;
  }
  const { name, address, weekStartDay, openingHours, wage, policies, kioskSettings, areas, wageTarget } = outcome.fields;
  const wageSent = hasWageSettings(wage);
  if (
    name === undefined &&
    address === undefined &&
    weekStartDay === undefined &&
    openingHours === undefined &&
    policies === undefined &&
    kioskSettings === undefined &&
    areas === undefined &&
    wageTarget === undefined &&
    !wageSent
  ) {
    res.status(400).json({ error: "Nothing to update" });
    return;
  }

  const storeKey = { PK: `ORG#${req.auth!.orgId}`, SK: `STORE#${storeId}` };

  // Saved rosters are keyed by their week start date, so the week start day is fixed once any exist.
  // A shift left open belongs to a week too. The edit form always sends the field, so only a real change is refused.
  if (weekStartDay !== undefined && weekStartDay !== (current.weekStartDay ?? DEFAULT_WEEK_START_DAY)) {
    if ((await readOffersFrom(storeId, storeNow(current).date)).some((offer) => offer.status === "open")) {
      res.status(409).json({ error: "This store has open shifts waiting for someone. Close them before changing its week start day" });
      return;
    }
    const rosterProbe = await storeDocClient.send(
      new QueryCommand({
        TableName: storeTableName,
        KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :rosterPrefix)",
        ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":rosterPrefix": "ROSTER#" },
        Limit: 1,
      }),
    );
    if ((rosterProbe.Items?.length ?? 0) > 0) {
      res.status(409).json({ error: "This store already has rosters, so its week start day can't change" });
      return;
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
    setClauses.push("policies = :storePolicies");
    const mergedPolicies = mergeStorePolicies(current, policies);
    sent.policies = storePoliciesOf({ policies: mergedPolicies });
    valueMap[":storePolicies"] = mergedPolicies;
    valueMap[":readVersion"] = current.updatedAt;
    lockedOnVersion = true;
  }

  // The kiosk settings are merged the same way. Records already clocked keep the settings they started with.
  if (kioskSettings !== undefined) {
    setClauses.push("kioskSettings = :kioskSettings");
    const mergedKiosk = mergeKioskSettings(current, kioskSettings);
    sent.kioskSettings = kioskSettingsOf({ kioskSettings: mergedKiosk });
    valueMap[":kioskSettings"] = mergedKiosk;
    valueMap[":readVersion"] = current.updatedAt;
    lockedOnVersion = true;
  }

  // The list was read against the saved one, so an area added meanwhile must not be lost
  if (areas !== undefined) {
    setClauses.push("areas = :storeAreas");
    sent.areas = areas;
    valueMap[":storeAreas"] = areas;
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
  if (wageTarget !== undefined) {
    sent.wageTarget = wageTarget;
    if (wageTarget === null) removeClauses.push("wageTarget");
    else {
      setClauses.push("wageTarget = :wageTarget");
      valueMap[":wageTarget"] = wageTarget;
    }
  }
  const removePart = removeClauses.length > 0 ? ` REMOVE ${removeClauses.join(", ")}` : "";

  const event = activityOf.storeEdited(
    {
      ...current,
      ...storeWageSettingsOf(current),
      weekStartDay: current.weekStartDay ?? DEFAULT_WEEK_START_DAY,
      openingHours: current.openingHours ?? null,
      policies: storePoliciesOf(current),
      kioskSettings: kioskSettingsOf(current),
      areas: current.areas ?? [],
      wageTarget: current.wageTarget ?? null,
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
          // Nothing is saved on a store deleted or removed since it was read
          ConditionExpression: `attribute_exists(PK) AND attribute_not_exists(removedAt)${lockedOnVersion ? " AND updatedAt = :readVersion" : ""}`,
        },
      },
      ...(event ? [activityPut(req.auth!, current, event, editStamp)] : []),
    ]);
    const saved = await readStoreEvenRemoved(req.auth!.orgId, storeId);
    if (!saved) {
      res.status(404).json({ error: "Store not found" });
      return;
    }
    res.json(toStoreView(saved));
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

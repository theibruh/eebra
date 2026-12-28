import { ConditionalCheckFailedException, DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { XERO_CONNECTIONS_CEILING, type XeroLists, type XeroMatch } from "@eebra/core/xero-timesheets";
import { saveTogether, type TransactItem } from "../activity-log";
import { seal, sha256, unseal, xeroSettings, type XeroSettings } from "./settings";
import { XeroError, endConnection, readBusinesses, tokensFromRefresh, type XeroBusiness, type XeroTokens } from "./xero-client";

// A store's connection to Xero, in the store partition: XERO#CONNECTION (the sign in, locked), XERO#STATE (a connect under
// way), XERO#LISTS (names, ids and pay types read from Xero) and XERO#MATCH (which is which). Xero's free plan allows five
// connected businesses across all of Eebra, so XERO#APP / BUSINESSES holds which stores use which, and is moved in the same
// transaction as a connection.

const xeroDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const xeroTableName = process.env.EEBRA_TABLE_NAME!;

const REFRESH_EARLY_MS = 60_000;
const REFRESH_CLAIM_MS = 15_000;
const STATE_MINUTES = 10;

export interface XeroConnectionRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  // choosing: signed in, and more than one Xero business to pick from. reconnect: Xero no longer accepts the sign in.
  status: "choosing" | "connected" | "reconnect";
  business: XeroBusiness | null;
  choices: XeroBusiness[];
  // Both tokens, locked (settings.ts)
  sealed: string;
  accessUntil: number;
  // Someone is swapping the tokens for new ones until then
  refreshingUntil: number;
  // Xero asked for quiet until then
  busyUntil: number;
  busyDay: boolean;
  managersMaySend: boolean;
  connectedAt: string;
  connectedByEmail: string;
  version: number;
}

const keyOf = (storeId: string, part: string) => ({ PK: `STORE#${storeId}`, SK: `XERO#${part}` });
const APP_KEY = { PK: "XERO#APP", SK: "BUSINESSES" };

async function readItem<Item>(key: { PK: string; SK: string }): Promise<Item | undefined> {
  return (await xeroDocClient.send(new GetCommand({ TableName: xeroTableName, Key: key, ConsistentRead: true }))).Item as Item | undefined;
}

export async function readConnection(storeId: string, orgId: string): Promise<XeroConnectionRecord | undefined> {
  const found = await readItem<XeroConnectionRecord>(keyOf(storeId, "CONNECTION"));
  return found?.orgId === orgId ? found : undefined;
}

export function connectionPut(record: XeroConnectionRecord, seen: number | null): TransactItem {
  return {
    Put: {
      TableName: xeroTableName,
      Item: { ...record, version: (seen ?? 0) + 1 },
      ...(seen === null
        ? { ConditionExpression: "attribute_not_exists(PK)" }
        : { ConditionExpression: "#version = :seen", ExpressionAttributeNames: { "#version": "version" }, ExpressionAttributeValues: { ":seen": seen } }),
    },
  };
}

export function newConnection(settings: XeroSettings, store: { storeId: string; orgId: string }, tokens: XeroTokens, byEmail: string): XeroConnectionRecord {
  return {
    ...keyOf(store.storeId, "CONNECTION"),
    orgId: store.orgId,
    storeId: store.storeId,
    status: "choosing",
    business: null,
    choices: [],
    ...lockedTokens(settings, store.storeId, tokens),
    refreshingUntil: 0,
    busyUntil: 0,
    busyDay: false,
    managersMaySend: false,
    connectedAt: new Date().toISOString(),
    connectedByEmail: byEmail,
    version: 0,
  };
}

function lockedTokens(settings: XeroSettings, storeId: string, tokens: XeroTokens) {
  return { sealed: seal(settings, storeId, JSON.stringify([tokens.access, tokens.refresh])), accessUntil: tokens.accessUntil };
}

function openTokens(settings: XeroSettings, record: XeroConnectionRecord): { access: string; refresh: string } | null {
  const plain = unseal(settings, record.storeId, record.sealed);
  if (plain === null) return null;
  const [access, refresh] = JSON.parse(plain) as [string, string];
  return { access, refresh };
}

// ---------------------------------------------------------------- the connect under way

interface StateRecord {
  orgId: string;
  userId: string;
  stateHash: string;
  sealedVerifier: string;
  expiresAt: number;
}

export async function saveConnectState(settings: XeroSettings, store: { storeId: string; orgId: string }, userId: string, state: string, verifier: string): Promise<void> {
  const item: StateRecord & { PK: string; SK: string } = {
    ...keyOf(store.storeId, "STATE"),
    orgId: store.orgId,
    userId,
    stateHash: sha256(state),
    sealedVerifier: seal(settings, store.storeId, verifier),
    expiresAt: Date.now() + STATE_MINUTES * 60_000,
  };
  await xeroDocClient.send(new PutCommand({ TableName: xeroTableName, Item: item }));
}

// The verifier for a connect this same person started here, once. Null for anything else.
export async function takeConnectState(settings: XeroSettings, store: { storeId: string; orgId: string }, userId: string, state: string): Promise<string | null> {
  const saved = await readItem<StateRecord>(keyOf(store.storeId, "STATE"));
  if (!saved || saved.orgId !== store.orgId || saved.userId !== userId || saved.stateHash !== sha256(state) || saved.expiresAt < Date.now()) return null;
  try {
    await xeroDocClient.send(new DeleteCommand({ TableName: xeroTableName, Key: keyOf(store.storeId, "STATE"), ConditionExpression: "stateHash = :hash", ExpressionAttributeValues: { ":hash": saved.stateHash } }));
  } catch (caught) {
    if (caught instanceof ConditionalCheckFailedException) return null;
    throw caught;
  }
  return unseal(settings, store.storeId, saved.sealedVerifier);
}

// ---------------------------------------------------------------- how many businesses

interface BusinessesRecord {
  // Xero business id to the stores that use it
  businesses: Record<string, string[]>;
  version: number;
}
const readBusinessesInUse = () => readItem<BusinessesRecord>(APP_KEY);

function businessesPut(saved: BusinessesRecord | undefined, businesses: Record<string, string[]>): TransactItem {
  return {
    Put: {
      TableName: xeroTableName,
      Item: { ...APP_KEY, businesses, version: (saved?.version ?? 0) + 1 },
      ...(saved
        ? { ConditionExpression: "#version = :seen", ExpressionAttributeNames: { "#version": "version" }, ExpressionAttributeValues: { ":seen": saved.version } }
        : { ConditionExpression: "attribute_not_exists(PK)" }),
    },
  };
}

function withoutStore(businesses: Record<string, string[]>, storeId: string): Record<string, string[]> {
  return Object.fromEntries(Object.entries(businesses).map(([id, stores]) => [id, stores.filter((one) => one !== storeId)]).filter(([, stores]) => stores!.length > 0));
}

// storeIds: the stores of the business asking. With one of them connected, another can use the same Xero business without
// taking a place, so they may try. Which one they pick is only known afterwards, and connectTo has the last word.
export async function roomForAnother(storeIds: readonly string[]): Promise<boolean> {
  const inUse = Object.values((await readBusinessesInUse())?.businesses ?? {});
  return inUse.length < XERO_CONNECTIONS_CEILING || inUse.some((stores) => stores.some((storeId) => storeIds.includes(storeId)));
}

// Saves a connection to one business together with its place among the five. "full" when there is none.
export async function connectTo(record: XeroConnectionRecord, seen: number | null, business: XeroBusiness, activity: TransactItem): Promise<"connected" | "full" | "changed"> {
  // The list is shared by every customer, so two of them connecting in the same second only means looking again
  for (let look = 0; ; look += 1) {
    const outcome = await tryConnect(record, seen, business, activity);
    if (outcome !== "busy") return outcome;
    if (look === 5) return "changed";
    await wait(50 + Math.random() * 150);
  }
}

async function tryConnect(record: XeroConnectionRecord, seen: number | null, business: XeroBusiness, activity: TransactItem): Promise<"connected" | "full" | "changed" | "busy"> {
  const saved = await readBusinessesInUse();
  const others = withoutStore(saved?.businesses ?? {}, record.storeId);
  const inUse = Object.keys(others).length;
  if (!others[business.tenantId] && inUse >= XERO_CONNECTIONS_CEILING) {
    // For the log only, so whoever runs Eebra sees it: no names, no ids
    console.warn(`Xero: a business was refused, all ${XERO_CONNECTIONS_CEILING} free connections are in use. Choose the paid plan to allow more.`);
    return "full";
  }
  const businesses = { ...others, [business.tenantId]: [...(others[business.tenantId] ?? []), record.storeId] };
  try {
    await saveTogether([connectionPut({ ...record, status: "connected", business, choices: [], connectedAt: new Date().toISOString() }, seen), businessesPut(saved, businesses), activity]);
  } catch (caught) {
    if (!(caught instanceof TransactionCanceledException)) throw caught;
    const connectionMoved = caught.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed";
    return connectionMoved ? "changed" : "busy";
  }
  if (Object.keys(businesses).length === XERO_CONNECTIONS_CEILING) console.warn(`Xero: ${XERO_CONNECTIONS_CEILING} of ${XERO_CONNECTIONS_CEILING} free connections are now in use. The next business will be refused.`);
  return "connected";
}

// Xero counts every business picked in its sign in as one of the five, also ones nobody here ended up using. Best effort.
export async function endUnused(settings: XeroSettings, record: XeroConnectionRecord, businesses: readonly XeroBusiness[]): Promise<void> {
  const inUse = (await readBusinessesInUse())?.businesses ?? {};
  const tokens = openTokens(settings, record);
  for (const business of businesses.slice(0, 10)) {
    if (!tokens || inUse[business.tenantId]) continue;
    try {
      await endConnection(tokens.access, business.connectionId);
    } catch (caught) {
      if (!(caught instanceof XeroError)) throw caught;
      return;
    }
  }
}

// Ends the connection: at Xero first, when no other store of ours uses that business, then here. What was matched and
// sent stays. force: forget it here even if Xero can't be reached, for a store that is being deleted. The answer says
// whether Xero may still list Eebra as connected, which only the owner can end when the sign in no longer works.
export async function disconnect(settings: XeroSettings | null, record: XeroConnectionRecord, activity: TransactItem | null, force = false): Promise<{ endInXero: boolean }> {
  const saved = await readBusinessesInUse();
  let endInXero = false;
  // Still picking: every business ticked in Xero's sign in is connected there already
  const ending = (record.business ? [record.business] : record.choices).filter(({ tenantId }) => !(saved?.businesses[tenantId] ?? []).some((storeId) => storeId !== record.storeId));
  if (settings && ending.length > 0) {
    try {
      const { access } = await openDoor(settings, record);
      for (const business of ending.slice(0, 10)) await endConnection(access, business.connectionId);
    } catch (caught) {
      if (!(caught instanceof XeroError)) throw caught;
      // The sign in no longer works: most often Eebra was disconnected inside Xero. It can also have run out, and then
      // Xero goes on counting it as one of the five until the owner ends it there.
      endInXero = caught.trouble.kind === "access" || caught.trouble.kind === "noPayroll";
      if (!endInXero && !force) throw caught;
      console.warn("Xero: a connection was forgotten here and may still be open in Xero");
    }
  }
  const left = withoutStore(saved?.businesses ?? {}, record.storeId);
  await saveTogether([
    { Delete: { TableName: xeroTableName, Key: keyOf(record.storeId, "CONNECTION") } },
    { Delete: { TableName: xeroTableName, Key: keyOf(record.storeId, "LISTS") } },
    ...(saved ? [businessesPut(saved, left)] : []),
    ...(activity ? [activity] : []),
  ]);
  return { endInXero };
}

// ---------------------------------------------------------------- a working sign in

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function markReconnect(record: XeroConnectionRecord): Promise<void> {
  try {
    await xeroDocClient.send(
      new UpdateCommand({
        TableName: xeroTableName,
        Key: { PK: record.PK, SK: record.SK },
        UpdateExpression: "SET #status = :reconnect, refreshingUntil = :none, #version = #version + :one",
        ConditionExpression: "sealed = :sealed",
        ExpressionAttributeNames: { "#status": "status", "#version": "version" },
        ExpressionAttributeValues: { ":reconnect": "reconnect", ":none": 0, ":one": 1, ":sealed": record.sealed },
      }),
    );
  } catch (caught) {
    if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
  }
}

// An access token that works, swapped for a new one when it is about to run out. A refresh token works once, so only one
// request at a time may use it, and the others wait for what it saves. refused: Xero just turned this one down.
export async function openDoor(settings: XeroSettings, start: XeroConnectionRecord, refused?: string): Promise<{ access: string; record: XeroConnectionRecord }> {
  let record = start;
  for (let look = 0; look < 12; look += 1) {
    if (record.status === "reconnect") throw new XeroError({ kind: "access" });
    const tokens = openTokens(settings, record);
    if (!tokens) {
      // Locked with another key, so nobody can open it again
      await markReconnect(record);
      throw new XeroError({ kind: "access" });
    }
    if (record.accessUntil > Date.now() + REFRESH_EARLY_MS && tokens.access !== refused) return { access: tokens.access, record };
    if (record.refreshingUntil <= Date.now()) {
      const claimed = await claimRefresh(record);
      if (claimed) return swapTokens(settings, claimed, tokens.refresh);
    }
    await wait(400);
    const fresh = await readConnection(record.storeId, record.orgId);
    if (!fresh) throw new XeroError({ kind: "access" });
    record = fresh;
  }
  throw new XeroError({ kind: "noAnswer" });
}

async function claimRefresh(record: XeroConnectionRecord): Promise<XeroConnectionRecord | null> {
  const refreshingUntil = Date.now() + REFRESH_CLAIM_MS;
  try {
    await xeroDocClient.send(
      new UpdateCommand({
        TableName: xeroTableName,
        Key: { PK: record.PK, SK: record.SK },
        UpdateExpression: "SET refreshingUntil = :until, #version = #version + :one",
        ConditionExpression: "sealed = :sealed AND refreshingUntil = :seen",
        ExpressionAttributeNames: { "#version": "version" },
        ExpressionAttributeValues: { ":until": refreshingUntil, ":one": 1, ":sealed": record.sealed, ":seen": record.refreshingUntil },
      }),
    );
    return { ...record, refreshingUntil, version: record.version + 1 };
  } catch (caught) {
    if (caught instanceof ConditionalCheckFailedException) return null;
    throw caught;
  }
}

async function swapTokens(settings: XeroSettings, record: XeroConnectionRecord, refresh: string): Promise<{ access: string; record: XeroConnectionRecord }> {
  let tokens: XeroTokens;
  try {
    tokens = await tokensFromRefresh(settings, refresh);
  } catch (caught) {
    if (caught instanceof XeroError && caught.trouble.kind !== "noAnswer" && caught.trouble.kind !== "busy") {
      await markReconnect(record);
      throw new XeroError({ kind: "access" });
    }
    throw caught;
  }
  const locked = lockedTokens(settings, record.storeId, tokens);
  // Whatever else changed on the item meanwhile (a setting, a pause) is kept
  await xeroDocClient.send(
    new UpdateCommand({
      TableName: xeroTableName,
      Key: { PK: record.PK, SK: record.SK },
      UpdateExpression: "SET sealed = :sealed, accessUntil = :until, refreshingUntil = :none, #version = #version + :one",
      ConditionExpression: "sealed = :old",
      ExpressionAttributeNames: { "#version": "version" },
      ExpressionAttributeValues: { ":sealed": locked.sealed, ":until": locked.accessUntil, ":none": 0, ":one": 1, ":old": record.sealed },
    }),
  );
  return { access: tokens.access, record: { ...record, ...locked, refreshingUntil: 0, version: record.version + 1 } };
}

// Does something with a working sign in. A token Xero turns down early is swapped once, and after a second no the store has
// to connect again. The session keeps the newest tokens for the next call. A pause Xero asks for is saved, so nobody else in the store asks before it is over.
export async function throughTheDoor<Result>(settings: XeroSettings, session: { record: XeroConnectionRecord }, work: (door: { access: string; tenantId: string }) => Promise<Result>): Promise<Result> {
  const { record } = session;
  if (record.status !== "connected" || !record.business) throw new XeroError({ kind: "access" });
  if (record.busyUntil > Date.now()) throw new XeroError({ kind: "busy", seconds: Math.ceil((record.busyUntil - Date.now()) / 1000), day: record.busyDay });
  const { tenantId } = record.business;
  const first = await openDoor(settings, record);
  session.record = first.record;
  try {
    try {
      return await work({ access: first.access, tenantId });
    } catch (caught) {
      if (caught instanceof XeroError && caught.trouble.kind === "noPayroll") {
        // Xero says this both for a login that may not see payroll and for a business that disconnected Eebra
        if ((await readBusinesses(first.access)).some((one) => one.tenantId === tenantId)) throw caught;
        await markReconnect(first.record);
        throw new XeroError({ kind: "access" });
      }
      if (!(caught instanceof XeroError) || caught.trouble.kind !== "access") throw caught;
      const second = await openDoor(settings, first.record, first.access);
      session.record = second.record;
      try {
        return await work({ access: second.access, tenantId });
      } catch (again) {
        if (again instanceof XeroError && again.trouble.kind === "access") await markReconnect(second.record);
        throw again;
      }
    }
  } catch (caught) {
    if (caught instanceof XeroError && caught.trouble.kind === "busy") await savePause(record, caught.trouble);
    throw caught;
  }
}

async function savePause(record: XeroConnectionRecord, pause: { seconds: number; day: boolean }): Promise<void> {
  try {
    await xeroDocClient.send(
      new UpdateCommand({
        TableName: xeroTableName,
        Key: { PK: record.PK, SK: record.SK },
        UpdateExpression: "SET busyUntil = :until, busyDay = :day",
        ConditionExpression: "attribute_exists(PK)",
        ExpressionAttributeValues: { ":until": Date.now() + pause.seconds * 1000, ":day": pause.day },
      }),
    );
  } catch (caught) {
    if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
  }
}

// ---------------------------------------------------------------- lists and matches

export interface XeroListsRecord extends XeroLists {
  tenantId: string;
  readAt: string;
}
export async function readSavedLists(storeId: string, tenantId: string): Promise<XeroListsRecord | null> {
  const saved = await readItem<XeroListsRecord>(keyOf(storeId, "LISTS"));
  return saved?.tenantId === tenantId ? saved : null;
}
export async function saveLists(store: { storeId: string; orgId: string }, tenantId: string, lists: XeroLists): Promise<XeroListsRecord> {
  const record: XeroListsRecord = { tenantId, readAt: new Date().toISOString(), people: lists.people, payItems: lists.payItems, calendars: lists.calendars };
  await xeroDocClient.send(new PutCommand({ TableName: xeroTableName, Item: { ...keyOf(store.storeId, "LISTS"), orgId: store.orgId, storeId: store.storeId, ...record } }));
  return record;
}

export interface XeroMatchRecord extends XeroMatch {
  updatedAt: string;
}
export const readSavedMatch = (storeId: string) => readItem<XeroMatchRecord>(keyOf(storeId, "MATCH"));
export function matchPut(store: { storeId: string; orgId: string }, match: XeroMatch, updatedAt: string, expectUpdatedAt: string | null, byEmail: string): TransactItem {
  return {
    Put: {
      TableName: xeroTableName,
      Item: { ...keyOf(store.storeId, "MATCH"), orgId: store.orgId, storeId: store.storeId, ...match, updatedAt, updatedByEmail: byEmail },
      ...(expectUpdatedAt === null ? { ConditionExpression: "attribute_not_exists(PK)" } : { ConditionExpression: "updatedAt = :expected", ExpressionAttributeValues: { ":expected": expectUpdatedAt } }),
    },
  };
}

// For removing and deleting a store: its connection ends with it
export async function dropConnection(store: { storeId: string; orgId: string }, force: boolean): Promise<void> {
  const record = await readConnection(store.storeId, store.orgId);
  if (record) await disconnect(xeroSettings(), record, null, force);
}

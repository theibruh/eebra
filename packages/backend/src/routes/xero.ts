import { Router, type NextFunction, type Request, type Response } from "express";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { activityOf } from "@eebra/core/activity";
import { localMomentIn, storeTimeZone } from "@eebra/core/kiosk";
import { isCalendarDate } from "@eebra/core/roster-week";
import type { StoreRecord } from "@eebra/core/types";
import { EMPTY_XERO_MATCH, NOT_IN_XERO, XERO_ID_PATTERN, readXeroMatch, xeroPeriodOf, type XeroMatch, type XeroPeriod } from "@eebra/core/xero-timesheets";
import { activityPut, saveTogether } from "../activity-log";
import { listStoresEvenRemoved } from "../live-stores";
import { readGatedStore, requireStoreAccess } from "../middleware/store-gate";
import { readBody } from "../route-helpers";
import { secretText, sha256, xeroSettings, type XeroSettings } from "../xero/settings";
import { XeroError, finishBy, loginAddress, readBusinesses, readLists, tokensFromCode, type XeroTrouble } from "../xero/xero-client";
import {
  connectTo,
  connectionPut,
  disconnect,
  endUnused,
  matchPut,
  newConnection,
  readConnection,
  readSavedLists,
  readSavedMatch,
  roomForAnother,
  saveConnectState,
  saveLists,
  takeConnectState,
  throughTheDoor,
  type XeroConnectionRecord,
  type XeroListsRecord,
} from "../xero/xero-connection";
import { readStaffNames } from "../worked-hours";
import { checkPeriod, peopleOf, readPeriod, sendNext, stillWaiting, type PeriodState } from "../xero/xero-send";

// Sends a store's worked hours to Xero as draft timesheets. Store scoped, under /stores/:storeId/xero. The owner connects,
// disconnects and decides whether managers may send. Switched off (404, and GET says so) until Xero's keys are set.
export const xeroRouter = Router({ mergeParams: true });
xeroRouter.use(requireStoreAccess);

const FULL_MESSAGE = "Eebra can't connect another Xero business right now. Contact Eebra support and we'll make room";
const CHANGED_MESSAGE = "Something about the Xero connection just changed. Reload the page and try again";
const NOT_CONNECTED_MESSAGE = "This store isn't connected to Xero";
const LISTS_EVERY_MS = 10_000;
// Eebra itself gets 20 seconds for one request, and needs a moment at the end to save how it went
const ANSWER_WITHIN_MS = 17_000;
const NO_PAYROLL_MESSAGE = "The Xero login that connected can't see payroll. In Xero, give that person payroll admin access, then try again";

const settingsOf = (res: Response) => res.locals.xero as XeroSettings;
const isOwner = (req: Request) => req.auth!.role === "owner";
const maySend = (req: Request, connection: XeroConnectionRecord | undefined) => isOwner(req) || connection?.managersMaySend === true;

function ownerOnly(req: Request, res: Response, next: NextFunction): void {
  if (isOwner(req)) next();
  else res.status(403).json({ error: "Only the owner can do this" });
}

// Xero's troubles in words a manager can use. Always a 409: a 502 or 503 reads as Eebra itself being down.
function answerTrouble(res: Response, trouble: XeroTrouble): void {
  if (trouble.kind === "busy") {
    res.status(409).json({ error: busyWords(trouble), xero: "busy", waitSeconds: trouble.seconds, day: trouble.day });
  } else if (trouble.kind === "access") {
    res.status(409).json({ error: "Xero no longer lets Eebra in. The owner needs to connect Xero again", xero: "reconnect" });
  } else if (trouble.kind === "noPayroll") {
    res.status(409).json({ error: NO_PAYROLL_MESSAGE, xero: "noPayroll" });
  } else if (trouble.kind === "refused") {
    res.status(409).json({ error: trouble.words ? `Xero said: ${trouble.words}` : "Xero said no without saying why", xero: "refused" });
  } else {
    res.status(409).json({ error: "Xero didn't answer. Nothing was changed. Try again in a minute", xero: "noAnswer" });
  }
}
const busyWords = (trouble: { day: boolean }) =>
  trouble.day ? "Xero has taken all the requests it allows for this business today. The rest can go tomorrow" : "Xero asked Eebra to slow down. It carries on by itself in a moment";

// Runs a route, and turns a trouble with Xero into its answer
const withXero = (work: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try {
    await finishBy(Date.now() + ANSWER_WITHIN_MS, () => work(req, res));
  } catch (caught) {
    if (!(caught instanceof XeroError)) throw caught;
    answerTrouble(res, caught.trouble);
  }
};

const roomFor = async (store: StoreRecord) => roomForAnother((await listStoresEvenRemoved(store.orgId)).map((one) => one.storeId));

async function stateFor(req: Request, res: Response) {
  const store = readGatedStore(res);
  const connection = await readConnection(store.storeId, store.orgId);
  const may = maySend(req, connection);
  const base = { available: true as const, isOwner: isOwner(req), maySend: may };
  if (!connection) return { ...base, status: "none" as const, hasRoom: isOwner(req) ? await roomFor(store) : null };
  const { business, status } = connection;
  const view = {
    ...base,
    status,
    businessName: business?.name ?? null,
    connectedAt: connection.connectedAt,
    connectedByEmail: isOwner(req) ? connection.connectedByEmail : null,
    managersMaySend: connection.managersMaySend,
    choices: isOwner(req) && status === "choosing" ? connection.choices.map(({ tenantId, name }) => ({ tenantId, name })) : [],
  };
  if (!may || !business) return { ...view, lists: null, match: EMPTY_XERO_MATCH, matchUpdatedAt: null };
  const [lists, match] = await Promise.all([readSavedLists(store.storeId, business.tenantId), readSavedMatch(store.storeId)]);
  return { ...view, lists: lists && listsView(lists), match: match ? { payItems: match.payItems, people: match.people } : EMPTY_XERO_MATCH, matchUpdatedAt: match?.updatedAt ?? null };
}
const listsView = ({ readAt, people, payItems, calendars }: XeroListsRecord) => ({ readAt, people, payItems, calendars });

xeroRouter.get("/", async (req, res) => {
  if (!xeroSettings()) {
    res.json({ available: false });
    return;
  }
  res.json(await stateFor(req, res));
});

xeroRouter.use((_req, res, next) => {
  const settings = xeroSettings();
  if (!settings) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.locals.xero = settings;
  next();
});

// ---------------------------------------------------------------- connecting, owner only

// Gives the address of Xero's own sign in page. The state and verifier tie the way back to this owner and this store.
xeroRouter.post("/connect", ownerOnly, async (req, res) => {
  if (!readBody(req, res, [])) return;
  const store = readGatedStore(res);
  const settings = settingsOf(res);
  const connection = await readConnection(store.storeId, store.orgId);
  if (connection?.status === "connected") {
    res.status(409).json({ error: "This store is already connected to Xero. Disconnect it first to use another one" });
    return;
  }
  if (!connection?.business && !(await roomFor(store))) {
    res.status(409).json({ error: FULL_MESSAGE });
    return;
  }
  const state = `${store.storeId}.${secretText()}`;
  const verifier = secretText();
  await saveConnectState(settings, store, req.auth!.userId, state, verifier);
  res.json({ url: loginAddress(settings, state, sha256(verifier)) });
});

// Back from Xero with a code. One business: connected. More: the owner picks.
xeroRouter.post(
  "/finish",
  ownerOnly,
  withXero(async (req, res) => {
    const body = readBody(req, res, ["code", "state"]);
    if (!body) return;
    const { code, state } = body;
    if (typeof code !== "string" || code === "" || code.length > 500 || typeof state !== "string" || state.length > 200) {
      res.status(400).json({ error: "Send the code and state Xero gave" });
      return;
    }
    const store = readGatedStore(res);
    const settings = settingsOf(res);
    const verifier = await takeConnectState(settings, store, req.auth!.userId, state);
    if (verifier === null) {
      res.status(409).json({ error: "This sign in to Xero was used already or took too long. Press Connect Xero again" });
      return;
    }
    let tokens;
    try {
      tokens = await tokensFromCode(settings, code, verifier);
    } catch (caught) {
      // Nothing is connected yet, so there is nothing to connect again
      if (caught instanceof XeroError && caught.trouble.kind !== "noAnswer" && caught.trouble.kind !== "busy") {
        res.status(409).json({ error: "Xero didn't accept the sign in. Press Connect Xero to try again" });
        return;
      }
      throw caught;
    }
    const businesses = await readBusinesses(tokens.access);
    if (businesses.length === 0) {
      res.status(409).json({ error: "No Xero business was picked. Press Connect Xero and choose one" });
      return;
    }
    const old = await readConnection(store.storeId, store.orgId);
    const fresh = { ...newConnection(settings, store, tokens, req.auth!.email), managersMaySend: old?.managersMaySend ?? false };
    if (businesses.length === 1) {
      await finishWith(req, res, fresh, old?.version ?? null, businesses[0]!.tenantId, businesses);
      return;
    }
    try {
      await saveTogether([connectionPut({ ...fresh, choices: businesses.slice(0, 50), business: null }, old?.version ?? null)]);
    } catch (caught) {
      if (!(caught instanceof TransactionCanceledException)) throw caught;
      res.status(409).json({ error: CHANGED_MESSAGE });
      return;
    }
    res.json(await stateFor(req, res));
  }),
);

xeroRouter.post(
  "/choose",
  ownerOnly,
  withXero(async (req, res) => {
    const body = readBody(req, res, ["tenantId"]);
    if (!body) return;
    const store = readGatedStore(res);
    const connection = await readConnection(store.storeId, store.orgId);
    if (connection?.status !== "choosing" || !connection.choices.some((one) => one.tenantId === body.tenantId)) {
      res.status(400).json({ error: "Pick one of the Xero businesses in the list" });
      return;
    }
    await finishWith(req, res, connection, connection.version, body.tenantId as string, connection.choices);
  }),
);

async function finishWith(req: Request, res: Response, record: XeroConnectionRecord, seen: number | null, tenantId: string, businesses: XeroConnectionRecord["choices"]): Promise<void> {
  const store = readGatedStore(res);
  const business = businesses.find((one) => one.tenantId === tenantId)!;
  const outcome = await connectTo(record, seen, business, activityPut(req.auth!, store, activityOf.xeroConnected(business.name), new Date().toISOString()));
  await endUnused(settingsOf(res), record, businesses);
  if (outcome !== "connected") {
    res.status(409).json({ error: outcome === "full" ? FULL_MESSAGE : CHANGED_MESSAGE });
    return;
  }
  res.json(await stateFor(req, res));
}

xeroRouter.post(
  "/disconnect",
  ownerOnly,
  withXero(async (req, res) => {
    if (!readBody(req, res, [])) return;
    const store = readGatedStore(res);
    const connection = await readConnection(store.storeId, store.orgId);
    // Pressed twice: already done
    const done = connection && (await disconnect(settingsOf(res), connection, activityPut(req.auth!, store, activityOf.xeroDisconnected(connection.business?.name ?? "that was being picked"), new Date().toISOString())));
    res.json({ ...(await stateFor(req, res)), ...(done?.endInXero ? { endInXero: true } : {}) });
  }),
);

xeroRouter.patch("/settings", ownerOnly, async (req, res) => {
  const body = readBody(req, res, ["managersMaySend"]);
  if (!body) return;
  if (typeof body.managersMaySend !== "boolean") {
    res.status(400).json({ error: "managersMaySend must be true or false" });
    return;
  }
  const store = readGatedStore(res);
  const connection = await readConnection(store.storeId, store.orgId);
  if (!connection) {
    res.status(409).json({ error: NOT_CONNECTED_MESSAGE });
    return;
  }
  if (connection.managersMaySend !== body.managersMaySend) {
    try {
      await saveTogether([
        connectionPut({ ...connection, managersMaySend: body.managersMaySend }, connection.version),
        activityPut(req.auth!, store, activityOf.xeroManagersMaySend(body.managersMaySend), new Date().toISOString()),
      ]);
    } catch (caught) {
      if (!(caught instanceof TransactionCanceledException)) throw caught;
      res.status(409).json({ error: CHANGED_MESSAGE });
      return;
    }
  }
  res.json(await stateFor(req, res));
});

// ---------------------------------------------------------------- matching and sending, for the owner and managers they let

// The connection, for someone who may send. Answers the request itself and gives null otherwise.
async function sendersConnection(req: Request, res: Response): Promise<(XeroConnectionRecord & { business: NonNullable<XeroConnectionRecord["business"]> }) | null> {
  const store = readGatedStore(res);
  const connection = await readConnection(store.storeId, store.orgId);
  if (!maySend(req, connection)) {
    res.status(403).json({ error: "Only the owner sends to Xero, unless they let managers do it too" });
    return null;
  }
  if (!connection?.business) {
    res.status(409).json({ error: NOT_CONNECTED_MESSAGE });
    return null;
  }
  return connection as XeroConnectionRecord & { business: NonNullable<XeroConnectionRecord["business"]> };
}

// Reads people, pay items and pay calendars from Xero again. Kept here so the page never has to ask Xero to open.
xeroRouter.post(
  "/lists",
  withXero(async (req, res) => {
    if (!readBody(req, res, [])) return;
    const connection = await sendersConnection(req, res);
    if (!connection) return;
    const store = readGatedStore(res);
    const saved = await readSavedLists(store.storeId, connection.business.tenantId);
    // A second press moments later gets the same answer without using up Xero's daily limit
    if (saved && Date.now() - Date.parse(saved.readAt) < LISTS_EVERY_MS) {
      res.json({ lists: listsView(saved) });
      return;
    }
    const lists = await throughTheDoor(settingsOf(res), { record: connection }, readLists);
    res.json({ lists: listsView(await saveLists(store, connection.business.tenantId, lists)) });
  }),
);

xeroRouter.put("/match", async (req, res) => {
  const body = readBody(req, res, ["match", "expectUpdatedAt"]);
  if (!body) return;
  const { expectUpdatedAt } = body;
  if (expectUpdatedAt !== null && typeof expectUpdatedAt !== "string") {
    res.status(400).json({ error: "expectUpdatedAt must be the time these were last saved, or null" });
    return;
  }
  const read = readXeroMatch(body.match);
  if ("error" in read) {
    res.status(400).json({ error: read.error });
    return;
  }
  const connection = await sendersConnection(req, res);
  if (!connection) return;
  const store = readGatedStore(res);
  const [lists, saved] = await Promise.all([readSavedLists(store.storeId, connection.business.tenantId), readSavedMatch(store.storeId)]);
  const now = new Date().toISOString();
  const updatedAt = expectUpdatedAt !== null && now <= expectUpdatedAt ? new Date((Date.parse(expectUpdatedAt) || Date.now()) + 1).toISOString() : now;
  const words = await matchWords(store, lists, saved ?? EMPTY_XERO_MATCH, read.match);
  try {
    await saveTogether([matchPut(store, read.match, updatedAt, expectUpdatedAt, req.auth!.email), activityPut(req.auth!, store, activityOf.xeroMatchSaved(words.before, words.after), updatedAt)]);
  } catch (caught) {
    if (!(caught instanceof TransactionCanceledException) || caught.CancellationReasons?.[0]?.Code !== "ConditionalCheckFailed") throw caught;
    res.status(409).json({ error: "Someone else changed these a moment ago. Reload the page and try again" });
    return;
  }
  res.json({ match: read.match, matchUpdatedAt: updatedAt });
});

// Both sides of the matching by name, for the history
async function matchWords(store: StoreRecord, lists: XeroListsRecord | null, before: XeroMatch, after: XeroMatch): Promise<{ before: Record<string, string>; after: Record<string, string> }> {
  const staff = await readStaffNames(store);
  const itemName = (id: string) => lists?.payItems.find((item) => item.id === id)?.name ?? "a pay item no longer in Xero";
  const personName = (id: string) => (id === NOT_IN_XERO ? "not in Xero" : (lists?.people.find((person) => person.id === id)?.name ?? "someone no longer in Xero"));
  const side = (match: XeroMatch) => ({
    ...Object.fromEntries(Object.entries(match.payItems).map(([key, id]) => [`${key.replace(/\|(.+)$/, " at $1%").replace(/\|$/, "")}`, itemName(id)])),
    ...Object.fromEntries(Object.entries(match.people).map(([staffId, id]) => [staff.get(staffId) ?? "Someone no longer on the Staff list", personName(id)])),
  });
  return { before: side(before), after: side(after) };
}

interface Asked {
  connection: XeroConnectionRecord & { business: NonNullable<XeroConnectionRecord["business"]> };
  state: PeriodState;
}

// The pay period asked for and everything about it. Answers the request itself and gives null when it can't be.
async function readAsked(req: Request, res: Response, calendarId: unknown, date: unknown): Promise<Asked | null> {
  if (typeof calendarId !== "string" || !XERO_ID_PATTERN.test(calendarId) || typeof date !== "string" || !isCalendarDate(date)) {
    res.status(400).json({ error: "Send a calendarId from Xero and a date like 2026-12-21" });
    return null;
  }
  const connection = await sendersConnection(req, res);
  if (!connection) return null;
  const store = readGatedStore(res);
  const lists = await readSavedLists(store.storeId, connection.business.tenantId);
  const calendar = lists?.calendars.find((one) => one.id === calendarId);
  const period: XeroPeriod | null = calendar ? xeroPeriodOf(calendar, date) : null;
  if (!lists || !period) {
    res.status(409).json({ error: calendar ? "Eebra can't send for this kind of pay calendar" : "That pay calendar isn't in Xero any more. Read the lists from Xero again" });
    return null;
  }
  return { connection, state: await readPeriod(store, connection.business.tenantId, lists, calendarId, period) };
}

function periodView(req: Request, { connection, state }: Asked, tryAgainBefore: string | null) {
  const { preview, worked, period } = state;
  const names = new Map([...worked.staff.map((person) => [person.staffId, person.fullName] as const), ...Object.entries(worked.formerNames)]);
  const needed = new Set([...preview.staffIds, ...preview.byHand.map((one) => one.staffId), ...preview.notCosted.map((one) => one.staffId), ...state.records.keys()]);
  return {
    period,
    seen: state.seen,
    serverTime: new Date().toISOString(),
    blocks: preview.blocks,
    payTypes: preview.payTypes.map(({ key, payType, percent, hours }) => ({ key, payType, percent, hours })),
    staffIds: preview.staffIds,
    names: Object.fromEntries([...needed].map((staffId) => [staffId, names.get(staffId) ?? "Someone no longer on the Staff list"])),
    people: peopleOf(state).map((person) => (isOwner(req) ? person : { ...person, byEmail: null })),
    notInXero: preview.notInXero,
    otherCalendar: preview.otherCalendar,
    notCosted: preview.notCosted,
    byHand: preview.byHand,
    emptyWeeks: preview.emptyWeeks,
    // Still to go by themselves, not counting ones that failed
    waiting: preview.blocks.length === 0 ? stillWaiting(state, tryAgainBefore) : 0,
    busySeconds: Math.max(0, Math.ceil((connection.busyUntil - Date.now()) / 1000)),
  };
}

xeroRouter.get("/period", async (req, res) => {
  const unknown = Object.keys(req.query).find((key) => key !== "calendarId" && key !== "date");
  if (unknown !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknown}` });
    return;
  }
  const asked = await readAsked(req, res, req.query.calendarId, req.query.date);
  if (asked) res.json(periodView(req, asked, null));
});

// Sends the next few people of a pay period. seen is what the period looked like to the person who pressed the button: if
// anyone's hours or matching changed since, nothing goes. tryAgainBefore also tries the ones that failed before then.
xeroRouter.post(
  "/send",
  withXero(async (req, res) => {
    const startedAt = Date.now();
    const body = readBody(req, res, ["calendarId", "date", "seen", "tryAgainBefore"]);
    if (!body) return;
    const { calendarId, date, seen } = body;
    const tryAgainBefore = body.tryAgainBefore ?? null;
    if (typeof seen !== "string" || (tryAgainBefore !== null && (typeof tryAgainBefore !== "string" || Number.isNaN(Date.parse(tryAgainBefore))))) {
      res.status(400).json({ error: "Send seen, and tryAgainBefore as a time or null" });
      return;
    }
    const store = readGatedStore(res);
    const zone = storeTimeZone(store);
    const asked = await readAsked(req, res, calendarId, date);
    if (!asked) return;
    const { state } = asked;
    if (zone === null || state.period.to >= localMomentIn(zone, Date.now()).date) {
      res.status(409).json({ error: "This pay period isn't over yet" });
      return;
    }
    if (state.preview.blocks.length > 0) {
      res.status(409).json({ error: "These hours aren't ready to send yet. Reload to see what is left to do" });
      return;
    }
    if (state.seen !== seen) {
      res.status(409).json({ error: "Someone's hours or the matching just changed. Look at the new hours, then send", xero: "changed" });
      return;
    }
    const names = new Map(state.worked.staff.map((person) => [person.staffId, person.fullName]));
    const batch = await sendNext({
      settings: settingsOf(res),
      connection: asked.connection,
      store,
      state,
      tryAgainBefore,
      byEmail: req.auth!.email,
      startedAt,
      onDone: ({ sent, notConfirmed }) => {
        const at = new Date().toISOString();
        const hours = Math.round(sent.reduce((sum, person) => sum + person.hours, 0) * 100) / 100;
        return saveTogether([
          ...(sent.length > 0 ? [activityPut(req.auth!, store, activityOf.xeroSending(state.period, sent.length, hours, tryAgainBefore !== null, at), at)] : []),
          ...(notConfirmed.length > 0 ? [activityPut(req.auth!, store, activityOf.xeroNotSent(state.period, notConfirmed.map((staffId) => names.get(staffId) ?? "someone"), at), at)] : []),
        ]);
      },
    });
    if (batch.trouble && batch.trouble.kind !== "busy" && !batch.tried) {
      answerTrouble(res, batch.trouble);
      return;
    }
    res.json({
      ...periodView(req, asked, tryAgainBefore),
      someoneElse: batch.someoneElse,
      ...(batch.trouble ? { trouble: batch.trouble.kind, ...(batch.trouble.kind === "noPayroll" ? { troubleWords: NO_PAYROLL_MESSAGE } : {}), busySeconds: batch.trouble.kind === "busy" ? batch.trouble.seconds : 0, busyDay: batch.trouble.kind === "busy" && batch.trouble.day } : {}),
    });
  }),
);

// Compares what Xero holds with what was sent. Changes nothing in Xero.
xeroRouter.post(
  "/check",
  withXero(async (req, res) => {
    const body = readBody(req, res, ["calendarId", "date"]);
    if (!body) return;
    const asked = await readAsked(req, res, body.calendarId, body.date);
    if (!asked) return;
    await checkPeriod(settingsOf(res), asked.connection, asked.state);
    res.json(periodView(req, asked, null));
  }),
);

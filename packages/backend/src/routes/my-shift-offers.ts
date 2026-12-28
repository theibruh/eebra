import { Router, type Response } from "express";
import type { StaffRecord, StoreRecord } from "@eebra/core/types";
import { myRosterWeekStarts } from "@eebra/core/my-roster";
import { isCalendarDate, weekStartFor } from "@eebra/core/roster-week";
import { copiedBreaks } from "@eebra/core/shift-breaks";
import { OPEN_OFFERS_CEILING, offerBlockWords, offerSortKey, offerStarted, type OfferBlock, type OfferedShift, type ShiftOfferRecord } from "@eebra/core/shift-offers";
import { areaNameOf, copiedArea } from "@eebra/core/job-areas";
import { saveTogether } from "../activity-log";
import { ASKED_TOO_MUCH_MESSAGE, askPut, askedTooMuch, readAskState } from "../ask-guard";
import { ID_PATTERN, readBody } from "../route-helpers";
import { blockFor, changedMeanwhile, offerPut, readOffer, readOffersFrom, readPerson, readTeam, storeNow, type WeekAround } from "../shift-offer-store";
import { readPlace, type Place } from "./my-roster";
import { DEFAULT_WEEK_START_DAY, readWeekAndAround } from "./roster-store";
import { offerStands, weeksOf } from "./shift-offers";

// A staff member's side of open shifts: the ones they could take, asking for one, and offering a shift of their own.
// The store and person always come from the links on their own login, like the rest of /my.

export const myShiftOffersRouter = Router();

const GONE_MESSAGE = "That shift isn't open any more. Reload to see what is";
const STARTED_MESSAGE = "That shift has already started. Talk to your manager";
const BUSY_MESSAGE = "Lots of people are answering at once. Try again";
const NOT_ON_LIST = "You are not on that store's Staff list";
// Two people asking in the same second both have to be saved
const SAVE_ATTEMPTS = 6;

function firstWeekToLast(place: Place, today: string): { first: string; last: string } {
  const weeks = myRosterWeekStarts(today, place.store.weekStartDay ?? DEFAULT_WEEK_START_DAY);
  return { first: weeks[0]!, last: weeks.at(-1)! };
}

// The caller's place at the store named in the body or query, or null after a refusal was sent
async function placeAt(req: Parameters<typeof readBody>[0], res: Response, storeId: unknown): Promise<Place | null> {
  if (typeof storeId !== "string" || !ID_PATTERN.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return null;
  }
  const link = req.auth!.staffLinks.find((candidate) => candidate.storeId === storeId);
  const place = link ? await readPlace(req.auth!, link) : null;
  if (!place) {
    res.status(404).json({ error: NOT_ON_LIST });
    return null;
  }
  return place;
}

function readDate(raw: unknown, res: Response): string | null {
  if (typeof raw === "string" && isCalendarDate(raw)) return raw;
  res.status(400).json({ error: "date must be a date like 2026-12-21" });
  return null;
}

function toShiftView(shift: OfferedShift, areas: StoreRecord["areas"], withNote: boolean) {
  return {
    templateName: shift.templateName,
    startTime: shift.startTime,
    endTime: shift.endTime,
    unpaidBreakMinutes: shift.unpaidBreakMinutes,
    breaks: shift.breaks ?? null,
    area: shift.area ? { areaId: shift.area.areaId, name: areaNameOf(shift.area, areas)! } : null,
    staffNote: withNote ? (shift.staffNote ?? null) : null,
  };
}

// GET: per store, shifts the caller could ask for, ones they asked for, and their own offers still to come
myShiftOffersRouter.get("/", async (req, res) => {
  const auth = req.auth!;
  const places = (await Promise.all(auth.staffLinks.map((link) => readPlace(auth, link)))).filter((place) => place !== null);
  const perStore = await Promise.all(places.map((place) => readMine(place)));
  res.json({ places: places.map((place) => place.store.storeId), offers: perStore.flatMap((one) => one.offers), mine: perStore.flatMap((one) => one.mine) });
});

// Why the caller can't have a shift, in words for them. A shift the manager hasn't published yet is never given away by it.
function blockWords(block: OfferBlock, around: WeekAround, person: StaffRecord, date: string): string {
  const unpublished =
    (block.reason === "sameDay" && !around.header?.published?.shifts.some((shift) => shift.staffId === person.staffId && shift.date === date)) || block.reason === "overlap";
  return unpublished ? "You can't be given this one. Talk to your manager" : offerBlockWords(block, null);
}

// Also read by the bell (my-notices.ts)
export async function readMine(place: Place, offers?: readonly ShiftOfferRecord[]) {
  const { store, person } = place;
  const now = storeNow(store);
  const { last } = firstWeekToLast(place, now.date);
  const coming = (offers ?? (await readOffersFrom(store.storeId, now.date))).filter(
    (offer) => offer.date >= now.date && offer.weekStart <= last && offer.status !== "withdrawn" && !offerStarted({ date: offer.date, startTime: offer.shift.startTime }, now),
  );
  const own = coming.filter((offer) => offer.offerId === person.staffId);
  const others = coming.filter((offer) => {
    if (offer.offerId === person.staffId) return false;
    const asked = offer.asks.some((ask) => ask.staffId === person.staffId);
    // An answered one only matters to the people who asked
    if (offer.status !== "open") return asked;
    return asked || ((offer.toStaffId === null || offer.toStaffId === person.staffId) && !(offer.toStaffId === person.staffId && offer.saidNo));
  });
  const gotIt = (offer: ShiftOfferRecord) => offer.status === "filled" && offer.filledByStaffId === person.staffId;
  const weeks = await weeksOf(store.storeId, [...own, ...others].filter((offer) => offer.status === "open" || gotIt(offer)));
  const named = [...new Set([...others.map((offer) => offer.owner?.staffId), ...own.flatMap((offer) => [offer.toStaffId, offer.filledByStaffId])].filter((id) => typeof id === "string"))];
  const names = new Map((await Promise.all(named.map((id) => readPerson(store.storeId, id)))).flatMap((found) => (found ? [[found.staffId, found.fullName] as const] : [])));

  return {
    offers: others.flatMap((offer) => {
      const asked = offer.asks.some((ask) => ask.staffId === person.staffId);
      const around = weeks.get(offer.weekStart);
      // Given to them, then changed, cleared or passed on again: their own shifts say what is true now
      if (gotIt(offer) && !(around && stillHas(around, person.staffId, offer))) return [];
      const block = offer.status === "open" && around ? blockFor(store, around, person, offer) : null;
      const stands = around ? offerStands(offer, around) && around.header?.status !== "locked" : false;
      // Shown only while they could really work it. One they asked for stays, with what happened to it.
      if (!asked && (block !== null || !stands)) return [];
      const state = offer.status === "filled" ? (offer.filledByStaffId === person.staffId ? "yours" : "gone") : offer.status === "open" && stands ? "open" : "closed";
      return [
        {
          storeId: store.storeId,
          storeName: store.name,
          date: offer.date,
          offerId: offer.offerId,
          shift: toShiftView(offer.shift, store.areas, offer.kind === "open"),
          fromName: offer.owner ? (names.get(offer.owner.staffId) ?? "Someone") : null,
          toMe: offer.toStaffId === person.staffId,
          asked,
          state,
          // Something came up since they asked
          block: state === "open" && block && around ? blockWords(block, around, person, offer.date) : null,
        },
      ];
    }),
    mine: own.map((offer) => {
      const around = weeks.get(offer.weekStart);
      return {
        storeId: store.storeId,
        date: offer.date,
        status: offer.status,
        toName: offer.toStaffId ? (names.get(offer.toStaffId) ?? "someone") : null,
        saidNo: offer.saidNo,
        askedCount: offer.asks.length,
        filledByName: offer.filledByStaffId ? (names.get(offer.filledByStaffId) ?? "Someone") : null,
        changed: offer.status === "open" && around !== undefined && !offerStands(offer, around),
      };
    }),
  };
}

// Whether they still hold the shift they were given, on the roster and in what staff see once that is published
function stillHas(around: WeekAround, staffId: string, offer: ShiftOfferRecord): boolean {
  const same = (shift: { date: string; staffId: string; startTime: string; endTime: string }) =>
    shift.date === offer.date && shift.staffId === staffId && shift.startTime === offer.shift.startTime && shift.endTime === offer.shift.endTime;
  // What staff see comes first, so an unpublished change isn't given away
  return (around.header?.published?.shifts ?? around.shifts).some(same);
}

// The caller's own published shift that day, or null after a refusal was sent
async function ownShiftToOffer(place: Place, date: string, res: Response): Promise<{ weekStart: string; shift: OfferedShift; around: WeekAround } | null> {
  const { store, person } = place;
  const weekStart = weekStartFor(date, store.weekStartDay ?? DEFAULT_WEEK_START_DAY);
  const now = storeNow(store);
  const { first, last } = firstWeekToLast(place, now.date);
  if (weekStart < first || weekStart > last) {
    res.status(404).json({ error: "You have no published shift that day" });
    return null;
  }
  const around = await readWeekAndAround(`STORE#${store.storeId}`, weekStart, true);
  const mine = (shift: { date: string; staffId: string }) => shift.date === date && shift.staffId === person.staffId;
  const published = around.header?.published?.shifts.find(mine);
  if (!published) {
    res.status(404).json({ error: "You have no published shift that day" });
    return null;
  }
  if (around.header?.status === "locked") {
    res.status(409).json({ error: "That week is finished, so its shifts can't be offered" });
    return null;
  }
  if (offerStarted(published, now)) {
    res.status(409).json({ error: STARTED_MESSAGE });
    return null;
  }
  const shift: OfferedShift = {
    templateId: null,
    templateName: published.templateName,
    startTime: published.startTime,
    endTime: published.endTime,
    unpaidBreakMinutes: published.unpaidBreakMinutes,
    ...copiedBreaks(published),
    ...copiedArea(published),
  };
  if (!offerStands({ kind: "offered", date, offerId: person.staffId, shift }, around)) {
    // Never says what the unpublished change is
    res.status(409).json({ error: "Your manager is changing that shift, so it can't be offered. Talk to them" });
    return null;
  }
  return { weekStart, shift, around };
}

// GET people?storeId=&date=: who could take the caller's own shift that day, by name only
myShiftOffersRouter.get("/people", async (req, res) => {
  const unknown = Object.keys(req.query).find((key) => key !== "storeId" && key !== "date");
  if (unknown !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknown}` });
    return;
  }
  const place = await placeAt(req, res, req.query.storeId);
  if (!place) return;
  const date = readDate(req.query.date, res);
  if (!date) return;
  const found = await ownShiftToOffer(place, date, res);
  if (!found) return;
  const team = await readTeam(place.store.storeId);
  const people = team
    .filter((other) => canBeAsked(other, place) && blockFor(place.store, found.around, other, { weekStart: found.weekStart, date, shift: found.shift }) === null)
    .map((other) => ({ staffId: other.staffId, fullName: other.fullName }))
    .sort((left, right) => left.fullName.localeCompare(right.fullName));
  res.json({ people });
});

// Someone else, who can sign in to answer
function canBeAsked(other: StaffRecord, place: Place): boolean {
  return other.staffId !== place.person.staffId && typeof other.userId === "string";
}

// POST { storeId, date, toStaffId }: offers the caller's own shift to one person, or to everyone who could work it (null)
myShiftOffersRouter.post("/", async (req, res) => {
  const body = readBody(req, res, ["storeId", "date", "toStaffId"]);
  if (!body) return;
  const place = await placeAt(req, res, body.storeId);
  if (!place) return;
  const date = readDate(body.date, res);
  if (!date) return;
  const { toStaffId } = body;
  if (toStaffId !== null && (typeof toStaffId !== "string" || !ID_PATTERN.test(toStaffId))) {
    res.status(400).json({ error: "toStaffId must be someone's id, or null for everyone" });
    return;
  }
  const { store, person } = place;
  const [found, earlier, sent] = await Promise.all([ownShiftToOffer(place, date, res), readOffer(store.storeId, date, person.staffId), readAskState(store.storeId, person.staffId)]);
  if (!found) return;
  if (earlier?.status === "open") {
    res.status(409).json({ error: "You already offered this shift. Take it back first to change who can have it" });
    return;
  }
  if (askedTooMuch(sent)) {
    res.status(429).json({ error: ASKED_TOO_MUCH_MESSAGE });
    return;
  }
  if ((await readOffersFrom(store.storeId, storeNow(store).date)).filter((offer) => offer.status === "open").length >= OPEN_OFFERS_CEILING) {
    res.status(409).json({ error: "This store has too many shifts waiting for someone already. Talk to your manager" });
    return;
  }
  if (toStaffId !== null) {
    const colleague = await readPerson(store.storeId, toStaffId);
    if (!colleague || !canBeAsked(colleague, place) || blockFor(store, found.around, colleague, { weekStart: found.weekStart, date, shift: found.shift }) !== null) {
      res.status(409).json({ error: "That person can't take this shift any more. Pick someone else, or everyone" });
      return;
    }
  }
  const at = new Date().toISOString();
  const record: ShiftOfferRecord = {
    PK: `STORE#${store.storeId}`,
    SK: offerSortKey(date, person.staffId),
    orgId: req.auth!.orgId,
    storeId: store.storeId,
    weekStart: found.weekStart,
    date,
    offerId: person.staffId,
    kind: "offered",
    owner: { staffId: person.staffId, userId: req.auth!.userId, email: req.auth!.email, at },
    toStaffId,
    shift: found.shift,
    status: "open",
    asks: [],
    saidNo: false,
    filledByStaffId: null,
    answeredAt: null,
    answeredByEmail: null,
    version: (earlier?.version ?? 0) + 1,
    createdAt: at,
    createdByEmail: req.auth!.email,
    updatedAt: at,
  };
  try {
    await saveTogether([offerPut(record, earlier?.version ?? null), askPut(sent, { staffId: person.staffId, storeId: store.storeId, orgId: store.orgId }, { bySelf: true })]);
  } catch (caught) {
    if (changedMeanwhile(caught)) {
      res.status(409).json({ error: "You just did this somewhere else. Reload to see it" });
      return;
    }
    throw caught;
  }
  res.status(201).json({ date });
});

// POST withdraw { storeId, date }: the caller keeps their shift after all. Doing it twice is fine.
myShiftOffersRouter.post("/withdraw", async (req, res) => {
  const body = readBody(req, res, ["storeId", "date"]);
  if (!body) return;
  const place = await placeAt(req, res, body.storeId);
  if (!place) return;
  const date = readDate(body.date, res);
  if (!date) return;
  await answerOffer(res, place, date, place.person.staffId, (offer) => ({ ...offer, status: "withdrawn" }), false);
});

// POST answers { storeId, date, offerId, answer }: ask for a shift, take that back, or say no to one offered to them
myShiftOffersRouter.post("/answers", async (req, res) => {
  const body = readBody(req, res, ["storeId", "date", "offerId", "answer"]);
  if (!body) return;
  const place = await placeAt(req, res, body.storeId);
  if (!place) return;
  const date = readDate(body.date, res);
  if (!date) return;
  const { offerId, answer } = body;
  if (typeof offerId !== "string" || !ID_PATTERN.test(offerId) || offerId === place.person.staffId) {
    res.status(400).json({ error: "Invalid shift" });
    return;
  }
  if (answer !== "ask" && answer !== "takeBack" && answer !== "no") {
    res.status(400).json({ error: "answer must be ask, takeBack or no" });
    return;
  }
  const { staffId } = place.person;
  const others = (offer: ShiftOfferRecord) => offer.asks.filter((ask) => ask.staffId !== staffId);
  if (answer === "ask") {
    const ask = { staffId, userId: req.auth!.userId, email: req.auth!.email, at: new Date().toISOString() };
    await answerOffer(res, place, date, offerId, (offer) => (offer.asks.some((one) => one.staffId === staffId) ? null : { ...offer, saidNo: false, asks: [...offer.asks, ask] }), true);
    return;
  }
  await answerOffer(
    res,
    place,
    date,
    offerId,
    (offer) => {
      const saidNo = offer.saidNo || (answer === "no" && offer.toStaffId === staffId);
      return others(offer).length === offer.asks.length && saidNo === offer.saidNo ? null : { ...offer, asks: others(offer), saidNo };
    },
    false,
  );
});

// Makes one change to an open offer, trying again when someone else answered at the same moment. change answers null when
// it is already so. asking: the person must be able to work it, and it counts towards what they can send in a day.
async function answerOffer(res: Response, place: Place, date: string, offerId: string, change: (offer: ShiftOfferRecord) => ShiftOfferRecord | null, asking: boolean): Promise<void> {
  const { store, person } = place;
  for (let attempt = 1; attempt <= SAVE_ATTEMPTS; attempt += 1) {
    const offer = await readOffer(store.storeId, date, offerId);
    const isOwn = offerId === person.staffId;
    // One offered to somebody else looks the same as one that doesn't exist
    if (!offer || (!isOwn && offer.toStaffId !== null && offer.toStaffId !== person.staffId)) {
      res.status(404).json({ error: GONE_MESSAGE });
      return;
    }
    if (isOwn && offer.status === "withdrawn") {
      res.status(204).end();
      return;
    }
    if (offer.status !== "open") {
      res.status(409).json({ error: isOwn && offer.status === "filled" ? "Your manager already gave this shift to someone else. Reload to see it" : GONE_MESSAGE });
      return;
    }
    const changed = change(offer);
    if (changed === null) {
      res.status(204).end();
      return;
    }
    const sent = asking ? await readAskState(store.storeId, person.staffId) : null;
    if (sent) {
      if (offerStarted({ date, startTime: offer.shift.startTime }, storeNow(store))) {
        res.status(409).json({ error: STARTED_MESSAGE });
        return;
      }
      if (askedTooMuch(sent)) {
        res.status(429).json({ error: ASKED_TOO_MUCH_MESSAGE });
        return;
      }
      const around = await readWeekAndAround(`STORE#${store.storeId}`, offer.weekStart, true);
      if (!offerStands(offer, around) || around.header?.status === "locked") {
        res.status(409).json({ error: GONE_MESSAGE });
        return;
      }
      const block = blockFor(store, around, person, offer);
      if (block) {
        res.status(409).json({ error: blockWords(block, around, person, date) });
        return;
      }
    }
    try {
      await saveTogether([
        offerPut({ ...changed, version: offer.version + 1, updatedAt: new Date().toISOString() }, offer.version),
        ...(sent ? [askPut(sent, { staffId: person.staffId, storeId: store.storeId, orgId: store.orgId }, { bySelf: true })] : []),
      ]);
      res.status(204).end();
      return;
    } catch (caught) {
      if (!changedMeanwhile(caught)) throw caught;
      await new Promise((resolve) => setTimeout(resolve, 10 * attempt + Math.random() * 30));
    }
  }
  res.status(409).json({ error: BUSY_MESSAGE });
}

import { Router } from "express";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import type { PublishHistoryRecord, PublishedShift, RosterShiftRecord, ShiftTemplateRecord } from "@eebra/core/types";
import { activityOf, shiftWords } from "@eebra/core/activity";
import { agreementSortKey, myRosterWeekStarts, type ChangeAgreementRecord } from "@eebra/core/my-roster";
import { buildPublishHistoryEntry, toPublishedShift, type PublishedChange } from "@eebra/core/roster-lifecycle";
import { copiedBreaks } from "@eebra/core/shift-breaks";
import { copiedArea, defaultArea } from "@eebra/core/job-areas";
import { ONE_OFF_NAME, readShiftTimes, readStaffNote } from "@eebra/core/one-off-shift";
import { addDays, isCalendarDate, weekStartFor } from "@eebra/core/roster-week";
import {
  OPEN_OFFERS_CEILING,
  offerBlockWords,
  offerSortKey,
  offerStarted,
  offeredShiftStands,
  type OfferAsk,
  type OfferedShift,
  type ShiftOfferRecord,
} from "@eebra/core/shift-offers";
import { ADMIN_GONE_REFUSAL, OWN_ITEM_REFUSAL, activityPut, adminAccessCheck, adminAccessGone, ownItemRuling, saveTogether, type TransactItem } from "../activity-log";
import { readGatedStore, requireStoreAccess } from "../middleware/store-gate";
import { readShiftArea } from "../shift-area";
import { ID_PATTERN, readBody, readParam } from "../route-helpers";
import { blockFor, changedMeanwhile, offerPut, readOffer, readOffersFrom, readPerson, readTeam, storeNow, type WeekAround } from "../shift-offer-store";
import { coveredShiftCheck } from "./roster-shifts";
import { DEFAULT_WEEK_START_DAY, LOCKED_MESSAGE, NOT_LOCKED, headerTouch, readWeekAndAround, rosterDocClient, rosterHeaderKey, rosterShiftKey, rosterTableName } from "./roster-store";

// The manager's side of open shifts and shift offers: see who asked, leave a shift open, give it to someone, or close it.

export const shiftOffersRouter = Router({ mergeParams: true });
shiftOffersRouter.use(requireStoreAccess);

export const OFFER_CHANGED_MESSAGE = "This shift or its week was just changed. Reload and check it before trying again";
export const OFFER_STARTED_MESSAGE = "This shift has already started. Change the roster itself instead";

// The shift is still on the roster as it was offered. Always true for an open shift, which isn't on the roster.
export function offerStands(offer: Pick<ShiftOfferRecord, "kind" | "date" | "offerId" | "shift">, around: WeekAround): boolean {
  if (offer.kind === "open") return true;
  const mine = (shift: { date: string; staffId: string }) => shift.date === offer.date && shift.staffId === offer.offerId;
  return offeredShiftStands(offer, around.shifts.find(mine), around.header?.published?.shifts.find(mine));
}

// Reads each week the offers are in once
export async function weeksOf(storeId: string, offers: readonly ShiftOfferRecord[]): Promise<Map<string, WeekAround>> {
  const starts = [...new Set(offers.map((offer) => offer.weekStart))];
  const weeks = await Promise.all(starts.map((weekStart) => readWeekAndAround(`STORE#${storeId}`, weekStart)));
  return new Map(starts.map((weekStart, index) => [weekStart, weeks[index]!]));
}

// GET: the shifts still to come that are open or offered, who asked, and the ones answered already
shiftOffersRouter.get("/", async (_req, res) => {
  const store = readGatedStore(res);
  const now = storeNow(store);
  const offers = (await readOffersFrom(store.storeId, now.date)).filter((offer) => offer.status !== "withdrawn" && !offerStarted({ date: offer.date, startTime: offer.shift.startTime }, now));
  const [team, weeks] = await Promise.all([
    offers.length > 0 ? readTeam(store.storeId) : [],
    weeksOf(store.storeId, offers.filter((offer) => offer.status === "open")),
  ]);
  const people = new Map(team.map((person) => [person.staffId, person]));
  const nameOf = (staffId: string | null) => (staffId === null ? null : (people.get(staffId)?.fullName ?? "Removed person"));
  res.json({
    offers: offers.map((offer) => {
      const around = weeks.get(offer.weekStart);
      return {
        date: offer.date,
        offerId: offer.offerId,
        weekStart: offer.weekStart,
        kind: offer.kind,
        status: offer.status,
        version: offer.version,
        shift: offer.shift,
        ownerStaffId: offer.owner?.staffId ?? null,
        ownerName: nameOf(offer.owner?.staffId ?? null),
        toName: nameOf(offer.toStaffId),
        saidNo: offer.saidNo,
        createdAt: offer.createdAt,
        createdByEmail: offer.createdByEmail,
        filledByName: nameOf(offer.filledByStaffId),
        answeredAt: offer.answeredAt,
        answeredByEmail: offer.answeredByEmail,
        // Only a waiting one can still go wrong
        changed: around !== undefined && !offerStands(offer, around),
        locked: around?.header?.status === "locked",
        asks: offer.asks.flatMap((ask) => {
          const person = people.get(ask.staffId);
          if (!person) return [];
          const block = around ? blockFor(store, around, person, offer) : null;
          return [{ staffId: ask.staffId, fullName: person.fullName, at: ask.at, block: block ? offerBlockWords(block, person.fullName) : null }];
        }),
      };
    }),
  });
});

// POST { date, templateId } or { date, times }, with an optional areaId and staffNote: leaves a shift open for staff to ask for.
// Nothing goes on the roster until a manager chooses someone.
shiftOffersRouter.post("/", async (req, res) => {
  const body = readBody(req, res, ["date", "templateId", "times", "areaId", "staffNote"]);
  if (!body) return;
  const { date, templateId } = body;
  if (typeof date !== "string" || !isCalendarDate(date)) {
    res.status(400).json({ error: "date must be a date like 2026-12-21" });
    return;
  }
  if ((templateId === undefined) === (body.times === undefined)) {
    res.status(400).json({ error: "Send either templateId or times" });
    return;
  }
  const noteReading = readStaffNote(body.staffNote ?? null);
  if (!noteReading.ok) {
    res.status(400).json({ error: noteReading.message });
    return;
  }
  const store = readGatedStore(res);
  const pickedArea = readShiftArea(body.areaId, store, res);
  if (pickedArea === false) return;
  let filling: OfferedShift;
  if (body.times !== undefined) {
    const reading = readShiftTimes(body.times);
    if (!reading.ok) {
      res.status(400).json({ error: reading.message });
      return;
    }
    filling = { templateId: null, templateName: ONE_OFF_NAME, ...reading.times };
  } else {
    if (typeof templateId !== "string" || !ID_PATTERN.test(templateId)) {
      res.status(400).json({ error: "Invalid shift template id" });
      return;
    }
    const found = await rosterDocClient.send(new GetCommand({ TableName: rosterTableName, Key: { PK: `STORE#${store.storeId}`, SK: `TEMPLATE#${templateId}` } }));
    const template = found.Item as ShiftTemplateRecord | undefined;
    if (!template) {
      res.status(404).json({ error: "Shift template not found in this store" });
      return;
    }
    filling = {
      templateId,
      templateName: template.name,
      startTime: template.startTime,
      endTime: template.endTime,
      unpaidBreakMinutes: template.unpaidBreakMinutes,
      ...copiedBreaks(template),
      ...copiedArea({ area: defaultArea(store.areas, template.areaId, null) }),
    };
  }
  if (pickedArea === null) delete filling.area;
  else if (pickedArea !== undefined) Object.assign(filling, copiedArea({ area: pickedArea }));
  if (noteReading.note !== null) filling.staffNote = noteReading.note;

  const now = storeNow(store);
  if (offerStarted({ date, startTime: filling.startTime }, now)) {
    res.status(400).json({ error: "That time has passed, so pick a later one" });
    return;
  }
  const weekStartDay = store.weekStartDay ?? DEFAULT_WEEK_START_DAY;
  const lastDay = addDays(myRosterWeekStarts(now.date, weekStartDay).at(-1)!, 6);
  if (date > lastDay) {
    res.status(400).json({ error: "Staff see six weeks ahead, so pick a day in that time" });
    return;
  }
  const weekStart = weekStartFor(date, weekStartDay);
  const others = await readOffersFrom(store.storeId, now.date);
  if (others.filter((offer) => offer.status === "open").length >= OPEN_OFFERS_CEILING) {
    res.status(409).json({ error: `A store can have ${OPEN_OFFERS_CEILING} open shifts at most. Close some first` });
    return;
  }

  const at = new Date().toISOString();
  const offerId = ulid();
  const record: ShiftOfferRecord = {
    PK: `STORE#${store.storeId}`,
    SK: offerSortKey(date, offerId),
    orgId: req.auth!.orgId,
    storeId: store.storeId,
    weekStart,
    date,
    offerId,
    kind: "open",
    owner: null,
    toStaffId: null,
    shift: filling,
    status: "open",
    asks: [],
    saidNo: false,
    filledByStaffId: null,
    answeredAt: null,
    answeredByEmail: null,
    version: 1,
    createdAt: at,
    createdByEmail: req.auth!.email,
    updatedAt: at,
  };
  const items: TransactItem[] = [
    offerPut(record, null),
    {
      ConditionCheck: {
        TableName: rosterTableName,
        Key: { PK: record.PK, SK: rosterHeaderKey(weekStart) },
        ConditionExpression: NOT_LOCKED,
        ExpressionAttributeNames: { "#rosterStatus": "status" },
        ExpressionAttributeValues: { ":locked": "locked" },
      },
    },
    activityPut(req.auth!, store, activityOf.shiftLeftOpen(date, wordsOf(filling), at), at),
  ];
  try {
    await saveTogether(items);
  } catch (caught) {
    if (changedMeanwhile(caught)) {
      res.status(409).json({ error: LOCKED_MESSAGE });
      return;
    }
    throw caught;
  }
  res.status(201).json({ date, offerId });
});

function wordsOf(shift: OfferedShift): string {
  return shiftWords({ ...shift, name: shift.templateName });
}

function readOfferPath(req: Parameters<typeof readParam>[0], res: Parameters<typeof readBody>[1]): { date: string; offerId: string } | null {
  const date = readParam(req, "date");
  const offerId = readParam(req, "offerId");
  if (!date || !isCalendarDate(date) || !offerId || !ID_PATTERN.test(offerId)) {
    res.status(400).json({ error: "Invalid shift" });
    return null;
  }
  return { date, offerId };
}

function readVersion(body: Record<string, unknown>): number | null {
  return typeof body.version === "number" && Number.isInteger(body.version) && body.version > 0 ? body.version : null;
}

// POST close { version }: takes an open shift down, or says no to an offered one, which stays with its own person
shiftOffersRouter.post("/:date/:offerId/close", async (req, res) => {
  const path = readOfferPath(req, res);
  if (!path) return;
  const body = readBody(req, res, ["version"]);
  if (!body) return;
  const version = readVersion(body);
  if (version === null) {
    res.status(400).json({ error: "version must be the number the shift was loaded with" });
    return;
  }
  const store = readGatedStore(res);
  const offer = await readOffer(store.storeId, path.date, path.offerId);
  if (!offer || offer.status === "withdrawn") {
    res.status(404).json({ error: "That shift isn't open any more" });
    return;
  }
  if (offer.status !== "open" || offer.version !== version) {
    res.status(409).json({ error: OFFER_CHANGED_MESSAGE });
    return;
  }
  const at = new Date().toISOString();
  const closed: ShiftOfferRecord = { ...offer, status: "closed", answeredAt: at, answeredByEmail: req.auth!.email, version: version + 1, updatedAt: at };
  const owner = offer.owner ? { staffId: offer.owner.staffId, name: (await readPerson(store.storeId, offer.owner.staffId))?.fullName ?? "Removed person" } : null;
  try {
    await saveTogether([offerPut(closed, version), activityPut(req.auth!, store, activityOf.shiftOfferClosed(owner, offer.date, wordsOf(offer.shift), at), at)]);
  } catch (caught) {
    if (changedMeanwhile(caught)) {
      res.status(409).json({ error: OFFER_CHANGED_MESSAGE });
      return;
    }
    throw caught;
  }
  res.status(204).end();
});

// POST approve { staffId, version }: gives the shift to someone who asked for it. The roster changes at once, and so does
// what staff see if the week is published: only these boxes, never someone's other unpublished changes. Both people
// asked for exactly these hours, so their agreement is saved with it. All of it is saved together or not at all.
shiftOffersRouter.post("/:date/:offerId/approve", async (req, res) => {
  const path = readOfferPath(req, res);
  if (!path) return;
  const body = readBody(req, res, ["staffId", "version"]);
  if (!body) return;
  const { staffId } = body;
  const version = readVersion(body);
  if (typeof staffId !== "string" || !ID_PATTERN.test(staffId) || version === null) {
    res.status(400).json({ error: "Send the staffId of someone who asked, and the version the shift was loaded with" });
    return;
  }
  const auth = req.auth!;
  const store = readGatedStore(res);
  const storePartition = `STORE#${store.storeId}`;
  const offer = await readOffer(store.storeId, path.date, path.offerId);
  if (!offer || offer.status === "withdrawn") {
    res.status(404).json({ error: "That shift isn't open any more" });
    return;
  }
  // Nobody gives themselves a shift, or their own shift away, without admin access
  const ask = offer.asks.find((one) => one.staffId === staffId);
  // Counted by the login that asked too, in case their Staff entry was unlinked since
  const involved = [
    ownItemRuling(auth, { storeId: store.storeId, staffId, askedByUserId: ask?.userId }),
    ...(offer.owner ? [ownItemRuling(auth, { storeId: store.storeId, staffId: offer.owner.staffId, askedByUserId: offer.owner.userId })] : []),
  ];
  if (involved.some((ruling) => !ruling.allowed)) {
    res.status(403).json(OWN_ITEM_REFUSAL);
    return;
  }
  const ruling = { own: involved.some((one) => one.own), usesAdminAccess: involved.some((one) => one.usesAdminAccess) };
  if (offer.status !== "open" || offer.version !== version) {
    res.status(409).json({ error: OFFER_CHANGED_MESSAGE });
    return;
  }
  if (offerStarted({ date: offer.date, startTime: offer.shift.startTime }, storeNow(store))) {
    res.status(409).json({ error: OFFER_STARTED_MESSAGE });
    return;
  }
  const [person, owner, around] = await Promise.all([
    readPerson(store.storeId, staffId),
    offer.owner ? readPerson(store.storeId, offer.owner.staffId) : null,
    readWeekAndAround(storePartition, offer.weekStart, true),
  ]);
  if (!ask || !person) {
    res.status(409).json({ error: "They didn't ask for this shift, or took it back. Reload to see who did" });
    return;
  }
  const { header } = around;
  if (header?.status === "locked") {
    res.status(409).json({ error: LOCKED_MESSAGE });
    return;
  }
  const ownerShift = offer.owner ? around.shifts.find((shift) => shift.date === offer.date && shift.staffId === offer.offerId) : undefined;
  if (!offerStands(offer, around)) {
    res.status(409).json({ error: "The roster changed since this shift was offered, so it can't be moved. Say no to it and sort it out on the Roster" });
    return;
  }
  // The week start day was changed since, so the shift would land in a week nobody looks at
  if (offer.weekStart !== weekStartFor(offer.date, store.weekStartDay ?? DEFAULT_WEEK_START_DAY)) {
    res.status(409).json({ error: "The store's week start day changed since this shift was left open. Close it and leave it open again" });
    return;
  }
  const block = blockFor(store, around, person, offer);
  if (block) {
    res.status(409).json({ error: `${offerBlockWords(block, person.fullName)}, so they can't take this one now` });
    return;
  }
  const published = header?.published ?? null;
  if (published?.shifts.some((shift) => shift.date === offer.date && shift.staffId === staffId)) {
    res.status(409).json({ error: `Staff still see an older shift for ${person.fullName} that day. Publish the week's changes first` });
    return;
  }

  const at = new Date().toISOString();
  // The breaks may have moved since the shift was offered, so an offered one is copied as it is now. The note stays behind:
  // it may have been meant for its own person only.
  const source: OfferedShift = ownerShift ? { ...ownerShift, staffNote: undefined } : offer.shift;
  // Taking over a cover shift covers for the same person, while they are still away
  const covered = ownerShift?.coversStaffId;
  const coversStaffId = covered && around.shifts.some((shift) => shift.date === offer.date && shift.staffId === covered && shift.absence) ? covered : undefined;
  const placed: RosterShiftRecord = {
    PK: storePartition,
    SK: rosterShiftKey(offer.weekStart, offer.date, staffId),
    orgId: auth.orgId,
    storeId: store.storeId,
    weekStart: offer.weekStart,
    date: offer.date,
    staffId,
    templateId: source.templateId,
    templateName: source.templateName,
    startTime: source.startTime,
    endTime: source.endTime,
    unpaidBreakMinutes: source.unpaidBreakMinutes,
    ...copiedBreaks(source),
    ...copiedArea(source),
    ...(source.staffNote ? { staffNote: source.staffNote } : {}),
    ...(coversStaffId ? { coversStaffId } : {}),
    createdAt: at,
    updatedAt: at,
  };
  const filled: ShiftOfferRecord = { ...offer, status: "filled", filledByStaffId: staffId, answeredAt: at, answeredByEmail: auth.email, version: version + 1, updatedAt: at };

  const items: TransactItem[] = [
    { Put: { TableName: rosterTableName, Item: placed, ConditionExpression: "attribute_not_exists(PK)" } },
    offerPut(filled, version),
  ];
  if (coversStaffId) items.push(coveredShiftCheck(storePartition, offer.weekStart, offer.date, coversStaffId));
  if (ownerShift) {
    items.push({
      Delete: {
        TableName: rosterTableName,
        Key: { PK: storePartition, SK: ownerShift.SK },
        ConditionExpression: "updatedAt = :seen",
        ExpressionAttributeValues: { ":seen": ownerShift.updatedAt },
      },
    });
  }
  if (published) {
    const shifts = [...published.shifts.filter((shift) => !(ownerShift && shift.date === offer.date && shift.staffId === offer.offerId)), toPublishedShift(placed)].sort(byDayThenPerson);
    const names = new Map([[staffId, person.fullName], ...(offer.owner && owner ? [[offer.owner.staffId, owner.fullName] as const] : [])]);
    const history: PublishHistoryRecord = {
      PK: storePartition,
      SK: `PUBLISH#${offer.weekStart}#${at}`,
      orgId: auth.orgId,
      storeId: store.storeId,
      weekStart: offer.weekStart,
      ...buildPublishHistoryEntry({ previous: published.shifts, current: shifts, at, byUserId: auth.userId, byEmail: auth.email, nameOf: (id) => names.get(id) ?? null }),
    };
    items.push(
      {
        Update: {
          TableName: rosterTableName,
          Key: { PK: storePartition, SK: rosterHeaderKey(offer.weekStart) },
          UpdateExpression: "SET published = :copy, updatedAt = :at",
          ConditionExpression: "updatedAt = :seen AND #rosterStatus <> :locked",
          ExpressionAttributeNames: { "#rosterStatus": "status" },
          ExpressionAttributeValues: { ":copy": { ...published, at, byUserId: auth.userId, byEmail: auth.email, shifts }, ":at": at, ":seen": header!.updatedAt, ":locked": "locked" },
        },
      },
      { Put: { TableName: rosterTableName, Item: history, ConditionExpression: "attribute_not_exists(PK)" } },
      ...history.changes.flatMap((change) => {
        const who = change.staffId === staffId ? ask : offer.owner;
        return who ? [agreementPut(offer, who, change, at)] : [];
      }),
    );
  } else if (header) {
    items.push({
      Update: {
        TableName: rosterTableName,
        Key: { PK: storePartition, SK: rosterHeaderKey(offer.weekStart) },
        UpdateExpression: "SET updatedAt = :at",
        // Not published or changed in the meantime
        ConditionExpression: "updatedAt = :seen",
        ExpressionAttributeValues: { ":at": at, ":seen": header.updatedAt },
      },
    });
  } else {
    items.push({ Update: headerTouch(storePartition, offer.weekStart, auth.orgId, store.storeId, at) });
  }
  items.push(
    activityPut(
      auth,
      store,
      activityOf.shiftOfferFilled({ staffId, name: person.fullName }, owner?.fullName ?? null, offer.date, wordsOf(offer.shift), at),
      at,
      ruling,
    ),
    ...(ruling.usesAdminAccess ? [adminAccessCheck(auth)] : []),
  );
  try {
    await saveTogether(items);
  } catch (caught) {
    if (adminAccessGone(caught, items)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return;
    }
    if (changedMeanwhile(caught)) {
      res.status(409).json({ error: OFFER_CHANGED_MESSAGE });
      return;
    }
    throw caught;
  }
  res.json({ staffId, fullName: person.fullName, published: published !== null });
});

function byDayThenPerson(left: PublishedShift, right: PublishedShift): number {
  return left.date === right.date ? left.staffId.localeCompare(right.staffId) : left.date.localeCompare(right.date);
}

// Asking for a shift, or offering one's own, is the person's agreement in writing, at the time they did it
function agreementPut(offer: ShiftOfferRecord, who: OfferAsk, change: PublishedChange, publishAt: string): TransactItem {
  const record: ChangeAgreementRecord = {
    PK: offer.PK,
    SK: agreementSortKey(offer.weekStart, publishAt, change.date, change.staffId),
    orgId: offer.orgId,
    storeId: offer.storeId,
    weekStart: offer.weekStart,
    publishAt,
    date: change.date,
    staffId: change.staffId,
    userId: who.userId,
    email: who.email,
    agreedAt: who.at,
    change,
  };
  return { Put: { TableName: rosterTableName, Item: record, ConditionExpression: "attribute_not_exists(PK)" } };
}

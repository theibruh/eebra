import { Router } from "express";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { AvailabilityRecord } from "@eebra/core/staff-availability";
import type { StaffRequestRecord } from "@eebra/core/staff-requests";
import { NOTICE_DAYS, keepNotices, storeNotices, type OfferNews } from "@eebra/core/my-notices";
import { addDays } from "@eebra/core/roster-week";
import type { AuthenticatedContext, StaffLink, UserRecord } from "@eebra/core/types";
import { readBrowserToday } from "../browser-today";
import type { ShiftOfferRecord } from "@eebra/core/shift-offers";
import type { ClockCorrectionRecord, ClockDecisionRecord } from "../clock-records";
import { readBody } from "../route-helpers";
import { readOffersFrom } from "../shift-offer-store";
import type { ClockRecord } from "./kiosk";
import { readMyStore, readPlace } from "./my-roster";
import { readMine } from "./my-shift-offers";
import { queryEvery, rosterDocClient, rosterTableName } from "./roster-store";

// A person's own bell: GET what happened to their time off, roster, shifts and clock times, POST that they have looked.
// Everything is read from the links on their own login, like the rest of /my, and only what they may already see.
export const myNoticesRouter = Router();

const ISO_STAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

myNoticesRouter.get("/", async (req, res) => {
  const unknown = Object.keys(req.query).find((key) => key !== "today");
  if (unknown !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknown}` });
    return;
  }
  const reading = readBrowserToday(req.query.today);
  if ("error" in reading) {
    res.status(400).json({ error: reading.error });
    return;
  }
  const auth = req.auth!;
  // Taken before reading, so something saved while this runs is still new next time
  const now = Date.now();
  const [login, perStore] = await Promise.all([
    rosterDocClient.send(new GetCommand({ TableName: rosterTableName, Key: { PK: `ORG#${auth.orgId}`, SK: `USER#${auth.userId}` }, ProjectionExpression: "noticesSeenAt" })),
    Promise.all(auth.staffLinks.map((link) => readStore(auth, link, reading.today))),
  ]);
  const seenAt = (login.Item as Pick<UserRecord, "noticesSeenAt"> | undefined)?.noticesSeenAt ?? null;
  const notices = keepNotices(perStore.flat(), now, seenAt);
  res.set("Cache-Control", "no-store");
  res.json({ notices, newCount: notices.filter((notice) => notice.isNew).length, readAt: new Date(now).toISOString() });
});

async function readStore(auth: AuthenticatedContext, link: StaffLink, today: string) {
  const place = await readPlace(auth, link);
  if (!place) return [];
  const { store, person } = place;
  const partition = `STORE#${store.storeId}`;
  const me = person.staffId;
  // Their clock records, corrections or answers for the last month
  const mineFrom = <Item>(prefix: "TIME" | "CORRECT" | "DECISION") =>
    queryEvery<Item>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :store AND SK BETWEEN :fromKey AND :toKey",
      FilterExpression: "staffId = :person",
      ExpressionAttributeValues: { ":store": partition, ":fromKey": `${prefix}#${addDays(today, -NOTICE_DAYS)}#`, ":toKey": `${prefix}#${addDays(today, 1)}#~`, ":person": me },
    });
  const [requests, availability, roster, offers, records, corrections, answers] = await Promise.all([
    queryEvery<StaffRequestRecord>({
      TableName: rosterTableName,
      IndexName: "gsi1",
      KeyConditionExpression: "GSI1PK = :person",
      ExpressionAttributeValues: { ":person": `REQ#${store.storeId}#${me}` },
    }),
    queryEvery<AvailabilityRecord>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :store AND begins_with(SK, :person)",
      ExpressionAttributeValues: { ":store": partition, ":person": `AVAIL#${me}#` },
    }),
    readMyStore(auth, link, today),
    readOffersFrom(store.storeId, addDays(today, -NOTICE_DAYS)),
    mineFrom<ClockRecord>("TIME"),
    mineFrom<ClockCorrectionRecord>("CORRECT"),
    mineFrom<ClockDecisionRecord>("DECISION"),
  ]);
  // Whether they could still take a shift, and names, come from the same place as My shifts
  const live = await readMine(place, offers);
  const weeks = roster?.weeks ?? [];
  const stillTheirs = (offer: ShiftOfferRecord) =>
    weeks.some((week) => week.shifts.some((shift) => shift.date === offer.date && shift.startTime === offer.shift.startTime && shift.endTime === offer.shift.endTime));

  const news = offers.flatMap((offer): OfferNews[] => {
    const same = (one: { date: string }) => one.date === offer.date;
    if (offer.offerId === me) {
      // Says the shift is still theirs, so only while it is
      if (!stillTheirs(offer)) return [];
      if (offer.status === "closed" && offer.answeredByEmail !== auth.email) return [{ offer, role: "offerClosed", name: null }];
      return offer.status === "open" && offer.saidNo ? [{ offer, role: "saidNo", name: live.mine.find(same)?.toName ?? null }] : [];
    }
    // One they were given shows as a change to their shifts
    if (offer.asks.some((ask) => ask.staffId === me)) return offer.status !== "open" && offer.filledByStaffId !== me ? [{ offer, role: "notYours", name: null }] : [];
    const forThem = live.offers.find((one) => same(one) && one.offerId === offer.offerId);
    return forThem?.toMe && forThem.state === "open" ? [{ offer, role: "offeredToYou", name: forThem.fromName }] : [];
  });

  return storeNotices({
    storeId: store.storeId,
    storeName: store.name,
    userId: auth.userId,
    email: auth.email,
    requests,
    availability,
    weeks,
    changes: roster?.changes ?? [],
    ownPublishes: roster?.ownPublishes ?? new Set(),
    offers: news,
    timeChanges: [
      ...records.flatMap(({ timeId, date, addedBy }) => (addedBy ? [{ timeId, date, at: addedBy.at, byUserId: addedBy.byUserId, what: "added" as const }] : [])),
      ...corrections.map(({ timeId, date, at, byUserId, after }) => ({ timeId, date, at, byUserId, what: after === null ? ("notWorked" as const) : ("changed" as const) })),
      ...answers.flatMap(({ timeId, date, decidedAt, decidedByUserId, finishAt }) => (finishAt ? [{ timeId, date, at: decidedAt, byUserId: decidedByUserId, what: "finishSet" as const }] : [])),
    ],
  });
}

// { upTo }: the readAt of the list they were shown, so anything that arrived since stays new
myNoticesRouter.post("/seen", async (req, res) => {
  const body = readBody(req, res, ["upTo"]);
  if (!body) return;
  const { upTo } = body;
  if (typeof upTo !== "string" || !ISO_STAMP_PATTERN.test(upTo) || Number.isNaN(Date.parse(upTo)) || Date.parse(upTo) > Date.now()) {
    res.status(400).json({ error: "upTo must be when the list was read" });
    return;
  }
  const auth = req.auth!;
  try {
    await rosterDocClient.send(
      new UpdateCommand({
        TableName: rosterTableName,
        Key: { PK: `ORG#${auth.orgId}`, SK: `USER#${auth.userId}` },
        UpdateExpression: "SET noticesSeenAt = :upTo",
        // Never backwards, when an older tab answers late
        ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(noticesSeenAt) OR noticesSeenAt < :upTo)",
        ExpressionAttributeValues: { ":upTo": upTo },
      }),
    );
  } catch (caught) {
    if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
  }
  res.status(204).end();
});

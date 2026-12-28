import { Router } from "express";
import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { BatchGetCommand, DynamoDBDocumentClient, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { areaNameOf } from "@eebra/core/job-areas";
import { storeTimeZone } from "@eebra/core/kiosk";
import type { AuthenticatedContext, PublishedShift, PublishHistoryRecord, RosterRecord, RosterShiftRecord, StaffLink, StaffRecord, StoreRecord } from "@eebra/core/types";
import { measureShift } from "@eebra/core/shift-math";
import type { StaffRequestRecord } from "@eebra/core/staff-requests";
import { isCalendarDate, isWithinWeek } from "@eebra/core/roster-week";
import {
  agreeRefusal,
  agreementSortKey,
  isChangeStillCurrent,
  keepMyChanges,
  myChangesFrom,
  myRosterWeekStarts,
  type ChangeAgreementRecord,
  type HistoryForWeek,
} from "@eebra/core/my-roster";
import { readBrowserToday } from "../browser-today";
import { readLiveStore } from "../live-stores";
import { queryAllPages } from "../query-pages";
import { ID_PATTERN, readBody } from "../route-helpers";

const myRosterDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const myRosterTableName = process.env.EEBRA_TABLE_NAME!;

// Stores made before the setting existed read as Monday
const DEFAULT_WEEK_START_DAY = 1;
// The exact shape of new Date().toISOString(), which is how a publish is named
const ISO_STAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const NOT_ON_LIST = "You are not on that store's Staff list";

export interface Place {
  link: StaffLink;
  store: StoreRecord;
  person: StaffRecord;
}

// The store and the Staff list entry behind one of the caller's links, or null when either is gone, the store
// was removed, or the entry no longer belongs to this login (access removed, or the person deleted)
export async function readPlace(auth: AuthenticatedContext, link: StaffLink): Promise<Place | null> {
  const [store, staffLookup] = await Promise.all([
    readLiveStore(auth.orgId, link.storeId),
    myRosterDocClient.send(new GetCommand({ TableName: myRosterTableName, Key: { PK: `STORE#${link.storeId}`, SK: `STAFF#${link.staffId}` } })),
  ]);
  const person = staffLookup.Item as StaffRecord | undefined;
  if (!store || !person || person.orgId !== auth.orgId || person.userId !== auth.userId) return null;
  return { link, store, person };
}

// The days a manager has recorded this person as not working (they called in sick, say), among shifts already
// published to them. Only that fact is read: never the reason, the note or anything still in the draft.
export async function readAwayDays(storeId: string, staffId: string, shifts: readonly { weekStart: string; date: string }[]): Promise<Set<string>> {
  const away = new Set<string>();
  for (let start = 0; start < shifts.length; start += 100) {
    let pending: Record<string, unknown>[] | undefined = shifts
      .slice(start, start + 100)
      .map((shift) => ({ PK: `STORE#${storeId}`, SK: `ROSTER#${shift.weekStart}#SHIFT#${shift.date}#${staffId}` }));
    for (let round = 0; pending && pending.length > 0; round += 1) {
      if (round >= 5) throw new Error("Could not read who is away");
      const batch = await myRosterDocClient.send(new BatchGetCommand({ RequestItems: { [myRosterTableName]: { Keys: pending } } }));
      for (const item of (batch.Responses?.[myRosterTableName] ?? []) as RosterShiftRecord[]) if (item.absence) away.add(item.date);
      pending = batch.UnprocessedKeys?.[myRosterTableName]?.Keys as Record<string, unknown>[] | undefined;
    }
  }
  return away;
}

function toMyShift(shift: PublishedShift, areas: StoreRecord["areas"]) {
  const span = measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes);
  return {
    date: shift.date,
    templateName: shift.templateName,
    startTime: shift.startTime,
    endTime: shift.endTime,
    unpaidBreakMinutes: shift.unpaidBreakMinutes,
    breaks: shift.breaks ?? null,
    staffNote: shift.staffNote ?? null,
    // By the name it has today, so staff and the Roster say the same
    area: shift.area ? { areaId: shift.area.areaId, name: areaNameOf(shift.area, areas)! } : null,
    paidMinutes: span.paidMinutes,
    crossesMidnight: span.crossesMidnight,
    period: span.period,
  };
}

function toAgreementView(record: ChangeAgreementRecord) {
  return {
    storeId: record.storeId,
    weekStart: record.weekStart,
    publishAt: record.publishAt,
    date: record.date,
    agreedAt: record.agreedAt,
  };
}

// The history records of a store's weeks from firstWeek to lastWeek, only the fields this needs (a record
// also keeps names, which staff never see, nor who published). "~" sorts after every key character.
function readHistory(storeId: string, firstWeek: string, lastWeek: string): Promise<(HistoryForWeek & { byUserId: string })[]> {
  return queryAllPages<Pick<PublishHistoryRecord, "at" | "byUserId" | "weekStart" | "changes">>(myRosterDocClient, {
    TableName: myRosterTableName,
    KeyConditionExpression: "PK = :store AND SK BETWEEN :fromKey AND :toKey",
    ProjectionExpression: "#at, byUserId, weekStart, changes",
    // "at" is a DynamoDB reserved word
    ExpressionAttributeNames: { "#at": "at" },
    ExpressionAttributeValues: { ":store": `STORE#${storeId}`, ":fromKey": `PUBLISH#${firstWeek}#`, ":toKey": `PUBLISH#${lastWeek}#~` },
  }).then((records) => records.map((record) => ({ at: record.at, byUserId: record.byUserId, weekStart: record.weekStart, changes: record.changes ?? [] })));
}

function readHeader(storeId: string, weekStart: string) {
  return myRosterDocClient
    .send(new GetCommand({ TableName: myRosterTableName, Key: { PK: `STORE#${storeId}`, SK: `ROSTER#${weekStart}` } }))
    .then((found) => found.Item as RosterRecord | undefined);
}

// The person's approved time off that ends today or later. Which days only, never the note or who approved it.
export async function readApprovedLeave(storeId: string, staffId: string, from: string): Promise<{ startDate: string; endDate: string }[]> {
  const requests = await queryAllPages<Pick<StaffRequestRecord, "status" | "startDate" | "endDate">>(myRosterDocClient, {
    TableName: myRosterTableName,
    IndexName: "gsi1",
    KeyConditionExpression: "GSI1PK = :person",
    ProjectionExpression: "#status, startDate, endDate",
    ExpressionAttributeNames: { "#status": "status" },
    ExpressionAttributeValues: { ":person": `REQ#${storeId}#${staffId}` },
  });
  return requests.filter((request) => request.status === "approved" && request.endDate >= from).map(({ startDate, endDate }) => ({ startDate, endDate }));
}

export const isOnLeave = (leave: readonly { startDate: string; endDate: string }[], date: string): boolean => leave.some((one) => one.startDate <= date && one.endDate >= date);

// Staff reach only their own shifts here. Everything comes from the links on their own login; the browser
// only says what today is on the device.
export const myRosterRouter = Router();

// GET /my/roster?today=YYYY-MM-DD. For each store the caller works at: the published copy of their own
// shifts (never the draft) for two weeks back to six ahead, the changes made to their shifts in later
// publishes of those weeks, and the ones they already agreed to.
myRosterRouter.get("/", async (req, res) => {
  const unknownKey = Object.keys(req.query).find((key) => key !== "today");
  if (unknownKey !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknownKey}` });
    return;
  }
  const todayReading = readBrowserToday(req.query.today);
  if ("error" in todayReading) {
    res.status(400).json({ error: todayReading.error });
    return;
  }
  const { today } = todayReading;
  const auth = req.auth!;

  // Every store is read at the same time; each answer is kept in the order of the links
  const perStore = await Promise.all(auth.staffLinks.map((link) => readMyStore(auth, link, today)));
  const places = perStore.flatMap((one) => (one ? [one.place] : []));
  const weeks = perStore.flatMap((one) => one?.weeks ?? []);
  const changes = perStore.flatMap((one) => one?.changes ?? []);

  weeks.sort((left, right) => (left.weekStart === right.weekStart ? left.storeId.localeCompare(right.storeId) : left.weekStart.localeCompare(right.weekStart)));
  res.json({ today, places, weeks, changes: keepMyChanges(changes) });
});

// One store's part of GET /my/roster, or null when the link no longer leads to this person
// Also read by the bell (my-notices.ts)
export async function readMyStore(auth: AuthenticatedContext, link: StaffLink, today: string) {
  const place = await readPlace(auth, link);
  if (!place) return null;
  const { store, person } = place;
  const weekStartDay = store.weekStartDay ?? DEFAULT_WEEK_START_DAY;
  const weekStarts = myRosterWeekStarts(today, weekStartDay);
  const firstWeek = weekStarts[0]!;
  const lastWeek = weekStarts[weekStarts.length - 1]!;
  const [headers, history, agreements] = await Promise.all([
    Promise.all(weekStarts.map((weekStart) => readHeader(store.storeId, weekStart))),
    readHistory(store.storeId, firstWeek, lastWeek),
    queryAllPages<Pick<ChangeAgreementRecord, "staffId" | "publishAt" | "date" | "agreedAt">>(myRosterDocClient, {
      TableName: myRosterTableName,
      KeyConditionExpression: "PK = :store AND SK BETWEEN :fromKey AND :toKey",
      // Only what the list needs, never the email or the copy of the change
      ProjectionExpression: "staffId, publishAt, #date, agreedAt",
      ExpressionAttributeNames: { "#date": "date" },
      ExpressionAttributeValues: { ":store": `STORE#${store.storeId}`, ":fromKey": `AGREE#${firstWeek}#`, ":toKey": `AGREE#${lastWeek}#~` },
    }),
  ]);

  const placeView = { storeId: store.storeId, storeName: store.name, staffId: person.staffId, fullName: person.fullName, timeZone: storeTimeZone(store), weekStartDay, weekStarts };
  const weeks: { storeId: string; weekStart: string; status: string; publishedAt: string; firstPublishedAt: string; shifts: (ReturnType<typeof toMyShift> & { away?: true; dayOff?: true })[] }[] = [];
  const changes = [];

  const publishedNow = new Map<string, PublishedShift[]>();
  for (const header of headers) {
    // A week only reaches staff once published. Its draft is never read here.
    if (!header?.published || (header.status !== "published" && header.status !== "locked")) continue;
    publishedNow.set(header.weekStart, header.published.shifts);
    weeks.push({
      storeId: store.storeId,
      weekStart: header.weekStart,
      status: header.status,
      publishedAt: header.published.at,
      // A week published before history was kept has only its latest
      firstPublishedAt: history.filter((entry) => entry.weekStart === header.weekStart).reduce((first, entry) => (entry.at < first ? entry.at : first), header.published.at),
      shifts: header.published.shifts.filter((shift) => shift.staffId === person.staffId).map((shift) => toMyShift(shift, store.areas)),
    });
  }

  const [away, leave] = await Promise.all([
    readAwayDays(store.storeId, person.staffId, weeks.flatMap((week) => week.shifts.map((shift) => ({ weekStart: week.weekStart, date: shift.date })))),
    readApprovedLeave(store.storeId, person.staffId, firstWeek),
  ]);
  // Approved time off counts as away too, and says so, since a manager may not have taken the shift off yet
  for (const week of weeks) {
    week.shifts = week.shifts.map((shift) => (isOnLeave(leave, shift.date) ? { ...shift, away: true, dayOff: true } : away.has(shift.date) ? { ...shift, away: true } : shift));
  }

  const agreed = new Map<string, { agreedAt: string }>();
  for (const record of agreements) {
    if (record.staffId === person.staffId) agreed.set(`${record.publishAt}|${record.date}`, record);
  }
  const mine = myChangesFrom(person.staffId, history, publishedNow);
  for (const item of mine) {
    const agreement = agreed.get(`${item.publishAt}|${item.change.date}`);
    const refusal = agreeRefusal(item.change, item.current, today, isOnLeave(leave, item.change.date));
    changes.push({
      storeId: store.storeId,
      weekStart: item.weekStart,
      publishAt: item.publishAt,
      kind: item.change.kind,
      date: item.change.date,
      before: item.change.before ? toMyShift(item.change.before, store.areas) : null,
      after: item.change.after ? toMyShift(item.change.after, store.areas) : null,
      current: item.current,
      agreedAt: agreement?.agreedAt ?? null,
      // Null when the person can still agree, otherwise why not
      cannotAgree: agreement ? null : refusal,
    });
  }
  // For the bell only, which leaves out what they published themselves
  const ownPublishes = new Set(history.filter((entry) => entry.byUserId === auth.userId).map((entry) => `${entry.weekStart}|${entry.at}`));
  return { place: placeView, weeks, changes, ownPublishes };
}

// POST /my/roster/agreements { storeId, weekStart, publishAt, date, today }. The person agrees to one change
// made to their own shift in one publish. Saved once and never changed; agreeing again gives back the first
// agreement (200) instead of a second record.
myRosterRouter.post("/agreements", async (req, res) => {
  const body = readBody(req, res, ["storeId", "weekStart", "publishAt", "date", "today"]);
  if (!body) return;
  const todayReading = readBrowserToday(body.today);
  if ("error" in todayReading) {
    res.status(400).json({ error: todayReading.error });
    return;
  }
  const { storeId, weekStart, publishAt, date } = body;
  if (typeof storeId !== "string" || !ID_PATTERN.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }
  if (typeof weekStart !== "string" || !isCalendarDate(weekStart) || typeof date !== "string" || !isCalendarDate(date)) {
    res.status(400).json({ error: "weekStart and date must be dates like 2026-12-21" });
    return;
  }
  if (!isWithinWeek(date, weekStart)) {
    res.status(400).json({ error: "date must be inside the week" });
    return;
  }
  if (typeof publishAt !== "string" || !ISO_STAMP_PATTERN.test(publishAt) || Number.isNaN(Date.parse(publishAt))) {
    res.status(400).json({ error: "publishAt must be the time of a publish, like 2026-12-20T04:04:00.000Z" });
    return;
  }

  const auth = req.auth!;
  const link = auth.staffLinks.find((candidate) => candidate.storeId === storeId);
  if (!link) {
    res.status(404).json({ error: NOT_ON_LIST });
    return;
  }
  const place = await readPlace(auth, link);
  if (!place) {
    res.status(404).json({ error: NOT_ON_LIST });
    return;
  }

  const storePartition = `STORE#${storeId}`;
  const historyLookup = await myRosterDocClient.send(
    new GetCommand({ TableName: myRosterTableName, Key: { PK: storePartition, SK: `PUBLISH#${weekStart}#${publishAt}` } }),
  );
  const entry = historyLookup.Item as PublishHistoryRecord | undefined;
  // Someone else's change looks the same as one that doesn't exist
  const change = entry?.orgId === auth.orgId ? (entry.changes ?? []).find((candidate) => candidate.date === date && candidate.staffId === link.staffId) : undefined;
  if (!entry || !change) {
    res.status(404).json({ error: "That change wasn't found" });
    return;
  }

  const agreementKey = { PK: storePartition, SK: agreementSortKey(weekStart, publishAt, date, link.staffId) };
  const earlier = await myRosterDocClient.send(new GetCommand({ TableName: myRosterTableName, Key: agreementKey }));
  if (earlier.Item) {
    res.json(toAgreementView(earlier.Item as ChangeAgreementRecord));
    return;
  }

  const [header, laterHistory] = await Promise.all([readHeader(storeId, weekStart), readHistory(storeId, weekStart, weekStart)]);
  const current = isChangeStillCurrent(change, publishAt, laterHistory, header?.published?.shifts ?? null);
  const leave = change.kind === "removed" ? await readApprovedLeave(storeId, link.staffId, todayReading.today) : [];
  const refusal = agreeRefusal(change, current, todayReading.today, isOnLeave(leave, date));
  if (refusal === "dayPassed") {
    res.status(409).json({ error: "That day has passed, so there is nothing to agree to" });
    return;
  }
  if (refusal === "noNeed") {
    res.status(409).json({ error: "Your hours stayed the same, so there is nothing to agree to" });
    return;
  }
  if (refusal === "ownLeave") {
    res.status(409).json({ error: "You have that day off, so there is nothing to agree to" });
    return;
  }
  if (refusal === "replaced") {
    res.status(409).json({ error: "That change was replaced by a later one. Reload to see your shifts now" });
    return;
  }

  const record: ChangeAgreementRecord = {
    ...agreementKey,
    orgId: auth.orgId,
    storeId,
    weekStart,
    publishAt,
    date,
    staffId: link.staffId,
    userId: auth.userId,
    email: auth.email,
    agreedAt: new Date().toISOString(),
    change,
  };
  try {
    await myRosterDocClient.send(
      new PutCommand({ TableName: myRosterTableName, Item: record, ConditionExpression: "attribute_not_exists(PK)" }),
    );
  } catch (caught) {
    if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
    // A second tap landed at the same moment. The first one stands.
    const saved = await myRosterDocClient.send(new GetCommand({ TableName: myRosterTableName, Key: agreementKey, ConsistentRead: true }));
    if (!saved.Item) throw caught;
    res.json(toAgreementView(saved.Item as ChangeAgreementRecord));
    return;
  }
  res.status(201).json(toAgreementView(record));
});

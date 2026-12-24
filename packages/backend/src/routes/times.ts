import { Router } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { overstayNow } from "@eebra/core/clock-inbox";
import { recordPay, type PayDecision } from "@eebra/core/clock-pay";
import { isStaleOpen, workedMinutes } from "@eebra/core/clock-times";
import { storeTimeZone } from "@eebra/core/kiosk";
import { WEEKDAY_NAMES, addDays, isCalendarDate, isWithinWeek, isoWeekday, weekStartFor } from "@eebra/core/roster-week";
import { measureShift } from "@eebra/core/shift-math";
import type { AuthenticatedContext, PublishedShift, RosterRecord, StaffLink } from "@eebra/core/types";
import { readBrowserToday } from "../browser-today";
import { readGatedStore, readGatedStoreId, requireStoreAccess } from "../middleware/store-gate";
import { queryAllPages } from "../query-pages";
import { readRosteredWeeks } from "../rostered-weeks";
import type { ClockDecisionRecord } from "./inbox";
import type { ClockRecord } from "./kiosk";
import { readPlace } from "./my-roster";

const timesDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const timesTableName = process.env.EEBRA_TABLE_NAME!;

// Stores made before the setting existed read as Monday
const DEFAULT_WEEK_START_DAY = 1;
// How many weeks back staff see their clocked hours, as well as this week
export const MY_TIMES_WEEKS_BACK = 2;

// Clock records and decisions whose record date is from `from` to `to`. A record's date is the rostered day (or the
// store date at clock in), and its shift can start the day before (clocked in just before midnight) or the day after
// (clocked in late, past midnight), so a week reads one day either side.
function readClockRange(storeId: string, from: string, to: string, staffId: string | null) {
  const filter = staffId
    ? { FilterExpression: "staffId = :me", ExpressionAttributeValues: { ":store": `STORE#${storeId}`, ":me": staffId } }
    : { ExpressionAttributeValues: { ":store": `STORE#${storeId}` } };
  const query = (prefix: string) => ({
    TableName: timesTableName,
    KeyConditionExpression: "PK = :store AND SK BETWEEN :fromKey AND :toKey",
    ...filter,
    ExpressionAttributeValues: { ...filter.ExpressionAttributeValues, ":fromKey": `${prefix}#${from}#`, ":toKey": `${prefix}#${to}#~` },
  });
  return Promise.all([
    queryAllPages<ClockRecord>(timesDocClient, query("TIME")),
    queryAllPages<ClockDecisionRecord>(timesDocClient, query("DECISION")),
  ]);
}

function payDecisionsOf(decisions: ClockDecisionRecord[]): PayDecision[] {
  return decisions.map((decision) => ({ timeId: decision.timeId, kind: decision.kind, choice: decision.choice, finishAt: decision.finishAt }));
}

// Store scoped: GET /stores/:storeId/times?weekStart=. The week's clock records and decisions, and the roster to
// compare them with: the published copy once the week is published, the draft until then (readRosteredWeeks). Mounted next to the decision route, with the store gate on
// this route only, so the decision route keeps its own.
export const storeTimesRouter = Router({ mergeParams: true });

storeTimesRouter.get("/", requireStoreAccess, async (req, res) => {
  const unknownKey = Object.keys(req.query).find((key) => key !== "weekStart");
  if (unknownKey !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknownKey}` });
    return;
  }
  const weekStart = req.query.weekStart;
  if (typeof weekStart !== "string" || !isCalendarDate(weekStart)) {
    res.status(400).json({ error: "weekStart must be a date like 2026-12-21" });
    return;
  }
  const store = readGatedStore(res);
  const weekStartDay = store.weekStartDay ?? DEFAULT_WEEK_START_DAY;
  if (isoWeekday(weekStart) !== weekStartDay) {
    res.status(400).json({ error: `This store's weeks start on ${WEEKDAY_NAMES[weekStartDay - 1]}` });
    return;
  }
  const storeId = readGatedStoreId(res);
  const { orgId } = req.auth!;
  const [[records, decisions], rostered] = await Promise.all([
    readClockRange(storeId, addDays(weekStart, -1), addDays(weekStart, 7), null),
    readRosteredWeeks(timesDocClient, timesTableName, storeId, orgId, [weekStart]),
  ]);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  res.set("Cache-Control", "no-store");
  res.json({
    weekStart,
    timeZone: storeTimeZone(store),
    serverTime: nowIso,
    // Which roster this week's rostered shifts come from. The shifts also cover 3 weeks before and the week after,
    // which the wage estimate needs. No sick call notes, no who recorded them, no who published.
    rosterWeek: rostered.weeks[0],
    shifts: rostered.shifts,
    notPublished: rostered.notPublished,
    // Never the kiosk ids on each punch: managers see times, not devices
    records: records
      .filter((record) => record.orgId === orgId)
      .map((record) => ({
        date: record.date,
        staffId: record.staffId,
        timeId: record.timeId,
        fullName: record.fullName,
        inAt: record.inAt,
        breaks: record.breaks,
        outAt: record.outAt,
        status: record.status,
        // Open 16 hours: a forgotten clock out the next kiosk tap or inbox read closes. Shown as one now.
        forgotten: record.status === "open" && isStaleOpen(record, now),
        rostered: record.rostered
          ? {
              date: record.rostered.date,
              startTime: record.rostered.startTime,
              endTime: record.rostered.endTime,
              unpaidBreakMinutes: record.rostered.unpaidBreakMinutes,
              templateName: record.rostered.templateName,
              startAt: record.rostered.startAt,
              endAt: record.rostered.endAt,
            }
          : null,
        earlyStartMinutes: record.earlyStartMinutes,
        lateFinishMinutes: record.lateFinishMinutes,
        needsDecision: record.needsDecision,
        overstayMinutesNow: overstayNow(record, now),
        // Null with no clock out (forgotten or closed without one): the time so far would only keep growing
        workedMinutes: record.status === "noClockOut" || (record.status === "open" && isStaleOpen(record, now)) ? null : workedMinutes(record, nowIso),
      })),
    decisions: decisions
      .filter((decision) => decision.orgId === orgId)
      .map((decision) => ({
        date: decision.date,
        staffId: decision.staffId,
        timeId: decision.timeId,
        kind: decision.kind,
        choice: decision.choice,
        reason: decision.reason,
        finishAt: decision.finishAt,
        decidedAt: decision.decidedAt,
        decidedByEmail: decision.decidedByEmail,
      })),
  });
});

// Staff: GET /my/times?today=. For each store the caller works at, their own clock records for this week and the
// two before, the published copy of their shifts to compare with (never the draft), and what each record pays in
// hours once a manager's decisions are applied. No money, no manager's reasons, no names of who decided.
export const myTimesRouter = Router();

myTimesRouter.get("/", async (req, res) => {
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
  const auth = req.auth!;
  const perStore = await Promise.all(auth.staffLinks.map((link) => readMyTimes(auth, link, todayReading.today)));
  res.set("Cache-Control", "no-store");
  res.json({ today: todayReading.today, places: perStore.flatMap((one) => (one ? [one] : [])) });
});

function toComparedShift(shift: PublishedShift) {
  const span = measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes);
  return {
    date: shift.date,
    templateName: shift.templateName,
    startTime: shift.startTime,
    endTime: shift.endTime,
    unpaidBreakMinutes: shift.unpaidBreakMinutes,
    paidMinutes: span.paidMinutes,
  };
}

async function readMyTimes(auth: AuthenticatedContext, link: StaffLink, today: string) {
  const place = await readPlace(auth, link);
  if (!place) return null;
  const { store, person } = place;
  const weekStartDay = store.weekStartDay ?? DEFAULT_WEEK_START_DAY;
  const current = weekStartFor(today, weekStartDay);
  const weekStarts: string[] = [];
  for (let back = MY_TIMES_WEEKS_BACK; back >= 0; back -= 1) weekStarts.push(addDays(current, -7 * back));
  const firstWeek = weekStarts[0]!;

  const [[records, decisions], headers] = await Promise.all([
    readClockRange(store.storeId, firstWeek, addDays(current, 6), person.staffId),
    Promise.all(
      weekStarts.map((weekStart) =>
        timesDocClient
          .send(new GetCommand({ TableName: timesTableName, Key: { PK: `STORE#${store.storeId}`, SK: `ROSTER#${weekStart}` } }))
          .then((found) => found.Item as RosterRecord | undefined),
      ),
    ),
  ]);
  const mine = records.filter((record) => record.orgId === auth.orgId && record.staffId === person.staffId);
  const myDecisions = payDecisionsOf(decisions.filter((decision) => decision.orgId === auth.orgId && decision.staffId === person.staffId));
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  const weeks = weekStarts.map((weekStart, index) => {
    const header = headers[index];
    // A week only reaches staff once published. Its draft is never read here.
    const published = !!header?.published && (header.status === "published" || header.status === "locked");
    return {
      weekStart,
      published,
      shifts: published ? header!.published!.shifts.filter((shift) => shift.staffId === person.staffId).map(toComparedShift) : [],
      times: mine
        .filter((record) => isWithinWeek(record.date, weekStart))
        .sort((left, right) => left.inAt.localeCompare(right.inAt))
        .map((record) => {
          const pay = recordPay(record, myDecisions, now);
          return {
            date: record.date,
            timeId: record.timeId,
            inAt: record.inAt,
            breaks: record.breaks,
            outAt: record.outAt,
            stillIn: pay.status === "stillIn",
            // Null with no clock out (forgotten or closed without one): the time so far would only keep growing
            workedMinutes: record.status === "noClockOut" || (record.status === "open" && isStaleOpen(record, now)) ? null : workedMinutes(record, nowIso),
            pay: {
              status: pay.status,
              paidMinutes: pay.paidMinutes,
              paidStartAt: pay.paidStartAt,
              paidEndAt: pay.paidEndAt,
              startFrom: pay.startFrom,
              endFrom: pay.endFrom,
              waitingOnManager: pay.undecided.length > 0,
            },
          };
        }),
    };
  });
  return { storeId: store.storeId, storeName: store.name, staffId: person.staffId, timeZone: storeTimeZone(store), weeks };
}

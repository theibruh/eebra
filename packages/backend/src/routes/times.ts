import { Router } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { overstayNow } from "@eebra/core/clock-inbox";
import { answerNumber } from "@eebra/core/clock-corrections";
import { recordPay } from "@eebra/core/clock-pay";
import { isStaleOpen, workedMinutes } from "@eebra/core/clock-times";
import { storeTimeZone } from "@eebra/core/kiosk";
import { WEEKDAY_NAMES, addDays, isCalendarDate, isWithinWeek, isoWeekday, weekStartFor } from "@eebra/core/roster-week";
import { measureShift } from "@eebra/core/shift-math";
import type { StaffRequestRecord } from "@eebra/core/staff-requests";
import type { AuthenticatedContext, PublishedShift, RosterRecord, StaffLink } from "@eebra/core/types";
import { readBrowserToday } from "../browser-today";
import { readGatedStore, readGatedStoreId, requireStoreAccess } from "../middleware/store-gate";
import { readClockEntries, type ClockCorrectionRecord, type ClockDecisionRecord } from "../clock-records";
import { readRosteredWeeks } from "../rostered-weeks";
import { isOnLeave, readApprovedLeave, readAwayDays, readPlace } from "./my-roster";
import { queryAllPages } from "../query-pages";

const timesDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const timesTableName = process.env.EEBRA_TABLE_NAME!;

// Stores made before the setting existed read as Monday
const DEFAULT_WEEK_START_DAY = 1;
// How many weeks back staff see their clocked hours, as well as this week
export const MY_TIMES_WEEKS_BACK = 2;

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
  const [entries, rostered, requests] = await Promise.all([
    readClockEntries({ storeId, orgId, from: addDays(weekStart, -1), to: addDays(weekStart, 7) }),
    readRosteredWeeks(timesDocClient, timesTableName, storeId, orgId, [weekStart]),
    // Time off touching the week, so a day someone was given off isn't called a missed clock in. A request covers at most 366 days.
    queryAllPages<Pick<StaffRequestRecord, "staffId" | "status" | "startDate" | "endDate">>(timesDocClient, {
      TableName: timesTableName,
      KeyConditionExpression: "PK = :store AND SK BETWEEN :from AND :to",
      ProjectionExpression: "staffId, #status, startDate, endDate",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":store": `STORE#${storeId}`, ":from": `REQUEST#${addDays(weekStart, -366)}`, ":to": `REQUEST#${addDays(weekStart, 6)}#~` },
    }),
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
    // A locked roster stays as it is, but the times worked against it can still be corrected
    rosterLocked: rostered.lockedWeeks.includes(weekStart),
    shifts: rostered.shifts,
    notPublished: rostered.notPublished,
    approvedLeave: requests.filter((one) => one.status === "approved" && one.endDate >= weekStart).map(({ staffId, startDate, endDate }) => ({ staffId, startDate, endDate })),
    // The times in force, with what the kiosk saved and every correction beside them.
    // Never the kiosk ids on each punch: managers see times, not devices
    records: entries.map(({ record, saved, corrections }) => ({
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
        // Sent back with a correction, so one made from an old page is refused
        version: saved.version,
        notWorked: record.notWorked,
        added: record.added,
        addedBy: saved.addedBy ? { at: saved.addedBy.at, byEmail: saved.addedBy.byEmail, reason: saved.addedBy.reason } : null,
        original: { inAt: saved.inAt, outAt: saved.outAt, breaks: saved.breaks },
        corrections: corrections.map(correctionView),
      })),
    // The answers that count now, and the ones before them that were changed or were about times since corrected
    decisions: entries.flatMap((entry) => entry.decisions).map(answerView),
    pastDecisions: entries.flatMap((entry) => entry.answers.filter((made) => !entry.decisions.includes(made))).map(answerView),
  });
});

export function correctionView(correction: ClockCorrectionRecord) {
  const { number, at, byEmail, reason, before, beforeNotWorked, after } = correction;
  return { number, at, byEmail, reason, before, beforeNotWorked, after };
}

function answerView(decision: ClockDecisionRecord) {
  return {
    date: decision.date,
    staffId: decision.staffId,
    timeId: decision.timeId,
    kind: decision.kind,
    number: answerNumber(decision),
    choice: decision.choice,
    reason: decision.reason,
    finishAt: decision.finishAt,
    decidedAt: decision.decidedAt,
    decidedByEmail: decision.decidedByEmail,
  };
}

// Staff: GET /my/times?today=. For each store the caller works at, their own clock records for this week and the
// two before, the published copy of their shifts to compare with (never the draft), and what each record pays in
// hours once a manager's decisions are applied. When a manager corrected or added a time, that it happened and the times
// before, since it changes their pay. No money, no manager's reasons, no names of who decided or corrected.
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

  const [mine, headers] = await Promise.all([
    readClockEntries({ storeId: store.storeId, orgId: auth.orgId, from: firstWeek, to: addDays(current, 6), staffId: person.staffId }),
    Promise.all(
      weekStarts.map((weekStart) =>
        timesDocClient
          .send(new GetCommand({ TableName: timesTableName, Key: { PK: `STORE#${store.storeId}`, SK: `ROSTER#${weekStart}` } }))
          .then((found) => found.Item as RosterRecord | undefined),
      ),
    ),
  ]);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const publishedShifts = (header: RosterRecord | undefined) =>
    // A week only reaches staff once published. Its draft is never read here.
    header?.published && (header.status === "published" || header.status === "locked") ? header.published.shifts.filter((shift) => shift.staffId === person.staffId) : null;
  // Days marked as not working (only that fact), or approved time off
  const [marked, leave] = await Promise.all([
    readAwayDays(store.storeId, person.staffId, weekStarts.flatMap((weekStart, index) => (publishedShifts(headers[index]) ?? []).map((shift) => ({ weekStart, date: shift.date })))),
    readApprovedLeave(store.storeId, person.staffId, firstWeek),
  ]);

  const weeks = weekStarts.map((weekStart, index) => {
    const published = publishedShifts(headers[index]);
    return {
      weekStart,
      published: published !== null,
      shifts: (published ?? []).map((shift) => ({ ...toComparedShift(shift), away: marked.has(shift.date) || isOnLeave(leave, shift.date) })),
      times: mine
        .filter((entry) => isWithinWeek(entry.record.date, weekStart))
        .sort((left, right) => left.record.inAt.localeCompare(right.record.inAt))
        .map(({ record, decisions, corrections }) => {
          const pay = recordPay(record, decisions, now);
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
            added: record.added,
            // Oldest first: when, and what the times were before. after is null when it was marked as not worked.
            changes: corrections.map((one) => ({ at: one.at, before: one.before, beforeNotWorked: one.beforeNotWorked, after: one.after })),
          };
        }),
    };
  });
  return { storeId: store.storeId, storeName: store.name, staffId: person.staffId, timeZone: storeTimeZone(store), weeks };
}

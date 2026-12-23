import { Router } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { storeTimeZone } from "@eebra/core/kiosk";
import { WEEKDAY_NAMES, addDays, isCalendarDate, isoWeekday } from "@eebra/core/roster-week";
import type { RosterShiftRecord } from "@eebra/core/types";
import { REPORT_MAX_WEEKS } from "@eebra/core/wage-report";
import { readGatedStore, readGatedStoreId, requireStoreAccess } from "../middleware/store-gate";
import { queryAllPages } from "../query-pages";
import type { ClockDecisionRecord } from "./inbox";
import type { ClockRecord } from "./kiosk";

const reportsDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const reportsTableName = process.env.EEBRA_TABLE_NAME!;

// Stores made before the setting existed read as Monday
const DEFAULT_WEEK_START_DAY = 1;
// The engine looks 3 weeks back (roster cycles, rest, the 6th day) and 1 week ahead (the 6th day)
const WEEKS_BEFORE = 3;

// Store scoped: GET /stores/:storeId/reports/costs?from=&weeks=. Everything the browser needs to cost whole roster
// weeks rostered and clocked, in three Queries: roster shifts from 3 weeks before to the week after, clock records
// and decisions from the day before to the day after. Raw data only: the browser costs it with the engine, so no
// amount of money is ever worked out or stored here. Owners reach every store, managers only theirs (store gate).
export const reportsRouter = Router({ mergeParams: true });
reportsRouter.use(requireStoreAccess);

reportsRouter.get("/costs", async (req, res) => {
  const unknownKey = Object.keys(req.query).find((key) => key !== "from" && key !== "weeks");
  if (unknownKey !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknownKey}` });
    return;
  }
  const from = req.query.from;
  if (typeof from !== "string" || !isCalendarDate(from)) {
    res.status(400).json({ error: "from must be a date like 2026-12-21" });
    return;
  }
  const weeksRaw = req.query.weeks;
  const weekCount = typeof weeksRaw === "string" && /^\d{1,2}$/.test(weeksRaw) ? Number(weeksRaw) : NaN;
  if (!Number.isInteger(weekCount) || weekCount < 1 || weekCount > REPORT_MAX_WEEKS) {
    res.status(400).json({ error: `weeks must be a whole number from 1 to ${REPORT_MAX_WEEKS}` });
    return;
  }
  const store = readGatedStore(res);
  const weekStartDay = store.weekStartDay ?? DEFAULT_WEEK_START_DAY;
  if (isoWeekday(from) !== weekStartDay) {
    res.status(400).json({ error: `This store's weeks start on ${WEEKDAY_NAMES[weekStartDay - 1]}` });
    return;
  }
  const storeId = readGatedStoreId(res);
  const { orgId } = req.auth!;
  const weekStarts = Array.from({ length: weekCount }, (_unused, index) => addDays(from, 7 * index));
  const lastWeek = weekStarts[weekStarts.length - 1]!;
  const lastDay = addDays(lastWeek, 6);
  const partition = { ":store": `STORE#${storeId}` };
  const between = (fromKey: string, toKey: string) => ({
    TableName: reportsTableName,
    KeyConditionExpression: "PK = :store AND SK BETWEEN :fromKey AND :toKey",
    ExpressionAttributeValues: { ...partition, ":fromKey": fromKey, ":toKey": toKey },
  });

  const [rosterItems, records, decisions] = await Promise.all([
    // The week start day can't change once rosters exist, so every week key in the range is one of the store's weeks.
    // "~" sorts after "#", so the last week's shifts are in. Headers are dropped below.
    queryAllPages<RosterShiftRecord>(reportsDocClient, between(`ROSTER#${addDays(from, -7 * WEEKS_BEFORE)}`, `ROSTER#${addDays(lastWeek, 7)}#~`)),
    // A record's shift can start the day before its date or end the day after, so one day either side
    queryAllPages<ClockRecord>(reportsDocClient, between(`TIME#${addDays(from, -1)}#`, `TIME#${addDays(lastDay, 1)}#~`)),
    queryAllPages<ClockDecisionRecord>(reportsDocClient, between(`DECISION#${addDays(from, -1)}#`, `DECISION#${addDays(lastDay, 1)}#~`)),
  ]);
  const now = Date.now();

  res.set("Cache-Control", "no-store");
  res.json({
    from,
    weekStarts,
    // Null when the store has no state: clock times can't be costed then
    timeZone: storeTimeZone(store),
    serverTime: new Date(now).toISOString(),
    // Only what the wage estimate needs. No sick call notes, no who recorded them.
    shifts: rosterItems
      .filter((item) => item.SK.includes("#SHIFT#"))
      .map((shift) => ({
        staffId: shift.staffId,
        date: shift.date,
        startTime: shift.startTime,
        endTime: shift.endTime,
        unpaidBreakMinutes: shift.unpaidBreakMinutes,
        extraHoursAgreed: shift.extraHoursAgreed === true,
        noSchoolToday: shift.noSchoolToday === true,
        dayOffMoved: shift.dayOffMoved === true,
        absence: shift.absence ? { reason: shift.absence.reason, paidLeave: shift.absence.paidLeave === true } : null,
      })),
    // Never the kiosk ids or punch list: the times and what a manager has to decide
    records: records
      .filter((record) => record.orgId === orgId)
      .map((record) => ({
        date: record.date,
        staffId: record.staffId,
        timeId: record.timeId,
        // The name at clock in, for someone since removed from the Staff list
        fullName: record.fullName,
        inAt: record.inAt,
        breaks: record.breaks,
        outAt: record.outAt,
        status: record.status,
        rostered: record.rostered
          ? {
              date: record.rostered.date,
              startTime: record.rostered.startTime,
              endTime: record.rostered.endTime,
              unpaidBreakMinutes: record.rostered.unpaidBreakMinutes,
              startAt: record.rostered.startAt,
              endAt: record.rostered.endAt,
            }
          : null,
        needsDecision: record.needsDecision,
      })),
    // What was decided only: no reasons, no who decided
    decisions: decisions
      .filter((decision) => decision.orgId === orgId)
      .map((decision) => ({ timeId: decision.timeId, kind: decision.kind, choice: decision.choice, finishAt: decision.finishAt })),
  });
});

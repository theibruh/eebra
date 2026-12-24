import { Router } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { storeTimeZone } from "@eebra/core/kiosk";
import { WEEKDAY_NAMES, addDays, isCalendarDate, isoWeekday } from "@eebra/core/roster-week";
import { REPORT_MAX_WEEKS } from "@eebra/core/wage-report";
import { readGatedStore, readGatedStoreId, requireStoreAccess } from "../middleware/store-gate";
import { readClockEntries } from "../clock-records";
import { readRosteredWeeks } from "../rostered-weeks";

const reportsDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const reportsTableName = process.env.EEBRA_TABLE_NAME!;

// Stores made before the setting existed read as Monday
const DEFAULT_WEEK_START_DAY = 1;

// Store scoped: GET /stores/:storeId/reports/costs?from=&weeks=. Everything the browser needs to cost whole roster
// weeks rostered and clocked, in four Queries: roster shifts from 3 weeks before to the week after, clock records,
// their corrections and decisions from the day before to the day after. A published or locked week's roster is its published copy, never
// an unpublished edit (readRosteredWeeks); a draft week is its draft, and rosterWeeks says which. Raw data only: the browser costs it with the engine, so no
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
  const [rostered, entries] = await Promise.all([
    readRosteredWeeks(reportsDocClient, reportsTableName, storeId, orgId, weekStarts),
    // A record's shift can start the day before its date or end the day after, so one day either side
    readClockEntries({ storeId, orgId, from: addDays(from, -1), to: addDays(lastDay, 1) }),
  ]);
  const now = Date.now();

  res.set("Cache-Control", "no-store");
  res.json({
    from,
    weekStarts,
    // Null when the store has no state: clock times can't be costed then
    timeZone: storeTimeZone(store),
    serverTime: new Date(now).toISOString(),
    // Only what the wage estimate needs. No sick call notes, no who recorded them, no who published.
    rosterWeeks: rostered.weeks,
    shifts: rostered.shifts,
    notPublished: rostered.notPublished,
    // Never the kiosk ids or punch list: the times in force (corrected ones once corrected) and what a manager has to
    // decide. Who corrected what, and why, stays on the Clock times page.
    records: entries.map(({ record }) => ({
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
        notWorked: record.notWorked,
        added: record.added,
      })),
    // What was decided only: no reasons, no who decided
    decisions: entries
      .flatMap((entry) => entry.decisions)
      .map((decision) => ({ timeId: decision.timeId, kind: decision.kind, choice: decision.choice, finishAt: decision.finishAt })),
  });
});

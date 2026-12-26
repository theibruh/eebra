import { Router } from "express";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { RosterShiftRecord, ShiftTemplateRecord, StaffRecord } from "@eebra/core/types";
import { planStandingFill, planLastWeekCopy, FILL_SOURCES, type FillSource, type SkippedShift } from "@eebra/core/standing-shifts";
import { staffWageExtrasOf } from "@eebra/core/staff-wage-settings";
import { copiedBreaks } from "@eebra/core/shift-breaks";
import { addDays } from "@eebra/core/roster-week";
import { copiedArea, defaultArea } from "@eebra/core/job-areas";
import { ONE_OFF_NAME } from "@eebra/core/one-off-shift";
import { activityOf } from "@eebra/core/activity";
import { activityPut, saveTogether } from "../activity-log";
import { readGatedStore } from "../middleware/store-gate";
import { readBrowserToday } from "../browser-today";
import { unknownKey } from "../route-helpers";
import {
  rosterDocClient,
  rosterTableName,
  rosterHeaderKey,
  rosterShiftKey,
  LOCKED_MESSAGE,
  CLASH_MESSAGE,
  STATUS_NAME,
  NOT_LOCKED,
  headerTouch,
  conditionFailedAt,
  isTransactionClash,
  queryEvery,
  toShiftView,
  storeToday,
  checkWeekStart,
  readWeekAndAround,
} from "./roster-store";

// Filling a week from usual shifts or the week before.

export const rosterFillRouter = Router({ mergeParams: true });

// How many shift writes run at once during a fill
const FILL_WRITE_BATCH = 10;
// How many times one fill write is tried when another edit to the week lands at the same moment
const FILL_CLASH_ATTEMPTS = 3;

function isFillSource(value: unknown): value is FillSource {
  return FILL_SOURCES.some((source) => source === value);
}

// Writes one filled shift only while the cell is empty and the week is not locked. Another edit to the week
// at the same moment can make DynamoDB refuse the write, so that is tried again a couple of times.
async function writeFilledShift(
  storePartition: string,
  weekStart: string,
  shiftRecord: RosterShiftRecord,
): Promise<"added" | "filled" | "locked"> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rosterDocClient.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              ConditionCheck: {
                TableName: rosterTableName,
                Key: { PK: storePartition, SK: rosterHeaderKey(weekStart) },
                ConditionExpression: NOT_LOCKED,
                ExpressionAttributeNames: STATUS_NAME,
                ExpressionAttributeValues: { ":locked": "locked" },
              },
            },
            { Put: { TableName: rosterTableName, Item: shiftRecord, ConditionExpression: "attribute_not_exists(PK)" } },
          ],
        }),
      );
      return "added";
    } catch (caught) {
      if (conditionFailedAt(caught, 0)) return "locked";
      // A shift assigned to this cell meanwhile is kept as it is
      if (conditionFailedAt(caught, 1)) return "filled";
      if (isTransactionClash(caught) && attempt < FILL_CLASH_ATTEMPTS) continue;
      throw caught;
    }
  }
}

// Copies each person's standing shifts, or the shifts of the week before (from: "lastWeek"), into the week's empty cells,
// from tomorrow on. Shifts already there are never replaced, and a shift is skipped for the same reasons Suggest cheapest roster would not use it (planStandingFill):
// time off approved or waiting, availability, day off, max hours, an overlap, or a must fix roster rule. Returns what
// was added and what was skipped, with why. Another manager's edit to a different day in the same second is not seen,
// so the week can still end up past someone's hours; the roster shows that as a warning, as for any edit.
rosterFillRouter.post("/:weekStart/fill", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;

  const body: unknown = req.body;
  const rawToday = typeof body === "object" && body !== null ? (body as Record<string, unknown>).today : undefined;
  const todayReading = readBrowserToday(rawToday);
  if ("error" in todayReading) {
    res.status(400).json({ error: todayReading.error });
    return;
  }

  // Missing means standing shifts, as a page opened before there was a choice sends it
  const extra = unknownKey(body as Record<string, unknown>, ["today", "from"]);
  if (extra !== null) {
    res.status(400).json({ error: `Unknown field: ${extra}` });
    return;
  }
  const from = (body as { from?: unknown }).from ?? "standing";
  if (!isFillSource(from)) {
    res.status(400).json({ error: "from must be standing or lastWeek" });
    return;
  }

  const store = readGatedStore(res);
  const storePartition = `STORE#${store.storeId}`;
  // Read as they are right now, so a shift or a time off answer saved a moment ago counts
  const [around, staffItems, templateItems] = await Promise.all([
    readWeekAndAround(storePartition, weekStart, true),
    queryEvery<StaffRecord>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": "STAFF#" },
      ConsistentRead: true,
    }),
    queryEvery<ShiftTemplateRecord>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": "TEMPLATE#" },
    }),
  ]);

  if (around.header?.status === "locked") {
    res.status(409).json({ error: LOCKED_MESSAGE });
    return;
  }

  const templates = new Map(templateItems.map((template) => [template.templateId, template]));
  const planInput = {
    weekStart,
    // The browser's day can be one behind, so a day that has passed at the store is never filled
    today: storeToday(store) > todayReading.today ? storeToday(store) : todayReading.today,
    awardCode: store.awardCode ?? null,
    openingHours: store.openingHours ?? null,
    people: staffItems.map((member) => {
      const extras = staffWageExtrasOf(member);
      return {
        staffId: member.staffId,
        standingShifts: member.standingShifts,
        dateOfBirth: member.dateOfBirth,
        employmentType: member.employmentType ?? null,
        maxWeeklyHours: member.maxWeeklyHours ?? null,
        isShiftworker: extras.isShiftworker,
        dayOffPattern: extras.dayOffPattern,
      };
    }),
    templates,
    shifts: [...around.shifts, ...around.otherShifts],
    timeOff: around.timeOff,
    availability: around.availability,
  };
  const plan = from === "standing" ? planStandingFill(planInput) : planLastWeekCopy({ ...planInput, lastWeek: around.otherShifts });

  // A copied week keeps where people worked. Any other shift goes where the saved shift or the person belongs.
  const lastWeekArea = new Map(from === "lastWeek" ? around.otherShifts.map((shift) => [`${addDays(shift.date, 7)}|${shift.staffId}`, shift.area?.areaId]) : []);
  const worksIn = new Map(staffItems.map((member) => [member.staffId, member.areaIds]));
  const areaFor = (planned: { date: string; staffId: string; templateId: string | null }) =>
    store.areas?.find((area) => area.areaId === lastWeekArea.get(`${planned.date}|${planned.staffId}`)) ??
    defaultArea(store.areas, templates.get(planned.templateId ?? "")?.areaId, worksIn.get(planned.staffId));

  const skipped: SkippedShift[] = [...plan.skipped];
  const added: RosterShiftRecord[] = [];
  // Set when the week is locked part way through a fill, which stops the rest
  let lockedPartWay = false;
  if (plan.add.length > 0) {
    const stamp = new Date().toISOString();
    try {
      // The history gets the fill as it starts, in the write every filled shift waits for, so shifts are never
      // added without it. The shifts themselves are separate writes (a big week is past one transaction's limit).
      await saveTogether([
        { Update: headerTouch(storePartition, weekStart, req.auth!.orgId, store.storeId, stamp) },
        activityPut(req.auth!, store, activityOf.weekFilled(weekStart, plan.add.length, stamp, from), stamp),
      ]);
    } catch (caught) {
      if (conditionFailedAt(caught, 0)) {
        res.status(409).json({ error: LOCKED_MESSAGE });
        return;
      }
      if (isTransactionClash(caught)) {
        res.status(409).json({ error: CLASH_MESSAGE });
        return;
      }
      throw caught;
    }

    // A few writes at a time. Each only lands if the cell is still empty, so a shift assigned meanwhile is kept,
    // and only while the week is not locked.
    for (let start = 0; start < plan.add.length && !lockedPartWay; start += FILL_WRITE_BATCH) {
      const batch = plan.add.slice(start, start + FILL_WRITE_BATCH);
      await Promise.all(
        batch.map(async (planned) => {
          const { shift: filling } = planned;
          const shiftRecord: RosterShiftRecord = {
            PK: storePartition,
            SK: rosterShiftKey(weekStart, planned.date, planned.staffId),
            orgId: req.auth!.orgId,
            storeId: store.storeId,
            weekStart,
            date: planned.date,
            staffId: planned.staffId,
            templateId: planned.templateId,
            templateName: planned.templateName ?? templates.get(planned.templateId ?? "")?.name ?? ONE_OFF_NAME,
            startTime: filling.startTime,
            endTime: filling.endTime,
            unpaidBreakMinutes: filling.unpaidBreakMinutes,
            ...copiedBreaks(filling),
            ...copiedArea({ area: areaFor(planned) }),
            createdAt: stamp,
            updatedAt: stamp,
          };
          const outcome = await writeFilledShift(storePartition, weekStart, shiftRecord);
          if (outcome === "added") added.push(shiftRecord);
          else if (outcome === "locked") lockedPartWay = true;
          else skipped.push({ date: planned.date, staffId: planned.staffId, templateId: planned.templateId, reason: "filled" });
        }),
      );
    }
  }

  // Some boxes were taken or the week was locked meanwhile, so say how many really went in
  if (added.length < plan.add.length) {
    const doneAt = new Date().toISOString();
    try {
      await saveTogether([activityPut(req.auth!, store, activityOf.weekFillShort(weekStart, added.length, plan.add.length, doneAt), doneAt)]);
    } catch (caught) {
      // The shifts are saved and the fill itself is on the history, so the answer must not turn into an error
      console.error("Could not record a short fill", caught instanceof Error ? caught.name : "unknown");
    }
  }

  if (lockedPartWay) {
    res.status(409).json({
      error: `This week was locked during the fill, after ${added.length} shifts were added. Reload to see them`,
    });
    return;
  }
  res.json({ added: added.map(toShiftView), skipped });
});

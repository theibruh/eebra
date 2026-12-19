import { Router } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand, type QueryCommandInput } from "@aws-sdk/lib-dynamodb";
import type { RosterShiftRecord, StaffRecord, StoreRecord } from "@eebra/core/types";
import type { AttentionShift, AttentionStaff, AttentionStoreInput } from "@eebra/core/attention";
import { addDays, weekStartFor } from "@eebra/core/roster-week";
import { classificationForStore } from "@eebra/core/staff-wage-settings";
import { normalizeStandingShifts } from "@eebra/core/standing-shifts";
import { readBrowserToday } from "../browser-today";

const attentionDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const attentionTableName = process.env.EEBRA_TABLE_NAME!;

// Stores created before the setting existed read as Monday
const DEFAULT_WEEK_START_DAY = 1;

// Follows every page, so a big partition never drops items
async function queryAll<Item>(input: QueryCommandInput): Promise<Item[]> {
  const items: Item[] = [];
  let resumeKey: Record<string, unknown> | undefined;
  do {
    const page = await attentionDocClient.send(new QueryCommand({ ...input, ExclusiveStartKey: resumeKey }));
    items.push(...((page.Items ?? []) as Item[]));
    resumeKey = page.LastEvaluatedKey;
  } while (resumeKey);
  return items;
}

// Raw data for one store: staff, and every shift from three weeks before this week to the end of the week after
// next. Cover needs the day before this week; the roster rule warnings need the same history the roster page reads.
async function loadStore(store: StoreRecord, today: string): Promise<AttentionStoreInput> {
  const weekStartDay = store.weekStartDay ?? DEFAULT_WEEK_START_DAY;
  const thisWeekStart = weekStartFor(today, weekStartDay);
  const storePartition = `STORE#${store.storeId}`;

  const [staffItems, rosterItems] = await Promise.all([
    queryAll<StaffRecord>({
      TableName: attentionTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :staffPrefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":staffPrefix": "STAFF#" },
    }),
    // One key range across six weeks. It starts at the first key of the week three weeks back, and "$" sorts
    // straight after "#", so it ends after every key of the week after next.
    queryAll<RosterShiftRecord>({
      TableName: attentionTableName,
      KeyConditionExpression: "PK = :storePartition AND SK BETWEEN :fromKey AND :toKey",
      ExpressionAttributeValues: {
        ":storePartition": storePartition,
        ":fromKey": `ROSTER#${addDays(thisWeekStart, -21)}`,
        ":toKey": `ROSTER#${addDays(thisWeekStart, 14)}$`,
      },
    }),
  ]);

  const staff: AttentionStaff[] = staffItems.map((member) => ({
    staffId: member.staffId,
    fullName: member.fullName,
    maxWeeklyHours: member.maxWeeklyHours,
    employmentType: member.employmentType ?? null,
    hasClassification: classificationForStore(member.classification, store.awardCode ?? null) !== null,
    dateOfBirth: member.dateOfBirth,
    startDate: member.startDate ?? null,
    isShiftworker: member.isShiftworker === true,
    hasStandingShifts: Object.values(normalizeStandingShifts(member.standingShifts)).some((templateId) => templateId !== null),
  }));
  // Week headers sit in the same range but have no staffId
  const shifts: AttentionShift[] = rosterItems
    .filter((item) => typeof item.staffId === "string")
    .map((item) => ({
      staffId: item.staffId,
      date: item.date,
      startTime: item.startTime,
      endTime: item.endTime,
      unpaidBreakMinutes: item.unpaidBreakMinutes,
    }));

  return {
    storeId: store.storeId,
    name: store.name,
    weekStartDay,
    openingHours: store.openingHours ?? null,
    hasAward: (store.awardCode ?? null) !== null && (store.jurisdiction ?? null) !== null,
    awardCode: store.awardCode ?? null,
    staff,
    shifts,
  };
}

export const attentionRouter = Router();

// Returns raw data only. collectAttention in @eebra/core decides what needs attention, in the browser.
attentionRouter.get("/", async (req, res) => {
  const caller = req.auth!;
  if (caller.role !== "owner" && caller.role !== "manager") {
    res.status(403).json({ error: "Only owners and managers can see this" });
    return;
  }

  const todayReading = readBrowserToday(req.query.today);
  if ("error" in todayReading) {
    res.status(400).json({ error: todayReading.error });
    return;
  }
  const { today } = todayReading;

  // The org always comes from the token. Managers only see the stores they were given.
  const orgStores = await queryAll<StoreRecord>({
    TableName: attentionTableName,
    KeyConditionExpression: "PK = :orgPartition AND begins_with(SK, :storePrefix)",
    ExpressionAttributeValues: { ":orgPartition": `ORG#${caller.orgId}`, ":storePrefix": "STORE#" },
  });
  const visibleStores =
    caller.role === "owner" ? orgStores : orgStores.filter((store) => caller.storeIds.includes(store.storeId));

  const stores = await Promise.all(visibleStores.map((store) => loadStore(store, today)));
  stores.sort((left, right) => left.name.localeCompare(right.name));
  res.json({ today, stores });
});

import type { AvailabilityRecord } from "@eebra/core/staff-availability";
import { isActiveStatus, type StaffRequestRecord } from "@eebra/core/staff-requests";
import { Router } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand, type QueryCommandInput } from "@aws-sdk/lib-dynamodb";
import type { AuthenticatedContext, RosterRecord, RosterShiftRecord, ShiftTemplateRecord, StaffRecord, StoreRecord } from "@eebra/core/types";
import type { AttentionShift, AttentionStaff, AttentionStoreInput, AttentionWeekStatus } from "@eebra/core/attention";
import { publishedChanges } from "@eebra/core/roster-lifecycle";
import { addDays, weekStartFor } from "@eebra/core/roster-week";
import { certificateState } from "@eebra/core/certificates";
import { onNow } from "@eebra/core/on-now";
import { storeTimeZone } from "@eebra/core/kiosk";
import { payChangesAround } from "@eebra/core/pay-changes";
import { measureShift } from "@eebra/core/shift-math";
import { classificationForStore, staffWageExtrasOf } from "@eebra/core/staff-wage-settings";
import { normalizeStandingShifts } from "@eebra/core/standing-shifts";
import { decisionGsiKey } from "@eebra/core/clock-inbox";
import { isStaleOpen } from "@eebra/core/clock-times";
import { ownItemRuling } from "../activity-log";
import { readBrowserToday } from "../browser-today";
import { listLiveStores } from "../live-stores";
import { readPointedRecords } from "./inbox";
import { offerStarted } from "@eebra/core/shift-offers";
import { readClockEntries } from "../clock-records";
import { readOffersFrom, storeNow } from "../shift-offer-store";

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
async function loadStore(store: StoreRecord, today: string, withSetup: boolean, caller: AuthenticatedContext): Promise<AttentionStoreInput> {
  const weekStartDay = store.weekStartDay ?? DEFAULT_WEEK_START_DAY;
  const storeDay = storeNow(store).date;
  const lastNight = addDays(storeDay, -1);
  const thisWeekStart = weekStartFor(today, weekStartDay);
  const storePartition = `STORE#${store.storeId}`;

  const [staffItems, rosterItems, requestItems, availabilityItems, setupFound, waitingClockNotes, kiosks, templates, openRecords, offers, clockEntries] = await Promise.all([
    queryAll<StaffRecord>({
      TableName: attentionTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :staffPrefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":staffPrefix": "STAFF#" },
    }),
    // One key range across six weeks. It starts at the first key of the week three weeks back, and "$" sorts
    // straight after "#", so it ends after every key of the week after next.
    queryAll<RosterShiftRecord | RosterRecord>({
      TableName: attentionTableName,
      KeyConditionExpression: "PK = :storePartition AND SK BETWEEN :fromKey AND :toKey",
      ExpressionAttributeValues: {
        ":storePartition": storePartition,
        ":fromKey": `ROSTER#${addDays(thisWeekStart, -21)}`,
        ":toKey": `ROSTER#${addDays(thisWeekStart, 14)}$`,
      },
    }),
    // Time off requests that started up to a year before today or later. The ones nobody has answered are counted.
    queryAll<StaffRequestRecord>({
      TableName: attentionTableName,
      KeyConditionExpression: "PK = :storePartition AND SK BETWEEN :fromKey AND :toKey",
      ExpressionAttributeValues: {
        ":storePartition": storePartition,
        ":fromKey": `REQUEST#${addDays(today, -396)}`,
        ":toKey": "REQUEST#9999-12-31#~",
      },
    }),
    // Weekly availability changes, a handful per person at most
    queryAll<AvailabilityRecord>({
      TableName: attentionTableName,
      KeyConditionExpression: "PK = :storePartition AND SK BETWEEN :fromKey AND :toKey",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":fromKey": "AVAIL#", ":toKey": "AVAIL#~" },
    }),
    // The Get started checklist only: is there any shift template, and was any roster ever published here
    withSetup ? readSetupFacts(storePartition) : Promise.resolve(null),
    // Kiosk clock times waiting for a decision: the small index only those notes carry, who they are about only
    queryAll<{ staffId: string; timeSK: string; kind: string }>({
      TableName: attentionTableName,
      IndexName: "gsi1",
      KeyConditionExpression: "GSI1PK = :waiting",
      ExpressionAttributeValues: { ":waiting": decisionGsiKey(store.storeId) },
      ProjectionExpression: "staffId, timeSK, #kind",
      ExpressionAttributeNames: { "#kind": "kind" },
    }),
    // Clock in tablets, at most 50 small records, for the offer to set one up
    queryAll<{ revokedAt?: string | null }>({
      TableName: attentionTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :kioskPrefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":kioskPrefix": "KIOSK#" },
      ProjectionExpression: "revokedAt",
    }),
    // For the hours a week of standing shifts comes to
    queryAll<ShiftTemplateRecord>({
      TableName: attentionTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :templatePrefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":templatePrefix": "TEMPLATE#" },
    }),
    // Who is clocked in now, to spot a clock out forgotten for 16 hours
    readPointedRecords(store.storeId),
    readOffersFrom(store.storeId, storeDay),
    // Yesterday's and today's clock times, with a manager's corrections, to see who came
    readClockEntries({ storeId: store.storeId, orgId: store.orgId, from: lastNight, to: storeDay }),
  ]);
  // A forgotten clock out gets its note when the inbox, or the person's next kiosk tap, closes it. Until then it is
  // counted here, so the Dashboard says so the first time a manager looks. One with its note already isn't counted twice.
  const forgotten = openRecords.filter(
    (record) => isStaleOpen(record, Date.now()) && !waitingClockNotes.some((note) => note.timeSK === record.SK && note.kind === "missingClockOut"),
  );
  // What a manager can't decide because it is their own is waiting for the owner, not for them
  const callerDecides = (item: { staffId: string; createdByUserId?: string; createdByManager?: boolean }) =>
    ownItemRuling(caller, { storeId: store.storeId, staffId: item.staffId, askedByUserId: item.createdByManager === false ? item.createdByUserId : null }).allowed;
  const waitingAvailability = availabilityItems.filter((item) => item.status === "pending" && callerDecides(item));
  // The same window as the requests inbox: nothing that ended over 30 days ago
  const waitingRequests = requestItems.filter((item) => item.status === "pending" && item.endDate >= addDays(today, -30) && callerDecides(item));

  const templateMinutes = new Map(
    templates.map((template) => [template.templateId, measureShift(template.startTime, template.endTime, template.unpaidBreakMinutes).paidMinutes]),
  );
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
    standingMinutes: Object.values(normalizeStandingShifts(member.standingShifts)).reduce((sum, templateId) => sum + (templateMinutes.get(templateId ?? "") ?? 0), 0),
  }));
  const awardCode = store.awardCode ?? null;
  const payChanges = payChangesAround(
    { awardCode, weekStartDay },
    staffItems.map((member) => ({
      ...staffWageExtrasOf(member),
      staffId: member.staffId,
      fullName: member.fullName,
      dateOfBirth: member.dateOfBirth,
      employmentType: member.employmentType ?? null,
      classification: classificationForStore(member.classification, awardCode),
      startDate: member.startDate ?? null,
      standingShifts: normalizeStandingShifts(member.standingShifts),
    })),
    today,
  );
  // Week headers sit in the same range but have no staffId
  const shiftRecords = rosterItems.filter((item): item is RosterShiftRecord => "staffId" in item && typeof item.staffId === "string");
  const shifts: AttentionShift[] = shiftRecords
    .map((item) => ({
      staffId: item.staffId,
      date: item.date,
      startTime: item.startTime,
      endTime: item.endTime,
      unpaidBreakMinutes: item.unpaidBreakMinutes,
      breaks: item.breaks,
      ...(item.absence ? { absent: true } : {}),
    }));

  const hasKiosk = kiosks.some((kiosk) => !kiosk.revokedAt);
  const zone = storeTimeZone(store);
  const isNow = (shift: { date: string }) => shift.date === storeDay || shift.date === lastNight;
  const headersNow = new Set([lastNight, storeDay].map((date) => `ROSTER#${weekStartFor(date, weekStartDay)}`));
  const here =
    hasKiosk && zone
      ? onNow({
          timeZone: zone,
          nowMillis: Date.now(),
          staff: staffItems,
          open: openRecords,
          clocked: clockEntries.map(({ record }) => ({ staffId: record.staffId, date: record.date, outAt: record.outAt, notWorked: record.notWorked === true })),
          draft: shiftRecords.filter(isNow),
          published: rosterItems.flatMap((item) => (!("staffId" in item) && headersNow.has(item.SK) ? ((item as RosterRecord).published?.shifts ?? []).filter(isNow) : [])),
          isAway: (staffId, date) => requestItems.some((item) => item.staffId === staffId && item.status === "approved" && item.startDate <= date && item.endDate >= date),
        })
      : null;

  // This week and next week's status, and how many changes staff can't see yet. A week never started has no header.
  const weeks: AttentionWeekStatus[] = [];
  for (const weekStart of [thisWeekStart, addDays(thisWeekStart, 7)]) {
    const header = rosterItems.find((item): item is RosterRecord => item.SK === `ROSTER#${weekStart}`);
    if (!header) continue;
    const weekShifts = shiftRecords.filter((item) => item.weekStart === weekStart);
    weeks.push({
      weekStart,
      status: header.status,
      unpublishedChanges: header.published ? publishedChanges(header.published.shifts, weekShifts).length : 0,
    });
  }

  // A week published before publish history existed has no history record, so its header counts too
  const setup = setupFound
    ? {
        hasShiftTemplates: setupFound.hasShiftTemplates,
        hasPublished:
          setupFound.hasPublishRecord || rosterItems.some((item) => !("staffId" in item) && item.status !== undefined && item.status !== "draft"),
      }
    : undefined;

  return {
    ...(setup ? { setup } : {}),
    storeId: store.storeId,
    name: store.name,
    weekStartDay,
    weeks,
    openingHours: store.openingHours ?? null,
    hasAward: (store.awardCode ?? null) !== null && (store.jurisdiction ?? null) !== null,
    awardCode: store.awardCode ?? null,
    staff,
    shifts,
    payChanges,
    pendingRequests: {
      count: waitingRequests.length,
      shortNoticeCount: waitingRequests.filter((item) => item.shortNotice).length,
    },
    // Time off and availability that roster shifts are checked against. From the night before the week, since that shift can run into its first morning
    timeOff: requestItems
      .filter((item) => isActiveStatus(item.status) && item.endDate >= addDays(thisWeekStart, -1))
      .map((item) => ({
        requestId: item.requestId,
        staffId: item.staffId,
        kind: item.kind,
        startDate: item.startDate,
        endDate: item.endDate,
        status: item.status,
        shortNotice: item.shortNotice,
      })),
    availability: availabilityItems
      .filter((item) => item.status === "approved")
      .map((item) => ({ staffId: item.staffId, effectiveFrom: item.effectiveFrom, days: item.days })),
    pendingAvailability: {
      count: waitingAvailability.length,
      shortNoticeCount: waitingAvailability.filter((item) => item.shortNotice).length,
    },
    pendingClockDecisions: [...waitingClockNotes, ...forgotten].filter((item) => callerDecides({ staffId: item.staffId })).length,
    pendingShiftAsks: offers.filter(
      (offer) =>
        offer.status === "open" &&
        !offerStarted({ date: offer.date, startTime: offer.shift.startTime }, storeNow(store)) &&
        (offer.owner === null || callerDecides({ staffId: offer.owner.staffId })) &&
        // Someone deleted since can't be given it, and the caller can't give it to themselves
        offer.asks.some((ask) => staffItems.some((member) => member.staffId === ask.staffId) && callerDecides({ staffId: ask.staffId })),
    ).length,
    hasKiosk,
    onNow: here,
    // Only the ones that need something, so nothing else about a person is sent. A day early, since the browser's date decides.
    certificates: staffItems.flatMap((member) =>
      (member.certificates ?? [])
        .filter((one) => certificateState(one, addDays(today, 1)) !== "fine")
        .map((one) => ({ ...one, staffId: member.staffId, fullName: member.fullName })),
    ),
  };
}

// One key read at most for each: Limit 1 with only the key returned
async function readSetupFacts(storePartition: string): Promise<{ hasShiftTemplates: boolean; hasPublishRecord: boolean }> {
  const firstWith = async (prefix: string) => {
    const page = await attentionDocClient.send(
      new QueryCommand({
        TableName: attentionTableName,
        KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
        ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": prefix },
        ProjectionExpression: "SK",
        Limit: 1,
      }),
    );
    return (page.Items ?? []).length > 0;
  };
  const [hasShiftTemplates, hasPublishRecord] = await Promise.all([firstWith("TEMPLATE#"), firstWith("PUBLISH#")]);
  return { hasShiftTemplates, hasPublishRecord };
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
  const orgStores = await listLiveStores(caller.orgId);
  const visibleStores =
    caller.role === "owner" ? orgStores : orgStores.filter((store) => caller.storeIds.includes(store.storeId));

  // Only owners get the Get started checklist, and only until they finish or hide it
  const withSetup = caller.role === "owner" && !caller.seenTips.includes("gettingStarted");
  const stores = await Promise.all(visibleStores.map((store) => loadStore(store, today, withSetup, caller)));
  stores.sort((left, right) => left.name.localeCompare(right.name));
  res.json({ today, stores });
});

import { liveAreaIds, type JobArea } from "@eebra/core/job-areas";
import { Router, type Response } from "express";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import { WEEKDAY_KEYS, type FormerStaffRecord, type ShiftTemplateRecord, type StaffRecord, type StandingShifts } from "@eebra/core/types";
import { normalizeStandingShifts } from "@eebra/core/standing-shifts";
import { addDays, WEEKDAY_NAMES } from "@eebra/core/roster-week";
import { formatClockTime } from "@eebra/core/shift-math";
import { holdsAtLeast, queryAllPages } from "../query-pages";
import { closeWithoutClockOutItems, type ClockRecord } from "./kiosk";
import { activityOf, changedFieldLabels } from "@eebra/core/activity";
import { staffLevelWords, staffPayWords } from "@eebra/core/staff-pay-words";
import { MANAGER_LINK_MESSAGE, OWN_ACCESS_MESSAGE, OWN_PAY_DETAILS_MESSAGE } from "@eebra/core/manager-access";
import { ADMIN_GONE_REFUSAL, activityPut, adminAccessCheck, adminAccessGone, ownItemRuling, saveTogether, type TransactItem } from "../activity-log";
import { requireStoreAccess, readGatedStore } from "../middleware/store-gate";
import { AWARD_LABELS } from "@eebra/core/store-wage-settings";
import {
  NO_WAGE_EXTRAS,
  WAGE_EXTRA_KEYS,
  checkStartAfterBirth,
  mergeStaffWageExtras,
  staffWageExtrasOf,
  type StaffClassification,
  type StaffWageContext,
} from "@eebra/core/staff-wage-settings";
import type { AwardCode } from "@eebra/core/awards/award-types";
import { STORE_STAFF_CEILING, SUPPORT_EMAIL } from "@eebra/core/constants";
import { NO_ACCESS, accessViewOf, readLinkedLogins, refusedAt, removeStaffAccess } from "../staff-logins";
import {
  staffDocClient,
  staffTableName,
  toStaffView,
  accessOfRecord,
  storeIdFrom,
  storeAwardFrom,
  cutsOwnLink,
  isManagersLink,
  readStaffRecord,
} from "./staff-store";
import { ULID_SHAPE, OWN_OPEN_FIELDS, readStaffFields } from "./staff-fields";
import { staffAccessRouter } from "./staff-access-routes";
import { wagePersonOf } from "../worked-hours";

// A level can only be picked from the award the store pays under. Both answers are 409
// because the store's award is saved state: it may be unset, or changed since the page loaded.
function checkClassificationFitsStore(
  classification: StaffClassification | null | undefined,
  storeAwardCode: AwardCode | null,
): string | null {
  if (!classification) return null;
  if (storeAwardCode === null) {
    return "Set this store's award before picking a classification level";
  }
  if (classification.awardCode !== storeAwardCode) {
    return `This store pays under the ${AWARD_LABELS[storeAwardCode]}. Reload and pick a level from that award`;
  }
  return null;
}

// The ids of every shift template in the store, to check a standing shift points at a real one
async function loadTemplateIds(storeId: string): Promise<Set<string>> {
  const found = new Set<string>();
  let resumeKey: Record<string, unknown> | undefined;
  do {
    const page = await staffDocClient.send(
      new QueryCommand({
        TableName: staffTableName,
        KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :templatePrefix)",
        ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":templatePrefix": "TEMPLATE#" },
        ProjectionExpression: "templateId",
        ExclusiveStartKey: resumeKey,
      }),
    );
    for (const item of page.Items ?? []) found.add(item.templateId as string);
    resumeKey = page.LastEvaluatedKey;
  } while (resumeKey);
  return found;
}

// Someone's standing shifts in words, like "Mon Open 9:00am to 5:00pm". Only asked for when they are deleted.
async function usualShiftsOf(storeId: string, standing: StandingShifts): Promise<string | null> {
  if (WEEKDAY_KEYS.every((key) => standing[key] === null)) return null;
  const templates = await queryAllPages<ShiftTemplateRecord>(staffDocClient, {
    TableName: staffTableName,
    KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :templatePrefix)",
    ExpressionAttributeValues: { ":storePartition": `STORE#${storeId}`, ":templatePrefix": "TEMPLATE#" },
  });
  const byId = new Map(templates.map((one) => [one.templateId, one]));
  return (
    WEEKDAY_KEYS.flatMap((key) => {
      const shift = byId.get(standing[key] ?? "");
      return shift ? [`${WEEKDAY_NAMES[Number(key) - 1]!.slice(0, 3)} ${shift.name} ${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}`] : [];
    }).join(", ") || null
  );
}

function wageContextFrom(res: Response, employmentType: StaffWageContext["employmentType"], dateOfBirth: string): StaffWageContext {
  return {
    storeAwardCode: storeAwardFrom(res),
    // Stores made before week start days existed read as Monday
    storeWeekStartDay: readGatedStore(res).weekStartDay ?? 1,
    employmentType,
    dateOfBirth,
  };
}

// Earliest date this person is rostered on, today or later, or null when they have none.
// Today is the UTC date: Australia is ahead of UTC, so this never skips a local today.
async function findUpcomingShiftDate(storeId: string, staffId: string): Promise<string | null> {
  const today = new Date().toISOString().slice(0, 10);
  // Any week that holds today or a later day starts no earlier than six days ago
  const earliestWeekKey = `ROSTER#${addDays(today, -6)}`;
  let earliestFound: string | null = null;
  let resumeKey: Record<string, unknown> | undefined;

  do {
    const page = await staffDocClient.send(
      new QueryCommand({
        TableName: staffTableName,
        // "ROSTER$" sorts straight after every "ROSTER#" key, so this covers all later weeks
        KeyConditionExpression: "PK = :storePartition AND SK BETWEEN :fromKey AND :toKey",
        // A shift assigned a moment ago must still block the delete
        ConsistentRead: true,
        // Week headers have no staffId, so the filter drops them too
        FilterExpression: "staffId = :staffId AND #shiftDate >= :today",
        // "date" is a DynamoDB reserved word, so it needs an alias
        ExpressionAttributeNames: { "#shiftDate": "date" },
        ExpressionAttributeValues: {
          ":storePartition": `STORE#${storeId}`,
          ":fromKey": earliestWeekKey,
          ":toKey": "ROSTER$",
          ":staffId": staffId,
          ":today": today,
        },
        ProjectionExpression: "#shiftDate",
        ExclusiveStartKey: resumeKey,
      }),
    );
    for (const item of page.Items ?? []) {
      const shiftDate = item.date as string;
      if (earliestFound === null || shiftDate < earliestFound) earliestFound = shiftDate;
    }
    resumeKey = page.LastEvaluatedKey;
  } while (resumeKey);

  return earliestFound;
}

const AREA_GONE_MESSAGE = "One of those areas is not in this store any more. Reload and try again";

function namesUnknownArea(areaIds: readonly string[] | undefined, store: { areas?: JobArea[] }): boolean {
  return areaIds !== undefined && liveAreaIds(areaIds, store.areas).length < areaIds.length;
}

export const staffRouter = Router({ mergeParams: true });
staffRouter.use(requireStoreAccess);

staffRouter.get("/", async (req, res) => {
  const records = await queryAllPages<StaffRecord>(staffDocClient, {
    TableName: staffTableName,
    KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :staffPrefix)",
    ExpressionAttributeValues: {
      ":storePartition": `STORE#${storeIdFrom(res)}`,
      ":staffPrefix": "STAFF#",
    },
  });
  const logins = await readLinkedLogins(req.auth!.orgId, records);
  res.json({
    staff: records.map((record) =>
      toStaffView(record, readGatedStore(res), record.userId ? accessViewOf(logins.get(record.userId)) : NO_ACCESS),
    ),
  });
});

staffRouter.post("/", async (req, res) => {
  const outcome = readStaffFields(req.body);
  if (!outcome.ok) {
    res.status(400).json({ error: outcome.message });
    return;
  }
  if (outcome.fields.standingShifts !== undefined) {
    res.status(400).json({ error: "Add the person first, then set their standing shifts" });
    return;
  }
  const { fullName, dateOfBirth, employmentType } = outcome.fields;
  if (fullName === undefined || dateOfBirth === undefined || employmentType === undefined) {
    res.status(400).json({ error: "Full name, date of birth and employment type are required" });
    return;
  }
  const startDate = outcome.fields.startDate ?? null;
  const startProblem = checkStartAfterBirth(startDate, dateOfBirth);
  if (startProblem) {
    res.status(400).json({ error: startProblem });
    return;
  }
  const classification = outcome.fields.classification ?? null;
  const awardProblem = checkClassificationFitsStore(classification, storeAwardFrom(res));
  if (awardProblem) {
    res.status(409).json({ error: awardProblem });
    return;
  }

  if (namesUnknownArea(outcome.fields.areaIds, readGatedStore(res))) {
    res.status(400).json({ error: AREA_GONE_MESSAGE });
    return;
  }

  const extrasOutcome = mergeStaffWageExtras(
    NO_WAGE_EXTRAS,
    outcome.fields,
    wageContextFrom(res, employmentType, dateOfBirth),
  );
  if (!extrasOutcome.ok) {
    res.status(extrasOutcome.status).json({ error: extrasOutcome.message });
    return;
  }

  const storeId = storeIdFrom(res);
  if (await holdsAtLeast(staffDocClient, staffTableName, `STORE#${storeId}`, "STAFF#", STORE_STAFF_CEILING)) {
    res.status(409).json({ error: `A store can have up to ${STORE_STAFF_CEILING} people. To add more, contact Eebra support at ${SUPPORT_EMAIL}` });
    return;
  }
  const staffId = ulid();
  const stamp = new Date().toISOString();
  const freshRecord: StaffRecord = {
    PK: `STORE#${storeId}`,
    SK: `STAFF#${staffId}`,
    orgId: req.auth!.orgId,
    storeId,
    staffId,
    fullName,
    dateOfBirth,
    positionTitle: outcome.fields.positionTitle ?? null,
    maxWeeklyHours: outcome.fields.maxWeeklyHours ?? null,
    employmentType,
    ...(outcome.fields.areaIds && outcome.fields.areaIds.length > 0 ? { areaIds: outcome.fields.areaIds } : {}),
    ...(outcome.fields.certificates && outcome.fields.certificates.length > 0 ? { certificates: outcome.fields.certificates } : {}),
    classificationLevel: outcome.fields.classificationLevel ?? null,
    classification,
    startDate,
    ...extrasOutcome.extras,
    contactEmail: outcome.fields.contactEmail ?? null,
    contactPhone: outcome.fields.contactPhone ?? null,
    createdAt: stamp,
    updatedAt: stamp,
  };

  await saveTogether([
    { Put: { TableName: staffTableName, Item: freshRecord, ConditionExpression: "attribute_not_exists(PK)" } },
    activityPut(req.auth!, readGatedStore(res), activityOf.staffAdded({ staffId, name: fullName }), stamp),
  ]);
  res.status(201).json(toStaffView(freshRecord, readGatedStore(res), NO_ACCESS));
});

staffRouter.patch("/:staffId", async (req, res) => {
  const staffId = req.params.staffId;
  if (!staffId || !ULID_SHAPE.test(staffId)) {
    res.status(400).json({ error: "Invalid staff id" });
    return;
  }

  const outcome = readStaffFields(req.body);
  if (!outcome.ok) {
    res.status(400).json({ error: outcome.message });
    return;
  }
  if (Object.keys(outcome.fields).length === 0) {
    res.status(400).json({ error: "Nothing to update" });
    return;
  }

  const changes = outcome.fields;
  const awardProblem = checkClassificationFitsStore(changes.classification, storeAwardFrom(res));
  if (awardProblem) {
    res.status(409).json({ error: awardProblem });
    return;
  }

  if (namesUnknownArea(changes.areaIds, readGatedStore(res))) {
    res.status(400).json({ error: AREA_GONE_MESSAGE });
    return;
  }

  const saved = await readStaffRecord(storeIdFrom(res), staffId);
  if (!saved) {
    res.status(404).json({ error: "Staff member not found" });
    return;
  }

  // The wage extras depend on the type, the start date and date of birth on each other,
  // and standing shifts merge into the saved week, so these changes
  // only write if nobody changed the saved record since it was read
  let savedStamp: string | null = null;
  if (
    "employmentType" in changes ||
    "standingShifts" in changes ||
    "startDate" in changes ||
    "dateOfBirth" in changes ||
    WAGE_EXTRA_KEYS.some((key) => key in changes)
  ) {
    const startProblem = checkStartAfterBirth(
      "startDate" in changes ? (changes.startDate ?? null) : (saved.startDate ?? null),
      changes.dateOfBirth ?? saved.dateOfBirth,
    );
    if (startProblem) {
      res.status(400).json({ error: startProblem });
      return;
    }

    // Wage extras depend on the store's award, the type and the date of birth, and some clear
    // when another changes, so the whole merged set is written back
    const extrasOutcome = mergeStaffWageExtras(
      staffWageExtrasOf(saved),
      changes,
      wageContextFrom(res, changes.employmentType ?? saved.employmentType ?? null, changes.dateOfBirth ?? saved.dateOfBirth),
    );
    if (!extrasOutcome.ok) {
      res.status(extrasOutcome.status).json({ error: extrasOutcome.message });
      return;
    }
    Object.assign(changes, extrasOutcome.extras);

    if (changes.standingShifts !== undefined) {
      // Only the days being set are checked, so a day still pointing at a deleted template can be cleared
      const newIds = Object.values(changes.standingShifts).filter((id): id is string => typeof id === "string");
      if (newIds.length > 0) {
        const templateIds = await loadTemplateIds(storeIdFrom(res));
        if (newIds.some((id) => !templateIds.has(id))) {
          res.status(400).json({ error: "That shift template is not in this store" });
          return;
        }
      }
      changes.standingShifts = { ...normalizeStandingShifts(saved.standingShifts), ...changes.standingShifts };
    }
    savedStamp = saved.updatedAt;
  }

  // What a person is paid by comes from their own entry, so a manager without admin access can only fix their own name,
  // contact details, position and hour limit. Sending the rest unchanged, as the form does, is fine.
  const savedAsRead = { ...saved, areaIds: saved.areaIds ?? [], certificates: saved.certificates ?? [], ...staffWageExtrasOf(saved), standingShifts: normalizeStandingShifts(saved.standingShifts) };
  const ruling = ownItemRuling(req.auth!, { storeId: storeIdFrom(res), staffId });
  const payChanged = changedFieldLabels(
    savedAsRead,
    Object.fromEntries(Object.entries(changes).filter(([key]) => !OWN_OPEN_FIELDS.has(key))),
    {},
    "pay",
  ).length > 0;
  if (payChanged && !ruling.allowed) {
    res.status(403).json({ error: OWN_PAY_DETAILS_MESSAGE, ownerDecides: true });
    return;
  }
  const usesAdminAccess = payChanged && ruling.usesAdminAccess;

  const setClauses = ["updatedAt = :editStamp"];
  const aliasMap: Record<string, string> = {};
  const editStamp = new Date().toISOString();
  const valueMap: Record<string, unknown> = { ":editStamp": editStamp };
  if (savedStamp !== null) valueMap[":savedStamp"] = savedStamp;

  Object.entries(outcome.fields).forEach(([fieldName, fieldValue], position) => {
    if (fieldValue === undefined) return;
    setClauses.push(`#field${position} = :value${position}`);
    aliasMap[`#field${position}`] = fieldName;
    valueMap[`:value${position}`] = fieldValue;
  });

  // The history names the fields that really changed, never their values. Settings filled in with their defaults
  // are compared as they read, so saving the form with nothing different leaves no record.
  const event = activityOf.staffEdited(savedAsRead, { ...changes }, {
    before: staffLevelWords(saved, storeAwardFrom(res)),
    after: staffLevelWords({ ...saved, ...changes } as StaffRecord, storeAwardFrom(res)),
  });
  const items: TransactItem[] = [
      {
        Update: {
          TableName: staffTableName,
          Key: { PK: `STORE#${storeIdFrom(res)}`, SK: `STAFF#${staffId}` },
          // Older records may still hold typed contract hours, which nothing reads now, so any edit tidies them away
          UpdateExpression: `SET ${setClauses.join(", ")} REMOVE contractedWeeklyHours`,
          ExpressionAttributeNames: aliasMap,
          ExpressionAttributeValues: valueMap,
          ConditionExpression:
            savedStamp === null ? "attribute_exists(PK)" : "attribute_exists(PK) AND updatedAt = :savedStamp",
        },
      },
      ...(event ? [activityPut(req.auth!, readGatedStore(res), event, editStamp, { own: ruling.own, usesAdminAccess })] : []),
      ...(usesAdminAccess ? [adminAccessCheck(req.auth!)] : []),
  ];
  try {
    await saveTogether(items);
    const changedRecord =
      (await readStaffRecord(storeIdFrom(res), staffId)) ?? ({ ...saved, ...changes, updatedAt: editStamp } as StaffRecord);
    res.json(toStaffView(changedRecord, readGatedStore(res), await accessOfRecord(req.auth!.orgId, changedRecord)));
  } catch (caught) {
    if (adminAccessGone(caught, items)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return;
    }
    if (caught instanceof TransactionCanceledException) {
      // Having just read the record, a failed check means someone changed or deleted it meanwhile
      if (savedStamp !== null || !refusedAt(caught, 0)) {
        res.status(409).json({ error: "This person was just changed somewhere else. Reload and try again" });
        return;
      }
      res.status(404).json({ error: "Staff member not found" });
      return;
    }
    throw caught;
  }
});

staffRouter.delete("/:staffId", async (req, res) => {
  const staffId = req.params.staffId;
  if (!staffId || !ULID_SHAPE.test(staffId)) {
    res.status(400).json({ error: "Invalid staff id" });
    return;
  }

  if (cutsOwnLink(req.auth!, storeIdFrom(res), staffId)) {
    res.status(403).json({ error: OWN_ACCESS_MESSAGE, ownerDecides: true });
    return;
  }

  // Deleting someone still rostered would leave shifts with no name on the grid
  const nextShiftDate = await findUpcomingShiftDate(storeIdFrom(res), staffId);
  if (nextShiftDate !== null) {
    res.status(409).json({
      error: "This person still has shifts from today on. Remove them from the roster first",
      nextShiftDate,
    });
    return;
  }

  // Their sign in goes first, so a deleted person can never still sign in
  const savedLookup = await staffDocClient.send(
    new GetCommand({
      TableName: staffTableName,
      Key: { PK: `STORE#${storeIdFrom(res)}`, SK: `STAFF#${staffId}` },
      ConsistentRead: true,
    }),
  );
  const saved = savedLookup.Item as StaffRecord | undefined;
  if (!saved) {
    res.status(404).json({ error: "Staff member not found" });
    return;
  }
  const person = { staffId, name: saved.fullName };
  if (saved.userId) {
    if (await isManagersLink(req.auth!, saved.userId)) {
      res.status(403).json({ error: MANAGER_LINK_MESSAGE, ownerDecides: true });
      return;
    }
    const removedAt = new Date().toISOString();
    const removal = await removeStaffAccess(
      req.auth!.orgId,
      { storeId: storeIdFrom(res), staffId },
      saved.userId,
      { historyItem: activityPut(req.auth!, readGatedStore(res), activityOf.signInRemoved(person), removedAt) },
    );
    if (removal === "changedMeanwhile") {
      res.status(409).json({ error: "This person's sign in was just changed somewhere else. Reload and try again" });
      return;
    }
  }

  // Someone deleted while clocked in: their open clock record is closed as missing a clock out in the same
  // write (no finish time guessed), so a manager sets it and it never stays open with nothing to close it
  const openPointer = await staffDocClient.send(
    new GetCommand({ TableName: staffTableName, Key: { PK: `STORE#${storeIdFrom(res)}`, SK: `OPENTIME#${staffId}` }, ConsistentRead: true }),
  );
  let openClockItems: ReturnType<typeof closeWithoutClockOutItems> | null = null;
  let stalePointerSK: string | null = null;
  if (openPointer.Item && typeof openPointer.Item.timeSK === "string") {
    const openLookup = await staffDocClient.send(
      new GetCommand({ TableName: staffTableName, Key: { PK: `STORE#${storeIdFrom(res)}`, SK: openPointer.Item.timeSK }, ConsistentRead: true }),
    );
    const openRecord = openLookup.Item as ClockRecord | undefined;
    if (openRecord && openRecord.status === "open") openClockItems = closeWithoutClockOutItems(openRecord, new Date().toISOString());
    else stalePointerSK = openPointer.Item.timeSK;
  }

  // Fair Work wants an employer to keep these for 7 years, so they stay with the store's records
  const now = new Date().toISOString();
  const awardCode = readGatedStore(res).awardCode ?? null;
  const former: FormerStaffRecord = {
    PK: `STORE#${storeIdFrom(res)}`,
    SK: `FORMER#${staffId}`,
    orgId: req.auth!.orgId,
    storeId: storeIdFrom(res),
    staffId,
    fullName: saved.fullName,
    dateOfBirth: saved.dateOfBirth,
    positionTitle: saved.positionTitle ?? null,
    employmentType: saved.employmentType ?? null,
    startDate: saved.startDate ?? null,
    level: staffLevelWords(saved, awardCode),
    payDetails: staffPayWords(saved, awardCode),
    usualShifts: await usualShiftsOf(storeIdFrom(res), normalizeStandingShifts(saved.standingShifts)),
    payInputs: wagePersonOf(saved, awardCode),
    createdAt: saved.createdAt,
    removedAt: now,
    removedByEmail: req.auth!.email,
  };

  try {
    // Their kiosk PIN goes in the same write. A PIN left behind would do nothing (the kiosk needs the
    // Staff list entry), but there is no reason to keep it.
    await saveTogether([
      {
        Delete: {
          TableName: staffTableName,
          Key: { PK: `STORE#${storeIdFrom(res)}`, SK: `STAFF#${staffId}` },
          // Refused if someone gave them a sign in after the read above, so no login is left pointing nowhere,
          // or changed their details, so what is kept is never older than what was saved
          ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(userId) AND updatedAt = :read",
          ExpressionAttributeValues: { ":read": saved.updatedAt },
        },
      },
      { Put: { TableName: staffTableName, Item: former } },
      { Delete: { TableName: staffTableName, Key: { PK: `STORE#${storeIdFrom(res)}`, SK: `PIN#${staffId}` } } },
      // No open record was seen. A pointer left behind with no open record goes (only that same one), and with
      // none the write is refused if they clock in at this moment, so a new record is never left with nothing
      // pointing at it
      ...(openClockItems ??
        (stalePointerSK
          ? [
              {
                Delete: {
                  TableName: staffTableName,
                  Key: { PK: `STORE#${storeIdFrom(res)}`, SK: `OPENTIME#${staffId}` },
                  ConditionExpression: "timeSK = :seenTimeSK",
                  ExpressionAttributeValues: { ":seenTimeSK": stalePointerSK },
                },
              },
            ]
          : [
              {
                ConditionCheck: {
                  TableName: staffTableName,
                  Key: { PK: `STORE#${storeIdFrom(res)}`, SK: `OPENTIME#${staffId}` },
                  ConditionExpression: "attribute_not_exists(PK)",
                },
              },
            ])),
      activityPut(req.auth!, readGatedStore(res), activityOf.staffDeleted(person), now),
    ]);
    res.status(204).end();
  } catch (caught) {
    if (caught instanceof TransactionCanceledException) {
      const stillThere = await readStaffRecord(storeIdFrom(res), staffId);
      if (stillThere) {
        const why = stillThere.userId ? "was just given a sign in" : stillThere.updatedAt !== saved.updatedAt ? "was just changed somewhere else" : "clocked in or out at that moment";
        res.status(409).json({ error: `This person ${why}. Reload and try again` });
        return;
      }
      res.status(404).json({ error: "Staff member not found" });
      return;
    }
    throw caught;
  }
});

staffRouter.use(staffAccessRouter);

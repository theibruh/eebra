import { Router } from "express";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { GetCommand, QueryCommand, TransactWriteCommand, type QueryCommandInput } from "@aws-sdk/lib-dynamodb";
import type { PublishHistoryRecord, RosterRecord, RosterShiftRecord, StaffRecord } from "@eebra/core/types";
import { addDays } from "@eebra/core/roster-week";
import { PUBLISH_HISTORY_PAGE_SIZE, buildPublishHistoryEntry, canLockWeek, publishedChanges, savedBytes, toPublishedShift } from "@eebra/core/roster-lifecycle";
import type { ChangeAgreementRecord } from "@eebra/core/my-roster";
import { activityOf } from "@eebra/core/activity";
import { UNLOCK_MESSAGE, mayUnlockWeek } from "@eebra/core/manager-access";
import { ADMIN_GONE_REFUSAL, activityPut, adminAccessCheck, adminAccessGone, saveTogether, type TransactItem } from "../activity-log";
import { readGatedStore } from "../middleware/store-gate";
import { readBrowserToday } from "../browser-today";
import { readBody } from "../route-helpers";
import {
  rosterDocClient,
  rosterTableName,
  rosterHeaderKey,
  LOCKED_MESSAGE,
  CHANGED_MESSAGE,
  CLASH_MESSAGE,
  STATUS_NAME,
  conditionFailedAt,
  isTransactionClash,
  toWeekStatusView,
  queryEvery,
  checkWeekStart,
} from "./roster-store";
import { wasRefused } from "../table-busy";

// Publish, its history, lock and unlock.

export const rosterPublishRouter = Router({ mergeParams: true });

// One per publish. Outside the ROSTER# keys, so the week load, the Dashboard and the week start day lock
// never read it. The ISO time sorts in order, so the newest is last.
function publishHistoryPrefix(weekStart: string): string {
  return `PUBLISH#${weekStart}#`;
}

// The exact shape of new Date().toISOString(), used as the "show older" cursor
const ISO_STAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// A published copy is saved on the week header, which DynamoDB caps at 400 KB. About 120 bytes a shift,
// so this leaves plenty of room (over 280 people a day in one store). Shifts with many breaks are bigger, so the
// copy is measured too.
const PUBLISH_SHIFT_CEILING = 2000;
const PUBLISH_BYTE_CEILING = 350_000;

// Reads the week header and the week's shifts in one Query (the header key starts every shift key)
async function readWeek(storePartition: string, weekStart: string) {
  const headerKey = rosterHeaderKey(weekStart);
  const items = await queryEvery<RosterRecord | RosterShiftRecord>({
    TableName: rosterTableName,
    KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :weekKey)",
    ExpressionAttributeValues: { ":storePartition": storePartition, ":weekKey": headerKey },
    ConsistentRead: true,
  });
  const header = items.find((item): item is RosterRecord => item.SK === headerKey);
  const shifts = items.filter((item): item is RosterShiftRecord => item.SK.startsWith(`${headerKey}#SHIFT#`));
  return { header, shifts };
}

// Reads { updatedAt } from a publish: the week's updatedAt as the browser saw it, null for a week never started
function readSeenWeekStamp(body: unknown): { ok: true; seen: string | null } | { ok: false; message: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, message: "Send the week's updatedAt, or null for a week with no shifts yet" };
  }
  const fields = body as Record<string, unknown>;
  const unknownKey = Object.keys(fields).find((key) => key !== "updatedAt");
  if (unknownKey !== undefined) return { ok: false, message: `Unknown field: ${unknownKey}` };
  if (fields.updatedAt === null) return { ok: true, seen: null };
  if (typeof fields.updatedAt !== "string" || fields.updatedAt.length === 0) {
    return { ok: false, message: "updatedAt must be the week's updatedAt, or null for a week with no shifts yet" };
  }
  return { ok: true, seen: fields.updatedAt };
}

// Publishes the week, or publishes the changes made since it was last published. Saves a copy of every
// shift as it is now, which is what staff will see. Refused if the week changed since the browser loaded it,
// so nobody publishes a roster they have not seen. Owners and managers can publish.
rosterPublishRouter.post("/:weekStart/publish", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  const seenReading = readSeenWeekStamp(req.body);
  if (!seenReading.ok) {
    res.status(400).json({ error: seenReading.message });
    return;
  }

  const store = readGatedStore(res);
  const storePartition = `STORE#${store.storeId}`;
  const { header, shifts } = await readWeek(storePartition, weekStart);
  if (header?.status === "locked") {
    res.status(409).json({ error: LOCKED_MESSAGE });
    return;
  }
  if ((header?.updatedAt ?? null) !== seenReading.seen) {
    res.status(409).json({ error: CHANGED_MESSAGE });
    return;
  }
  if (shifts.length > PUBLISH_SHIFT_CEILING) {
    res.status(400).json({ error: `A week can hold at most ${PUBLISH_SHIFT_CEILING} shifts to publish` });
    return;
  }

  // Names as they are now, kept on the history record so a person removed later still reads by name.
  // Only read when something changed, since a first publish lists no changes.
  const changedSincePublish = header?.published ? publishedChanges(header.published.shifts, shifts) : [];
  const staffNames = new Map<string, string>();
  if (changedSincePublish.length > 0) {
    const staffRecords = await queryEvery<Pick<StaffRecord, "staffId" | "fullName">>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :staffPrefix)",
      ExpressionAttributeValues: { ":storePartition": storePartition, ":staffPrefix": "STAFF#" },
      ProjectionExpression: "staffId, fullName",
    });
    for (const record of staffRecords) staffNames.set(record.staffId, record.fullName);
  }

  const stamp = new Date().toISOString();
  const copy = {
    at: stamp,
    byUserId: req.auth!.userId,
    byEmail: req.auth!.email,
    shifts: shifts
      .map(toPublishedShift)
      .sort((left, right) => (left.date === right.date ? left.staffId.localeCompare(right.staffId) : left.date.localeCompare(right.date))),
  };
  if (savedBytes(copy) > PUBLISH_BYTE_CEILING) {
    res.status(400).json({ error: "This week has too many shifts and breaks to publish at once" });
    return;
  }
  // A week with no shifts can be published too (for example a week the store is shut), so the header may be new
  const values: Record<string, unknown> = {
    ":published": "published",
    ":copy": copy,
    ":stamp": stamp,
    ":orgId": req.auth!.orgId,
    ":storeId": store.storeId,
    ":weekStart": weekStart,
  };
  let condition = "attribute_not_exists(PK)";
  if (seenReading.seen !== null) {
    condition = "updatedAt = :seen AND #rosterStatus <> :locked";
    values[":seen"] = seenReading.seen;
    values[":locked"] = "locked";
  }

  const history: PublishHistoryRecord = {
    PK: storePartition,
    SK: `${publishHistoryPrefix(weekStart)}${stamp}`,
    orgId: req.auth!.orgId,
    storeId: store.storeId,
    weekStart,
    ...buildPublishHistoryEntry({
      previous: header?.published?.shifts ?? null,
      current: copy.shifts,
      at: stamp,
      byUserId: req.auth!.userId,
      byEmail: req.auth!.email,
      nameOf: (staffId) => staffNames.get(staffId) ?? null,
    }),
  };

  // The header and its history record are written together or not at all, so every publish staff
  // could see has a record, and a refused publish leaves none
  try {
    await rosterDocClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: rosterTableName,
              Key: { PK: storePartition, SK: rosterHeaderKey(weekStart) },
              UpdateExpression:
                "SET #rosterStatus = :published, published = :copy, updatedAt = :stamp, orgId = if_not_exists(orgId, :orgId), " +
                "storeId = if_not_exists(storeId, :storeId), weekStart = if_not_exists(weekStart, :weekStart), " +
                "createdAt = if_not_exists(createdAt, :stamp)",
              ConditionExpression: condition,
              ExpressionAttributeNames: STATUS_NAME,
              ExpressionAttributeValues: values,
            },
          },
          {
            Put: {
              TableName: rosterTableName,
              Item: history,
              // Two publishes in the same millisecond would share a key; the second is refused, never overwritten
              ConditionExpression: "attribute_not_exists(PK)",
            },
          },
          activityPut(req.auth!, store, activityOf.weekPublished(weekStart, history, stamp), stamp),
        ],
      }),
    );
  } catch (caught) {
    // A shift added, changed or cleared between the read and this write moves updatedAt, so it lands here
    if (conditionFailedAt(caught, 0)) {
      res.status(409).json({ error: CHANGED_MESSAGE });
      return;
    }
    if (conditionFailedAt(caught, 1) || isTransactionClash(caught)) {
      res.status(409).json({ error: CLASH_MESSAGE });
      return;
    }
    throw caught;
  }

  // A transaction can't hand back the saved item. The week was not locked (the condition above), and
  // unlocking removes the lock fields, so this is exactly what was saved.
  res.json({ status: "published", updatedAt: stamp, published: copy, lockedAt: null, lockedByEmail: null });
});

// One publish as the browser sees it. agreements maps "date|staffId" to when that person agreed to the change.
function toPublishHistoryView(record: PublishHistoryRecord, agreements: Record<string, string>) {
  return {
    at: record.at,
    byEmail: record.byEmail,
    firstPublish: record.firstPublish === true,
    shiftCount: record.shiftCount ?? 0,
    changeCount: record.changeCount ?? 0,
    changes: record.changes ?? [],
    names: record.names ?? {},
    agreements,
  };
}

// The week's publishes, newest first, PUBLISH_HISTORY_PAGE_SIZE at a time. ?before=<at> gives the ones
// older than that publish. nextBefore is set when older ones exist. Owners and managers can read it.
rosterPublishRouter.get("/:weekStart/history", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  const unknownKey = Object.keys(req.query).find((key) => key !== "before");
  if (unknownKey !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknownKey}` });
    return;
  }
  const rawBefore = req.query.before;
  let before: string | null = null;
  if (rawBefore !== undefined) {
    if (typeof rawBefore !== "string" || !ISO_STAMP_PATTERN.test(rawBefore) || Number.isNaN(Date.parse(rawBefore))) {
      res.status(400).json({ error: "before must be the time of a publish, like 2026-12-20T04:04:00.000Z" });
      return;
    }
    before = rawBefore;
  }

  const storePartition = `STORE#${readGatedStore(res).storeId}`;
  const prefix = publishHistoryPrefix(weekStart);
  const input: QueryCommandInput =
    before === null
      ? {
          TableName: rosterTableName,
          KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
          ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": prefix },
        }
      : {
          TableName: rosterTableName,
          // BETWEEN includes the cursor's own record, which is dropped below
          KeyConditionExpression: "PK = :storePartition AND SK BETWEEN :prefix AND :cursorKey",
          ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": prefix, ":cursorKey": `${prefix}${before}` },
        };

  // Newest first. One more than a page is read to know whether older ones exist.
  const wanted = PUBLISH_HISTORY_PAGE_SIZE + 1;
  const records: PublishHistoryRecord[] = [];
  let resumeKey: Record<string, unknown> | undefined;
  do {
    const page = await rosterDocClient.send(
      new QueryCommand({ ...input, ScanIndexForward: false, Limit: wanted + 1, ExclusiveStartKey: resumeKey }),
    );
    for (const item of (page.Items ?? []) as PublishHistoryRecord[]) {
      if (item.at !== before) records.push(item);
    }
    resumeKey = page.LastEvaluatedKey;
  } while (resumeKey && records.length < wanted);

  const entries = records.slice(0, PUBLISH_HISTORY_PAGE_SIZE);
  const hasOlder = records.length > PUBLISH_HISTORY_PAGE_SIZE;
  // Staff agreements to the changes on this page, so managers see who agreed to what
  const agreementsByPublish = new Map<string, Record<string, string>>();
  if (entries.some((entry) => (entry.changes ?? []).length > 0)) {
    const agreementRecords = await queryEvery<Pick<ChangeAgreementRecord, "staffId" | "publishAt" | "date" | "agreedAt">>({
      TableName: rosterTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :prefix)",
      // Only who and when; "date" is a DynamoDB reserved word
      ProjectionExpression: "staffId, publishAt, #date, agreedAt",
      ExpressionAttributeNames: { "#date": "date" },
      ExpressionAttributeValues: { ":storePartition": storePartition, ":prefix": `AGREE#${weekStart}#` },
    });
    for (const agreement of agreementRecords) {
      const forPublish = agreementsByPublish.get(agreement.publishAt) ?? {};
      forPublish[`${agreement.date}|${agreement.staffId}`] = agreement.agreedAt;
      agreementsByPublish.set(agreement.publishAt, forPublish);
    }
  }
  res.json({
    entries: entries.map((entry) => toPublishHistoryView(entry, agreementsByPublish.get(entry.at) ?? {})),
    nextBefore: hasOlder ? entries[entries.length - 1]!.at : null,
  });
});

// Locks a published week so nothing in it can change. Refused while it has unpublished changes, so the
// locked week is always the one staff saw, and until the week is over, so a sick call or a replacement can
// still be recorded while it runs. Owners and managers can lock. Locking twice is fine. Body { today }.
rosterPublishRouter.post("/:weekStart/lock", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    res.status(400).json({ error: "Send today's date as today" });
    return;
  }
  const unknownKey = Object.keys(body).find((key) => key !== "today");
  if (unknownKey !== undefined) {
    res.status(400).json({ error: `Unknown field: ${unknownKey}` });
    return;
  }
  const todayReading = readBrowserToday((body as { today?: unknown }).today);
  if ("error" in todayReading) {
    res.status(400).json({ error: todayReading.error });
    return;
  }

  const storePartition = `STORE#${readGatedStore(res).storeId}`;
  const { header, shifts } = await readWeek(storePartition, weekStart);
  if (!header || header.status === "draft") {
    res.status(409).json({ error: "Publish this week before locking it" });
    return;
  }
  if (header.status === "locked") {
    res.json(toWeekStatusView(header));
    return;
  }
  if (!canLockWeek(weekStart, todayReading.today)) {
    res.status(409).json({ error: `This week can be locked once it has ended, after ${addDays(weekStart, 6)}` });
    return;
  }
  const changes = publishedChanges(header.published?.shifts ?? [], shifts);
  if (changes.length > 0) {
    const count = changes.length === 1 ? "1 unpublished change" : `${changes.length} unpublished changes`;
    res.status(409).json({ error: `This week has ${count}. Publish them before locking it` });
    return;
  }

  const stamp = new Date().toISOString();
  try {
    await saveTogether([
      {
        Update: {
          TableName: rosterTableName,
          Key: { PK: storePartition, SK: rosterHeaderKey(weekStart) },
          UpdateExpression: "SET #rosterStatus = :locked, lockedAt = :stamp, lockedByEmail = :email, updatedAt = :stamp",
          // Only if nothing changed since the read above
          ConditionExpression: "updatedAt = :seen AND #rosterStatus = :published",
          ExpressionAttributeNames: STATUS_NAME,
          ExpressionAttributeValues: {
            ":locked": "locked",
            ":published": "published",
            ":stamp": stamp,
            ":email": req.auth!.email,
            ":seen": header.updatedAt,
          },
        },
      },
      activityPut(req.auth!, readGatedStore(res), activityOf.weekLocked(weekStart, stamp), stamp),
    ]);
    // The condition means nothing else changed, so this is what was saved
    res.json(toWeekStatusView({ ...header, status: "locked", lockedAt: stamp, lockedByEmail: req.auth!.email, updatedAt: stamp }));
  } catch (caught) {
    if (wasRefused(caught)) {
      res.status(409).json({ error: "This week changed while locking. Reload and try again" });
      return;
    }
    throw caught;
  }
});

// Unlocks a locked week, which puts it back to published. Owners, and managers the owner gave admin access. Unlocking a published week is fine.
rosterPublishRouter.post("/:weekStart/unlock", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;
  if (!mayUnlockWeek(req.auth!)) {
    res.status(403).json({ error: UNLOCK_MESSAGE });
    return;
  }
  if (req.body !== undefined && !readBody(req, res, [])) return;
  const usesAdminAccess = req.auth!.role !== "owner";

  const storePartition = `STORE#${readGatedStore(res).storeId}`;
  const headerKey = { PK: storePartition, SK: rosterHeaderKey(weekStart) };
  const lookup = await rosterDocClient.send(new GetCommand({ TableName: rosterTableName, Key: headerKey, ConsistentRead: true }));
  const header = lookup.Item as RosterRecord | undefined;
  if (header?.status === "published") {
    res.json(toWeekStatusView(header));
    return;
  }
  if (header?.status !== "locked") {
    res.status(409).json({ error: "This week isn't locked" });
    return;
  }

  const stamp = new Date().toISOString();
  const items: TransactItem[] = [
    {
      Update: {
        TableName: rosterTableName,
        Key: headerKey,
        UpdateExpression: "SET #rosterStatus = :published, updatedAt = :stamp REMOVE lockedAt, lockedByEmail",
        ConditionExpression: "#rosterStatus = :locked",
        ExpressionAttributeNames: STATUS_NAME,
        ExpressionAttributeValues: { ":published": "published", ":locked": "locked", ":stamp": stamp },
      },
    },
    activityPut(req.auth!, readGatedStore(res), activityOf.weekUnlocked(weekStart, stamp), stamp, { own: false, usesAdminAccess }),
    ...(usesAdminAccess ? [adminAccessCheck(req.auth!)] : []),
  ];
  try {
    await saveTogether(items);
    const saved = await rosterDocClient.send(new GetCommand({ TableName: rosterTableName, Key: headerKey, ConsistentRead: true }));
    res.json(toWeekStatusView(saved.Item as RosterRecord | undefined));
  } catch (caught) {
    if (adminAccessGone(caught, items)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return;
    }
    // Someone else unlocked it at the same moment
    if (conditionFailedAt(caught, 0)) {
      const again = await rosterDocClient.send(new GetCommand({ TableName: rosterTableName, Key: headerKey, ConsistentRead: true }));
      res.json(toWeekStatusView(again.Item as RosterRecord | undefined));
      return;
    }
    throw caught;
  }
});

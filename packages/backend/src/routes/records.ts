import { Router, type NextFunction, type Request, type Response } from "express";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { activityStoreKey, type ActivityRecord } from "@eebra/core/activity";
import { AWARDS } from "@eebra/core/awards/base-rate";
import { storeTimeZone } from "@eebra/core/kiosk";
import type { ChangeAgreementRecord } from "@eebra/core/my-roster";
import { addDays, isCalendarDate } from "@eebra/core/roster-week";
import type { AvailabilityRecord } from "@eebra/core/staff-availability";
import { staffLevelWords, staffPayWords } from "@eebra/core/staff-pay-words";
import { REQUEST_SPAN_CEILING, type StaffRequestRecord } from "@eebra/core/staff-requests";
import { normalizeStandingShifts } from "@eebra/core/standing-shifts";
import { RECORDS_MAX_DAYS, type RecordsEarlierRequests, type RecordsRequest, type RecordsWeek, type StoreRecordsDays, type StoreRecordsStart } from "@eebra/core/store-records";
import { storeSettingWords } from "@eebra/core/store-settings-words";
import type { FormerStaffRecord, PublishHistoryRecord, RosterRecord, RosterShiftRecord, ShiftTemplateRecord, StaffRecord, StoreRecord } from "@eebra/core/types";
import { readClockEntries } from "../clock-records";
import { readStoreEvenRemoved } from "../live-stores";
import { queryAllPages } from "../query-pages";
import { ID_PATTERN, readParam } from "../route-helpers";
import { wagePersonOf, wageStoreOf } from "../worked-hours";

const recordsDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const recordsTableName = process.env.EEBRA_TABLE_NAME!;

// The owner's download of a store's records. GET /stores/:storeId/records is the store as it is now and which days it
// has records for; GET /stores/:storeId/records/days?from=&to= is everything dated in at most RECORDS_MAX_DAYS days;
// GET /stores/:storeId/records/earlier-requests?from= is time off that began before that day and runs into it. The browser
// asks for the spans one after another and builds the file (core store-records), so no answer is ever a whole store.
// Reads only. Owner only, and it works on a removed store too, since before deleting one for good is when it matters
// most. Never PINs, kiosk keys, the kiosk a tap came from or login ids.
export const recordsRouter = Router({ mergeParams: true });

recordsRouter.use(async (req: Request, res: Response, next: NextFunction) => {
  const caller = req.auth!;
  if (caller.role !== "owner") {
    res.status(403).json({ error: "Only the owner can download a store's records" });
    return;
  }
  const storeId = readParam(req, "storeId");
  if (!storeId || !ID_PATTERN.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }
  const store = await readStoreEvenRemoved(caller.orgId, storeId);
  if (!store) {
    res.status(404).json({ error: "Store not found" });
    return;
  }
  // Part of it may be gone already, and half a file must not pass for the whole
  if (store.deletingSince) {
    res.status(409).json({ error: "This store is being deleted for good, so its records can't be downloaded any more" });
    return;
  }
  res.locals.store = store;
  next();
});

function refuseUnknown(req: Request, res: Response, allowed: readonly string[]): boolean {
  const unknown = Object.keys(req.query).find((key) => !allowed.includes(key));
  if (unknown === undefined) return false;
  res.status(400).json({ error: `Unknown field: ${unknown}` });
  return true;
}

// Every item of the store whose sort key starts with one of our prefixes, only this business's
async function readKind<Item extends { orgId: string }>(store: StoreRecord, prefix: string): Promise<Item[]> {
  const items = await queryAllPages<Item>(recordsDocClient, {
    TableName: recordsTableName,
    KeyConditionExpression: "PK = :store AND begins_with(SK, :prefix)",
    ExpressionAttributeValues: { ":store": `STORE#${store.storeId}`, ":prefix": `${prefix}#` },
  });
  return items.filter((item) => item.orgId === store.orgId);
}

// The kinds whose sort key goes on with a date
async function readDated<Item extends { orgId: string }>(store: StoreRecord, prefix: string, from: string, to: string): Promise<Item[]> {
  const items = await queryAllPages<Item>(recordsDocClient, {
    TableName: recordsTableName,
    KeyConditionExpression: "PK = :store AND SK BETWEEN :fromKey AND :toKey",
    // "~" sorts after "#", so everything on the last day is in
    ExpressionAttributeValues: { ":store": `STORE#${store.storeId}`, ":fromKey": `${prefix}#${from}`, ":toKey": `${prefix}#${to}#~` },
  });
  return items.filter((item) => item.orgId === store.orgId);
}

// The first or last date a dated kind has, from its sort key
async function edgeDate(store: StoreRecord, prefix: string, end: "first" | "last"): Promise<string[]> {
  const page = await recordsDocClient.send(
    new QueryCommand({
      TableName: recordsTableName,
      KeyConditionExpression: "PK = :store AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":store": `STORE#${store.storeId}`, ":prefix": `${prefix}#` },
      ProjectionExpression: "SK",
      ScanIndexForward: end === "first",
      Limit: 1,
    }),
  );
  const key = page.Items?.[0]?.SK;
  return typeof key === "string" ? [key.split("#")[1]!] : [];
}

type Decided = StaffRequestRecord | AvailabilityRecord;
function decidedView(one: Decided) {
  return {
    status: one.status,
    note: one.note,
    daysGiven: one.daysGiven,
    daysRequired: one.daysRequired,
    shortNotice: one.shortNotice,
    createdAt: one.createdAt,
    createdByEmail: one.createdByEmail,
    createdByManager: one.createdByManager,
    decidedAt: one.decidedAt ?? null,
    decidedByEmail: one.decidedByEmail ?? null,
    decisionNote: one.decisionNote ?? null,
    override: one.override ? { reason: one.override.reason } : null,
    cancelledAt: one.cancelledAt ?? null,
    cancelledByEmail: one.cancelledByEmail ?? null,
  };
}

function requestView(one: StaffRequestRecord): RecordsRequest {
  return { staffId: one.staffId, kind: one.kind, startDate: one.startDate, endDate: one.endDate, ...decidedView(one) };
}

// Names the activity history has for people about to be named by id only. The latest one wins.
async function readFormerStaff(store: StoreRecord, former: readonly FormerStaffRecord[], current: ReadonlySet<string>): Promise<StoreRecordsStart["formerStaff"]> {
  const about = await queryAllPages<Pick<ActivityRecord, "orgId" | "aboutStaffId" | "aboutName">>(recordsDocClient, {
    TableName: recordsTableName,
    IndexName: "gsi1",
    KeyConditionExpression: "GSI1PK = :part",
    ExpressionAttributeValues: { ":part": activityStoreKey(store.storeId) },
    ProjectionExpression: "orgId, aboutStaffId, aboutName",
  });
  const names = new Map<string, string>();
  for (const { orgId, aboutStaffId, aboutName } of about) {
    if (orgId === store.orgId && aboutStaffId && aboutName && !current.has(aboutStaffId)) names.set(aboutStaffId, aboutName);
  }
  // Anyone deleted since Eebra began keeping what Fair Work asks for has their details too
  const kept = new Map(former.map((one) => [one.staffId, one]));
  for (const one of kept.values()) names.set(one.staffId, one.fullName);
  return [...names].map(([staffId, fullName]) => {
    const one = kept.get(staffId);
    if (!one) return { staffId, fullName };
    const { dateOfBirth, positionTitle, employmentType, startDate, level, usualShifts, payDetails, createdAt, removedAt, removedByEmail } = one;
    return { staffId, fullName, details: { dateOfBirth, positionTitle, employmentType, startDate, level, usualShifts, payDetails, createdAt, removedAt, removedByEmail } };
  });
}

recordsRouter.get("/", async (req, res) => {
  if (refuseUnknown(req, res, [])) return;
  const store = res.locals.store as StoreRecord;
  const awardCode = store.awardCode ?? null;
  const [staff, templates, availability, firsts, lasts, lastWeek] = await Promise.all([
    readKind<StaffRecord>(store, "STAFF"),
    readKind<ShiftTemplateRecord>(store, "TEMPLATE"),
    readKind<AvailabilityRecord>(store, "AVAIL"),
    Promise.all(["TIME", "ROSTER", "REQUEST"].map((prefix) => edgeDate(store, prefix, "first"))),
    Promise.all(["TIME", "REQUEST"].map((prefix) => edgeDate(store, prefix, "last"))),
    edgeDate(store, "ROSTER", "last"),
  ]);
  const current = new Set(staff.map((member) => member.staffId));
  const former = (await readKind<FormerStaffRecord>(store, "FORMER")).filter((one) => !current.has(one.staffId));
  const formerStaff = await readFormerStaff(store, former, current);
  const first = firsts.flat().sort();
  const last = [...lasts.flat(), ...lastWeek.map((weekStart) => addDays(weekStart, 6))].sort();
  const answer: StoreRecordsStart = {
    store: {
      name: store.name,
      address: store.address,
      createdAt: store.createdAt,
      weekStartDay: store.weekStartDay ?? 1,
      award: AWARDS.find((award) => award.code === awardCode)?.name ?? null,
      state: store.jurisdiction ?? null,
    },
    timeZone: storeTimeZone(store),
    serverTime: new Date().toISOString(),
    firstDay: first[0] ?? null,
    lastDay: last[last.length - 1] ?? null,
    settings: storeSettingWords(store),
    formerStaff,
    staff: staff.map((member) => ({
      staffId: member.staffId,
      fullName: member.fullName,
      dateOfBirth: member.dateOfBirth,
      contactEmail: member.contactEmail,
      contactPhone: member.contactPhone,
      positionTitle: member.positionTitle,
      areas: store.areas?.filter((area) => member.areaIds?.includes(area.areaId)).map((area) => area.name).join(", ") || null,
      certificates: member.certificates?.map((one) => (one.expiresOn ? `${one.name} (to ${one.expiresOn})` : one.name)).join(", ") || null,
      employmentType: member.employmentType ?? null,
      startDate: member.startDate ?? null,
      level: staffLevelWords(member, awardCode),
      payDetails: staffPayWords(member, awardCode),
      maxWeeklyHours: member.maxWeeklyHours,
      standingShifts: normalizeStandingShifts(member.standingShifts),
      canSignIn: !!member.userId,
      createdAt: member.createdAt,
    })),
    shiftTemplates: templates.map(({ templateId, name, startTime, endTime, unpaidBreakMinutes, breaks }) => ({ templateId, name, startTime, endTime, unpaidBreakMinutes, breaks })),
    availability: availability.map((one) => ({ staffId: one.staffId, effectiveFrom: one.effectiveFrom, days: one.days, ...decidedView(one) })),
    wages: { store: wageStoreOf(store), people: staff.map((member) => wagePersonOf(member, awardCode)), formerPeople: former.flatMap((one) => (one.payInputs ? [one.payInputs] : [])) },
  };
  res.json(answer);
});

recordsRouter.get("/days", async (req, res) => {
  if (refuseUnknown(req, res, ["from", "to"])) return;
  const { from, to } = req.query;
  if (typeof from !== "string" || !isCalendarDate(from) || typeof to !== "string" || !isCalendarDate(to)) {
    res.status(400).json({ error: "from and to must be dates like 2026-12-21" });
    return;
  }
  if (to < from || to > addDays(from, RECORDS_MAX_DAYS - 1)) {
    res.status(400).json({ error: `Ask for 1 to ${RECORDS_MAX_DAYS} days at a time` });
    return;
  }
  const store = res.locals.store as StoreRecord;
  const [rosterItems, entries, requests, publishes, agreements] = await Promise.all([
    readDated<RosterRecord | RosterShiftRecord>(store, "ROSTER", from, to),
    readClockEntries({ storeId: store.storeId, orgId: store.orgId, from, to }),
    readDated<StaffRequestRecord>(store, "REQUEST", from, to),
    readDated<PublishHistoryRecord>(store, "PUBLISH", from, to),
    readDated<ChangeAgreementRecord>(store, "AGREE", from, to),
  ]);

  const weeks = new Map<string, RecordsWeek>();
  const weekOf = (weekStart: string) => {
    const week = weeks.get(weekStart) ?? { weekStart, status: "draft", published: null, locked: null, draft: [] };
    weeks.set(weekStart, week);
    return week;
  };
  for (const item of rosterItems) {
    // ROSTER#<weekStart> is the header, ROSTER#<weekStart>#SHIFT#... a shift
    if ("staffId" in item) {
      const { date, staffId, templateName, startTime, endTime, unpaidBreakMinutes, breaks, staffNote, area } = item;
      const absence = item.absence;
      weekOf(item.weekStart).draft.push({
        date,
        staffId,
        templateName,
        startTime,
        endTime,
        unpaidBreakMinutes,
        breaks,
        staffNote,
        area,
        extraHoursAgreed: item.extraHoursAgreed === true,
        noSchoolToday: item.noSchoolToday === true,
        dayOffMoved: item.dayOffMoved === true,
        absence: absence
          ? { reason: absence.reason, note: absence.note, paidLeave: absence.paidLeave, recordedAt: absence.recordedAt, recordedByEmail: absence.recordedByEmail }
          : null,
        coversStaffId: item.coversStaffId ?? null,
      });
    } else {
      const week = weekOf(item.weekStart);
      week.status = item.status;
      week.published = item.published?.shifts ?? null;
      week.locked = item.status === "locked" && item.lockedAt ? { at: item.lockedAt, byEmail: item.lockedByEmail ?? null } : null;
    }
  }

  const answer: StoreRecordsDays = {
    from,
    to,
    weeks: [...weeks.values()],
    clock: entries.map(({ record, saved, decisions, corrections, answers }) => ({
      record: {
        date: record.date,
        staffId: record.staffId,
        timeId: record.timeId,
        fullName: record.fullName,
        timeZone: record.timeZone,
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
              templateName: record.rostered.templateName,
              startAt: record.rostered.startAt,
              endAt: record.rostered.endAt,
            }
          : null,
        needsDecision: record.needsDecision,
        notWorked: record.notWorked,
        added: record.added,
      },
      decisions: decisions.map(({ timeId, kind, choice, finishAt }) => ({ timeId, kind, choice, finishAt })),
      original: { inAt: saved.inAt, outAt: saved.outAt, breaks: saved.breaks },
      addedBy: saved.addedBy ? { at: saved.addedBy.at, byEmail: saved.addedBy.byEmail, reason: saved.addedBy.reason } : null,
      corrections: corrections.map(({ timeId, number, at, byEmail, reason, before, beforeNotWorked, after }) => ({ timeId, number, at, byEmail, reason, before, beforeNotWorked, after })),
      answers: answers.map(({ timeId, kind, choice, finishAt, number, about, reason, decidedAt, decidedByEmail }) => ({
        timeId,
        kind,
        choice,
        finishAt,
        ...(number !== undefined ? { number } : {}),
        about: about ?? null,
        reason,
        decidedAt,
        decidedByEmail,
      })),
    })),
    requests: requests.map(requestView),
    publishes: publishes.map((one) => ({
      weekStart: one.weekStart,
      at: one.at,
      byEmail: one.byEmail,
      firstPublish: one.firstPublish,
      shiftCount: one.shiftCount,
      changeCount: one.changeCount,
      changes: one.changes ?? [],
      names: one.names ?? {},
    })),
    agreements: agreements.map(({ publishAt, date, staffId, agreedAt, email }) => ({ publishAt, date, staffId, agreedAt, email })),
  };
  res.json(answer);
});

recordsRouter.get("/earlier-requests", async (req, res) => {
  if (refuseUnknown(req, res, ["from"])) return;
  const { from } = req.query;
  if (typeof from !== "string" || !isCalendarDate(from)) {
    res.status(400).json({ error: "from must be a date like 2026-12-21" });
    return;
  }
  // No request is longer than the ceiling, so nothing older can still be running
  const earlier = await readDated<StaffRequestRecord>(res.locals.store as StoreRecord, "REQUEST", addDays(from, -REQUEST_SPAN_CEILING), addDays(from, -1));
  const answer: RecordsEarlierRequests = { requests: earlier.filter((one) => one.endDate >= from).map(requestView) };
  res.json(answer);
});

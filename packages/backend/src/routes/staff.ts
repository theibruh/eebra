import { describeError } from "../safe-log";
import { Router, type Request, type Response } from "express";
import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  UnsupportedUserStateException,
  UsernameExistsException,
} from "@aws-sdk/client-cognito-identity-provider";
import { ulid } from "ulid";
import {
  EMPLOYMENT_TYPES,
  WEEKDAY_KEYS,
  type EmploymentType,
  type StaffRecord,
  type StandingShifts,
} from "@eebra/core/types";
import { normalizeStandingShifts } from "@eebra/core/standing-shifts";
import { addDays } from "@eebra/core/roster-week";
import { holdsAtLeast, queryAllPages } from "../query-pages";
import { closeWithoutClockOutItems, type ClockRecord } from "./kiosk";
import { activityOf, changedFieldLabels } from "@eebra/core/activity";
import { staffLevelWords } from "@eebra/core/staff-pay-words";
import { MANAGER_LINK_MESSAGE, OWN_ACCESS_MESSAGE, OWN_PAY_DETAILS_MESSAGE, isOwnEntry } from "@eebra/core/manager-access";
import { ADMIN_GONE_REFUSAL, activityPut, adminAccessCheck, adminAccessGone, ownItemRuling, saveTogether, type TransactItem } from "../activity-log";
import { requireStoreAccess, readGatedStore, readGatedStoreId } from "../middleware/store-gate";
import { AWARD_LABELS } from "@eebra/core/store-wage-settings";
import {
  NO_WAGE_EXTRAS,
  WAGE_EXTRA_KEYS,
  checkStartAfterBirth,
  classificationForStore,
  mergeStaffWageExtras,
  readStaffClassification,
  readStaffWageExtrasPatch,
  readStartDate,
  staffWageExtrasOf,
  type StaffClassification,
  type StaffWageContext,
  type StaffWageExtrasPatch,
} from "@eebra/core/staff-wage-settings";
import type { AwardCode } from "@eebra/core/awards/award-types";
import { normalizeInviteEmail, planStaffInvite } from "@eebra/core/staff-access";
import { STAFF_ACCOUNT_CEILING, STORE_STAFF_CEILING, SUPPORT_EMAIL } from "@eebra/core/constants";
import type { AuthenticatedContext, StaffLink, UserRecord } from "@eebra/core/types";
import {
  NO_ACCESS,
  accessViewOf,
  createCognitoLogin,
  isInviteLimit,
  deleteCognitoLogin,
  findLoginByEmail,
  isTransactionRefusal,
  readLinkedLogins,
  readLogin,
  refusedAt,
  removeStaffAccess,
  INVITE_JUST_SENT_MESSAGE,
  resendInvite,
  INVITE_EMAIL_LIMIT_MESSAGE,
  INVITE_BUSY_MESSAGE,
  InviteBusyError,
  staffLinkUpdate,
  LOGIN_NOT_DELETING,
  loginHoldOver,
  toLoginSummary,
  type StaffAccessView,
} from "../staff-logins";

const staffDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const staffTableName = process.env.EEBRA_TABLE_NAME!;

const ULID_SHAPE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const BIRTH_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_SHAPE = /^[0-9+()\s-]{6,30}$/;

const NAME_CEILING = 80;
const POSITION_CEILING = 60;
const LEVEL_CEILING = 40;
// Every field the Staff form can send. Anything else is refused, so a typo is never quietly ignored.
const STAFF_FIELDS = new Set<string>([
  "fullName", "dateOfBirth", "positionTitle", "maxWeeklyHours", "employmentType", "contractedWeeklyHours", "standingShifts",
  "classificationLevel", "classification", "startDate", "contactEmail", "contactPhone", ...WAGE_EXTRA_KEYS,
]);
// What a manager can change on their own entry without admin access: nothing here changes pay
const OWN_OPEN_FIELDS = new Set<string>(["fullName", "positionTitle", "maxWeeklyHours", "contactEmail", "contactPhone"]);
const EMAIL_CEILING = 120;
const MIN_STAFF_AGE = 13;
const MAX_STAFF_AGE = 100;
const MIN_WEEKLY_HOURS = 1;
const MAX_WEEKLY_HOURS = 80;

// The wage extras (shiftworker, apprentice, allowances, roster cycle and so on) ride along
interface ParsedStaffFields extends StaffWageExtrasPatch {
  fullName?: string;
  dateOfBirth?: string;
  positionTitle?: string | null;
  maxWeeklyHours?: number | null;
  employmentType?: EmploymentType;
  // Only the days being changed. PATCH merges them into the saved week.
  standingShifts?: Partial<StandingShifts>;
  classificationLevel?: string | null;
  classification?: StaffClassification | null;
  startDate?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
}

type ParseOutcome = { ok: true; fields: ParsedStaffFields } | { ok: false; message: string };
type TextReading = { value: string | null } | { error: string };

function fail(message: string): ParseOutcome {
  return { ok: false, message };
}

// A saved level from an award the store no longer pays under reads as not set
function toStaffView(record: StaffRecord, storeAwardCode: AwardCode | null, access: StaffAccessView) {
  return {
    staffId: record.staffId,
    storeId: record.storeId,
    fullName: record.fullName,
    dateOfBirth: record.dateOfBirth,
    positionTitle: record.positionTitle,
    maxWeeklyHours: record.maxWeeklyHours,
    // Records made before employment types existed have none
    employmentType: record.employmentType ?? null,
    standingShifts: normalizeStandingShifts(record.standingShifts),
    classificationLevel: record.classificationLevel,
    classification: classificationForStore(record.classification, storeAwardCode),
    // Records made before start dates existed have none, which reads as not set
    startDate: record.startDate ?? null,
    ...staffWageExtrasOf(record),
    contactEmail: record.contactEmail,
    contactPhone: record.contactPhone,
    // Whether they can sign in: none, invited (not signed in yet) or active
    access,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

// The access of one saved entry, reading its login only when it has one
async function accessOfRecord(orgId: string, record: StaffRecord): Promise<StaffAccessView> {
  if (!record.userId) return NO_ACCESS;
  return accessViewOf(await readLogin(orgId, record.userId));
}

function readOptionalText(raw: unknown, ceiling: number, label: string): TextReading {
  if (raw === null) return { value: null };
  if (typeof raw !== "string") return { error: `${label} must be text or null` };
  const trimmed = raw.trim();
  if (trimmed.length > ceiling) return { error: `${label} must be at most ${ceiling} characters` };
  return { value: trimmed.length === 0 ? null : trimmed };
}

function checkBirthDate(raw: unknown): { value: string } | { error: string } {
  if (typeof raw !== "string" || !BIRTH_DATE_SHAPE.test(raw)) {
    return { error: "Date of birth must look like 2004-03-27" };
  }
  const year = Number(raw.slice(0, 4));
  const month = Number(raw.slice(5, 7));
  const day = Number(raw.slice(8, 10));

  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return { error: "Date of birth is not a real calendar date" };
  }

  const now = new Date();
  const nowMonth = now.getUTCMonth() + 1;
  let ageInYears = now.getUTCFullYear() - year;
  const birthdayHasPassed = nowMonth > month || (nowMonth === month && now.getUTCDate() >= day);
  if (!birthdayHasPassed) ageInYears -= 1;

  if (ageInYears < MIN_STAFF_AGE) {
    return { error: `Staff must be at least ${MIN_STAFF_AGE} years old` };
  }
  if (ageInYears > MAX_STAFF_AGE) {
    return { error: "Date of birth looks too far in the past" };
  }
  return { value: raw };
}

function readStaffFields(rawBody: unknown): ParseOutcome {
  if (typeof rawBody !== "object" || rawBody === null) {
    return fail("Request body must be a JSON object");
  }
  const body = rawBody as Record<string, unknown>;
  const unknown = Object.keys(body).find((key) => !STAFF_FIELDS.has(key));
  if (unknown !== undefined) return fail(`Unknown field: ${unknown.slice(0, 40)}`);
  const fields: ParsedStaffFields = {};

  if ("fullName" in body) {
    if (typeof body.fullName !== "string") return fail("Full name must be text");
    const trimmedName = body.fullName.trim();
    if (trimmedName.length === 0 || trimmedName.length > NAME_CEILING) {
      return fail(`Full name must be 1 to ${NAME_CEILING} characters`);
    }
    fields.fullName = trimmedName;
  }

  if ("dateOfBirth" in body) {
    const checked = checkBirthDate(body.dateOfBirth);
    if ("error" in checked) return fail(checked.error);
    fields.dateOfBirth = checked.value;
  }

  if ("positionTitle" in body) {
    const reading = readOptionalText(body.positionTitle, POSITION_CEILING, "Position title");
    if ("error" in reading) return fail(reading.error);
    fields.positionTitle = reading.value;
  }

  if ("maxWeeklyHours" in body) {
    const rawHours = body.maxWeeklyHours;
    if (rawHours === null) {
      fields.maxWeeklyHours = null;
    } else if (
      typeof rawHours !== "number" ||
      !Number.isFinite(rawHours) ||
      rawHours < MIN_WEEKLY_HOURS ||
      rawHours > MAX_WEEKLY_HOURS
    ) {
      return fail(`Max weekly hours must be a number from ${MIN_WEEKLY_HOURS} to ${MAX_WEEKLY_HOURS}`);
    } else {
      fields.maxWeeklyHours = rawHours;
    }
  }

  if ("employmentType" in body) {
    const rawType = body.employmentType;
    if (typeof rawType !== "string" || !(EMPLOYMENT_TYPES as readonly string[]).includes(rawType)) {
      return fail("Employment type must be casual, partTime or fullTime");
    }
    fields.employmentType = rawType as EmploymentType;
  }

  // A part timer's agreed hours are their standing shifts added up, so a typed figure
  // is refused rather than quietly dropped
  if ("contractedWeeklyHours" in body) {
    return fail("Agreed hours now come from standing shifts. Set them on the Standing shifts tab");
  }

  if ("standingShifts" in body) {
    const rawPattern = body.standingShifts;
    if (typeof rawPattern !== "object" || rawPattern === null || Array.isArray(rawPattern)) {
      return fail("Standing shifts must be an object keyed 1 (Monday) to 7 (Sunday)");
    }
    const entries = Object.entries(rawPattern as Record<string, unknown>);
    if (entries.length === 0) return fail("Standing shifts must name at least one day");
    const pattern: Partial<StandingShifts> = {};
    for (const [dayKey, templateId] of entries) {
      if (!(WEEKDAY_KEYS as readonly string[]).includes(dayKey)) {
        return fail("Standing shift days must be 1 (Monday) to 7 (Sunday)");
      }
      if (templateId !== null && (typeof templateId !== "string" || !ULID_SHAPE.test(templateId))) {
        return fail("Each standing shift must be a shift template id or null");
      }
      pattern[dayKey as keyof StandingShifts] = templateId;
    }
    fields.standingShifts = pattern;
  }

  if ("classificationLevel" in body) {
    const reading = readOptionalText(body.classificationLevel, LEVEL_CEILING, "Classification level");
    if ("error" in reading) return fail(reading.error);
    fields.classificationLevel = reading.value;
  }

  if ("classification" in body) {
    const reading = readStaffClassification(body.classification);
    if (!reading.ok) return fail(reading.message);
    fields.classification = reading.value;
  }

  if ("startDate" in body) {
    const reading = readStartDate(body.startDate, new Date().toISOString().slice(0, 10));
    if (!reading.ok) return fail(reading.message);
    fields.startDate = reading.value;
  }

  const extras = readStaffWageExtrasPatch(body, new Date().toISOString().slice(0, 10));
  if (!extras.ok) return fail(extras.message);
  Object.assign(fields, extras.patch);

  if ("contactEmail" in body) {
    const reading = readOptionalText(body.contactEmail, EMAIL_CEILING, "Contact email");
    if ("error" in reading) return fail(reading.error);
    if (reading.value !== null && !EMAIL_SHAPE.test(reading.value)) {
      return fail("Contact email does not look valid");
    }
    fields.contactEmail = reading.value;
  }

  if ("contactPhone" in body) {
    const reading = readOptionalText(body.contactPhone, 30, "Contact phone");
    if ("error" in reading) return fail(reading.error);
    if (reading.value !== null && !PHONE_SHAPE.test(reading.value)) {
      return fail("Contact phone does not look valid");
    }
    fields.contactPhone = reading.value;
  }

  return { ok: true, fields };
}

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

function storeIdFrom(res: Response): string {
  return readGatedStoreId(res);
}

// Stores made before wage settings existed have no award, which reads as not set
function storeAwardFrom(res: Response): AwardCode | null {
  return readGatedStore(res).awardCode ?? null;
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
      toStaffView(record, storeAwardFrom(res), record.userId ? accessViewOf(logins.get(record.userId)) : NO_ACCESS),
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
  res.status(201).json(toStaffView(freshRecord, storeAwardFrom(res), NO_ACCESS));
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
  const savedAsRead = { ...saved, ...staffWageExtrasOf(saved), standingShifts: normalizeStandingShifts(saved.standingShifts) };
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
    res.json(toStaffView(changedRecord, storeAwardFrom(res), await accessOfRecord(req.auth!.orgId, changedRecord)));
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

  try {
    // Their kiosk PIN goes in the same write. A PIN left behind would do nothing (the kiosk needs the
    // Staff list entry), but there is no reason to keep it.
    await saveTogether([
      {
        Delete: {
          TableName: staffTableName,
          Key: { PK: `STORE#${storeIdFrom(res)}`, SK: `STAFF#${staffId}` },
          // Refused if someone gave them a sign in after the read above, so no login is left pointing nowhere
          ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(userId)",
        },
      },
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
      activityPut(req.auth!, readGatedStore(res), activityOf.staffDeleted(person), new Date().toISOString()),
    ]);
    res.status(204).end();
  } catch (caught) {
    if (caught instanceof TransactionCanceledException) {
      const stillThere = await readStaffRecord(storeIdFrom(res), staffId);
      if (stillThere) {
        res.status(409).json({ error: stillThere.userId ? "This person was just given a sign in. Reload and try again" : "This person clocked in or out at that moment. Reload and try again" });
        return;
      }
      res.status(404).json({ error: "Staff member not found" });
      return;
    }
    throw caught;
  }
});

// No manager can cut the link that says which requests and clock times are theirs, admin access or not: without it
// they could decide those as if they were someone else's, off the record and even after the access is taken away
function cutsOwnLink(caller: AuthenticatedContext, storeId: string, staffId: string): boolean {
  return caller.role !== "owner" && isOwnEntry(caller, storeId, staffId);
}

// The link is also what stops a manager deciding their own hours, so one manager can't cut it for another
async function isManagersLink(caller: AuthenticatedContext, userId: string): Promise<boolean> {
  if (caller.role === "owner" || caller.adminAccess) return false;
  const login = await readLogin(caller.orgId, userId);
  return login !== undefined && login.role !== "staff";
}

function readStaffIdParam(req: Request): string | undefined {
  const rawStaffId = req.params.staffId;
  return typeof rawStaffId === "string" && ULID_SHAPE.test(rawStaffId) ? rawStaffId : undefined;
}

async function readStaffRecord(storeId: string, staffId: string): Promise<StaffRecord | undefined> {
  const found = await staffDocClient.send(
    new GetCommand({
      TableName: staffTableName,
      Key: { PK: `STORE#${storeId}`, SK: `STAFF#${staffId}` },
      ConsistentRead: true,
    }),
  );
  return found.Item as StaffRecord | undefined;
}

// The invite email becomes their contact email, so the Staff list shows where it went
function contactEmailChange(record: StaffRecord, email: string) {
  return record.contactEmail === email ? undefined : { email, savedStamp: record.updatedAt };
}

// Gives a person on the Staff list their own sign in. A new email makes a login and Cognito emails a
// temporary password; an email that is already a login in this business is linked, with no new email;
// before they sign in, inviting again sends the email again.
staffRouter.post("/:staffId/access", async (req, res) => {
  const caller = req.auth!;
  const storeId = storeIdFrom(res);
  const staffId = readStaffIdParam(req);
  if (!staffId) {
    res.status(400).json({ error: "Invalid staff id" });
    return;
  }
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    res.status(400).json({ error: "Send a JSON object" });
    return;
  }
  const fields = body as Record<string, unknown>;
  if (Object.keys(fields).some((key) => key !== "email")) {
    res.status(400).json({ error: "Only an email can be sent" });
    return;
  }
  const email = normalizeInviteEmail(fields.email);
  if (!email) {
    res.status(400).json({ error: "Enter a valid email address" });
    return;
  }

  const record = await readStaffRecord(storeId, staffId);
  if (!record) {
    res.status(404).json({ error: "Staff member not found" });
    return;
  }
  const link: StaffLink = { storeId, staffId };
  const linkedLogin = record.userId ? await readLogin(caller.orgId, record.userId) : undefined;
  const emailLogin = await findLoginByEmail(email);
  const plan = planStaffInvite({
    orgId: caller.orgId,
    link,
    linkedLogin: linkedLogin ? toLoginSummary(linkedLogin) : null,
    emailLogin: emailLogin === null || emailLogin === "noRecord" ? emailLogin : toLoginSummary(emailLogin),
  });

  const respond = async (status: number, outcome: "invited" | "linked" | "resent") => {
    const fresh = (await readStaffRecord(storeId, staffId)) ?? record;
    res.status(status).json({ outcome, staff: toStaffView(fresh, storeAwardFrom(res), await accessOfRecord(caller.orgId, fresh)) });
  };

  switch (plan.kind) {
    case "alreadyActive":
      res.status(409).json({ error: `${record.fullName} can already sign in` });
      return;
    case "linkedToOtherLogin":
      res.status(409).json({
        error: `${record.fullName} already signs in as ${plan.linkedEmail}. Remove that access first to use a different email`,
      });
      return;
    case "loginTakenAtStore":
      res.status(409).json({ error: "That email already belongs to someone else on this store's Staff list" });
      return;
    case "otherBusiness":
      res.status(409).json({
        error: `That email already has an Eebra account with another business. Use a different email, or contact Eebra support at ${SUPPORT_EMAIL} if that's a problem`,
      });
      return;
    case "unfinishedAccount":
      res.status(409).json({
        error: `That email has an Eebra sign up that was never finished. Use a different email, or contact Eebra support at ${SUPPORT_EMAIL}`,
      });
      return;

    case "resend":
      try {
        if (!(await resendInvite(plan.login))) {
          res.status(409).json({ error: INVITE_JUST_SENT_MESSAGE });
          return;
        }
      } catch (err) {
        // They chose their own password but haven't opened Eebra since, so they already have access
        if (err instanceof UnsupportedUserStateException) {
          res.status(409).json({ error: `${record.fullName} has already set their password and can sign in` });
          return;
        }
        if (isInviteLimit(err)) {
          res.status(429).json({ error: INVITE_EMAIL_LIMIT_MESSAGE });
          return;
        }
        if (err instanceof InviteBusyError) {
          res.status(409).json({ error: INVITE_BUSY_MESSAGE });
          return;
        }
        throw err;
      }
      // An email went out and nothing in the table changed, so there is no write to join. The email can't be
      // taken back, so a failure to save the record is logged, not shown as a failed invite.
      await saveTogether([
        activityPut(caller, readGatedStore(res), activityOf.signInGiven({ staffId, name: record.fullName }, "resent"), new Date().toISOString()),
      ]).catch((err: unknown) => {
        console.error("Could not record a resent invite on the activity history:", describeError(err));
      });
      await respond(200, "resent");
      return;

    case "link": {
      const login = plan.login;
      try {
        await saveTogether([
          {
            Update: {
              TableName: staffTableName,
              Key: { PK: `ORG#${caller.orgId}`, SK: `USER#${login.userId}` },
              UpdateExpression: "SET staffLinks = :links",
              // Locked on the number of links read, so a link added meanwhile is never lost
              ConditionExpression:
                (login.staffLinks.length === 0
                  ? "attribute_exists(PK) AND (attribute_not_exists(staffLinks) OR size(staffLinks) = :zero)"
                  : "size(staffLinks) = :readCount") + ` AND ${LOGIN_NOT_DELETING}`,
              ExpressionAttributeValues: {
                ":links": [...login.staffLinks, link],
                ":holdOver": loginHoldOver(),
                ...(login.staffLinks.length === 0 ? { ":zero": 0 } : { ":readCount": login.staffLinks.length }),
              },
            },
          },
          { Update: staffLinkUpdate(link, record.userId ?? null, login.userId, contactEmailChange(record, email)) },
          activityPut(caller, readGatedStore(res), activityOf.signInGiven({ staffId, name: record.fullName }, "linked"), new Date().toISOString()),
        ]);
      } catch (caught) {
        if (isTransactionRefusal(caught)) {
          res.status(409).json({ error: "This person or their sign in was just changed somewhere else. Reload and try again" });
          return;
        }
        throw caught;
      }
      await respond(200, "linked");
      return;
    }

    case "create": {
      // A quick look first, so nobody is emailed when the business is already full. The transaction below is the real guard.
      const meta = await staffDocClient.send(
        new GetCommand({ TableName: staffTableName, Key: { PK: `ORG#${caller.orgId}`, SK: "META" } }),
      );
      const fullMessage = `An organisation can have up to ${STAFF_ACCOUNT_CEILING} staff sign ins. To add more, contact Eebra support at ${SUPPORT_EMAIL}`;
      if (((meta.Item?.staffAccountCount as number | undefined) ?? 0) >= STAFF_ACCOUNT_CEILING) {
        res.status(409).json({ error: fullMessage });
        return;
      }

      let cognitoSub: string;
      try {
        cognitoSub = await createCognitoLogin(caller.orgId, email);
      } catch (err) {
        // Someone took the email between the lookup and now
        if (err instanceof UsernameExistsException) {
          res.status(409).json({ error: "That email was just given an Eebra account. Try again" });
          return;
        }
        if (isInviteLimit(err)) {
          res.status(429).json({ error: INVITE_EMAIL_LIMIT_MESSAGE });
          return;
        }
        if (err instanceof InviteBusyError) {
          res.status(409).json({ error: INVITE_BUSY_MESSAGE });
          return;
        }
        throw err;
      }

      const stamp = new Date().toISOString();
      const login: UserRecord = {
        PK: `ORG#${caller.orgId}`,
        SK: `USER#${cognitoSub}`,
        GSI1PK: `SUB#${cognitoSub}`,
        GSI1SK: "USER",
        orgId: caller.orgId,
        userId: cognitoSub,
        cognitoSub,
        email,
        name: null,
        role: "staff",
        storeIds: [],
        staffLinks: [link],
        createdAt: stamp,
      };
      try {
        await saveTogether([
          { Put: { TableName: staffTableName, Item: login, ConditionExpression: "attribute_not_exists(PK)" } },
          { Update: staffLinkUpdate(link, record.userId ?? null, cognitoSub, contactEmailChange(record, email)) },
          {
            Update: {
              TableName: staffTableName,
              Key: { PK: `ORG#${caller.orgId}`, SK: "META" },
              UpdateExpression: "ADD staffAccountCount :one",
              ConditionExpression:
                "attribute_exists(PK) AND (attribute_not_exists(staffAccountCount) OR staffAccountCount < :ceiling)",
              ExpressionAttributeValues: { ":one": 1, ":ceiling": STAFF_ACCOUNT_CEILING },
            },
          },
          activityPut(caller, readGatedStore(res), activityOf.signInGiven({ staffId, name: record.fullName }, "invited"), stamp),
        ]);
      } catch (caught) {
        // Undo the Cognito login so the email can be invited again
        await deleteCognitoLogin(email, cognitoSub).catch((undoErr: unknown) => {
          console.error("Could not undo the Cognito user after a failed staff invite:", describeError(undoErr));
        });
        if (refusedAt(caught, 2)) {
          res.status(409).json({ error: fullMessage });
          return;
        }
        if (isTransactionRefusal(caught)) {
          res.status(409).json({ error: "This person was just changed somewhere else. Reload and try again" });
          return;
        }
        throw caught;
      }
      await respond(201, "invited");
      return;
    }
  }
});

// Takes away this person's sign in at this store. If it was their only store, their login is deleted.
// Always 204, even when they had no sign in, so a retry is harmless.
staffRouter.delete("/:staffId/access", async (req, res) => {
  const storeId = storeIdFrom(res);
  const staffId = readStaffIdParam(req);
  if (!staffId) {
    res.status(400).json({ error: "Invalid staff id" });
    return;
  }
  if (cutsOwnLink(req.auth!, storeId, staffId)) {
    res.status(403).json({ error: OWN_ACCESS_MESSAGE, ownerDecides: true });
    return;
  }
  const record = await readStaffRecord(storeId, staffId);
  if (!record?.userId) {
    res.status(204).end();
    return;
  }
  if (await isManagersLink(req.auth!, record.userId)) {
    res.status(403).json({ error: MANAGER_LINK_MESSAGE, ownerDecides: true });
    return;
  }
  const removal = await removeStaffAccess(
    req.auth!.orgId,
    { storeId, staffId },
    record.userId,
    { historyItem: activityPut(req.auth!, readGatedStore(res), activityOf.signInRemoved({ staffId, name: record.fullName }), new Date().toISOString()) },
  );
  if (removal === "changedMeanwhile") {
    res.status(409).json({ error: "This person's sign in was just changed somewhere else. Reload and try again" });
    return;
  }
  res.status(204).end();
});

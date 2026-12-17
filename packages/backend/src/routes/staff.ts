import { Router, type Request, type Response, type NextFunction } from "express";
import { DynamoDBClient, ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
} from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import {
  EMPLOYMENT_TYPES,
  MAX_CONTRACTED_HOURS,
  MIN_CONTRACTED_HOURS,
  WEEKDAY_KEYS,
  type EmploymentType,
  type StaffRecord,
  type StandingShifts,
} from "@eebra/core/types";
import { normalizeStandingShifts } from "@eebra/core/standing-shifts";
import { addDays } from "@eebra/core/roster-week";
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

const staffDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const staffTableName = process.env.EEBRA_TABLE_NAME!;

const ULID_SHAPE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const BIRTH_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_SHAPE = /^[0-9+()\s-]{6,30}$/;

const NAME_CEILING = 80;
const POSITION_CEILING = 60;
const LEVEL_CEILING = 40;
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
  contractedWeeklyHours?: number | null;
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
function toStaffView(record: StaffRecord, storeAwardCode: AwardCode | null) {
  return {
    staffId: record.staffId,
    storeId: record.storeId,
    fullName: record.fullName,
    dateOfBirth: record.dateOfBirth,
    positionTitle: record.positionTitle,
    maxWeeklyHours: record.maxWeeklyHours,
    // Records made before employment types existed have neither field
    employmentType: record.employmentType ?? null,
    contractedWeeklyHours: record.contractedWeeklyHours ?? null,
    standingShifts: normalizeStandingShifts(record.standingShifts),
    classificationLevel: record.classificationLevel,
    classification: classificationForStore(record.classification, storeAwardCode),
    // Records made before start dates existed have none, which reads as not set
    startDate: record.startDate ?? null,
    ...staffWageExtrasOf(record),
    contactEmail: record.contactEmail,
    contactPhone: record.contactPhone,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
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

  if ("contractedWeeklyHours" in body) {
    const rawHours = body.contractedWeeklyHours;
    if (rawHours === null) {
      fields.contractedWeeklyHours = null;
    } else if (
      typeof rawHours !== "number" ||
      !Number.isFinite(rawHours) ||
      rawHours < MIN_CONTRACTED_HOURS ||
      rawHours > MAX_CONTRACTED_HOURS ||
      !Number.isInteger(rawHours * 4)
    ) {
      return fail(
        `Contracted weekly hours must be ${MIN_CONTRACTED_HOURS} to ${MAX_CONTRACTED_HOURS} in quarter hours`,
      );
    } else {
      fields.contractedWeeklyHours = rawHours;
    }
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

// Checks the type, contracted hours and max hours together, as they will be saved.
// A null type is an older record that has not been given one yet.
function checkEmploymentRules(
  employmentType: EmploymentType | null,
  contractedWeeklyHours: number | null,
  maxWeeklyHours: number | null,
): string | null {
  if (employmentType === "partTime" && contractedWeeklyHours === null) {
    return "Part time staff need contracted weekly hours";
  }
  if (employmentType !== "partTime" && contractedWeeklyHours !== null) {
    return "Contracted weekly hours are only for part time staff";
  }
  if (contractedWeeklyHours !== null && maxWeeklyHours !== null && contractedWeeklyHours > maxWeeklyHours) {
    return "Contracted weekly hours cannot be more than max weekly hours";
  }
  return null;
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

// Runs before every staff route: role check, store scope check, then proof the store is in the caller's org
async function gateStoreAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
  const caller = req.auth!;
  if (caller.role !== "owner" && caller.role !== "manager") {
    res.status(403).json({ error: "Only owners and managers can manage staff" });
    return;
  }

  // Plain Request types a param as string or string[], so keep only a real string
  const rawStoreId = req.params.storeId;
  const storeId = typeof rawStoreId === "string" ? rawStoreId : undefined;
  if (!storeId || !ULID_SHAPE.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }

  if (caller.role === "manager" && !caller.storeIds.includes(storeId)) {
    res.status(403).json({ error: "You do not manage this store" });
    return;
  }

  const storeLookup = await staffDocClient.send(
    new GetCommand({
      TableName: staffTableName,
      Key: { PK: `ORG#${caller.orgId}`, SK: `STORE#${storeId}` },
    }),
  );
  if (!storeLookup.Item) {
    res.status(404).json({ error: "Store not found" });
    return;
  }

  res.locals.storeId = storeId;
  // Stores made before wage settings existed have no award, which reads as not set
  res.locals.storeAwardCode = (storeLookup.Item.awardCode as AwardCode | undefined) ?? null;
  // Stores made before week start days existed read as Monday
  res.locals.storeWeekStartDay = (storeLookup.Item.weekStartDay as number | undefined) ?? 1;
  next();
}

function storeIdFrom(res: Response): string {
  return res.locals.storeId as string;
}

function storeAwardFrom(res: Response): AwardCode | null {
  return res.locals.storeAwardCode as AwardCode | null;
}

function wageContextFrom(res: Response, employmentType: StaffWageContext["employmentType"], dateOfBirth: string): StaffWageContext {
  return {
    storeAwardCode: storeAwardFrom(res),
    storeWeekStartDay: res.locals.storeWeekStartDay as number,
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
staffRouter.use(gateStoreAccess);

// One store has a modest roster, so a single Query page is enough for now
staffRouter.get("/", async (_req, res) => {
  const found = await staffDocClient.send(
    new QueryCommand({
      TableName: staffTableName,
      KeyConditionExpression: "PK = :storePartition AND begins_with(SK, :staffPrefix)",
      ExpressionAttributeValues: {
        ":storePartition": `STORE#${storeIdFrom(res)}`,
        ":staffPrefix": "STAFF#",
      },
    }),
  );
  const records = (found.Items ?? []) as StaffRecord[];
  res.json({ staff: records.map((record) => toStaffView(record, storeAwardFrom(res))) });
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
  const contractedWeeklyHours = outcome.fields.contractedWeeklyHours ?? null;
  const maxWeeklyHours = outcome.fields.maxWeeklyHours ?? null;
  const ruleProblem = checkEmploymentRules(employmentType, contractedWeeklyHours, maxWeeklyHours);
  if (ruleProblem) {
    res.status(400).json({ error: ruleProblem });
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
    maxWeeklyHours,
    employmentType,
    contractedWeeklyHours,
    classificationLevel: outcome.fields.classificationLevel ?? null,
    classification,
    startDate,
    ...extrasOutcome.extras,
    contactEmail: outcome.fields.contactEmail ?? null,
    contactPhone: outcome.fields.contactPhone ?? null,
    createdAt: stamp,
    updatedAt: stamp,
  };

  await staffDocClient.send(
    new PutCommand({
      TableName: staffTableName,
      Item: freshRecord,
      ConditionExpression: "attribute_not_exists(PK)",
    }),
  );
  res.status(201).json(toStaffView(freshRecord, storeAwardFrom(res)));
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

  // Type, contracted hours and max hours depend on each other, start date and date of birth too,
  // and standing shifts merge into the saved week, so these changes read the saved record first
  // and only write if nobody changed it in between
  let savedStamp: string | null = null;
  if (
    "employmentType" in changes ||
    "contractedWeeklyHours" in changes ||
    "maxWeeklyHours" in changes ||
    "standingShifts" in changes ||
    "startDate" in changes ||
    "dateOfBirth" in changes ||
    WAGE_EXTRA_KEYS.some((key) => key in changes)
  ) {
    const savedLookup = await staffDocClient.send(
      new GetCommand({
        TableName: staffTableName,
        Key: { PK: `STORE#${storeIdFrom(res)}`, SK: `STAFF#${staffId}` },
      }),
    );
    const saved = savedLookup.Item as StaffRecord | undefined;
    if (!saved) {
      res.status(404).json({ error: "Staff member not found" });
      return;
    }
    // Moving away from part time clears the contracted hours
    if (changes.employmentType !== undefined && changes.employmentType !== "partTime" && !("contractedWeeklyHours" in changes)) {
      changes.contractedWeeklyHours = null;
    }
    const ruleProblem = checkEmploymentRules(
      changes.employmentType ?? saved.employmentType ?? null,
      "contractedWeeklyHours" in changes ? (changes.contractedWeeklyHours ?? null) : (saved.contractedWeeklyHours ?? null),
      "maxWeeklyHours" in changes ? (changes.maxWeeklyHours ?? null) : saved.maxWeeklyHours,
    );
    if (ruleProblem) {
      res.status(400).json({ error: ruleProblem });
      return;
    }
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

  const setClauses = ["updatedAt = :editStamp"];
  const aliasMap: Record<string, string> = {};
  const valueMap: Record<string, unknown> = { ":editStamp": new Date().toISOString() };
  if (savedStamp !== null) valueMap[":savedStamp"] = savedStamp;

  Object.entries(outcome.fields).forEach(([fieldName, fieldValue], position) => {
    if (fieldValue === undefined) return;
    setClauses.push(`#field${position} = :value${position}`);
    aliasMap[`#field${position}`] = fieldName;
    valueMap[`:value${position}`] = fieldValue;
  });

  try {
    const changed = await staffDocClient.send(
      new UpdateCommand({
        TableName: staffTableName,
        Key: { PK: `STORE#${storeIdFrom(res)}`, SK: `STAFF#${staffId}` },
        UpdateExpression: `SET ${setClauses.join(", ")}`,
        ExpressionAttributeNames: aliasMap,
        ExpressionAttributeValues: valueMap,
        ConditionExpression:
          savedStamp === null ? "attribute_exists(PK)" : "attribute_exists(PK) AND updatedAt = :savedStamp",
        ReturnValues: "ALL_NEW",
      }),
    );
    res.json(toStaffView(changed.Attributes as StaffRecord, storeAwardFrom(res)));
  } catch (caught) {
    if (caught instanceof ConditionalCheckFailedException) {
      // Having just read the record, a failed check means someone changed or deleted it meanwhile
      if (savedStamp !== null) {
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

  // Deleting someone still rostered would leave shifts with no name on the grid
  const nextShiftDate = await findUpcomingShiftDate(storeIdFrom(res), staffId);
  if (nextShiftDate !== null) {
    res.status(409).json({
      error: "This person still has shifts from today on. Remove them from the roster first",
      nextShiftDate,
    });
    return;
  }

  try {
    await staffDocClient.send(
      new DeleteCommand({
        TableName: staffTableName,
        Key: { PK: `STORE#${storeIdFrom(res)}`, SK: `STAFF#${staffId}` },
        ConditionExpression: "attribute_exists(PK)",
      }),
    );
    res.status(204).end();
  } catch (caught) {
    if (caught instanceof ConditionalCheckFailedException) {
      res.status(404).json({ error: "Staff member not found" });
      return;
    }
    throw caught;
  }
});
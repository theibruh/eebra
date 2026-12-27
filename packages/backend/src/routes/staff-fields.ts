import { EMPLOYMENT_TYPES, WEEKDAY_KEYS, type EmploymentType, type StandingShifts } from "@eebra/core/types";
import { readAreaIds } from "@eebra/core/job-areas";
import { readCertificates, type Certificate } from "@eebra/core/certificates";
import {
  WAGE_EXTRA_KEYS,
  readStaffClassification,
  readStaffWageExtrasPatch,
  readStartDate,
  type StaffClassification,
  type StaffWageExtrasPatch,
} from "@eebra/core/staff-wage-settings";

// Reading the Staff form: every field it can send, checked one by one.

export const ULID_SHAPE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const BIRTH_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_SHAPE = /^[0-9+()\s-]{6,30}$/;

const NAME_CEILING = 80;
const POSITION_CEILING = 60;
const LEVEL_CEILING = 40;
// Every field the Staff form can send. Anything else is refused, so a typo is never quietly ignored.
const STAFF_FIELDS = new Set<string>([
  "fullName", "dateOfBirth", "positionTitle", "maxWeeklyHours", "employmentType", "contractedWeeklyHours", "standingShifts", "areaIds", "certificates",
  "classificationLevel", "classification", "startDate", "contactEmail", "contactPhone", ...WAGE_EXTRA_KEYS,
]);
// What a manager can change on their own entry without admin access: nothing here changes pay
export const OWN_OPEN_FIELDS = new Set<string>(["fullName", "positionTitle", "maxWeeklyHours", "areaIds", "certificates", "contactEmail", "contactPhone"]);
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
  // The store's areas they can work in, empty for anywhere
  areaIds?: string[];
  // The whole list each time, empty for none
  certificates?: Certificate[];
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

export function readStaffFields(rawBody: unknown): ParseOutcome {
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

  if ("areaIds" in body) {
    const reading = readAreaIds(body.areaIds);
    if (!reading.ok) return fail(reading.message);
    fields.areaIds = reading.areaIds;
  }

  if ("certificates" in body) {
    const reading = readCertificates(body.certificates);
    if (!reading.ok) return fail(reading.message);
    fields.certificates = reading.certificates;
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

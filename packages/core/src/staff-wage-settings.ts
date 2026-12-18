// The wage settings on a staff member: their classification level under an
// award, and the date they started with this employer. Pure, used by the staff
// route to check a create or edit, and by the browser for pick lists.
//
// A classification is saved with the award it belongs to. When the store later
// moves to a different award, the saved level no longer fits and reads as not
// set, so somebody picks a level from the new award.

import type { AwardCode, CalendarDate } from "./awards/award-types.ts";
import type { EmploymentType } from "./types.ts";
import { AWARDS } from "./awards/base-rate.ts";

export interface StaffClassification {
  awardCode: AwardCode;
  levelId: string;
}

const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

// A start date can be set ahead for someone who has not started yet, but not by more than this
const START_DATE_LEAD_DAYS = 366;

export function classificationLevels(awardCode: AwardCode) {
  return AWARDS.find((award) => award.code === awardCode)?.classifications ?? [];
}

export function isKnownLevel(awardCode: AwardCode, levelId: string): boolean {
  return classificationLevels(awardCode).some((level) => level.id === levelId);
}

// The saved classification if it fits the store's award, otherwise null (not set)
export function classificationForStore(
  saved: StaffClassification | null | undefined,
  storeAwardCode: AwardCode | null,
): StaffClassification | null {
  if (!saved || storeAwardCode === null) return null;
  if (saved.awardCode !== storeAwardCode) return null;
  if (!isKnownLevel(saved.awardCode, saved.levelId)) return null;
  return { awardCode: saved.awardCode, levelId: saved.levelId };
}

type ClassificationReading = { ok: true; value: StaffClassification | null } | { ok: false; message: string };

// Checks the shape of a classification in a request body. Whether its award is
// the store's award is checked by the route, which knows the store.
export function readStaffClassification(raw: unknown): ClassificationReading {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "Classification must be { awardCode, levelId } or null" };
  }
  const body = raw as Record<string, unknown>;
  const awardCode = body.awardCode;
  const levelId = body.levelId;
  const award = AWARDS.find((candidate) => candidate.code === awardCode);
  if (!award) {
    return { ok: false, message: "Classification award must be MA000004 (General Retail), MA000003 (Fast Food), MA000119 (Restaurant) or MA000009 (Hospitality)" };
  }
  if (typeof levelId !== "string" || !isKnownLevel(award.code, levelId)) {
    return { ok: false, message: `That classification level is not in the ${award.name}` };
  }
  return { ok: true, value: { awardCode: award.code, levelId } };
}

function isRealDate(raw: string): boolean {
  const year = Number(raw.slice(0, 4));
  const month = Number(raw.slice(5, 7));
  const day = Number(raw.slice(8, 10));
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

function daysBetween(from: CalendarDate, to: CalendarDate): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

type StartDateReading = { ok: true; value: CalendarDate | null } | { ok: false; message: string };

// Checks the shape of a start date and that it is a real calendar date no more
// than a year ahead of today. How it sits against the date of birth is checked
// by checkStartAfterBirth once both are known.
export function readStartDate(raw: unknown, today: CalendarDate): StartDateReading {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== "string" || !DATE_SHAPE.test(raw)) {
    return { ok: false, message: "Start date must look like 2025-02-03, or be null" };
  }
  if (!isRealDate(raw)) return { ok: false, message: "Start date is not a real calendar date" };
  if (daysBetween(today, raw) > START_DATE_LEAD_DAYS) {
    return { ok: false, message: "Start date can be at most a year from today" };
  }
  return { ok: true, value: raw };
}

// A person cannot start before they were born. Both dates are YYYY-MM-DD, so text order is date order.
export function checkStartAfterBirth(startDate: CalendarDate | null, dateOfBirth: CalendarDate): string | null {
  if (startDate !== null && startDate <= dateOfBirth) return "Start date must be after the date of birth";
  return null;
}

// Step 1b: the rest of what the wage engine reads about a person

export interface StaffApprenticeship {
  // One of the store award's apprentice schemes
  schemeId: string;
  // First day of the apprenticeship. The year of the apprenticeship and
  // whether they are an adult apprentice (21 or over at the start) are worked
  // out from this and the date of birth, so they never go stale.
  startDate: CalendarDate;
  // Retail 17.4(c): worked for this employer before the apprenticeship long
  // enough to keep their old rate when it is higher. Adult apprentices only.
  keepsPriorRate: boolean;
}

export interface StaffPersonAllowances {
  hasFirstAid: boolean;
  hasLiquorLicence: boolean;
  launders: boolean;
  // A cook or apprentice cook who brings their own tools (Restaurant and Hospitality)
  providesOwnTools: boolean;
}

// Hospitality full timers (28.2(a), 15.1(c)): how long their normal day is.
// 7.6 hours (5 days of 7h36m) up to 11.5 hours, saved in minutes.
export const MIN_FULL_TIME_DAY_MINUTES = 456;
export const MAX_FULL_TIME_DAY_MINUTES = 690;

// Full time pay arrangements Eebra does not cost (sources.md: Restaurant 20,
// Hospitality 24, 18.2 and Schedule I). Someone on one shows as "not costed".
export const PAY_ARRANGEMENTS = ["annualised", "loadedRate", "managerSalary"] as const;
export type PayArrangement = (typeof PAY_ARRANGEMENTS)[number];

export const PAY_ARRANGEMENT_LABELS: Record<PayArrangement, string> = {
  annualised: "Annualised wage",
  loadedRate: "Loaded rate",
  managerSalary: "Hotel manager salary",
};

const PAY_ARRANGEMENTS_BY_AWARD: Partial<Record<AwardCode, readonly PayArrangement[]>> = {
  MA000119: ["annualised"],
  MA000009: ["annualised", "loadedRate", "managerSalary"],
};

export function payArrangementsFor(awardCode: AwardCode | null): readonly PayArrangement[] {
  return awardCode === null ? [] : (PAY_ARRANGEMENTS_BY_AWARD[awardCode] ?? []);
}

export const MIN_ROSTER_CYCLE_WEEKS = 2;
export const MAX_ROSTER_CYCLE_WEEKS = 4;

export interface StaffRosterCycle {
  // Ordinary hours average to 38 a week over this many weeks
  weeks: number;
  // A week start (on the store's weekStartDay) that begins a cycle. Later
  // cycles follow on from it every `weeks` weeks.
  firstWeekStart: CalendarDate;
}

// Restaurant and Hospitality, full and part time: a day off that comes round every few weeks, for example
// every 4th Friday for someone on 8 hour days. The weekday is firstDate's weekday. A shift on that day costs
// at the award's rostered day off rate unless the roster says they agreed to move it.
export interface DayOffPattern {
  everyWeeks: number;
  firstDate: CalendarDate;
}

export const MIN_DAY_OFF_EVERY_WEEKS = 1;
export const MAX_DAY_OFF_EVERY_WEEKS = 4;

// True when the date is one of the pattern's days off (on or after the first one)
export function isDayOffOn(pattern: DayOffPattern | null, date: CalendarDate): boolean {
  if (pattern === null) return false;
  const gap = daysBetween(pattern.firstDate, date);
  return gap >= 0 && gap % (7 * pattern.everyWeeks) === 0;
}

// The pattern only when it means something: the store's award has rostered days off and the person is one
// of the types they are for. A pattern left from an earlier award or employment type counts as none.
export function dayOffPatternThatCounts(
  awardCode: AwardCode | null,
  employmentType: EmploymentType | null,
  pattern: DayOffPattern | null,
): DayOffPattern | null {
  if (pattern === null || awardCode === null || employmentType === null) return null;
  const rule = AWARDS.find((candidate) => candidate.code === awardCode)?.overtime.rosteredDayOff ?? null;
  return rule !== null && rule.employmentTypes.includes(employmentType) ? pattern : null;
}

export interface StaffWageExtras {
  isShiftworker: boolean;
  isBakingProduction: boolean;
  isFullTimeSchoolStudent: boolean;
  // Retail 16.6: agreed to a 10 hour break between shifts instead of 12
  hasRestAgreement: boolean;
  apprentice: StaffApprenticeship | null;
  personAllowances: StaffPersonAllowances;
  rosterCycle: StaffRosterCycle | null;
  // Restaurant and Hospitality 13.5: a junior who sells, serves or delivers
  // alcohol is paid the adult rate
  servesAlcohol: boolean;
  // Finished an apprenticeship, so a junior is paid the adult rate
  tradeQualified: boolean;
  // Hospitality full timers only, null means the award default (7.6 hours)
  fullTimeDailyMinutes: number | null;
  // Full timers paid outside the award's hourly rates, null for award rates
  payArrangement: PayArrangement | null;
  // Restaurant and Hospitality full and part timers with rostered days off, null for none
  dayOffPattern: DayOffPattern | null;
}

export type StaffWageExtrasPatch = Partial<StaffWageExtras>;

export const NO_PERSON_ALLOWANCES: StaffPersonAllowances = {
  hasFirstAid: false,
  hasLiquorLicence: false,
  launders: false,
  providesOwnTools: false,
};

export const NO_WAGE_EXTRAS: StaffWageExtras = {
  isShiftworker: false,
  isBakingProduction: false,
  isFullTimeSchoolStudent: false,
  hasRestAgreement: false,
  apprentice: null,
  personAllowances: NO_PERSON_ALLOWANCES,
  rosterCycle: null,
  servesAlcohol: false,
  tradeQualified: false,
  fullTimeDailyMinutes: null,
  payArrangement: null,
  dayOffPattern: null,
};

export const WAGE_EXTRA_KEYS = Object.keys(NO_WAGE_EXTRAS) as (keyof StaffWageExtras)[];

// Staff made before these fields existed have none of them, which reads as off or not set
export function staffWageExtrasOf(record: Partial<Record<keyof StaffWageExtras, unknown>>): StaffWageExtras {
  const allowances = (record.personAllowances ?? {}) as Partial<StaffPersonAllowances>;
  return {
    isShiftworker: record.isShiftworker === true,
    isBakingProduction: record.isBakingProduction === true,
    isFullTimeSchoolStudent: record.isFullTimeSchoolStudent === true,
    hasRestAgreement: record.hasRestAgreement === true,
    apprentice: (record.apprentice as StaffApprenticeship | null | undefined) ?? null,
    personAllowances: {
      hasFirstAid: allowances.hasFirstAid === true,
      hasLiquorLicence: allowances.hasLiquorLicence === true,
      launders: allowances.launders === true,
      providesOwnTools: allowances.providesOwnTools === true,
    },
    rosterCycle: (record.rosterCycle as StaffRosterCycle | null | undefined) ?? null,
    servesAlcohol: record.servesAlcohol === true,
    tradeQualified: record.tradeQualified === true,
    fullTimeDailyMinutes: typeof record.fullTimeDailyMinutes === "number" ? record.fullTimeDailyMinutes : null,
    payArrangement: (record.payArrangement as PayArrangement | null | undefined) ?? null,
    dayOffPattern: (record.dayOffPattern as DayOffPattern | null | undefined) ?? null,
  };
}

type ExtrasReading = { ok: true; patch: StaffWageExtrasPatch } | { ok: false; message: string };

const FLAG_LABELS = {
  isShiftworker: "Shiftworker",
  isBakingProduction: "Baking production",
  isFullTimeSchoolStudent: "Full time school student",
  hasRestAgreement: "10 hour rest agreement",
  servesAlcohol: "Serves or delivers alcohol",
  tradeQualified: "Trade qualified",
} as const;

// Checks the shape of each field in a request body. How the fields fit the
// store and each other is checked by mergeStaffWageExtras.
export function readStaffWageExtrasPatch(body: Record<string, unknown>, today: CalendarDate): ExtrasReading {
  const patch: StaffWageExtrasPatch = {};

  for (const key of Object.keys(FLAG_LABELS) as (keyof typeof FLAG_LABELS)[]) {
    if (!(key in body)) continue;
    if (typeof body[key] !== "boolean") return { ok: false, message: `${FLAG_LABELS[key]} must be true or false` };
    patch[key] = body[key] as boolean;
  }

  if ("apprentice" in body) {
    const raw = body.apprentice;
    if (raw === null) {
      patch.apprentice = null;
    } else {
      if (typeof raw !== "object" || Array.isArray(raw)) {
        return { ok: false, message: "Apprentice must be { schemeId, startDate, keepsPriorRate } or null" };
      }
      const fields = raw as Record<string, unknown>;
      if (typeof fields.schemeId !== "string" || fields.schemeId.length === 0) {
        return { ok: false, message: "Pick the apprenticeship type" };
      }
      const start = readStartDate(fields.startDate ?? undefined, today);
      if (!start.ok || start.value === null) {
        return { ok: false, message: "Apprenticeship start date must look like 2025-02-03" };
      }
      if (typeof fields.keepsPriorRate !== "boolean") {
        return { ok: false, message: "Keeps prior rate must be true or false" };
      }
      patch.apprentice = { schemeId: fields.schemeId, startDate: start.value, keepsPriorRate: fields.keepsPriorRate };
    }
  }

  if ("personAllowances" in body) {
    const raw = body.personAllowances;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { ok: false, message: "Allowances must be { hasFirstAid, hasLiquorLicence, launders, providesOwnTools }" };
    }
    const fields = raw as Record<string, unknown>;
    if (
      typeof fields.hasFirstAid !== "boolean" ||
      typeof fields.hasLiquorLicence !== "boolean" ||
      typeof fields.launders !== "boolean" ||
      (fields.providesOwnTools !== undefined && typeof fields.providesOwnTools !== "boolean")
    ) {
      return { ok: false, message: "Each allowance (first aid, liquor licence, laundry, own tools) must be true or false" };
    }
    patch.personAllowances = {
      hasFirstAid: fields.hasFirstAid,
      hasLiquorLicence: fields.hasLiquorLicence,
      launders: fields.launders,
      // Older pages do not send it, which reads as off
      providesOwnTools: fields.providesOwnTools === true,
    };
  }

  if ("fullTimeDailyMinutes" in body) {
    const raw = body.fullTimeDailyMinutes;
    if (raw === null) {
      patch.fullTimeDailyMinutes = null;
    } else if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < MIN_FULL_TIME_DAY_MINUTES ||
      raw > MAX_FULL_TIME_DAY_MINUTES
    ) {
      return { ok: false, message: "A full timer's normal day must be 7.6 to 11.5 hours" };
    } else {
      patch.fullTimeDailyMinutes = raw;
    }
  }

  if ("rosterCycle" in body) {
    const raw = body.rosterCycle;
    if (raw === null) {
      patch.rosterCycle = null;
    } else {
      if (typeof raw !== "object" || Array.isArray(raw)) {
        return { ok: false, message: "Roster cycle must be { weeks, firstWeekStart } or null" };
      }
      const fields = raw as Record<string, unknown>;
      const weeks = fields.weeks;
      if (
        typeof weeks !== "number" ||
        !Number.isInteger(weeks) ||
        weeks < MIN_ROSTER_CYCLE_WEEKS ||
        weeks > MAX_ROSTER_CYCLE_WEEKS
      ) {
        return { ok: false, message: `Roster cycle must be ${MIN_ROSTER_CYCLE_WEEKS} to ${MAX_ROSTER_CYCLE_WEEKS} weeks` };
      }
      const first = fields.firstWeekStart;
      if (typeof first !== "string" || !DATE_SHAPE.test(first) || !isRealDate(first)) {
        return { ok: false, message: "Roster cycle first week must be a date like 2027-01-04" };
      }
      patch.rosterCycle = { weeks, firstWeekStart: first };
    }
  }

  if ("dayOffPattern" in body) {
    const raw = body.dayOffPattern;
    if (raw === null) {
      patch.dayOffPattern = null;
    } else {
      if (typeof raw !== "object" || Array.isArray(raw)) {
        return { ok: false, message: "Rostered day off must be { everyWeeks, firstDate } or null" };
      }
      const fields = raw as Record<string, unknown>;
      const every = fields.everyWeeks;
      if (
        typeof every !== "number" ||
        !Number.isInteger(every) ||
        every < MIN_DAY_OFF_EVERY_WEEKS ||
        every > MAX_DAY_OFF_EVERY_WEEKS
      ) {
        return { ok: false, message: `A rostered day off comes every ${MIN_DAY_OFF_EVERY_WEEKS} to ${MAX_DAY_OFF_EVERY_WEEKS} weeks` };
      }
      const first = fields.firstDate;
      if (typeof first !== "string" || !DATE_SHAPE.test(first) || !isRealDate(first)) {
        return { ok: false, message: "The first rostered day off must be a date like 2027-01-08" };
      }
      patch.dayOffPattern = { everyWeeks: every, firstDate: first };
    }
  }

  if ("payArrangement" in body) {
    const raw = body.payArrangement;
    if (raw !== null && (typeof raw !== "string" || !(PAY_ARRANGEMENTS as readonly string[]).includes(raw))) {
      return { ok: false, message: "Pay arrangement must be annualised, loadedRate, managerSalary or null" };
    }
    patch.payArrangement = raw as PayArrangement | null;
  }

  return { ok: true, patch };
}

export interface StaffWageContext {
  // The store's award, null for an older store without one
  storeAwardCode: AwardCode | null;
  // 1 (Monday) to 7 (Sunday)
  storeWeekStartDay: number;
  // As they will be saved after this edit
  employmentType: EmploymentType | null;
  dateOfBirth: CalendarDate;
}

type ExtrasMerge =
  | { ok: true; extras: StaffWageExtras }
  | { ok: false; status: 400 | 409; message: string };

function isoWeekdayOf(date: CalendarDate): number {
  const jsDay = new Date(`${date}T00:00:00Z`).getUTCDay();
  return jsDay === 0 ? 7 : jsDay;
}

const WEEKDAY_NAMES = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

// Puts an edit on top of the saved fields and checks the result.
// A setting that only exists under General Retail is refused (409) when the
// store pays under another award or has none, because that is saved store
// state the page may be out of date about. Turning a setting on is checked;
// a stale value left from an earlier award is kept but ignored when costing,
// so an unrelated edit is never blocked by it.
// Dependants clear: baking when shiftwork is turned off, the school student
// flag when the person stops being casual, the full timer's day length when
// they stop being full time, and so does their pay arrangement.
export function mergeStaffWageExtras(
  saved: StaffWageExtras,
  patch: StaffWageExtrasPatch,
  context: StaffWageContext,
): ExtrasMerge {
  // Only the extras are taken from the patch, so a whole request body can be passed in
  const merged: StaffWageExtras = { ...saved };
  for (const key of WAGE_EXTRA_KEYS) {
    if (patch[key] !== undefined) (merged as unknown as Record<string, unknown>)[key] = patch[key];
  }
  const award = context.storeAwardCode === null
    ? null
    : AWARDS.find((candidate) => candidate.code === context.storeAwardCode) ?? null;
  const awardName = award ? award.name : "store's award";
  const conflict = (message: string): ExtrasMerge => ({ ok: false, status: 409, message });
  const invalid = (message: string): ExtrasMerge => ({ ok: false, status: 400, message });
  const needsAward = () => conflict("Set this store's award first");

  if (patch.isShiftworker === false && patch.isBakingProduction === undefined) merged.isBakingProduction = false;
  if (context.employmentType !== "casual" && patch.isFullTimeSchoolStudent === undefined) {
    merged.isFullTimeSchoolStudent = false;
  }
  if (context.employmentType !== "fullTime" && patch.fullTimeDailyMinutes === undefined) {
    merged.fullTimeDailyMinutes = null;
  }
  if (context.employmentType !== "fullTime" && patch.payArrangement === undefined) {
    merged.payArrangement = null;
  }
  if (context.employmentType !== "fullTime" && context.employmentType !== "partTime" && patch.dayOffPattern === undefined) {
    merged.dayOffPattern = null;
  }

  if (patch.isShiftworker === true) {
    if (!award) return needsAward();
    if (award.shiftwork === null) return conflict(`The ${awardName} has no shiftwork rates`);
  }
  if (patch.isBakingProduction === true) {
    if (!award) return needsAward();
    if (award.shiftwork === null) return conflict(`The ${awardName} has no baking shiftwork rates`);
    if (!merged.isShiftworker) return invalid("Baking production is only for shiftworkers. Tick shiftworker too");
  }
  if (patch.isFullTimeSchoolStudent === true) {
    if (!award) return needsAward();
    if (award.minimumEngagement.schoolStudent === null) {
      return conflict(`The ${awardName} has no school student minimum`);
    }
    if (context.employmentType !== "casual") {
      return invalid("The school student minimum is only for casuals");
    }
  }
  if (patch.hasRestAgreement === true) {
    if (!award) return needsAward();
    if (award.restBetweenShifts?.agreedMinHours == null) {
      return conflict(`The ${awardName} has no shorter rest by agreement`);
    }
  }

  if (patch.servesAlcohol === true || patch.tradeQualified === true) {
    if (!award) return needsAward();
    if (patch.servesAlcohol === true && !award.junior.adultRateWhen.servesAlcohol) {
      return conflict(`Serving alcohol does not change junior pay under the ${awardName}`);
    }
    if (patch.tradeQualified === true && !award.junior.adultRateWhen.tradeQualified) {
      return conflict(`Being trade qualified does not change junior pay under the ${awardName}`);
    }
  }

  if (patch.fullTimeDailyMinutes != null) {
    if (!award) return needsAward();
    const arranged = award.overtime.triggers.fullTime.triggers.some((trigger) => trigger.kind === "pastArrangedDailyHours");
    if (!arranged) return conflict(`The ${awardName} has no full time day length to set`);
    if (context.employmentType !== "fullTime") return invalid("The normal day length is only for full timers");
  }

  if (patch.dayOffPattern != null) {
    if (!award) return needsAward();
    const rule = award.overtime.rosteredDayOff ?? null;
    if (rule === null) return conflict(`The ${awardName} has no rostered days off in Eebra`);
    if (context.employmentType === null || !rule.employmentTypes.includes(context.employmentType)) {
      return invalid("Rostered days off are only for full and part timers");
    }
  }

  if (patch.payArrangement != null) {
    if (!award) return needsAward();
    if (!payArrangementsFor(award.code).includes(patch.payArrangement)) {
      return conflict(`The ${awardName} has no ${PAY_ARRANGEMENT_LABELS[patch.payArrangement].toLowerCase()} option in Eebra`);
    }
    if (context.employmentType !== "fullTime") return invalid("These pay arrangements are only for full timers");
  }

  if (patch.personAllowances) {
    const allowanceKeys = ["hasFirstAid", "hasLiquorLicence", "launders", "providesOwnTools"] as const;
    const turnedOn = allowanceKeys.filter(
      (key) => patch.personAllowances![key] && !saved.personAllowances[key],
    );
    if (turnedOn.length > 0 && !award) return needsAward();
    const allowanceIds = new Set(award ? award.allowances.flatMap((table) => table.value.allowances.map((a) => a.id)) : []);
    const idsFor = {
      hasFirstAid: ["firstAid", "firstAidFullTime", "firstAidPartTimeCasual"],
      hasLiquorLicence: ["liquorLicence"],
      launders: ["laundry", "laundryFullTime", "laundryPartTimeCasual"],
      providesOwnTools: ["tools"],
    };
    const plain = {
      hasFirstAid: "first aid allowance",
      hasLiquorLicence: "liquor licence allowance",
      launders: "laundry allowance",
      providesOwnTools: "tools allowance",
    };
    for (const key of turnedOn) {
      if (!idsFor[key].some((id) => allowanceIds.has(id))) return conflict(`The ${awardName} has no ${plain[key]}`);
    }
  }

  if (patch.apprentice) {
    if (!award) return needsAward();
    if (award.apprentices === null) return conflict(`The ${awardName} has no apprentice rates in Eebra`);
    const scheme = award.apprentices.schemes.find((candidate) => candidate.id === patch.apprentice!.schemeId);
    if (!scheme) return invalid(`That apprenticeship type is not in the ${awardName}`);
    const startedBefore2014 = patch.apprentice.startDate < "2014-01-01";
    if (scheme.started === "before2014" && !startedBefore2014) {
      return invalid("That apprenticeship type is for apprenticeships that started before 2014");
    }
    if (scheme.started === "from2014" && startedBefore2014) {
      return invalid("That apprenticeship type is for apprenticeships that started in 2014 or later");
    }
  }
  if (merged.apprentice && merged.apprentice.startDate <= context.dateOfBirth) {
    return invalid("Apprenticeship start date must be after the date of birth");
  }

  if (patch.rosterCycle && isoWeekdayOf(patch.rosterCycle.firstWeekStart) !== context.storeWeekStartDay) {
    return invalid(`The roster cycle's first week must start on a ${WEEKDAY_NAMES[context.storeWeekStartDay]}, like the store's weeks`);
  }

  return { ok: true, extras: merged };
}

// The year of the apprenticeship on a given day, 1 for the first year
export function apprenticeYearOn(startDate: CalendarDate, onDate: CalendarDate): number {
  let years = Number(onDate.slice(0, 4)) - Number(startDate.slice(0, 4));
  if (onDate.slice(5) < startDate.slice(5)) years -= 1;
  return Math.max(0, years) + 1;
}

// The 6 month stage of the apprenticeship on a given day, 1 for the first 6
// months (Hospitality waiting apprentices, Table 10)
export function apprenticeStageOn(startDate: CalendarDate, onDate: CalendarDate): number {
  let months = (Number(onDate.slice(0, 4)) - Number(startDate.slice(0, 4))) * 12
    + Number(onDate.slice(5, 7)) - Number(startDate.slice(5, 7));
  if (onDate.slice(8) < startDate.slice(8)) months -= 1;
  return Math.floor(Math.max(0, months) / 6) + 1;
}

// 21 or over on the first day of the apprenticeship (Retail clause 2)
export function isAdultApprentice(dateOfBirth: CalendarDate, apprenticeStart: CalendarDate): boolean {
  return apprenticeYearOn(dateOfBirth, apprenticeStart) - 1 >= 21;
}

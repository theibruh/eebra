// The wage settings on a staff member: their classification level under an
// award, and the date they started with this employer. Pure, used by the staff
// route to check a create or edit, and by the browser for pick lists.
//
// A classification is saved with the award it belongs to. When the store later
// moves to a different award, the saved level no longer fits and reads as not
// set, so somebody picks a level from the new award.

import type { AwardCode, CalendarDate } from "./awards/award-types.ts";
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
    return { ok: false, message: "Classification award must be MA000004 (General Retail) or MA000003 (Fast Food)" };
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

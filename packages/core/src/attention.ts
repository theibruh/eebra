// Turns one store's hours, staff and shifts into the Dashboard's "Needs attention" list.
// Pure, so it runs in the browser with the browser's own date and is easy to test. Nothing here is stored.
import type { EmploymentType, OpeningHours, WeekdayKey } from "./types.ts";
import { measureShift } from "./shift-math.ts";
import { addDays, isWithinWeek, isoWeekday, weekDates, weekStartFor } from "./roster-week.ts";
import { checkDayCover, type CoverGap } from "./cover-check.ts";

export interface AttentionStaff {
  staffId: string;
  fullName: string;
  maxWeeklyHours: number | null;
  // Null for people added before employment types existed
  employmentType: EmploymentType | null;
}

export interface AttentionShift {
  staffId: string;
  date: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
}

// What the /attention route returns per store. Shifts run from the day before this week to the end of next week.
export interface AttentionStoreInput {
  storeId: string;
  name: string;
  weekStartDay: number;
  openingHours: OpeningHours | null;
  staff: AttentionStaff[];
  shifts: AttentionShift[];
}

export type AttentionItem =
  // One per open day with a problem. level is "none" when anyone is missing at some point, else "short".
  | { kind: "cover"; date: string; weekStart: string; level: "none" | "short"; minStaff: number; gaps: CoverGap[] }
  | {
      kind: "overHours";
      weekStart: string;
      staffId: string;
      fullName: string;
      paidMinutes: number;
      maxWeeklyHours: number;
    }
  | { kind: "noOpeningHours" }
  // Staff with no employment type yet, sorted by name. Wages can't be worked out for them.
  | { kind: "noEmploymentType"; fullNames: string[] }
  // Shifts from today on whose staff member no longer exists. The roster grid hides them.
  | { kind: "removedStaffShifts"; weekStart: string; count: number };

export interface StoreAttention {
  storeId: string;
  name: string;
  thisWeekStart: string;
  nextWeekStart: string;
  thisWeek: AttentionItem[];
  nextWeek: AttentionItem[];
  setup: AttentionItem[];
  total: number;
}

function weekItems(
  store: AttentionStoreInput,
  weekStart: string,
  today: string,
  knownShifts: AttentionShift[],
): AttentionItem[] {
  const items: AttentionItem[] = [];

  // Days already past can't be fixed, so they are skipped
  if (store.openingHours) {
    for (const date of weekDates(weekStart)) {
      if (date < today) continue;
      const hours = store.openingHours[String(isoWeekday(date)) as WeekdayKey];
      const previousDate = addDays(date, -1);
      const cover = checkDayCover(
        hours,
        knownShifts.filter((shift) => shift.date === date),
        knownShifts.filter((shift) => shift.date === previousDate),
      );
      if (cover.status === "uncovered" || cover.status === "short") {
        items.push({
          kind: "cover",
          date,
          weekStart,
          level: cover.status === "uncovered" ? "none" : "short",
          minStaff: cover.minStaff,
          gaps: cover.gaps,
        });
      }
    }
  }

  // Hours count the whole week, past days included, because the limit is weekly
  for (const member of store.staff) {
    if (member.maxWeeklyHours === null) continue;
    const paidMinutes = knownShifts
      .filter((shift) => shift.staffId === member.staffId && isWithinWeek(shift.date, weekStart))
      .reduce(
        (total, shift) => total + measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes).paidMinutes,
        0,
      );
    if (paidMinutes > member.maxWeeklyHours * 60) {
      items.push({
        kind: "overHours",
        weekStart,
        staffId: member.staffId,
        fullName: member.fullName,
        paidMinutes,
        maxWeeklyHours: member.maxWeeklyHours,
      });
    }
  }
  return items;
}

export function collectAttention(store: AttentionStoreInput, today: string): StoreAttention {
  const thisWeekStart = weekStartFor(today, store.weekStartDay);
  const nextWeekStart = addDays(thisWeekStart, 7);

  // Matches the roster page: shifts of removed staff never count toward cover or hours
  const staffIds = new Set(store.staff.map((member) => member.staffId));
  const knownShifts = store.shifts.filter((shift) => staffIds.has(shift.staffId));

  const setup: AttentionItem[] = [];
  if (!store.openingHours) setup.push({ kind: "noOpeningHours" });
  const untyped = store.staff
    .filter((member) => member.employmentType === null)
    .map((member) => member.fullName)
    .sort((left, right) => left.localeCompare(right));
  if (untyped.length > 0) setup.push({ kind: "noEmploymentType", fullNames: untyped });
  for (const weekStart of [thisWeekStart, nextWeekStart]) {
    const count = store.shifts.filter(
      (shift) => !staffIds.has(shift.staffId) && shift.date >= today && isWithinWeek(shift.date, weekStart),
    ).length;
    if (count > 0) setup.push({ kind: "removedStaffShifts", weekStart, count });
  }

  const thisWeek = weekItems(store, thisWeekStart, today, knownShifts);
  const nextWeek = weekItems(store, nextWeekStart, today, knownShifts);
  return {
    storeId: store.storeId,
    name: store.name,
    thisWeekStart,
    nextWeekStart,
    thisWeek,
    nextWeek,
    setup,
    total: thisWeek.length + nextWeek.length + setup.length,
  };
}

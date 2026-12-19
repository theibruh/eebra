import type { PublishedShift } from "./types.ts";
import { addDays } from "./roster-week.ts";

// The awards ask for 7 days' notice of a roster change, unless the person agrees
// (Retail 10.10 and 15.9(e), Restaurant 15.3(d), Hospitality 15.5(d) and 15.6(a))
export const ROSTER_CHANGE_NOTICE_DAYS = 7;

export type PublishedChangeKind = "added" | "removed" | "changed";

// One cell that differs between the published copy and the shifts in the week now
export interface PublishedChange {
  date: string;
  staffId: string;
  kind: PublishedChangeKind;
  // Missing for an added shift
  before?: PublishedShift;
  // Missing for a removed shift
  after?: PublishedShift;
}

function cellKey(shift: { date: string; staffId: string }): string {
  return `${shift.date}|${shift.staffId}`;
}

function sameShift(left: PublishedShift, right: PublishedShift): boolean {
  return (
    left.templateName === right.templateName &&
    left.startTime === right.startTime &&
    left.endTime === right.endTime &&
    left.unpaidBreakMinutes === right.unpaidBreakMinutes
  );
}

// Keeps only the fields staff see, so extra fields on a record never count as a change
export function toPublishedShift(shift: PublishedShift): PublishedShift {
  return {
    date: shift.date,
    staffId: shift.staffId,
    templateName: shift.templateName,
    startTime: shift.startTime,
    endTime: shift.endTime,
    unpaidBreakMinutes: shift.unpaidBreakMinutes,
  };
}

// Every cell that was added, removed or changed since the week was published, sorted by date then person.
// A week never published has every shift as added.
export function publishedChanges(published: readonly PublishedShift[], current: readonly PublishedShift[]): PublishedChange[] {
  const before = new Map(published.map((shift) => [cellKey(shift), shift]));
  const after = new Map(current.map((shift) => [cellKey(shift), shift]));
  const changes: PublishedChange[] = [];

  for (const [key, now] of after) {
    const was = before.get(key);
    if (!was) changes.push({ date: now.date, staffId: now.staffId, kind: "added", after: toPublishedShift(now) });
    else if (!sameShift(was, now)) {
      changes.push({ date: now.date, staffId: now.staffId, kind: "changed", before: toPublishedShift(was), after: toPublishedShift(now) });
    }
  }
  for (const [key, was] of before) {
    if (!after.has(key)) changes.push({ date: was.date, staffId: was.staffId, kind: "removed", before: toPublishedShift(was) });
  }

  return changes.sort((left, right) =>
    left.date === right.date ? left.staffId.localeCompare(right.staffId) : left.date.localeCompare(right.date),
  );
}

// The changes that would reach staff with less than 7 days' notice if published today. Days already
// past are left out (a correction to a past day tells nobody about a future shift).
export function shortNoticeChanges(changes: readonly PublishedChange[], today: string): PublishedChange[] {
  const firstFullNoticeDay = addDays(today, ROSTER_CHANGE_NOTICE_DAYS);
  return changes.filter((change) => change.date >= today && change.date < firstFullNoticeDay);
}

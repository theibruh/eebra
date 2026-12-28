// A staff member's own roster: the weeks they see, the changes made to their shifts after a week was
// published, and their agreement to each change. Pure, used by the API and the browser.
import type { PublishedShift } from "./types.ts";
import { isSmallChange, sameDetails, sameWork, type PublishedChange, type PublishHistoryEntry } from "./roster-lifecycle.ts";
import { addDays, isWithinWeek, weekStartFor } from "./roster-week.ts";

// Staff see the week holding today, this many weeks before it and this many after it
export const MY_ROSTER_WEEKS_BACK = 2;
export const MY_ROSTER_WEEKS_AHEAD = 6;

// The Changes list stops at this many, newest first, so the reply stays small
export const MY_CHANGES_CEILING = 100;

// The week starts a staff member sees at one store, oldest first. Every store keeps its own week start day.
export function myRosterWeekStarts(today: string, weekStartDay: number): string[] {
  const current = weekStartFor(today, weekStartDay);
  const weeks: string[] = [];
  for (let offset = -MY_ROSTER_WEEKS_BACK; offset <= MY_ROSTER_WEEKS_AHEAD; offset++) {
    weeks.push(addDays(current, offset * 7));
  }
  return weeks;
}

// Stored as PK STORE#<storeId>, SK AGREE#<weekStart>#<publishAt>#<date>#<staffId>. One per change a person
// agreed to. Written once and never changed or deleted: it is the written agreement the awards accept.
export interface ChangeAgreementRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  weekStart: string;
  // The publish the change went out in, the at of its history record
  publishAt: string;
  date: string;
  staffId: string;
  // The login that agreed, always the person's own
  userId: string;
  email: string;
  agreedAt: string;
  // A copy of the change as it was shown, so the record proves what was agreed to
  change: PublishedChange;
}

export function agreementSortKey(weekStart: string, publishAt: string, date: string, staffId: string): string {
  return `AGREE#${weekStart}#${publishAt}#${date}#${staffId}`;
}

// Only the hours are agreed to, so a break or note changed since doesn't undo a change of hours. A change that was
// only about those (detailsToo) is old news once they change again.
function sameShift(left: PublishedShift | undefined, right: PublishedShift | undefined, detailsToo: boolean): boolean {
  if (left === undefined || right === undefined) return left === right;
  return sameWork(left, right) && (!detailsToo || sameDetails(left, right));
}

// A publish of one week, as read from its history record
export type HistoryForWeek = Pick<PublishHistoryEntry, "at" | "changes"> & { weekStart: string };

// Whether a change from one publish still describes the person's shift that day. It doesn't when a later
// publish changed the same day again, or when the published copy now holds something else (a history record
// keeps at most 300 changes, so the copy is checked too).
export function isChangeStillCurrent(
  change: PublishedChange,
  publishAt: string,
  laterPublishes: readonly HistoryForWeek[],
  publishedNow: readonly PublishedShift[] | null,
): boolean {
  const small = isSmallChange(change);
  for (const later of laterPublishes) {
    if (later.at <= publishAt) continue;
    if (later.changes.some((other) => other.date === change.date && other.staffId === change.staffId && (small || !isSmallChange(other)))) return false;
  }
  if (publishedNow === null) return false;
  const now = publishedNow.find((shift) => shift.date === change.date && shift.staffId === change.staffId);
  return sameShift(now, change.after, small);
}

export interface MyChange {
  weekStart: string;
  publishAt: string;
  change: PublishedChange;
  // Still what the published roster says for that day
  current: boolean;
}

// The changes one person had in a store's publishes, newest publish first, then by day. Only changes to
// their own shifts; a first publish lists none.
export function myChangesFrom(
  staffId: string,
  history: readonly HistoryForWeek[],
  publishedNowByWeek: ReadonlyMap<string, readonly PublishedShift[]>,
): MyChange[] {
  const found: MyChange[] = [];
  for (const entry of history) {
    if (!entry.changes.some((change) => change.staffId === staffId)) continue;
    const sameWeek = history.filter((other) => other.weekStart === entry.weekStart);
    for (const change of entry.changes) {
      if (change.staffId !== staffId || !isWithinWeek(change.date, entry.weekStart)) continue;
      found.push({
        weekStart: entry.weekStart,
        publishAt: entry.at,
        change,
        current: isChangeStillCurrent(change, entry.at, sameWeek, publishedNowByWeek.get(entry.weekStart) ?? null),
      });
    }
  }
  return found.sort((left, right) =>
    left.publishAt === right.publishAt ? left.change.date.localeCompare(right.change.date) : right.publishAt.localeCompare(left.publishAt),
  );
}

// noNeed: only the break times or the note changed, which staff see but never have to agree to
// ownLeave: the shift came off a day they asked to have off and were given, so there is nothing to agree to
export type AgreeRefusal = "dayPassed" | "replaced" | "noNeed" | "ownLeave";

// Null when the person can agree to this change now. A day already past needs no agreement, and a change a
// later publish replaced is no longer what they'll work.
export function agreeRefusal(change: PublishedChange, current: boolean, today: string, onApprovedLeave: boolean): AgreeRefusal | null {
  if (change.date < today) return "dayPassed";
  if (!current) return "replaced";
  if (isSmallChange(change)) return "noNeed";
  if (change.kind === "removed" && onApprovedLeave) return "ownLeave";
  return null;
}

// The Changes list as sent to the person: ones still waiting for their agreement first (so a long run of newer,
// settled changes never pushes one out), then the rest, each group newest publish first, then by day.
// Cut to MY_CHANGES_CEILING.
export function keepMyChanges<T extends { publishAt: string; date: string; agreedAt: string | null; cannotAgree: AgreeRefusal | null }>(
  changes: readonly T[],
): T[] {
  const waiting = (change: T) => change.agreedAt === null && change.cannotAgree === null;
  return [...changes]
    .sort((left, right) => {
      if (waiting(left) !== waiting(right)) return waiting(left) ? -1 : 1;
      if (left.publishAt !== right.publishAt) return right.publishAt.localeCompare(left.publishAt);
      return left.date.localeCompare(right.date);
    })
    .slice(0, MY_CHANGES_CEILING);
}

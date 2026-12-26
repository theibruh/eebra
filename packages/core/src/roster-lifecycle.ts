import type { EmploymentType, PublishedShift } from "./types.ts";
import type { AwardCode } from "./awards/award-types.ts";
import { addDays } from "./roster-week.ts";
import { copiedBreaks, sameBreaks } from "./shift-breaks.ts";
import { copiedArea, sameArea } from "./job-areas.ts";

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

// The same shift, whatever its breaks are timed for
export function sameWork(left: Omit<PublishedShift, "staffId">, right: Omit<PublishedShift, "staffId">): boolean {
  return (
    left.templateName === right.templateName &&
    left.startTime === right.startTime &&
    left.endTime === right.endTime &&
    left.unpaidBreakMinutes === right.unpaidBreakMinutes
  );
}

// Everything staff see besides the hours: when the breaks are, where they work and the note
export function sameDetails(left: Omit<PublishedShift, "staffId">, right: Omit<PublishedShift, "staffId">): boolean {
  return sameBreaks(left, right) && sameArea(left, right) && (left.staffNote ?? null) === (right.staffNote ?? null);
}

function sameShift(left: PublishedShift, right: PublishedShift): boolean {
  return sameWork(left, right) && sameDetails(left, right);
}

// A change of break times, of the area or of the note only: the same shift and the same unpaid minutes. Staff see it, but it changes no hours and no
// pay, so it needs no notice and no agreement.
export function isSmallChange(change: Pick<PublishedChange, "before" | "after">): boolean {
  return change.before !== undefined && change.after !== undefined && sameWork(change.before, change.after);
}

// Only the note for staff is different
export function isNoteOnly(left: Omit<PublishedShift, "staffId">, right: Omit<PublishedShift, "staffId">): boolean {
  return sameWork(left, right) && sameBreaks(left, right) && sameArea(left, right) && (left.staffNote ?? null) !== (right.staffNote ?? null);
}

// Only where in the store they work is different
export function isAreaOnly(left: Omit<PublishedShift, "staffId">, right: Omit<PublishedShift, "staffId">): boolean {
  return sameWork(left, right) && sameBreaks(left, right) && !sameArea(left, right) && (left.staffNote ?? null) === (right.staffNote ?? null);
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
    ...copiedBreaks(shift),
    ...(shift.staffNote ? { staffNote: shift.staffNote } : {}),
    ...copiedArea(shift),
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

// Which award rule a change to a published roster falls under, for one person. Research 20 Dec 2026, two agents
// agreed, written up under "Roster change notice" in sources.md.
// retailPartTime: Retail 10.10(a), 10.6 Note 3. 7 days' written notice of a pattern change, 48 hours in an
//   emergency; guaranteed hours change only by written agreement.
// retailOther: Retail 15.9(d), (e). Full timers and casuals: 7 days' written notice of a permanent change
//   (14 days if they disagree); with less only by agreement before they start, for an unexpected need.
// fastFoodPartTime: Fast Food 10.5 to 10.7. No notice period; the agreed pattern changes only by written agreement.
// sevenDaysOrAgreement: Restaurant 15.3(d), Hospitality 15.5(d) and 15.6(a), full and part time.
// noAward: the store has no award yet, so the rule is not known.
export type ChangeNoticeRule = "retailPartTime" | "retailOther" | "fastFoodPartTime" | "sevenDaysOrAgreement" | "noAward";

// The rule for this person, or null when their award sets none (Fast Food full timers and casuals, Restaurant and
// Hospitality casuals). A type not set yet is read as the strictest choice, so nothing is missed.
export function changeNoticeRule(awardCode: AwardCode | null, employmentType: EmploymentType | null): ChangeNoticeRule | null {
  switch (awardCode) {
    case null:
      return "noAward";
    case "MA000004":
      return employmentType === "partTime" ? "retailPartTime" : "retailOther";
    case "MA000003":
      return employmentType === "partTime" || employmentType === null ? "fastFoodPartTime" : null;
    case "MA000119":
    case "MA000009":
      return employmentType === "casual" ? null : "sevenDaysOrAgreement";
  }
}

export interface NoticeNeeded {
  change: PublishedChange;
  rule: ChangeNoticeRule;
}

// The changes that need notice or the person's agreement if published today. Notice rules count from today, so
// only changes under 7 days away are listed; a Fast Food part timer's agreed pattern needs written agreement
// however far ahead. Days already past are left out (a correction to a past day changes nothing ahead).
export function changesNeedingNotice(
  changes: readonly PublishedChange[],
  today: string,
  ruleFor: (staffId: string) => ChangeNoticeRule | null,
): NoticeNeeded[] {
  const firstFullNoticeDay = addDays(today, ROSTER_CHANGE_NOTICE_DAYS);
  const needed: NoticeNeeded[] = [];
  for (const change of changes) {
    if (change.date < today || isSmallChange(change)) continue;
    const rule = ruleFor(change.staffId);
    if (rule === null) continue;
    if (rule === "fastFoodPartTime" || change.date < firstFullNoticeDay) needed.push({ change, rule });
  }
  return needed;
}

// A history record keeps at most this many changes, so it always fits in one DynamoDB item (400 KB cap).
// A change with six breaks on each side can be long, so the list also stops at a size, and a page of history stays
// well inside Lambda's 6 MB reply. More than 300 changes in one publish is a whole roster
// rewritten, and the count still says how many there were.
export const PUBLISH_HISTORY_CHANGE_CEILING = 300;
export const PUBLISH_HISTORY_BYTE_CEILING = 250_000;

// About how much room something takes when saved. Text is counted in bytes, so names in any alphabet are right.
export function savedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

// How many publishes one history request returns, newest first. Older ones load on request.
export const PUBLISH_HISTORY_PAGE_SIZE = 10;

// One publish of a week, kept for good. Never changed after it is written.
export interface PublishHistoryEntry {
  at: string;
  byUserId: string;
  byEmail: string;
  // The week had never been published before, so there is nothing to compare and no changes are listed
  firstPublish: boolean;
  // Shifts in the week once published
  shiftCount: number;
  // Every change since the last publish, even ones past the ceiling
  changeCount: number;
  // The first changes, up to the two ceilings, sorted by date then person
  changes: PublishedChange[];
  // Names at publish time of the people in the changes, so a person removed later still reads by name
  names: Record<string, string>;
}

export interface PublishHistoryInput {
  // The copy staff saw before this publish, null when the week was never published
  previous: readonly PublishedShift[] | null;
  // The shifts going out now
  current: readonly PublishedShift[];
  at: string;
  byUserId: string;
  byEmail: string;
  // The person's name today, or null when they were removed from the store
  nameOf: (staffId: string) => string | null;
}

// Builds the history record for one publish
export function buildPublishHistoryEntry(input: PublishHistoryInput): PublishHistoryEntry {
  const firstPublish = input.previous === null;
  const allChanges = firstPublish ? [] : publishedChanges(input.previous!, input.current);
  const changes: PublishedChange[] = [];
  let bytes = 0;
  for (const change of allChanges.slice(0, PUBLISH_HISTORY_CHANGE_CEILING)) {
    bytes += savedBytes(change);
    if (bytes > PUBLISH_HISTORY_BYTE_CEILING) break;
    changes.push(change);
  }
  const names: Record<string, string> = {};
  for (const change of changes) {
    if (change.staffId in names) continue;
    const name = input.nameOf(change.staffId);
    if (name !== null) names[change.staffId] = name;
  }
  return {
    at: input.at,
    byUserId: input.byUserId,
    byEmail: input.byEmail,
    firstPublish,
    shiftCount: input.current.length,
    changeCount: allChanges.length,
    changes,
    names,
  };
}

// The short line for one publish in the history list, like "Published 12 shifts" or "2 changes"
export function publishHistorySummary(entry: Pick<PublishHistoryEntry, "firstPublish" | "shiftCount" | "changeCount">): string {
  if (entry.firstPublish) {
    if (entry.shiftCount === 0) return "Published with no shifts";
    return entry.shiftCount === 1 ? "Published 1 shift" : `Published ${entry.shiftCount} shifts`;
  }
  if (entry.changeCount === 0) return "Published again, no changes";
  return entry.changeCount === 1 ? "1 change" : `${entry.changeCount} changes`;
}

// A week is locked once it is over and ready for pay, so it can only be locked from the day after its last day.
// Locking earlier would stop a manager from recording a sick call or a replacement (only owners can unlock).
export function weekLastDay(weekStart: string): string {
  return addDays(weekStart, 6);
}

export function canLockWeek(weekStart: string, today: string): boolean {
  return today > weekLastDay(weekStart);
}

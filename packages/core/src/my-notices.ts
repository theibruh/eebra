import type { RequestKind, StaffRequestRecord } from "./staff-requests.ts";
import type { AvailabilityRecord } from "./staff-availability.ts";
import type { ShiftOfferRecord } from "./shift-offers.ts";

// What a person's own bell tells them: answers to what they asked for, their roster coming out or changing, shifts offered
// to them, and a manager changing their clock times. Worked out from records Eebra already keeps, so there is nothing
// extra to save or to get out of step. Pure, used by the API and the browser.

export const NOTICE_DAYS = 30;
export const NOTICES_CEILING = 50;

// added: a whole shift they never clocked. finishSet: the finish after a forgotten clock out.
export type TimeChange = "changed" | "notWorked" | "added" | "finishSet";

export type NoticeBody<Shift> =
  // added: a manager put it in for them. note: what the manager wrote to them, if anything.
  | { kind: "timeOff"; approved: boolean; cancelled: boolean; added: boolean; request: RequestKind; startDate: string; endDate: string; note: string | null }
  | { kind: "availability"; approved: boolean; cancelled: boolean; added: boolean; from: string; note: string | null }
  | { kind: "rosterOut"; weekStart: string; shifts: number; minutes: number }
  | { kind: "shiftsChanged"; weekStart: string; changes: { date: string; before: Shift | null; after: Shift | null }[]; agree: boolean }
  | { kind: "offeredToYou"; date: string; startTime: string; endTime: string; fromName: string | null }
  // notYours: they asked for a shift and it went to someone else, was closed or was taken back
  | { kind: "notYours" | "offerClosed"; date: string }
  | { kind: "saidNo"; date: string; toName: string | null }
  | { kind: "timesChanged"; date: string; what: TimeChange };

export type Notice<Shift = unknown> = NoticeBody<Shift> & { id: string; at: string; storeId: string; storeName: string };

export interface MyDayChange<Shift> {
  weekStart: string;
  publishAt: string;
  date: string;
  before: Shift | null;
  after: Shift | null;
  current: boolean;
  agreedAt: string | null;
  cannotAgree: string | null;
}

export interface OfferNews {
  offer: Pick<ShiftOfferRecord, "offerId" | "date" | "shift" | "createdAt" | "answeredAt" | "updatedAt">;
  role: "offeredToYou" | "notYours" | "offerClosed" | "saidNo";
  // Who offered it, or who said no
  name: string | null;
}

export interface StoreNoticeInput<Shift> {
  storeId: string;
  storeName: string;
  // The login the bell belongs to: what they decided themselves is no news to them
  userId: string;
  email: string;
  requests: readonly Pick<StaffRequestRecord, "requestId" | "kind" | "startDate" | "endDate" | "status" | "createdAt" | "createdByUserId" | "createdByManager" | "decidedAt" | "decidedByUserId" | "decisionNote" | "cancelledAt" | "cancelledByEmail">[];
  availability: readonly Pick<AvailabilityRecord, "availabilityId" | "effectiveFrom" | "status" | "createdAt" | "createdByUserId" | "createdByManager" | "decidedAt" | "decidedByUserId" | "decisionNote" | "cancelledAt" | "cancelledByEmail">[];
  // Published weeks only, with their own shifts in them now
  weeks: readonly { weekStart: string; firstPublishedAt: string; shifts: readonly { date: string; paidMinutes: number; away?: boolean }[] }[];
  changes: readonly MyDayChange<Shift>[];
  // "<weekStart>|<publishAt>" of the publishes this person made themselves
  ownPublishes: ReadonlySet<string>;
  offers: readonly OfferNews[];
  // What managers did to their clock times
  timeChanges: readonly { timeId: string; date: string; at: string; byUserId: string; what: TimeChange }[];
}

type Answered = { status: string; createdAt: string; createdByUserId: string; createdByManager: boolean; decidedAt?: string | null; decidedByUserId?: string | null; decisionNote?: string | null; cancelledAt?: string | null; cancelledByEmail?: string | null };

// When it was answered and how, or null when there is no answer or it was their own doing
function answerOf(record: Answered, me: { userId: string; email: string }): { at: string; approved: boolean; cancelled: boolean; added: boolean; note: string | null } | null {
  // Taken back by a manager after it was approved, so they are expected at work again
  if (record.status === "cancelled") {
    if (!record.cancelledAt || !record.cancelledByEmail || record.cancelledByEmail === me.email) return null;
    return { at: record.cancelledAt, approved: false, cancelled: true, added: false, note: null };
  }
  if (record.status !== "approved" && record.status !== "rejected") return null;
  // One a manager puts in is approved from the start
  const added = record.createdByManager;
  const by = record.decidedByUserId ?? record.createdByUserId;
  const at = record.decidedAt ?? (added ? record.createdAt : null);
  if (at === null || by === me.userId) return null;
  return { at, approved: record.status === "approved", cancelled: false, added, note: record.decisionNote ?? null };
}

export function storeNotices<Shift>(input: StoreNoticeInput<Shift>): Notice<Shift>[] {
  const found: Notice<Shift>[] = [];
  const add = (id: string, at: string, body: NoticeBody<Shift>) => found.push({ ...body, id: `${input.storeId}.${id}`, at, storeId: input.storeId, storeName: input.storeName });

  for (const record of input.requests) {
    const answer = answerOf(record, input);
    if (answer) add(record.requestId, answer.at, { kind: "timeOff", approved: answer.approved, cancelled: answer.cancelled, added: answer.added, note: answer.note, request: record.kind, startDate: record.startDate, endDate: record.endDate });
  }
  for (const record of input.availability) {
    const answer = answerOf(record, input);
    if (answer) add(record.availabilityId, answer.at, { kind: "availability", approved: answer.approved, cancelled: answer.cancelled, added: answer.added, note: answer.note, from: record.effectiveFrom });
  }
  for (const week of input.weeks) {
    if (input.ownPublishes.has(`${week.weekStart}|${week.firstPublishedAt}`)) continue;
    const working = week.shifts.filter((shift) => !shift.away);
    // Someone put on the roster after it came out hears about that as a change
    const wasThere = working.some(({ date }) => {
      const first = input.changes.filter((change) => change.weekStart === week.weekStart && change.date === date).sort((left, right) => left.publishAt.localeCompare(right.publishAt))[0];
      return !first || first.before !== null;
    });
    if (wasThere) add(`out.${week.weekStart}`, week.firstPublishedAt, { kind: "rosterOut", weekStart: week.weekStart, shifts: working.length, minutes: working.reduce((sum, shift) => sum + shift.paidMinutes, 0) });
  }
  // One publish is one piece of news, however many of their days it changed. A change since changed again is old news.
  const byPublish = new Map<string, MyDayChange<Shift>[]>();
  for (const change of input.changes) {
    if (!change.current || input.ownPublishes.has(`${change.weekStart}|${change.publishAt}`)) continue;
    const key = `${change.weekStart}.${change.publishAt}`;
    byPublish.set(key, [...(byPublish.get(key) ?? []), change]);
  }
  for (const [key, changes] of byPublish) {
    const days = [...changes].sort((left, right) => left.date.localeCompare(right.date));
    add(`change.${key}`, days[0]!.publishAt, {
      kind: "shiftsChanged",
      weekStart: days[0]!.weekStart,
      changes: days.map(({ date, before, after }) => ({ date, before, after })),
      agree: days.some((change) => change.agreedAt === null && change.cannotAgree === null),
    });
  }
  for (const { offer, role, name } of input.offers) {
    const id = `${role}.${offer.date}.${offer.offerId}`;
    if (role === "offeredToYou") add(id, offer.createdAt, { kind: role, date: offer.date, startTime: offer.shift.startTime, endTime: offer.shift.endTime, fromName: name });
    else if (role === "saidNo") add(id, offer.updatedAt, { kind: role, date: offer.date, toName: name });
    else add(id, offer.answeredAt ?? offer.updatedAt, { kind: role, date: offer.date });
  }
  // The latest change to each clock time. An older one says nothing useful once it was changed again.
  const latest = new Map<string, StoreNoticeInput<Shift>["timeChanges"][number]>();
  for (const change of input.timeChanges) {
    const seen = latest.get(change.timeId);
    if (!seen || seen.at < change.at) latest.set(change.timeId, change);
  }
  for (const change of latest.values()) {
    if (change.byUserId !== input.userId) add(`times.${change.timeId}`, change.at, { kind: "timesChanged", date: change.date, what: change.what });
  }
  return found;
}

// Someone who never opened the list isn't told a month of old news is new
const FIRST_LOOK_DAYS = 3;

// Newest first, the last 30 days, at most 50. isNew: since they last opened the list.
export function keepNotices<Shift>(notices: readonly Notice<Shift>[], nowMillis: number, seenAt: string | null): (Notice<Shift> & { isNew: boolean })[] {
  const newAfter = seenAt ?? new Date(nowMillis - FIRST_LOOK_DAYS * 86_400_000).toISOString();
  const oldest = new Date(nowMillis - NOTICE_DAYS * 86_400_000).toISOString();
  return notices
    .filter((notice) => notice.at >= oldest)
    .sort((left, right) => right.at.localeCompare(left.at) || left.id.localeCompare(right.id))
    .slice(0, NOTICES_CEILING)
    .map((notice) => ({ ...notice, isNew: notice.at > newAfter }));
}

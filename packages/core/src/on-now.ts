import { clockStateOf, isStaleOpen, rosterCandidateFor, shiftMoments, type ClockBreak } from "./clock-times.ts";
import type { StoreTimeZone } from "./kiosk.ts";

// Who is at the store right now, and who should be but hasn't clocked in. Shown on the Dashboard of a store with a clock in
// tablet. Pure.

// A minute or two late isn't worth a phone call
export const LATE_AFTER_MINUTES = 5;

export interface OnNow {
  // The store's own clock when this was read
  timeZone: StoreTimeZone;
  at: string;
  in: { staffId: string; fullName: string; since: string; onBreak: boolean }[];
  late: { staffId: string; fullName: string; startTime: string; phone: string | null; finished: boolean }[];
}

type RosterCell = NonNullable<Parameters<typeof rosterCandidateFor>[0]> & { staffId: string };

export function onNow(input: {
  timeZone: StoreTimeZone;
  nowMillis: number;
  staff: readonly { staffId: string; fullName: string; contactPhone: string | null }[];
  open: readonly { staffId: string; inAt: string; breaks: ClockBreak[] }[];
  // Everyone with any clock time today, finished ones and ones a manager added too
  clockedToday: ReadonlySet<string>;
  // Today's shifts, as rostered now and as staff were last shown. No published copy means nobody was told, so nobody is late.
  draft: readonly RosterCell[];
  published: readonly RosterCell[] | null;
}): OnNow {
  const people = new Map(input.staff.map((person) => [person.staffId, person]));
  const inNow = input.open
    .filter((record) => people.has(record.staffId) && !isStaleOpen(record, input.nowMillis))
    .map((record) => ({ staffId: record.staffId, fullName: people.get(record.staffId)!.fullName, since: record.inAt, onBreak: clockStateOf(record) === "onBreak" }))
    .sort((left, right) => left.since.localeCompare(right.since) || left.fullName.localeCompare(right.fullName));
  const here = new Set([...input.clockedToday, ...inNow.map((person) => person.staffId)]);
  const late = (input.published === null ? [] : input.staff).flatMap((person) => {
    if (here.has(person.staffId)) return [];
    const draft = input.draft.find((shift) => shift.staffId === person.staffId) ?? null;
    // Taken off the roster since it was published: a manager knows they aren't coming
    if (draft === null) return [];
    const shift = rosterCandidateFor(draft, input.published!.find((one) => one.staffId === person.staffId) ?? null);
    if (!shift || shift.absent) return [];
    const { startAt, endAt } = shiftMoments(input.timeZone, shift);
    if (input.nowMillis < startAt + LATE_AFTER_MINUTES * 60_000) return [];
    return [{ staffId: person.staffId, fullName: person.fullName, startTime: shift.startTime, phone: person.contactPhone, finished: input.nowMillis >= endAt }];
  });
  late.sort((left, right) => left.startTime.localeCompare(right.startTime) || left.fullName.localeCompare(right.fullName));
  return { timeZone: input.timeZone, at: new Date(input.nowMillis).toISOString(), in: inNow, late };
}

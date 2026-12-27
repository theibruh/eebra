import { clockStateOf, isStaleOpen, rosterCandidateFor, shiftMoments, type ClockBreak } from "./clock-times.ts";
import { localMomentIn, type StoreTimeZone } from "./kiosk.ts";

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
  // The clock times in force for these days, finished ones and ones a manager added too. date is the shift's own day.
  clocked: readonly { staffId: string; date: string; outAt: string | null; notWorked: boolean }[];
  // Yesterday's and today's shifts, yesterday's for a night that isn't over: as rostered now, and as staff were last shown
  draft: readonly RosterCell[];
  published: readonly RosterCell[];
  // On approved time off that day
  isAway: (staffId: string, date: string) => boolean;
}): OnNow {
  const people = new Map(input.staff.map((person) => [person.staffId, person]));
  const inNow = input.open
    .filter((record) => people.has(record.staffId) && !isStaleOpen(record, input.nowMillis))
    .map((record) => ({ staffId: record.staffId, fullName: people.get(record.staffId)!.fullName, since: record.inAt, onBreak: clockStateOf(record) === "onBreak" }))
    .sort((left, right) => left.since.localeCompare(right.since) || left.fullName.localeCompare(right.fullName));
  const here = new Set(inNow.map((person) => person.staffId));
  const today = localMomentIn(input.timeZone, input.nowMillis).date;
  // A shift taken off the roster since it was published isn't in the draft, and a manager knows they aren't coming
  const late = input.draft.flatMap((draft) => {
    const person = people.get(draft.staffId);
    if (!person || here.has(draft.staffId) || input.isAway(draft.staffId, draft.date)) return [];
    const published = input.published.find((one) => one.staffId === draft.staffId && one.date === draft.date) ?? null;
    // Nobody has shown them this shift yet. Someone covering was asked directly.
    if (published === null && !draft.coversStaffId) return [];
    const shift = rosterCandidateFor(draft, published);
    if (!shift || shift.absent) return [];
    const { startAt, endAt } = shiftMoments(input.timeZone, shift);
    const finished = input.nowMillis >= endAt;
    if (input.nowMillis < startAt + LATE_AFTER_MINUTES * 60_000 || (finished && shift.date !== today)) return [];
    // Something that ended before this shift began was other work
    const came = input.clocked.some((one) => one.staffId === draft.staffId && one.date === draft.date && !one.notWorked && (one.outAt === null || Date.parse(one.outAt) > startAt));
    return came ? [] : [{ staffId: person.staffId, fullName: person.fullName, startTime: shift.startTime, phone: person.contactPhone, finished, startAt }];
  });
  late.sort((left, right) => left.startAt - right.startAt || left.fullName.localeCompare(right.fullName));
  return { timeZone: input.timeZone, at: new Date(input.nowMillis).toISOString(), in: inNow, late: late.map(({ startAt: _, ...person }) => person) };
}

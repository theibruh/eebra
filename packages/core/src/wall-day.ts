import { MATCH_BEFORE_START_MINUTES, isStaleOpen, shiftMoments, type ClockBreak, type RosteredCandidate } from "./clock-times.ts";
import { localMomentIn, utcFromLocal, type StoreTimeZone } from "./kiosk.ts";
import { BREAK_NEAR_MINUTES, breakEndsAt, type BreakLengths } from "./kiosk-countdown.ts";
import { inShiftOrder, type PlannedBreak } from "./shift-breaks.ts";
import { addDays } from "./roster-week.ts";
import { formatClockTime, formatDuration, minuteOfDay } from "./shift-math.ts";

// What the clock in tablet shows under each name before anyone types a PIN: the shift, the time left and the breaks, who
// comes first, and the tabs. Customers may see this screen, so it never says why someone isn't working. Pure, and free of
// award data. Only ever a reminder: nothing here changes a clock time or pay.

export interface WallShift {
  startTime: string;
  endTime: string;
  startAt: string;
  endAt: string;
  breaks: PlannedBreak[];
}

// One person's day as the API sends it
export interface WallDay {
  // The shift they are working, or the next one today. Null when there is none: a day off, leave and a sick call look the same.
  shift: WallShift | null;
  open: { inAt: string; breaks: Pick<ClockBreak, "kind" | "startAt" | "endAt">[]; breakMinutes: BreakLengths } | null;
  // When they finished today, with nothing left to work
  finishedAt: string | null;
}

type OpenRecord = { inAt: string; breaks: readonly ClockBreak[]; rostered: { date: string; startTime: string; endTime: string; breaks?: PlannedBreak[] | null } | null };

const toWallShift = (zone: StoreTimeZone, shift: { date: string; startTime: string; endTime: string; breaks?: PlannedBreak[] | null }): WallShift => {
  const { startAt, endAt } = shiftMoments(zone, shift);
  return { startTime: shift.startTime, endTime: shift.endTime, startAt: new Date(startAt).toISOString(), endAt: new Date(endAt).toISOString(), breaks: shift.breaks ?? [] };
};

export function wallDayOf(input: {
  timeZone: StoreTimeZone;
  nowMillis: number;
  // Yesterday's shift, for a night that isn't over, today's, and tomorrow's for one just after midnight
  shifts: readonly RosteredCandidate[];
  open: (OpenRecord & { breakMinutes: BreakLengths }) | null;
  // Their finished clock times for those days, as they count now
  clocked: readonly { date: string; outAt: string | null; notWorked: boolean }[];
  isAway: (date: string) => boolean;
}): WallDay {
  const { timeZone, nowMillis, open } = input;
  if (open && !isStaleOpen(open, nowMillis)) {
    return {
      shift: open.rostered ? toWallShift(timeZone, open.rostered) : null,
      open: { inAt: open.inAt, breaks: open.breaks.map(({ kind, startAt, endAt }) => ({ kind, startAt, endAt })), breakMinutes: open.breakMinutes },
      finishedAt: null,
    };
  }
  const today = localMomentIn(timeZone, nowMillis).date;
  const clocked = input.clocked.filter((one) => !one.notWorked);
  const next = input.shifts
    .filter((shift) => !shift.absent && !input.isAway(shift.date))
    .map((shift) => ({ date: shift.date, wall: toWallShift(timeZone, shift) }))
    .filter(({ date, wall }) => date === today || Date.parse(wall.endAt) > nowMillis)
    // As early as a clock in would count for it
    .filter(({ date, wall }) => date <= today || Date.parse(wall.startAt) - nowMillis <= MATCH_BEFORE_START_MINUTES * 60_000)
    // Something that ended before this shift began was other work
    .filter(({ date, wall }) => !clocked.some((one) => one.date === date && (one.outAt === null || Date.parse(one.outAt) > Date.parse(wall.startAt))))
    .sort((left, right) => left.wall.startAt.localeCompare(right.wall.startAt))[0];
  if (next) return { shift: next.wall, open: null, finishedAt: null };
  const outs = clocked.flatMap((one) => (one.outAt !== null && localMomentIn(timeZone, Date.parse(one.outAt)).date === today ? [one.outAt] : [])).sort();
  return { shift: null, open: null, finishedAt: outs.at(-1) ?? null };
}

const MINUTE = 60_000;
// The finish turns red this long before it, and stays red after
export const WALL_FINISH_NEAR_MINUTES = 10;
// Someone starting within this long moves up the list
export const WALL_SOON_MINUTES = 60;
// Many people never clock a rest break, so a missed one stops asking after this long. A meal break keeps asking.
const REST_ASKS_MINUTES = 15;

// Whole minutes until a moment, a part minute counting as one left
const minutesTo = (at: string, now: number) => Math.ceil((Date.parse(at) - now) / MINUTE) || 0;

export interface WallLine {
  words: string;
  small: boolean;
  tone: "calm" | "late" | "red";
}

const runningBreak = (day: WallDay) => day.open?.breaks.find((piece) => piece.endAt === null) ?? null;

function plannedEnd(one: PlannedBreak): string {
  const end = (minuteOfDay(one.startTime!) + one.minutes) % 1440;
  return `${String(Math.floor(end / 60)).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`;
}

function breakLinesOf(day: WallDay, zone: StoreTimeZone, now: number): WallLine[] {
  if (!day.shift || !day.open) return [];
  const { shift, open } = day;
  const startDate = localMomentIn(zone, Date.parse(shift.startAt)).date;
  const left: { one: PlannedBreak; minutes: number | null }[] = [];
  const seen = { meal: 0, rest: 0 };
  for (const one of inShiftOrder(shift.startTime, shift.breaks)) {
    seen[one.kind] += 1;
    // Breaks of a kind are had in order
    if (seen[one.kind] <= open.breaks.filter((piece) => piece.kind === one.kind).length) continue;
    if (one.startTime === null) {
      left.push({ one, minutes: null });
      continue;
    }
    // Off the store's own clock, so the night the clocks change is right too
    const breakDate = minuteOfDay(one.startTime) < minuteOfDay(shift.startTime) ? addDays(startDate, 1) : startDate;
    const minutes = minutesTo(new Date(utcFromLocal(zone, breakDate, one.startTime)).toISOString(), now);
    if (one.kind === "rest" && minutes < -(one.minutes + REST_ASKS_MINUTES)) continue;
    left.push({ one, minutes });
  }
  const onBreak = runningBreak(day) !== null;
  const nextUp = onBreak ? -1 : left.findIndex((each) => each.minutes !== null);
  return left.map(({ one, minutes }, index) => {
    const name = one.kind === "meal" ? "Meal" : "Rest";
    if (minutes === null) return { words: `${name} break, ${formatDuration(one.minutes)}, any time`, small: true, tone: "calm" };
    const span = `${formatClockTime(one.startTime!)} to ${formatClockTime(plannedEnd(one))}`;
    if (index !== nextUp) return { words: `${name} break ${span}`, small: true, tone: "calm" };
    const when = minutes > 0 ? `in ${formatDuration(minutes)}` : minutes === 0 ? "now" : `was due ${formatDuration(-minutes)} ago`;
    return { words: `${name} break ${when}, ${span}`, small: true, tone: minutes <= BREAK_NEAR_MINUTES ? "red" : "calm" };
  });
}

// The lines under a name. The first is the one that matters now.
export function wallLines(day: WallDay, zone: StoreTimeZone, now: number): WallLine[] {
  const { shift, open } = day;
  const clock = (at: string) => formatClockTime(localMomentIn(zone, Date.parse(at)).time);
  const line = (words: string, tone: WallLine["tone"] = "calm", small = false): WallLine => ({ words, small, tone });
  if (!open) {
    if (!shift) return [line(day.finishedAt ? `Finished ${clock(day.finishedAt)}` : "No shift today")];
    const start = minutesTo(shift.startAt, now);
    const times = `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}`;
    if (Date.parse(shift.endAt) <= now) return [line(`Shift was ${times}`)];
    if (start > 0) return [line(`Starts in ${formatDuration(start)}`), line(times, "calm", true)];
    return [start === 0 ? line("Starts now") : line(`${formatDuration(-start)} late`, "late"), line(`Shift is ${times}`, "calm", true)];
  }
  const lines: WallLine[] = [];
  const running = runningBreak(day);
  if (running) {
    const name = running.kind === "meal" ? "Meal break" : running.kind === "rest" ? "Rest break" : "Break";
    const length = running.kind ? open.breakMinutes[running.kind] : null;
    if (length === null) lines.push(line(`${name} since ${clock(running.startAt)}`));
    else {
      const back = breakEndsAt(running.startAt, length);
      const left = minutesTo(back, now);
      lines.push(line(left > 0 ? `${name}, ${formatDuration(left)} left` : left === 0 ? `${name}, time's up` : `${name}, ${formatDuration(-left)} over`, left <= Math.min(BREAK_NEAR_MINUTES, Math.ceil(length / 3)) ? "red" : "calm"));
      lines.push(line(`${left < 0 ? "Was due back" : "Back at"} ${clock(back)}`, "calm", true));
    }
  }
  if (shift) {
    const left = minutesTo(shift.endAt, now);
    const words = left > 0 ? `${formatDuration(left)} left, finishes ${formatClockTime(shift.endTime)}` : left === 0 ? `Finishes now, ${formatClockTime(shift.endTime)}` : `Shift ended ${formatDuration(-left)} ago`;
    lines.push(line(words, left <= WALL_FINISH_NEAR_MINUTES ? "red" : "calm", running !== null));
  } else lines.push(line(`Working since ${clock(open.inAt)}`, "calm", running !== null));
  return [...lines, ...breakLinesOf(day, zone, now)];
}

export const WALL_TABS = ["everyone", "onShift", "late", "meal", "rest"] as const;
export type WallTab = (typeof WALL_TABS)[number];
export const WALL_TAB_NAMES: Record<WallTab, string> = { everyone: "Everyone", onShift: "On shift", late: "Late", meal: "Meal break", rest: "Rest break" };

export function isLate(day: WallDay, now: number): boolean {
  return !day.open && day.shift !== null && minutesTo(day.shift.startAt, now) < 0 && Date.parse(day.shift.endAt) > now;
}

// On shift means at work, so someone on a break is there too
export function inWallTab(tab: WallTab, day: WallDay | undefined, now: number): boolean {
  if (tab === "everyone") return true;
  if (!day) return false;
  if (tab === "onShift") return day.open !== null;
  if (tab === "late") return isLate(day, now);
  const running = runningBreak(day);
  // A break saved before kinds existed shows with the meals, as it does after the PIN
  return running !== null && (running.kind ?? "meal") === tab;
}

// At work first, soonest finish at the top, then late, then starting within the hour, then everyone else by name
export function sortForWall<Person extends { displayName: string; day?: WallDay }>(people: readonly Person[], now: number): Person[] {
  const place = ({ day }: Person): [number, string] => {
    if (!day) return [3, ""];
    if (day.open) return [0, day.shift?.endAt ?? "9999"];
    if (isLate(day, now)) return [1, day.shift!.startAt];
    if (day.shift && Date.parse(day.shift.endAt) > now && minutesTo(day.shift.startAt, now) <= WALL_SOON_MINUTES) return [2, day.shift.startAt];
    return [3, ""];
  };
  return people
    .map((person) => ({ person, at: place(person) }))
    .sort((left, right) => left.at[0] - right.at[0] || left.at[1].localeCompare(right.at[1]) || left.person.displayName.localeCompare(right.person.displayName))
    .map(({ person }) => person);
}

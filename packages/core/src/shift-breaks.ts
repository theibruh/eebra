// The meal and rest breaks planned on a shift. A meal break is unpaid and a rest break is paid. A break may have a
// start time, or none ("any time"). The unpaid total the wage estimate uses is always the sum of the meal breaks, so
// planned times never change pay: once someone clocks, the clocked breaks decide. Pure, used by the API and the browser.
import type { AwardCode, BreakBand } from "./awards/award-types.ts";
import { AWARDS } from "./awards/base-rate.ts";
import { MINUTES_PER_DAY, formatClockTime, formatDuration, isClockTime, measureShift, minuteOfDay } from "./shift-math.ts";

export type BreakKind = "meal" | "rest";

export interface PlannedBreak {
  kind: BreakKind;
  minutes: number;
  // HH:MM on a 24 hour clock, or null for any time. On a shift past midnight 01:30 means the next morning.
  startTime: string | null;
}

// Two meal and two rest breaks are the most any award asks for, so this leaves room
export const PLANNED_BREAK_CEILING = 6;
export const BREAK_MINUTES_FLOOR = 5;
export const BREAK_MINUTES_CEILING = 120;
export const BREAK_KIND_LABELS: Record<BreakKind, string> = { meal: "Meal", rest: "Rest" };

export function unpaidMinutesOf(breaks: readonly PlannedBreak[]): number {
  return breaks.reduce((sum, one) => sum + (one.kind === "meal" ? one.minutes : 0), 0);
}

// Minutes from the start of the shift until a clock time on it. 01:30 on a 6pm shift is the next morning.
function minutesIn(shiftStart: string, clockTime: string): number {
  return (minuteOfDay(clockTime) - minuteOfDay(shiftStart) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

function clockAt(shiftStart: string, minutes: number): string {
  const total = (minuteOfDay(shiftStart) + minutes) % MINUTES_PER_DAY;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

// In the order they happen on the shift, the ones with no time last
export function inShiftOrder(shiftStart: string, breaks: readonly PlannedBreak[]): PlannedBreak[] {
  const spot = (one: PlannedBreak) => (one.startTime === null ? Infinity : minutesIn(shiftStart, one.startTime));
  return [...breaks].sort((left, right) => {
    const [a, b] = [spot(left), spot(right)];
    if (a !== b) return a < b ? -1 : 1;
    return left.kind === right.kind ? left.minutes - right.minutes : left.kind === "meal" ? -1 : 1;
  });
}

export type BreaksReading = { ok: true; breaks: PlannedBreak[] } | { ok: false; message: string };

// Reads a list of breaks from a request. Whether they fit the shift is breaksProblem's question.
export function readPlannedBreaks(raw: unknown): BreaksReading {
  if (!Array.isArray(raw)) return { ok: false, message: "Breaks must be a list" };
  if (raw.length > PLANNED_BREAK_CEILING) return { ok: false, message: `A shift can have at most ${PLANNED_BREAK_CEILING} breaks` };
  const breaks: PlannedBreak[] = [];
  for (const item of raw as unknown[]) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return { ok: false, message: "Each break needs a kind, minutes and a start time" };
    const fields = item as Record<string, unknown>;
    const unknownKey = Object.keys(fields).find((key) => key !== "kind" && key !== "minutes" && key !== "startTime");
    if (unknownKey !== undefined) return { ok: false, message: `Unknown break field: ${unknownKey}` };
    const { kind, minutes, startTime } = fields;
    if (kind !== "meal" && kind !== "rest") return { ok: false, message: "A break must be a meal or a rest break" };
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < BREAK_MINUTES_FLOOR || minutes > BREAK_MINUTES_CEILING) {
      return { ok: false, message: `A break must be ${BREAK_MINUTES_FLOOR} to ${BREAK_MINUTES_CEILING} whole minutes` };
    }
    if (startTime !== null && (typeof startTime !== "string" || !isClockTime(startTime))) {
      return { ok: false, message: "A break's start time must look like 12:30, or be null for any time" };
    }
    breaks.push({ kind, minutes, startTime });
  }
  return { ok: true, breaks };
}

// Why these breaks can't be on this shift, in plain words, or null when they fit
export function breaksProblem(startTime: string, endTime: string, breaks: readonly PlannedBreak[]): string | null {
  const { grossMinutes } = measureShift(startTime, endTime, 0);
  if (breaks.reduce((sum, one) => sum + one.minutes, 0) >= grossMinutes) return "The breaks must be shorter than the shift";
  let last: { one: PlannedBreak; end: number } | null = null;
  for (const one of inShiftOrder(startTime, breaks)) {
    if (one.startTime === null) continue;
    const from = minutesIn(startTime, one.startTime);
    const end = from + one.minutes;
    const name = `The ${one.kind} break at ${formatClockTime(one.startTime)}`;
    if (from >= grossMinutes) return `${name} is outside the shift, which is ${formatClockTime(startTime)} to ${formatClockTime(endTime)}`;
    if (end > grossMinutes) return `${name} runs past the end of the shift at ${formatClockTime(endTime)}`;
    if (last && from < last.end) return `${name} starts before the ${last.one.kind} break at ${formatClockTime(last.one.startTime!)} has finished`;
    last = { one, end };
  }
  return null;
}

// "Meal 12:30pm, 30m", or "Meal, 30m any time"
export function plannedBreakWords(one: PlannedBreak): string {
  const name = BREAK_KIND_LABELS[one.kind];
  return one.startTime === null ? `${name}, ${formatDuration(one.minutes)} any time` : `${name} ${formatClockTime(one.startTime)}, ${formatDuration(one.minutes)}`;
}

export interface ShiftWithBreaks {
  startTime: string;
  unpaidBreakMinutes: number;
  // Missing on shifts saved before breaks had kinds and times
  breaks?: PlannedBreak[] | null;
}

// Each break on a line of its own. An older shift only knows its total, so that is all it says: a time is never made up.
export function breakLines(shift: ShiftWithBreaks): string[] {
  if (shift.breaks) return inShiftOrder(shift.startTime, shift.breaks).map(plannedBreakWords);
  return shift.unpaidBreakMinutes > 0 ? [`${formatDuration(shift.unpaidBreakMinutes)} unpaid break`] : [];
}

// "Rest 10:30am, 10m; Meal 12:30pm, 30m", or "no breaks"
export function breaksInWords(shift: ShiftWithBreaks): string {
  const lines = breakLines(shift);
  return lines.length === 0 ? "no breaks" : lines.join("; ");
}

// Two shifts whose breaks read the same. An older shift with only a total is the same as one meal break of that length
// at any time, so saving an old shift again never looks like a change.
export function sameBreaks(left: ShiftWithBreaks, right: ShiftWithBreaks): boolean {
  const words = (shift: ShiftWithBreaks) => {
    const list: readonly PlannedBreak[] = shift.breaks ?? (shift.unpaidBreakMinutes > 0 ? [{ kind: "meal", minutes: shift.unpaidBreakMinutes, startTime: null }] : []);
    return inShiftOrder(shift.startTime, list).map((one) => `${one.kind}|${one.minutes}|${one.startTime ?? ""}`).join(";");
  };
  return words(left) === words(right);
}

// A copy of a list of breaks to save on another record, or nothing for a shift that has none written down
export function copiedBreaks(source: { breaks?: PlannedBreak[] | null }): { breaks?: PlannedBreak[] } {
  return source.breaks ? { breaks: source.breaks.map(({ kind, minutes, startTime }) => ({ kind, minutes, startTime })) } : {};
}

// What the award asks for

function rulesOf(awardCode: AwardCode) {
  return AWARDS.find((award) => award.code === awardCode)!.breaks;
}

function inBand(band: BreakBand, hours: number, mealsGiven: number): boolean {
  if (band.onlyIfMealBreaksGiven !== null && band.onlyIfMealBreaksGiven !== mealsGiven) return false;
  if (band.minInclusive ? hours < band.minHours : hours <= band.minHours) return false;
  return band.maxHours === null || (band.maxInclusive ? hours <= band.maxHours : hours < band.maxHours);
}

// How many paid rest breaks the award gives for this much work with this many meal breaks
export function restBreaksNeeded(awardCode: AwardCode, workedMinutes: number, mealBreaks: number): number {
  const { bands } = rulesOf(awardCode);
  const hours = workedMinutes / 60;
  // Fast Food past 9 hours depends on the meal breaks given. None given reads as one, the row with the most rest breaks.
  const band = bands.find((one) => inBand(one, hours, mealBreaks)) ?? bands.find((one) => inBand(one, hours, Math.max(1, Math.min(2, mealBreaks))));
  return band?.paidRestBreaks ?? 0;
}

const SUGGEST_STEP = 15;

// The breaks a shift this long needs under the store's award, spread through it at quarter hours. Times are a starting
// point for the manager to move. Empty when the shift is too short to need any.
export function suggestBreaks(awardCode: AwardCode, startTime: string, endTime: string): PlannedBreak[] {
  const rules = rulesOf(awardCode);
  const gross = measureShift(startTime, endTime, 0).grossMinutes;
  const mealLength = rules.mealBreakMinMinutes;
  // The fewest meal breaks that are enough once their own time is taken off
  let meals = 0;
  for (; meals < 2; meals += 1) {
    const hours = (gross - meals * mealLength) / 60;
    const given = meals;
    // Fast Food lets a long shift have one meal break, but never more than 5 hours of work without one
    if (rules.lateMealBreakPenalty === null && hours > (meals + 1) * rules.maxHoursWithoutMealBreak) continue;
    if (rules.bands.some((band) => inBand(band, hours, given) && band.unpaidMealBreaks <= given)) break;
  }
  const worked = gross - meals * mealLength;
  const rests = restBreaksNeeded(awardCode, worked, meals);

  const startMinute = minuteOfDay(startTime);
  // The quarter hour nearest to a spot, inside the window when it holds one
  const onQuarter = (minutes: number, earliest: number, latest: number) => {
    const inside = Math.min(latest, Math.max(earliest, minutes));
    const near = Math.round((startMinute + inside) / SUGGEST_STEP) * SUGGEST_STEP - startMinute;
    return [near, near - SUGGEST_STEP, near + SUGGEST_STEP].find((spot) => spot >= earliest && spot <= latest) ?? Math.round(inside);
  };
  // Restaurant asks for an extra paid break when the meal is later than 5 hours in, so no suggestion is later than that
  const mealBy = Math.min(rules.maxHoursWithoutMealBreak, awardCode === "MA000119" ? 5 : Infinity) * 60;
  const opensAt = Math.max(rules.noBreakInFirstOrLastHour ? 60 : 0, (rules.lateMealBreakPenalty?.notBeforeHours ?? 0) * 60);
  const found: { kind: BreakKind; from: number; minutes: number }[] = [];
  const stretch = worked / (meals + 1);
  let backAt = 0;
  for (let index = 0; index < meals; index += 1) {
    // Late enough that what is left after it can be split into stretches the award allows, where it can be
    const leftAfter = meals - index - 1;
    const earliest = Math.min(backAt + mealBy, Math.max(index === 0 ? opensAt : backAt + 60, gross - mealLength - (leftAfter + 1) * mealBy - leftAfter * mealLength));
    const latest = Math.max(earliest, Math.min(backAt + mealBy, gross - 60 - mealLength));
    const from = onQuarter(backAt + stretch, earliest, latest);
    found.push({ kind: "meal", from, minutes: mealLength });
    backAt = from + mealLength;
  }
  for (let index = 0; index < rests; index += 1) {
    // In the middle of the longest stretch without a break
    const taken = [...found].sort((left, right) => left.from - right.from);
    let best = { from: 0, to: gross };
    let bestLength = -1;
    let cursor = 0;
    for (const one of [...taken, { from: gross, minutes: 0 }]) {
      if (one.from - cursor > bestLength + SUGGEST_STEP) {
        best = { from: cursor, to: one.from };
        bestLength = one.from - cursor;
      }
      cursor = one.from + one.minutes;
    }
    const minutes = rules.restBreakMinutes;
    const earliest = Math.max(best.from, 60);
    const latest = Math.max(earliest, Math.min(best.to - minutes, gross - 60 - minutes));
    found.push({ kind: "rest", from: onQuarter((best.from + best.to - minutes) / 2, earliest, latest), minutes });
  }
  return found.sort((left, right) => left.from - right.from).map(({ kind, from, minutes }) => ({ kind, minutes, startTime: clockAt(startTime, from) }));
}

export type BreakWarningKind = "mealBreak" | "mealBreakTime" | "restBreak";

export interface BreakWarning {
  kind: BreakWarningKind;
  text: string;
  clause: string;
}

const REST_CLAUSES: Record<AwardCode, string> = {
  MA000004: "MA000004 16.2 Table 3",
  MA000003: "MA000003 14.1 Table 2",
  MA000119: "MA000119 16.2 Table 2",
  MA000009: "MA000009 16.2 Table 2",
};

// What to check about where the planned breaks sit: a meal break later (or earlier) than the award allows, and fewer paid
// rest breaks than it gives. A missing meal break is the caller's (mealBreakNeededFor in roster-rules.ts, which needs the
// person). Says nothing about a shift with no breaks written down (null), since those only know a total.
export function plannedBreakWarnings(
  awardCode: AwardCode,
  shift: { startTime: string; endTime: string; breaks: readonly PlannedBreak[] | null | undefined },
  mealNeeded: boolean,
): BreakWarning[] {
  if (!shift.breaks) return [];
  const rules = rulesOf(awardCode);
  const { grossMinutes } = measureShift(shift.startTime, shift.endTime, 0);
  const ordered = inShiftOrder(shift.startTime, shift.breaks);
  const meals = ordered.filter((one) => one.kind === "meal" && one.minutes >= rules.mealBreakMinMinutes);
  const rests = ordered.filter((one) => one.kind === "rest");
  const worked = grossMinutes - unpaidMinutesOf(shift.breaks);
  const warnings: BreakWarning[] = [];
  const clause = REST_CLAUSES[awardCode];
  const limit = rules.maxHoursWithoutMealBreak * 60;
  const at = (one: PlannedBreak) => minutesIn(shift.startTime, one.startTime!);
  const clock = (minutes: number) => formatClockTime(clockAt(shift.startTime, minutes));

  // With a meal break at any time there is nothing to compare
  if (mealNeeded && meals.length > 0 && meals.every((one) => one.startTime !== null)) {
    const first = meals[0]!;
    const firstAt = at(first);
    const opens = (rules.lateMealBreakPenalty?.notBeforeHours ?? 0) * 60;
    if (firstAt > limit) {
      warnings.push({ kind: "mealBreakTime", clause, text: `The meal break at ${formatClockTime(first.startTime!)} is ${formatDuration(firstAt)} into the shift. It has to start within ${formatDuration(limit)}, so by ${clock(limit)}` });
    } else if (firstAt < opens) {
      warnings.push({ kind: "mealBreakTime", clause, text: `The meal break at ${formatClockTime(first.startTime!)} is too early to count. It has to be at least ${formatDuration(opens)} into the shift, so from ${clock(opens)}` });
    } else if (awardCode === "MA000119" && firstAt > 300 && !rests.some((one) => one.minutes >= 20 && (one.startTime === null || at(one) + one.minutes <= 300))) {
      warnings.push({ kind: "mealBreakTime", clause, text: `The meal break at ${formatClockTime(first.startTime!)} is more than 5 hours into the shift, so they also need a paid 20 minute break before ${clock(300)}` });
    }
    // Retail and Fast Food: never more than 5 hours of work without one, so the time after each meal break counts too
    if (rules.lateMealBreakPenalty === null) {
      for (let index = 0; index < meals.length; index += 1) {
        const back = at(meals[index]!) + meals[index]!.minutes;
        const until = index + 1 < meals.length ? at(meals[index + 1]!) : grossMinutes;
        if (until - back <= limit) continue;
        warnings.push({ kind: "mealBreakTime", clause, text: `${formatDuration(until - back)} of work after the meal break at ${formatClockTime(meals[index]!.startTime!)}. Nobody can work more than ${formatDuration(limit)} without one` });
        break;
      }
    }
    if (rules.noBreakInFirstOrLastHour) {
      const edge = ordered.find((one) => one.startTime !== null && (at(one) < 60 || at(one) + one.minutes > grossMinutes - 60));
      if (edge) warnings.push({ kind: "mealBreakTime", clause, text: `The ${edge.kind} break at ${formatClockTime(edge.startTime!)} is in the first or last hour of the shift, where the award doesn't allow one` });
    }
  }

  const needed = restBreaksNeeded(awardCode, worked, meals.length);
  // Two 10 minute breaks are as good as one of 20 (Hospitality Table 2), so what counts is the time
  const planned = rests.reduce((sum, one) => sum + one.minutes, 0);
  if (planned < needed * rules.restBreakMinutes) {
    const asks = needed === 1 ? `a paid ${rules.restBreakMinutes} minute rest break` : `${needed === 2 ? "two" : needed} paid ${rules.restBreakMinutes} minute rest breaks`;
    warnings.push({ kind: "restBreak", clause, text: `A ${formatDuration(worked)} shift needs ${asks}, and ${planned === 0 ? "none is" : `only ${formatDuration(planned)} is`} planned` });
  }
  return warnings;
}

// Times a planned break leaves nobody on while the store is open. Only breaks with a time can say so.

export interface BreakCoverShift {
  staffId: string;
  startTime: string;
  endTime: string;
  breaks?: readonly PlannedBreak[] | null;
}

export interface BreakLeavesNobody {
  staffId: string;
  kind: BreakKind;
  startTime: string;
  // Clock times of the part with nobody on
  fromMinute: number;
  toMinute: number;
}

// previousDayShifts may hold every shift of the day before; only what runs past midnight counts
export function breaksLeavingNobody(
  hours: { open: string; close: string } | null,
  todayShifts: readonly BreakCoverShift[],
  previousDayShifts: readonly BreakCoverShift[] = [],
): BreakLeavesNobody[] {
  if (!hours) return [];
  const [open, close] = [minuteOfDay(hours.open), minuteOfDay(hours.close)];
  // Minutes from this day's midnight. Yesterday's shifts start before it.
  const people = [...previousDayShifts.map((shift) => ({ shift, base: -MINUTES_PER_DAY })), ...todayShifts.map((shift) => ({ shift, base: 0 }))].map(({ shift, base }) => {
    const span = measureShift(shift.startTime, shift.endTime, 0);
    const from = base + span.startMinute;
    const breaks = (shift.breaks ?? []).flatMap((one) => {
      if (one.startTime === null) return [];
      const start = from + minutesIn(shift.startTime, one.startTime);
      return [{ one, from: start, to: start + one.minutes }];
    });
    return { shift, from, to: base + span.endMinute, breaks };
  });
  const working = (minute: number) => people.some((person) => person.from <= minute && minute < person.to && !person.breaks.some((away) => away.from <= minute && minute < away.to));
  const found: BreakLeavesNobody[] = [];
  for (const person of people) {
    for (const away of person.breaks) {
      let fromMinute: number | null = null;
      let toMinute = 0;
      for (let minute = Math.max(away.from, open); minute < Math.min(away.to, close); minute += 1) {
        if (working(minute)) {
          if (fromMinute !== null) break;
          continue;
        }
        fromMinute ??= minute;
        toMinute = minute + 1;
      }
      if (fromMinute !== null) found.push({ staffId: person.shift.staffId, kind: away.one.kind, startTime: away.one.startTime!, fromMinute, toMinute });
    }
  }
  return found.sort((left, right) => left.fromMinute - right.fromMinute);
}

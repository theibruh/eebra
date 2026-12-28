// What each award asks for in meal and rest breaks: how many, a suggestion for a new shift, and what to check about the
// ones planned. Loads the award data, so the kiosk must never import this file.
import type { AwardCode, BreakBand } from "./awards/award-types.ts";
import { AWARDS } from "./awards/base-rate.ts";
import { clockAt, inShiftOrder, minutesIn, unpaidMinutesOf, type BreakKind, type PlannedBreak } from "./shift-breaks.ts";
import { formatClockTime, formatDuration, measureShift, minuteOfDay } from "./shift-math.ts";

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
    // Restaurant 16.7 and Hospitality 16.7: more than 5 hours straight after a meal break gives a paid 20 minute break
    else if (!rests.some((one) => one.minutes >= 20 && one.startTime === null)) {
      for (let index = 0; index < meals.length; index += 1) {
        const back = at(meals[index]!) + meals[index]!.minutes;
        const next = [...meals.slice(index + 1), ...rests.filter((one) => one.minutes >= 20)].map(at).filter((spot) => spot >= back);
        const until = Math.min(grossMinutes, ...next);
        if (until - back <= 300) continue;
        warnings.push({ kind: "mealBreakTime", clause, text: `${formatDuration(until - back)} of work after the meal break at ${formatClockTime(meals[index]!.startTime!)}. More than 5h needs a paid 20 minute break, so by ${clock(back + 300)}` });
        break;
      }
    }
  }
  if (rules.noBreakInFirstOrLastHour) {
    const timed = ordered.filter((one) => one.startTime !== null);
    const edge = timed.find((one) => at(one) < 60 || at(one) + one.minutes > grossMinutes - 60);
    if (edge) warnings.push({ kind: "mealBreakTime", clause, text: `The ${edge.kind} break at ${formatClockTime(edge.startTime!)} is in the first or last hour of the shift, where the award doesn't allow one` });
    const joined = timed.find((one, index) => index > 0 && timed[index - 1]!.kind !== one.kind && at(timed[index - 1]!) + timed[index - 1]!.minutes === at(one));
    if (joined) warnings.push({ kind: "mealBreakTime", clause, text: `The ${joined.kind} break at ${formatClockTime(joined.startTime!)} starts as the break before it ends. The award doesn't allow a rest break joined to a meal break` });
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

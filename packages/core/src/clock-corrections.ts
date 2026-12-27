import { inShiftOrder, type PlannedBreak } from "./shift-breaks.ts";
import { AWARDS } from "./awards/base-rate.ts";
import type { AwardCode } from "./awards/award-types.ts";
import type { DecisionChoice } from "./clock-inbox.ts";
import { clockTimesWords, momentWords, timeWords } from "./clock-inbox.ts";
import { SAME_SHIFT_GAP_MINUTES, realEdges, recordPay, type PayClockRecord, type PayDecision } from "./clock-pay.ts";
import { PAID_BREAK_UNDER_MINUTES, breakWords, decisionsNeeded, earlyStartMinutes, isStaleOpen, isUnpaidBreak, lateFinishMinutes, type BreakKind, type ClockBreak, type DecisionKind } from "./clock-times.ts";
import { localMomentIn, utcFromLocal, type StoreTimeZone } from "./kiosk.ts";
import { addDays, isCalendarDate } from "./roster-week.ts";
import type { BreakLengths } from "./kiosk-countdown.ts";
import { mealBreakNeededFor } from "./roster-rules.ts";
import { isClockTime } from "./shift-math.ts";
import { readReason } from "./staff-requests.ts";

// Correcting clock times. What the kiosk saved is never changed (Fair Work Regulations r.3.44: an error is corrected
// as soon as the employer knows of it, with a note of what was wrong). A correction is its own saved item beside the
// record, with who, when, why and the times before and after, and the latest one gives the times in force.
//
// inForce is the one place that works those out. Everything that reads clock times (pay, the Clock times page, staff
// hours, reports, exports, the inbox) goes through it, so no two pages can disagree about what someone worked.

const MINUTE = 60000;
const HOUR = 60 * MINUTE;

// Most corrections one record takes, and most answers one question takes. A real one needs one or two; the cap stops
// a stuck page or a script filling the store.
export const CORRECTION_CEILING = 20;
export const ANSWER_CEILING = 20;
// Longest shift a manager can enter, the same as a finish set for a forgotten clock out
export const LONGEST_CORRECTED_HOURS = 24;
export const CORRECTED_BREAK_CEILING = 8;
// How far back a missing time can be added: as long as pay records are kept (Fair Work Act s 535)
export const ADD_BACK_YEARS = 7;

// The times of one record. outAt is null only while no finish is known.
export interface ClockTimes {
  inAt: string;
  outAt: string | null;
  breaks: ClockBreak[];
}

export interface TimeCorrection {
  timeId: string;
  // 1 for the first, counting up: the highest one is in force
  number: number;
  at: string;
  byEmail: string;
  reason: string;
  before: ClockTimes;
  // True when `before` was marked as not worked
  beforeNotWorked: boolean;
  // Null: marked as not worked
  after: ClockTimes | null;
}

// A saved answer to a question about a record. A changed answer is another one with the next number.
export interface TimeAnswer extends PayDecision {
  // Missing on answers saved before they could be changed: those are the first
  number?: number;
  // The times it was about. Missing on answers saved before corrections existed: the times the kiosk saved.
  about?: ClockTimes | null;
}

export interface AddedBy {
  at: string;
  byEmail: string;
  reason: string;
}

// A clock record as saved, before any correction
export interface SavedClockRecord extends Omit<PayClockRecord, "notWorked" | "added"> {
  earlyStartMinutes?: number | null;
  lateFinishMinutes?: number | null;
  // A manager added the whole record: there was never a clock in on a kiosk
  addedBy?: AddedBy | null;
  // The latest tap on it a tablet kept without a connection. Missing when none was.
  tabletUntil?: string;
}

export type InForce<R extends SavedClockRecord, D extends TimeAnswer> = {
  // finishTyped: they never clocked out, so any finish is one a manager gave
  // tabletTime: some of these times were kept by a tablet, and no manager has typed them since
  record: R & { notWorked: boolean; added: boolean; finishTyped: boolean; tabletTime: boolean };
  // The latest answer of each kind, when it is still about the times in force
  decisions: D[];
  corrections: TimeCorrection[];
};

function sameTimes(left: ClockTimes, right: ClockTimes): boolean {
  return (
    left.inAt === right.inAt &&
    left.outAt === right.outAt &&
    left.breaks.length === right.breaks.length &&
    left.breaks.every((piece, index) => {
      const other = right.breaks[index]!;
      return piece.startAt === other.startAt && piece.endAt === other.endAt && (piece.kind ?? null) === (other.kind ?? null);
    })
  );
}

export function answerNumber(answer: { number?: number }): number {
  return answer.number ?? 1;
}

// The latest answer of each kind for one record, whether or not it still stands
export function latestAnswers<D extends TimeAnswer>(timeId: string, answers: readonly D[]): Map<DecisionKind, D> {
  const latest = new Map<DecisionKind, D>();
  for (const answer of answers) {
    if (answer.timeId !== timeId) continue;
    const other = latest.get(answer.kind);
    if (!other || answerNumber(answer) > answerNumber(other)) latest.set(answer.kind, answer);
  }
  return latest;
}

// Whether an answer still counts for the times in force. An answer about a start or finish that has been corrected
// since is not carried over to the new one: the question is asked again, and until then the corrected times are paid.
function stands(answer: TimeAnswer, now: ClockTimes, finish: string | null, original: ClockTimes, tabletUntil: string | undefined): boolean {
  const about = answer.about ?? original;
  switch (answer.kind) {
    case "earlyStart":
      return about.inAt === now.inAt;
    case "lateFinish":
      return about.outAt === now.outAt;
    case "unrostered":
      // Approved hours stay approved: whoever corrects the times is saying what was worked. A refusal does not carry
      // over to different times, since someone has now said those were worked.
      return answer.choice === "approve" || (about.inAt === now.inAt && about.outAt === now.outAt);
    case "missingClockOut":
      // Once a correction gives the finish, the correction is what counts
      return now.outAt === null;
    case "noMealBreak":
      return sameTimes(about, { ...now, outAt: finish });
    case "tabletTime":
      // It covers the kept taps there were. One that came in later is asked about again.
      return tabletUntil !== undefined && [about.inAt, about.outAt, ...about.breaks.flatMap((piece) => [piece.startAt, piece.endAt])].some((at) => at !== null && Date.parse(at) >= Date.parse(tabletUntil));
  }
}

export function inForce<R extends SavedClockRecord, D extends TimeAnswer>(saved: R, allCorrections: readonly TimeCorrection[], allAnswers: readonly D[]): InForce<R, D> {
  const corrections = allCorrections.filter((one) => one.timeId === saved.timeId).sort((left, right) => left.number - right.number);
  const latest = corrections[corrections.length - 1];
  const original: ClockTimes = { inAt: saved.inAt, outAt: saved.outAt, breaks: saved.breaks };
  // Marked as not worked keeps showing the times it had
  const now: ClockTimes = latest ? latest.after ?? latest.before : original;
  const record = {
    ...saved,
    ...now,
    status: latest && now.outAt !== null ? ("closed" as const) : saved.status,
    notWorked: latest !== undefined && latest.after === null,
    added: !!saved.addedBy,
    finishTyped: saved.outAt === null,
    tabletTime: saved.tabletUntil !== undefined && !latest,
    ...(latest && saved.rostered
      ? {
          earlyStartMinutes: earlyStartMinutes(now.inAt, saved.rostered.startAt),
          lateFinishMinutes: now.outAt === null ? null : lateFinishMinutes(now.outAt, saved.rostered.endAt),
        }
      : {}),
  };
  const answers = latestAnswers(saved.timeId, allAnswers);
  const finishAnswer = answers.get("missingClockOut");
  const finish = now.outAt ?? finishAnswer?.finishAt ?? null;
  return { record, decisions: [...answers.values()].filter((answer) => stands(answer, now, finish, original, saved.tabletUntil)), corrections };
}

// The finish in force: clocked, corrected, or set by a manager for a missing clock out. Null while none is known.
export function finishInForce(record: Pick<PayClockRecord, "timeId" | "outAt">, decisions: readonly PayDecision[]): string | null {
  return record.outAt ?? decisions.find((made) => made.timeId === record.timeId && made.kind === "missingClockOut")?.finishAt ?? null;
}

// ---------------------------------------------------------------- meal breaks

function awardOf(awardCode: AwardCode | null) {
  return AWARDS.find((candidate) => candidate.code === awardCode);
}

// Whether a break of this length, this long after the start, is the meal break the award means: at least its minimum
// length, and not in the first hours where the award pays extra unless it comes later (the wage engine reads it the
// same way). Whole minutes, like the length shown.
export function countsAsMealBreak(awardCode: AwardCode, startAt: string, piece: { startAt: string; endAt: string }): boolean {
  const award = awardOf(awardCode);
  if (!award) return false;
  const minutes = Math.floor((Date.parse(piece.endAt) - Date.parse(piece.startAt)) / MINUTE);
  const opensAt = Date.parse(startAt) + (award.breaks.lateMealBreakPenalty?.notBeforeHours ?? 0) * HOUR;
  return minutes >= award.breaks.mealBreakMinMinutes && Date.parse(piece.startAt) >= opensAt;
}

// Another clock record of the person, as it counts now
export interface ShiftSibling {
  record: PayClockRecord;
  decisions: readonly PayDecision[];
}

interface RunPiece extends ShiftSibling {
  start: number;
  end: number;
  // To the second, for how long they were away between two pieces (realEdges in clock-pay.ts)
  realStart: number;
  realEnd: number;
  paidMinutes: number;
}

// The records that are one shift with this one, in time order: the same rostered shift, with gaps no longer than pay
// joins (clockedShifts in clock-pay.ts). Someone who clocked back in and is still working is its last piece.
// Empty when the record itself isn't paid.
function shiftRun(record: PayClockRecord, decisions: readonly PayDecision[], siblings: readonly ShiftSibling[], nowMillis: number): RunPiece[] {
  const same = siblings.filter(
    (one) => record.rostered !== null && one.record.timeId !== record.timeId && one.record.staffId === record.staffId && one.record.rostered?.startAt === record.rostered.startAt,
  );
  const pieces = [{ record, decisions }, ...same].flatMap((one): RunPiece[] => {
    const pay = recordPay(one.record, one.decisions, nowMillis);
    if (pay.status === "paid" && pay.paidMinutes > 0) {
      const [start, end] = [Date.parse(pay.paidStartAt!), Date.parse(pay.paidEndAt!)];
      return [{ ...one, start, end, ...realEdges(one.record, start, end), paidMinutes: pay.paidMinutes }];
    }
    if (pay.status === "stillIn" && one.record !== record && !isStaleOpen(one.record, nowMillis)) {
      const start = Date.parse(one.record.inAt);
      return [{ ...one, start, end: Infinity, realStart: start, realEnd: Infinity, paidMinutes: 0 }];
    }
    return [];
  });
  pieces.sort((left, right) => left.start - right.start);
  let run: RunPiece[] = [];
  let runEnd = 0;
  for (const piece of pieces) {
    if (run.length > 0 && piece.start - runEnd > SAME_SHIFT_GAP_MINUTES * MINUTE) {
      if (run.some((one) => one.record === record)) return run;
      run = [];
    }
    runEnd = run.length === 0 ? piece.end : Math.max(runEnd, piece.end);
    run.push(piece);
  }
  return run.some((one) => one.record === record) ? run : [];
}

// When the shift this record belongs to started: its own clock in, or that of an earlier record of the same shift
export function shiftStartAt(record: PayClockRecord, decisions: readonly PayDecision[], siblings: readonly ShiftSibling[], nowMillis: number): string {
  return shiftRun(record, decisions, siblings, nowMillis)[0]?.record.inAt ?? record.inAt;
}

// Whether to ask about a missing meal break on this record: its shift is long enough for the store's award to require
// one and has none that counts. A shift clocked in pieces (out for lunch and back in) is read as one, the same as its
// pay: the time between two pieces is a break, and it is asked about once, on the last piece, or on the piece that
// already has an answer. No award, or a Retail shiftworker (whose meal breaks are paid ones): never.
export function mealBreakMissing(
  record: PayClockRecord,
  decisions: readonly PayDecision[],
  awardCode: AwardCode | null,
  isShiftworker: boolean,
  nowMillis: number,
  siblings: readonly ShiftSibling[] = [],
): boolean {
  if (awardCode === null) return false;
  const run = shiftRun(record, decisions, siblings, nowMillis);
  if (run.length === 0) return false;
  const answered = run.find((piece) => piece.decisions.some((made) => made.timeId === piece.record.timeId && made.kind === "noMealBreak"));
  if ((answered ?? run[run.length - 1]!).record !== record) return false;
  const shiftStart = new Date(run[0]!.start).toISOString();
  let paid = 0;
  let end = run[0]!.start;
  let realEnd = run[0]!.realStart;
  for (const piece of run) {
    const gap = (piece.start - end) / MINUTE;
    if (gap > 0) {
      if (countsAsMealBreak(awardCode, shiftStart, { startAt: new Date(realEnd).toISOString(), endAt: new Date(piece.realStart).toISOString() })) return false;
      if (piece.realStart - realEnd < PAID_BREAK_UNDER_MINUTES * MINUTE) paid += gap;
    }
    const finish = Number.isFinite(piece.end) ? piece.end : nowMillis;
    if (piece.record.breaks.some((one) => countsAsMealBreak(awardCode, shiftStart, { startAt: one.startAt, endAt: one.endAt ?? new Date(finish).toISOString() }))) return false;
    paid += piece.paidMinutes;
    end = Math.max(end, finish);
    realEnd = Math.max(realEnd, piece.realEnd);
  }
  return mealBreakNeededFor(awardCode, isShiftworker, paid) !== null;
}

// When the award's extra for a missed meal break started on a shift, or null when the award pays none or the shift
// ended before it did. For the words of the note; the wage engine works out the pay.
export function mealBreakExtraFrom(awardCode: AwardCode | null, startAt: string, endAt: string): { at: string; percent: number } | null {
  const rules = awardOf(awardCode)?.breaks.lateMealBreakPenalty;
  if (!rules) return null;
  const from = Date.parse(startAt) + rules.afterHours * HOUR;
  return from < Date.parse(endAt) ? { at: new Date(from).toISOString(), percent: rules.extraPercent } : null;
}

export interface LateMealBreak {
  // When the shift's pay starts, when the award wanted the break by, and when it started, to the minute
  startAt: string;
  dueAt: string;
  breakAt: string;
  minutes: number;
  percent: number;
  // What counts as the meal break: this long, and not before this moment
  minBreakMinutes: number;
  opensAt: string;
  // A meal break they did have in time that doesn't count, too short or too soon after starting
  notCounted: { why: "short" | "early"; minutes: number } | null;
}

// A finished shift whose meal break came later than the award allows, read the way the wage engine reads it
// (addMealBreakPenalty in week-cost.ts, for the breaks clock-pay.ts hands it). Null when the break was in time, there
// was none (that is the No meal break question), the award pays no extra, or this isn't the shift's last record.
export function lateMealBreakOf(
  record: PayClockRecord,
  decisions: readonly PayDecision[],
  awardCode: AwardCode | null,
  nowMillis: number,
  siblings: readonly ShiftSibling[] = [],
): LateMealBreak | null {
  const award = awardOf(awardCode);
  const rules = award?.breaks.lateMealBreakPenalty;
  if (!award || !rules) return null;
  const run = shiftRun(record, decisions, siblings, nowMillis);
  if (run.length === 0 || run[run.length - 1]!.record !== record || !Number.isFinite(run[run.length - 1]!.end)) return null;
  // Offered and declined: no extra is owed
  if (run.some((piece) => piece.decisions.some((made) => made.timeId === piece.record.timeId && made.kind === "noMealBreak" && made.choice === "declined"))) return null;
  const start = run[0]!.start;
  let paid = 0;
  let end = start;
  let realEnd = run[0]!.realStart;
  const breaks: { at: number; minutes: number; rest: boolean }[] = [];
  for (const piece of run) {
    const gap = piece.start - end;
    if (gap > 0) {
      const away = piece.realStart - realEnd;
      breaks.push({ at: end, minutes: Math.floor(away / MINUTE), rest: false });
      if (away < PAID_BREAK_UNDER_MINUTES * MINUTE) paid += gap / MINUTE;
    }
    for (const one of piece.record.breaks) {
      const from = Date.parse(one.startAt);
      if (from < piece.start || from >= piece.end) continue;
      const to = one.endAt ? Date.parse(one.endAt) : piece.end;
      breaks.push({ at: Math.floor(from / MINUTE) * MINUTE, minutes: Math.floor((to - from) / MINUTE), rest: one.kind === "rest" });
    }
    paid += piece.paidMinutes;
    end = Math.max(end, piece.end);
    realEnd = Math.max(realEnd, piece.realEnd);
  }
  if (rules.onlyShiftsOverHours !== null && paid <= rules.onlyShiftsOverHours * 60) return null;
  const opensAt = start + rules.notBeforeHours * HOUR;
  const dueAt = start + rules.afterHours * HOUR;
  const minBreakMinutes = award.breaks.mealBreakMinMinutes;
  const first = breaks.sort((left, right) => left.at - right.at).find((one) => one.minutes >= minBreakMinutes && one.at >= opensAt);
  if (!first || first.at <= dueAt) return null;
  const inTime = breaks.filter((one) => !one.rest && one.at <= dueAt);
  const early = inTime.find((one) => one.minutes >= minBreakMinutes);
  const missed = early ?? inTime[inTime.length - 1];
  const iso = (millis: number) => new Date(millis).toISOString();
  return {
    startAt: iso(start),
    dueAt: iso(dueAt),
    breakAt: iso(first.at),
    minutes: (first.at - dueAt) / MINUTE,
    percent: rules.extraPercent,
    minBreakMinutes,
    opensAt: iso(opensAt),
    notCounted: missed ? { why: early ? "early" : "short", minutes: missed.minutes } : null,
  };
}

// ---------------------------------------------------------------- what needs a decision

// Every question a finished record raises for the times in force. A record a manager added raises none about its start,
// finish or missing shift: the manager typed what was worked, and the same goes for the finish of someone who never
// clocked out. A record not worked raises none at all.
export function questionsFor(
  record: PayClockRecord & { finishTyped?: boolean; tabletTime?: boolean },
  decisions: readonly PayDecision[],
  store: { awardCode: AwardCode | null; windowMinutes: number; isShiftworker: boolean },
  nowMillis: number,
  // The person's other records of the same rostered shift
  siblings: readonly ShiftSibling[] = [],
): DecisionKind[] {
  if (record.notWorked) return [];
  const kinds: DecisionKind[] = record.added
    ? []
    : decisionsNeeded(
        { inAt: record.inAt, outAt: record.outAt, rosteredStartAt: record.rostered?.startAt ?? null, rosteredEndAt: record.rostered?.endAt ?? null },
        store.windowMinutes,
      ).filter((kind) => kind !== "lateFinish" || !record.finishTyped);
  if (record.outAt === null) kinds.push("missingClockOut");
  if (mealBreakMissing(record, decisions, store.awardCode, store.isShiftworker, nowMillis, siblings)) kinds.push("noMealBreak");
  if (record.tabletTime) kinds.push("tabletTime");
  return kinds;
}

// ---------------------------------------------------------------- reading and checking a correction

export interface TypedTimes {
  startDate: string;
  startTime: string;
  finishDate: string;
  finishTime: string;
  breaks: { kind: BreakKind; startTime: string; endTime: string }[];
}

export type TimesReading = { ok: true; typed: TypedTimes } | { ok: false; message: string };

export const TYPED_TIME_KEYS = ["startDate", "startTime", "finishDate", "finishTime", "breaks"] as const;

export function readTypedTimes(body: Record<string, unknown>): TimesReading {
  const { startDate, startTime, finishDate, finishTime, breaks } = body;
  if (typeof startDate !== "string" || !isCalendarDate(startDate)) return { ok: false, message: "Start date must be YYYY-MM-DD" };
  if (typeof startTime !== "string" || !isClockTime(startTime)) return { ok: false, message: "Start time must be HH:MM" };
  if (typeof finishDate !== "string" || !isCalendarDate(finishDate)) return { ok: false, message: "Finish date must be YYYY-MM-DD" };
  if (typeof finishTime !== "string" || !isClockTime(finishTime)) return { ok: false, message: "Finish time must be HH:MM" };
  if (!Array.isArray(breaks) || breaks.length > CORRECTED_BREAK_CEILING) return { ok: false, message: `Breaks must be a list of up to ${CORRECTED_BREAK_CEILING}` };
  const typed: TypedTimes["breaks"] = [];
  for (const entry of breaks as unknown[]) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return { ok: false, message: "Each break is { kind, startTime, endTime }" };
    const { kind, startTime: from, endTime: to, ...rest } = entry as Record<string, unknown>;
    if (Object.keys(rest).length > 0) return { ok: false, message: "Each break is { kind, startTime, endTime }" };
    if (kind !== "meal" && kind !== "rest") return { ok: false, message: "A break is meal or rest" };
    if (typeof from !== "string" || !isClockTime(from) || typeof to !== "string" || !isClockTime(to)) return { ok: false, message: "Break times must be HH:MM" };
    typed.push({ kind, startTime: from, endTime: to });
  }
  return { ok: true, typed: { startDate, startTime, finishDate, finishTime, breaks: typed } };
}

export function readCorrectionReason(raw: unknown): { ok: true; reason: string } | { ok: false; message: string } {
  const reading = readReason(raw);
  if (!reading.ok) return reading;
  return reading.reason === null ? { ok: false, message: "Say why, so there is a record of what was wrong" } : { ok: true, reason: reading.reason };
}

export type TimesPlan = { ok: true; times: ClockTimes } | { ok: false; message: string };

// Typed store times into real moments, checked: finish after start, nothing in the future, at most a day long, breaks
// inside the shift and not across each other. A time left as it was shown keeps its exact seconds, so correcting the
// finish never moves the start by a few seconds. `current` is the times in force, or null for a record being added.
export function planTimes(zone: StoreTimeZone, typed: TypedTimes, current: ClockTimes | null, nowMillis: number): TimesPlan {
  const exact = (date: string, time: string, known: readonly (string | null)[]): number => {
    const same = known.find((iso) => {
      if (iso === null) return false;
      const local = localMomentIn(zone, Date.parse(iso));
      return local.date === date && local.time === time;
    });
    return same ? Date.parse(same) : utcFromLocal(zone, date, time);
  };
  const start = exact(typed.startDate, typed.startTime, [current?.inAt ?? null]);
  const finish = exact(typed.finishDate, typed.finishTime, [current?.outAt ?? null]);
  if (finish <= start) return { ok: false, message: "The finish must be after the start. For a shift past midnight, pick the next day for the finish" };
  if (finish > nowMillis) return { ok: false, message: "The finish can't be in the future" };
  if (finish - start > LONGEST_CORRECTED_HOURS * HOUR) return { ok: false, message: `That's longer than ${LONGEST_CORRECTED_HOURS} hours. Check the days` };

  // A break is typed as a time of day: the first one at or after the moment given
  const following = (after: number, time: string, known: readonly (string | null)[]): number => {
    const floor = Math.floor(after / MINUTE) * MINUTE;
    const day = localMomentIn(zone, after).date;
    const first = exact(day, time, known);
    const moment = first >= floor ? first : exact(addDays(day, 1), time, known);
    return Math.max(moment, after);
  };
  const breaks: { from: number; to: number; kind: BreakKind }[] = [];
  for (const piece of typed.breaks) {
    const from = following(start, piece.startTime, current?.breaks.map((one) => one.startAt) ?? []);
    const to = following(from, piece.endTime, current?.breaks.map((one) => one.endAt) ?? []);
    const name = `The ${breakWords(piece.kind)} at ${timeWords(zone, new Date(from).toISOString())}`;
    if (to <= from) return { ok: false, message: `${name} must end after it starts` };
    // The last minute of the shift counts as inside it, whatever the seconds
    if (from >= finish || to >= Math.floor(finish / MINUTE) * MINUTE + MINUTE) return { ok: false, message: `${name} isn't inside the shift` };
    breaks.push({ from, to: Math.min(to, finish), kind: piece.kind });
  }
  breaks.sort((left, right) => left.from - right.from);
  for (let index = 1; index < breaks.length; index += 1) {
    if (breaks[index]!.from < breaks[index - 1]!.to) return { ok: false, message: "Two of the breaks are at the same time" };
  }
  const times: ClockTimes = {
    inAt: new Date(start).toISOString(),
    outAt: new Date(finish).toISOString(),
    breaks: breaks.map((piece) => ({ startAt: new Date(piece.from).toISOString(), endAt: new Date(piece.to).toISOString(), kind: piece.kind })),
  };
  if (current && sameTimes(current, times)) return { ok: false, message: "Those are the times already saved" };
  return { ok: true, times };
}

// Times as the edit form shows and sends them. A break saved before breaks had a kind gets the one it is paid as.
export function typedFrom(zone: StoreTimeZone, times: ClockTimes & { outAt: string }): TypedTimes {
  const start = localMomentIn(zone, Date.parse(times.inAt));
  const finish = localMomentIn(zone, Date.parse(times.outAt));
  return {
    startDate: start.date,
    startTime: start.time,
    finishDate: finish.date,
    finishTime: finish.time,
    breaks: times.breaks.map((piece) => ({
      kind: kindInForce(piece, times.outAt),
      startTime: localMomentIn(zone, Date.parse(piece.startAt)).time,
      endTime: localMomentIn(zone, Date.parse(piece.endAt ?? times.outAt)).time,
    })),
  };
}

// "They had one": the times in force with the meal break nobody clocked added. Refused when it still wouldn't count
// as the award's meal break, so the question never just comes back.
export function planMealBreakAdded(zone: StoreTimeZone, awardCode: AwardCode, current: ClockTimes & { outAt: string }, startTime: string, endTime: string, nowMillis: number, shiftStart: string = current.inAt): TimesPlan {
  const typed = typedFrom(zone, current);
  const plan = planTimes(zone, { ...typed, breaks: [...typed.breaks, { kind: "meal", startTime, endTime }] }, current, nowMillis);
  if (!plan.ok) return plan;
  if (plan.times.breaks.some((piece) => countsAsMealBreak(awardCode, shiftStart, { startAt: piece.startAt, endAt: piece.endAt! }))) return plan;
  return { ok: false, message: "That's too short or too early in the shift to be their meal break. Check the times, or choose It wasn't given" };
}

// A corrected start has to stay on the record's day or the one either side (weeks are read a day either side), or the
// shift would land in a week nobody looks for it in
export function startsNearDay(zone: StoreTimeZone, recordDate: string, inAt: string): boolean {
  const day = localMomentIn(zone, Date.parse(inAt)).date;
  return day >= addDays(recordDate, -1) && day <= addDays(recordDate, 1);
}

// The first of the person's other records these times run into, in words, or null. One marked as not worked is
// skipped. One still going runs on, and one with no finish yet counts from its clock in, so the same shift is never
// added twice.
export function clashWith(
  zone: StoreTimeZone,
  times: { inAt: string; outAt: string },
  others: readonly { record: PayClockRecord; decisions: readonly PayDecision[] }[],
): string | null {
  const start = Date.parse(times.inAt);
  const finish = Date.parse(times.outAt);
  for (const { record, decisions } of others) {
    if (record.notWorked) continue;
    const from = Date.parse(record.inAt);
    const known = finishInForce(record, decisions);
    const to = known !== null ? Date.parse(known) : record.status === "open" ? Infinity : from + 1;
    if (from < finish && to > start) {
      const span = known !== null ? `${momentWords(zone, record.inAt)} to ${timeWords(zone, known)}` : `${momentWords(zone, record.inAt)} with no finish yet`;
      return `That runs into another clock time they have, ${span}`;
    }
  }
  return null;
}

// ---------------------------------------------------------------- words

// The kind to show in the edit form for a break saved before breaks had one: how it is paid now
export function kindInForce(piece: ClockBreak, finish: string | null): BreakKind {
  return piece.kind ?? (isUnpaidBreak(piece, Date.parse(piece.endAt ?? finish ?? piece.startAt)) ? "meal" : "rest");
}

export interface HistoryLine {
  at: string;
  // Who did it, or null for the kiosk
  byEmail: string | null;
  what: string;
  reason: string | null;
}

const QUESTION_NAMES: Record<DecisionKind, string> = {
  earlyStart: "the early start",
  lateFinish: "the late finish",
  unrostered: "the clock in with no shift",
  missingClockOut: "the missing clock out",
  noMealBreak: "the missing meal break",
  tabletTime: "the times the tablet kept",
};

// Everything that happened to one record, oldest first, in plain words: what the kiosk saved (or who added it), every
// correction with its times before and after, and every answer with what it says now
export function historyLines(
  zone: StoreTimeZone,
  saved: { original: ClockTimes; addedBy: AddedBy | null },
  corrections: readonly TimeCorrection[],
  answers: readonly { kind: DecisionKind; choice: DecisionChoice; words: string; reason: string | null; decidedAt: string; decidedByEmail: string; number?: number }[],
): HistoryLine[] {
  const first: HistoryLine = saved.addedBy
    ? { at: saved.addedBy.at, byEmail: saved.addedBy.byEmail, what: `Added by a manager, not clocked on a kiosk: ${clockTimesWords(zone, saved.original)}`, reason: saved.addedBy.reason }
    : { at: saved.original.inAt, byEmail: null, what: `Clocked on the kiosk: ${clockTimesWords(zone, saved.original)}`, reason: null };
  const changes = corrections.map((one): HistoryLine => {
    const before = one.beforeNotWorked ? "not worked" : clockTimesWords(zone, one.before);
    return {
      at: one.at,
      byEmail: one.byEmail,
      what: one.after === null ? `Marked as not worked. Was ${before}` : `Times changed to ${clockTimesWords(zone, one.after)}. Was ${before}`,
      reason: one.reason,
    };
  });
  const answered = answers.map((one): HistoryLine => ({
    at: one.decidedAt,
    byEmail: one.decidedByEmail,
    what: `${answerNumber(one) > 1 ? "New answer" : "Answer"} about ${QUESTION_NAMES[one.kind]}: ${one.words}`,
    reason: one.reason,
  }));
  return [first, ...[...changes, ...answered].sort((left, right) => left.at.localeCompare(right.at))];
}

// How long a break the kiosk counts down from. The first meal break is as long as the roster planned; anything the
// roster doesn't say (no shift, nothing planned, a second meal break, or a plan that is really two breaks) is the
// store's award length. A store with no award yet uses the shortest lengths any of them has.
export function breakLengths(awardCode: AwardCode | null, plannedUnpaidMinutes: number | null, mealBreaksBefore: number, shiftPaidMinutes = 0, planned?: { startTime: string; breaks: readonly PlannedBreak[]; restsBefore: number }): BreakLengths {
  const rules = AWARDS.find((award) => award.code === awardCode)?.breaks ?? null;
  const shortest = rules?.mealBreakMinMinutes ?? PAID_BREAK_UNDER_MINUTES;
  const longest = rules?.mealBreakMaxMinutes ?? 60;
  const hours = shiftPaidMinutes / 60;
  const needsTwo = !!rules?.bands.some((band) => band.unpaidMealBreaks > 1 && (band.minInclusive ? hours >= band.minHours : hours > band.minHours));
  const usualRest = rules?.restBreakMinutes ?? 10;
  // With each break written on the shift, the next one of its kind is as long as it says
  if (planned) {
    const next = (kind: PlannedBreak["kind"], before: number) => inShiftOrder(planned.startTime, planned.breaks).filter((one) => one.kind === kind)[before]?.minutes;
    return { meal: next("meal", mealBreaksBefore) ?? shortest, rest: next("rest", planned.restsBefore) ?? usualRest };
  }
  const total = plannedUnpaidMinutes ?? 0;
  const fromRoster = mealBreaksBefore === 0 && total >= shortest && total <= longest && !(needsTwo && total >= shortest * 2);
  return { meal: fromRoster ? total : shortest, rest: usualRest };
}

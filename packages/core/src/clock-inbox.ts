import { localMomentIn, utcFromLocal, type StoreTimeZone } from "./kiosk.ts";
import { WEEKDAY_NAMES, isCalendarDate, isoWeekday } from "./roster-week.ts";
import { formatClockTime, isClockTime } from "./shift-math.ts";
import { readReason } from "./staff-requests.ts";
import type { ClockTimes } from "./clock-corrections.ts";
import { breakWords, type ClockAction, type ClockBreak, type DecisionKind } from "./clock-times.ts";
import { TAP_NAMES, heldTapWhyWords, type HeldTapWhy } from "./held-taps.ts";

// The manager's inbox for clock times: notes about early starts, late finishes, clock ins with no shift,
// forgotten clock outs and people locked out of the kiosk, the decisions a manager makes on them, and the
// plain words both the API and the website show. Pure, so both share it. Nothing here edits a clock time.

// Notes

// personHeld: a person locked out of the kiosk for the day after too many wrong PINs (no decision, a new PIN fixes it)
// lateMealBreak: the meal break came later than the award allows, so extra pay is owed (no decision, only good to know)
// heldTap: a tap a tablet kept without a connection that couldn't be used, so a manager can add it by hand
export type NoteKind = DecisionKind | "personHeld" | "lateMealBreak" | "heldTap";

// Notes that only tell a manager something. They never wait for an answer.
export function asksNothing(kind: NoteKind): kind is Exclude<NoteKind, DecisionKind> {
  return kind === "personHeld" || kind === "lateMealBreak" || kind === "heldTap";
}

// PK STORE#<storeId>, SK NOTE#<createdAt>#<noteId>. Written once when the thing happened, never reworded.
// A note that needs a decision carries GSI1PK DECIDE#<storeId> until it is decided, so the waiting ones are one
// small query. readBy holds who has seen it.
export interface ClockNoteRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  noteId: string;
  kind: NoteKind;
  createdAt: string;
  staffId: string;
  // Name when the note was written, so it still reads right if the person is deleted later
  fullName: string;
  timeZone: StoreTimeZone;
  // The clock record it is about (null for a kiosk lockout)
  timeSK: string | null;
  inAt: string | null;
  outAt: string | null;
  rosteredStartAt: string | null;
  rosteredEndAt: string | null;
  // Minutes early or late (for lateMealBreak, how long after it was due the break started)
  minutes: number | null;
  readBy: string[];
  needsDecision: boolean;
  resolvedAt?: string;
  resolvedByEmail?: string;
  resolvedChoice?: DecisionChoice;
  resolvedFinishAt?: string | null;
  // The answer was changed after it was first made
  resolvedChanged?: boolean;
  // The clock times were corrected after this note was written, so what it says about them is history
  correctedAt?: string;
  // A later answer made the question go away (someone's hours weren't approved, so their break no longer matters)
  closedUnasked?: boolean;
  // noMealBreak and lateMealBreak only: when the award's extra started, or null when none is owed on this shift
  extraFromAt?: string | null;
  extraPercent?: number | null;
  // lateMealBreak only: when the break started
  breakAt?: string | null;
  // lateMealBreak only: what counts as the meal break, and one they had in time that doesn't
  minBreakMinutes?: number;
  opensAt?: string;
  notCounted?: { why: "short" | "early"; minutes: number } | null;
  // heldTap only: what was tapped, when by the tablet's clock, and why it wasn't used
  tapAction?: ClockAction;
  tapAt?: string;
  tapWhy?: HeldTapWhy;
  GSI1PK?: string;
  GSI1SK?: string;
}

// Owners plus up to 100 managers can each read a note once, so the list stays small
export const READ_BY_CEILING = 120;
// How many notes the inbox shows from each store, newest first
export const INBOX_NOTES_PER_STORE = 50;
// How many notes one "mark as read" may name
export const MARK_READ_CEILING = 100;

export function decisionGsiKey(storeId: string): string {
  return `DECIDE#${storeId}`;
}

// Decisions

export type DecisionChoice = "clockIn" | "clockOut" | "rostered" | "approve" | "reject" | "setFinish" | "notGiven" | "declined";

export const DECISION_CHOICES: Record<DecisionKind, readonly DecisionChoice[]> = {
  // Pay from the real clock in, or from the rostered start
  earlyStart: ["clockIn", "rostered"],
  // Pay to the real clock out, or to the rostered finish
  lateFinish: ["clockOut", "rostered"],
  unrostered: ["approve", "reject"],
  missingClockOut: ["setFinish"],
  // It wasn't given (any extra the award pays is owed), or it was offered and they chose not to take it (no extra).
  // "They had one" is not a decision: it is a correction that adds the break.
  noMealBreak: ["notGiven", "declined"],
  // Right as they are. A wrong one is a correction.
  tabletTime: ["approve"],
};

export function isDecisionKind(raw: unknown): raw is DecisionKind {
  return typeof raw === "string" && raw in DECISION_CHOICES;
}

// A reason is needed whenever the choice pays less than the clock shows, or sets a time the clock never saved
export function reasonNeeded(choice: DecisionChoice): boolean {
  return choice === "rostered" || choice === "reject" || choice === "setFinish" || choice === "declined";
}

export interface ClockDecisionInput {
  kind: DecisionKind;
  choice: DecisionChoice;
  reason: string | null;
  // Only for setFinish: the store's own date and time they finished
  finishDate: string | null;
  finishTime: string | null;
}

export type ClockDecisionReading = { ok: true; input: ClockDecisionInput } | { ok: false; message: string };

export function readClockDecision(body: Record<string, unknown>): ClockDecisionReading {
  if (!isDecisionKind(body.kind)) return { ok: false, message: "Kind must be earlyStart, lateFinish, unrostered, missingClockOut, noMealBreak or tabletTime" };
  const kind = body.kind;
  const choices = DECISION_CHOICES[kind];
  if (typeof body.choice !== "string" || !(choices as readonly string[]).includes(body.choice)) {
    return { ok: false, message: `Choice must be ${choices.join(" or ")}` };
  }
  const choice = body.choice as DecisionChoice;
  const reasonReading = readReason(body.reason);
  if (!reasonReading.ok) return { ok: false, message: reasonReading.message };
  if (reasonNeeded(choice) && reasonReading.reason === null) return { ok: false, message: "Add a reason for this choice" };
  let finishDate: string | null = null;
  let finishTime: string | null = null;
  if (choice === "setFinish") {
    if (typeof body.finishDate !== "string" || !isCalendarDate(body.finishDate)) return { ok: false, message: "Finish date must be YYYY-MM-DD" };
    if (typeof body.finishTime !== "string" || !isClockTime(body.finishTime)) return { ok: false, message: "Finish time must be HH:MM" };
    finishDate = body.finishDate;
    finishTime = body.finishTime;
  } else if (body.finishDate !== undefined || body.finishTime !== undefined) {
    return { ok: false, message: "A finish time is only set for a missing clock out" };
  }
  return { ok: true, input: { kind, choice, reason: reasonReading.reason, finishDate, finishTime } };
}

// The longest shift a manager can set for a forgotten clock out
export const LONGEST_SET_SHIFT_HOURS = 24;

export type FinishPlan = { ok: true; finishAt: string } | { ok: false; message: string };

// Checks a finish time a manager sets on a record closed with no clock out: after the clock in and every break,
// within 24 hours of the clock in, and not in the future.
export function planFinish(
  record: { inAt: string; breaks: ClockBreak[] },
  zone: StoreTimeZone,
  finishDate: string,
  finishTime: string,
  nowMillis: number,
): FinishPlan {
  const finish = utcFromLocal(zone, finishDate, finishTime);
  const inAt = Date.parse(record.inAt);
  if (finish <= inAt) return { ok: false, message: `The finish must be after they clocked in at ${momentWords(zone, record.inAt)}` };
  for (const piece of record.breaks) {
    // A finish inside a finished break would still take the whole break off, so it must come after the break.
    // A break still going when they left ends at the finish.
    const breakEdge = piece.endAt ?? piece.startAt;
    if (finish < Date.parse(breakEdge)) {
      const what = piece.endAt ? `their break ended at ${momentWords(zone, piece.endAt)}` : `their break started at ${momentWords(zone, piece.startAt)}`;
      return { ok: false, message: `The finish must be after ${what}` };
    }
  }
  if (finish - inAt > LONGEST_SET_SHIFT_HOURS * 3600000) return { ok: false, message: `The finish must be within ${LONGEST_SET_SHIFT_HOURS} hours of the clock in` };
  if (finish > nowMillis) return { ok: false, message: "The finish can't be in the future" };
  return { ok: true, finishAt: new Date(finish).toISOString() };
}

// Overstay: still clocked in this many minutes past the rostered finish, or null when not overstaying
export function overstayNow(
  record: { status: string; rostered: { endAt: string } | null; overstayMinutes: number },
  nowMillis: number,
): number | null {
  if (record.status !== "open" || !record.rostered) return null;
  const past = Math.floor((nowMillis - Date.parse(record.rostered.endAt)) / 60000);
  return past > record.overstayMinutes ? past : null;
}

// Words

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "Tue 24 Dec"
export function dayWords(date: string): string {
  const [, month, day] = date.split("-").map(Number) as [number, number, number];
  return `${WEEKDAY_NAMES[isoWeekday(date) - 1]!.slice(0, 3)} ${day} ${MONTHS[month - 1]}`;
}

// "8:51am" in the store's own time
export function timeWords(zone: StoreTimeZone, iso: string): string {
  return formatClockTime(localMomentIn(zone, Date.parse(iso)).time);
}

// "8:51am Tue 24 Dec"
export function momentWords(zone: StoreTimeZone, iso: string): string {
  const local = localMomentIn(zone, Date.parse(iso));
  return `${formatClockTime(local.time)} ${dayWords(local.date)}`;
}

// "9:00am to 5:00pm, meal break 12:00pm to 12:30pm". A finish on another day says so.
// The latest moment in someone's clock times
export function lastTimeOf(times: ClockTimes): string {
  return [times.inAt, times.outAt, ...times.breaks.flatMap((piece) => [piece.startAt, piece.endAt])].filter((at): at is string => at !== null).reduce((left, right) => (left > right ? left : right));
}

export function clockTimesWords(zone: StoreTimeZone, times: ClockTimes): string {
  const day = localMomentIn(zone, Date.parse(times.inAt)).date;
  const finish = times.outAt === null ? "no clock out" : localMomentIn(zone, Date.parse(times.outAt)).date === day ? timeWords(zone, times.outAt) : momentWords(zone, times.outAt);
  const breaks = times.breaks.map((piece) => `${breakWords(piece.kind)} ${timeWords(zone, piece.startAt)}${piece.endAt ? ` to ${timeWords(zone, piece.endAt)}` : ", not ended"}`);
  return [`${timeWords(zone, times.inAt)} to ${finish}`, ...(breaks.length > 0 ? breaks : ["no breaks"])].join(", ");
}

function minutesWords(minutes: number): string {
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hourPart = `${hours} ${hours === 1 ? "hour" : "hours"}`;
  return rest === 0 ? hourPart : `${hourPart} ${rest} min`;
}

function wholeHoursBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 360000) / 10;
}

export interface NoteChoice {
  // hadBreak: they had one, so the break is added to the clock times
  choice: DecisionChoice | "hadBreak";
  label: string;
}

export interface NoteWords {
  title: string;
  detail: string;
  // The question a manager answers, or null when nothing needs deciding
  question: string | null;
  hint: string | null;
  choices: NoteChoice[];
}

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || "Someone";
}

// What a note says, worked out when read so wording fixes reach old notes too. extraCents: what a late meal break's
// extra comes to, worked out when read and never saved, or null when it can't be.
export function noteWords(note: { stillIn?: boolean } & Pick<ClockNoteRecord, "kind" | "fullName" | "timeZone" | "inAt" | "outAt" | "rosteredStartAt" | "rosteredEndAt" | "minutes" | "createdAt" | "extraFromAt" | "extraPercent" | "breakAt" | "minBreakMinutes" | "opensAt" | "notCounted" | "tapAction" | "tapAt" | "tapWhy"> & { times?: ClockTimes }, extraCents: number | null = null): NoteWords {
  const zone = note.timeZone;
  const name = firstName(note.fullName);
  if (note.kind === "earlyStart" && note.inAt && note.rosteredStartAt) {
    const clocked = timeWords(zone, note.inAt);
    const rostered = timeWords(zone, note.rosteredStartAt);
    return {
      title: `${name} clocked in ${minutesWords(note.minutes ?? 0)} early`,
      detail: `Clocked in ${momentWords(zone, note.inAt)}, rostered from ${rostered}`,
      question: `Pay from ${clocked} or from ${rostered}?`,
      hint: `Pay from ${rostered} only if they weren't asked to start early and did no work before then. Otherwise pay from when they clocked in.`,
      choices: [
        { choice: "clockIn", label: `Pay from ${clocked}` },
        { choice: "rostered", label: `Pay from ${rostered}` },
      ],
    };
  }
  if (note.kind === "lateFinish" && note.outAt && note.rosteredEndAt) {
    const clocked = timeWords(zone, note.outAt);
    const rostered = timeWords(zone, note.rosteredEndAt);
    return {
      title: `${name} clocked out ${minutesWords(note.minutes ?? 0)} late`,
      detail: `Clocked out ${momentWords(zone, note.outAt)}, rostered until ${rostered}`,
      question: `Pay to ${clocked} or to ${rostered}?`,
      hint: `Pay to ${rostered} only if they weren't asked to stay and did no work after then. Otherwise pay until they clocked out.`,
      choices: [
        { choice: "clockOut", label: `Pay to ${clocked}` },
        { choice: "rostered", label: `Pay to ${rostered}` },
      ],
    };
  }
  if (note.kind === "unrostered" && note.inAt) {
    return {
      title: `${name} clocked in with no rostered shift`,
      // outAt and stillIn are looked up when read, since they were still working when the note was written. With neither,
      // it wasn't looked up, so nothing is claimed.
      detail: `Clocked in ${momentWords(zone, note.inAt)}${note.outAt ? `, out ${localMomentIn(zone, Date.parse(note.outAt)).date === localMomentIn(zone, Date.parse(note.inAt)).date ? timeWords(zone, note.outAt) : momentWords(zone, note.outAt)}` : note.stillIn ? ", still in" : ""}`,
      question: "Approve these hours?",
      hint: "Hours they worked must be paid. Choose Don't approve only if they did no work, for example they clocked in by mistake.",
      choices: [
        { choice: "approve", label: "Approve" },
        { choice: "reject", label: "Don't approve" },
      ],
    };
  }
  if (note.kind === "missingClockOut" && note.inAt) {
    return {
      title: `${name} didn't clock out`,
      detail: `Clocked in ${momentWords(zone, note.inAt)} and never clocked out.${note.rosteredEndAt ? ` Rostered to finish at ${momentWords(zone, note.rosteredEndAt)}` : " They weren't rostered"}`,
      question: "What time did they finish?",
      hint: "Ask them when they really left. The time you set is saved with your name and reason.",
      choices: [{ choice: "setFinish", label: "Set finish time" }],
    };
  }
  if (note.kind === "noMealBreak" && note.inAt) {
    const extra = note.extraFromAt
      ? `The award pays an extra ${note.extraPercent ?? 50}% from ${timeWords(zone, note.extraFromAt)} when the break isn't given. It is counted until you answer.`
      : "The award says they should get one. If they worked through it, that time is paid and can be overtime.";
    return {
      title: `${name} has no meal break for ${dayWords(localMomentIn(zone, Date.parse(note.inAt)).date)}`,
      detail: `Worked ${timeWords(zone, note.inAt)}${note.outAt ? ` to ${timeWords(zone, note.outAt)}` : ""} with no meal break of 30 minutes clocked`,
      question: "Did they have a meal break?",
      hint: `${extra} Ask them before you answer.`,
      choices: [
        { choice: "hadBreak", label: "They had one" },
        { choice: "notGiven", label: "It wasn't given" },
        { choice: "declined", label: "They chose not to take it" },
      ],
    };
  }
  if (note.kind === "lateMealBreak" && note.inAt && note.breakAt && note.extraFromAt) {
    const minutes = note.minutes ?? 0;
    const due = timeWords(zone, note.extraFromAt);
    const earlier = !note.notCounted
      ? ""
      : note.notCounted.why === "short"
        ? `. The earlier ${note.notCounted.minutes} minute break was too short to count`
        : ". The earlier break was too soon after starting to count";
    const from = note.opensAt ? wholeHoursBetween(note.inAt, note.opensAt) : 0;
    const avoid = `To avoid it next time, start a meal break of at least ${note.minBreakMinutes ?? 30} minutes between ${from} and ${wholeHoursBetween(note.inAt, note.extraFromAt)} hours after they start work.`;
    const cost = extraCents === null ? "" : `, about $${(extraCents / 100).toFixed(2)} more`;
    return {
      title: `${name}'s meal break came ${minutesWords(minutes)} late`,
      detail: `Started work ${momentWords(zone, note.inAt)} and went on break at ${timeWords(zone, note.breakAt)}. The award says by ${due}, so the time from ${due} until the break pays an extra ${note.extraPercent ?? 50}%${cost}${earlier}`,
      question: null,
      hint: `${extraCents === null ? `Eebra can't work out the amount for ${name}, so check it with whoever runs your payroll.` : "Nothing to do, it's already in your wage estimate."} ${avoid}`,
      choices: [],
    };
  }
  if (note.kind === "tabletTime" && note.inAt) {
    return {
      title: `Check ${name}'s times: the tablet lost its connection`,
      // times are looked up when read, since more taps can follow this note
      detail: note.times ? `${dayWords(localMomentIn(zone, Date.parse(note.times.inAt)).date)}: ${clockTimesWords(zone, note.times).replace("no clock out", "still in").replace(", no breaks", "")}` : `Clocked in ${momentWords(zone, note.inAt)}`,
      question: "Are these times right?",
      hint: "The tablet kept at least one of these times itself and sent it later. They are paid as shown. If one is wrong, edit it on the Clock times page.",
      choices: [{ choice: "approve", label: "Times are right" }],
    };
  }
  if (note.kind === "heldTap" && note.tapAction && note.tapAt && note.tapWhy) {
    return {
      title: `${name} tapped ${TAP_NAMES[note.tapAction]}, and it isn't on their clock times`,
      detail: `Tapped ${momentWords(zone, note.tapAt)} while the tablet had no connection. It wasn't used, because ${heldTapWhyWords(note.tapWhy)}`,
      question: null,
      hint: `${note.tapWhy === "pin" ? `Someone else may have picked ${name} by mistake. ` : ""}Check what they worked, then add or edit their times on the Clock times page.`,
      choices: [],
    };
  }
  if (note.kind === "personHeld") {
    return {
      title: `${name} was locked out of the kiosk`,
      detail: `Too many wrong PINs on ${dayWords(localMomentIn(zone, Date.parse(note.createdAt)).date)}. If they still can't clock in, set a new PIN for them on the Staff page. They may have chosen a new one already, in their own Settings`,
      question: null,
      hint: null,
      choices: [],
    };
  }
  return { title: `${name}: a clock time to check`, detail: "", question: null, hint: null, choices: [] };
}

// "Sam is still clocked in, 25 minutes past their 5:00pm finish"
export function overstayWords(fullName: string, zone: StoreTimeZone, rosteredEndAt: string, minutesPast: number): string {
  return `${firstName(fullName)} is still clocked in, ${minutesWords(minutesPast)} past their ${timeWords(zone, rosteredEndAt)} finish`;
}

// What a made decision says, for the note once decided: "Paid from 9:00am", "Not approved", "Finish set to 5:30pm"
export function decidedWords(
  note: Pick<ClockNoteRecord, "kind" | "timeZone" | "inAt" | "outAt" | "rosteredStartAt" | "rosteredEndAt">,
  choice: DecisionChoice,
  finishAt: string | null,
): string {
  const zone = note.timeZone;
  const at = (iso: string | null) => (iso ? timeWords(zone, iso) : "");
  if (choice === "clockIn") return `Paid from ${at(note.inAt)}`;
  if (choice === "clockOut") return `Paid to ${at(note.outAt)}`;
  if (choice === "rostered") return note.kind === "lateFinish" ? `Paid to ${at(note.rosteredEndAt)}` : `Paid from ${at(note.rosteredStartAt)}`;
  if (choice === "approve") return note.kind === "tabletTime" ? "Times are right" : "Approved";
  if (choice === "reject") return "Not approved";
  if (choice === "notGiven") return "Meal break wasn't given";
  if (choice === "declined") return "Meal break offered, they chose not to take it";
  return finishAt ? `Finish set to ${momentWords(zone, finishAt)}` : "Finish set";
}

// The store date a clock record key belongs to, from TIME#<date>#<staffId>#<timeId>
export function readTimeKey(date: unknown, staffId: unknown, timeId: unknown, idPattern: RegExp): string | null {
  if (typeof date !== "string" || !isCalendarDate(date)) return null;
  if (typeof staffId !== "string" || !idPattern.test(staffId)) return null;
  if (typeof timeId !== "string" || !idPattern.test(timeId)) return null;
  return `TIME#${date}#${staffId}#${timeId}`;
}

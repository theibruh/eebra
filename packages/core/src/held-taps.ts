import { localMomentIn, type StoreTimeZone } from "./kiosk.ts";
import { isClockAction, type ClockAction, type ClockBreak } from "./clock-times.ts";

// Taps a kiosk tablet kept because it couldn't reach Eebra, sent when it can again. Pure, shared by the API and the tablet.
// A tap counts at the time the tablet kept, a manager is asked whether that time is right, and one that can't be used
// becomes an Inbox note, so nothing anyone tapped is ever lost.

// Older than this and it is a note for a manager, never a clock time
export const HELD_TAP_DAYS = 7;
// A tap is the same as one already saved when their latest saved tap is the same action within this long of it: the first
// try arrived and only its answer was lost, or they tapped twice to be sure
export const SAME_TAP_MINUTES = 3;
// How far ahead of Eebra's clock a kept time may be before it is called wrong
const AHEAD_SECONDS = 120;
// Taps one tablet keeps at most: about a hundred people starting, having a break and finishing
export const HELD_TAPS_CEILING = 500;

export interface HeldTap {
  // Made on the tablet, so the same tap sent twice is saved once
  tapId: string;
  staffId: string;
  action: ClockAction;
  // The tablet's clock, set right by the last answer it had from Eebra
  at: string;
  // The PIN they typed, locked so only Eebra can open it (sealText)
  sealed: string;
}

const TAP_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const ISO_MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SEALED = /^[A-Za-z0-9+/]{342}==$/;

// Null when it isn't one. idPattern: Eebra's own ids.
export function readHeldTap(body: Record<string, unknown>, idPattern: RegExp): HeldTap | null {
  const { tapId, staffId, action, at, sealed } = body;
  if (typeof tapId !== "string" || !TAP_ID.test(tapId)) return null;
  if (typeof staffId !== "string" || !idPattern.test(staffId)) return null;
  if (!isClockAction(action)) return null;
  if (typeof at !== "string" || !ISO_MOMENT.test(at) || Number.isNaN(Date.parse(at))) return null;
  if (typeof sealed !== "string" || !SEALED.test(sealed)) return null;
  return { tapId, staffId, action, at, sealed };
}

// What is locked: the PIN with everything about the tap, so a locked PIN can't be moved onto another tap or time
export function sealText(tap: Omit<HeldTap, "sealed">, pin: string): string {
  return [tap.tapId, tap.staffId, tap.action, tap.at, pin].join("|");
}

// The PIN, or null when it belongs to another tap
export function pinFromSeal(text: string, tap: Omit<HeldTap, "sealed">): string | null {
  const start = sealText(tap, "");
  return text.startsWith(start) ? text.slice(start.length) : null;
}

// Why a kept tap wasn't used.
// pin: wrong, locked out or unreadable. gone: off the staff list, or no PIN now. old: kept too long. ahead: the tablet's clock was wrong. order: something later
// was already on their clock times. fit: it doesn't follow from what was there (ending a shift that never started).
export type HeldTapWhy = "pin" | "gone" | "old" | "ahead" | "order" | "fit";

export type HeldTapRuling = { kind: "use" } | { kind: "same" } | { kind: "note"; why: HeldTapWhy };

export interface HeldTapRecord {
  // Whether it is still open
  open: boolean;
  // A manager marked it as not worked
  notWorked: boolean;
  inAt: string;
  breaks: readonly ClockBreak[];
  // Also one a manager set for a forgotten clock out
  outAt: string | null;
  punches: readonly { action: string; at: string }[];
}

export function heldTapTooOld(at: string, nowMillis: number): boolean {
  return nowMillis - Date.parse(at) > HELD_TAP_DAYS * 86_400_000;
}

function lastMomentOf(record: HeldTapRecord): number {
  return Math.max(...[record.inAt, record.outAt, ...record.breaks.flatMap((piece) => [piece.startAt, piece.endAt])].filter((at): at is string => at !== null).map((at) => Date.parse(at)));
}

// Whether a kept tap can go on someone's clock times. records: everything of theirs around it, with a manager's corrections.
// What each move needs (being clocked in, being on a break) is planClockAction's, asked right after.
export function ruleHeldTap(tap: Pick<HeldTap, "action" | "at">, records: readonly HeldTapRecord[], nowMillis: number): HeldTapRuling {
  const at = Date.parse(tap.at);
  if (heldTapTooOld(tap.at, nowMillis)) return { kind: "note", why: "old" };
  if (at - nowMillis > AHEAD_SECONDS * 1000) return { kind: "note", why: "ahead" };
  // Only their latest: a start, an end by mistake and a start again within a minute are three real taps
  const latest = records.flatMap((record) => record.punches).reduce<{ action: string; at: string } | null>((best, punch) => (best && Date.parse(best.at) > Date.parse(punch.at) ? best : punch), null);
  if (latest?.action === tap.action && Math.abs(Date.parse(latest.at) - at) <= SAME_TAP_MINUTES * 60_000) return { kind: "same" };
  if (records.some((record) => !record.notWorked && lastMomentOf(record) >= at)) return { kind: "note", why: "order" };
  return { kind: "use" };
}

// ---------------------------------------------------------------- words

// The names on the tablet's own buttons
export const TAP_NAMES: Record<ClockAction, string> = {
  clockIn: "Start shift",
  mealStart: "Meal break",
  restStart: "Rest break",
  breakEnd: "End break",
  clockOut: "End shift",
};

const WHY_WORDS: Record<HeldTapWhy, string> = {
  pin: "the PIN typed with it wasn't right, or they were locked out",
  gone: "they have no PIN here now, or they left the staff list",
  old: `it was kept for more than ${HELD_TAP_DAYS} days`,
  ahead: "the time on the tablet was wrong",
  order: "something later is already there",
  fit: "it doesn't fit with what is there",
};

export function heldTapWhyWords(why: HeldTapWhy): string {
  return WHY_WORDS[why];
}

export function heldTapDay(zone: StoreTimeZone, at: string): string {
  return localMomentIn(zone, Date.parse(at)).date;
}

import { localMomentIn, utcFromLocal, type StoreTimeZone } from "./kiosk.ts";
import { WEEKDAY_NAMES, addDays, isoWeekday } from "./roster-week.ts";
import { copiedBreaks, type BreakKind, type PlannedBreak } from "./shift-breaks.ts";
import { copiedArea, type JobArea } from "./job-areas.ts";
import { formatClockTime, isClockTime, minuteOfDay } from "./shift-math.ts";

// Clocking in and out on a kiosk: the moves a person can make, the rostered shift a clock in belongs to,
// and how early or late they were. Pure, so the API and the website share it.
// Every time is a real server time in UTC. Nothing here rounds a time, ever.

// Store kiosk settings

export interface KioskSettings {
  // Clocking in earlier or finishing later than the roster by more than this goes to a manager to decide
  earlyLateWindowMinutes: number;
  // Still clocked in this long after the rostered finish is flagged to a manager
  overstayMinutes: number;
}

export const DEFAULT_KIOSK_SETTINGS: KioskSettings = { earlyLateWindowMinutes: 10, overstayMinutes: 10 };
export const KIOSK_SETTING_KEYS = ["earlyLateWindowMinutes", "overstayMinutes"] as const;
export type KioskSettingKey = (typeof KIOSK_SETTING_KEYS)[number];
export const KIOSK_SETTING_LIMITS: Record<KioskSettingKey, { floor: number; ceiling: number; label: string }> = {
  earlyLateWindowMinutes: { floor: 0, ceiling: 60, label: "Early or late window" },
  overstayMinutes: { floor: 5, ceiling: 240, label: "Overstay after" },
};

export type SavedKioskSettings = Partial<Record<KioskSettingKey, number>>;

function isSettingValue(key: KioskSettingKey, value: unknown): value is number {
  const limits = KIOSK_SETTING_LIMITS[key];
  return typeof value === "number" && Number.isInteger(value) && value >= limits.floor && value <= limits.ceiling;
}

// The settings a store runs on, with defaults for anything missing or broken
export function kioskSettingsOf(record: { kioskSettings?: SavedKioskSettings | null }): KioskSettings {
  const saved = record.kioskSettings ?? {};
  const read = { ...DEFAULT_KIOSK_SETTINGS };
  for (const key of KIOSK_SETTING_KEYS) {
    const value = saved[key];
    if (isSettingValue(key, value)) read[key] = value;
  }
  return read;
}

export type KioskSettingsReading = { ok: true; patch: SavedKioskSettings } | { ok: false; message: string };

// Reads the "kioskSettings" part of a store request: only the keys being changed
export function readKioskSettingsPatch(raw: unknown): KioskSettingsReading {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, message: "Kiosk settings must be an object" };
  const body = raw as Record<string, unknown>;
  const allowed = new Set<string>(KIOSK_SETTING_KEYS);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) return { ok: false, message: `Kiosk settings has an unknown field: ${key}` };
  }
  const patch: SavedKioskSettings = {};
  for (const key of KIOSK_SETTING_KEYS) {
    if (!(key in body)) continue;
    const value = body[key];
    if (!isSettingValue(key, value)) {
      const limits = KIOSK_SETTING_LIMITS[key];
      return { ok: false, message: `${limits.label} must be a whole number of minutes from ${limits.floor} to ${limits.ceiling}` };
    }
    patch[key] = value;
  }
  if (Object.keys(patch).length === 0) return { ok: false, message: "Kiosk settings has nothing to change" };
  return { ok: true, patch };
}

export function mergeKioskSettings(saved: { kioskSettings?: SavedKioskSettings | null }, patch: SavedKioskSettings): KioskSettings {
  return { ...kioskSettingsOf(saved), ...patch };
}

// A person's clock state

// A meal break is unpaid, a rest break is paid. breakEnd ends whichever one is going.
export const CLOCK_ACTIONS = ["clockIn", "mealStart", "restStart", "breakEnd", "clockOut"] as const;
export type ClockAction = (typeof CLOCK_ACTIONS)[number];
// What a saved tap may say. breakStart is from records made before breaks had a kind, and is never made now.
export type SavedPunchAction = ClockAction | "breakStart";
export type ClockState = "out" | "in" | "onBreak";
export type { BreakKind };
// Breaks of each kind in one clock record. One more is refused, which stops a stuck kiosk filling the record.
// The longest day an award allows has two meal breaks and two rest breaks, so both leave room.
export const BREAK_CEILINGS: Record<BreakKind, number> = { meal: 3, rest: 4 };

export function isClockAction(raw: unknown): raw is ClockAction {
  return typeof raw === "string" && (CLOCK_ACTIONS as readonly string[]).includes(raw);
}

export interface ClockBreak {
  startAt: string;
  // Null while the break is still going
  endAt: string | null;
  // Missing on breaks saved before kinds existed: those are paid or not by their length (PAID_BREAK_UNDER_MINUTES)
  kind?: BreakKind;
}

// Every award's unpaid meal break is at least this long and every paid rest break is shorter
export const PAID_BREAK_UNDER_MINUTES = 30;

// Whether a break comes off the paid time: a meal break always, a rest break never whatever its length (the clock
// never cuts anyone's pay by itself), and one with no kind only from 30 minutes
export function isUnpaidBreak(piece: ClockBreak, endMillis: number): boolean {
  if (piece.kind) return piece.kind === "meal";
  return endMillis - Date.parse(piece.startAt) >= PAID_BREAK_UNDER_MINUTES * 60000;
}

// Rest breaks as long as a meal break, in whole minutes. Still paid, but a manager is shown them, since it may have
// been a meal break started on the wrong button. One still going is measured to nowMillis.
export function longRestBreakMinutes(breaks: readonly ClockBreak[], nowMillis: number): number[] {
  return breaks.flatMap((piece) => {
    if (piece.kind !== "rest") return [];
    const minutes = Math.floor(((piece.endAt ? Date.parse(piece.endAt) : nowMillis) - Date.parse(piece.startAt)) / 60000);
    return minutes >= PAID_BREAK_UNDER_MINUTES ? [minutes] : [];
  });
}

// Longer than any meal break these awards allow, so most likely nobody tapped End
export const LONG_MEAL_BREAK_MINUTES = 60;

export interface OddMealBreak {
  kind: "short" | "long";
  minutes: number;
}

// Meal breaks whose length doesn't look like one: finished in under 30 minutes (perhaps a paid rest break on the
// wrong button) or past an hour (perhaps never ended). They stay unpaid as tapped, but both could cost the person
// pay, so a manager is shown them. One still going is measured to nowMillis and is never called short.
export function oddMealBreaks(breaks: readonly ClockBreak[], nowMillis: number): OddMealBreak[] {
  return breaks.flatMap((piece): OddMealBreak[] => {
    if (piece.kind !== "meal") return [];
    const minutes = Math.floor(((piece.endAt ? Date.parse(piece.endAt) : nowMillis) - Date.parse(piece.startAt)) / 60000);
    if (minutes > LONG_MEAL_BREAK_MINUTES) return [{ kind: "long", minutes }];
    return piece.endAt && minutes < PAID_BREAK_UNDER_MINUTES ? [{ kind: "short", minutes }] : [];
  });
}

// "meal break", "rest break", or "break" for one saved before kinds existed
export function breakWords(kind: BreakKind | undefined): string {
  return kind ? `${kind} break` : "break";
}

// The part of an open clock record the moves need
export interface OpenClock {
  inAt: string;
  breaks: ClockBreak[];
}

export function clockStateOf(open: OpenClock | null): ClockState {
  if (!open) return "out";
  const last = open.breaks[open.breaks.length - 1];
  return last && last.endAt === null ? "onBreak" : "in";
}

// What the kiosk offers the person next
export function allowedActions(open: OpenClock | null): ClockAction[] {
  const state = clockStateOf(open);
  if (state === "out") return ["clockIn"];
  if (state === "onBreak") return ["breakEnd", "clockOut"];
  const actions: ClockAction[] = [];
  if (!isAtBreakCeiling(open!.breaks, "meal")) actions.push("mealStart");
  if (!isAtBreakCeiling(open!.breaks, "rest")) actions.push("restStart");
  return [...actions, "clockOut"];
}

function isAtBreakCeiling(breaks: readonly ClockBreak[], kind: BreakKind): boolean {
  return breaks.filter((piece) => piece.kind === kind).length >= BREAK_CEILINGS[kind];
}

export type ClockRefusalReason = "alreadyIn" | "notIn" | "alreadyOnBreak" | "notOnBreak" | "tooManyBreaks";

export type ClockPlan =
  | { ok: true; kind: "open"; inAt: string }
  | { ok: true; kind: "update"; breaks: ClockBreak[] }
  // Clocking out while on a break ends the break at the same moment
  | { ok: true; kind: "close"; breaks: ClockBreak[]; outAt: string }
  | { ok: false; reason: ClockRefusalReason; message: string };

// "8:51am" for a time today in the store, "Mon 8:51am" for another day
export function sinceWords(zone: StoreTimeZone, iso: string, nowIso: string): string {
  const then = localMomentIn(zone, Date.parse(iso));
  const today = localMomentIn(zone, Date.parse(nowIso)).date;
  const time = formatClockTime(then.time);
  if (then.date === today) return time;
  return `${WEEKDAY_NAMES[isoWeekday(then.date) - 1]!.slice(0, 3)} ${time}`;
}

// An open record this long after its clock in is a forgotten clock out, not a shift still going.
// The next tap closes it as missing a clock out for a manager to fix, and never guesses a finish time.
export const STALE_OPEN_HOURS = 16;

export function isStaleOpen(open: { inAt: string }, nowMillis: number): boolean {
  return nowMillis - Date.parse(open.inAt) >= STALE_OPEN_HOURS * 3600000;
}

// The one move a clock action makes, or a plain reason it can't. A double tap lands here as a refusal
// that says what already happened ("You're already clocked in, since 8:51am").
export function planClockAction(open: OpenClock | null, action: ClockAction, nowIso: string, zone: StoreTimeZone): ClockPlan {
  const state = clockStateOf(open);
  if (action === "clockIn") {
    if (open) return { ok: false, reason: "alreadyIn", message: `You're already clocked in, since ${sinceWords(zone, open.inAt, nowIso)}` };
    return { ok: true, kind: "open", inAt: nowIso };
  }
  if (!open) {
    return { ok: false, reason: "notIn", message: "You're not clocked in. Clock in first" };
  }
  const breaks = open.breaks.map((piece) => ({ ...piece }));
  const last = breaks[breaks.length - 1];
  if (action === "mealStart" || action === "restStart") {
    const kind: BreakKind = action === "mealStart" ? "meal" : "rest";
    if (state === "onBreak") {
      return { ok: false, reason: "alreadyOnBreak", message: `You're already on a ${breakWords(last!.kind)}, since ${sinceWords(zone, last!.startAt, nowIso)}` };
    }
    if (isAtBreakCeiling(breaks, kind)) {
      return { ok: false, reason: "tooManyBreaks", message: `That's ${BREAK_CEILINGS[kind]} ${kind} breaks this shift, the most the kiosk records. Ask a manager to note any more` };
    }
    breaks.push({ startAt: nowIso, endAt: null, kind });
    return { ok: true, kind: "update", breaks };
  }
  if (action === "breakEnd") {
    if (state !== "onBreak") return { ok: false, reason: "notOnBreak", message: "You're not on a break" };
    last!.endAt = nowIso;
    return { ok: true, kind: "update", breaks };
  }
  if (state === "onBreak") last!.endAt = nowIso;
  return { ok: true, kind: "close", breaks, outAt: nowIso };
}

// Whole minutes between clock in and clock out, less the breaks. A rest break is paid work time, so it stays in; a
// break with no kind (saved before kinds existed) comes off whatever its length, as it always has here. An open record counts up to nowIso,
// so callers pass the finish they mean for a record closed with no clock out.
export function workedMinutes(record: { inAt: string; breaks: ClockBreak[]; outAt: string | null }, nowIso: string): number {
  const end = Date.parse(record.outAt ?? nowIso);
  let total = end - Date.parse(record.inAt);
  for (const piece of record.breaks) {
    if (piece.kind === "rest") continue;
    total -= Date.parse(piece.endAt ?? record.outAt ?? nowIso) - Date.parse(piece.startAt);
  }
  return Math.max(0, Math.floor(total / 60000));
}

// The rostered shift a clock in belongs to

export interface RosteredCandidate {
  // The day the shift starts on, in the store's own time
  date: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  breaks?: PlannedBreak[];
  // The manager's published note, shown on the kiosk after the PIN. Never part of a match, so a clock record never keeps it.
  staffNote?: string;
  // Where they work, for the kiosk to show like the note
  area?: JobArea;
  templateName: string;
  // A shift marked as a sick call (or other absence) is not one they're rostered to work
  absent: boolean;
}

interface RosterCellShape {
  date: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  breaks?: PlannedBreak[] | null;
  staffNote?: string | null;
  area?: JobArea | null;
  templateName: string;
}

// The roster shift a person is held to on one day. Once a week is published, staff see the published copy,
// so its times win over an unpublished draft edit (moved from 9:00 to 12:00 but not published: they were told 9:00).
// The draft still decides three things: a sick call on the day (they aren't rostered to work it), a shift added
// after publishing that has no published copy yet, and a shift covering for someone away, even when it replaced
// their own published one that day: the hours they cover are the ones they were asked to work (rostered-side.ts
// counts it the same way).
// A week never published uses its draft.
export function rosterCandidateFor(
  draft: (RosterCellShape & { absence?: unknown; coversStaffId?: string | null }) | null,
  published: RosterCellShape | null,
): RosteredCandidate | null {
  const absent = draft !== null && draft.absence !== undefined && draft.absence !== null;
  const source = absent || draft?.coversStaffId ? draft : published ?? draft;
  if (!source) return null;
  return {
    date: source.date,
    startTime: source.startTime,
    endTime: source.endTime,
    unpaidBreakMinutes: source.unpaidBreakMinutes,
    ...copiedBreaks(source),
    ...copiedArea(source),
    // Staff only ever see a published note, even where the draft decides the times
    ...(published?.staffNote && published.startTime === source.startTime && published.endTime === source.endTime ? { staffNote: published.staffNote } : {}),
    templateName: source.templateName,
    absent,
  };
}

export interface RosteredMatch {
  date: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  // When the breaks were planned for, only to remind. What was clocked decides pay.
  breaks?: PlannedBreak[];
  templateName: string;
  startAt: string;
  endAt: string;
}

// How long before a rostered start a clock in still belongs to that shift
export const MATCH_BEFORE_START_MINUTES = 180;

// The real start and finish of a roster shift. A finish earlier than the start (or equal, or 24:00) is the next day.
// Times inside the hour skipped when clocks go forward read as after the jump.
export function shiftMoments(zone: StoreTimeZone, shift: { date: string; startTime: string; endTime: string }): { startAt: number; endAt: number } {
  const startAt = utcFromLocal(zone, shift.date, shift.startTime);
  const endIsMidnight = shift.endTime === "24:00";
  const crosses = endIsMidnight || (isClockTime(shift.endTime) && minuteOfDay(shift.endTime) <= minuteOfDay(shift.startTime));
  const endAt = utcFromLocal(zone, crosses ? addDays(shift.date, 1) : shift.date, endIsMidnight ? "00:00" : shift.endTime);
  return { startAt, endAt };
}

// The shift a clock in at nowMillis belongs to: one that starts within 3 hours and hasn't finished yet.
// When two fit, the one starting nearest to now. Shifts marked absent never match, so a person on a sick call
// who turns up anyway clocks in as unrostered and a manager decides.
export function matchRosteredShift(zone: StoreTimeZone, nowMillis: number, candidates: readonly RosteredCandidate[]): RosteredMatch | null {
  let best: { match: RosteredMatch; distance: number } | null = null;
  for (const shift of candidates) {
    if (shift.absent) continue;
    if (!isClockTime(shift.startTime) || !(isClockTime(shift.endTime) || shift.endTime === "24:00")) continue;
    const { startAt, endAt } = shiftMoments(zone, shift);
    if (nowMillis < startAt - MATCH_BEFORE_START_MINUTES * 60000 || nowMillis >= endAt) continue;
    const distance = Math.abs(startAt - nowMillis);
    if (best && best.distance <= distance) continue;
    best = {
      distance,
      match: {
        date: shift.date,
        startTime: shift.startTime,
        endTime: shift.endTime,
        unpaidBreakMinutes: shift.unpaidBreakMinutes,
        ...copiedBreaks(shift),
        templateName: shift.templateName,
        startAt: new Date(startAt).toISOString(),
        endAt: new Date(endAt).toISOString(),
      },
    };
  }
  return best?.match ?? null;
}

// Today's shift that is still too far off for a clock in to belong to, or null
export function laterShiftToday(zone: StoreTimeZone, nowMillis: number, candidates: readonly RosteredCandidate[]): { startTime: string; endTime: string } | null {
  const today = localMomentIn(zone, nowMillis).date;
  const later = candidates.find((shift) => !shift.absent && shift.date === today && isClockTime(shift.startTime) && shiftMoments(zone, shift).startAt - nowMillis > MATCH_BEFORE_START_MINUTES * 60000);
  return later ? { startTime: later.startTime, endTime: later.endTime } : null;
}

// The store dates a clock in at nowMillis could belong to: yesterday (a shift past midnight), today and tomorrow
// (a shift starting just after midnight)
export function candidateDates(zone: StoreTimeZone, nowMillis: number): string[] {
  const today = localMomentIn(zone, nowMillis).date;
  return [addDays(today, -1), today, addDays(today, 1)];
}

// Early and late

// missingClockOut: the record was closed with no clock out (forgotten, or the person was deleted), so a manager sets the finish
// noMealBreak: long enough for the award to require a meal break, and none was clocked (clock-corrections.ts works it out)
// tabletTime: the tablet had no connection and kept a tap itself, so a manager says whether the times are right (held-taps.ts)
export type DecisionKind = "earlyStart" | "lateFinish" | "unrostered" | "missingClockOut" | "noMealBreak" | "tabletTime";

// Whole minutes the clock in was before the rostered start (0 when on time or late)
export function earlyStartMinutes(inAt: string, rosteredStartAt: string): number {
  return Math.max(0, Math.floor((Date.parse(rosteredStartAt) - Date.parse(inAt)) / 60000));
}

// Whole minutes the clock out was after the rostered finish (0 when on time or early)
export function lateFinishMinutes(outAt: string, rosteredEndAt: string): number {
  return Math.max(0, Math.floor((Date.parse(outAt) - Date.parse(rosteredEndAt)) / 60000));
}

// What a manager must decide about a record: pay from the real clock in or the rostered start when it was
// more than the window early, the same for a late finish, and any clock in with no rostered shift.
// Inside the window the real times are paid as they are: nothing is rounded in the employer's favour.
export function decisionsNeeded(
  record: { inAt: string; outAt: string | null; rosteredStartAt: string | null; rosteredEndAt: string | null },
  windowMinutes: number,
): DecisionKind[] {
  if (record.rosteredStartAt === null || record.rosteredEndAt === null) return ["unrostered"];
  const needed: DecisionKind[] = [];
  if (earlyStartMinutes(record.inAt, record.rosteredStartAt) > windowMinutes) needed.push("earlyStart");
  if (record.outAt !== null && lateFinishMinutes(record.outAt, record.rosteredEndAt) > windowMinutes) needed.push("lateFinish");
  return needed;
}

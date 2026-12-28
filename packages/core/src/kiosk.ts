import type { Jurisdiction } from "./awards/public-holidays.ts";
import { formatClockTime } from "./shift-math.ts";

// Kiosk clock in rules shared by the API and the website: the store's time zone, the PIN format,
// the wrong PIN lockout and the shape of a kiosk device key. Pure, so it runs in both places.

// ---------------------------------------------------------------- store time zone

// Lord Howe Island keeps its own half hour daylight saving and is not supported
export type StoreTimeZone =
  | "Australia/Sydney"
  | "Australia/Melbourne"
  | "Australia/Hobart"
  | "Australia/Brisbane"
  | "Australia/Adelaide"
  | "Australia/Darwin"
  | "Australia/Perth"
  | "Australia/Broken_Hill";

const ZONE_OF_STATE: Record<Jurisdiction, StoreTimeZone> = {
  ACT: "Australia/Sydney",
  NSW: "Australia/Sydney",
  VIC: "Australia/Melbourne",
  TAS: "Australia/Hobart",
  QLD: "Australia/Brisbane",
  SA: "Australia/Adelaide",
  NT: "Australia/Darwin",
  WA: "Australia/Perth",
};

// Worked out from the store's state, not stored. Broken Hill is in NSW but keeps South Australian time.
// A store with no state yet has no time zone, and clocking in there waits until it is set.
export function storeTimeZone(store: { jurisdiction?: Jurisdiction | null; inBrokenHill?: boolean | null }): StoreTimeZone | null {
  const state = store.jurisdiction;
  if (!state || !(state in ZONE_OF_STATE)) return null;
  if (state === "NSW" && store.inBrokenHill === true) return "Australia/Broken_Hill";
  return ZONE_OF_STATE[state];
}

const CITY_OF_ZONE: Record<StoreTimeZone, string> = {
  "Australia/Sydney": "Sydney",
  "Australia/Melbourne": "Melbourne",
  "Australia/Hobart": "Hobart",
  "Australia/Brisbane": "Brisbane",
  "Australia/Adelaide": "Adelaide",
  "Australia/Darwin": "Darwin",
  "Australia/Perth": "Perth",
  "Australia/Broken_Hill": "Broken Hill",
};

// "Brisbane time", shown under every kiosk clock so nobody has to guess whose time it is
export function zoneTimeWords(zone: StoreTimeZone): string {
  return `${CITY_OF_ZONE[zone]} time`;
}

const STATE_NAMES: Record<Jurisdiction, string> = {
  ACT: "the ACT",
  NSW: "New South Wales",
  VIC: "Victoria",
  TAS: "Tasmania",
  QLD: "Queensland",
  SA: "South Australia",
  NT: "the Northern Territory",
  WA: "Western Australia",
};

// The clock time on a device that is offsetMinutes ahead of UTC
function clockTimeAtOffset(offsetMinutes: number, utcMillis: number): string {
  return formatClockTime(new Date(utcMillis + offsetMinutes * 60000).toISOString().slice(11, 16));
}

// Said before a tablet is turned into a kiosk when it keeps a different time from the store right now, which mostly
// means the store was given the wrong state. tabletOffsetMinutes is minutes ahead of UTC (a browser's
// getTimezoneOffset is the other way round). Null when the two clocks agree, or the store has no state yet.
export function tabletTimeWarning(
  store: { jurisdiction?: Jurisdiction | null; inBrokenHill?: boolean | null },
  tabletOffsetMinutes: number,
  utcMillis: number,
): string | null {
  const zone = storeTimeZone(store);
  if (!zone || !store.jurisdiction) return null;
  const local = localMomentIn(zone, utcMillis);
  if (local.offsetMinutes === tabletOffsetMinutes) return null;
  const place = zone === "Australia/Broken_Hill" ? "Broken Hill" : STATE_NAMES[store.jurisdiction];
  return (
    `This store is set to ${place}, so the kiosk will show ${zoneTimeWords(zone)}, ${formatClockTime(local.time)}. ` +
    `This tablet says ${clockTimeAtOffset(tabletOffsetMinutes, utcMillis)}. ` +
    "If the store is in another state, set it on the Stores page before anyone clocks in."
  );
}

export interface LocalMoment {
  // YYYY-MM-DD in the store's own time
  date: string;
  // HH:MM, 24 hour clock
  time: string;
  // Minutes ahead of UTC at that moment, for example 660 in Sydney summer
  offsetMinutes: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-AU", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

// The store's own date and clock time at a moment given in UTC
export function localMomentIn(zone: StoreTimeZone, utcMillis: number): LocalMoment {
  const parts = Object.fromEntries(formatterFor(zone).formatToParts(new Date(utcMillis)).map((part) => [part.type, part.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}`;
  const asIfUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  const wholeSecond = Math.floor(utcMillis / 1000) * 1000;
  return { date, time, offsetMinutes: Math.round((asIfUtc - wholeSecond) / 60000) };
}

// The UTC moment of a store clock time. When the clocks go forward the skipped hour does not exist,
// so a time inside it reads as the same number of minutes after the jump (2:30am becomes 3:30am).
// When the clocks go back the hour happens twice, and the first (earlier) one is used.
export function utcFromLocal(zone: StoreTimeZone, date: string, time: string): number {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  const asIfUtc = Date.UTC(year, month - 1, day, hour, minute);
  // Try the offsets in force a day either side, earliest moment first
  const offsets = new Set<number>([
    localMomentIn(zone, asIfUtc - 86_400_000).offsetMinutes,
    localMomentIn(zone, asIfUtc).offsetMinutes,
    localMomentIn(zone, asIfUtc + 86_400_000).offsetMinutes,
  ]);
  const candidates = [...offsets]
    .map((offset) => asIfUtc - offset * 60000)
    .filter((candidate) => {
      const local = localMomentIn(zone, candidate);
      return local.date === date && local.time === time;
    })
    .sort((left, right) => left - right);
  if (candidates[0] !== undefined) return candidates[0];
  // A skipped time: use the offset from before the jump, which lands after it
  const before = localMomentIn(zone, asIfUtc - 86_400_000).offsetMinutes;
  return asIfUtc - before * 60000;
}

// ---------------------------------------------------------------- PINs

export const PIN_SHAPE = /^[0-9]{4,6}$/;

// PINs people pick most often (keypad patterns, pairs, years), refused as well
const COMMON_PINS = new Set(["1212", "2580", "0852", "1004", "6969", "1122", "2000", "2001", "1313", "4444", "7777", "5683", "0007", "1010", "2020", "121212", "112233", "123123", "696969", "159753"]);

// Too easy to guess: every digit the same, a straight run up or down (1234, 987654), a common pick, or a year from 1940 to 2029
export function isWeakPin(pin: string): boolean {
  if (!PIN_SHAPE.test(pin)) return true;
  if (COMMON_PINS.has(pin)) return true;
  if (/^(19[4-9]|20[0-2])[0-9]$/.test(pin)) return true;
  const digits = [...pin].map(Number);
  if (digits.every((digit) => digit === digits[0])) return true;
  const steps = digits.slice(1).map((digit, index) => digit - digits[index]!);
  if (steps.every((step) => step === 1) || steps.every((step) => step === -1)) return true;
  return false;
}

// Why a PIN can't be used, or null when it can
export function pinProblem(raw: unknown): string | null {
  if (typeof raw !== "string" || !PIN_SHAPE.test(raw)) return "A PIN is 4 to 6 digits";
  if (isWeakPin(raw)) return "That PIN is too easy to guess. Avoid repeated digits and runs like 1234";
  return null;
}

// ---------------------------------------------------------------- wrong PIN lockout

// Counted per person (across every kiosk of the store) and per kiosk (across every person)
export interface LockoutState {
  failures: number;
  // When the current run of wrong tries began, ISO time, or null when there is none
  windowStartedAt: string | null;
  // Locked until this ISO time, or null
  lockedUntil: string | null;
  // Locks in the last day, so someone locked again and again waits for a manager
  recentLocks: number;
  firstLockAt: string | null;
  // True once the lock lasts until a manager sets a new PIN
  heldForManager: boolean;
  // Every wrong try in a day, also ones spread out so slowly that they never lock. A right PIN doesn't clear these, or
  // whoever is guessing could wait for the person to clock in and start again.
  dayFailures: number;
  dayStartedAt: string | null;
}

export interface LockoutRule {
  // Wrong tries allowed inside the window before the lock
  limit: number;
  windowMinutes: number;
  lockMinutes: number;
  // After this many locks inside a day the lock lasts until a manager sets a new PIN. Missing means never.
  holdAfterLocks?: number;
  // The same after this many wrong tries inside a day, however slowly. Missing means never.
  holdAfterDayFailures?: number;
}

// A person gets 5 wrong tries, then waits 15 minutes or asks a manager to reset their PIN
export const PERSON_LOCKOUT: LockoutRule = { limit: 5, windowMinutes: 60, lockMinutes: 15, holdAfterLocks: 3, holdAfterDayFailures: 20 };
// How long a held lock lasts if nobody sets a new PIN
const HELD_LOCK_DAYS = 365;
const RECENT_LOCK_HOURS = 24;
// A kiosk gets 20 wrong tries in 15 minutes over everyone, which stops someone guessing name after name
export const DEVICE_LOCKOUT: LockoutRule = { limit: 20, windowMinutes: 15, lockMinutes: 15 };

export const EMPTY_LOCKOUT: LockoutState = { failures: 0, windowStartedAt: null, lockedUntil: null, recentLocks: 0, firstLockAt: null, heldForManager: false, dayFailures: 0, dayStartedAt: null };

// Old or missing values read as no wrong tries
export function readLockout(raw: unknown): LockoutState {
  if (typeof raw !== "object" || raw === null) return EMPTY_LOCKOUT;
  const { failures, windowStartedAt, lockedUntil, recentLocks, firstLockAt, heldForManager, dayFailures, dayStartedAt } = raw as Record<string, unknown>;
  const readCount = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0);
  const readTime = (value: unknown) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null);
  return {
    failures: readCount(failures),
    windowStartedAt: readTime(windowStartedAt),
    lockedUntil: readTime(lockedUntil),
    recentLocks: readCount(recentLocks),
    firstLockAt: readTime(firstLockAt),
    heldForManager: heldForManager === true,
    dayFailures: readCount(dayFailures),
    dayStartedAt: readTime(dayStartedAt),
  };
}

// Seconds left on the lock, or 0 when not locked
export function lockSecondsLeft(state: LockoutState, nowMillis: number): number {
  if (!state.lockedUntil) return 0;
  const left = Date.parse(state.lockedUntil) - nowMillis;
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

// The state after one more wrong try. Tries older than the window are forgotten.
export function afterWrongTry(state: LockoutState, rule: LockoutRule, nowMillis: number): LockoutState {
  const windowStart = state.windowStartedAt ? Date.parse(state.windowStartedAt) : null;
  const inWindow = windowStart !== null && nowMillis - windowStart < rule.windowMinutes * 60000 && lockSecondsLeft(state, nowMillis) === 0;
  const failures = inWindow ? state.failures + 1 : 1;
  const startedAt = inWindow ? state.windowStartedAt : new Date(nowMillis).toISOString();
  const today = isSameDayRun(state, nowMillis);
  const day = { dayFailures: today ? state.dayFailures + 1 : 1, dayStartedAt: today ? state.dayStartedAt : new Date(nowMillis).toISOString() };
  const dayFull = rule.holdAfterDayFailures !== undefined && day.dayFailures >= rule.holdAfterDayFailures;
  if (failures >= rule.limit || dayFull) {
    const firstLock = state.firstLockAt ? Date.parse(state.firstLockAt) : null;
    const recent = firstLock !== null && nowMillis - firstLock < RECENT_LOCK_HOURS * 3600000;
    const recentLocks = recent ? state.recentLocks + 1 : 1;
    const held = dayFull || (rule.holdAfterLocks !== undefined && recentLocks >= rule.holdAfterLocks);
    const lockMillis = held ? HELD_LOCK_DAYS * 86400000 : rule.lockMinutes * 60000;
    return {
      failures: 0,
      windowStartedAt: null,
      lockedUntil: new Date(nowMillis + lockMillis).toISOString(),
      recentLocks,
      firstLockAt: recent ? state.firstLockAt : new Date(nowMillis).toISOString(),
      heldForManager: held,
      ...day,
    };
  }
  return { ...state, failures, windowStartedAt: startedAt, lockedUntil: null, heldForManager: false, ...day };
}

function isSameDayRun(state: LockoutState, nowMillis: number): boolean {
  return state.dayStartedAt !== null && nowMillis - Date.parse(state.dayStartedAt) < 86_400_000;
}

// After the right PIN: the wrong tries before it are forgiven, except in the day's count and the day's locks. before is
// the state from before this try was counted.
export function afterRightPin(before: LockoutState): LockoutState {
  const { recentLocks, firstLockAt, dayFailures, dayStartedAt } = before;
  return { ...EMPTY_LOCKOUT, recentLocks, firstLockAt, dayFailures, dayStartedAt };
}

// Wrong tries left before the lock
export function triesLeft(state: LockoutState, rule: LockoutRule, nowMillis: number): number {
  if (lockSecondsLeft(state, nowMillis) > 0) return 0;
  const windowStart = state.windowStartedAt ? Date.parse(state.windowStartedAt) : null;
  const inWindow = windowStart !== null && nowMillis - windowStart < rule.windowMinutes * 60000;
  const left = rule.limit - (inWindow ? state.failures : 0);
  return rule.holdAfterDayFailures === undefined || !isSameDayRun(state, nowMillis) ? left : Math.min(left, rule.holdAfterDayFailures - state.dayFailures);
}

// ---------------------------------------------------------------- kiosk device keys

// The key a kiosk tablet keeps: "ek1.<storeId>.<deviceId>.<secret>". The ids are not secret; the
// secret is 32 random bytes in base64url (43 characters) and is only ever stored as a hash.
export const KIOSK_KEY_VERSION = "ek1";
const KEY_ID_SHAPE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const KEY_SECRET_SHAPE = /^[A-Za-z0-9_-]{43}$/;
export const KIOSK_KEY_MAX_LENGTH = 120;

export interface KioskKeyParts {
  storeId: string;
  deviceId: string;
  secret: string;
}

export function buildKioskKey(parts: KioskKeyParts): string {
  return `${KIOSK_KEY_VERSION}.${parts.storeId}.${parts.deviceId}.${parts.secret}`;
}

export function parseKioskKey(raw: unknown): KioskKeyParts | null {
  if (typeof raw !== "string" || raw.length > KIOSK_KEY_MAX_LENGTH) return null;
  const pieces = raw.trim().split(".");
  if (pieces.length !== 4) return null;
  const [version, storeId, deviceId, secret] = pieces as [string, string, string, string];
  if (version !== KIOSK_KEY_VERSION || !KEY_ID_SHAPE.test(storeId) || !KEY_ID_SHAPE.test(deviceId) || !KEY_SECRET_SHAPE.test(secret)) {
    return null;
  }
  return { storeId, deviceId, secret };
}

// ---------------------------------------------------------------- kiosk devices

export const KIOSK_LABEL_CEILING = 40;
// Tablets switched on at once in one store
export const ACTIVE_KIOSK_CEILING = 10;
// Every kiosk ever made in a store, switched off ones included (they stay as a record)
export const KIOSK_RECORD_CEILING = 50;

export function readKioskLabel(raw: unknown): { value: string } | { error: string } {
  if (typeof raw !== "string") return { error: "Give the kiosk a name, like Front counter iPad" };
  const value = raw.trim().replace(/\s+/g, " ");
  if (value.length === 0) return { error: "Give the kiosk a name, like Front counter iPad" };
  if (value.length > KIOSK_LABEL_CEILING) return { error: `Keep the kiosk name to ${KIOSK_LABEL_CEILING} characters` };
  return { value };
}

// The name shown on the kiosk's tap your name screen: first name and the first letter of the last
export function kioskDisplayName(fullName: string): string {
  const words = fullName.trim().split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return "";
  const first = words[0]!;
  if (words.length === 1) return first;
  return `${first} ${words[words.length - 1]![0]!.toUpperCase()}`;
}

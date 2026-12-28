import type { WallDay } from "@eebra/core/wall-day";
// What the shared tablet asks, with its own key and a PIN, never a person's sign in
import type { PlannedBreak } from "@eebra/core/shift-breaks";
import type { BreakKind, ClockAction } from "@eebra/core/clock-times";
import type { HeldTap } from "@eebra/core/held-taps";
import type { BreakLengths } from "@eebra/core/kiosk-countdown";
import { ApiRejection, apiRoot, UNREACHABLE_MESSAGE } from "./core";

export interface KioskMe {
  // Older API answers may leave these two out
  orgId?: string;
  serverTime?: string;
  storeId: string;
  storeName: string;
  timeZone: string | null;
  label: string;
  // Locks a PIN while there is no connection. Missing from an older API.
  sealKey?: string | null;
  // day: their shift, time worked and breaks today. Missing when Eebra couldn't read them.
  staff: { staffId: string; displayName: string; day?: WallDay }[];
}

// The kiosk has no Cognito sign in, only its own key
export async function fetchKioskMe(key: string): Promise<KioskMe> {
  let reply: Response;
  try {
    reply = await fetchWithTimeout(`${apiRoot}/kiosk/me`, { headers: { "X-Eebra-Kiosk": key }, cache: "no-store" });
  } catch (cause) {
    console.error("[api] GET /kiosk/me got no reply", cause);
    throw new ApiRejection(0, UNREACHABLE_MESSAGE);
  }
  if (!reply.ok) {
    const failureBody = await reply.json().catch(() => null);
    throw new ApiRejection(reply.status, failureBody?.error ?? "That didn't work. Try again.");
  }
  return (await reply.json()) as KioskMe;
}

// Clocking in and out on the kiosk. Every call sends the PIN again; the server's time is the only time.
export type KioskClockAction = ClockAction;

export type KioskClockState = "out" | "in" | "onBreak";

export interface KioskClockSummary {
  // How long a break of each kind is, for the time left the kiosk shows. Missing from an older API.
  breakMinutes?: BreakLengths;
  date: string;
  inAt: string;
  // kind is missing on breaks taken before the kiosk asked which one it was
  breaks: { startAt: string; endAt: string | null; kind?: BreakKind }[];
  outAt: string | null;
  workedMinutes: number;
  rostered: { date: string; startTime: string; endTime: string; templateName: string; breaks: PlannedBreak[] | null } | null;
  earlyStartMinutes: number | null;
  lateFinishMinutes: number | null;
  needsDecision: string[];
}

export interface KioskStatus {
  staffId: string;
  displayName: string;
  state: KioskClockState;
  allowedActions: KioskClockAction[];
  open: KioskClockSummary | null;
  shift: { date: string; startTime: string; endTime: string; templateName: string; unpaidBreakMinutes: number; breaks: PlannedBreak[] | null; staffNote: string | null; areaName?: string | null; startAt: string; endAt: string } | null;
  // Today's shift while it is too early to clock in for it
  laterToday?: { startTime: string; endTime: string } | null;
  missedClockOut: string | null;
  serverTime: string;
  timeZone: string;
}

export interface KioskClockDone {
  action: KioskClockAction;
  at: string;
  localTime: string;
  displayName: string;
  state: KioskClockState;
  allowedActions: KioskClockAction[];
  record: KioskClockSummary;
  missedClockOut: string | null;
}

// A kiosk refusal keeps the server's reason (wrongPin, alreadyIn and so on) so the screen can pick its words,
// and where the person stands now when the server sent it (a clash or a move that doesn't fit)
export class KioskRejection extends ApiRejection {
  readonly reason: string | null;
  readonly standing: Pick<KioskStatus, "state" | "allowedActions" | "open"> | null;
  constructor(statusCode: number, message: string, reason: string | null, standing: Pick<KioskStatus, "state" | "allowedActions" | "open"> | null = null) {
    super(statusCode, message);
    this.reason = reason;
    this.standing = standing;
  }
}

// A wall tablet on weak Wi-Fi can wait a long time for nothing, so kiosk calls give up after 15 seconds
const KIOSK_TIMEOUT_MS = 15_000;

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), KIOSK_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

async function kioskPost<T>(key: string, path: string, body: unknown): Promise<T> {
  let reply: Response;
  try {
    reply = await fetchWithTimeout(`${apiRoot}${path}`, {
      method: "POST",
      headers: { "X-Eebra-Kiosk": key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    // Never log the body: it holds a PIN
    throw new KioskRejection(0, "No connection", null);
  }
  const parsed = await reply.json().catch(() => null);
  if (!reply.ok) {
    const standing =
      parsed && typeof parsed.state === "string" && Array.isArray(parsed.allowedActions)
        ? { state: parsed.state, allowedActions: parsed.allowedActions, open: parsed.open ?? null }
        : null;
    throw new KioskRejection(reply.status, parsed?.error ?? "That didn't work. Try again.", typeof parsed?.reason === "string" ? parsed.reason : null, standing);
  }
  return parsed as T;
}

export function fetchKioskStatus(key: string, staffId: string, pin: string): Promise<KioskStatus> {
  return kioskPost<KioskStatus>(key, "/kiosk/status", { staffId, pin });
}

export function sendKioskClock(key: string, staffId: string, pin: string, action: KioskClockAction): Promise<KioskClockDone> {
  return kioskPost<KioskClockDone>(key, "/kiosk/clock", { staffId, pin, action });
}

// A tap kept while there was no connection. The status only: Eebra's answer never says what came of it.
export async function sendHeldTap(key: string, tap: HeldTap): Promise<number> {
  try {
    await kioskPost(key, "/kiosk/held", tap);
    return 200;
  } catch (caught) {
    return caught instanceof KioskRejection ? caught.statusCode : 0;
  }
}

// Nothing Eebra said: no connection, or an answer that means Eebra itself is having trouble
export function isNoAnswer(caught: unknown): boolean {
  return caught instanceof KioskRejection && (caught.statusCode === 0 || caught.statusCode >= 500);
}

// The clock time inbox (owners and managers)

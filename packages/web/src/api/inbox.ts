import type { StoreTimeZone } from "@eebra/core/kiosk";
import { callApi } from "./core";

export type InboxNoteKind = "earlyStart" | "lateFinish" | "unrostered" | "missingClockOut" | "noMealBreak" | "personHeld" | "lateMealBreak" | "tabletTime" | "heldTap";

export type ClockDecisionKind = Exclude<InboxNoteKind, "personHeld" | "lateMealBreak" | "heldTap">;

export type ClockDecisionChoice = "clockIn" | "clockOut" | "rostered" | "approve" | "reject" | "setFinish" | "notGiven" | "declined";

// hadBreak is not a saved answer: it adds the break to the clock times as a correction
export type ClockAnswerChoice = ClockDecisionChoice | "hadBreak";

export interface InboxNote {
  storeId: string;
  storeName: string;
  noteId: string;
  createdAt: string;
  kind: InboxNoteKind;
  staffId: string;
  fullName: string;
  timeZone: StoreTimeZone;
  // The clock record it is about, null for a kiosk lockout
  time: { date: string; staffId: string; timeId: string } | null;
  // The day to look at, for a tap a tablet kept that couldn't be used
  day?: string | null;
  // tabletTime only: all the times in words, and the latest of them, sent back with the answer
  timesWords?: string | null;
  seenAt?: string | null;
  inAt: string | null;
  outAt: string | null;
  rosteredStartAt: string | null;
  rosteredEndAt: string | null;
  unread: boolean;
  waiting: boolean;
  // The viewer's own clock time, which only the owner decides
  ownerDecides?: boolean;
  words: {
    title: string;
    detail: string;
    question: string | null;
    hint: string | null;
    choices: { choice: ClockAnswerChoice; label: string }[];
  };
  // answered: someone picked an answer, rather than the times changing or the question going away
  resolved: { at: string; byEmail: string | null; answered: boolean; words: string } | null;
}

export interface InboxOverstay {
  storeId: string;
  storeName: string;
  staffId: string;
  fullName: string;
  inAt: string;
  rosteredEndAt: string;
  minutesPast: number;
  words: string;
}

export interface InboxPayload {
  notes: InboxNote[];
  live: InboxOverstay[];
  unreadCount: number;
  waitingCount: number;
  serverTime: string;
}

// The bell and the inbox page share one answer for a few seconds, so moving between pages doesn't ask again
const INBOX_REUSE_MS = 60000;

let recentInbox: { promise: Promise<InboxPayload>; askedAt: number } | null = null;

const INBOX_CHANGED = "eebra:inboxChanged";

export function fetchInbox(fresh = false): Promise<InboxPayload> {
  const now = Date.now();
  if (!fresh && recentInbox && now - recentInbox.askedAt < INBOX_REUSE_MS) return recentInbox.promise;
  const promise = callApi<InboxPayload>("/inbox");
  const entry = { promise, askedAt: now };
  recentInbox = entry;
  promise.catch(() => {
    if (recentInbox === entry) recentInbox = null;
  });
  return promise;
}

// Tells the bell the inbox changed (notes read, a decision made), so it asks again
export function announceInboxChange(): void {
  recentInbox = null;
  window.dispatchEvent(new Event(INBOX_CHANGED));
}

export function onInboxChange(listener: () => void): () => void {
  window.addEventListener(INBOX_CHANGED, listener);
  return () => window.removeEventListener(INBOX_CHANGED, listener);
}

// The bell's last count, kept between pages, gone on sign out
let rememberedInboxCount: number | null = null;

export function rememberInboxCount(count: number): void {
  rememberedInboxCount = count;
}

export function lastInboxCount(): number | null {
  return rememberedInboxCount;
}

export function forgetInbox(): void {
  recentInbox = null;
  rememberedInboxCount = null;
}

export function markNotesRead(notes: Pick<InboxNote, "storeId" | "createdAt" | "noteId">[]): Promise<{ marked: number }> {
  return callApi<{ marked: number }>("/inbox/read", "POST", {
    notes: notes.map((note) => ({ storeId: note.storeId, createdAt: note.createdAt, noteId: note.noteId })),
  });
}

export interface ClockDecisionView {
  kind: ClockDecisionKind;
  // 1 for the first answer, counting up each time it is changed
  number: number;
  choice: ClockDecisionChoice;
  reason: string | null;
  finishAt: string | null;
  decidedAt: string;
  decidedByEmail: string;
}

export interface ClockAnswerBody {
  kind: ClockDecisionKind;
  choice: ClockAnswerChoice;
  reason?: string;
  finishDate?: string;
  finishTime?: string;
  breakStart?: string;
  breakEnd?: string;
  // The number of the answer being changed
  replaces?: number;
  // tabletTime only: the latest time that was on screen, so nobody confirms one that came in since
  seenAt?: string;
}

import type { StoreRecord } from "./types.ts";

// Removing a store hides it and keeps everything. Deleting it for good comes after, from Removed stores.

// A removed store with clock in records waits this long before it can be deleted for good
export const CLOCK_RECORD_WAIT_DAYS = 30;
// How long Australian employers must keep time and wages records (Fair Work Act s.535)
export const PAY_RECORD_YEARS = 7;

// A request that got in just before the store was removed may still be saving. The API stops any request
// after 20 seconds, so nothing can still be on its way in once this long has passed.
export const REMOVAL_SETTLE_SECONDS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export function isRemovedStore(store: Pick<StoreRecord, "removedAt">): boolean {
  return typeof store.removedAt === "string";
}

// The moment a removed store may be deleted for good, or null when it doesn't have to wait
export function deletableFrom(removedAt: string, hasClockRecords: boolean): string | null {
  if (!hasClockRecords) return null;
  return new Date(Date.parse(removedAt) + CLOCK_RECORD_WAIT_DAYS * DAY_MS).toISOString();
}

// Whole days still to wait, rounded up, so the last part of a day still reads as 1
export function daysToWait(removedAt: string, hasClockRecords: boolean, now: number): number {
  const from = deletableFrom(removedAt, hasClockRecords);
  return from === null ? 0 : Math.max(0, Math.ceil((Date.parse(from) - now) / DAY_MS));
}

export function settleSecondsLeft(removedAt: string, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(removedAt) + REMOVAL_SETTLE_SECONDS * 1000 - now) / 1000));
}

// Phones swap in curly quotes and long dashes as people type, and a page never shows double spaces, so those
// don't count as a difference. Capital letters do.
function comparableName(name: string): string {
  return name
    .normalize("NFC")
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export function storeNameMatches(typed: unknown, savedName: string): boolean {
  if (typeof typed !== "string") return false;
  const wanted = comparableName(savedName);
  return wanted.length > 0 && comparableName(typed) === wanted;
}

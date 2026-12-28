// An owner closing their business's Eebra account. Closing deletes nothing at first: for 90 days the owner can still
// sign in, look and download, nobody can change anything, and the owner can open the account again. After that a daily
// job deletes the whole business. The privacy policy and the terms promise exactly this, so change them together.

export const CLOSED_ACCOUNT_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

// META of a closed business sits in gsi1 under this, sorted by when it closed, so the daily job never reads the rest
export const CLOSED_ACCOUNTS_KEY = "CLOSEDACCOUNTS";

export const ACCOUNT_CLOSED_MESSAGE = "Your workplace closed its Eebra account. Ask the owner if you need your roster or hours";
export const ACCOUNT_READ_ONLY_MESSAGE = "This account is closed, so nothing can be changed. Open it again first";
export const ACCOUNT_DELETING_MESSAGE = "This account closed more than 90 days ago and is being deleted. It can't be opened again";

// The moment a closed account's records start being deleted
export function deletesAt(closedAt: string): string {
  return new Date(Date.parse(closedAt) + CLOSED_ACCOUNT_DAYS * DAY_MS).toISOString();
}

// Anything closed at or before this moment is due
export function closedLongEnough(now: number): string {
  return new Date(now - CLOSED_ACCOUNT_DAYS * DAY_MS).toISOString();
}

// Whole days left, rounded up, so the last part of a day still reads as 1. Never over 90, for a computer whose clock is behind.
export function daysUntilDeleted(closedAt: string, now: number): number {
  return Math.min(CLOSED_ACCOUNT_DAYS, Math.max(0, Math.ceil((Date.parse(deletesAt(closedAt)) - now) / DAY_MS)));
}

// Typed to confirm. Emails aren't case sensitive, and phones like to start one with a capital letter.
export function emailMatches(typed: unknown, email: string): boolean {
  return typeof typed === "string" && email !== "" && typed.trim().toLowerCase() === email.trim().toLowerCase();
}

// ---------------------------------------------------------------- free trial

export const TRIAL_MONTHS = 5;

// Five calendar months after sign up. Someone who signs up on the 31st ends on the last day of a shorter month.
export function trialEndsAt(createdAt: string): string {
  const end = new Date(createdAt);
  const day = end.getUTCDate();
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + TRIAL_MONTHS);
  const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(Math.min(day, lastDay));
  return end.toISOString();
}

// Who is signed in, and their own settings
import { callApi, onRefusal } from "./core";

export interface WhoAmIPayload {
  orgId: string;
  userId: string;
  email: string;
  role: string;
  storeIds: string[];
  // The org owner's email, so managers know who to ask. Owners get their own
  ownerEmail: string | null;
  // Where they work as staff, with their name there. Empty for owners and managers who don't work shifts.
  staffPlaces: StaffPlace[];
  // Whether this Eebra can connect to Xero at all. Nothing about it shows until it can.
  xero?: boolean;
  // Managers only, given by the owner: they may decide their own requests and clock times and unlock a week
  adminAccess?: boolean;
  // First time tips this person dismissed, on any device. Older answers may leave it out.
  seenTips?: string[];
  // Settings page: whether tips show, and the store the store pages open on (null for the first one)
  showTips?: boolean;
  homeStoreId?: string | null;
}

export interface StaffPlace {
  storeId: string;
  storeName: string;
  staffId: string;
  fullName: string;
}

// Every page needs to know who is signed in, so they share one answer. It is asked again after two minutes, and at once
// when something about the person may have changed: their own settings, a refusal (their role or stores were changed), or
// signing out. The API checks what they may do on every call whatever this says.
const WHO_AM_I_REUSE_MS = 2 * 60_000;
// A question still waiting for its answer is only shared this long, so one lost on a dying connection can't hold up
// the next page
const WHO_AM_I_WAIT_MS = 5_000;

let recentWhoAmI: { promise: Promise<WhoAmIPayload>; askedAt: number; answered: boolean } | null = null;

export function fetchWhoAmI(): Promise<WhoAmIPayload> {
  const now = Date.now();
  if (recentWhoAmI && now - recentWhoAmI.askedAt < (recentWhoAmI.answered ? WHO_AM_I_REUSE_MS : WHO_AM_I_WAIT_MS)) return recentWhoAmI.promise;
  const promise = callApi<WhoAmIPayload>("/me");
  const entry = { promise, askedAt: now, answered: false };
  recentWhoAmI = entry;
  promise.then(
    () => {
      entry.answered = true;
    },
    () => {
      // A failed answer is never reused
      if (recentWhoAmI === entry) recentWhoAmI = null;
    },
  );
  return promise;
}

export function forgetWhoAmI(): void {
  recentWhoAmI = null;
}
onRefusal(forgetWhoAmI);

// Remembers on the person's login that they dismissed a first time tip. Safe to send twice.
export function markTipSeen(tipId: string): Promise<void> {
  return callApi<void>("/me/seen-tips", "POST", { tipId }).finally(forgetWhoAmI);
}

export interface MySettings {
  showTips: boolean;
  homeStoreId: string | null;
  seenTips: string[];
}

// Changes the signed in person's own settings. The next page asks who they are again, so it sees the change.
export function saveMySettings(change: { showTips?: boolean; homeStoreId?: string | null; restartTips?: true }): Promise<MySettings> {
  return callApi<MySettings>("/me/settings", "PATCH", change).finally(forgetWhoAmI);
}

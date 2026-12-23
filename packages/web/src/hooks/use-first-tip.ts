import { useEffect, useSyncExternalStore } from "react";
import { LEGACY_TIP_KEYS, firstUnseenTip, isTipId, type TipCandidate, type TipId } from "@eebra/core/first-time-help";
import { markTipSeen, type WhoAmIPayload } from "../api-client";

// Which first time tips a person has seen. The login record is the source (it follows them to every
// device). On top of it: tips dismissed in this tab, which hide at once even if saving fails or the
// cached /me answer is a few seconds old, and a copy per person in this browser, which keeps a tip
// hidden after a failed save (offline) on the next visit too.

// Keyed "userId|tipId", so a second person signing in on the same tab still gets their own tips
const dismissedThisSession = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
// Old per browser tips already copied onto the account in this tab, so the copy is sent once
const migrated = new Set<string>();

function localKey(userId: string): string {
  return `eebra.tips.${userId}`;
}

function readLocal(userId: string): string[] {
  try {
    const raw = window.localStorage.getItem(localKey(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isTipId) : [];
  } catch {
    // Storage can be switched off (private browsing on some phones); the account still remembers
    return [];
  }
}

function writeLocal(userId: string, tipId: TipId): void {
  try {
    const kept = readLocal(userId);
    if (!kept.includes(tipId)) window.localStorage.setItem(localKey(userId), JSON.stringify([...kept, tipId]));
  } catch {
    // Nothing to do: the tip is hidden for this visit anyway
  }
}

function legacySeen(): TipId[] {
  const found: TipId[] = [];
  for (const [key, tipId] of Object.entries(LEGACY_TIP_KEYS)) {
    try {
      if (window.localStorage.getItem(key) === "seen") found.push(tipId);
    } catch {
      // Storage switched off: nothing to carry over
    }
  }
  return found;
}

function removeLegacyKey(tipId: TipId): void {
  for (const [key, mapped] of Object.entries(LEGACY_TIP_KEYS)) {
    if (mapped !== tipId) continue;
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Storage switched off: nothing was there to remove
    }
  }
}

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Every tip this person has seen, from any of the places above
export function seenTipsOf(profile: WhoAmIPayload): Set<string> {
  const thisSession = [...dismissedThisSession]
    .filter((entry) => entry.startsWith(`${profile.userId}|`))
    .map((entry) => entry.slice(profile.userId.length + 1));
  return new Set([...(profile.seenTips ?? []), ...thisSession, ...readLocal(profile.userId), ...legacySeen()]);
}

// Hides the tip at once, then saves it on the account. A failed save keeps it hidden on this device.
export function dismissTip(profile: WhoAmIPayload, tipId: TipId): void {
  dismissedThisSession.add(`${profile.userId}|${tipId}`);
  writeLocal(profile.userId, tipId);
  notify();
  markTipSeen(tipId).catch(() => {
    // Offline or signed out: the copy in this browser keeps it hidden here, and it may show once on another device
  });
}

// Copies tips dismissed before they moved onto the account (per browser only) onto the account, once
function useLegacyMigration(profile: WhoAmIPayload | null): void {
  useEffect(() => {
    if (!profile) return;
    const onAccount = new Set(profile.seenTips ?? []);
    for (const tipId of legacySeen()) {
      const marker = `${profile.userId}|${tipId}`;
      if (onAccount.has(tipId)) {
        removeLegacyKey(tipId);
        continue;
      }
      if (migrated.has(marker)) continue;
      migrated.add(marker);
      // Kept for this person in this browser at once, then the old browser wide key goes once the account has it,
      // so later logins on a shared tablet still get their own tips
      writeLocal(profile.userId, tipId);
      markTipSeen(tipId)
        .then(() => removeLegacyKey(tipId))
        .catch(() => {
          // Tried again on a later visit
          migrated.delete(marker);
        });
    }
  }, [profile]);
}

export interface FirstTip {
  // The one tip to show on this page right now, or null
  tipId: TipId | null;
  dismiss: () => void;
}

// One tip at a time per page: the first candidate that applies and was not seen yet. Nothing shows until
// the person is known, so a tip they already dismissed never flashes up while the page loads.
export function useFirstTip(profile: WhoAmIPayload | null, candidates: readonly TipCandidate[]): FirstTip {
  useSyncExternalStore(subscribe, () => version);
  useLegacyMigration(profile);
  const tipId = profile ? firstUnseenTip(candidates, seenTipsOf(profile)) : null;
  return {
    tipId,
    dismiss: () => {
      if (profile && tipId) dismissTip(profile, tipId);
    },
  };
}

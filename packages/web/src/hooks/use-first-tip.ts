import { useEffect, useRef, useSyncExternalStore } from "react";
import { LEGACY_TIP_KEYS, firstUnseenTip, isTipId, type TipCandidate, type TipId } from "@eebra/core/first-time-help";
import { markTipSeen, type WhoAmIPayload } from "../api-client";

// Which first time tips a person has seen. The login record is the source (it follows them to every
// device). On top of it: tips dismissed in this tab, which hide at once even if saving fails or the
// cached /me answer is a few seconds old, and a copy per person in this browser, which keeps a tip
// hidden after a failed save (offline) on the next visit too.

// Keyed "userId|tipId", so a second person signing in on the same tab still gets their own tips
const dismissedThisSession = new Set<string>();
// Short reminders already shown since the page was last loaded, so each comes back at most once a visit
const remindedThisVisit = new Set<string>();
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

// Forgets every tip seen in this browser too, after "Start the tips again" on the Settings page
export function forgetTips(userId: string): void {
  for (const kept of [dismissedThisSession, remindedThisVisit]) {
    for (const entry of [...kept]) if (entry.startsWith(`${userId}|`)) kept.delete(entry);
  }
  try {
    window.localStorage.removeItem(localKey(userId));
  } catch {
    // Storage switched off: nothing was kept
  }
  for (const tipId of legacySeen()) removeLegacyKey(tipId);
  notify();
}

export interface FirstTip {
  // The one tip to show on this page right now, or null
  tipId: TipId | null;
  // They said "Got it" to this one before, so it only pops up for a few seconds as a reminder
  again: boolean;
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
    again: false,
    dismiss: () => {
      if (profile && tipId) dismissTip(profile, tipId);
    },
  };
}

// The tips on a page. New ones wait for "Got it". One already seen comes back on a later visit as a short reminder that
// goes away by itself, since several people can share a login and a new person may have skipped it: at most one each time
// a page opens, never straight after a Got it, and never the same one twice before the app is loaded again.
// Nothing at all when the person switched tips off on the Settings page.
export function usePageTip(profile: WhoAmIPayload | null, candidates: readonly TipCandidate[]): FirstTip {
  const wanted = profile?.showTips === false ? null : profile;
  const first = useFirstTip(wanted, candidates);
  // The one reminder this opening of the page may show: "open" until it is chosen, "done" once it went or a tip was closed
  const reminder = useRef<TipId | "open" | "done">("open");
  if (wanted && first.tipId === null && reminder.current === "open") {
    reminder.current = candidates.find((candidate) => candidate.when && !remindedThisVisit.has(`${wanted.userId}|${candidate.id}`))?.id ?? "open";
  }
  const showing = reminder.current !== "open" && reminder.current !== "done" && candidates.some((candidate) => candidate.when && candidate.id === reminder.current) ? reminder.current : null;
  if (first.tipId !== null || !wanted || showing === null) {
    return {
      ...first,
      dismiss: () => {
        reminder.current = "done";
        // Just read, so it doesn't pop up again until the app is next loaded
        if (wanted && first.tipId) remindedThisVisit.add(`${wanted.userId}|${first.tipId}`);
        first.dismiss();
      },
    };
  }
  return {
    tipId: showing,
    again: true,
    dismiss: () => {
      remindedThisVisit.add(`${wanted.userId}|${showing}`);
      reminder.current = "done";
      notify();
    },
  };
}

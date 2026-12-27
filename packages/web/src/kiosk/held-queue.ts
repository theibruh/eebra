import { HELD_TAPS_CEILING, sealText, type HeldTap } from "@eebra/core/held-taps";
import type { ClockAction } from "@eebra/core/clock-times";
import type { KioskMe } from "../api-client";

// Taps made while the tablet couldn't reach Eebra. They stay in the tablet's own storage, so a power cut or a reload doesn't
// lose them, until Eebra says it has each one. The PIN is locked with a key only Eebra can open: nobody can read it here.

export interface KeptTap extends HeldTap {
  displayName: string;
  // Eebra said this one can't be read at all, so it stays here for a manager to see
  stuck?: boolean;
}

const tapsKey = (deviceId: string) => `eebra.kioskTaps.${deviceId}`;
const wallKey = (deviceId: string) => `eebra.kioskWall.${deviceId}`;

function read<Value>(key: string): Value | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as Value | null;
  } catch {
    return null;
  }
}
function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function readKept(deviceId: string): KeptTap[] {
  const saved = read<KeptTap[]>(tapsKey(deviceId));
  return Array.isArray(saved) ? saved : [];
}
export function dropKept(deviceId: string, tapId: string): void {
  write(tapsKey(deviceId), readKept(deviceId).filter((tap) => tap.tapId !== tapId));
}
export function markStuck(deviceId: string, tapId: string): void {
  write(tapsKey(deviceId), readKept(deviceId).map((tap) => (tap.tapId === tapId ? { ...tap, stuck: true } : tap)));
}
export function forgetTablet(deviceId: string): void {
  try {
    localStorage.removeItem(tapsKey(deviceId));
    localStorage.removeItem(wallKey(deviceId));
  } catch {
    // Storage is switched off, so there was nothing
  }
}

// The names and the store from last time, so a tablet that starts again with no connection still opens. offset: Eebra's
// clock minus the tablet's.
export interface SavedWall {
  me: KioskMe;
  offset: number;
}
export const saveWall = (deviceId: string, wall: SavedWall) => void write(wallKey(deviceId), wall);
export const readWall = (deviceId: string) => read<SavedWall>(wallKey(deviceId));

export function canKeep(me: KioskMe): boolean {
  return !!me.sealKey && typeof crypto !== "undefined" && !!crypto.subtle && typeof crypto.randomUUID === "function";
}

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));

// Keeps one tap, or null when this tablet can't
export async function keepTap(deviceId: string, me: KioskMe, person: { staffId: string; displayName: string }, action: ClockAction, pin: string, atMillis: number): Promise<KeptTap | null> {
  if (!canKeep(me) || readKept(deviceId).length >= HELD_TAPS_CEILING) return null;
  try {
    const plain = { tapId: crypto.randomUUID() as string, staffId: person.staffId, action, at: new Date(atMillis).toISOString() };
    const key = await crypto.subtle.importKey("spki", bytesOf(me.sealKey!), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
    const locked = new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, key, new TextEncoder().encode(sealText(plain, pin))));
    const tap: KeptTap = { ...plain, displayName: person.displayName, sealed: btoa(String.fromCharCode(...locked)) };
    return write(tapsKey(deviceId), [...readKept(deviceId), tap]) ? tap : null;
  } catch {
    return null;
  }
}

export type SendOutcome = "done" | "later" | "offline" | "refused";

// Sends what is kept, oldest first. Someone whose tap has to wait keeps their later ones waiting too, so nobody's finish
// arrives before their start.
// mayGo: false while someone is on the PIN pad, so their tap and a kept one are never checked at the same moment.
export async function sendKept(deviceId: string, send: (tap: HeldTap) => Promise<number>, onChange: () => void, mayGo: () => boolean): Promise<SendOutcome> {
  const waiting = new Set<string>();
  for (const { displayName: _name, stuck, ...tap } of readKept(deviceId)) {
    if (stuck || waiting.has(tap.staffId)) continue;
    if (!mayGo()) return "later";
    // 200 taken, 0 no connection, otherwise what Eebra answered
    const status = await send(tap);
    if (status === 200) dropKept(deviceId, tap.tapId);
    else if (status === 0) return "offline";
    else if (status === 401) return "refused";
    else if (status === 400) markStuck(deviceId, tap.tapId);
    else waiting.add(tap.staffId);
    onChange();
  }
  return waiting.size > 0 ? "later" : "done";
}

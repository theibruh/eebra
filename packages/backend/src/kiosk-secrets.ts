import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { isWeakPin } from "@eebra/core/kiosk";

// Hashing for kiosk keys and staff PINs. Nothing here is ever logged or returned.

// A kiosk key's secret is 32 random bytes, far too many to guess, so one SHA-256 is enough to store it
// safely and keeps every kiosk tap fast. A PIN is only 4 to 6 digits, so it gets a slow salted scrypt.
export function newKioskSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function hashKioskSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("base64url");
}

// Compares in constant time, so the answer's timing never hints at how much of the key matched
export function kioskSecretMatches(secret: string, storedHash: unknown): boolean {
  if (typeof storedHash !== "string") return false;
  const given = Buffer.from(hashKioskSecret(secret), "utf8");
  const saved = Buffer.from(storedHash, "utf8");
  return given.length === saved.length && timingSafeEqual(given, saved);
}

// scrypt with 16 MB of memory per check (N 2^14, r 8), the Node default cost, about 50 ms on Lambda
export const PIN_SCHEME = "scrypt-n14-r8-p1";
const SCRYPT_OPTIONS: ScryptOptions = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const PIN_HASH_BYTES = 32;

function scryptBytes(pin: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(pin, salt, PIN_HASH_BYTES, SCRYPT_OPTIONS, (err, derived) => (err ? reject(err) : resolve(derived)));
  });
}

export interface PinHash {
  pinHash: string;
  pinSalt: string;
  pinScheme: string;
}

export async function hashPin(pin: string): Promise<PinHash> {
  const salt = randomBytes(16);
  const derived = await scryptBytes(pin, salt);
  return { pinHash: derived.toString("base64"), pinSalt: salt.toString("base64"), pinScheme: PIN_SCHEME };
}

export async function pinMatches(pin: string, saved: { pinHash?: unknown; pinSalt?: unknown; pinScheme?: unknown }): Promise<boolean> {
  if (typeof saved.pinHash !== "string" || typeof saved.pinSalt !== "string" || saved.pinScheme !== PIN_SCHEME) return false;
  const expected = Buffer.from(saved.pinHash, "base64");
  const derived = await scryptBytes(pin, Buffer.from(saved.pinSalt, "base64"));
  return expected.length === derived.length && timingSafeEqual(expected, derived);
}

// A random 6 digit PIN that is not too easy to guess (a typed one may be 4 to 6 digits)
export function generatePin(): string {
  for (;;) {
    const pin = String(randomInt(0, 1_000_000)).padStart(6, "0");
    if (!isWeakPin(pin)) return pin;
  }
}

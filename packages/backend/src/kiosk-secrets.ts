import { constants, createHash, createPrivateKey, generateKeyPair, privateDecrypt, randomBytes, randomInt, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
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

// A tablet with no connection keeps a tap with the PIN locked by its public key, and only the private half here opens it,
// so nobody can read a PIN off the tablet (core/held-taps.ts). Each tablet has its own pair. The private one is never returned.
export interface SealKeys {
  sealPublic: string;
  sealPrivate: string;
}

export function newSealKeys(): Promise<SealKeys> {
  return new Promise((resolve, reject) => {
    generateKeyPair("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "der" }, privateKeyEncoding: { type: "pkcs8", format: "der" } }, (err, open, secret) =>
      err ? reject(err) : resolve({ sealPublic: open.toString("base64"), sealPrivate: secret.toString("base64") }),
    );
  });
}

// What was locked, or null when it wasn't locked with this tablet's key
export function openSeal(sealed: string, sealPrivate: string | undefined): string | null {
  if (!sealPrivate) return null;
  try {
    const key = createPrivateKey({ key: Buffer.from(sealPrivate, "base64"), format: "der", type: "pkcs8" });
    return privateDecrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(sealed, "base64")).toString("utf8");
  } catch {
    return null;
  }
}

// A random 6 digit PIN that is not too easy to guess (a typed one may be 4 to 6 digits)
export function generatePin(): string {
  for (;;) {
    const pin = String(randomInt(0, 1_000_000)).padStart(6, "0");
    if (!isWeakPin(pin)) return pin;
  }
}

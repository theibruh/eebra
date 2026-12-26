import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

// Xero is switched off until all four of these are set for the live app: the app's id and secret from Xero, the web address
// Xero sends people back to, and a 32 byte key (base64) that locks each business's sign in to Xero before it is saved.
// Without them no route answers and no page shows it.

export interface XeroSettings {
  clientId: string;
  clientSecret: string;
  returnUrl: string;
  tokenKey: Buffer;
}

export function xeroSettings(): XeroSettings | null {
  const { XERO_CLIENT_ID: clientId, XERO_CLIENT_SECRET: clientSecret, XERO_RETURN_URL: returnUrl, XERO_TOKEN_KEY: key } = process.env;
  if (!clientId || !clientSecret || !returnUrl || !key) return null;
  const tokenKey = Buffer.from(key, "base64");
  return tokenKey.length === 32 ? { clientId, clientSecret, returnUrl, tokenKey } : null;
}

// AES 256 GCM: locked with the key above, and tied to its own store, so a copy in another store's item won't open
export function seal(settings: XeroSettings, storeId: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", settings.tokenKey, iv);
  cipher.setAAD(Buffer.from(storeId));
  const locked = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), locked.toString("base64url")].join(".");
}

export function unseal(settings: XeroSettings, storeId: string, sealed: string): string | null {
  const [version, iv, tag, locked] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || !locked) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", settings.tokenKey, Buffer.from(iv, "base64url"), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(storeId));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(locked, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("base64url");
export const secretText = () => randomBytes(32).toString("base64url");

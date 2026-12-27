import { addDays, isCalendarDate } from "./roster-week.ts";

// What someone holds and when it runs out: an RSA, a food safety or first aid certificate, a working visa check. Dates
// only, never a photo or a number. It never blocks a shift: the Dashboard says when one is about to run out. Pure.

export interface Certificate {
  name: string;
  // The last day it is good for, null for one that never runs out
  expiresOn: string | null;
}

export const CERTIFICATE_CEILING = 10;
export const CERTIFICATE_NAME_CEILING = 40;
// Offered while typing. Anything else can be typed too.
export const CERTIFICATE_IDEAS = ["RSA", "Food safety supervisor", "Food handling", "First aid", "Working with children check", "Gaming (RCG)"] as const;
// Long enough to book a course
export const CERTIFICATE_WARN_DAYS = 30;

export function readCertificates(raw: unknown): { ok: true; certificates: Certificate[] } | { ok: false; message: string } {
  if (!Array.isArray(raw)) return { ok: false, message: "Certificates must be a list" };
  if (raw.length > CERTIFICATE_CEILING) return { ok: false, message: `A person can have up to ${CERTIFICATE_CEILING} certificates` };
  const certificates: Certificate[] = [];
  const names = new Set<string>();
  for (const item of raw as unknown[]) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return { ok: false, message: "Each certificate must have a name" };
    const { name, expiresOn, ...others } = item as Record<string, unknown>;
    const extra = Object.keys(others)[0];
    if (extra !== undefined) return { ok: false, message: `Unknown field: ${extra.slice(0, 40)}` };
    const words = typeof name === "string" ? name.replace(/[\s\p{Cc}]+/gu, " ").trim() : "";
    if (words === "" || [...words].length > CERTIFICATE_NAME_CEILING) {
      return { ok: false, message: `A certificate's name must be 1 to ${CERTIFICATE_NAME_CEILING} characters` };
    }
    if (names.has(words.toLowerCase())) return { ok: false, message: `${words} is there twice` };
    if (expiresOn !== null && (typeof expiresOn !== "string" || !isCalendarDate(expiresOn) || expiresOn < "2000-01-01" || expiresOn > "2099-12-31")) {
      return { ok: false, message: `The day ${words} runs out must be a real date, or null` };
    }
    names.add(words.toLowerCase());
    certificates.push({ name: words, expiresOn });
  }
  return { ok: true, certificates };
}

export type CertificateState = "fine" | "soon" | "ranOut";

export function certificateState(certificate: Certificate, today: string): CertificateState {
  if (certificate.expiresOn === null) return "fine";
  if (certificate.expiresOn < today) return "ranOut";
  return certificate.expiresOn <= addDays(today, CERTIFICATE_WARN_DAYS) ? "soon" : "fine";
}

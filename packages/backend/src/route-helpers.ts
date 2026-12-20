import type { Request, Response } from "express";

export const ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

// Refuses a body with any key outside the allowed list, so a typo or an attempt to set a field is never ignored
export function unknownKey(body: Record<string, unknown>, allowed: readonly string[]): string | null {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) return key;
  }
  return null;
}

export function readBody(req: Request, res: Response, allowed: readonly string[]): Record<string, unknown> | null {
  const raw: unknown = req.body;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    res.status(400).json({ error: "Request body must be a JSON object" });
    return null;
  }
  const body = raw as Record<string, unknown>;
  const extra = unknownKey(body, allowed);
  if (extra !== null) {
    res.status(400).json({ error: `Unknown field: ${extra}` });
    return null;
  }
  return body;
}

export function readParam(req: Request, name: string): string | undefined {
  const raw = req.params[name];
  return typeof raw === "string" ? raw : undefined;
}

import { AsyncLocalStorage } from "node:async_hooks";
import {
  readXeroCalendars,
  readXeroPayItems,
  readXeroPeople,
  readXeroTimesheets,
  XERO_ID_PATTERN,
  xeroDate,
  type XeroLists,
  type XeroLine,
  type XeroPeriod,
  type XeroTimesheetView,
} from "@eebra/core/xero-timesheets";
import type { XeroSettings } from "./settings";

// Every call to Xero, one at a time, from Xero's published API description (github.com/XeroAPI/Xero-OpenAPI). Nothing here
// retries by itself: a call is asked once, and how it went is told apart so the caller knows whether it is safe to ask again.

export const XERO_LOGIN = "https://login.xero.com/identity/connect/authorize";
const TOKEN_URL = "https://identity.xero.com/connect/token";
const CONNECTIONS_URL = "https://api.xero.com/connections";
const PAYROLL_URL = "https://api.xero.com/payroll.xro/1.0";
// Only these: read names, ids and pay types, and write timesheets. Never payslips, pay runs or changing an employee.
export const XERO_SCOPES = "offline_access payroll.employees.read payroll.settings.read payroll.timesheets";
const TIMEOUT_MS = 6000;
const PAGE_SIZE = 100;
const PAGES_CEILING = 30;

export type XeroTrouble =
  // Too many calls. day: the business's limit for the whole day is used up.
  | { kind: "busy"; seconds: number; day: boolean }
  // The sign in no longer works, or was taken back in Xero
  | { kind: "access" }
  // The sign in works, but this login may not see this business's payroll
  | { kind: "noPayroll" }
  // Xero answered and said no, in its own words
  | { kind: "refused"; words: string }
  // No answer, or one that doesn't say. Whether Xero did it isn't known.
  | { kind: "noAnswer" };

export class XeroError extends Error {
  readonly trouble: XeroTrouble;
  constructor(trouble: XeroTrouble) {
    super(`Xero: ${trouble.kind}`);
    this.name = "XeroError";
    this.trouble = trouble;
  }
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
let ask: Fetch = (url, init) => fetch(url, init);
let loginPage = XERO_LOGIN;
// For tests and the practice copy, so nothing there ever reaches the real Xero
export function useFakeXero(fake: Fetch, fakeLogin = XERO_LOGIN): void {
  ask = fake;
  loginPage = fakeLogin;
}

// One request to Eebra may take 20 seconds, whatever Xero does. Every call inside work gets only the time that is left, and
// one there is no time for isn't made at all. leaveMs: what a call must have, so a token swap is never cut off half way.
const deadline = new AsyncLocalStorage<number>();
export const finishBy = <Result>(until: number, work: () => Promise<Result>): Promise<Result> => deadline.run(until, work);
function timeFor(leaveMs: number): number {
  const left = (deadline.getStore() ?? Infinity) - Date.now();
  if (left < leaveMs) throw new XeroError({ kind: "noAnswer" });
  return Math.min(TIMEOUT_MS, left);
}

function wordsFrom(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  const { Message, ValidationErrors, Timesheets, detail, Detail } = body as Record<string, unknown>;
  const errors = (raw: unknown) => (Array.isArray(raw) ? raw.map((one) => (one as { Message?: unknown } | null)?.Message).filter((one): one is string => typeof one === "string") : []);
  const all = [...errors(ValidationErrors), ...(Array.isArray(Timesheets) ? Timesheets.flatMap((sheet) => errors((sheet as { ValidationErrors?: unknown } | null)?.ValidationErrors)) : [])];
  const words = all.length > 0 ? all.join(". ") : [Message, detail, Detail].find((one) => typeof one === "string");
  return typeof words === "string" ? words.replace(/\p{Cc}+/gu, " ").trim().slice(0, 300) : "";
}

async function call(url: string, init: RequestInit, leaveMs = 1000): Promise<unknown> {
  const timeout = timeFor(leaveMs);
  let reply: Response;
  let text: string;
  try {
    reply = await ask(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeout) });
    text = await reply.text();
  } catch {
    throw new XeroError({ kind: "noAnswer" });
  }
  let body: unknown = null;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    // An answer that isn't JSON says nothing we can trust
    if (reply.ok) throw new XeroError({ kind: "noAnswer" });
  }
  if (reply.ok) return body;
  if (reply.status === 429) {
    const seconds = Number(reply.headers.get("retry-after"));
    const day = (reply.headers.get("x-rate-limit-problem") ?? "").toLowerCase().includes("day");
    // As long as Xero says. Without a time, a minute, which is how long its short limit lasts.
    throw new XeroError({ kind: "busy", seconds: Number.isFinite(seconds) && seconds > 0 ? Math.min(Math.ceil(seconds), 86_400) : 60, day: day || seconds > 3600 });
  }
  if (reply.status === 401) throw new XeroError({ kind: "access" });
  // Told apart from a business that was disconnected by throughTheDoor
  if (reply.status === 403) throw new XeroError({ kind: "noPayroll" });
  if (reply.status >= 400 && reply.status < 500 && reply.status !== 408) throw new XeroError({ kind: "refused", words: wordsFrom(body) });
  throw new XeroError({ kind: "noAnswer" });
}

// ---------------------------------------------------------------- signing in

export interface XeroTokens {
  access: string;
  refresh: string;
  // When the access token stops working, in milliseconds
  accessUntil: number;
}

export function loginAddress(settings: XeroSettings, state: string, challenge: string): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: settings.clientId,
    redirect_uri: settings.returnUrl,
    scope: XERO_SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${loginPage}?${query}`;
}

async function tokensFor(settings: XeroSettings, fields: Record<string, string>): Promise<XeroTokens> {
  const body = (await call(TOKEN_URL, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${settings.clientId}:${settings.clientSecret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams(fields).toString(),
  }, TIMEOUT_MS)) as Record<string, unknown> | null;
  const { access_token: access, refresh_token: refresh, expires_in: seconds } = body ?? {};
  if (typeof access !== "string" || typeof refresh !== "string") throw new XeroError({ kind: "noAnswer" });
  return { access, refresh, accessUntil: Date.now() + (typeof seconds === "number" && seconds > 0 ? seconds : 1800) * 1000 };
}

export const tokensFromCode = (settings: XeroSettings, code: string, verifier: string) =>
  tokensFor(settings, { grant_type: "authorization_code", code, redirect_uri: settings.returnUrl, code_verifier: verifier });
export const tokensFromRefresh = (settings: XeroSettings, refresh: string) => tokensFor(settings, { grant_type: "refresh_token", refresh_token: refresh });

export interface XeroBusiness {
  connectionId: string;
  tenantId: string;
  name: string;
}

export async function readBusinesses(access: string): Promise<XeroBusiness[]> {
  const body = await call(CONNECTIONS_URL, { headers: { authorization: `Bearer ${access}`, accept: "application/json" } });
  if (!Array.isArray(body)) throw new XeroError({ kind: "noAnswer" });
  return (body as Record<string, unknown>[]).flatMap((one) =>
    typeof one?.id === "string" && XERO_ID_PATTERN.test(one.id) && typeof one.tenantId === "string" && XERO_ID_PATTERN.test(one.tenantId) && one.tenantType === "ORGANISATION"
      ? [{ connectionId: one.id, tenantId: one.tenantId, name: typeof one.tenantName === "string" ? one.tenantName.replace(/\p{Cc}+/gu, " ").slice(0, 100) : "Xero business" }]
      : [],
  );
}

export async function endConnection(access: string, connectionId: string): Promise<void> {
  try {
    await call(`${CONNECTIONS_URL}/${connectionId}`, { method: "DELETE", headers: { authorization: `Bearer ${access}`, accept: "application/json" } });
  } catch (caught) {
    // Already gone
    if (caught instanceof XeroError && caught.trouble.kind === "refused") return;
    throw caught;
  }
}

// ---------------------------------------------------------------- payroll

export interface XeroDoor {
  access: string;
  tenantId: string;
}
const doorHeaders = (door: XeroDoor) => ({ authorization: `Bearer ${door.access}`, "xero-tenant-id": door.tenantId, accept: "application/json" });

// Every page of a list. Stops at a short page, or when a page brings nothing new.
async function pages<Item>(door: XeroDoor, path: string, read: (body: Record<string, unknown>) => { raw: number; items: Item[] }, idOf: (item: Item) => string, enough?: (soFar: Item[]) => boolean): Promise<Item[]> {
  const all = new Map<string, Item>();
  for (let page = 1; page <= PAGES_CEILING; page += 1) {
    const body = (await call(`${PAYROLL_URL}${path}${path.includes("?") ? "&" : "?"}page=${page}`, { headers: doorHeaders(door) })) as Record<string, unknown> | null;
    if (body === null) throw new XeroError({ kind: "noAnswer" });
    const { raw, items } = read(body);
    const before = all.size;
    for (const item of items) all.set(idOf(item), item);
    if (raw < PAGE_SIZE || (items.length > 0 && all.size === before) || enough?.([...all.values()])) return [...all.values()];
  }
  // More than this many can't be read safely, and half a list would look like the whole one
  throw new XeroError({ kind: "refused", words: "There is too much in Xero to read" });
}
const rowsOf = (raw: unknown): unknown[] => (Array.isArray(raw) ? raw : []);

// Names, ids and pay types only. Xero's answer about an employee also holds their birthday and address, which are dropped
// as they are read (readXeroPeople) and never saved or logged.
export async function readLists(door: XeroDoor): Promise<XeroLists> {
  const people = await pages(door, "/Employees", (body) => ({ raw: rowsOf(body.Employees).length, items: readXeroPeople(body.Employees) }), (one) => one.id);
  const payItems = await pages(
    door,
    "/PayItems",
    (body) => {
      const rates = (body.PayItems as { EarningsRates?: unknown } | undefined)?.EarningsRates;
      return { raw: rowsOf(rates).length, items: readXeroPayItems(rates) };
    },
    (one) => one.id,
  );
  const calendars = await pages(door, "/PayrollCalendars", (body) => ({ raw: rowsOf(body.PayrollCalendars).length, items: readXeroCalendars(body.PayrollCalendars) }), (one) => one.id);
  return { people, payItems, calendars };
}

// Every timesheet in Xero that touches the period. Newest first, and it stops early only once the answers really are in that
// order, so a Xero that ignores the order is read to the end instead of being trusted.
export async function readTimesheets(door: XeroDoor, period: XeroPeriod): Promise<XeroTimesheetView[]> {
  const all = await pages(
    door,
    "/Timesheets?order=StartDate%20DESC",
    (body) => ({ raw: rowsOf(body.Timesheets).length, items: readXeroTimesheets(body.Timesheets) }),
    (one) => one.id,
    // The pay periods Eebra sends for are a month at most, so anything starting this far back has ended before it
    (soFar) => soFar.every((sheet, index) => index === 0 || soFar[index - 1]!.from >= sheet.from) && soFar[soFar.length - 1]!.from < daysBefore(period.from, 35),
  );
  return all.filter((sheet) => sheet.from <= period.to && sheet.to >= period.from);
}
const daysBefore = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 864e5).toISOString().slice(0, 10);

// One person's draft timesheet. The key is the same each time the same thing is asked, so Xero can tell a repeat.
export async function sendTimesheet(door: XeroDoor, sheet: { employeeId: string; period: XeroPeriod; lines: readonly XeroLine[] }, key: string): Promise<XeroTimesheetView> {
  const body = (await call(`${PAYROLL_URL}/Timesheets`, {
    method: "POST",
    headers: { ...doorHeaders(door), "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify([
      {
        EmployeeID: sheet.employeeId,
        StartDate: xeroDate(sheet.period.from),
        EndDate: xeroDate(sheet.period.to),
        Status: "DRAFT",
        TimesheetLines: sheet.lines.map((line) => ({ EarningsRateID: line.payItemId, NumberOfUnits: line.units })),
      },
    ]),
  })) as Record<string, unknown> | null;
  const words = wordsFrom({ Timesheets: body?.Timesheets });
  if (words !== "") throw new XeroError({ kind: "refused", words });
  const saved = readXeroTimesheets(body?.Timesheets)[0];
  // A yes with no timesheet in it proves nothing, so it is looked for before anything is sent again
  if (!saved) throw new XeroError({ kind: "noAnswer" });
  return saved;
}

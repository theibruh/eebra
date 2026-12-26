import { randomUUID } from "node:crypto";
import { XERO_SCOPES, useFakeXero } from "../../src/xero/xero-client.ts";

// A pretend Xero: sign in, connections, and the few payroll calls Eebra makes, answering in the shapes of Xero's published
// API description. It checks what it is sent the way Xero does, so a wrong date or a second timesheet is caught here.
// Employees carry a birthday, address and tax file number, as the real ones do, so a test can prove none of it is kept.

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PAYROLL = "https://api.xero.com/payroll.xro/1.0";

// How the next matching call goes instead of the usual way
export type Trouble =
  | { how: "busy"; seconds?: number; day?: boolean }
  // Saved, or done, and then the line drops
  | { how: "lostAfter" }
  | { how: "lostBefore" }
  | { how: "serverError" }
  | { how: "denied" }
  | { how: "noPayroll" }
  | { how: "slow"; ms: number };

export interface FakeTimesheet {
  TimesheetID: string;
  EmployeeID: string;
  StartDate: string;
  EndDate: string;
  Status: string;
  TimesheetLines: { EarningsRateID: string; NumberOfUnits: number[] }[];
}
export interface FakeBusiness {
  connectionId: string;
  tenantId: string;
  name: string;
  connected: boolean;
  employees: { id: string; first: string; last: string; calendarId: string; bad?: string }[];
  payItems: { id: string; name: string; type?: string; multiplier?: number }[];
  calendars: { id: string; name: string; type: string; start: string }[];
  timesheets: FakeTimesheet[];
}

const day = (date: string) => `/Date(${Date.parse(`${date}T00:00:00Z`)}+0000)/`;
const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

export class FakeXero {
  businesses: FakeBusiness[] = [];
  // Every call made: "POST /Timesheets"
  calls: string[] = [];
  private troubles: { match: RegExp; after: number; trouble: Trouble }[] = [];
  private codes = new Map<string, { challenge: string | null }>();
  private access = new Set<string>();
  private refresh = new Set<string>();
  private repeats = new Map<string, unknown>();
  expiresIn = 1800;

  install(loginPage?: string): void {
    useFakeXero((url, init) => this.fetch(url, init), loginPage);
  }
  reset(): void {
    this.businesses = [];
    this.calls = [];
    this.troubles = [];
    this.codes.clear();
    this.access.clear();
    this.refresh.clear();
    this.repeats.clear();
    this.expiresIn = 1800;
  }

  addBusiness(name: string, people: readonly string[] = [], calendar: { type: string; start: string } = { type: "WEEKLY", start: "2026-01-05" }): FakeBusiness {
    const calendarId = randomUUID();
    const item = (itemName: string, multiplier: number) => ({ id: randomUUID(), name: itemName, multiplier });
    const business: FakeBusiness = {
      connectionId: randomUUID(),
      tenantId: randomUUID(),
      name,
      connected: true,
      employees: people.map((person) => ({ id: randomUUID(), first: person.split(" ")[0]!, last: person.split(" ").slice(1).join(" "), calendarId })),
      payItems: [item("Ordinary Hours", 1), item("Saturday", 1.25), item("Sunday", 1.5), item("Public holiday", 2.25), item("Overtime 1.5", 1.5), item("Overtime 2.0", 2)],
      calendars: [{ id: calendarId, name: "Weekly", type: calendar.type, start: calendar.start }],
      timesheets: [],
    };
    this.businesses.push(business);
    return business;
  }

  // The matching calls after the first few go wrong once, in the order added
  trouble(match: RegExp, trouble: Trouble, after = 0): void {
    this.troubles.push({ match, after, trouble });
  }
  clearTroubles(): void {
    this.troubles = [];
  }

  // The person signs in at Xero and says yes
  code(challenge: string | null = null): string {
    const code = randomUUID();
    this.codes.set(code, { challenge });
    return code;
  }
  // The person takes the access back inside Xero
  withdraw(): void {
    this.access.clear();
    this.refresh.clear();
  }
  // Every access token stops working, as it does after half an hour
  expire(): void {
    this.access.clear();
  }

  private tokens(): Response {
    const pair = { access_token: `ACCESS-${randomUUID()}`, refresh_token: `REFRESH-${randomUUID()}` };
    this.access.add(pair.access_token);
    this.refresh.add(pair.refresh_token);
    return answer(200, { ...pair, expires_in: this.expiresIn, token_type: "Bearer", scope: XERO_SCOPES });
  }

  async fetch(url: string, init: RequestInit): Promise<Response> {
    const address = new URL(url);
    const method = init.method ?? "GET";
    const name = `${method} ${url.startsWith(PAYROLL) ? address.pathname.slice("/payroll.xro/1.0".length) : address.pathname}`;
    this.calls.push(name);
    const found = this.troubles.find((one) => one.match.test(name) && one.after-- <= 0);
    if (found) {
      this.troubles.splice(this.troubles.indexOf(found), 1);
      const { trouble } = found;
      if (trouble.how === "busy") return answer(429, null, { "retry-after": String(trouble.seconds ?? 30), "x-rate-limit-problem": trouble.day ? "Day" : "Minute" });
      if (trouble.how === "lostBefore") throw new TypeError("fetch failed");
      if (trouble.how === "serverError") return answer(503, { Message: "The service is down" });
      if (trouble.how === "denied") return answer(401, { Detail: "TokenExpired" });
      if (trouble.how === "noPayroll") return answer(403, { Detail: "AuthorizationUnsuccessful" });
      if (trouble.how === "slow") {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, trouble.ms);
          init.signal?.addEventListener("abort", () => (clearTimeout(timer), reject(init.signal!.reason)));
        });
      }
      if (trouble.how === "lostAfter") {
        await this.handle(address, method, init);
        throw new TypeError("fetch failed");
      }
    }
    return this.handle(address, method, init);
  }

  private async handle(address: URL, method: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    if (address.href === "https://identity.xero.com/connect/token") {
      const fields = new URLSearchParams(String(init.body));
      if (!headers.get("authorization")?.startsWith("Basic ")) return answer(401, { error: "invalid_client" });
      if (fields.get("grant_type") === "authorization_code") {
        const code = this.codes.get(fields.get("code") ?? "");
        this.codes.delete(fields.get("code") ?? "");
        if (!code || !fields.get("code_verifier")) return answer(400, { error: "invalid_grant" });
        if (code.challenge !== null) {
          const { createHash } = await import("node:crypto");
          if (createHash("sha256").update(fields.get("code_verifier")!).digest("base64url") !== code.challenge) return answer(400, { error: "invalid_grant" });
        }
        return this.tokens();
      }
      // A refresh token works once
      if (!this.refresh.delete(fields.get("refresh_token") ?? "")) return answer(400, { error: "invalid_grant" });
      return this.tokens();
    }
    if (!this.access.has((headers.get("authorization") ?? "").replace("Bearer ", ""))) return answer(401, { Title: "Unauthorized", Detail: "TokenExpired" });
    if (address.href.startsWith("https://api.xero.com/connections")) {
      if (method === "DELETE") {
        const gone = this.businesses.find((one) => one.connected && address.pathname.endsWith(one.connectionId));
        if (!gone) return answer(404, { Detail: "Not found" });
        gone.connected = false;
        return new Response(null, { status: 204 });
      }
      return answer(200, this.businesses.filter((one) => one.connected).map((one) => ({ id: one.connectionId, tenantId: one.tenantId, tenantType: "ORGANISATION", tenantName: one.name })));
    }
    if (!address.href.startsWith(PAYROLL)) return answer(404, { Message: "Not found" });
    const business = this.businesses.find((one) => one.connected && one.tenantId === headers.get("xero-tenant-id"));
    if (!business) return answer(403, { Detail: "AuthenticationUnsuccessful" });
    const page = Number(address.searchParams.get("page") ?? "1");
    const paged = <Item>(items: Item[]) => items.slice((page - 1) * 100, page * 100);
    const path = address.pathname.slice("/payroll.xro/1.0".length);
    if (method === "GET" && path === "/Employees") {
      return answer(200, {
        Employees: paged(business.employees).map((one) => ({
          EmployeeID: one.id, FirstName: one.first, LastName: one.last, Status: "ACTIVE", PayrollCalendarID: one.calendarId, DateOfBirth: day("1990-02-03"), Email: "private@example.com",
          HomeAddress: { AddressLine1: "1 Secret Street" }, TaxDeclaration: { TaxFileNumber: "123456782" }, BankAccounts: [{ AccountNumber: "99887766" }],
        })),
      });
    }
    if (method === "GET" && path === "/PayItems") {
      const rates = business.payItems.map((one) => ({ EarningsRateID: one.id, Name: one.name, EarningsType: one.type ?? "ORDINARYTIMEEARNINGS", RateType: "MULTIPLE", Multiplier: one.multiplier ?? 1, CurrentRecord: true }));
      return answer(200, { PayItems: { EarningsRates: paged(rates), LeaveTypes: [], DeductionTypes: [] } });
    }
    if (method === "GET" && path === "/PayrollCalendars") return answer(200, { PayrollCalendars: paged(business.calendars).map((one) => ({ PayrollCalendarID: one.id, Name: one.name, CalendarType: one.type, StartDate: day(one.start), PaymentDate: day(one.start) })) });
    if (method === "GET" && path === "/Timesheets") return answer(200, { Timesheets: paged([...business.timesheets].sort((a, b) => (a.StartDate < b.StartDate ? 1 : -1))) });
    if (method === "POST" && path === "/Timesheets") return this.take(business, headers.get("idempotency-key"), JSON.parse(String(init.body)));
    return answer(404, { Message: "Not found" });
  }

  private take(business: FakeBusiness, key: string | null, sheets: Omit<FakeTimesheet, "TimesheetID">[]): Response {
    if (key !== null && key.length > 128) return answer(400, { Message: "The key is too long" });
    if (key !== null && this.repeats.has(key)) return answer(200, this.repeats.get(key));
    const [sheet] = sheets;
    const refuse = (words: string) => answer(400, { Type: "PayrollValidationException", Message: "A validation exception occurred", Timesheets: [{ ValidationErrors: [{ Message: words }] }] });
    const employee = business.employees.find((one) => one.id === sheet?.EmployeeID);
    if (!sheet || sheets.length !== 1 || !employee) return refuse("The employee doesn't exist");
    if (employee.bad) return refuse(employee.bad);
    if (sheet.Status !== "DRAFT") return refuse("Only drafts");
    const millis = (raw: string) => Number(/^\/Date\((\d+)\+0000\)\/$/.exec(raw)?.[1]);
    const days = (millis(sheet.EndDate) - millis(sheet.StartDate)) / 864e5 + 1;
    const calendar = business.calendars.find((one) => one.id === employee.calendarId)!;
    const length = { WEEKLY: 7, FORTNIGHTLY: 14, FOURWEEKLY: 28 }[calendar.type];
    if (!Number.isInteger(days) || (length !== undefined && (days !== length || ((millis(sheet.StartDate) - Date.parse(`${calendar.start}T00:00:00Z`)) / 864e5) % length !== 0))) return refuse("The dates don't match the pay period");
    if (business.timesheets.some((one) => one.EmployeeID === sheet.EmployeeID && one.StartDate === sheet.StartDate)) return refuse("The employee already has a timesheet for this period");
    if (!sheet.TimesheetLines.every((line) => ID.test(line.EarningsRateID) && business.payItems.some((item) => item.id === line.EarningsRateID) && line.NumberOfUnits.length === days)) return refuse("The number of units doesn't match the period");
    const saved: FakeTimesheet = { ...sheet, TimesheetID: randomUUID() };
    business.timesheets.push(saved);
    const body = { Timesheets: [saved] };
    if (key !== null) this.repeats.set(key, body);
    return answer(200, body);
  }

  hoursOf(business: FakeBusiness, employeeId: string): number {
    return business.timesheets.filter((one) => one.EmployeeID === employeeId).reduce((sum, sheet) => sum + sheet.TimesheetLines.reduce((all, line) => all + line.NumberOfUnits.reduce((a, b) => a + b, 0), 0), 0);
  }
}

import { NOTICE_VERSION, TERMS_VERSION } from "@eebra/core/legal-versions";
import { addDaysTo } from "./harness.ts";
import type { World } from "./world.ts";

// A valid but unused request id, for the routes that name a request
const SPARE_XERO_ID = "3f2b8c1e-0000-4000-8000-000000000001";
const SPARE_REQUEST_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
// A full week of availability for the routes that send one
const WEEK_DAYS = Object.fromEntries(["1", "2", "3", "4", "5", "6", "7"].map((day) => [day, { from: "09:00", to: "17:00" }]));

// Every route of the API with a request that is valid enough to get past the sign in checks
export interface Route {
  label: string;
  method: string;
  path: string;
  body?: unknown;
  // What kind of route it is, which decides who may use it
  kind: "storeScoped" | "ownerOnly" | "team" | "me" | "my" | "self" | "kiosk";
  // The store the path belongs to, for store scoped routes
  store?: "A1" | "A2";
}

export function allRoutes(w: World): Route[] {
  const ids = { staff: w.staffA1, template: w.templateA1, week: w.weekStart, date: w.weekDate };
  const a1 = `/stores/${w.storeA1}`;
  const rosters = `${a1}/rosters/${ids.week}`;
  const shift = `${rosters}/shifts/${ids.date}/${ids.staff}`;
  const today = new Date().toISOString().slice(0, 10);
  const later = addDaysTo(today, 40);
  const store = (label: string, method: string, path: string, body?: unknown): Route => ({
    label,
    method,
    path,
    body,
    kind: "storeScoped",
    store: "A1",
  });
  return [
    { label: "GET /me", method: "GET", path: "/me", kind: "me" },
    // Open to every role, and changes only the caller's own login record (its own tests cover it)
    { label: "POST /me/seen-tips", method: "POST", path: "/me/seen-tips", body: { tipId: "rosterFill" }, kind: "self" },
    { label: "PATCH /me/settings", method: "PATCH", path: "/me/settings", body: { showTips: true }, kind: "self" },
    // Owner only, but they change the caller's own business, so account.test.ts tries the other roles and businesses
    { label: "POST /me/agreement", method: "POST", path: "/me/agreement", body: { version: TERMS_VERSION }, kind: "self" },
    { label: "POST /me/notice-seen", method: "POST", path: "/me/notice-seen", body: { version: NOTICE_VERSION }, kind: "self" },
    { label: "POST /account/close", method: "POST", path: "/account/close", body: { confirmEmail: w.a.owner.email, hasRecords: true }, kind: "self" },
    { label: "POST /account/reopen", method: "POST", path: "/account/reopen", body: {}, kind: "self" },
    // Owner only, but they change the caller's own business, so billing.test.ts tries the other roles and businesses
    { label: "GET /billing", method: "GET", path: "/billing", kind: "self" },
    { label: "POST /billing/card", method: "POST", path: "/billing/card", body: { abn: "51 824 753 556" }, kind: "self" },
    { label: "POST /billing/card/done", method: "POST", path: "/billing/card/done", body: { sessionId: "cs_test_1" }, kind: "self" },
    { label: "POST /billing/plan", method: "POST", path: "/billing/plan", body: { plan: "monthly", cents: 11800 }, kind: "self" },
    { label: "POST /billing/stop", method: "POST", path: "/billing/stop", body: {}, kind: "self" },
    { label: "POST /billing/keep", method: "POST", path: "/billing/keep", body: {}, kind: "self" },
    { label: "POST /billing/pay", method: "POST", path: "/billing/pay", body: {}, kind: "self" },
    { label: "POST /billing/refresh", method: "POST", path: "/billing/refresh", body: {}, kind: "self" },
    { label: "POST /billing/portal", method: "POST", path: "/billing/portal", body: { only: "card" }, kind: "self" },
    // Like a tablet, Stripe proves itself its own way, so every person's token is refused (billing.test.ts signs real ones)
    { label: "POST /stripe/messages", method: "POST", path: "/stripe/messages", body: { type: "invoice.paid", data: { object: { customer: "cus_1" } } }, kind: "kiosk" },
    { label: "GET /attention", method: "GET", path: `/attention?today=${today}`, kind: "team" },
    // Owners and managers only; each store's notes are filtered to the caller's stores (inbox.test.ts covers it)
    { label: "GET /inbox", method: "GET", path: "/inbox", kind: "team" },
    {
      label: "POST /inbox/read",
      method: "POST",
      path: "/inbox/read",
      body: { notes: [{ storeId: w.storeA1, createdAt: "2026-12-24T00:00:00.000Z", noteId: SPARE_REQUEST_ID }] },
      kind: "team",
    },
    { label: "GET /stores", method: "GET", path: "/stores", kind: "team" },
    { label: "POST /stores", method: "POST", path: "/stores", body: { name: "New", awardCode: null }, kind: "ownerOnly" },
    { label: "PATCH /stores/:id", method: "PATCH", path: a1, body: { name: "Hacked" }, kind: "ownerOnly" },
    // Records outside the caller's stores are filtered out, not refused (activity.test.ts covers it)
    { label: "GET /activity", method: "GET", path: "/activity", kind: "team" },
    // Removing, restoring and deleting for good (removed-stores.test.ts covers what they do)
    // The owner's download, on removed stores too (records.test.ts covers what it holds)
    { label: "GET /stores/:id/records", method: "GET", path: `${a1}/records`, kind: "ownerOnly" },
    { label: "GET /stores/:id/records/days", method: "GET", path: `${a1}/records/days?from=${ids.week}&to=${ids.week}`, kind: "ownerOnly" },
    { label: "GET /stores/:id/records/earlier-requests", method: "GET", path: `${a1}/records/earlier-requests?from=${ids.week}`, kind: "ownerOnly" },
    { label: "GET /stores/removed", method: "GET", path: "/stores/removed", kind: "ownerOnly" },
    { label: "POST /stores/:id/remove", method: "POST", path: `${a1}/remove`, body: {}, kind: "ownerOnly" },
    { label: "POST /stores/:id/restore", method: "POST", path: `${a1}/restore`, body: {}, kind: "ownerOnly" },
    { label: "POST /stores/:id/delete", method: "POST", path: `${a1}/delete`, body: { confirmName: "A one" }, kind: "ownerOnly" },
    { label: "GET /managers", method: "GET", path: "/managers", kind: "ownerOnly" },
    { label: "POST /managers", method: "POST", path: "/managers", body: { email: "new@example.com", storeIds: [w.storeA1] }, kind: "ownerOnly" },
    { label: "PATCH /managers/:id", method: "PATCH", path: `/managers/${w.managerA1.userId}`, body: { storeIds: [w.storeA1, w.storeA2] }, kind: "ownerOnly" },
    { label: "POST /managers/:id/make-staff", method: "POST", path: `/managers/${w.managerA1.userId}/make-staff`, body: {}, kind: "ownerOnly" },
    { label: "POST /managers/:id/invite", method: "POST", path: `/managers/${w.managerA1.userId}/invite`, kind: "ownerOnly" },
    { label: "DELETE /managers/:id", method: "DELETE", path: `/managers/${w.managerA1.userId}`, kind: "ownerOnly" },
    store("GET staff", "GET", `${a1}/staff`),
    store("POST staff", "POST", `${a1}/staff`, { fullName: "Eve", dateOfBirth: "1990-01-01", employmentType: "casual" }),
    store("PATCH staff", "PATCH", `${a1}/staff/${ids.staff}`, { fullName: "Hacked" }),
    store("DELETE staff", "DELETE", `${a1}/staff/${w.staffA1Other}`),
    store("POST staff access", "POST", `${a1}/staff/${w.staffA1Other}/access`, { email: "invitee@example.com" }),
    store("DELETE staff access", "DELETE", `${a1}/staff/${ids.staff}/access`),
    store("GET templates", "GET", `${a1}/shift-templates`),
    store("POST template", "POST", `${a1}/shift-templates`, { name: "Late", startTime: "10:00", endTime: "18:00" }),
    store("PATCH template", "PATCH", `${a1}/shift-templates/${ids.template}`, { name: "Hacked" }),
    store("DELETE template", "DELETE", `${a1}/shift-templates/${ids.template}`),
    store("GET roster week", "GET", rosters),
    store("PUT shift", "PUT", shift, { templateId: ids.template }),
    store("PATCH shift", "PATCH", shift, { updatedAt: "x", extraHoursAgreed: true }),
    store("PATCH shift details", "PATCH", `${shift}/details`, { updatedAt: "2026-01-01T00:00:00.000Z", staffNote: "Bring the keys", areaId: null }),
    store("DELETE shift", "DELETE", shift),
    store("POST fill", "POST", `${rosters}/fill`, { today }),
    store("POST publish", "POST", `${rosters}/publish`, { updatedAt: null }),
    store("GET history", "GET", `${rosters}/history`),
    store("POST lock", "POST", `${rosters}/lock`, { today }),
    store("POST unlock", "POST", `${rosters}/unlock`, {}),
    store("GET requests", "GET", `${a1}/requests?today=${today}`),
    store("POST request", "POST", `${a1}/requests`, { staffId: ids.staff, kind: "unavailable", startDate: later, endDate: later, today }),
    store("POST request decision", "POST", `${a1}/requests/${today}/${SPARE_REQUEST_ID}/decision`, { action: "reject" }),
    store("GET open shifts", "GET", `${a1}/open-shifts`),
    store("POST open shift", "POST", `${a1}/open-shifts`, { date: addDaysTo(today, 7), times: { startTime: "09:00", endTime: "13:00", breaks: [] } }),
    store("POST open shift close", "POST", `${a1}/open-shifts/${later}/${SPARE_REQUEST_ID}/close`, { version: 1 }),
    store("POST open shift approve", "POST", `${a1}/open-shifts/${later}/${SPARE_REQUEST_ID}/approve`, { staffId: ids.staff, version: 1 }),
    store("GET kiosks", "GET", `${a1}/kiosks`),
    store("POST kiosk", "POST", `${a1}/kiosks`, { label: "Front counter" }),
    store("POST kiosk revoke", "POST", `${a1}/kiosks/${SPARE_REQUEST_ID}/revoke`, {}),
    store("POST clock decision", "POST", `${a1}/times/${today}/${ids.staff}/${SPARE_REQUEST_ID}/decision`, { kind: "unrostered", choice: "approve" }),
    store("POST clock correction", "POST", `${a1}/times/${today}/${ids.staff}/${SPARE_REQUEST_ID}/corrections`, { version: 1, reason: "Forgot", notWorked: true }),
    store("POST missing clock times", "POST", `${a1}/times`, { staffId: ids.staff, reason: "Forgot", startDate: ids.week, startTime: "00:00", finishDate: ids.week, finishTime: "00:01", breaks: [] }),
    store("GET clock times week", "GET", `${a1}/times?weekStart=${ids.week}`),
    store("GET wage cost report", "GET", `${a1}/reports/costs?from=${ids.week}&weeks=6`),
    store("GET payroll match", "GET", `${a1}/payroll-match`),
    store("PUT payroll match", "PUT", `${a1}/payroll-match`, { match: { payItems: { "Saturday|125": "Saturday" }, people: {} }, expectUpdatedAt: null }),
    // Matching and sending are for the owner and managers they let (xero.test.ts); connecting is the owner's
    store("GET xero", "GET", `${a1}/xero`),
    store("PUT xero match", "PUT", `${a1}/xero/match`, { match: { payItems: {}, people: {} }, expectUpdatedAt: null }),
    store("POST xero lists", "POST", `${a1}/xero/lists`, {}),
    store("GET xero period", "GET", `${a1}/xero/period?calendarId=${SPARE_XERO_ID}&date=${ids.week}`),
    store("POST xero send", "POST", `${a1}/xero/send`, { calendarId: SPARE_XERO_ID, date: ids.week, seen: "x", tryAgainBefore: null }),
    store("POST xero check", "POST", `${a1}/xero/check`, { calendarId: SPARE_XERO_ID, date: ids.week }),
    { label: "POST xero connect", method: "POST", path: `${a1}/xero/connect`, body: {}, kind: "ownerOnly" },
    { label: "POST xero finish", method: "POST", path: `${a1}/xero/finish`, body: { code: "x", state: "x" }, kind: "ownerOnly" },
    { label: "POST xero choose", method: "POST", path: `${a1}/xero/choose`, body: { tenantId: SPARE_XERO_ID }, kind: "ownerOnly" },
    { label: "POST xero disconnect", method: "POST", path: `${a1}/xero/disconnect`, body: {}, kind: "ownerOnly" },
    { label: "PATCH xero settings", method: "PATCH", path: `${a1}/xero/settings`, body: { managersMaySend: true }, kind: "ownerOnly" },
    store("GET pins", "GET", `${a1}/pins`),
    store("PUT pin", "PUT", `${a1}/pins/${ids.staff}`, { pin: "4821" }),
    store("DELETE pin", "DELETE", `${a1}/pins/${ids.staff}`),
    // A kiosk tablet uses its own key, never a person's sign in, so every token sweep must be refused (kiosk.test.ts covers the key)
    { label: "GET /kiosk/me", method: "GET", path: "/kiosk/me", kind: "kiosk" },
    { label: "POST /kiosk/check-pin", method: "POST", path: "/kiosk/check-pin", body: { staffId: ids.staff, pin: "4821" }, kind: "kiosk" },
    { label: "POST /kiosk/status", method: "POST", path: "/kiosk/status", body: { staffId: ids.staff, pin: "4821" }, kind: "kiosk" },
    { label: "POST /kiosk/clock", method: "POST", path: "/kiosk/clock", body: { staffId: ids.staff, pin: "4821", action: "clockIn" }, kind: "kiosk" },
    { label: "POST /kiosk/held", method: "POST", path: "/kiosk/held", body: { tapId: "3f2b8c1e-0000-4000-8000-000000000001", staffId: ids.staff, action: "clockIn", at: "2026-12-01T00:00:00.000Z", sealed: `${"A".repeat(342)}==` }, kind: "kiosk" },
    store("GET availability", "GET", `${a1}/availability?today=${today}`),
    store("POST availability", "POST", `${a1}/availability`, { staffId: ids.staff, days: WEEK_DAYS, effectiveFrom: later, today }),
    store("POST availability decision", "POST", `${a1}/availability/${ids.staff}/${later}/${SPARE_REQUEST_ID}/decision`, { action: "reject" }),
    { label: "GET /my/requests", method: "GET", path: "/my/requests", kind: "my" },
    { label: "POST /my/requests", method: "POST", path: "/my/requests", body: { storeId: w.storeA1, kind: "unavailable", startDate: later, endDate: later, today }, kind: "my" },
    { label: "POST /my/requests cancel", method: "POST", path: `/my/requests/${w.storeA1}/${today}/${SPARE_REQUEST_ID}/cancel`, body: { today }, kind: "my" },
    { label: "GET /my/availability", method: "GET", path: "/my/availability", kind: "my" },
    { label: "POST /my/availability", method: "POST", path: "/my/availability", body: { storeId: w.storeA1, days: WEEK_DAYS, effectiveFrom: later, today }, kind: "my" },
    { label: "GET /my/roster", method: "GET", path: `/my/roster?today=${today}`, kind: "my" },
    { label: "GET /my/open-shifts", method: "GET", path: "/my/open-shifts", kind: "my" },
    { label: "GET /my/open-shifts/people", method: "GET", path: `/my/open-shifts/people?storeId=${w.storeA1}&date=${later}`, kind: "my" },
    { label: "POST /my/open-shifts", method: "POST", path: "/my/open-shifts", body: { storeId: w.storeA1, date: later, toStaffId: null }, kind: "my" },
    { label: "POST /my/open-shifts/withdraw", method: "POST", path: "/my/open-shifts/withdraw", body: { storeId: w.storeA1, date: later }, kind: "my" },
    { label: "POST /my/open-shifts/answers", method: "POST", path: "/my/open-shifts/answers", body: { storeId: w.storeA1, date: later, offerId: SPARE_REQUEST_ID, answer: "ask" }, kind: "my" },
    { label: "GET /my/notices", method: "GET", path: `/my/notices?today=${today}`, kind: "my" },
    // Changes only the caller's own login record
    { label: "POST /my/notices/seen", method: "POST", path: "/my/notices/seen", body: { upTo: "2026-12-24T00:00:00.000Z" }, kind: "self" },
    { label: "GET /my/pins", method: "GET", path: "/my/pins", kind: "my" },
    { label: "PUT /my/pins", method: "PUT", path: `/my/pins/${w.storeA1}`, body: { pin: "4821" }, kind: "my" },
    { label: "GET /my/times", method: "GET", path: `/my/times?today=${today}`, kind: "my" },
    {
      label: "POST /my/roster/agreements",
      method: "POST",
      path: "/my/roster/agreements",
      body: { storeId: w.storeA1, weekStart: ids.week, publishAt: "2026-12-20T04:04:00.000Z", date: ids.date, today },
      kind: "my",
    },
    { label: "POST /my/availability cancel", method: "POST", path: `/my/availability/${w.storeA1}/${later}/${SPARE_REQUEST_ID}/cancel`, body: { today }, kind: "my" },
  ];
}


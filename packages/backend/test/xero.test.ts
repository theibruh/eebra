import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { utcFromLocal } from "@eebra/core/kiosk";
import { addDaysTo, call, dynamo, mondayOf, resetWorld, seedManager, seedOrg, seedStaff, seedStaffLogin, seedStore, startServer, stopServer, takeErrors, today, xero, type Login, type Org, type Reply } from "./harness.ts";
import type { FakeBusiness } from "./fakes/xero.ts";

// Sending worked hours to Xero, against a pretend Xero that can be slow, busy, lose an answer or say no.

const ZONE = "Australia/Sydney";
const FROM = addDaysTo(mondayOf(today()), -14);

describe("Xero", () => {
  let org: Org;
  let storeId: string;
  let manager: Login;
  let business: FakeBusiness;
  let counter = 0;

  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    counter = 0;
    org = seedOrg();
    storeId = shop(org, "Corner");
    manager = seedManager(org, [storeId], "m");
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const shop = (of: Org, name: string) => seedStore(of, { name, awardCode: "MA000004", jurisdiction: "NSW" });
  const base = (id = storeId) => `/stores/${id}/xero`;
  const get = (path: string, token = org.owner.token, id = storeId) => call("GET", `${base(id)}${path}`, { token });
  const post = (path: string, body: unknown = {}, token = org.owner.token, id = storeId) => call("POST", `${base(id)}${path}`, { token, body });
  const ok = (reply: Reply, status = 200) => (assert.equal(reply.status, status, reply.text), reply.body);
  const history = () => dynamo.all().filter((item) => String(item.SK).startsWith("ACTIVITY#"));
  const sends = () => dynamo.all().filter((item) => String(item.SK).startsWith("SEND#"));
  const posts = () => xero.calls.filter((one) => one === "POST /Timesheets").length;

  function worker(name: string, store = storeId): string {
    return seedStaff(org, store, { fullName: name, employmentType: "casual", classification: { awardCode: "MA000004", levelId: "L1" } });
  }
  // Four hours on the Tuesday, agreed to
  function worked(staffId: string, extra: Record<string, unknown> = {}, store = storeId, date = addDaysTo(FROM, 1), to = "13:00"): string {
    counter += 1;
    const timeId = `01J0000000000000000000${String(counter).padStart(4, "0")}`;
    const at = (time: string) => new Date(utcFromLocal(ZONE, date, time)).toISOString();
    dynamo.put({
      PK: `STORE#${store}`, SK: `TIME#${date}#${staffId}#${timeId}`, orgId: org.orgId, storeId: store, staffId, timeId, date, fullName: "Someone", timeZone: ZONE, inAt: at("09:00"), breaks: [], outAt: at(to),
      status: "closed", punches: [], rostered: { date, startTime: "09:00", endTime: to, unpaidBreakMinutes: 0, templateName: "Open", startAt: at("09:00"), endAt: at(to) },
      earlyStartMinutes: 0, lateFinishMinutes: 0, needsDecision: [], version: 1, createdAt: at("09:00"), updatedAt: at("09:00"), ...extra,
    });
    return timeId;
  }

  async function connect(id = storeId, token = org.owner.token): Promise<Reply> {
    const { url } = ok(await post("/connect", {}, token, id));
    const query = new URL(url).searchParams;
    return post("/finish", { code: xero.code(query.get("code_challenge")), state: query.get("state") }, token, id);
  }

  // A connected store with people matched by name and every pay type on the first pay item
  async function ready(names: readonly string[]): Promise<{ staff: string[]; calendarId: string; seen: string }> {
    business = xero.addBusiness("Corner Pty Ltd", names);
    const staff = names.map((name) => worker(name));
    for (const staffId of staff) worked(staffId);
    ok(await connect());
    ok(await post("/lists"));
    const calendarId = business.calendars[0]!.id;
    const first = await period(calendarId);
    await match(first.payTypes.map((one: { key: string }) => one.key), staff);
    const state = await period(calendarId);
    assert.deepEqual(state.blocks, []);
    return { staff, calendarId, seen: state.seen };
  }
  const period = async (calendarId: string, token = org.owner.token) => ok(await get(`/period?calendarId=${calendarId}&date=${FROM}`, token));
  async function match(keys: readonly string[], staff: readonly string[]) {
    const { matchUpdatedAt } = ok(await get(""));
    const people = Object.fromEntries(staff.map((staffId, index) => [staffId, business.employees[index]!.id]));
    ok(await call("PUT", `${base()}/match`, { token: org.owner.token, body: { match: { payItems: Object.fromEntries(keys.map((key) => [key, business.payItems[0]!.id])), people }, expectUpdatedAt: matchUpdatedAt } }));
  }
  const send = (calendarId: string, seen: string, tryAgainBefore: string | null = null, token = org.owner.token) => post("/send", { calendarId, date: FROM, seen, tryAgainBefore }, token);
  const statesOf = (body: { people: { state: string }[] }) => body.people.map((one) => one.state).sort();

  // ---------------------------------------------------------------- switched off, and who may

  it("shows nothing of itself until its keys are set", async () => {
    const key = process.env.XERO_CLIENT_SECRET;
    delete process.env.XERO_CLIENT_SECRET;
    try {
      assert.deepEqual(ok(await get("")), { available: false });
      for (const path of ["/connect", "/lists", "/disconnect"]) assert.equal((await post(path)).status, 404);
    } finally {
      process.env.XERO_CLIENT_SECRET = key;
    }
  });

  it("only the owner connects, and a manager sends only when the owner lets them", async () => {
    const { calendarId, seen } = await ready(["Alex Alpha"]);
    const view = ok(await get("", manager.token));
    assert.equal(view.maySend, false);
    assert.equal(view.lists, null);
    assert.equal(view.connectedByEmail, null);
    for (const path of ["/connect", "/disconnect"]) assert.equal((await post(path, {}, manager.token)).status, 403);
    assert.equal((await send(calendarId, seen, null, manager.token)).status, 403);
    assert.equal((await get(`/period?calendarId=${calendarId}&date=${FROM}`, manager.token)).status, 403);
    ok(await call("PATCH", `${base()}/settings`, { token: org.owner.token, body: { managersMaySend: true } }));
    const sent = ok(await send(calendarId, seen, null, manager.token));
    assert.deepEqual(statesOf(sent), ["sent"]);
    assert.equal(sent.people[0].byEmail, null);
  });

  it("nobody sends while any hours still wait for a decision, a manager's own ones included", async () => {
    const { calendarId } = await ready(["Mia Manager"]);
    const mia = seedManager(org, [storeId], "mia");
    const staffId = dynamo.all().find((item) => item.fullName === "Mia Manager")!.staffId as string;
    dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${mia.userId}`)!, staffLinks: [{ storeId, staffId }] });
    ok(await call("PATCH", `${base()}/settings`, { token: org.owner.token, body: { managersMaySend: true } }));
    worked(staffId, { needsDecision: ["unrostered"], rostered: null }, storeId, addDaysTo(FROM, 3));
    const state = await period(calendarId, mia.token);
    assert.ok(state.blocks.some((block: { kind: string }) => block.kind === "waiting"));
    assert.equal((await send(calendarId, state.seen, null, mia.token)).status, 409);
    assert.equal(posts(), 0);
  });

  // ---------------------------------------------------------------- connecting

  it("keeps the sign in locked: no token is readable in the table, in an answer or in the history", async () => {
    await ready(["Alex Alpha"]);
    const everything = JSON.stringify(dynamo.all()) + JSON.stringify(ok(await get("")));
    assert.ok(!/ACCESS-|REFRESH-/.test(everything));
    for (const secret of ["123456782", "99887766", "Secret Street", "private@example.com", "1990-02-03", "633916800000"]) assert.ok(!everything.includes(secret), secret);
  });

  it("a way back from Xero works once, for the person and the store that started it", async () => {
    xero.addBusiness("Corner Pty Ltd");
    const { url } = ok(await post("/connect"));
    const query = new URL(url).searchParams;
    assert.equal(query.get("code_challenge_method"), "S256");
    const body = { code: xero.code(query.get("code_challenge")), state: query.get("state") };
    const other = shop(org, "Mall");
    assert.equal((await post("/finish", body, org.owner.token, other)).status, 409);
    assert.equal((await post("/finish", { ...body, state: "made up" })).status, 409);
    const stranger = seedOrg("z");
    assert.equal((await post("/finish", body, stranger.owner.token)).status, 404);
    ok(await post("/finish", body));
    assert.equal((await post("/finish", body)).status, 409);
  });

  it("asks which business when there are several, and lets go of the ones not picked", async () => {
    const one = xero.addBusiness("One Pty Ltd");
    const two = xero.addBusiness("Two Pty Ltd");
    const choosing = ok(await connect());
    assert.equal(choosing.status, "choosing");
    assert.deepEqual(choosing.choices, [{ tenantId: one.tenantId, name: "One Pty Ltd" }, { tenantId: two.tenantId, name: "Two Pty Ltd" }]);
    assert.equal((await post("/choose", { tenantId: "3f2b8c1e-0000-4000-8000-000000000009" })).status, 400);
    assert.equal(ok(await post("/choose", { tenantId: two.tenantId })).businessName, "Two Pty Ltd");
    assert.equal(one.connected, false);
    assert.equal(two.connected, true);
  });

  it("refuses a sixth business, and makes room again when one leaves", async () => {
    const stores: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const id = index === 0 ? storeId : shop(org, `Shop ${index}`);
      stores.push(id);
      const fresh = xero.addBusiness(`Business ${index}`);
      const choosing = ok(await connect(id));
      if (choosing.status === "choosing") ok(await post("/choose", { tenantId: fresh.tenantId }, org.owner.token, id));
    }
    const sixth = shop(org, "Sixth");
    assert.equal(ok(await get("", org.owner.token, sixth)).hasRoom, false);
    assert.equal((await post("/connect", {}, org.owner.token, sixth)).status, 409);
    ok(await post("/disconnect", {}, org.owner.token, stores[2]));
    assert.equal(xero.businesses[2]!.connected, false);
    assert.equal(ok(await get("", org.owner.token, sixth)).hasRoom, true);
  });

  it("two stores of one business count once, and one leaving doesn't cut off the other", async () => {
    business = xero.addBusiness("Shared Pty Ltd");
    const second = shop(org, "Mall");
    ok(await connect());
    ok(await connect(second));
    ok(await post("/disconnect"));
    assert.equal(business.connected, true);
    ok(await post("/lists", {}, org.owner.token, second));
    ok(await post("/disconnect", {}, org.owner.token, second));
    assert.equal(business.connected, false);
    assert.equal(ok(await post("/disconnect", {}, org.owner.token, second)).status, "none");
  });

  it("removing a store ends its connection", async () => {
    await ready(["Alex Alpha"]);
    const removed = await call("POST", `/stores/${storeId}/remove`, { token: org.owner.token, body: {} });
    ok(removed);
    assert.equal(business.connected, false);
    assert.equal(dynamo.get(`STORE#${storeId}`, "XERO#CONNECTION"), undefined);
  });

  it("another business's owner sees and sends nothing here", async () => {
    const { calendarId, seen } = await ready(["Alex Alpha"]);
    const stranger = seedOrg("z");
    assert.equal((await get("", stranger.owner.token)).status, 404);
    assert.equal((await send(calendarId, seen, null, stranger.owner.token)).status, 404);
    assert.equal(posts(), 0);
  });

  // ---------------------------------------------------------------- sending

  it("sends each person's hours as one draft for the pay period, once", async () => {
    const { staff, calendarId, seen } = await ready(["Alex Alpha", "Bo Beta"]);
    const sent = ok(await send(calendarId, seen));
    assert.deepEqual(statesOf(sent), ["sent", "sent"]);
    assert.equal(sent.waiting, 0);
    assert.equal(xero.hoursOf(business, business.employees[0]!.id), 4);
    assert.deepEqual(business.timesheets[0]!.TimesheetLines[0]!.NumberOfUnits, [0, 4, 0, 0, 0, 0, 0]);
    assert.equal(business.timesheets[0]!.Status, "DRAFT");
    ok(await send(calendarId, seen));
    ok(await send(calendarId, seen, new Date(Date.now() + 60_000).toISOString()));
    assert.equal(business.timesheets.length, 2);
    assert.equal(posts(), 2);
    assert.equal(sent.people.find((one: { staffId: string }) => one.staffId === staff[0]).xeroHours, 4);
    assert.equal(history().filter((item) => item.action === "xero.send").length, 1);
  });

  it("one bad person among 14 doesn't hold up the rest, and Xero's reason is shown", async () => {
    const names = Array.from({ length: 14 }, (_, index) => `Person ${String.fromCharCode(65 + index)}`);
    const { calendarId, seen } = await ready(names);
    business.employees[4]!.bad = "The employee has no pay template";
    let last = ok(await send(calendarId, seen));
    assert.equal(last.waiting, 6);
    last = ok(await send(calendarId, seen));
    assert.equal(last.waiting, 0);
    assert.equal(statesOf(last).filter((state) => state === "sent").length, 13);
    const failed = last.people.find((one: { state: string }) => one.state === "failed");
    assert.equal(failed.reason, "The employee has no pay template");
    // Asking again without pressing try again leaves them alone
    ok(await send(calendarId, seen));
    assert.equal(posts(), 14);
    delete business.employees[4]!.bad;
    const fixed = ok(await send(calendarId, seen, last.serverTime));
    assert.equal(statesOf(fixed).filter((state) => state === "sent").length, 14);
    assert.equal(business.timesheets.length, 14);
    assert.ok(history().some((item) => item.action === "xero.failed"));
  });

  it("a lost answer is looked up in Xero before anything is sent again", async () => {
    const { calendarId, seen } = await ready(["Alex Alpha", "Bo Beta"]);
    xero.trouble(/^POST \/Timesheets/, { how: "lostAfter" });
    xero.trouble(/^POST \/Timesheets/, { how: "lostBefore" });
    // Stops at the first lost answer, in case Xero is down
    assert.deepEqual(statesOf(ok(await send(calendarId, seen))), ["unsure", "waiting"]);
    const first = ok(await send(calendarId, seen));
    assert.deepEqual(statesOf(first), ["unsure", "unsure"]);
    assert.equal(business.timesheets.length, 1);
    const again = ok(await send(calendarId, seen, first.serverTime));
    assert.deepEqual(statesOf(again), ["sent", "sent"]);
    assert.equal(business.timesheets.length, 2);
    // Only the one that never arrived went again
    assert.equal(posts(), 3);
  });

  it("an answer that takes too long is not sure, never sent twice", async () => {
    const { calendarId, seen } = await ready(["Alex Alpha"]);
    xero.trouble(/^POST \/Timesheets/, { how: "slow", ms: 8000 });
    const first = ok(await send(calendarId, seen));
    assert.deepEqual(statesOf(first), ["unsure"]);
    const checked = ok(await post("/check", { calendarId, date: FROM }));
    assert.deepEqual(statesOf(checked), ["unsure"]);
    const again = ok(await send(calendarId, seen, checked.serverTime));
    assert.deepEqual(statesOf(again), ["sent"]);
    assert.equal(business.timesheets.length, 1);
  });

  it("stops at too many requests, waits as long as Xero says, and carries on", async () => {
    const { calendarId, seen } = await ready(["Alex Alpha", "Bo Beta", "Cy Gamma"]);
    xero.trouble(/^POST \/Timesheets/, { how: "busy", seconds: 45 }, 1);
    const first = ok(await send(calendarId, seen));
    assert.equal(first.trouble, "busy");
    assert.equal(first.busySeconds, 45);
    assert.equal(first.waiting, 2);
    assert.deepEqual(statesOf(first), ["sent", "waiting", "waiting"]);
    const calls = xero.calls.length;
    // Nobody in the store asks Xero anything until then
    assert.equal(ok(await send(calendarId, seen)).trouble, "busy");
    assert.equal((await post("/check", { calendarId, date: FROM })).body.xero, "busy");
    assert.equal(xero.calls.length, calls);
    const connection = dynamo.get(`STORE#${storeId}`, "XERO#CONNECTION")!;
    dynamo.put({ ...connection, busyUntil: Date.now() - 1 });
    assert.deepEqual(statesOf(ok(await send(calendarId, seen))), ["sent", "sent", "sent"]);
    assert.equal(business.timesheets.length, 3);
  });

  it("says so when the day's limit is used up", async () => {
    const { calendarId, seen } = await ready(["Alex Alpha"]);
    xero.trouble(/^POST \/Timesheets/, { how: "busy", seconds: 7200, day: true });
    const reply = ok(await send(calendarId, seen));
    assert.equal(reply.busyDay, true);
    assert.deepEqual(statesOf(reply), ["waiting"]);
  });

  it("a run out token is swapped by itself", async () => {
    const { calendarId, seen } = await ready(["Alex Alpha"]);
    xero.expire();
    assert.deepEqual(statesOf(ok(await send(calendarId, seen))), ["sent"]);
  });

  it("access taken back half way stops, keeps what was sent, and asks to connect again", async () => {
    const { calendarId, seen } = await ready(["Alex Alpha", "Bo Beta", "Cy Gamma"]);
    const real = xero.fetch.bind(xero);
    let count = 0;
    xero.fetch = async (url, init) => {
      if (init.method === "POST" && url.endsWith("/Timesheets") && ++count === 2) xero.withdraw();
      return real(url, init);
    };
    try {
      const reply = ok(await send(calendarId, seen));
      assert.equal(reply.trouble, "access");
      assert.deepEqual(statesOf(reply), ["sent", "waiting", "waiting"]);
    } finally {
      xero.fetch = real;
    }
    assert.equal(ok(await get("")).status, "reconnect");
    assert.equal((await send(calendarId, seen)).body.xero, "reconnect");
    // Connecting again carries on where it stopped
    assert.equal(ok(await connect()).status, "connected");
    ok(await post("/lists"));
    assert.deepEqual(statesOf(ok(await send(calendarId, seen))), ["sent", "sent", "sent"]);
    assert.equal(business.timesheets.length, 3);
  });

  it("a double tap, or two managers at once, never sends anyone twice", async () => {
    const { calendarId, seen } = await ready(Array.from({ length: 6 }, (_, index) => `Person ${String.fromCharCode(65 + index)}`));
    ok(await call("PATCH", `${base()}/settings`, { token: org.owner.token, body: { managersMaySend: true } }));
    const replies = await Promise.all([send(calendarId, seen), send(calendarId, seen), send(calendarId, seen, null, manager.token)]);
    for (const reply of replies) ok(reply);
    assert.equal(posts(), 6);
    assert.equal(business.timesheets.length, 6);
    assert.deepEqual(statesOf(await period(calendarId)), Array(6).fill("sent"));
  });

  it("two requests swapping a run out token at once both work", async () => {
    const { calendarId, seen } = await ready(["Alex Alpha", "Bo Beta"]);
    dynamo.put({ ...dynamo.get(`STORE#${storeId}`, "XERO#CONNECTION")!, accessUntil: 0 });
    xero.expire();
    for (const reply of await Promise.all([send(calendarId, seen), send(calendarId, seen)])) ok(reply);
    assert.equal(ok(await get("")).status, "connected");
    assert.equal(business.timesheets.length, 2);
  });

  it("refuses when someone's hours changed since they were looked at", async () => {
    const { staff, calendarId, seen } = await ready(["Alex Alpha"]);
    worked(staff[0]!, {}, storeId, addDaysTo(FROM, 2));
    const refused = await send(calendarId, seen);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.xero, "changed");
    assert.equal(posts(), 0);
  });

  it("hours corrected after sending are pointed out, and Xero is left alone", async () => {
    const { staff, calendarId, seen } = await ready(["Alex Alpha"]);
    ok(await send(calendarId, seen));
    worked(staff[0]!, {}, storeId, addDaysTo(FROM, 2));
    const state = await period(calendarId);
    assert.equal(state.people[0].changedSince, true);
    assert.equal(state.people[0].sentHours, 4);
    assert.equal(state.people[0].hours, 8);
    assert.equal(state.waiting, 0);
    ok(await send(calendarId, state.seen, new Date(Date.now() + 60_000).toISOString()));
    assert.equal(posts(), 1);
    assert.equal(xero.hoursOf(business, business.employees[0]!.id), 4);
  });

  it("never sends beside a timesheet someone typed into Xero", async () => {
    const { calendarId, seen } = await ready(["Alex Alpha"]);
    const at = (date: string) => `/Date(${Date.parse(`${date}T00:00:00Z`)}+0000)/`;
    business.timesheets.push({ TimesheetID: "3f2b8c1e-0000-4000-8000-0000000000aa", EmployeeID: business.employees[0]!.id, StartDate: at(FROM), EndDate: at(addDaysTo(FROM, 6)), Status: "DRAFT", TimesheetLines: [] });
    const reply = ok(await send(calendarId, seen));
    assert.deepEqual(statesOf(reply), ["failed"]);
    assert.match(reply.people[0].reason, /already has a timesheet/);
    assert.equal(posts(), 0);
  });

  it("checking shows different hours in Xero, and lets a deleted one go again", async () => {
    const { calendarId, seen } = await ready(["Alex Alpha", "Bo Beta"]);
    ok(await send(calendarId, seen));
    business.timesheets[0]!.TimesheetLines[0]!.NumberOfUnits = [0, 3, 0, 0, 0, 0, 0];
    const [, gone] = business.timesheets.splice(1, 1).concat(business.timesheets.slice(1));
    assert.equal(gone, undefined);
    const checked = ok(await post("/check", { calendarId, date: FROM }));
    assert.deepEqual(checked.people.map((one: { xeroHours: number | null }) => one.xeroHours).sort(), [3, null]);
    const again = ok(await send(calendarId, seen, checked.serverTime));
    assert.deepEqual(statesOf(again), ["sent", "sent"]);
    assert.equal(business.timesheets.length, 2);
  });

  it("refuses to send until every pay type and person is matched, and a pay period that isn't over", async () => {
    business = xero.addBusiness("Corner Pty Ltd", ["Alex Alpha"]);
    worked(worker("Alex Alpha"));
    ok(await connect());
    ok(await post("/lists"));
    const calendarId = business.calendars[0]!.id;
    const state = await period(calendarId);
    assert.ok(state.blocks.some((block: { kind: string }) => block.kind === "people"));
    assert.equal((await send(calendarId, state.seen)).status, 409);
    assert.equal((await post("/send", { calendarId, date: today(), seen: "x", tryAgainBefore: null })).status, 409);
    assert.equal(posts(), 0);
  });

  it("reading the lists twice in a row asks Xero once", async () => {
    await ready(["Alex Alpha"]);
    const calls = xero.calls.length;
    ok(await post("/lists"));
    assert.equal(xero.calls.length, calls);
  });

  it("two people saving the matching at once: the second is told", async () => {
    await ready(["Alex Alpha"]);
    const stale = await call("PUT", `${base()}/match`, { token: org.owner.token, body: { match: { payItems: {}, people: {} }, expectUpdatedAt: null } });
    assert.equal(stale.status, 409);
  });

  it("staff can't reach it", async () => {
    const { staff } = await ready(["Alex Alpha"]);
    const login = seedStaffLogin(org, { storeId, staffId: staff[0]! });
    assert.equal((await get("", login.token)).status, 403);
    assert.equal(sends().length, 0);
  });
});

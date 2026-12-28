import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { addDaysTo, call, dynamo, mondayOf, resetWorld, seedManager, seedOrg, seedStaff, seedStaffLogin, seedStore, seedTemplate, startServer, stopServer, takeErrors, today, type Login, type Org } from "./harness.ts";

describe("a person's own bell", () => {
  let org: Org;
  let owner: string;
  let manager: Login;
  let storeId: string;
  let sam: string;
  let kim: string;
  let samIn: Login;
  let kimIn: Login;
  let day: string;
  let week: string;
  let date: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    owner = org.owner.token;
    storeId = seedStore(org, { name: "Cafe", awardCode: "MA000004", jurisdiction: "NSW" });
    manager = seedManager(org, [storeId]);
    day = seedTemplate(org, storeId, { name: "Day" });
    sam = seedStaff(org, storeId, { fullName: "Sam Alpha" });
    kim = seedStaff(org, storeId, { fullName: "Kim Beta" });
    samIn = seedStaffLogin(org, { storeId, staffId: sam }, "sam");
    kimIn = seedStaffLogin(org, { storeId, staffId: kim }, "kim");
    week = addDaysTo(mondayOf(today()), 14);
    date = addDaysTo(week, 1);
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const read = async (who: Login) => {
    const reply = await call("GET", `/my/notices?today=${today()}`, { token: who.token });
    assert.equal(reply.status, 200, reply.text);
    return reply.body as { notices: any[]; newCount: number; readAt: string };
  };
  const kinds = async (who: Login) => (await read(who)).notices.map((notice) => notice.kind);
  const seen = (who: Login, upTo: unknown) => call("POST", "/my/notices/seen", { token: who.token, body: { upTo } });
  const roster = async (staffId: string, body: object | null = { templateId: day }, on = date) => {
    const reply = await call(body ? "PUT" : "DELETE", `/stores/${storeId}/rosters/${week}/shifts/${on}/${staffId}`, { token: owner, ...(body ? { body } : {}) });
    assert.ok(reply.status < 300, reply.text);
  };
  const publish = async () => {
    const reply = await call("POST", `/stores/${storeId}/rosters/${week}/publish`, { token: owner, body: { updatedAt: dynamo.get(`STORE#${storeId}`, `ROSTER#${week}`)!.updatedAt } });
    assert.equal(reply.status, 200, reply.text);
  };
  // Two publishes in the same millisecond would share a history record
  const moment = () => new Promise((done) => setTimeout(done, 5));

  it("says when time off is answered, once, and stays quiet until then", async () => {
    const start = addDaysTo(today(), 40);
    const asked = await call("POST", "/my/requests", { token: samIn.token, body: { storeId, kind: "personalLeave", startDate: start, endDate: start, today: today() } });
    assert.equal(asked.status, 201, asked.text);
    assert.deepEqual(await kinds(samIn), []);
    const decided = await call("POST", `/stores/${storeId}/requests/${start}/${asked.body.requestId}/decision`, { token: manager.token, body: { action: "approve" } });
    assert.equal(decided.status, 200, decided.text);
    const first = await read(samIn);
    assert.equal(first.newCount, 1);
    assert.deepEqual([first.notices[0].kind, first.notices[0].approved, first.notices[0].request, first.notices[0].storeName], ["timeOff", true, "personalLeave", "Cafe"]);
    // Nobody else hears about it, and not who decided it
    assert.deepEqual(await kinds(kimIn), []);
    assert.ok(!JSON.stringify(first).includes(manager.email));

    assert.equal((await seen(samIn, first.readAt)).status, 204);
    const again = await read(samIn);
    assert.deepEqual([again.newCount, again.notices.length, again.notices[0].isNew], [0, 1, false]);
  });

  it("says when a manager cancels leave they had approved", async () => {
    const start = addDaysTo(today(), 40);
    const asked = await call("POST", "/my/requests", { token: samIn.token, body: { storeId, kind: "annualLeave", startDate: start, endDate: start, today: today() } });
    for (const action of ["approve", "cancel"]) {
      const reply = await call("POST", `/stores/${storeId}/requests/${start}/${asked.body.requestId}/decision`, { token: manager.token, body: { action } });
      assert.equal(reply.status, 200, reply.text);
    }
    const { notices } = await read(samIn);
    assert.deepEqual(notices.map((one) => [one.kind, one.approved, one.cancelled]), [["timeOff", false, true]]);
    assert.ok(!JSON.stringify(notices).includes(manager.email));
  });

  it("says when a manager adds a shift they worked, or sets a finish they forgot", async () => {
    const own = { PK: `STORE#${storeId}`, orgId: org.orgId, storeId, staffId: sam, date: today() };
    dynamo.put({ ...own, SK: `TIME#${today()}#${sam}#T1`, timeId: "T1", addedBy: { at: new Date().toISOString(), byUserId: "boss", byEmail: "boss@example.com", reason: "x" } });
    dynamo.put({ ...own, SK: `TIME#${today()}#${sam}#T2`, timeId: "T2" });
    dynamo.put({ ...own, SK: `DECISION#${today()}#${sam}#T2#missingClockOut`, timeId: "T2", finishAt: new Date().toISOString(), decidedAt: new Date().toISOString(), decidedByUserId: "boss" });
    assert.deepEqual((await read(samIn)).notices.map((one) => one.what).sort(), ["added", "finishSet"]);
    assert.deepEqual(await kinds(kimIn), []);
  });

  it("says when a roster is out, then what changed, and never what isn't published", async () => {
    await roster(sam);
    assert.deepEqual(await kinds(samIn), [], "a draft is nobody's news");
    await publish();
    const out = await read(samIn);
    assert.deepEqual(out.notices.map((one) => [one.kind, one.weekStart, one.shifts]), [["rosterOut", week, 1]]);
    assert.deepEqual(await kinds(kimIn), [], "Kim has no shifts in it");
    await seen(samIn, out.readAt);

    await moment();
    await roster(sam, { times: { startTime: "11:00", endTime: "17:00", breaks: [] } });
    assert.equal((await read(samIn)).newCount, 0, "changed but not published");
    await publish();
    const changed = await read(samIn);
    assert.deepEqual(changed.notices.map((one) => [one.kind, one.isNew]), [["shiftsChanged", true], ["rosterOut", false]]);
    assert.equal(changed.notices[0].changes[0].after.startTime, "11:00");
    assert.equal(changed.notices[0].agree, true);
  });

  it("tells someone a shift was offered to them, and the person offering when they say no", async () => {
    await roster(sam);
    await publish();
    assert.equal((await call("POST", "/my/open-shifts", { token: samIn.token, body: { storeId, date, toStaffId: kim } })).status, 201);
    const [offered] = (await read(kimIn)).notices;
    assert.deepEqual([offered.kind, offered.date, offered.fromName], ["offeredToYou", date, "Sam Alpha"]);
    await call("POST", "/my/open-shifts/answers", { token: kimIn.token, body: { storeId, date, offerId: sam, answer: "no" } });
    assert.deepEqual(await kinds(kimIn), []);
    assert.deepEqual((await kinds(samIn)).sort(), ["rosterOut", "saidNo"]);
  });

  it("tells someone their clock times were changed", async () => {
    const timeId = "01J00000000000000000000001";
    dynamo.put({ PK: `STORE#${storeId}`, SK: `CORRECT#${today()}#${sam}#${timeId}#01`, orgId: org.orgId, storeId, staffId: sam, date: today(), timeId, number: 1, at: new Date().toISOString(), byUserId: "boss", byEmail: "boss@example.com", reason: "Forgot", before: {}, beforeNotWorked: false, after: null });
    const { notices } = await read(samIn);
    assert.deepEqual(notices.map((one) => [one.kind, one.date, one.what]), [["timesChanged", today(), "notWorked"]]);
    assert.ok(!JSON.stringify(notices).includes("boss@example.com"));
    assert.deepEqual(await kinds(kimIn), []);
  });

  it("stops the moment someone's access is taken away", async () => {
    await roster(sam);
    await publish();
    dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${sam}`)!, userId: null });
    assert.deepEqual(await kinds(samIn), []);
  });

  it("only moves the read mark forward, and refuses odd ones", async () => {
    const mark = () => dynamo.get(`ORG#${org.orgId}`, `USER#${samIn.userId}`)!.noticesSeenAt;
    assert.equal((await seen(samIn, "2026-12-24T10:00:00.000Z")).status, 204);
    assert.equal((await seen(samIn, "2026-12-23T10:00:00.000Z")).status, 204);
    assert.equal(mark(), "2026-12-24T10:00:00.000Z");
    for (const upTo of [undefined, null, 5, "", "yesterday", "2026-13-40T10:00:00.000Z", new Date(Date.now() + 60_000).toISOString()]) assert.equal((await seen(samIn, upTo)).status, 400, String(upTo));
    assert.equal((await call("GET", `/my/notices?today=${today()}&staffId=${kim}`, { token: samIn.token })).status, 400);
  });
});

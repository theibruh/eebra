import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ulid } from "ulid";
import { addDaysTo, call, dynamo, mondayOf, resetWorld, seedManager, seedOrg, seedStaff, seedStaffLogin, seedStore, seedTemplate, startServer, stopServer, takeErrors, today, type Login, type Org } from "./harness.ts";

const TIMES = { startTime: "12:00", endTime: "17:00", breaks: [] };

describe("open shifts and shift offers", () => {
  let org: Org;
  let owner: string;
  let manager: Login;
  let storeId: string;
  let day: string;
  let sam: string;
  let kim: string;
  let lee: string;
  let samIn: Login;
  let kimIn: Login;
  let leeIn: Login;
  let week: string;
  let date: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    owner = org.owner.token;
    storeId = seedStore(org, { awardCode: "MA000004", jurisdiction: "NSW" });
    manager = seedManager(org, [storeId]);
    day = seedTemplate(org, storeId, { name: "Day" });
    sam = seedStaff(org, storeId, { fullName: "Sam Alpha" });
    kim = seedStaff(org, storeId, { fullName: "Kim Beta" });
    lee = seedStaff(org, storeId, { fullName: "Lee Gamma" });
    samIn = seedStaffLogin(org, { storeId, staffId: sam }, "sam");
    kimIn = seedStaffLogin(org, { storeId, staffId: kim }, "kim");
    leeIn = seedStaffLogin(org, { storeId, staffId: lee }, "lee");
    week = addDaysTo(mondayOf(today()), 14);
    date = addDaysTo(week, 1);
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const store = () => `/stores/${storeId}`;
  const cellPath = (staffId: string, on = date) => `${store()}/rosters/${week}/shifts/${on}/${staffId}`;
  const roster = (staffId: string, on = date, body: object = { templateId: day }) => call("PUT", cellPath(staffId, on), { token: owner, body });
  const cell = (staffId: string, on = date) => dynamo.get(`STORE#${storeId}`, `ROSTER#${week}#SHIFT#${on}#${staffId}`);
  const header = () => dynamo.get(`STORE#${storeId}`, `ROSTER#${week}`)! as any;
  const offerItem = (offerId: string) => dynamo.get(`STORE#${storeId}`, `OFFER#${date}#${offerId}`)!;
  const publish = async () => {
    const reply = await call("POST", `${store()}/rosters/${week}/publish`, { token: owner, body: { updatedAt: header().updatedAt } });
    assert.equal(reply.status, 200, reply.text);
  };
  const rosterSam = async () => {
    await roster(sam);
    await publish();
  };
  const offer = (toStaffId: string | null = null, who = samIn) => call("POST", "/my/open-shifts", { token: who.token, body: { storeId, date, toStaffId } });
  const answer = (who: Login, offerId: string, word = "ask") => call("POST", "/my/open-shifts/answers", { token: who.token, body: { storeId, date, offerId, answer: word } });
  const mine = async (who: Login) => (await call("GET", "/my/open-shifts", { token: who.token })).body;
  const list = async (token = owner): Promise<any[]> => (await call("GET", `${store()}/open-shifts`, { token })).body.offers;
  const approve = (offerId: string, staffId: string, version: number, token = owner) => call("POST", `${store()}/open-shifts/${date}/${offerId}/approve`, { token, body: { staffId, version } });
  const close = (offerId: string, version: number, token = owner) => call("POST", `${store()}/open-shifts/${date}/${offerId}/close`, { token, body: { version } });
  const leaveOpen = async (extra: object = { times: TIMES }) => {
    const reply = await call("POST", `${store()}/open-shifts`, { token: owner, body: { date, ...extra } });
    assert.equal(reply.status, 201, reply.text);
    return reply.body.offerId as string;
  };
  const shiftsSeenBy = async (who: Login) => (await call("GET", `/my/roster?today=${today()}`, { token: who.token })).body;

  it("moves an offered shift on the roster and for staff, keeps other unpublished changes unpublished, and saves both agreements", async () => {
    await rosterSam();
    // A change to someone else that nobody has published yet
    await roster(lee, addDaysTo(date, 1));
    assert.equal((await offer()).status, 201);
    assert.equal(cell(sam)?.templateName, "Day");
    const seen = await mine(kimIn);
    assert.equal(seen.offers.length, 1);
    assert.equal(seen.offers[0].fromName, "Sam Alpha");
    assert.equal((await answer(kimIn, sam)).status, 204);
    assert.equal((await answer(kimIn, sam)).status, 204);
    const [waiting] = await list();
    assert.deepEqual(waiting.asks.map((ask: any) => [ask.fullName, ask.block]), [["Kim Beta", null]]);
    // Until then it is still Sam's
    assert.equal((await shiftsSeenBy(samIn)).weeks.at(-1).shifts.length, 1);

    const reply = await approve(sam, kim, waiting.version);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(cell(sam), undefined);
    assert.equal(cell(kim)?.startTime, "09:00");
    assert.deepEqual(header().published.shifts.map((shift: any) => shift.staffId), [kim]);
    assert.ok(cell(lee, addDaysTo(date, 1)));
    const kims = await shiftsSeenBy(kimIn);
    assert.equal(kims.weeks.at(-1).shifts[0].date, date);
    assert.ok(kims.changes[0].agreedAt);
    assert.equal(kims.changes[0].kind, "added");
    const sams = await shiftsSeenBy(samIn);
    assert.equal(sams.weeks.at(-1).shifts.length, 0);
    assert.ok(sams.changes[0].agreedAt);
    assert.equal((await mine(samIn)).mine[0].filledByName, "Kim Beta");
    assert.equal((await mine(kimIn)).offers[0].state, "yours");
    // The rest of the week can still be published as usual
    await publish();
    assert.equal(header().published.shifts.length, 2);
    const history = (await call("GET", `/activity`, { token: owner })).body;
    assert.match(JSON.stringify(history), /gave Kim Beta a shift someone else couldn't work/);
  });

  it("gives an open shift to one of two people who asked, note and all, in a week not published yet", async () => {
    const offerId = await leaveOpen({ times: TIMES, staffNote: "Bring the keys" });
    const seen = (await mine(kimIn)).offers[0];
    assert.equal(seen.shift.staffNote, "Bring the keys");
    assert.equal(seen.fromName, null);
    const replies = await Promise.all([answer(kimIn, offerId), answer(leeIn, offerId), answer(samIn, offerId)]);
    assert.deepEqual(replies.map((reply) => reply.status), [204, 204, 204]);
    const [open] = await list();
    assert.equal(open.asks.length, 3);
    assert.equal((await approve(offerId, lee, open.version)).status, 200);
    assert.equal(cell(lee)?.staffNote, "Bring the keys");
    assert.equal(cell(lee)?.templateId, null);
    assert.equal(header().status, "draft");
    assert.equal(header().published, undefined);
    assert.equal((await mine(kimIn)).offers[0].state, "gone");
    // Nobody can have it twice
    assert.equal((await approve(offerId, kim, open.version)).status, 409);
    assert.equal(cell(kim), undefined);
  });

  it("only one of two managers approving at the same moment wins", async () => {
    await rosterSam();
    await offer();
    await answer(kimIn, sam);
    await answer(leeIn, sam);
    const [{ version }] = await list();
    const replies = await Promise.all([approve(sam, kim, version), approve(sam, lee, version, manager.token)]);
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
    assert.equal([cell(kim), cell(lee)].filter(Boolean).length, 1);
    assert.equal(header().published.shifts.length, 1);
  });

  it("only shows a shift to people who can work it, and refuses the others", async () => {
    await rosterSam();
    await offer();
    await roster(kim);
    assert.deepEqual((await mine(kimIn)).offers, []);
    const refused = await answer(kimIn, sam);
    assert.equal(refused.status, 409);
    // Nobody told Kim about that shift yet, so this doesn't either
    assert.match(refused.body.error, /^You can't be given this one/);
    await publish();
    assert.match((await answer(kimIn, sam)).body.error, /You have a shift that day already/);
    dynamo.put({ PK: `STORE#${storeId}`, SK: `REQUEST#${date}#${ulid()}`, orgId: org.orgId, storeId, staffId: lee, requestId: ulid(), kind: "annualLeave", startDate: date, endDate: date, status: "approved", shortNotice: false });
    assert.deepEqual((await mine(leeIn)).offers, []);
    assert.equal((await answer(leeIn, sam)).status, 409);
    const people = await call("GET", `/my/open-shifts/people?storeId=${storeId}&date=${date}`, { token: samIn.token });
    assert.deepEqual(people.body, { people: [] });
  });

  it("someone who asked and got a shift that day since can't be given it", async () => {
    await rosterSam();
    await offer();
    await answer(kimIn, sam);
    await roster(kim);
    const [open] = await list();
    assert.equal(open.asks[0].block, "Kim Beta has a shift that day already");
    assert.equal((await approve(sam, kim, open.version)).status, 409);
    assert.match((await mine(kimIn)).offers[0].block, /^You can't be given this one/);
  });

  it("an offer to one person stays between them, and they can say no", async () => {
    await rosterSam();
    const people = (await call("GET", `/my/open-shifts/people?storeId=${storeId}&date=${date}`, { token: samIn.token })).body.people;
    assert.deepEqual(people.map((person: any) => person.fullName), ["Kim Beta", "Lee Gamma"]);
    assert.equal((await offer(kim)).status, 201);
    assert.deepEqual((await mine(leeIn)).offers, []);
    assert.equal((await answer(leeIn, sam)).status, 404);
    assert.equal((await mine(kimIn)).offers[0].toMe, true);
    assert.equal((await answer(kimIn, sam, "no")).status, 204);
    assert.deepEqual((await mine(kimIn)).offers, []);
    assert.equal((await mine(samIn)).mine[0].saidNo, true);
    // Taking it back makes room for a new one to everyone
    assert.equal((await offer()).status, 409);
    const withdraw = () => call("POST", "/my/open-shifts/withdraw", { token: samIn.token, body: { storeId, date } });
    assert.equal((await withdraw()).status, 204);
    assert.equal((await withdraw()).status, 204);
    assert.deepEqual(await list(), []);
    assert.equal((await offer()).status, 201);
    assert.equal((await mine(leeIn)).offers.length, 1);
  });

  it("refuses once the shift on the roster is different, and says so", async () => {
    await rosterSam();
    await offer();
    await answer(kimIn, sam);
    await call("PATCH", `${cellPath(sam)}/details`, { token: owner, body: { updatedAt: cell(sam)!.updatedAt, times: { startTime: "10:00", endTime: "15:00", breaks: [] } } });
    const [open] = await list();
    assert.equal(open.changed, true);
    assert.equal((await approve(sam, kim, open.version)).status, 409);
    assert.equal((await answer(leeIn, sam)).status, 409);
    assert.ok(cell(sam));
    assert.equal((await close(sam, open.version)).status, 204);
    assert.equal((await mine(kimIn)).offers[0].state, "closed");
    assert.equal((await offer()).status, 409);
  });

  it("refuses once its own person is marked sick", async () => {
    await rosterSam();
    await offer();
    await answer(kimIn, sam);
    const sick = await call("PATCH", cellPath(sam), { token: owner, body: { updatedAt: cell(sam)!.updatedAt, absence: { reason: "sick", note: null, paidLeave: false } } });
    assert.equal(sick.status, 200, sick.text);
    const [open] = await list();
    assert.equal(open.changed, true);
    assert.equal((await approve(sam, kim, open.version)).status, 409);
  });

  it("a cover shift given away still covers for the person who is away", async () => {
    await roster(lee);
    await call("PATCH", cellPath(lee), { token: owner, body: { updatedAt: cell(lee)!.updatedAt, absence: { reason: "sick", note: null, paidLeave: false } } });
    assert.equal((await roster(sam, date, { coversStaffId: lee })).status, 200);
    await publish();
    assert.equal((await offer()).status, 201);
    await answer(kimIn, sam);
    assert.equal((await approve(sam, kim, (await list())[0].version)).status, 200);
    assert.equal(cell(kim)?.coversStaffId, lee);
  });

  it("stops saying someone has a shift once it was passed on or cleared", async () => {
    await rosterSam();
    await offer();
    await answer(kimIn, sam);
    await approve(sam, kim, (await list())[0].version);
    assert.equal((await mine(kimIn)).offers[0].state, "yours");
    assert.equal((await offer(null, kimIn)).status, 201);
    await answer(leeIn, kim);
    await approve(kim, lee, (await list()).find((one: any) => one.offerId === kim).version);
    assert.deepEqual((await mine(kimIn)).offers, []);
    assert.equal((await mine(leeIn)).offers.find((one: any) => one.offerId === kim).state, "yours");
    await call("DELETE", cellPath(lee), { token: owner });
    await publish();
    assert.deepEqual((await mine(leeIn)).offers, []);
  });

  it("someone deleted after asking stops counting, and can't be given it", async () => {
    const offerId = await leaveOpen();
    await answer(kimIn, offerId);
    dynamo.remove(`STORE#${storeId}`, `STAFF#${kim}`);
    const [open] = await list();
    assert.deepEqual(open.asks, []);
    assert.equal((await approve(offerId, kim, open.version)).status, 409);
    const attention = await call("GET", `/attention?today=${today()}`, { token: owner });
    assert.equal(attention.body.stores[0].pendingShiftAsks, 0);
  });

  it("an open shift keeps the week start day where it is, and other week starts work", async () => {
    const offerId = await leaveOpen();
    const move = (weekStartDay: number) => call("PATCH", store(), { token: owner, body: { weekStartDay } });
    assert.match((await move(3)).body.error, /open shifts/);
    assert.equal((await move(1)).status, 200);
    await close(offerId, 1);
    assert.equal((await move(3)).status, 200);
    const second = await leaveOpen();
    await answer(kimIn, second);
    assert.equal((await approve(second, kim, 2)).status, 200);
    const wednesday = addDaysTo(date, date === addDaysTo(week, 1) ? -6 : 0);
    assert.ok(dynamo.get(`STORE#${storeId}`, `ROSTER#${wednesday}#SHIFT#${date}#${kim}`));
    // One left open before a change that slipped through can't land in a week nobody sees
    const third = await leaveOpen();
    await answer(leeIn, third);
    dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `OFFER#${date}#${third}`)!, weekStart: week });
    assert.equal((await approve(third, lee, 2)).status, 409);
  });

  it("a night shift isn't offered to someone away the next day, or starting early then", async () => {
    await leaveOpen({ times: { startTime: "20:00", endTime: "04:00", breaks: [] } });
    const next = addDaysTo(date, 1);
    dynamo.put({ PK: `STORE#${storeId}`, SK: `REQUEST#${next}#${ulid()}`, orgId: org.orgId, storeId, staffId: lee, requestId: ulid(), kind: "annualLeave", startDate: next, endDate: next, status: "approved", shortNotice: false });
    await roster(kim, next, { times: { startTime: "03:00", endTime: "09:00", breaks: [] } });
    assert.deepEqual((await mine(leeIn)).offers, []);
    assert.deepEqual((await mine(kimIn)).offers, []);
    assert.equal((await mine(samIn)).offers.length, 1);
  });

  it("refuses in a locked week, for a shift that has started, and for a shift nobody published", async () => {
    await roster(sam);
    assert.equal((await offer()).status, 404);
    await publish();
    await offer();
    await answer(kimIn, sam);
    dynamo.put({ ...header(), status: "locked" });
    const [open] = await list();
    assert.equal(open.locked, true);
    assert.equal((await approve(sam, kim, open.version)).status, 409);
    assert.equal((await answer(leeIn, sam)).status, 409);
    assert.equal((await call("POST", `${store()}/open-shifts`, { token: owner, body: { date, times: TIMES } })).status, 409);
    // Yesterday's
    const yesterday = addDaysTo(today(), -1);
    assert.equal((await call("POST", `${store()}/open-shifts`, { token: owner, body: { date: yesterday, times: TIMES } })).status, 400);
    assert.equal((await call("POST", `${store()}/open-shifts`, { token: owner, body: { date: addDaysTo(today(), 90), times: TIMES } })).status, 400);
    dynamo.put({ ...offerItem(sam), SK: `OFFER#${yesterday}#${sam}`, date: yesterday });
    const late = await call("POST", `${store()}/open-shifts/${yesterday}/${sam}/approve`, { token: owner, body: { staffId: kim, version: open.version } });
    assert.equal(late.status, 409);
    assert.match(late.body.error, /already started/);
  });

  it("a manager without admin access can't approve anything of their own", async () => {
    const own = seedStaff(org, storeId, { fullName: "Mo Delta", userId: manager.userId });
    const login = dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!;
    dynamo.put({ ...login, staffLinks: [{ storeId, staffId: own }] });
    const offerId = await leaveOpen();
    assert.equal((await answer(manager, offerId)).status, 204);
    const [open] = await list();
    assert.equal((await approve(offerId, own, open.version, manager.token)).status, 403);
    dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!, adminAccess: true });
    assert.equal((await approve(offerId, own, open.version, manager.token)).status, 200);
    // Their own shift away to someone else is the same
    dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!, adminAccess: false });
    await publish();
    assert.equal((await offer(null, manager)).status, 201);
    await answer(kimIn, own);
    const again = (await list()).find((one: any) => one.offerId === own);
    assert.equal((await approve(own, kim, again.version, manager.token)).status, 403);
  });

  it("staff can't use the manager's routes, or reach another store or business", async () => {
    await rosterSam();
    await offer();
    assert.equal((await approve(sam, kim, 1, kimIn.token)).status, 403);
    const other = seedOrg("b");
    const theirs = seedStore(other);
    assert.equal((await call("GET", `/stores/${theirs}/open-shifts`, { token: owner })).status, 404);
    const person = seedStaff(other, theirs, { fullName: "Out Side" });
    const outside = seedStaffLogin(other, { storeId: theirs, staffId: person }, "out");
    assert.equal((await answer(outside, sam)).status, 404);
    assert.deepEqual((await mine(outside)).offers, []);
    // Emails never reach staff
    await answer(kimIn, sam);
    assert.doesNotMatch(JSON.stringify([await mine(samIn), await mine(leeIn)]), /@example/);
  });

  it("limits what one person can send in a day, and counts what waits on the Dashboard", async () => {
    await rosterSam();
    await offer();
    const waitingCount = async () => (await call("GET", `/attention?today=${today()}`, { token: owner })).body.stores[0].pendingShiftAsks;
    assert.equal(await waitingCount(), 0);
    for (let round = 0; round < 20; round += 1) {
      assert.equal((await answer(kimIn, sam)).status, 204);
      if (round < 19) await answer(kimIn, sam, "takeBack");
    }
    assert.equal(await waitingCount(), 1);
    await answer(kimIn, sam, "takeBack");
    assert.equal((await answer(kimIn, sam)).status, 429);
  });

  it("refuses odd bodies", async () => {
    const path = `${store()}/open-shifts`;
    for (const body of [{}, { date }, { date, times: TIMES, templateId: day }, { date: "x", times: TIMES }, { date, times: { ...TIMES, startTime: "25:00" } }, { date, templateId: "nope" }, { date, times: TIMES, extra: 1 }, { date, times: TIMES, staffNote: "x".repeat(141) }]) {
      assert.equal((await call("POST", path, { token: owner, body })).status, 400, JSON.stringify(body));
    }
    assert.equal((await call("POST", path, { token: owner, body: { date, templateId: ulid() } })).status, 404);
    assert.equal((await answer(kimIn, kim)).status, 400);
    assert.equal((await answer(kimIn, ulid(), "maybe")).status, 400);
    assert.equal((await close(ulid(), 1)).status, 404);
  });
});

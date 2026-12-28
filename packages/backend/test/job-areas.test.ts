import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ulid } from "ulid";
import { addDaysTo, call, dynamo, mondayOf, resetWorld, seedManager, seedOrg, seedStaff, seedStaffLogin, seedStore, seedTemplate, startServer, stopServer, takeErrors, today, type Org } from "./harness.ts";

const TIMES = { startTime: "10:00", endTime: "15:00", breaks: [] };

describe("job areas", () => {
  let org: Org;
  let token: string;
  let storeId: string;
  let kitchen: string;
  let bar: string;
  let sam: string;
  let kim: string;
  let week: string;
  let date: string;
  before(startServer);
  after(stopServer);
  beforeEach(async () => {
    resetWorld();
    org = seedOrg();
    token = org.owner.token;
    storeId = seedStore(org, { awardCode: "MA000119", jurisdiction: "NSW" });
    const made = await setAreas([{ areaId: null, name: "Kitchen" }, { areaId: null, name: "Bar" }]);
    assert.equal(made.status, 200, made.text);
    [kitchen, bar] = made.body.areas.map((area: any) => area.areaId);
    sam = seedStaff(org, storeId, { fullName: "Sam Alpha", areaIds: [kitchen] });
    kim = seedStaff(org, storeId, { fullName: "Kim Beta" });
    week = addDaysTo(mondayOf(today()), 14);
    date = addDaysTo(week, 4);
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const savedAreas = () => ((dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!.areas ?? []) as { areaId: string }[]).map((area) => area.areaId);
  const setAreas = (areas: unknown, as = token, areaIdsSeen: unknown = savedAreas()) => call("PATCH", `/stores/${storeId}`, { token: as, body: { areas, areaIdsSeen } });
  const weekPath = (start = week) => `/stores/${storeId}/rosters/${start}`;
  const cell = (staffId: string, on = date, start = week) => `${weekPath(start)}/shifts/${on}/${staffId}`;
  const put = (staffId: string, body: object, on = date, start = week) => call("PUT", cell(staffId, on, start), { token, body });
  const template = async (body: object) => {
    const reply = await call("POST", `/stores/${storeId}/shift-templates`, { token, body: { name: "Day", startTime: "09:00", endTime: "17:00", ...body } });
    assert.equal(reply.status, 201, reply.text);
    return reply.body.templateId as string;
  };
  const publish = async () => {
    const { updatedAt } = (await call("GET", weekPath(), { token })).body;
    const reply = await call("POST", `${weekPath()}/publish`, { token, body: { updatedAt } });
    assert.equal(reply.status, 200, reply.text);
  };

  it("an owner renames, adds and takes off areas, a manager only sees them", async () => {
    const manager = seedManager(org, [storeId]);
    assert.equal((await setAreas([], manager.token)).status, 403);
    const renamed = await setAreas([{ areaId: kitchen, name: "Hot kitchen" }, { areaId: null, name: "Floor" }]);
    assert.deepEqual(renamed.body.areas.map((area: any) => area.name), ["Hot kitchen", "Floor"]);
    assert.equal(renamed.body.areas[0].areaId, kitchen);
    // The bar was taken off, so its id is no good any more
    assert.equal((await setAreas([{ areaId: bar, name: "Bar" }])).status, 400);
    assert.equal((await setAreas([{ areaId: ulid(), name: "Mine" }])).status, 400);
    assert.equal((await setAreas([{ areaId: null, name: "A" }, { areaId: null, name: "a" }])).status, 400);
    assert.equal((await call("GET", "/stores", { token: manager.token })).body.stores[0].areas.length, 2);
    const history = JSON.stringify((await call("GET", "/activity", { token })).body);
    assert.match(history, /changed the store's settings: areas/);
  });

  it("saving from an old copy of the list never takes off an area someone just added", async () => {
    await setAreas([{ areaId: kitchen, name: "Kitchen" }, { areaId: bar, name: "Bar" }, { areaId: null, name: "Floor" }]);
    const stale = await setAreas([{ areaId: kitchen, name: "Hot kitchen" }, { areaId: bar, name: "Bar" }], token, [kitchen, bar]);
    assert.equal(stale.status, 409);
    assert.match(stale.body.error, /Reload/);
    assert.equal(savedAreas().length, 3);
    for (const seen of [undefined, "x", [1], null]) assert.equal((await call("PATCH", `/stores/${storeId}`, { token, body: { areas: [], areaIdsSeen: seen } })).status, 400);
    assert.equal((await call("PATCH", `/stores/${storeId}`, { token, body: { name: "Cafe", areaIdsSeen: savedAreas() } })).status, 400);
  });

  it("a new store can have areas from the start, but never another store's ids", async () => {
    const made = await call("POST", "/stores", { token, body: { name: "Second", awardCode: "MA000119", jurisdiction: "NSW", areas: [{ areaId: null, name: "Kitchen" }] } });
    assert.equal(made.status, 201, made.text);
    assert.notEqual(made.body.areas[0].areaId, kitchen);
    assert.equal((await call("POST", "/stores", { token, body: { name: "Third", awardCode: "MA000119", jurisdiction: "NSW", areas: [{ areaId: kitchen, name: "Kitchen" }] } })).status, 400);
  });

  it("people have the areas they can work, only from this store", async () => {
    const edit = (areaIds: unknown) => call("PATCH", `/stores/${storeId}/staff/${kim}`, { token, body: { areaIds } });
    assert.deepEqual((await edit([bar])).body.areaIds, [bar]);
    assert.deepEqual((await edit([])).body.areaIds, []);
    for (const bad of [[ulid()], ["x"], "Bar", null]) assert.equal((await edit(bad)).status, 400);
    const added = await call("POST", `/stores/${storeId}/staff`, { token, body: { fullName: "Lee", dateOfBirth: "1990-01-01", employmentType: "casual", areaIds: [bar] } });
    assert.deepEqual(added.body.areaIds, [bar]);
    await setAreas([{ areaId: kitchen, name: "Kitchen" }]);
    const list = (await call("GET", `/stores/${storeId}/staff`, { token })).body.staff;
    assert.deepEqual(list.find((one: any) => one.staffId === added.body.staffId).areaIds, []);
  });

  it("a shift gets the saved shift's area, the person's only one, or the one picked", async () => {
    const plain = await template({});
    const inBar = await template({ name: "Bar", areaId: bar });
    assert.equal((await put(sam, { templateId: inBar })).body.area.name, "Bar");
    assert.equal((await put(sam, { templateId: plain })).body.area.name, "Kitchen");
    assert.equal((await put(kim, { templateId: plain })).body.area, null);
    assert.equal((await put(kim, { times: TIMES, areaId: bar })).body.area.areaId, bar);
    assert.equal((await put(sam, { templateId: inBar, areaId: null })).body.area, null);
    assert.equal((await put(sam, { templateId: inBar, areaId: ulid() })).status, 400);
    assert.equal((await call("PATCH", `/stores/${storeId}/shift-templates/${plain}`, { token, body: { areaId: ulid() } })).status, 400);
    assert.equal((await call("PATCH", `/stores/${storeId}/shift-templates/${inBar}`, { token, body: { areaId: null } })).body.areaId, null);
  });

  it("moving someone to another area is shown to them, without asking them to agree", async () => {
    const login = seedStaffLogin(org, { storeId, staffId: sam }, "sam");
    const plain = await template({});
    await put(sam, { templateId: plain });
    await publish();
    const { updatedAt } = dynamo.get(`STORE#${storeId}`, `ROSTER#${week}#SHIFT#${date}#${sam}`)! as any;
    const moved = await call("PATCH", `${cell(sam)}/details`, { token, body: { updatedAt, areaId: bar } });
    assert.equal(moved.body.area.name, "Bar");
    // Still the saved shift, since its times are the same
    assert.equal(moved.body.templateId, plain);
    const seen = async () => (await call("GET", `/my/roster?today=${today()}`, { token: login.token })).body;
    assert.equal((await seen()).weeks.at(-1).shifts[0].area.name, "Kitchen");
    await publish();
    const now = await seen();
    assert.equal(now.weeks.at(-1).shifts[0].area.name, "Bar");
    assert.equal(now.changes[0].after.area.name, "Bar");
    // A rename is not a change to publish
    await setAreas([{ areaId: kitchen, name: "Kitchen" }, { areaId: bar, name: "Front bar" }]);
    const same = await call("PATCH", `${cell(sam)}/details`, { token, body: { updatedAt: moved.body.updatedAt, areaId: bar } });
    assert.equal(same.body.updatedAt, moved.body.updatedAt);
  });

  it("filling and copying a week keep where people work", async () => {
    const plain = await template({});
    dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${sam}`)!, standingShifts: { "1": plain, "2": null, "3": null, "4": null, "5": null, "6": null, "7": null } });
    await put(kim, { templateId: plain, areaId: bar });
    const next = addDaysTo(week, 7);
    const copied = await call("POST", `${weekPath(next)}/fill`, { token, body: { today: today(), from: "lastWeek" } });
    assert.equal(copied.body.added[0].area.name, "Bar");
    const filled = await call("POST", `${weekPath(next)}/fill`, { token, body: { today: today() } });
    assert.deepEqual(filled.body.added.map((shift: any) => [shift.staffId, shift.area.name]), [[sam, "Kitchen"]]);
  });

  it("an open shift in an area is only for people who work there", async () => {
    const kimIn = seedStaffLogin(org, { storeId, staffId: kim }, "kim");
    const samIn = seedStaffLogin(org, { storeId, staffId: sam }, "sam");
    const made = await call("POST", `/stores/${storeId}/open-shifts`, { token, body: { date, times: TIMES, areaId: bar } });
    assert.equal(made.status, 201, made.text);
    const offers = async (login: { token: string }) => (await call("GET", "/my/open-shifts", { token: login.token })).body.offers;
    assert.equal((await offers(kimIn))[0].shift.area.name, "Bar");
    assert.deepEqual(await offers(samIn), []);
    const ask = (login: { token: string }) => call("POST", "/my/open-shifts/answers", { token: login.token, body: { storeId, date, offerId: made.body.offerId, answer: "ask" } });
    assert.match((await ask(samIn)).body.error, /area you don't work in/);
    assert.equal((await ask(kimIn)).status, 204);
    const approved = await call("POST", `/stores/${storeId}/open-shifts/${date}/${made.body.offerId}/approve`, { token, body: { staffId: kim, version: 2 } });
    assert.equal(approved.status, 200, approved.text);
    assert.equal((dynamo.get(`STORE#${storeId}`, `ROSTER#${week}#SHIFT#${date}#${kim}`) as any).area.name, "Bar");
  });

  it("an area taken off the list stops keeping people out, and a renamed one shows its new name to staff", async () => {
    const samIn = seedStaffLogin(org, { storeId, staffId: sam }, "sam");
    const made = await call("POST", `/stores/${storeId}/open-shifts`, { token, body: { date, times: TIMES, areaId: bar } });
    await put(sam, { times: TIMES, areaId: kitchen }, addDaysTo(week, 2));
    await publish();
    assert.equal((await setAreas([{ areaId: kitchen, name: "Hot kitchen" }])).status, 200);
    const mine = (await call("GET", `/my/roster?today=${today()}`, { token: samIn.token })).body;
    assert.equal(mine.weeks.flatMap((one: any) => one.shifts)[0].area.name, "Hot kitchen");
    const ask = await call("POST", "/my/open-shifts/answers", { token: samIn.token, body: { storeId, date, offerId: made.body.offerId, answer: "ask" } });
    assert.equal(ask.status, 204, ask.text);
  });

  it("an offered shift moved to another area can't be given away as the old one", async () => {
    const samIn = seedStaffLogin(org, { storeId, staffId: sam }, "sam");
    const kimIn = seedStaffLogin(org, { storeId, staffId: kim }, "kim");
    const placed = await put(sam, { times: TIMES, areaId: kitchen });
    await publish();
    const offered = await call("POST", "/my/open-shifts", { token: samIn.token, body: { storeId, date, toStaffId: null } });
    assert.ok(offered.status < 300, offered.text);
    const offer = dynamo.partition(`STORE#${storeId}`, "OFFER#")[0] as any;
    assert.equal((await call("POST", "/my/open-shifts/answers", { token: kimIn.token, body: { storeId, date, offerId: offer.offerId, answer: "ask" } })).status, 204);
    assert.equal((await call("PATCH", `${cell(sam)}/details`, { token, body: { updatedAt: placed.body.updatedAt, areaId: bar } })).status, 200);
    const reply = await call("POST", `/stores/${storeId}/open-shifts/${date}/${offer.offerId}/approve`, { token, body: { staffId: kim, version: offer.version + 1 } });
    assert.equal(reply.status, 409);
    assert.match(reply.body.error, /roster changed/);
  });
});

import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  call,
  dynamo,
  resetWorld,
  seedManager,
  seedOrg,
  seedStaff,
  seedStaffLogin,
  seedStore,
  seedTemplate,
  startServer,
  stopServer,
  takeErrors,
  today,
  type Login,
  type Org,
} from "./harness.ts";

function seenOn(org: Org, login: Login): unknown {
  return dynamo.get(`ORG#${org.orgId}`, `USER#${login.userId}`)!.seenTips;
}

function markSeen(login: Login, body: unknown) {
  return call("POST", "/me/seen-tips", { token: login.token, body });
}

describe("first time tips", () => {
  let org: Org;
  let storeId: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    storeId = seedStore(org, { name: "Harbour" });
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  it("starts with nothing seen, then remembers a tip on the login and returns it from /me", async () => {
    const first = await call("GET", "/me", { token: org.owner.token });
    assert.deepEqual(first.body.seenTips, []);
    const marked = await markSeen(org.owner, { tipId: "rosterSickCall" });
    assert.equal(marked.status, 204);
    assert.deepEqual(seenOn(org, org.owner), ["rosterSickCall"]);
    const again = await call("GET", "/me", { token: org.owner.token });
    assert.deepEqual(again.body.seenTips, ["rosterSickCall"]);
  });

  it("adds a tip only once, even when sent twice or from two tabs at the same moment", async () => {
    await markSeen(org.owner, { tipId: "rosterFill" });
    const twice = await markSeen(org.owner, { tipId: "rosterFill" });
    assert.equal(twice.status, 204);
    const together = await Promise.all([markSeen(org.owner, { tipId: "staffTap" }), markSeen(org.owner, { tipId: "staffTap" })]);
    assert.deepEqual(together.map((reply) => reply.status), [204, 204]);
    assert.deepEqual(seenOn(org, org.owner), ["rosterFill", "staffTap"]);
  });

  it("writes nothing when the sign in already shows the tip as seen", async () => {
    await markSeen(org.owner, { tipId: "rosterFill" });
    const updatesBefore = dynamo.log.filter((entry) => entry.command === "UpdateCommand").length;
    await markSeen(org.owner, { tipId: "rosterFill" });
    assert.equal(dynamo.log.filter((entry) => entry.command === "UpdateCommand").length, updatesBefore);
  });

  it("works for managers and staff logins, each on their own record", async () => {
    const manager = seedManager(org, [storeId]);
    const staffId = seedStaff(org, storeId, { fullName: "Sam Lee" });
    const staff = seedStaffLogin(org, { storeId, staffId });
    assert.equal((await markSeen(manager, { tipId: "rosterPublish" })).status, 204);
    assert.equal((await markSeen(staff, { tipId: "myAgreeChange" })).status, 204);
    assert.deepEqual(seenOn(org, manager), ["rosterPublish"]);
    assert.deepEqual(seenOn(org, staff), ["myAgreeChange"]);
    assert.equal(seenOn(org, org.owner), undefined);
    const staffMe = await call("GET", "/me", { token: staff.token });
    assert.deepEqual(staffMe.body.seenTips, ["myAgreeChange"]);
  });

  it("refuses unknown tips, extra keys and odd bodies, and saves nothing", async () => {
    for (const body of [
      {},
      { tipId: "" },
      { tipId: "madeUpTip" },
      { tipId: "rosterFill ", },
      { tipId: 5 },
      { tipId: ["rosterFill"] },
      { tipId: "rosterFill", userId: "someone-else" },
      { tipId: "rosterFill", orgId: "X" },
      [],
      "rosterFill",
    ]) {
      const reply = await markSeen(org.owner, body);
      assert.equal(reply.status, 400, JSON.stringify(body));
      assert.equal(typeof reply.body.error, "string");
    }
    assert.equal(seenOn(org, org.owner), undefined);
  });

  it("keeps unknown or broken ids already on the record out of /me", async () => {
    const record = dynamo.get(`ORG#${org.orgId}`, `USER#${org.owner.userId}`)!;
    dynamo.put({ ...record, seenTips: ["rosterFill", "oldTipNoLongerUsed", 7, "rosterFill"] });
    const me = await call("GET", "/me", { token: org.owner.token });
    assert.deepEqual(me.body.seenTips, ["rosterFill"]);
  });

  it("still answers when the login was removed between the sign in check and the write", async () => {
    const manager = seedManager(org, [storeId]);
    dynamo.failNext("UpdateCommand", new (await import("@aws-sdk/client-dynamodb")).ConditionalCheckFailedException({ message: "gone", $metadata: {} }));
    const reply = await markSeen(manager, { tipId: "rosterFill" });
    assert.equal(reply.status, 204);
  });

  it("answers 500 without details when the table fails", async () => {
    dynamo.failNext("UpdateCommand", new Error("boom"));
    const reply = await markSeen(org.owner, { tipId: "rosterFill" });
    assert.equal(reply.status, 500);
    assert.equal(takeErrors().length, 1);
  });
});

describe("get started facts on /attention", () => {
  let org: Org;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  it("tells an owner whether each store has shifts and a published roster", async () => {
    const harbour = seedStore(org, { name: "Harbour" });
    const beach = seedStore(org, { name: "Beach" });
    seedTemplate(org, harbour);
    dynamo.put({ PK: `STORE#${beach}`, SK: "PUBLISH#2026-12-14#2026-12-10T01:00:00.000Z", at: "2026-12-10T01:00:00.000Z" });
    const reply = await call("GET", `/attention?today=${today()}`, { token: org.owner.token });
    assert.equal(reply.status, 200);
    const byName = Object.fromEntries(reply.body.stores.map((store: { name: string; setup: unknown }) => [store.name, store.setup]));
    assert.deepEqual(byName.Harbour, { hasShiftTemplates: true, hasPublished: false });
    assert.deepEqual(byName.Beach, { hasShiftTemplates: false, hasPublished: true });
  });

  it("counts a week published before publish history existed", async () => {
    const harbour = seedStore(org, { name: "Harbour" });
    const monday = (() => {
      const date = new Date(`${today()}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
      return date.toISOString().slice(0, 10);
    })();
    dynamo.put({ PK: `STORE#${harbour}`, SK: `ROSTER#${monday}`, storeId: harbour, weekStart: monday, status: "published" });
    const reply = await call("GET", `/attention?today=${today()}`, { token: org.owner.token });
    assert.equal(reply.body.stores[0].setup.hasPublished, true);
  });

  it("stops sending the facts once the owner finished or hid the checklist, and never to managers", async () => {
    const harbour = seedStore(org, { name: "Harbour" });
    const manager = seedManager(org, [harbour]);
    const asManager = await call("GET", `/attention?today=${today()}`, { token: manager.token });
    assert.equal(asManager.body.stores[0].setup, undefined);
    await markSeen(org.owner, { tipId: "gettingStarted" });
    const logBefore = dynamo.log.length;
    const asOwner = await call("GET", `/attention?today=${today()}`, { token: org.owner.token });
    assert.equal(asOwner.body.stores[0].setup, undefined);
    // No template or publish lookups once the checklist is done
    const setupReads = dynamo.log.slice(logBefore).filter((entry) => {
      const prefix = (entry.input.ExpressionAttributeValues as Record<string, unknown> | undefined)?.[":prefix"];
      return prefix === "TEMPLATE#" || prefix === "PUBLISH#";
    });
    assert.deepEqual(setupReads, []);
  });
});

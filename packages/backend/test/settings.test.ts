import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { call, dynamo, resetWorld, seedManager, seedOrg, seedStaff, seedStaffLogin, seedStore, startServer, stopServer, takeErrors, type Login, type Org } from "./harness.ts";

// The Settings page: each person changes only their own login, whatever their role.

describe("settings", () => {
  let org: Org;
  let otherOrg: Org;
  let harbour: string;
  let mall: string;
  let foreign: string;
  let manager: Login;
  let staff: Login;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    otherOrg = seedOrg("b");
    harbour = seedStore(org, { name: "Harbour" });
    mall = seedStore(org, { name: "Mall" });
    foreign = seedStore(otherOrg, { name: "Not ours" });
    manager = seedManager(org, [harbour], "m");
    staff = seedStaffLogin(org, { storeId: harbour, staffId: seedStaff(org, harbour, { fullName: "Sam Lee" }) });
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const change = (login: Login, body: unknown) => call("PATCH", "/me/settings", { token: login.token, body });
  const me = async (login: Login) => (await call("GET", "/me", { token: login.token })).body;
  const saved = (login: Login) => dynamo.get(`ORG#${org.orgId}`, `USER#${login.userId}`)!;

  it("starts with tips on and no store picked, and remembers what each person changes", async () => {
    assert.deepEqual([(await me(org.owner)).showTips, (await me(org.owner)).homeStoreId], [true, null]);
    for (const login of [org.owner, manager, staff]) {
      const before = saved(login);
      const reply = await change(login, { showTips: false });
      assert.equal(reply.status, 200, reply.text);
      assert.equal((await me(login)).showTips, false);
      const { showTips, ...rest } = saved(login);
      assert.equal(showTips, false);
      const { firstSignedInAt: _one, ...restNow } = rest;
      const { firstSignedInAt: _two, ...restBefore } = before;
      assert.deepEqual(restNow, restBefore, "nothing else on the login changes");
    }
    assert.equal((await change(org.owner, { showTips: true })).body.showTips, true);
    assert.equal((await me(manager)).showTips, false);
  });

  it("opens on a store the person runs, and never one they don't", async () => {
    assert.equal((await change(org.owner, { homeStoreId: mall })).status, 200);
    assert.equal((await me(org.owner)).homeStoreId, mall);
    assert.equal((await change(manager, { homeStoreId: harbour })).status, 200);
    assert.equal((await change(manager, { homeStoreId: mall })).status, 404);
    assert.equal((await change(org.owner, { homeStoreId: foreign })).status, 404);
    assert.equal((await change(staff, { homeStoreId: harbour })).status, 404);
    assert.equal((await me(manager)).homeStoreId, harbour);
    assert.equal((await change(org.owner, { homeStoreId: null })).status, 200);
    assert.equal((await me(org.owner)).homeStoreId, null);
  });

  it("starting tips again forgets every Got it, for that person only", async () => {
    for (const login of [org.owner, manager]) assert.equal((await call("POST", "/me/seen-tips", { token: login.token, body: { tipId: "rosterFill" } })).status, 204);
    assert.deepEqual((await change(org.owner, { restartTips: true, showTips: true })).body.seenTips, []);
    assert.deepEqual((await me(org.owner)).seenTips, []);
    assert.deepEqual((await me(manager)).seenTips, ["rosterFill"]);
    // And they can be dismissed again
    assert.equal((await call("POST", "/me/seen-tips", { token: org.owner.token, body: { tipId: "rosterFill" } })).status, 204);
    assert.deepEqual((await me(org.owner)).seenTips, ["rosterFill"]);
  });

  it("refuses odd bodies and other fields, and saves nothing", async () => {
    const before = saved(manager);
    for (const body of [{}, [], { showTips: "no" }, { showTips: null }, { restartTips: false }, { homeStoreId: "" }, { homeStoreId: 5 }, { role: "owner" }, { showTips: true, adminAccess: true }, { showTips: true, userId: org.owner.userId }]) {
      const reply = await change(manager, body);
      assert.equal(reply.status, 400, JSON.stringify(body));
    }
    assert.deepEqual(saved(manager), before);
  });
});

import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { call, dynamo, resetWorld, seedManager, seedOrg, seedStaff, seedStore, startServer, stopServer, takeErrors, type Login, type Org } from "./harness.ts";

// What a store calls its pay types and people in MYOB. The file itself is made in the browser (core tests cover it).

describe("MYOB names for the payroll file", () => {
  let org: Org;
  let storeId: string;
  let otherStoreId: string;
  let alex: string;
  let manager: Login;

  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    storeId = seedStore(org, { name: "Corner" });
    otherStoreId = seedStore(org, { name: "Mall" });
    alex = seedStaff(org, storeId, { fullName: "Alex Alpha" });
    manager = seedManager(org, [storeId], "m");
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const path = (id = storeId) => `/stores/${id}/payroll-match`;
  const matchOf = (payItem = "Base Hourly") => ({ payItems: { "Ordinary hours|100": payItem }, people: { [alex]: { lastName: "Alpha", firstName: "Alex", employeeNumber: "EMP1" } } });
  const history = () => dynamo.all().filter((item) => String(item.SK).startsWith("ACTIVITY#"));

  it("starts empty, saves, and reads back what was saved", async () => {
    const empty = await call("GET", path(), { token: org.owner.token });
    assert.deepEqual(empty.body, { match: { payItems: {}, people: {} }, updatedAt: null });
    const saved = await call("PUT", path(), { token: manager.token, body: { match: matchOf(), expectUpdatedAt: null } });
    assert.equal(saved.status, 200);
    const again = await call("GET", path(), { token: org.owner.token });
    assert.deepEqual(again.body, { match: matchOf(), updatedAt: saved.body.updatedAt });
    assert.equal(history().length, 1);
    // The history says it changed, never the employee numbers
    assert.ok(!JSON.stringify(history()).includes("EMP1"));
    // but the pay items it was and is, and how many people
    const changed = await call("PUT", path(), { token: org.owner.token, body: { match: matchOf("Overtime"), expectUpdatedAt: saved.body.updatedAt } });
    assert.equal(changed.status, 200, changed.text);
    const entry = history().at(-1)!;
    assert.ok(entry.before && String(entry.after).includes("Overtime") && entry.before !== entry.after);
  });

  it("refuses a name a spreadsheet would run as a formula", async () => {
    for (const start of ["=", "+", "-", "@"]) {
      const reply = await call("PUT", path(), { token: org.owner.token, body: { match: matchOf(`${start}1+1`), expectUpdatedAt: null } });
      assert.equal(reply.status, 400, start);
    }
  });

  it("never lets one save quietly undo another", async () => {
    const first = await call("PUT", path(), { token: org.owner.token, body: { match: matchOf(), expectUpdatedAt: null } });
    const blind = await call("PUT", path(), { token: manager.token, body: { match: matchOf("Other"), expectUpdatedAt: null } });
    assert.equal(blind.status, 409);
    const second = await call("PUT", path(), { token: manager.token, body: { match: matchOf("Normal"), expectUpdatedAt: first.body.updatedAt } });
    assert.equal(second.status, 200);
    assert.notEqual(second.body.updatedAt, first.body.updatedAt);
    const stale = await call("PUT", path(), { token: org.owner.token, body: { match: matchOf("Late"), expectUpdatedAt: first.body.updatedAt } });
    assert.equal(stale.status, 409);
    assert.equal(history().length, 2);
  });

  it("refuses what MYOB couldn't read, and saves nothing", async () => {
    for (const body of [
      { match: matchOf("x".repeat(32)), expectUpdatedAt: null },
      { match: matchOf("a\tb"), expectUpdatedAt: null },
      { match: matchOf() },
      { match: matchOf(), expectUpdatedAt: 5 },
      { match: matchOf(), expectUpdatedAt: null, orgId: "x" },
    ]) {
      const refused = await call("PUT", path(), { token: org.owner.token, body });
      assert.equal(refused.status, 400, JSON.stringify(body));
    }
    assert.equal(dynamo.all().filter((item) => item.SK === "PAYROLL#MYOB").length, 0);
  });

  it("keeps each store's names apart", async () => {
    await call("PUT", path(), { token: org.owner.token, body: { match: matchOf(), expectUpdatedAt: null } });
    const other = await call("GET", path(otherStoreId), { token: org.owner.token });
    assert.equal(other.body.updatedAt, null);
    const outside = await call("GET", path(otherStoreId), { token: manager.token });
    assert.equal(outside.status, 403);
  });
});

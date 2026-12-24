import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { call, dynamo, resetWorld, startServer, stopServer, takeErrors, type Reply } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";
import { allRoutes, type Route } from "./routes-table.ts";

// Slice A: who can reach what. Every route is tried with no token, a bad token, a stranger from another
// business, a manager with the wrong store and a staff login. The org always comes from the token.

function snapshot(): string {
  return JSON.stringify(dynamo.all().sort((l, r) => `${l.PK}|${l.SK}`.localeCompare(`${r.PK}|${r.SK}`)));
}

function send(route: Route, token: string | null): Promise<Reply> {
  return call(route.method, route.path, { token, body: route.body });
}

describe("tenant isolation and roles", () => {
  let world: World;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    world = buildWorld();
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  it("tells browsers never to keep a copy of any reply, signed in or refused, and doesn't name the server software", async () => {
    for (const route of allRoutes(world)) {
      for (const token of [world.a.owner.token, null]) {
        const { headers } = await send(route, token);
        assert.equal(headers.get("cache-control"), "no-store", route.label);
        assert.equal(headers.get("x-content-type-options"), "nosniff", route.label);
        assert.equal(headers.get("x-powered-by"), null, route.label);
      }
    }
  });

  it("refuses every route without a token", async () => {
    const before = snapshot();
    for (const route of allRoutes(world)) {
      const reply = await send(route, null);
      assert.equal(reply.status, 401, `${route.label} without a token`);
    }
    assert.equal(snapshot(), before);
  });

  it("refuses a malformed or forged token on every route", async () => {
    for (const token of ["nonsense", "tok:", "Bearer tok:abc", "tok:00000000-0000-0000-0000-000000000000x"]) {
      for (const route of allRoutes(world)) {
        const reply = await send(route, token);
        assert.ok(reply.status === 401 || reply.status === 403, `${route.label} with token ${token} gave ${reply.status}`);
      }
    }
    // A header that is not a Bearer one at all
    const reply = await call("GET", "/me", { headers: { authorization: "Basic abc" } });
    assert.equal(reply.status, 401);
  });

  it("refuses a valid sign in that has no Eebra record (403, not a crash)", async () => {
    const before = snapshot();
    for (const route of allRoutes(world)) {
      const reply = await send(route, "tok:11111111-2222-3333-4444-555555555555");
      // Kiosk routes never look at a person's token, so any token is simply no kiosk key
      assert.equal(reply.status, route.kind === "kiosk" ? 401 : 403, route.label);
    }
    assert.equal(snapshot(), before);
  });

  it("keeps a staff login out of everything except /me", async () => {
    const before = snapshot();
    for (const route of allRoutes(world)) {
      // Staff reach their own requests here, which the requests tests cover (it would change data)
      if (route.kind === "my" || route.kind === "self") continue;
      const reply = await send(route, world.staffLoginA.token);
      if (route.kind === "me") {
        assert.equal(reply.status, 200, route.label);
      } else if (route.kind === "kiosk") {
        assert.equal(reply.status, 401, `${route.label} as staff gave ${reply.status}: ${reply.text}`);
      } else {
        assert.equal(reply.status, 403, `${route.label} as staff gave ${reply.status}: ${reply.text}`);
      }
    }
    // /me records the first sign in time only when it was missing, which the seed already has
    assert.equal(snapshot(), before);
  });

  it("gives a stranger from another business no way into this one", async () => {
    const before = snapshot();
    for (const route of allRoutes(world)) {
      // A stranger marking a tip seen changes only their own login, which the tips tests check
      if (route.kind === "me" || route.kind === "self") continue;
      const reply = await send(route, world.b.owner.token);
      if (route.kind === "kiosk") {
        assert.equal(reply.status, 401, `${route.label}: ${reply.text}`);
      } else if (route.kind === "storeScoped") {
        assert.equal(reply.status, 404, `${route.label}: ${reply.text}`);
      } else if (route.label.includes(" /stores/:id")) {
        assert.equal(reply.status, 404, `${route.label}: ${reply.text}`);
      } else if (route.label === "PATCH /managers/:id") {
        // The store list is checked first, and A's stores are not B's
        assert.equal(reply.status, 400, `${route.label}: ${reply.text}`);
      } else if (route.label === "DELETE /managers/:id") {
        assert.equal(reply.status, 204, route.label);
      }
    }
    // Nothing of A's changed, and nothing was added to A's partitions or B's
    assert.equal(snapshot(), before);
  });

  it("shows a stranger only their own stores, managers and attention list", async () => {
    const stores = await call("GET", "/stores", { token: world.b.owner.token });
    assert.deepEqual(
      stores.body.stores.map((store: { storeId: string }) => store.storeId),
      [world.storeB1],
    );
    const managers = await call("GET", "/managers", { token: world.b.owner.token });
    assert.deepEqual(managers.body.managers, []);
    const today = new Date().toISOString().slice(0, 10);
    const attention = await call("GET", `/attention?today=${today}`, { token: world.b.owner.token });
    assert.deepEqual(
      attention.body.stores.map((store: { storeId: string }) => store.storeId),
      [world.storeB1],
    );
    const me = await call("GET", "/me", { token: world.b.owner.token });
    assert.equal(me.body.orgId, world.b.orgId);
    assert.equal(me.body.ownerEmail, world.b.owner.email);
  });

  it("never lets a stranger use another business's people or templates through their own store", async () => {
    // B's staff id and template id under B's own store path, but pointing at A's data
    const week = world.weekStart;
    const own = `/stores/${world.storeB1}/rosters/${week}/shifts/${world.weekDate}`;
    const staffOfA = await call("PUT", `${own}/${world.staffA1}`, { token: world.b.owner.token, body: { templateId: world.templateB1 } });
    assert.equal(staffOfA.status, 404);
    const templateOfA = await call("PUT", `${own}/${world.staffB1}`, { token: world.b.owner.token, body: { templateId: world.templateA1 } });
    assert.equal(templateOfA.status, 404);
    // Standing shifts pointing at A's template
    const standing = await call("PATCH", `/stores/${world.storeB1}/staff/${world.staffB1}`, {
      token: world.b.owner.token,
      body: { standingShifts: { "1": world.templateA1 } },
    });
    assert.equal(standing.status, 400);
    // A manager invite naming A's store
    const invite = await call("POST", "/managers", { token: world.b.owner.token, body: { email: "x@example.com", storeIds: [world.storeA1] } });
    assert.equal(invite.status, 400);
    assert.equal(dynamo.partition(`STORE#${world.storeB1}`, "ROSTER#").length, 0);
  });

  it("keeps a manager to their own stores", async () => {
    const manager = world.managerA1.token;
    const before = snapshot();
    const wrongStore = allRoutes(world)
      .filter((route) => route.kind === "storeScoped")
      .map((route) => ({ ...route, path: route.path.replace(world.storeA1, world.storeA2) }));
    for (const route of wrongStore) {
      const reply = await send(route, manager);
      assert.equal(reply.status, 403, `${route.label} on another store`);
    }
    assert.equal(snapshot(), before);

    for (const route of allRoutes(world).filter((candidate) => candidate.kind === "ownerOnly")) {
      const reply = await send(route, manager);
      assert.equal(reply.status, 403, `${route.label} as manager`);
    }
    assert.equal(snapshot(), before);

    const stores = await call("GET", "/stores", { token: manager });
    assert.deepEqual(stores.body.stores.map((store: { storeId: string }) => store.storeId), [world.storeA1]);
    const today = new Date().toISOString().slice(0, 10);
    const attention = await call("GET", `/attention?today=${today}`, { token: manager });
    assert.deepEqual(attention.body.stores.map((store: { storeId: string }) => store.storeId), [world.storeA1]);
  });

  it("lets a manager use their own store but not unlock a week", async () => {
    const week = `/stores/${world.storeA1}/rosters/${world.weekStart}`;
    const put = await call("PUT", `${week}/shifts/${world.weekDate}/${world.staffA1}`, {
      token: world.managerA1.token,
      body: { templateId: world.templateA1 },
    });
    assert.equal(put.status, 200);
    const unlock = await call("POST", `${week}/unlock`, { token: world.managerA1.token, body: {} });
    assert.equal(unlock.status, 403);
  });

  it("ignores any org or store id the client tries to send in a body", async () => {
    const stored = await call("POST", "/stores", {
      token: world.a.owner.token,
      body: { name: "Sneaky", orgId: world.b.orgId, PK: `ORG#${world.b.orgId}`, SK: "STORE#X", storeId: world.storeB1, awardCode: "MA000004", jurisdiction: "NSW" },
    });
    assert.equal(stored.status, 201);
    const record = dynamo.get(`ORG#${world.a.orgId}`, `STORE#${stored.body.storeId}`);
    assert.ok(record, "saved in the caller's org");
    assert.equal(record.orgId, world.a.orgId);
    assert.notEqual(stored.body.storeId, world.storeB1);
    assert.equal(dynamo.partition(`ORG#${world.b.orgId}`, "STORE#").length, 1);

    const staff = await call("POST", `/stores/${world.storeA1}/staff`, {
      token: world.a.owner.token,
      body: {
        fullName: "Eve",
        dateOfBirth: "1990-01-01",
        employmentType: "casual",
        orgId: world.b.orgId,
        storeId: world.storeB1,
        userId: world.managerA1.userId,
        role: "owner",
        PK: `STORE#${world.storeB1}`,
      },
    });
    assert.equal(staff.status, 201);
    const saved = dynamo.get(`STORE#${world.storeA1}`, `STAFF#${staff.body.staffId}`)!;
    assert.equal(saved.orgId, world.a.orgId);
    assert.equal(saved.storeId, world.storeA1);
    assert.equal(saved.userId, undefined);
    assert.equal(saved.role, undefined);
  });

  it("does not leak that a store exists in another business when removing, restoring or deleting", async () => {
    const missing = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    for (const [action, body] of [["remove", {}], ["restore", {}], ["delete", { confirmName: "A one" }]] as const) {
      const theirs = await call("POST", `/stores/${world.storeA1}/${action}`, { token: world.b.owner.token, body });
      const nothing = await call("POST", `/stores/${missing}/${action}`, { token: world.b.owner.token, body });
      assert.equal(theirs.status, 404);
      assert.equal(theirs.text, nothing.text);
    }
    assert.ok(dynamo.partition(`STORE#${world.storeA1}`).length > 0);
  });

  it("has no plain delete left that skips removing the store first", async () => {
    const reply = await call("DELETE", `/stores/${world.storeA1}`, { token: world.a.owner.token });
    assert.equal(reply.status, 404);
    assert.ok(dynamo.get(`ORG#${world.a.orgId}`, `STORE#${world.storeA1}`));
  });

  it("lets only the owner unlock, and an owner of one business never unlock another's week", async () => {
    const week = `/stores/${world.storeA1}/rosters/${world.weekStart}`;
    const unlock = await call("POST", `${week}/unlock`, { token: world.b.owner.token, body: {} });
    assert.equal(unlock.status, 404);
  });
});

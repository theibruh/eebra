import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { call, cognito, dynamo, resetWorld, seedStaff, startServer, stopServer, takeErrors, type Login } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";
import { allRoutes } from "./routes-table.ts";

// An owner's login holds a whole business. No route deletes one, and none should ever be added.

describe("an owner's login can't be deleted", () => {
  let world: World;
  let owner: Login;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    world = buildWorld();
    owner = world.a.owner;
  });

  function assertOwnerIsStillThere(after: string) {
    const record = dynamo.get(`ORG#${world.a.orgId}`, `USER#${owner.userId}`);
    assert.equal(record?.role, "owner", `the owner's record after ${after}`);
    assert.equal(cognito.find(owner.email)?.sub, owner.sub, `the owner's sign in after ${after}`);
  }

  it("survives every route the owner, a manager, staff or a stranger can call", async () => {
    for (const token of [owner.token, world.managerA1.token, world.staffLoginA.token, world.b.owner.token]) {
      for (const route of allRoutes(world)) {
        await call(route.method, route.path, { token, body: route.body });
        assertOwnerIsStillThere(route.label);
      }
    }
    takeErrors();
  });

  it("is ignored by the manager delete, even with the owner's own id", async () => {
    const reply = await call("DELETE", `/managers/${owner.userId}`, { token: owner.token });
    assert.equal(reply.status, 204);
    assertOwnerIsStillThere("DELETE /managers/<owner>");
    assert.equal(cognito.log.filter((entry) => entry.command === "AdminDeleteUserCommand").length, 0);
  });

  it("survives when an old manager record elsewhere still carries the same email", async () => {
    // Business A removed this manager, but the table write failed. They then signed up as business B's owner.
    const bOwner = world.b.owner;
    const leftover = dynamo.get(`ORG#${world.a.orgId}`, `USER#${world.managerA1.userId}`)!;
    dynamo.put({ ...leftover, email: bOwner.email });
    const listing = await call("GET", "/managers", { token: owner.token });
    const shown = listing.body.managers.find((row: { userId: string }) => row.userId === world.managerA1.userId);
    assert.equal(shown.status, "missing");
    const reply = await call("DELETE", `/managers/${world.managerA1.userId}`, { token: owner.token });
    assert.equal(reply.status, 204);
    assert.equal(cognito.find(bOwner.email)?.sub, bOwner.sub);
    assert.equal(dynamo.get(`ORG#${world.a.orgId}`, `USER#${world.managerA1.userId}`), undefined);
  });

  it("only loses its shift link when the owner works shifts and that person or store goes", async () => {
    const removals = [
      (staffId: string) => call("DELETE", `/stores/${world.storeA1}/staff/${staffId}/access`, { token: owner.token }),
      (staffId: string) => call("DELETE", `/stores/${world.storeA1}/staff/${staffId}`, { token: owner.token }),
      async () => {
        await call("POST", `/stores/${world.storeA1}/remove`, { token: owner.token, body: {} });
        const item = dynamo.get(`ORG#${world.a.orgId}`, `STORE#${world.storeA1}`)!;
        dynamo.put({ ...item, removedAt: "2026-01-01T00:00:00.000Z" });
        for (let step = 0; step < 20; step += 1) {
          const reply = await call("POST", `/stores/${world.storeA1}/delete`, { token: owner.token, body: { confirmName: "A one" } });
          if (reply.body.done) return reply;
        }
        throw new Error("never finished");
      },
    ];
    for (const [index, remove] of removals.entries()) {
      const staffId = seedStaff(world.a, world.storeA1, { fullName: "The owner", userId: owner.userId });
      dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, `USER#${owner.userId}`)!, staffLinks: [{ storeId: world.storeA1, staffId }] });
      const reply = await remove(staffId);
      assert.ok(reply.status < 300, reply.text);
      assertOwnerIsStillThere(`removal ${index}`);
      assert.deepEqual(dynamo.get(`ORG#${world.a.orgId}`, `USER#${owner.userId}`)!.staffLinks, []);
    }
  });
});

describe("a staff login that changes while its access is removed", () => {
  let world: World;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    world = buildWorld();
  });

  // The Cognito delete can't be undone, so it must not happen once the login gained something
  for (const [what, change] of [
    ["was linked at another store", (item: Record<string, unknown>) => ({ staffLinks: [...(item.staffLinks as unknown[]), { storeId: world.storeA2, staffId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }] })],
    ["became a manager", () => ({ role: "manager", storeIds: [world.storeA2] })],
  ] as const) {
    it(`keeps its sign in when it ${what} a moment before`, async () => {
      const login = world.staffLoginA;
      const key = [`ORG#${world.a.orgId}`, `USER#${login.userId}`] as const;
      const link = (dynamo.get(...key)!.staffLinks as { storeId: string; staffId: string }[])[0]!;
      let changed = false;
      dynamo.onCommand((command, input) => {
        if (changed || command !== "UpdateCommand" || !String(input.UpdateExpression).includes("loginDeletingAt")) return;
        changed = true;
        const item = dynamo.get(...key)!;
        dynamo.put({ ...item, ...change(item) } as typeof item);
      });
      await call("DELETE", `/stores/${link.storeId}/staff/${link.staffId}/access`, { token: world.a.owner.token });
      takeErrors();
      assert.equal(changed, true);
      assert.equal(cognito.find(login.email)?.sub, login.sub);
      assert.ok(dynamo.get(...key));
    });
  }

  it("can't be promoted while it is being deleted, but can once that removal is long dead", async () => {
    const login = world.staffLoginA;
    const key = [`ORG#${world.a.orgId}`, `USER#${login.userId}`] as const;
    const promote = () => call("POST", "/managers", { token: world.a.owner.token, body: { email: login.email, storeIds: [world.storeA1] } });
    dynamo.put({ ...dynamo.get(...key)!, loginDeletingAt: new Date().toISOString() });
    assert.equal((await promote()).status, 409);
    dynamo.put({ ...dynamo.get(...key)!, loginDeletingAt: new Date(Date.now() - 120_000).toISOString() });
    assert.equal((await promote()).status, 200);
  });
});

describe("store items are read in one place", () => {
  // A route that read the store item itself could show or change a removed store without noticing
  it("has no route or guard reading them on its own", () => {
    const root = new URL("../src/", import.meta.url);
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts"));
    const readers = files
      .map((name) => name.replaceAll("\\", "/"))
      .filter((name) => /SK: `STORE#|"STORE#"/.test(readFileSync(new URL(name, root), "utf8")))
      .sort();
    assert.deepEqual(readers, [
      "live-stores.ts",
      // Checks isRemovedStore itself, since it reads stores and people in one batch
      "routes/me.ts",
      // Remove, restore and delete, which work on removed stores on purpose
      "routes/removed-stores.ts",
      // Creates and edits (behind the gate, and refused by its own condition on a removed store)
      "routes/stores.ts",
      "store-deletion.ts",
    ]);
  });
});

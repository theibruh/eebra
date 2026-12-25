import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { call, dynamo, resetWorld, seedStaff, startServer, stopServer, takeErrors } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";

// People choosing their own kiosk PIN. The sweeps cover sign in and tenants.

describe("my kiosk PIN", () => {
  let world: World;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    world = buildWorld();
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const me = () => world.staffLoginA.token;
  const choose = (pin: unknown, store = world.storeA1) => call("PUT", `/my/pins/${store}`, { token: me(), body: { pin } });
  const saved = () => dynamo.get(`STORE#${world.storeA1}`, `PIN#${world.staffA1}`);

  async function kiosk() {
    const made = await call("POST", `/stores/${world.storeA1}/kiosks`, { token: world.a.owner.token, body: { label: "Counter" } });
    return (pin: string) => call("POST", "/kiosk/check-pin", { headers: { "x-eebra-kiosk": made.body.key }, body: { staffId: world.staffA1, pin } });
  }

  it("sets a PIN that works on the tablet and is never sent back", async () => {
    dynamo.remove(`STORE#${world.storeA1}`, `PIN#${world.staffA1}`);
    const none = await call("GET", "/my/pins", { token: me() });
    assert.deepEqual(none.body.places.map((place: { storeId: string; pin: unknown }) => [place.storeId, place.pin]), [[world.storeA1, null]]);
    const reply = await choose("7294");
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.body.pin.setByYou, true);
    const list = await call("GET", "/my/pins", { token: me() });
    for (const text of [reply.text, list.text, JSON.stringify(dynamo.all())]) assert.ok(!text.includes("7294"));
    assert.ok(!/pinHash|pinSalt/.test(reply.text + list.text));
    const check = await kiosk();
    assert.equal((await check("7294")).status, 200);
  });

  it("replaces one a manager gave, says who changed it last, and a manager can still reset it", async () => {
    await call("PUT", `/stores/${world.storeA1}/pins/${world.staffA1}`, { token: world.a.owner.token, body: { pin: "4821" } });
    const before = await call("GET", "/my/pins", { token: me() });
    assert.equal(before.body.places[0].pin.setByYou, false);
    await choose("7294");
    const check = await kiosk();
    assert.equal((await check("4821")).status, 403);
    const history = dynamo.all().filter((item) => String(item.SK).startsWith("ACTIVITY#") && item.action === "pin.set");
    assert.ok(history.some((item) => item.what === "set their own kiosk PIN"));
    const reset = await call("PUT", `/stores/${world.storeA1}/pins/${world.staffA1}`, { token: world.a.owner.token, body: { pin: "3917" } });
    assert.equal(reset.status, 200);
    assert.equal((await check("3917")).status, 200);
  });

  it("lets someone locked out back in", async () => {
    await choose("7294");
    const check = await kiosk();
    for (let tries = 0; tries < 5; tries += 1) await check("9999");
    assert.equal((await check("7294")).status, 423);
    await choose("5038");
    assert.equal((await check("5038")).status, 200);
  });

  it("refuses the same easy PINs a manager can't use, and keeps the old one", async () => {
    await choose("7294");
    const before = JSON.stringify(saved());
    for (const pin of ["1234", "1111", "1990", "12", "1234567", "12a4", 4821, null]) assert.equal((await choose(pin)).status, 400, String(pin));
    assert.equal((await call("PUT", `/my/pins/${world.storeA1}`, { token: me(), body: { pin: "4821", staffId: world.staffA1Other } })).status, 400);
    assert.equal(JSON.stringify(saved()), before);
  });

  it("only ever changes the PIN of their own Staff list entry", async () => {
    assert.equal((await choose("7294", world.storeA2)).status, 404);
    // The entry was given to another login: the link alone is not enough
    const entry = dynamo.get(`STORE#${world.storeA1}`, `STAFF#${world.staffA1}`)!;
    dynamo.put({ ...entry, userId: "someone-else" });
    assert.equal((await choose("7294")).status, 404);
    assert.deepEqual((await call("GET", "/my/pins", { token: me() })).body.places, []);
    assert.equal(dynamo.all().filter((item) => String(item.SK).startsWith("PIN#") && item.setByUserId === world.staffLoginA.userId).length, 0);
  });

  it("keeps a separate PIN for each store someone works at", async () => {
    const second = seedStaff(world.a, world.storeA2, { fullName: "Alex Alpha", userId: world.staffLoginA.userId });
    const user = dynamo.get(`ORG#${world.a.orgId}`, `USER#${world.staffLoginA.userId}`)!;
    dynamo.put({ ...user, staffLinks: [...(user.staffLinks as object[]), { storeId: world.storeA2, staffId: second }] });
    await choose("7294");
    const first = JSON.stringify(saved());
    assert.equal((await choose("5038", world.storeA2)).status, 200);
    assert.equal(JSON.stringify(saved()), first);
    const list = await call("GET", "/my/pins", { token: me() });
    assert.deepEqual(list.body.places.map((place: { storeName: string; pin: { setByYou: boolean } }) => [place.storeName, place.pin.setByYou]), [["A one", true], ["A two", true]]);
  });

  it("saves nothing when the entry goes to another login at the same moment", async () => {
    await choose("7294");
    const before = JSON.stringify(saved());
    let raced = false;
    dynamo.onCommand((command) => {
      if (command !== "TransactWriteCommand" || raced) return;
      raced = true;
      dynamo.put({ ...dynamo.get(`STORE#${world.storeA1}`, `STAFF#${world.staffA1}`)!, userId: "someone-else" });
    });
    assert.equal((await choose("5038")).status, 404);
    assert.ok(raced);
    assert.equal(JSON.stringify(saved()), before);
  });

  it("lets someone held for the whole day back in", async () => {
    await choose("7294");
    const record = saved()!;
    dynamo.put({ ...record, pinLockout: { ...(record.pinLockout as object), lockedUntil: new Date(Date.now() + 3_600_000).toISOString(), heldForManager: true } });
    const check = await kiosk();
    assert.equal((await check("7294")).body.reason, "personHeld");
    await choose("5038");
    assert.equal((await check("5038")).status, 200);
  });
});

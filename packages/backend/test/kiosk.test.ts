import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { call, dynamo, resetWorld, seedStaff, startServer, stopServer, takeErrors } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";

// Kiosk devices, kiosk PINs and the kiosk's own key. The routes table sweeps cover sign in, roles and
// tenants for the store routes; these tests cover the key, the PIN and the lockout.

const KIOSK_HEADER = "x-eebra-kiosk";

function kioskCall(method: string, path: string, key: string | null, body?: unknown) {
  return call(method, path, { body, headers: key === null ? {} : { [KIOSK_HEADER]: key } });
}

describe("kiosk devices and PINs", () => {
  let world: World;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    world = buildWorld();
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  async function makeKiosk(token = world.a.owner.token, storeId = world.storeA1, label = "Front counter iPad") {
    const reply = await call("POST", `/stores/${storeId}/kiosks`, { token, body: { label } });
    assert.equal(reply.status, 201, reply.text);
    return reply.body as { kiosk: { deviceId: string }; key: string };
  }

  async function setPin(staffId: string, pin: string, storeId = world.storeA1) {
    const reply = await call("PUT", `/stores/${storeId}/pins/${staffId}`, { token: world.a.owner.token, body: { pin } });
    assert.equal(reply.status, 200, reply.text);
  }

  it("makes a kiosk, shows its key once and keeps only a hash", async () => {
    const made = await makeKiosk(world.managerA1.token);
    assert.match(made.key, new RegExp(`^ek1\\.${world.storeA1}\\.${made.kiosk.deviceId}\\.[A-Za-z0-9_-]{43}$`));
    const saved = dynamo.get(`STORE#${world.storeA1}`, `KIOSK#${made.kiosk.deviceId}`)!;
    const secret = made.key.split(".")[3]!;
    assert.ok(!JSON.stringify(saved).includes(secret), "the secret is never stored");
    assert.equal(saved.label, "Front counter iPad");
    assert.equal(saved.createdByEmail, world.managerA1.email);

    const listed = await call("GET", `/stores/${world.storeA1}/kiosks`, { token: world.a.owner.token });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.kiosks.length, 1);
    assert.ok(!listed.text.includes(secret));
    assert.ok(!listed.text.includes(String(saved.keyHash)), "the hash is never returned");
    assert.deepEqual(Object.keys(listed.body.kiosks[0]).sort(), [
      "createdAt",
      "createdByEmail",
      "deviceId",
      "label",
      "lastSeenAt",
      "revokedAt",
      "revokedByEmail",
    ]);
  });

  it("refuses a bad kiosk name and caps kiosks switched on at 10", async () => {
    for (const label of ["", "   ", "x".repeat(41), 7, null]) {
      const reply = await call("POST", `/stores/${world.storeA1}/kiosks`, { token: world.a.owner.token, body: { label } });
      assert.equal(reply.status, 400, `label ${JSON.stringify(label)}`);
    }
    const extra = await call("POST", `/stores/${world.storeA1}/kiosks`, { token: world.a.owner.token, body: { label: "x", key: "mine" } });
    assert.equal(extra.status, 400);
    const made = [];
    for (let index = 0; index < 10; index += 1) made.push(await makeKiosk(undefined, undefined, `Tablet ${index}`));
    const eleventh = await call("POST", `/stores/${world.storeA1}/kiosks`, { token: world.a.owner.token, body: { label: "One more" } });
    assert.equal(eleventh.status, 409);
    await call("POST", `/stores/${world.storeA1}/kiosks/${made[0]!.kiosk.deviceId}/revoke`, { token: world.a.owner.token, body: {} });
    await makeKiosk(undefined, undefined, "Replacement");
  });

  it("lets the kiosk in with its key and gives the store, time zone and people with a PIN", async () => {
    dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, `STORE#${world.storeA1}`)!, jurisdiction: "NSW", inBrokenHill: true });
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    const me = await kioskCall("GET", "/kiosk/me", made.key);
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.storeId, world.storeA1);
    assert.equal(me.body.storeName, "A one");
    assert.equal(me.body.timeZone, "Australia/Broken_Hill");
    assert.equal(me.body.label, "Front counter iPad");
    // Only people with a PIN, by first name and initial, with nothing else about them
    assert.deepEqual(me.body.staff, [{ staffId: world.staffA1, displayName: "Alex A" }]);
    assert.ok(!me.text.includes("dateOfBirth"));
    assert.ok(dynamo.get(`STORE#${world.storeA1}`, `KIOSK#${made.kiosk.deviceId}`)!.lastSeenAt, "last used time noted");
  });

  it("refuses a missing, broken, guessed or switched off key, and a key changed to another store", async () => {
    const made = await makeKiosk();
    const other = await makeKiosk(undefined, world.storeA2);
    const [, storeId, deviceId, secret] = made.key.split(".");
    const flipped = `${secret!.slice(0, -1)}${secret!.endsWith("A") ? "B" : "A"}`;
    for (const key of [
      null,
      "",
      "nonsense",
      `ek1.${storeId}.${deviceId}.${flipped}`,
      `ek1.${world.storeA2}.${deviceId}.${secret}`,
      `ek1.${storeId}.${other.kiosk.deviceId}.${secret}`,
      `ek1.${world.storeB1}.${deviceId}.${secret}`,
      `Bearer ${made.key}`,
    ]) {
      const reply = await kioskCall("GET", "/kiosk/me", key);
      assert.equal(reply.status, 401, `key ${key}`);
      assert.equal(typeof reply.body.error, "string");
    }
    // A person's sign in is no kiosk key
    const asOwner = await call("GET", "/kiosk/me", { token: world.a.owner.token });
    assert.equal(asOwner.status, 401);
    // And a kiosk key opens nothing else
    for (const path of ["/me", `/stores/${world.storeA1}/staff`, `/stores/${world.storeA1}/kiosks`, "/stores"]) {
      const reply = await kioskCall("GET", path, made.key);
      assert.equal(reply.status, 401, path);
    }

    const revoked = await call("POST", `/stores/${world.storeA1}/kiosks/${made.kiosk.deviceId}/revoke`, {
      token: world.managerA1.token,
      body: {},
    });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.kiosk.revokedByEmail, world.managerA1.email);
    const after = await kioskCall("GET", "/kiosk/me", made.key);
    assert.equal(after.status, 401);
    assert.match(after.body.error, /switched off/);
    // Switching off twice keeps the first time and name
    const again = await call("POST", `/stores/${world.storeA1}/kiosks/${made.kiosk.deviceId}/revoke`, {
      token: world.a.owner.token,
      body: {},
    });
    assert.equal(again.status, 200);
    assert.equal(again.body.kiosk.revokedAt, revoked.body.kiosk.revokedAt);
    assert.equal(again.body.kiosk.revokedByEmail, world.managerA1.email);
    // The other store's kiosk still works
    assert.equal((await kioskCall("GET", "/kiosk/me", other.key)).status, 200);
  });

  it("stops a kiosk whose store was deleted, and 404s an unknown kiosk on switch off", async () => {
    const made = await makeKiosk(undefined, world.storeA2);
    dynamo.remove(`ORG#${world.a.orgId}`, `STORE#${world.storeA2}`);
    assert.equal((await kioskCall("GET", "/kiosk/me", made.key)).status, 401);
    const unknown = await call("POST", `/stores/${world.storeA1}/kiosks/${made.kiosk.deviceId}/revoke`, { token: world.a.owner.token, body: {} });
    assert.equal(unknown.status, 404);
  });

  it("never returns a PIN or its hash, except a made PIN once", async () => {
    await setPin(world.staffA1, "4821");
    const saved = dynamo.get(`STORE#${world.storeA1}`, `PIN#${world.staffA1}`)!;
    assert.ok(saved.pinHash && saved.pinSalt);
    assert.ok(!JSON.stringify(saved).includes("4821"), "the PIN itself is never stored");
    const staff = await call("GET", `/stores/${world.storeA1}/staff`, { token: world.a.owner.token });
    const pins = await call("GET", `/stores/${world.storeA1}/pins`, { token: world.managerA1.token });
    for (const reply of [staff, pins]) {
      assert.ok(!reply.text.includes(String(saved.pinHash)));
      assert.ok(!reply.text.includes(String(saved.pinSalt)));
      assert.ok(!reply.text.includes("pinHash"));
    }
    assert.deepEqual(pins.body.pins, [{ staffId: world.staffA1, setAt: saved.setAt, setByEmail: world.a.owner.email }]);

    const typed = await call("PUT", `/stores/${world.storeA1}/pins/${world.staffA1}`, { token: world.a.owner.token, body: { pin: "5937" } });
    assert.equal(typed.body.pin, undefined, "a typed PIN is not sent back");
    const made = await call("PUT", `/stores/${world.storeA1}/pins/${world.staffA1}`, { token: world.a.owner.token, body: { generate: true } });
    assert.equal(made.status, 200);
    assert.match(made.body.pin, /^[0-9]{6}$/);
  });

  it("refuses easy or broken PINs and PINs for people who aren't there", async () => {
    for (const body of [{ pin: "1234" }, { pin: "0000" }, { pin: "12" }, { pin: 4821 }, {}, { pin: "4821", generate: true }, { generate: "yes" }, { generate: false }]) {
      const reply = await call("PUT", `/stores/${world.storeA1}/pins/${world.staffA1}`, { token: world.a.owner.token, body });
      assert.equal(reply.status, 400, JSON.stringify(body));
    }
    // Another store's person, through this store's path
    const wrongStore = await call("PUT", `/stores/${world.storeA1}/pins/${world.staffB1}`, { token: world.a.owner.token, body: { pin: "4821" } });
    assert.equal(wrongStore.status, 404);
    assert.equal(dynamo.get(`STORE#${world.storeA1}`, `PIN#${world.staffB1}`), undefined);
  });

  it("lets two people share a PIN, since the kiosk asks for the name first", async () => {
    await setPin(world.staffA1, "4821");
    await setPin(world.staffA1Other, "4821");
    const made = await makeKiosk();
    const first = await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "4821" });
    const second = await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1Other, pin: "4821" });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(second.body.displayName, "Bo B");
  });

  it("checks a PIN and locks a person after 5 wrong tries until a manager resets it", async () => {
    await setPin(world.staffA1, "4821");
    const made = await makeKiosk();
    const right = await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "4821" });
    assert.equal(right.status, 200);
    assert.deepEqual(right.body, { staffId: world.staffA1, displayName: "Alex A" });

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const wrong = await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "9999" });
      assert.equal(wrong.status, 403);
      assert.equal(wrong.body.reason, "wrongPin");
      assert.equal(wrong.body.triesLeft, 5 - attempt);
    }
    const fifth = await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "9999" });
    assert.equal(fifth.status, 423);
    assert.equal(fifth.body.reason, "personLocked");
    // Even the right PIN waits now
    const locked = await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "4821" });
    assert.equal(locked.status, 423);
    // Someone else on the same kiosk is not locked
    await setPin(world.staffA1Other, "5937");
    assert.equal((await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1Other, pin: "5937" })).status, 200);
    // A manager setting a new PIN lets them back in
    await setPin(world.staffA1, "6048");
    assert.equal((await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "6048" })).status, 200);
  });

  it("counts every wrong PIN sent at the same moment", async () => {
    await setPin(world.staffA1, "4821");
    const made = await makeKiosk();
    const replies = await Promise.all(
      Array.from({ length: 10 }, () => kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "9999" })),
    );
    // Some may be told the kiosk is busy, but no more than 5 are ever checked
    const checked = replies.filter((reply) => reply.status === 403).length;
    assert.ok(checked <= 4, `${checked} wrong PINs were checked without a lock`);
    const after = await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "4821" });
    const lockedNow = replies.some((reply) => reply.status === 423);
    if (lockedNow) assert.equal(after.status, 423);
  });

  it("holds a person locked three times in a day until a manager sets a new PIN", async () => {
    await setPin(world.staffA1, "4821");
    const made = await makeKiosk();
    for (let lock = 0; lock < 3; lock += 1) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "9999" });
      }
      if (lock < 2) {
        // Wind the lock back as if 15 minutes had passed
        const saved = dynamo.get(`STORE#${world.storeA1}`, `PIN#${world.staffA1}`)!;
        const lockout = saved.pinLockout as Record<string, unknown>;
        dynamo.put({ ...saved, pinLockout: { ...lockout, lockedUntil: new Date(Date.now() - 1000).toISOString() } });
      }
    }
    const held = await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "4821" });
    assert.equal(held.status, 423);
    assert.equal(held.body.reason, "personHeld");
    await setPin(world.staffA1, "5937");
    assert.equal((await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "5937" })).status, 200);
  });

  it("deletes switched off kiosks with their store, but not while one is switched on", async () => {
    // Store A2 has nothing else in it
    const made = await makeKiosk(undefined, world.storeA2);
    const refused = await call("DELETE", `/stores/${world.storeA2}`, { token: world.a.owner.token });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /kiosk/);
    await call("POST", `/stores/${world.storeA2}/kiosks/${made.kiosk.deviceId}/revoke`, { token: world.a.owner.token, body: {} });
    // A2 still has a template, so the delete waits for that
    const stillTemplate = await call("DELETE", `/stores/${world.storeA2}`, { token: world.a.owner.token });
    assert.equal(stillTemplate.status, 409);
    assert.ok(dynamo.get(`STORE#${world.storeA2}`, `KIOSK#${made.kiosk.deviceId}`), "the kiosk record stays while the store stays");
    for (const item of dynamo.partition(`STORE#${world.storeA2}`, "TEMPLATE#")) dynamo.remove(String(item.PK), String(item.SK));
    const deleted = await call("DELETE", `/stores/${world.storeA2}`, { token: world.a.owner.token });
    assert.equal(deleted.status, 204, deleted.text);
    assert.deepEqual(dynamo.partition(`STORE#${world.storeA2}`), []);
  });

  it("pauses a kiosk after 20 wrong PINs over everyone", async () => {
    const people: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const staffId = seedStaff(world.a, world.storeA1, { fullName: `Person ${index}` });
      await setPin(staffId, "4821");
      people.push(staffId);
    }
    const made = await makeKiosk();
    let last = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      last = await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: people[attempt % 5]!, pin: "9999" });
    }
    assert.equal(last!.status, 423);
    assert.equal(last!.body.reason, "kioskLocked");
    const other = await makeKiosk(undefined, undefined, "Back room");
    // Every one of them is locked by now (4 wrong each), but the pause is on the first kiosk
    const paused = await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "4821" });
    assert.equal(paused.body.reason, "kioskLocked");
    assert.equal((await kioskCall("POST", "/kiosk/check-pin", other.key, { staffId: people[0]!, pin: "4821" })).status, 200);
  });

  it("answers a person with no PIN, a deleted person and odd bodies plainly", async () => {
    const made = await makeKiosk();
    const noPin = await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffA1, pin: "4821" });
    assert.equal(noPin.status, 404);
    assert.equal(noPin.body.reason, "noPin");
    for (const body of [{}, { staffId: "x", pin: "4821" }, { staffId: world.staffA1, pin: "12" }, { staffId: world.staffA1, pin: 4821 }, { staffId: world.staffA1, pin: "4821", extra: 1 }]) {
      const reply = await kioskCall("POST", "/kiosk/check-pin", made.key, body);
      assert.equal(reply.status, 400, JSON.stringify(body));
    }
    const broken = await call("POST", "/kiosk/check-pin", { rawBody: "{nope", headers: { [KIOSK_HEADER]: made.key } });
    assert.equal(broken.status, 400);
    // Another store's person through this kiosk
    const elsewhere = await kioskCall("POST", "/kiosk/check-pin", made.key, { staffId: world.staffB1, pin: "4821" });
    assert.equal(elsewhere.status, 404);
  });

  it("removes a person's PIN with them, and clearing a PIN twice is fine", async () => {
    await setPin(world.staffA1Other, "4821");
    const deleted = await call("DELETE", `/stores/${world.storeA1}/staff/${world.staffA1Other}`, { token: world.a.owner.token });
    assert.equal(deleted.status, 204, deleted.text);
    assert.equal(dynamo.get(`STORE#${world.storeA1}`, `PIN#${world.staffA1Other}`), undefined);
    await setPin(world.staffA1, "4821");
    for (let round = 0; round < 2; round += 1) {
      const cleared = await call("DELETE", `/stores/${world.storeA1}/pins/${world.staffA1}`, { token: world.managerA1.token });
      assert.equal(cleared.status, 204);
    }
    assert.equal(dynamo.get(`STORE#${world.storeA1}`, `PIN#${world.staffA1}`), undefined);
  });
});

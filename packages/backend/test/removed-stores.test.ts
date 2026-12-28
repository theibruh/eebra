import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ProvisionedThroughputExceededException } from "@aws-sdk/client-dynamodb";
import { TooManyRequestsException } from "@aws-sdk/client-cognito-identity-provider";
import {
  call,
  cognito,
  dynamo,
  resetWorld,
  seedManager,
  seedStaff,
  seedStaffLogin,
  seedStore,
  startServer,
  stopServer,
  takeErrors,
  today,
} from "./harness.ts";
import { buildWorld, type World } from "./world.ts";
import { allRoutes } from "./routes-table.ts";

// Removing a store (hidden everywhere, nothing deleted), restoring it, and deleting it for good in parts.

const DAY = 24 * 60 * 60 * 1000;
const KIOSK_HEADER = "x-eebra-kiosk";
const NAME = "A one";

function snapshot(): string {
  return JSON.stringify(dynamo.all().sort((l, r) => `${l.PK}|${l.SK}`.localeCompare(`${r.PK}|${r.SK}`)));
}

// The change in a transaction comes first, with its history record after it
type Writes = { Update?: { UpdateExpression?: string }; Delete?: { Key: { SK: string } } }[];
function updateIn(input: Record<string, unknown>): string {
  return String((input.TransactItems as Writes | undefined)?.[0]?.Update?.UpdateExpression ?? "");
}
function deletesKey(prefix: string) {
  return (input: Record<string, unknown>) => ((input.TransactItems as Writes | undefined) ?? []).some((item) => item.Delete?.Key.SK.startsWith(prefix));
}

describe("removed stores", () => {
  let world: World;
  let owner: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    world = buildWorld();
    owner = world.a.owner.token;
    setStore(world.storeA1, { jurisdiction: "NSW" });
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const storeItem = (storeId = world.storeA1) => dynamo.get(`ORG#${world.a.orgId}`, `STORE#${storeId}`);
  function setStore(storeId: string, fields: Record<string, unknown>) {
    dynamo.put({ ...storeItem(storeId)!, ...fields });
  }
  const act = (action: "remove" | "restore" | "delete", body: unknown = {}, storeId = world.storeA1, token = owner) =>
    call("POST", `/stores/${storeId}/${action}`, { token, body });
  const removedList = async () => (await call("GET", "/stores/removed", { token: owner })).body.stores as Record<string, any>[];
  const user = (userId: string) => dynamo.get(`ORG#${world.a.orgId}`, `USER#${userId}`);
  const staffCount = () => dynamo.get(`ORG#${world.a.orgId}`, "META")!.staffAccountCount;

  // Removed this long ago, as if the wait had passed
  async function removeStore(ago = 10 * 60 * 1000, storeId = world.storeA1) {
    const reply = await act("remove", {}, storeId);
    assert.equal(reply.status, 200, reply.text);
    setStore(storeId, { removedAt: new Date(Date.now() - ago).toISOString() });
  }

  function addClockRecord(storeId = world.storeA1) {
    dynamo.put({ PK: `STORE#${storeId}`, SK: `TIME#2026-12-07#${world.staffA1}#01ARZ3NDEKTSV4RRFFQ69G5FAV`, orgId: world.a.orgId, storeId, status: "closed" });
  }

  function addShifts(count: number, storeId = world.storeA1) {
    for (let index = 0; index < count; index += 1) {
      dynamo.put({ PK: `STORE#${storeId}`, SK: `ROSTER#2026-01-05#SHIFT#${String(index).padStart(5, "0")}`, orgId: world.a.orgId, storeId });
    }
  }

  // Calls delete again until it says done, like the website does
  async function deleteToTheEnd(storeId = world.storeA1, name = NAME, ceiling = 50) {
    let removed = 0;
    for (let step = 1; step <= ceiling; step += 1) {
      const reply = await act("delete", { confirmName: name }, storeId);
      assert.equal(reply.status, 200, reply.text);
      removed += reply.body.removedCount;
      if (reply.body.done) return { steps: step, removed };
    }
    throw new Error("The delete never finished");
  }

  async function kioskKey(storeId = world.storeA1) {
    const made = await call("POST", `/stores/${storeId}/kiosks`, { token: owner, body: { label: "Front" } });
    assert.equal(made.status, 201, made.text);
    return { key: made.body.key as string, deviceId: made.body.kiosk.deviceId as string };
  }

  describe("remove", () => {
    it("hides the store, says who and when, deletes nothing and switches its kiosks off", async () => {
      const { deviceId } = await kioskKey();
      const itemsBefore = dynamo.partition(`STORE#${world.storeA1}`).length;
      const reply = await act("remove");
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.store.name, NAME);
      assert.equal(reply.body.store.removedByEmail, world.a.owner.email);
      assert.equal(reply.body.store.hasClockRecords, false);
      assert.equal(reply.body.store.canDeleteNow, true);
      assert.ok(Math.abs(Date.parse(reply.body.store.removedAt) - Date.now()) < 5000);
      assert.equal(dynamo.partition(`STORE#${world.storeA1}`).length, itemsBefore);
      const kiosk = dynamo.get(`STORE#${world.storeA1}`, `KIOSK#${deviceId}`)!;
      assert.ok(kiosk.revokedAt);
      assert.equal(kiosk.revokedByEmail, world.a.owner.email);
      const history = dynamo.partition(`ORG#${world.a.orgId}`).filter((item) => String(item.SK).startsWith("ACTIVITY#"));
      assert.equal(history.filter((item) => item.action === "kiosk.off" && item.storeId === world.storeA1).length, 1);
      assert.deepEqual((await removedList()).map((store) => store.storeId), [world.storeA1]);
    });

    it("keeps the first removal's time when asked twice, and finishes switching kiosks off", async () => {
      const first = await act("remove");
      const { deviceId } = await (async () => {
        // A kiosk the first try didn't get to
        dynamo.put({ PK: `STORE#${world.storeA1}`, SK: "KIOSK#LEFT", deviceId: "LEFT", revokedAt: null });
        return { deviceId: "LEFT" };
      })();
      const second = await act("remove");
      assert.equal(second.status, 200);
      assert.equal(second.body.store.removedAt, first.body.store.removedAt);
      assert.ok(dynamo.get(`STORE#${world.storeA1}`, `KIOSK#${deviceId}`)!.revokedAt);
    });

    it("keeps the first removal when two taps land together", async () => {
      let raced = false;
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand" && !raced) {
          raced = true;
          setStore(world.storeA1, { removedAt: "2026-12-01T00:00:00.000Z", removedByEmail: "first@example.com" });
        }
      });
      const reply = await act("remove");
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.store.removedByEmail, "first@example.com");
    });

    it("refuses a bad id, an unknown field and a body that isn't an object", async () => {
      assert.equal((await call("POST", "/stores/not-an-id/remove", { token: owner, body: {} })).status, 400);
      for (const action of ["remove", "restore", "delete"] as const) {
        assert.equal((await act(action, { surprise: 1 })).status, 400);
        assert.equal((await act(action, [])).status, 400);
      }
      assert.equal(storeItem()!.removedAt, undefined);
    });

    it("refuses managers, even of that store, and staff", async () => {
      await removeStore();
      const before = snapshot();
      for (const token of [world.managerA1.token, world.staffLoginA.token]) {
        assert.equal((await call("GET", "/stores/removed", { token })).status, 403);
        for (const action of ["remove", "restore", "delete"] as const) {
          assert.equal((await act(action, action === "delete" ? { confirmName: NAME } : {}, world.storeA1, token)).status, 403);
        }
      }
      assert.equal(snapshot(), before);
    });

    it("shows a stranger none of it and lets them do nothing to it", async () => {
      await removeStore();
      const before = snapshot();
      const theirs = await call("GET", "/stores/removed", { token: world.b.owner.token });
      assert.deepEqual(theirs.body.stores, []);
      for (const action of ["remove", "restore", "delete"] as const) {
        assert.equal((await act(action, action === "delete" ? { confirmName: NAME } : {}, world.storeA1, world.b.owner.token)).status, 404);
      }
      assert.equal(snapshot(), before);
    });
  });

  describe("a removed store is gone from everywhere", () => {
    it("is refused by every store scoped route, for the owner and its own manager, changing nothing", async () => {
      await removeStore();
      const before = snapshot();
      const scoped = allRoutes(world).filter((route) => route.kind === "storeScoped" || route.label === "PATCH /stores/:id");
      assert.ok(scoped.length > 30, "the sweep covers the whole table");
      for (const route of scoped) {
        const asOwner = await call(route.method, route.path, { token: owner, body: route.body });
        assert.equal(asOwner.status, 410, `${route.label} as owner gave ${asOwner.status}: ${asOwner.text}`);
        const asManager = await call(route.method, route.path, { token: world.managerA1.token, body: route.body });
        assert.equal(asManager.status, route.kind === "ownerOnly" ? 403 : 410, `${route.label} as manager`);
      }
      assert.equal(snapshot(), before);
    });

    it("is left out of the stores list, the Dashboard and the inbox, for owner and manager", async () => {
      dynamo.put({
        PK: `STORE#${world.storeA1}`,
        SK: "NOTE#2026-12-24T00:00:00.000Z#01ARZ3NDEKTSV4RRFFQ69G5FAV",
        GSI1PK: `DECIDE#${world.storeA1}`,
        GSI1SK: "2026-12-24T00:00:00.000Z#01ARZ3NDEKTSV4RRFFQ69G5FAV",
        orgId: world.a.orgId,
        storeId: world.storeA1,
        noteId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        createdAt: "2026-12-24T00:00:00.000Z",
        kind: "unrostered",
        staffId: world.staffA1,
        fullName: "Alex Alpha",
        timeZone: "Australia/Sydney",
        timeSK: null,
        inAt: "2026-12-24T00:00:00.000Z",
        outAt: null,
        rosteredStartAt: null,
        rosteredEndAt: null,
        minutes: null,
        readBy: [],
        needsDecision: true,
      });
      assert.equal((await call("GET", "/inbox", { token: owner })).body.waitingCount, 1);
      await removeStore();
      for (const [token, left] of [[owner, [world.storeA2]], [world.managerA1.token, []]] as const) {
        const stores = await call("GET", "/stores", { token });
        assert.deepEqual(stores.body.stores.map((store: { storeId: string }) => store.storeId), left);
        const attention = await call("GET", `/attention?today=${today()}`, { token });
        assert.deepEqual(attention.body.stores.map((store: { storeId: string }) => store.storeId), left);
        const inbox = await call("GET", "/inbox", { token });
        assert.deepEqual([inbox.body.notes, inbox.body.waitingCount, inbox.body.unreadCount], [[], 0, 0]);
        const read = await call("POST", "/inbox/read", {
          token,
          body: { notes: [{ storeId: world.storeA1, createdAt: "2026-12-24T00:00:00.000Z", noteId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }] },
        });
        assert.equal(read.body.marked, 0);
      }
    });

    it("is gone from a staff member's own pages, and nothing can be sent to it", async () => {
      // Something waiting that they could otherwise cancel
      const later = new Date(Date.now() + 40 * DAY).toISOString().slice(0, 10);
      const asked = await call("POST", "/my/requests", { token: world.staffLoginA.token, body: { storeId: world.storeA1, kind: "unavailable", startDate: later, endDate: later, today: today() } });
      assert.equal(asked.status, 201, asked.text);
      const week = Object.fromEntries(["1", "2", "3", "4", "5", "6", "7"].map((day) => [day, { from: "09:00", to: "17:00" }]));
      const change = await call("POST", "/my/availability", { token: world.staffLoginA.token, body: { storeId: world.storeA1, days: week, effectiveFrom: later, today: today() } });
      assert.equal(change.status, 201, change.text);
      await removeStore();
      const before = snapshot();
      const token = world.staffLoginA.token;
      assert.deepEqual((await call("GET", "/me", { token })).body.staffPlaces, []);
      for (const route of allRoutes(world).filter((candidate) => candidate.kind === "my")) {
        const reply = await call(route.method, route.path, { token, body: route.body });
        // Asks about one store, so that store has to be there
        const namesStore = route.path.includes("storeId=");
        if (route.method === "GET" && !namesStore) {
          assert.equal(reply.status, 200, route.label);
          assert.equal(reply.text.includes(world.storeA1), false, `${route.label} still mentions the store`);
          // The bell lists news, not stores
          assert.deepEqual(route.path.startsWith("/my/notices") ? reply.body.notices : reply.body.places, [], route.label);
        } else {
          assert.equal(reply.status, 404, `${route.label}: ${reply.text}`);
        }
      }
      const cancel = await call("POST", `/my/requests/${world.storeA1}/${later}/${asked.body.requestId}/cancel`, { token, body: { today: today() } });
      assert.equal(cancel.status, 404);
      const cancelChange = await call("POST", `/my/availability/${world.storeA1}/${later}/${change.body.availabilityId}/cancel`, { token, body: { today: today() } });
      assert.equal(cancelChange.status, 404);
      assert.equal(snapshot(), before);
    });

    it("stops its kiosks at once, even one the switch off never reached", async () => {
      const { key, deviceId } = await kioskKey();
      const kiosk = dynamo.get(`STORE#${world.storeA1}`, `KIOSK#${deviceId}`)!;
      await removeStore();
      // As if switching it off had failed
      dynamo.put({ ...kiosk, revokedAt: null });
      const before = snapshot();
      for (const route of allRoutes(world).filter((candidate) => candidate.kind === "kiosk")) {
        const reply = await call(route.method, route.path, { body: route.body, headers: { [KIOSK_HEADER]: key } });
        assert.equal(reply.status, 401, route.label);
      }
      assert.equal(snapshot(), before);
    });

    it("can't be given to a manager, is not shown on one, and is kept for a restore when their stores change", async () => {
      const manager = seedManager(world.a, [world.storeA1, world.storeA2], "both");
      await removeStore();
      const invite = await call("POST", "/managers", { token: owner, body: { email: "new@example.com", storeIds: [world.storeA1] } });
      assert.equal(invite.status, 400);
      assert.match(invite.body.error, /removed/);
      const list = await call("GET", "/managers", { token: owner });
      assert.deepEqual(list.body.managers.find((row: { userId: string }) => row.userId === manager.userId).storeIds, [world.storeA2]);
      const extra = seedStore(world.a, { name: "A three" });
      const saved = await call("PATCH", `/managers/${manager.userId}`, { token: owner, body: { storeIds: [extra] } });
      assert.equal(saved.status, 200, saved.text);
      assert.deepEqual(saved.body.manager.storeIds, [extra], "the answer hides it");
      assert.deepEqual(user(manager.userId)!.storeIds, [extra, world.storeA1], "the record keeps it");
      assert.equal((await act("restore")).status, 200);
      const stores = await call("GET", "/stores", { token: manager.token });
      assert.deepEqual(stores.body.stores.map((store: { storeId: string }) => store.storeId).sort(), [extra, world.storeA1].sort());
    });

    it("saves nothing when the store is removed between an edit's read and its write", async () => {
      let raced = false;
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand" && !raced) {
          raced = true;
          setStore(world.storeA1, { removedAt: new Date().toISOString() });
        }
      });
      const reply = await call("PATCH", `/stores/${world.storeA1}`, { token: owner, body: { name: "Renamed" } });
      assert.equal(reply.status, 404);
      assert.equal(storeItem()!.name, NAME);
    });
  });

  describe("restore", () => {
    it("brings everything back exactly as it was, with kiosks left switched off", async () => {
      const itemBefore = storeItem();
      const { key } = await kioskKey();
      await removeStore();
      const reply = await act("restore");
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.store.storeId, world.storeA1);
      assert.deepEqual(storeItem(), itemBefore);
      assert.deepEqual(await removedList(), []);
      const staff = await call("GET", `/stores/${world.storeA1}/staff`, { token: world.managerA1.token });
      assert.equal(staff.status, 200);
      assert.equal(staff.body.staff.length, 2);
      assert.equal((await call("GET", "/me", { token: world.staffLoginA.token })).body.staffPlaces.length, 1);
      assert.equal((await call("GET", "/kiosk/me", { headers: { [KIOSK_HEADER]: key } })).status, 401);
    });

    it("switches off a kiosk the removal missed before the store comes back", async () => {
      await removeStore();
      dynamo.put({ PK: `STORE#${world.storeA1}`, SK: "KIOSK#LEFT", deviceId: "LEFT", revokedAt: null });
      assert.equal((await act("restore")).status, 200);
      assert.ok(dynamo.get(`STORE#${world.storeA1}`, "KIOSK#LEFT")!.revokedAt);
    });

    it("answers the same for a second tap, and never touches a store that was not removed", async () => {
      const before = snapshot();
      const reply = await act("restore");
      assert.equal(reply.status, 200);
      assert.equal(reply.body.store.name, NAME);
      assert.equal(snapshot(), before);
    });

    it("refuses once deleting has started, also when it starts at that very moment", async () => {
      await removeStore();
      setStore(world.storeA1, { deletingSince: new Date().toISOString() });
      assert.equal((await act("restore")).status, 409);
      const { deletingSince: _gone, ...item } = storeItem()!;
      dynamo.put(item);
      dynamo.onCommand((command, input) => {
        if (command === "TransactWriteCommand" && updateIn(input).startsWith("REMOVE removedAt")) setStore(world.storeA1, { deletingSince: new Date().toISOString() });
      });
      assert.equal((await act("restore")).status, 409);
      assert.ok(storeItem()!.removedAt);
    });
  });

  describe("delete for good", () => {
    it("refuses a store that was not removed first", async () => {
      const before = snapshot();
      const reply = await act("delete", { confirmName: NAME });
      assert.equal(reply.status, 409);
      assert.match(reply.body.error, /Remove the store first/);
      assert.equal(snapshot(), before);
    });

    it("needs the exact store name, checked here and not only on the website", async () => {
      await removeStore();
      const before = snapshot();
      for (const confirmName of [undefined, "", "a one", "A", "A one more", null, 5, [NAME], { name: NAME }]) {
        const reply = await act("delete", confirmName === undefined ? {} : { confirmName });
        assert.equal(reply.status, 400, `${JSON.stringify(confirmName)}: ${reply.text}`);
      }
      assert.equal(snapshot(), before);
    });

    it("deletes a store with no clock records straight away: everything in it, manager stores and sign ins", async () => {
      addShifts(30);
      await kioskKey();
      const countBefore = 5;
      dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, "META")!, staffAccountCount: countBefore });
      const both = seedManager(world.a, [world.storeA1, world.storeA2], "both");
      const otherStore = JSON.stringify(dynamo.partition(`STORE#${world.storeA2}`));
      const stranger = JSON.stringify([dynamo.partition(`ORG#${world.b.orgId}`), dynamo.partition(`STORE#${world.storeB1}`)]);
      await removeStore();
      await deleteToTheEnd();
      assert.deepEqual(dynamo.partition(`STORE#${world.storeA1}`), []);
      assert.equal(storeItem(), undefined);
      assert.deepEqual(user(both.userId)!.storeIds, [world.storeA2]);
      assert.deepEqual(user(world.managerA1.userId)!.storeIds, []);
      assert.ok(cognito.find(world.managerA1.email), "a manager keeps their sign in even with no store left");
      // The staff login's only store is gone, so it is too
      assert.equal(user(world.staffLoginA.userId), undefined);
      assert.equal(cognito.find(world.staffLoginA.email), undefined);
      assert.equal(staffCount(), countBefore - 1);
      // Nothing else moved
      assert.equal(JSON.stringify(dynamo.partition(`STORE#${world.storeA2}`)), otherStore);
      assert.equal(JSON.stringify([dynamo.partition(`ORG#${world.b.orgId}`), dynamo.partition(`STORE#${world.storeB1}`)]), stranger);
      assert.deepEqual(await removedList(), []);
      assert.equal((await act("delete", { confirmName: NAME })).status, 404);
    });

    it("only unlinks a staff login that has another store, and an owner or manager who works shifts", async () => {
      const elsewhere = seedStaff(world.a, world.storeA2, { fullName: "Alex Alpha", userId: world.staffLoginA.userId });
      const otherLink = { storeId: world.storeA2, staffId: elsewhere };
      const login = user(world.staffLoginA.userId)!;
      dynamo.put({ ...login, staffLinks: [...(login.staffLinks as unknown[]), otherLink] });
      for (const person of [world.a.owner, world.managerA1]) {
        const staffId = seedStaff(world.a, world.storeA1, { fullName: "Works too", userId: person.userId });
        dynamo.put({ ...user(person.userId)!, staffLinks: [{ storeId: world.storeA1, staffId }] });
      }
      await removeStore();
      await deleteToTheEnd();
      assert.deepEqual(user(world.staffLoginA.userId)!.staffLinks, [otherLink]);
      assert.equal(staffCount(), 0, "nobody's sign in was deleted, so the count stays");
      for (const person of [world.staffLoginA, world.a.owner, world.managerA1]) assert.ok(cognito.find(person.email), person.email);
      assert.deepEqual(user(world.a.owner.userId)!.staffLinks, []);
      assert.deepEqual(user(world.managerA1.userId)!.staffLinks, []);
      assert.equal((await call("GET", "/me", { token: owner })).status, 200);
    });

    it("clears a sign in still pointing at a Staff list entry that is already gone", async () => {
      dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, "META")!, staffAccountCount: 1 });
      dynamo.remove(`STORE#${world.storeA1}`, `STAFF#${world.staffA1}`);
      await removeStore();
      await deleteToTheEnd();
      assert.equal(user(world.staffLoginA.userId), undefined);
      assert.equal(cognito.find(world.staffLoginA.email), undefined);
      assert.equal(staffCount(), 0);
    });

    it("makes a store with clock records wait 30 days, by the server's clock", async () => {
      addClockRecord();
      await removeStore(30 * DAY - 60 * 1000);
      const listed = (await removedList())[0]!;
      assert.equal(listed.hasClockRecords, true);
      assert.equal(listed.canDeleteNow, false);
      assert.equal(Date.parse(listed.deletableFrom) - Date.parse(listed.removedAt), 30 * DAY);
      const before = snapshot();
      const early = await act("delete", { confirmName: NAME });
      assert.equal(early.status, 409);
      assert.match(early.body.error, /30 days after it was removed\. 1 day to go/);
      assert.equal(snapshot(), before);
      setStore(world.storeA1, { removedAt: new Date(Date.now() - 30 * DAY - 1000).toISOString() });
      assert.equal((await removedList())[0]!.canDeleteNow, true);
      await deleteToTheEnd();
      assert.deepEqual(dynamo.partition(`STORE#${world.storeA1}`), []);
    });

    it("starts the 30 days again when a store is restored and removed again", async () => {
      addClockRecord();
      await removeStore(40 * DAY);
      assert.equal((await act("restore")).status, 200);
      assert.equal((await act("remove")).status, 200);
      assert.equal((await act("delete", { confirmName: NAME })).status, 409);
    });

    it("waits half a minute after the removal, so a clock in on its way can't slip past or be left behind", async () => {
      await removeStore(5 * 1000);
      const reply = await act("delete", { confirmName: NAME });
      assert.equal(reply.status, 200);
      assert.equal(reply.body.done, false);
      assert.ok(reply.body.waitSeconds > 20 && reply.body.waitSeconds <= 30, String(reply.body.waitSeconds));
      assert.equal(storeItem()!.deletingSince, undefined, "nothing has started, so it can still be restored");
      // The clock in that was on its way lands, and now counts
      addClockRecord();
      setStore(world.storeA1, { removedAt: new Date(Date.now() - 60 * 1000).toISOString() });
      assert.equal((await act("delete", { confirmName: NAME })).status, 409);
    });

    it("does not start when the store was restored, or restored and removed again, at that very moment", async () => {
      await removeStore();
      let raced = false;
      dynamo.onCommand((command, input) => {
        if (command !== "TransactWriteCommand" || raced || !updateIn(input).startsWith("SET deletingSince")) return;
        raced = true;
        setStore(world.storeA1, { removedAt: new Date().toISOString() });
      });
      const reply = await act("delete", { confirmName: NAME });
      assert.equal(reply.status, 409, reply.text);
      assert.equal(storeItem()!.deletingSince, undefined);
      assert.ok(dynamo.partition(`STORE#${world.storeA1}`, "STAFF#").length > 0);
    });

    it("does a bounded part per call and says there is more", async () => {
      addShifts(900);
      dynamo.pageCap = 1000;
      await removeStore();
      const first = await act("delete", { confirmName: NAME });
      assert.equal(first.body.done, false);
      assert.ok(first.body.removedCount >= 400 && first.body.removedCount <= 500, String(first.body.removedCount));
      assert.ok(storeItem()!.deletingSince);
      const listed = (await removedList())[0]!;
      assert.equal(listed.deletingByEmail, world.a.owner.email);
      assert.equal(listed.canDeleteNow, true);
      // Carrying on needs no name: there is no way back anyway
      const second = await act("delete", {});
      assert.equal(second.status, 200, second.text);
      const rest = await deleteToTheEnd();
      assert.ok(rest.steps <= 3);
      assert.equal(storeItem(), undefined);
    });

    it("removes many sign ins over several calls and counts each one once", async () => {
      dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, "META")!, staffAccountCount: 26 });
      const logins = [world.staffLoginA];
      for (let index = 0; index < 24; index += 1) {
        const staffId = seedStaff(world.a, world.storeA1, { fullName: `Person ${index}` });
        logins.push(seedStaffLogin(world.a, { storeId: world.storeA1, staffId }));
      }
      await removeStore();
      const { steps } = await deleteToTheEnd();
      assert.ok(steps >= 3);
      assert.equal(staffCount(), 1);
      for (const login of logins) assert.equal(cognito.find(login.email), undefined);
    });

    it("picks up items the table was too busy to delete", async () => {
      addShifts(60);
      await removeStore();
      dynamo.busyBatchWrites = 3;
      const first = await act("delete", { confirmName: NAME });
      assert.equal(first.body.done, false);
      assert.ok(first.body.waitSeconds > 0);
      await deleteToTheEnd();
      assert.deepEqual(dynamo.partition(`STORE#${world.storeA1}`), []);
    });

    it("asks to wait, not an error, when the table or the sign in service says slow down", async () => {
      await removeStore();
      dynamo.failNext("BatchWriteCommand", new ProvisionedThroughputExceededException({ message: "slow", $metadata: {} }));
      cognito.failNext("AdminDeleteUserCommand", new TooManyRequestsException({ message: "slow", $metadata: {} }));
      for (let turn = 0; turn < 2; turn += 1) {
        const reply = await act("delete", { confirmName: NAME });
        assert.equal(reply.status, 200, reply.text);
        assert.equal(reply.body.done, false);
        assert.ok(reply.body.waitSeconds > 0);
      }
      await deleteToTheEnd();
      assert.equal(cognito.find(world.staffLoginA.email), undefined);
    });

    it("finishes after a call dies half way, at every kind of write", async () => {
      // Taking a sign in away, emptying the store, and the store item itself
      for (const [command, match] of [
        ["TransactWriteCommand", deletesKey("USER#")],
        ["BatchWriteCommand", () => true],
        ["TransactWriteCommand", deletesKey("STORE#")],
      ] as const) {
        resetWorld();
        world = buildWorld();
        owner = world.a.owner.token;
        dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, "META")!, staffAccountCount: 1 });
        addShifts(20);
        await removeStore();
        dynamo.failNext(command, new Error("the call was cut off"), match);
        const cut = await act("delete", { confirmName: NAME });
        assert.equal(cut.status, 500, command);
        assert.equal(takeErrors().length, 1);
        assert.equal((await removedList())[0]!.deletingSince !== null, true, "still listed, so it can be carried on");
        assert.equal((await act("restore")).status, 409);
        await deleteToTheEnd();
        assert.deepEqual(dynamo.partition(`STORE#${world.storeA1}`), []);
        assert.equal(storeItem(), undefined);
        assert.equal(staffCount(), 0, `the count is right after ${command} failed`);
        assert.equal(cognito.find(world.staffLoginA.email), undefined);
      }
    });

    it("leaves a new login alone when a cut off delete is carried on after the same email was invited again", async () => {
      await removeStore();
      dynamo.failNext("TransactWriteCommand", new Error("the call was cut off"), deletesKey("USER#"));
      assert.equal((await act("delete", { confirmName: NAME })).status, 500);
      takeErrors();
      assert.equal(cognito.find(world.staffLoginA.email), undefined, "the old login went before the cut");
      // The same person is invited at another store before anyone carries on
      const staffId = seedStaff(world.a, world.storeA2);
      const invited = await call("POST", `/stores/${world.storeA2}/staff/${staffId}/access`, { token: owner, body: { email: world.staffLoginA.email } });
      assert.equal(invited.status, 201, invited.text);
      const fresh = cognito.find(world.staffLoginA.email)!;
      await deleteToTheEnd();
      assert.equal(cognito.find(world.staffLoginA.email)?.sub, fresh.sub);
      assert.ok(user(fresh.sub));
      assert.equal(user(world.staffLoginA.userId), undefined);
    });

    it("is safe in two tabs at once", async () => {
      addShifts(300);
      dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, "META")!, staffAccountCount: 1 });
      await removeStore();
      const tab = async () => {
        for (let step = 0; step < 50; step += 1) {
          const reply = await act("delete", { confirmName: NAME });
          // The other tab finished it
          if (reply.status === 404) return;
          assert.equal(reply.status, 200, reply.text);
          if (reply.body.done) return;
        }
        throw new Error("never finished");
      };
      await Promise.all([tab(), tab()]);
      assert.deepEqual(dynamo.partition(`STORE#${world.storeA1}`), []);
      assert.equal(storeItem(), undefined);
      assert.equal(staffCount(), 0);
    });

    it("keeps a store the owner gives a manager at that very moment", async () => {
      const extra = seedStore(world.a, { name: "A three" });
      await removeStore();
      let raced = false;
      dynamo.onCommand((command, input) => {
        if (command !== "UpdateCommand" || raced || !String(input.UpdateExpression).startsWith("SET storeIds")) return;
        raced = true;
        dynamo.put({ ...user(world.managerA1.userId)!, storeIds: [world.storeA1, extra] });
      });
      await deleteToTheEnd();
      assert.deepEqual(user(world.managerA1.userId)!.storeIds, [extra]);
    });

    it("deletes nothing more once a store with the same name is all that is left", async () => {
      const twin = seedStore(world.a, { name: NAME });
      seedStaff(world.a, twin);
      const twinBefore = JSON.stringify(dynamo.partition(`STORE#${twin}`));
      await removeStore();
      await deleteToTheEnd();
      assert.equal(JSON.stringify(dynamo.partition(`STORE#${twin}`)), twinBefore);
      assert.ok(storeItem(twin));
    });
  });
});

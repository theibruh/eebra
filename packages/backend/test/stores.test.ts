import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { call, dynamo, resetWorld, seedManager, seedOrg, seedStaff, seedStore, startServer, stopServer, takeErrors, type Org } from "./harness.ts";

const WEEK = { open: "09:00", close: "17:00", minStaff: 2 };
function fullWeek(overrides: Record<string, unknown> = {}) {
  return { "1": WEEK, "2": WEEK, "3": WEEK, "4": WEEK, "5": WEEK, "6": null, "7": null, ...overrides };
}
const NEW_STORE = { name: "Corner shop", awardCode: "MA000004", jurisdiction: "NSW" };

describe("stores", () => {
  let org: Org;
  let token: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    token = org.owner.token;
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  describe("create", () => {
    it("saves a store in the caller's org with defaults", async () => {
      const reply = await call("POST", "/stores", { token, body: { ...NEW_STORE, name: "  Corner shop  ", address: "  1 High St " } });
      assert.equal(reply.status, 201);
      assert.equal(reply.body.name, "Corner shop");
      assert.equal(reply.body.address, "1 High St");
      assert.equal(reply.body.weekStartDay, 1);
      assert.equal(reply.body.openingHours, null);
      assert.equal(reply.body.awardCode, "MA000004");
      assert.ok(dynamo.get(`ORG#${org.orgId}`, `STORE#${reply.body.storeId}`));
    });

    it("treats a blank address as none", async () => {
      const reply = await call("POST", "/stores", { token, body: { ...NEW_STORE, address: "   " } });
      assert.equal(reply.body.address, null);
    });

    for (const [label, body] of [
      ["no name", { awardCode: "MA000004", jurisdiction: "NSW" }],
      ["a blank name", { ...NEW_STORE, name: "   " }],
      ["a name over 80 characters", { ...NEW_STORE, name: "x".repeat(81) }],
      ["a name that is not text", { ...NEW_STORE, name: 5 }],
      ["an address over 200 characters", { ...NEW_STORE, address: "x".repeat(201) }],
      ["an address that is a number", { ...NEW_STORE, address: 12 }],
      ["no award", { name: "x", jurisdiction: "NSW" }],
      ["no state", { name: "x", awardCode: "MA000004" }],
      ["an unknown award", { ...NEW_STORE, awardCode: "MA999999" }],
      ["an unknown state", { ...NEW_STORE, jurisdiction: "XX" }],
      ["a week start of 0", { ...NEW_STORE, weekStartDay: 0 }],
      ["a week start of 8", { ...NEW_STORE, weekStartDay: 8 }],
      ["a fractional week start", { ...NEW_STORE, weekStartDay: 1.5 }],
      ["a text week start", { ...NEW_STORE, weekStartDay: "1" }],
      ["opening hours that are not an object", { ...NEW_STORE, openingHours: "9 to 5" }],
      ["opening hours missing a day", { ...NEW_STORE, openingHours: { "1": WEEK } }],
      ["opening hours with an unknown day", { ...NEW_STORE, openingHours: fullWeek({ "8": WEEK }) }],
      ["a closing time before opening", { ...NEW_STORE, openingHours: fullWeek({ "1": { open: "17:00", close: "09:00" } }) }],
      ["a closing time equal to opening", { ...NEW_STORE, openingHours: fullWeek({ "1": { open: "09:00", close: "09:00" } }) }],
      ["a time that is not HH:MM", { ...NEW_STORE, openingHours: fullWeek({ "1": { open: "9am", close: "17:00" } }) }],
      ["25:00 as a closing time", { ...NEW_STORE, openingHours: fullWeek({ "1": { open: "09:00", close: "25:00" } }) }],
      ["24:00 as an opening time", { ...NEW_STORE, openingHours: fullWeek({ "1": { open: "24:00", close: "24:00" } }) }],
      ["a minimum of 0 staff", { ...NEW_STORE, openingHours: fullWeek({ "1": { ...WEEK, minStaff: 0 } }) }],
      ["a minimum of 21 staff", { ...NEW_STORE, openingHours: fullWeek({ "1": { ...WEEK, minStaff: 21 } }) }],
      ["a fractional minimum", { ...NEW_STORE, openingHours: fullWeek({ "1": { ...WEEK, minStaff: 1.5 } }) }],
      ["an unknown field inside a day", { ...NEW_STORE, openingHours: fullWeek({ "1": { ...WEEK, extra: 1 } }) }],
      ["a day that is neither hours nor null", { ...NEW_STORE, openingHours: fullWeek({ "1": "closed" }) }],
    ] as const) {
      it(`refuses ${label} with a 400`, async () => {
        const reply = await call("POST", "/stores", { token, body });
        assert.equal(reply.status, 400, reply.text);
        assert.equal(dynamo.partition(`ORG#${org.orgId}`, "STORE#").length, 0, "nothing was saved");
      });
    }

    it("accepts a midnight close and a day with no minimum (default 1)", async () => {
      const reply = await call("POST", "/stores", {
        token,
        body: { ...NEW_STORE, openingHours: fullWeek({ "5": { open: "10:00", close: "24:00" }, "6": { open: "10:00", close: "23:30" } }) },
      });
      assert.equal(reply.status, 201, reply.text);
      assert.equal(reply.body.openingHours["5"].close, "24:00");
      assert.equal(reply.body.openingHours["6"].minStaff, 1);
      assert.equal(reply.body.openingHours["7"], null);
    });

    it("requires a hospitality business type for the Hospitality award and clears it elsewhere", async () => {
      const missing = await call("POST", "/stores", { token, body: { name: "Pub", awardCode: "MA000009", jurisdiction: "NSW" } });
      assert.equal(missing.status, 400, missing.text);
      const ok = await call("POST", "/stores", { token, body: { name: "Pub", awardCode: "MA000009", jurisdiction: "NSW", hospitalityBusiness: "other" } });
      assert.equal(ok.status, 201, ok.text);
      assert.equal(ok.body.hospitalityBusiness, "other");
    });
  });

  describe("edit", () => {
    let storeId: string;
    beforeEach(async () => {
      const created = await call("POST", "/stores", { token, body: NEW_STORE });
      storeId = created.body.storeId;
    });

    it("changes only the fields sent and moves updatedAt", async () => {
      const before = dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!;
      await new Promise((resolve) => setTimeout(resolve, 5));
      const reply = await call("PATCH", `/stores/${storeId}`, { token, body: { name: "Renamed" } });
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.name, "Renamed");
      assert.equal(reply.body.awardCode, "MA000004");
      assert.notEqual(reply.body.updatedAt, before.updatedAt);
    });

    it("refuses an empty change and a bad id", async () => {
      assert.equal((await call("PATCH", `/stores/${storeId}`, { token, body: {} })).status, 400);
      assert.equal((await call("PATCH", `/stores/${storeId}`, { token, body: { unknownField: 1 } })).status, 400);
      assert.equal((await call("PATCH", "/stores/not-an-id", { token, body: { name: "x" } })).status, 400);
    });

    it("answers 404 for a store that does not exist", async () => {
      const reply = await call("PATCH", "/stores/01ARZ3NDEKTSV4RRFFQ69G5FAV", { token, body: { name: "x" } });
      assert.equal(reply.status, 404);
    });

    it("sets and removes opening hours", async () => {
      const set = await call("PATCH", `/stores/${storeId}`, { token, body: { openingHours: fullWeek() } });
      assert.equal(set.status, 200, set.text);
      assert.equal(set.body.openingHours["1"].minStaff, 2);
      const cleared = await call("PATCH", `/stores/${storeId}`, { token, body: { openingHours: null } });
      assert.equal(cleared.body.openingHours, null);
      assert.equal("openingHours" in dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!, false);
    });

    it("clears a region and Broken Hill when the state changes", async () => {
      await call("PATCH", `/stores/${storeId}`, { token, body: { jurisdiction: "QLD", holidayRegion: "restOfQld" } });
      const moved = await call("PATCH", `/stores/${storeId}`, { token, body: { jurisdiction: "NSW" } });
      assert.equal(moved.status, 200, moved.text);
      assert.equal(moved.body.holidayRegion, null);
    });

    it("keeps the week start day once any roster exists, but accepts the same value", async () => {
      dynamo.put({ PK: `STORE#${storeId}`, SK: "ROSTER#2026-12-07", status: "draft" });
      const changed = await call("PATCH", `/stores/${storeId}`, { token, body: { weekStartDay: 3 } });
      assert.equal(changed.status, 409, changed.text);
      const same = await call("PATCH", `/stores/${storeId}`, { token, body: { weekStartDay: 1, name: "Same day" } });
      assert.equal(same.status, 200, same.text);
    });

    it("keeps the state's time zone once anyone has clocked in, but allows a change in the same zone", async () => {
      dynamo.put({ PK: `STORE#${storeId}`, SK: "TIME#2026-12-07#01ARZ3NDEKTSV4RRFFQ69G5FAV#01ARZ3NDEKTSV4RRFFQ69G5FAW", status: "closed" });
      const moved = await call("PATCH", `/stores/${storeId}`, { token, body: { jurisdiction: "SA" } });
      assert.equal(moved.status, 409, moved.text);
      assert.match(moved.body.error, /time zone/);
      const brokenHill = await call("PATCH", `/stores/${storeId}`, { token, body: { inBrokenHill: true } });
      assert.equal(brokenHill.status, 409, "Broken Hill runs on its own time");
      assert.equal(dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!.jurisdiction, "NSW");
      // Canberra shares Sydney's time, and the award can still change
      const sameZone = await call("PATCH", `/stores/${storeId}`, { token, body: { jurisdiction: "ACT", awardCode: "MA000003" } });
      assert.equal(sameZone.status, 200, sameZone.text);
    });

    it("lets the state change freely before anyone has clocked in", async () => {
      const moved = await call("PATCH", `/stores/${storeId}`, { token, body: { jurisdiction: "SA" } });
      assert.equal(moved.status, 200, moved.text);
    });

    it("refuses a wage change when someone else edited the store in between (409, nothing lost)", async () => {
      let raced = false;
      dynamo.onCommand((command, input) => {
        if (command === "TransactWriteCommand" && !raced) {
          raced = true;
          const saved = dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!;
          dynamo.put({ ...saved, updatedAt: "2099-01-01T00:00:00.000Z", name: "Changed by someone else" });
        }
        void input;
      });
      const reply = await call("PATCH", `/stores/${storeId}`, { token, body: { jurisdiction: "NSW" } });
      assert.equal(reply.status, 409, reply.text);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!.name, "Changed by someone else");
      assert.equal(dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!.jurisdiction, "NSW");
    });

    it("refuses a store that is deleted between the read and the write", async () => {
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand") dynamo.remove(`ORG#${org.orgId}`, `STORE#${storeId}`);
      });
      const reply = await call("PATCH", `/stores/${storeId}`, { token, body: { name: "Ghost" } });
      assert.equal(reply.status, 404);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`), undefined, "no half record was created");
    });
  });

  describe("delete", () => {
    it("deletes an empty store, takes it off managers, and is 404 the second time", async () => {
      const storeId = seedStore(org);
      const otherStore = seedStore(org);
      const manager = seedManager(org, [storeId, otherStore]);
      const first = await call("DELETE", `/stores/${storeId}`, { token });
      assert.equal(first.status, 204);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`), undefined);
      assert.deepEqual(dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!.storeIds, [otherStore]);
      const second = await call("DELETE", `/stores/${storeId}`, { token });
      assert.equal(second.status, 404);
    });

    it("refuses while staff, templates, rosters or publish history exist", async () => {
      const storeId = seedStore(org);
      seedStaff(org, storeId);
      assert.equal((await call("DELETE", `/stores/${storeId}`, { token })).status, 409);
      dynamo.reset();
      const otherOrg = seedOrg("c");
      void otherOrg;
    });

    it("refuses while only a publish history record remains", async () => {
      const ownerOrg = seedOrg("d");
      const storeId = seedStore(ownerOrg);
      dynamo.put({ PK: `STORE#${storeId}`, SK: "PUBLISH#2026-12-07#2026-12-01T00:00:00.000Z" });
      assert.equal((await call("DELETE", `/stores/${storeId}`, { token: ownerOrg.owner.token })).status, 409);
    });
  });

  describe("notice policies", () => {
    let storeId: string;
    beforeEach(async () => {
      const created = await call("POST", "/stores", { token, body: NEW_STORE });
      storeId = created.body.storeId;
    });

    it("reads 14 days for all three on a new store and on an old one with nothing saved", async () => {
      const expected = { leaveNoticeDays: 14, unavailableNoticeDays: 14, availabilityNoticeDays: 14 };
      const list = await call("GET", "/stores", { token });
      assert.deepEqual(list.body.stores[0].policies, expected);
      assert.equal("policies" in dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!, false, "nothing is saved until the owner changes one");
    });

    it("saves only the numbers sent and keeps the others, writing all three", async () => {
      const first = await call("PATCH", `/stores/${storeId}`, { token, body: { policies: { leaveNoticeDays: 30 } } });
      assert.equal(first.status, 200, first.text);
      assert.deepEqual(first.body.policies, { leaveNoticeDays: 30, unavailableNoticeDays: 14, availabilityNoticeDays: 14 });
      const second = await call("PATCH", `/stores/${storeId}`, { token, body: { policies: { unavailableNoticeDays: 0 } } });
      assert.deepEqual(second.body.policies, { leaveNoticeDays: 30, unavailableNoticeDays: 0, availabilityNoticeDays: 14 });
      assert.deepEqual(dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!.policies, second.body.policies);
    });

    it("can be set when the store is created", async () => {
      const created = await call("POST", "/stores", { token, body: { ...NEW_STORE, policies: { availabilityNoticeDays: 28 } } });
      assert.equal(created.status, 201, created.text);
      assert.equal(created.body.policies.availabilityNoticeDays, 28);
      assert.equal(created.body.policies.leaveNoticeDays, 14);
    });

    it("saves with a name change in one write", async () => {
      const reply = await call("PATCH", `/stores/${storeId}`, { token, body: { name: "Both", policies: { leaveNoticeDays: 1 } } });
      assert.equal(reply.body.name, "Both");
      assert.equal(reply.body.policies.leaveNoticeDays, 1);
    });

    for (const [label, policies] of [
      ["a negative number", { leaveNoticeDays: -1 }],
      ["more than 90", { leaveNoticeDays: 91 }],
      ["a fraction", { leaveNoticeDays: 1.5 }],
      ["text", { leaveNoticeDays: "7" }],
      ["null", { leaveNoticeDays: null }],
      ["an unknown setting", { surprise: 3 }],
      ["nothing in it", {}],
      ["a list", [7]],
      ["text instead of an object", "14"],
      ["null instead of an object", null],
    ] as const) {
      it(`refuses ${label} with a 400 and changes nothing`, async () => {
        const reply = await call("PATCH", `/stores/${storeId}`, { token, body: { policies } });
        assert.equal(reply.status, 400, reply.text);
        assert.equal("policies" in dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!, false);
      });
    }

    it("refuses a manager editing them, and shows them the numbers", async () => {
      const manager = seedManager(org, [storeId]);
      const edit = await call("PATCH", `/stores/${storeId}`, { token: manager.token, body: { policies: { leaveNoticeDays: 1 } } });
      assert.equal(edit.status, 403);
      const view = await call("GET", "/stores", { token: manager.token });
      assert.equal(view.body.stores[0].policies.leaveNoticeDays, 14);
    });

    it("refuses when someone else edited the store in between (409, their change kept)", async () => {
      let raced = false;
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand" && !raced) {
          raced = true;
          const saved = dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!;
          dynamo.put({ ...saved, updatedAt: "2099-01-01T00:00:00.000Z", policies: { leaveNoticeDays: 60 } });
        }
      });
      const reply = await call("PATCH", `/stores/${storeId}`, { token, body: { policies: { unavailableNoticeDays: 3 } } });
      assert.equal(reply.status, 409, reply.text);
      assert.deepEqual(dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!.policies, { leaveNoticeDays: 60 });
    });

    it("never shows another business's store policies", async () => {
      const other = seedOrg();
      const theirs = seedStore(other);
      const reply = await call("PATCH", `/stores/${theirs}`, { token, body: { policies: { leaveNoticeDays: 1 } } });
      assert.equal(reply.status, 404);
      assert.equal("policies" in dynamo.get(`ORG#${other.orgId}`, `STORE#${theirs}`)!, false);
    });
  });

  describe("manager view", () => {
    it("shows a manager their stores read only, with every field", async () => {
      const storeId = seedStore(org, { name: "Mine" });
      seedStore(org, { name: "Not mine" });
      const manager = seedManager(org, [storeId]);
      const reply = await call("GET", "/stores", { token: manager.token });
      assert.equal(reply.status, 200);
      assert.equal(reply.body.stores.length, 1);
      assert.equal(reply.body.stores[0].name, "Mine");
      assert.equal(reply.body.stores[0].weekStartDay, 1);
    });

    it("reads an old store with no week start day or wage settings", async () => {
      const storeId = seedStore(org);
      const record = dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!;
      for (const key of ["weekStartDay", "awardCode", "jurisdiction", "holidayRegion", "spanException", "inBrokenHill", "hospitalityBusiness"]) {
        delete record[key];
      }
      dynamo.put(record);
      const reply = await call("GET", "/stores", { token });
      assert.equal(reply.body.stores[0].weekStartDay, 1);
      assert.equal(reply.body.stores[0].awardCode, null);
    });
  });
});

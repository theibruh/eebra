import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addDaysTo,
  call,
  dynamo,
  resetWorld,
  seedManager,
  seedOrg,
  seedStaff,
  seedStaffLogin,
  seedStore,
  startServer,
  stopServer,
  takeErrors,
  today,
  type Login,
  type Org,
} from "./harness.ts";

const TODAY = today();
const FAR = addDaysTo(TODAY, 40);
const SOON = addDaysTo(TODAY, 3);
const WORKING = { from: "09:00", to: "17:00" };
const DAYS = { "1": WORKING, "2": WORKING, "3": WORKING, "4": WORKING, "5": WORKING, "6": null, "7": null };

describe("staff availability", () => {
  let org: Org;
  let storeId: string;
  let staffId: string;
  let otherStaffId: string;
  let staff: Login;
  let otherStaff: Login;
  let manager: Login;

  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    storeId = seedStore(org, { name: "Corner" });
    staffId = seedStaff(org, storeId, { fullName: "Alex Alpha" });
    otherStaffId = seedStaff(org, storeId, { fullName: "Bo Beta" });
    staff = seedStaffLogin(org, { storeId, staffId }, "alex");
    otherStaff = seedStaffLogin(org, { storeId, staffId: otherStaffId }, "bo");
    manager = seedManager(org, [storeId]);
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const body = (fields: Record<string, unknown> = {}) => ({ storeId, days: DAYS, effectiveFrom: FAR, today: TODAY, ...fields });
  const submit = (fields: Record<string, unknown> = {}, who: Login = staff) => call("POST", "/my/availability", { token: who.token, body: body(fields) });
  const overview = (who: Login = manager) => call("GET", `/stores/${storeId}/availability?today=${TODAY}`, { token: who.token });
  const decide = (change: { staffId: string; effectiveFrom: string; availabilityId: string }, fields: Record<string, unknown>, who: Login = manager) =>
    call("POST", `/stores/${storeId}/availability/${change.staffId}/${change.effectiveFrom}/${change.availabilityId}/decision`, { token: who.token, body: fields });
  const setFor = (fields: Record<string, unknown> = {}, who: Login = manager) =>
    call("POST", `/stores/${storeId}/availability`, { token: who.token, body: { staffId, days: DAYS, effectiveFrom: FAR, today: TODAY, ...fields } });

  describe("a staff member submits", () => {
    it("saves a pending change for their own person with the notice they gave", async () => {
      const reply = await submit({ note: " Uni on Saturdays " });
      assert.equal(reply.status, 201, reply.text);
      assert.equal(reply.body.status, "pending");
      assert.equal(reply.body.staffId, staffId);
      assert.equal(reply.body.shortNotice, false);
      assert.equal(reply.body.daysGiven, 40);
      assert.equal(reply.body.daysRequired, 14);
      assert.equal(reply.body.note, "Uni on Saturdays");
      assert.equal(reply.body.createdByManager, false);
      const saved = dynamo.get(`STORE#${storeId}`, `AVAIL#${staffId}#${FAR}#${reply.body.availabilityId}`)!;
      assert.equal(saved.orgId, org.orgId);
    });

    it("flags a change inside the store's notice days, using that store's number", async () => {
      const short = await submit({ effectiveFrom: SOON });
      assert.equal(short.body.shortNotice, true);
      assert.equal(short.body.daysGiven, 3);
    });

    it("always uses the person from the sign in, never one named in the body", async () => {
      const reply = await call("POST", "/my/availability", { token: staff.token, body: { ...body(), staffId: otherStaffId } });
      assert.equal(reply.status, 400);
      const bo = await submit({}, otherStaff);
      assert.equal(bo.body.staffId, otherStaffId);
    });

    it("refuses bad days, dates and notes", async () => {
      const bad: Record<string, unknown>[] = [
        { days: "all" },
        { days: { ...DAYS, "3": { from: "17:00", to: "09:00" } } },
        { days: { ...DAYS, "9": null } },
        { effectiveFrom: addDaysTo(TODAY, -1) },
        { effectiveFrom: addDaysTo(TODAY, 400) },
        { effectiveFrom: "soon" },
        { note: "x".repeat(201) },
        { storeId: "nope" },
      ];
      for (const fields of bad) assert.equal((await submit(fields)).status, 400, JSON.stringify(fields));
      assert.equal((await call("POST", "/my/availability", { token: staff.token, body: { ...body(), extra: 1 } })).status, 400);
    });

    it("refuses a store the person is not on", async () => {
      const other = seedStore(org, { name: "Elsewhere" });
      assert.equal((await submit({ storeId: other })).status, 404);
    });

    it("allows one waiting change at a time and one change per start day", async () => {
      assert.equal((await submit()).status, 201);
      const second = await submit({ effectiveFrom: addDaysTo(FAR, 7) });
      assert.equal(second.status, 409);
      assert.match(second.body.error, /waiting/);
    });

    it("lets a new change be sent once the earlier one is answered, but not on the same start day as an approved one", async () => {
      const first = await submit();
      await decide({ staffId, effectiveFrom: FAR, availabilityId: first.body.availabilityId }, { action: "approve" });
      assert.equal((await submit()).status, 409);
      assert.equal((await submit({ effectiveFrom: addDaysTo(FAR, 7) })).status, 201);
    });

    it("lets a closed change's start day be used again", async () => {
      const first = await submit();
      await decide({ staffId, effectiveFrom: FAR, availabilityId: first.body.availabilityId }, { action: "reject" });
      assert.equal((await submit()).status, 201);
    });
  });

  describe("a staff member reads and cancels", () => {
    it("sees only their own changes and the notice days of their store", async () => {
      await submit();
      await submit({}, otherStaff);
      const mine = await call("GET", "/my/availability", { token: staff.token });
      assert.equal(mine.status, 200);
      assert.equal(mine.body.changes.length, 1);
      assert.equal(mine.body.changes[0].staffId, staffId);
      assert.equal(mine.body.places[0].policies.availabilityNoticeDays, 14);
    });

    it("cancels a waiting change", async () => {
      const made = await submit();
      const reply = await call("POST", `/my/availability/${storeId}/${FAR}/${made.body.availabilityId}/cancel`, { token: staff.token, body: { today: TODAY } });
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.status, "cancelled");
      const again = await call("POST", `/my/availability/${storeId}/${FAR}/${made.body.availabilityId}/cancel`, { token: staff.token, body: { today: TODAY } });
      assert.equal(again.status, 409);
    });

    it("cannot cancel someone else's change, which looks like a missing one", async () => {
      const made = await submit();
      const reply = await call("POST", `/my/availability/${storeId}/${FAR}/${made.body.availabilityId}/cancel`, { token: otherStaff.token, body: { today: TODAY } });
      assert.equal(reply.status, 404);
    });

    it("cannot cancel an approved change that has already started", async () => {
      const made = await setFor({ effectiveFrom: TODAY, reason: "Agreed" });
      const reply = await call("POST", `/my/availability/${storeId}/${TODAY}/${made.body.availabilityId}/cancel`, { token: staff.token, body: { today: TODAY } });
      assert.equal(reply.status, 409);
      assert.match(reply.body.error, /already started/);
    });

    it("can cancel an approved change that has not started yet", async () => {
      const made = await setFor();
      const reply = await call("POST", `/my/availability/${storeId}/${FAR}/${made.body.availabilityId}/cancel`, { token: staff.token, body: { today: TODAY } });
      assert.equal(reply.status, 200);
    });
  });

  describe("managers", () => {
    it("see waiting changes with names, and approve them", async () => {
      const made = await submit();
      const list = await overview();
      assert.equal(list.status, 200);
      assert.equal(list.body.changes.length, 1);
      assert.equal(list.body.changes[0].staffName, "Alex Alpha");
      const approved = await decide({ staffId, effectiveFrom: FAR, availabilityId: made.body.availabilityId }, { action: "approve" });
      assert.equal(approved.status, 200, approved.text);
      assert.equal(approved.body.status, "approved");
      assert.equal(approved.body.override, null);
      assert.equal(approved.body.decidedByEmail, manager.email);
    });

    it("need a reason to approve a short notice change and keep it as the override", async () => {
      const made = await submit({ effectiveFrom: SOON });
      const key = { staffId, effectiveFrom: SOON, availabilityId: made.body.availabilityId };
      const refused = await decide(key, { action: "approve" });
      assert.equal(refused.status, 400);
      const approved = await decide(key, { action: "approve", reason: "Starts a new job" });
      assert.equal(approved.status, 200, approved.text);
      assert.equal(approved.body.override.reason, "Starts a new job");
      assert.equal(approved.body.override.daysRequired, 14);
      assert.equal(approved.body.override.daysGiven, 3);
      assert.equal(approved.body.override.byEmail, manager.email);
    });

    it("can reject without a reason on short notice", async () => {
      const made = await submit({ effectiveFrom: SOON });
      const reply = await decide({ staffId, effectiveFrom: SOON, availabilityId: made.body.availabilityId }, { action: "reject" });
      assert.equal(reply.status, 200);
      assert.equal(reply.body.status, "rejected");
    });

    it("cannot decide a change twice", async () => {
      const made = await submit();
      const key = { staffId, effectiveFrom: FAR, availabilityId: made.body.availabilityId };
      assert.equal((await decide(key, { action: "approve" })).status, 200);
      assert.equal((await decide(key, { action: "reject" })).status, 409);
    });

    it("can cancel an approved change", async () => {
      const made = await setFor();
      const reply = await decide({ staffId, effectiveFrom: FAR, availabilityId: made.body.availabilityId }, { action: "cancel", reason: "Mistake" });
      assert.equal(reply.status, 200);
      assert.equal(reply.body.status, "cancelled");
    });

    it("set availability for someone, approved at once, and the short notice case needs a reason", async () => {
      const ok = await setFor();
      assert.equal(ok.status, 201, ok.text);
      assert.equal(ok.body.status, "approved");
      assert.equal(ok.body.createdByManager, true);
      const short = await setFor({ effectiveFrom: SOON });
      assert.equal(short.status, 400);
      const withReason = await setFor({ effectiveFrom: SOON, reason: "Agreed at the counter" });
      assert.equal(withReason.status, 201);
      assert.equal(withReason.body.override.reason, "Agreed at the counter");
    });

    it("cannot set availability while the person has a change waiting", async () => {
      await submit();
      assert.equal((await setFor({ effectiveFrom: addDaysTo(FAR, 7) })).status, 409);
    });

    it("cannot set availability for someone not on the Staff list", async () => {
      assert.equal((await setFor({ staffId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" })).status, 404);
    });

    it("only list the pattern in force, future ones, waiting ones and recent closed ones", async () => {
      const older = await setFor({ effectiveFrom: TODAY, reason: "Agreed" });
      assert.equal(older.status, 201);
      // A newer pattern that has also started replaces it in the list
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `AVAIL#${staffId}#${TODAY}#${older.body.availabilityId}`)!, SK: `AVAIL#${staffId}#${addDaysTo(TODAY, -10)}#01ARZ3NDEKTSV4RRFFQ69G5FAV`, effectiveFrom: addDaysTo(TODAY, -10), availabilityId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" });
      await setFor({ effectiveFrom: FAR });
      const list = await overview();
      const dates = list.body.changes.map((change: { effectiveFrom: string }) => change.effectiveFrom);
      assert.deepEqual(dates, [TODAY, FAR]);
    });

    it("refuse bad input on the list and the decision", async () => {
      assert.equal((await call("GET", `/stores/${storeId}/availability?today=${TODAY}&x=1`, { token: manager.token })).status, 400);
      assert.equal((await call("GET", `/stores/${storeId}/availability`, { token: manager.token })).status, 400);
      const made = await submit();
      const key = { staffId, effectiveFrom: FAR, availabilityId: made.body.availabilityId };
      assert.equal((await decide(key, { action: "maybe" })).status, 400);
      assert.equal((await decide(key, { action: "approve", reason: "x".repeat(201) })).status, 400);
      assert.equal((await decide({ ...key, availabilityId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }, { action: "approve" })).status, 404);
    });

    it("cannot reach another business's availability", async () => {
      const made = await submit();
      const other = seedOrg();
      const outsider = seedManager(other, []);
      const reply = await call("GET", `/stores/${storeId}/availability?today=${TODAY}`, { token: outsider.token });
      assert.ok(reply.status === 403 || reply.status === 404);
      const dec = await decide({ staffId, effectiveFrom: FAR, availabilityId: made.body.availabilityId }, { action: "approve" }, outsider);
      assert.ok(dec.status === 403 || dec.status === 404);
    });
  });
});

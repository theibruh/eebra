import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ASKS_PER_DAY } from "@eebra/core/constants";
import {
  addDaysTo,
  call,
  dynamo,
  mondayOf,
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

describe("staff requests", () => {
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

  const body = (fields: Record<string, unknown> = {}) => ({
    storeId,
    kind: "annualLeave",
    startDate: FAR,
    endDate: addDaysTo(FAR, 2),
    today: TODAY,
    ...fields,
  });
  const seedShift = (who: string, date: string, extra: Record<string, unknown> = {}) => {
    const weekStart = mondayOf(date);
    dynamo.put({ PK: `STORE#${storeId}`, SK: `ROSTER#${weekStart}#SHIFT#${date}#${who}`, orgId: org.orgId, storeId, weekStart, date, staffId: who, templateId: "T", templateName: "Open", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30, createdAt: "x", updatedAt: "x", ...extra });
  };
  const submit = (fields: Record<string, unknown> = {}, who: Login = staff) => call("POST", "/my/requests", { token: who.token, body: body(fields) });
  const inbox = (query = "", who: Login = manager) => call("GET", `/stores/${storeId}/requests?today=${TODAY}${query}`, { token: who.token });
  const decide = (request: { startDate: string; requestId: string }, fields: Record<string, unknown>, who: Login = manager) =>
    call("POST", `/stores/${storeId}/requests/${request.startDate}/${request.requestId}/decision`, { token: who.token, body: fields });

  describe("a staff member submits", () => {
    it("saves a pending request for their own person with the notice they gave", async () => {
      const reply = await submit();
      assert.equal(reply.status, 201, reply.text);
      assert.equal(reply.body.status, "pending");
      assert.equal(reply.body.staffId, staffId);
      assert.equal(reply.body.shortNotice, false);
      assert.equal(reply.body.daysGiven, 40);
      assert.equal(reply.body.daysRequired, 14);
      assert.equal(reply.body.createdByManager, false);
      const saved = dynamo.get(`STORE#${storeId}`, `REQUEST#${FAR}#${reply.body.requestId}`)!;
      assert.equal(saved.orgId, org.orgId);
      assert.equal(saved.GSI1PK, `REQ#${storeId}#${staffId}`);
    });

    it("flags a request inside the store's notice days, using that store's numbers", async () => {
      const short = await submit({ startDate: SOON, endDate: SOON });
      assert.equal(short.body.shortNotice, true);
      assert.equal(short.body.daysGiven, 3);
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!, policies: { leaveNoticeDays: 2, unavailableNoticeDays: 5, availabilityNoticeDays: 14 } });
      const fine = await submit({ startDate: addDaysTo(SOON, 10), endDate: addDaysTo(SOON, 10) });
      assert.equal(fine.body.shortNotice, false);
      assert.equal(fine.body.daysRequired, 2);
      const unavailable = await submit({ kind: "unavailable", startDate: addDaysTo(SOON, 20), endDate: addDaysTo(SOON, 20) });
      assert.equal(unavailable.body.daysRequired, 5);
    });

    it("lets sick leave start today or recently with no notice rule", async () => {
      const sick = await submit({ kind: "personalLeave", startDate: addDaysTo(TODAY, -2), endDate: TODAY });
      assert.equal(sick.status, 201, sick.text);
      assert.equal(sick.body.shortNotice, false);
      assert.equal(sick.body.daysRequired, 0);
    });

    it("trims the note and reads a blank one as none", async () => {
      assert.equal((await submit({ note: "  Wedding  " })).body.note, "Wedding");
      assert.equal((await submit({ startDate: addDaysTo(FAR, 10), endDate: addDaysTo(FAR, 10), note: "  " })).body.note, null);
    });

    for (const [label, fields] of [
      ["no kind", { kind: undefined }],
      ["an unknown kind", { kind: "holiday" }],
      ["a bad date", { startDate: "2027-02-30" }],
      ["an end before the start", { endDate: addDaysTo(FAR, -1) }],
      ["a request over a year long", { endDate: addDaysTo(FAR, 400) }],
      ["a first day in the past", { startDate: addDaysTo(TODAY, -1), endDate: TODAY }],
      ["sick leave starting over 14 days ago", { kind: "personalLeave", startDate: addDaysTo(TODAY, -15), endDate: TODAY }],
      ["a note over 200 characters", { note: "x".repeat(201) }],
      ["a note that is not text", { note: 5 }],
      ["no today", { today: undefined }],
      ["a today far from the server's", { today: "2020-01-01" }],
      ["an unknown field", { staffId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }],
      ["a field that tries to approve it", { status: "approved" }],
      ["a store id that is not an id", { storeId: "nope" }],
    ] as const) {
      it(`refuses ${label} with a 400 and saves nothing`, async () => {
        const reply = await submit(fields);
        assert.equal(reply.status, 400, reply.text);
        assert.equal(dynamo.partition(`STORE#${storeId}`, "REQUEST#").length, 0);
      });
    }

    it("refuses a store they are not on the Staff list of, and another business's store", async () => {
      const otherStore = seedStore(org, { name: "Elsewhere" });
      assert.equal((await submit({ storeId: otherStore })).status, 404);
      const stranger = seedOrg("b");
      const theirs = seedStore(stranger);
      assert.equal((await submit({ storeId: theirs })).status, 404);
      assert.equal((await call("POST", "/my/requests", { token: stranger.owner.token, body: body() })).status, 404);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "REQUEST#").length, 0);
    });

    it("refuses days that overlap an open request, but not a cancelled or rejected one", async () => {
      const first = await submit();
      assert.equal((await submit({ startDate: addDaysTo(FAR, 2), endDate: addDaysTo(FAR, 5) })).status, 409);
      assert.equal((await submit({ startDate: addDaysTo(FAR, -3), endDate: FAR })).status, 409);
      assert.equal((await submit({ startDate: addDaysTo(FAR, 3), endDate: addDaysTo(FAR, 5) })).status, 201, "the next day is free");
      await decide(first.body, { action: "reject" });
      assert.equal((await submit()).status, 201, "a rejected request frees its days");
    });

    it("allows two different people the same days", async () => {
      assert.equal((await submit()).status, 201);
      assert.equal((await submit({}, otherStaff)).status, 201, "a different person on the same days is fine");
    });

    it("stops a person filling the inbox, today and over many days", async () => {
      const yesterday = () => {
        const count = dynamo.get(`STORE#${storeId}`, `ASK#${staffId}`)!;
        assert.equal(count.sent, ASKS_PER_DAY);
        dynamo.put({ ...count, day: "2026-01-01" });
      };
      const send = (index: number) => submit({ startDate: addDaysTo(FAR, index * 3), endDate: addDaysTo(FAR, index * 3) });
      for (let index = 0; index < ASKS_PER_DAY; index += 1) assert.equal((await send(index)).status, 201, `request ${index}`);
      assert.equal((await send(40)).status, 429);
      yesterday();
      for (let index = ASKS_PER_DAY; index < 30; index += 1) assert.equal((await send(index)).status, 201, `request ${index}`);
      // Thirty waiting is the most, however many days it took
      assert.equal((await send(41)).status, 409);
    });

    it("counts cancelled requests too, but never a manager's entries", async () => {
      for (let index = 0; index < ASKS_PER_DAY; index += 1) {
        const made = await submit();
        assert.equal(made.status, 201, `request ${index}: ${made.text}`);
        const gone = await call("POST", `/my/requests/${storeId}/${made.body.startDate}/${made.body.requestId}/cancel`, { token: staff.token, body: { today: today() } });
        assert.equal(gone.status, 200, gone.text);
      }
      assert.equal((await submit()).status, 429);
      const entered = await call("POST", `/stores/${storeId}/requests`, { token: manager.token, body: { staffId, kind: "annualLeave", startDate: FAR, endDate: FAR, today: today() } });
      assert.equal(entered.status, 201, entered.text);
    });

    it("saves only one of several sent at the same moment, by the person or by managers", async () => {
      const replies = await Promise.all(Array.from({ length: 6 }, () => submit()));
      assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409, 409, 409, 409, 409]);
      const enter = () => call("POST", `/stores/${storeId}/requests`, { token: manager.token, body: { staffId: otherStaffId, kind: "annualLeave", startDate: FAR, endDate: FAR, today: today() } });
      const entered = await Promise.all([enter(), enter(), enter()]);
      assert.deepEqual(entered.map((reply) => reply.status).sort(), [201, 409, 409]);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "REQUEST#").length, 2);
    });

    it("refuses someone whose Staff list entry now belongs to another sign in", async () => {
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, userId: "someone-else" });
      assert.equal((await submit()).status, 404);
    });
  });

  describe("a staff member's own list", () => {
    it("shows their requests newest day first with the store's notice rules, and nobody else's", async () => {
      await submit();
      await submit({ kind: "unavailable", startDate: addDaysTo(FAR, 10), endDate: addDaysTo(FAR, 10) });
      const reply = await call("GET", "/my/requests", { token: staff.token });
      assert.equal(reply.status, 200);
      assert.equal(reply.body.requests.length, 2);
      assert.equal(reply.body.requests[0].startDate, addDaysTo(FAR, 10));
      assert.ok(reply.body.requests.every((item: { staffId: string }) => item.staffId === staffId));
      assert.equal(reply.body.places[0].storeName, "Corner");
      assert.equal(reply.body.places[0].policies.leaveNoticeDays, 14);
      const theirs = await call("GET", "/my/requests", { token: otherStaff.token });
      assert.equal(theirs.body.requests.length, 0);
    });

    it("is empty for someone who is not on any Staff list", async () => {
      const reply = await call("GET", "/my/requests", { token: org.owner.token });
      assert.deepEqual(reply.body, { places: [], requests: [] });
    });

    it("skips a place whose store or person has been removed", async () => {
      dynamo.remove(`STORE#${storeId}`, `STAFF#${staffId}`);
      const reply = await call("GET", "/my/requests", { token: staff.token });
      assert.equal(reply.status, 200);
      assert.deepEqual(reply.body.places, []);
    });

    it("works for an owner or manager who is also on a Staff list", async () => {
      const working = seedStaff(org, storeId, { fullName: "Boss Person" });
      const record = dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!;
      dynamo.put({ ...record, staffLinks: [{ storeId, staffId: working }] });
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${working}`)!, userId: manager.userId });
      const reply = await submit({}, manager);
      assert.equal(reply.status, 201, reply.text);
      assert.equal(reply.body.staffId, working);
    });
  });

  describe("a staff member cancels", () => {
    it("cancels a pending request, once", async () => {
      const made = await submit();
      const url = `/my/requests/${storeId}/${made.body.startDate}/${made.body.requestId}/cancel`;
      const first = await call("POST", url, { token: staff.token, body: { today: TODAY } });
      assert.equal(first.status, 200, first.text);
      assert.equal(first.body.status, "cancelled");
      assert.equal(first.body.cancelledByEmail, staff.email);
      assert.equal((await call("POST", url, { token: staff.token, body: { today: TODAY } })).status, 409);
    });

    it("cancels approved leave that hasn't started, but not leave that has", async () => {
      const future = await submit();
      await decide(future.body, { action: "approve" });
      const ok = await call("POST", `/my/requests/${storeId}/${future.body.startDate}/${future.body.requestId}/cancel`, { token: staff.token, body: { today: TODAY } });
      assert.equal(ok.status, 200, ok.text);

      const started = await submit({ kind: "personalLeave", startDate: addDaysTo(TODAY, -1), endDate: addDaysTo(TODAY, 1) });
      await decide(started.body, { action: "approve" });
      const refused = await call("POST", `/my/requests/${storeId}/${started.body.startDate}/${started.body.requestId}/cancel`, { token: staff.token, body: { today: TODAY } });
      assert.equal(refused.status, 409);
      assert.match(refused.body.error, /manager/);
    });

    it("looks the same for someone else's request as for one that doesn't exist", async () => {
      const made = await submit();
      const theirs = await call("POST", `/my/requests/${storeId}/${made.body.startDate}/${made.body.requestId}/cancel`, { token: otherStaff.token, body: { today: TODAY } });
      assert.equal(theirs.status, 404);
      const missing = await call("POST", `/my/requests/${storeId}/${FAR}/01ARZ3NDEKTSV4RRFFQ69G5FAV/cancel`, { token: staff.token, body: { today: TODAY } });
      assert.equal(missing.status, 404);
      assert.equal(dynamo.get(`STORE#${storeId}`, `REQUEST#${made.body.startDate}#${made.body.requestId}`)!.status, "pending");
    });

    it("refuses odd ids and bodies", async () => {
      assert.equal((await call("POST", `/my/requests/${storeId}/not-a-date/01ARZ3NDEKTSV4RRFFQ69G5FAV/cancel`, { token: staff.token, body: { today: TODAY } })).status, 400);
      assert.equal((await call("POST", `/my/requests/${storeId}/${FAR}/short/cancel`, { token: staff.token, body: { today: TODAY } })).status, 400);
      assert.equal((await call("POST", `/my/requests/${storeId}/${FAR}/01ARZ3NDEKTSV4RRFFQ69G5FAV/cancel`, { token: staff.token, body: {} })).status, 400);
      assert.equal((await call("POST", `/my/requests/${storeId}/${FAR}/01ARZ3NDEKTSV4RRFFQ69G5FAV/cancel`, { token: staff.token, body: { today: TODAY, extra: 1 } })).status, 400);
    });

    it("refuses when a manager decided it at the same moment", async () => {
      const made = await submit();
      dynamo.onCommand((command) => {
        if (command === "UpdateCommand") {
          const saved = dynamo.get(`STORE#${storeId}`, `REQUEST#${made.body.startDate}#${made.body.requestId}`)!;
          dynamo.put({ ...saved, status: "approved" });
        }
      });
      const reply = await call("POST", `/my/requests/${storeId}/${made.body.startDate}/${made.body.requestId}/cancel`, { token: staff.token, body: { today: TODAY } });
      assert.equal(reply.status, 409, reply.text);
    });
  });

  describe("the manager inbox", () => {
    it("lists requests with names, oldest day first, and filters by status", async () => {
      const later = await submit({ startDate: addDaysTo(FAR, 20), endDate: addDaysTo(FAR, 20) });
      const sooner = await call("POST", `/stores/${storeId}/requests`, {
        token: manager.token,
        body: { staffId: otherStaffId, kind: "annualLeave", startDate: FAR, endDate: FAR, today: TODAY },
      });
      assert.equal(sooner.status, 201, sooner.text);
      const all = await inbox();
      assert.deepEqual(all.body.requests.map((item: { staffName: string }) => item.staffName), ["Bo Beta", "Alex Alpha"]);
      const pending = await inbox("&status=pending");
      assert.deepEqual(pending.body.requests.map((item: { requestId: string }) => item.requestId), [later.body.requestId]);
      assert.equal((await inbox("&status=sideways")).status, 400);
      assert.equal((await inbox("&other=1")).status, 400);
      assert.equal((await call("GET", `/stores/${storeId}/requests`, { token: manager.token })).status, 400, "today is required");
    });

    it("hides requests that ended over 30 days ago and keeps long ones that are still running", async () => {
      const make = (start: string, end: string, id: string) => {
        dynamo.put({
          PK: `STORE#${storeId}`, SK: `REQUEST#${start}#${id}`, GSI1PK: `REQ#${storeId}#${staffId}`, GSI1SK: `${start}#${id}`,
          orgId: org.orgId, storeId, requestId: id, staffId, kind: "annualLeave", startDate: start, endDate: end, note: null,
          status: "approved", daysGiven: 30, daysRequired: 14, shortNotice: false, createdAt: "2026-01-01T00:00:00.000Z",
          createdByUserId: "u", createdByEmail: "e@example.com", createdByManager: true, updatedAt: "2026-01-01T00:00:00.000Z",
        });
      };
      make(addDaysTo(TODAY, -100), addDaysTo(TODAY, -40), "01ARZ3NDEKTSV4RRFFQ69G5FA1");
      make(addDaysTo(TODAY, -200), addDaysTo(TODAY, 100), "01ARZ3NDEKTSV4RRFFQ69G5FA2");
      make(addDaysTo(TODAY, -35), addDaysTo(TODAY, -29), "01ARZ3NDEKTSV4RRFFQ69G5FA3");
      const reply = await inbox();
      assert.deepEqual(reply.body.requests.map((item: { requestId: string }) => item.requestId), ["01ARZ3NDEKTSV4RRFFQ69G5FA2", "01ARZ3NDEKTSV4RRFFQ69G5FA3"]);
    });

    it("names a person who has been removed", async () => {
      await submit();
      dynamo.remove(`STORE#${storeId}`, `STAFF#${staffId}`);
      assert.equal((await inbox()).body.requests[0].staffName, "Removed person");
    });

    it("keeps a manager to their own stores", async () => {
      const otherStore = seedStore(org);
      const reply = await call("GET", `/stores/${otherStore}/requests?today=${TODAY}`, { token: manager.token });
      assert.equal(reply.status, 403);
    });
  });

  describe("an owner or manager enters a request for someone", () => {
    const enter = (fields: Record<string, unknown> = {}, who: Login = manager) =>
      call("POST", `/stores/${storeId}/requests`, {
        token: who.token,
        body: { staffId, kind: "annualLeave", startDate: FAR, endDate: FAR, today: TODAY, ...fields },
      });

    it("approves it straight away and says a manager entered it", async () => {
      const reply = await enter();
      assert.equal(reply.status, 201, reply.text);
      assert.equal(reply.body.status, "approved");
      assert.equal(reply.body.createdByManager, true);
      assert.equal(reply.body.decidedByEmail, manager.email);
      assert.equal(reply.body.override, null);
    });

    it("needs a reason when the notice was short, and keeps it as the paper trail", async () => {
      const refused = await enter({ startDate: SOON, endDate: SOON });
      assert.equal(refused.status, 400);
      assert.match(refused.body.error, /reason/);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "REQUEST#").length, 0);
      const approved = await enter({ startDate: SOON, endDate: SOON, reason: "Family emergency" });
      assert.equal(approved.status, 201, approved.text);
      assert.equal(approved.body.override.reason, "Family emergency");
      assert.equal(approved.body.override.byEmail, manager.email);
      assert.equal(approved.body.override.daysRequired, 14);
      assert.equal(approved.body.override.daysGiven, 3);
    });

    it("refuses an unknown person, overlapping days, odd fields and a staff login", async () => {
      assert.equal((await enter({ staffId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" })).status, 404);
      assert.equal((await enter({ staffId: "nope" })).status, 400);
      assert.equal((await enter()).status, 201);
      assert.equal((await enter()).status, 409);
      assert.equal((await enter({ status: "pending" })).status, 400);
      assert.equal((await enter({}, org.owner)).status, 409, "the owner hits the same overlap");
      assert.equal((await call("POST", `/stores/${storeId}/requests`, { token: staff.token, body: {} })).status, 403);
    });
  });

  describe("deciding", () => {
    it("approves a request that gave enough notice with no reason", async () => {
      const made = await submit();
      const reply = await decide(made.body, { action: "approve" });
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.status, "approved");
      assert.equal(reply.body.override, null);
      assert.equal(reply.body.decidedByEmail, manager.email);
    });

    it("won't approve a short notice request without a reason, then records who, why and the numbers", async () => {
      const made = await submit({ startDate: SOON, endDate: SOON });
      const refused = await decide(made.body, { action: "approve" });
      assert.equal(refused.status, 400);
      assert.match(refused.body.error, /3 days/);
      assert.equal(dynamo.get(`STORE#${storeId}`, `REQUEST#${SOON}#${made.body.requestId}`)!.status, "pending");
      const approved = await decide(made.body, { action: "approve", reason: "  Cover found  " }, org.owner);
      assert.equal(approved.status, 200, approved.text);
      assert.equal(approved.body.override.reason, "Cover found");
      assert.equal(approved.body.override.byEmail, org.owner.email);
      assert.equal(approved.body.override.byUserId, org.owner.userId);
      assert.equal(approved.body.override.daysGiven, 3);
      assert.equal(approved.body.override.daysRequired, 14);
      assert.ok(approved.body.override.at);
    });

    it("rejects a short notice request with no reason and records no override", async () => {
      const made = await submit({ startDate: SOON, endDate: SOON });
      const reply = await decide(made.body, { action: "reject" });
      assert.equal(reply.body.status, "rejected");
      assert.equal(reply.body.override, null);
    });

    it("cancels pending or approved requests, with an optional note", async () => {
      const made = await submit();
      await decide(made.body, { action: "approve" });
      const reply = await decide(made.body, { action: "cancel", reason: "Plans changed" });
      assert.equal(reply.body.status, "cancelled");
      assert.equal(reply.body.decisionNote, "Plans changed");
      assert.equal(reply.body.cancelledByEmail, manager.email);
    });

    it("never decides the same request twice", async () => {
      const made = await submit();
      assert.equal((await decide(made.body, { action: "reject" })).status, 200);
      assert.equal((await decide(made.body, { action: "approve" })).status, 409);
      assert.equal((await decide(made.body, { action: "cancel" })).status, 409);
    });

    it("keeps the first decision when two people decide at the same moment", async () => {
      const made = await submit();
      let raced = false;
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand" && !raced) {
          raced = true;
          const saved = dynamo.get(`STORE#${storeId}`, `REQUEST#${made.body.startDate}#${made.body.requestId}`)!;
          dynamo.put({ ...saved, status: "rejected" });
        }
      });
      const reply = await decide(made.body, { action: "approve" });
      assert.equal(reply.status, 409, reply.text);
      assert.equal(dynamo.get(`STORE#${storeId}`, `REQUEST#${made.body.startDate}#${made.body.requestId}`)!.status, "rejected");
    });

    for (const [label, fields] of [
      ["no action", {}],
      ["an unknown action", { action: "delete" }],
      ["a reason over 200 characters", { action: "reject", reason: "x".repeat(201) }],
      ["a reason that is not text", { action: "reject", reason: 5 }],
      ["an unknown field", { action: "reject", status: "approved" }],
    ] as const) {
      it(`refuses ${label}`, async () => {
        const made = await submit();
        assert.equal((await decide(made.body, fields)).status, 400);
        assert.equal(dynamo.get(`STORE#${storeId}`, `REQUEST#${made.body.startDate}#${made.body.requestId}`)!.status, "pending");
      });
    }

    it("answers 404 for a request that isn't there, one in another store and one in another business", async () => {
      const made = await submit();
      assert.equal((await decide({ startDate: FAR, requestId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }, { action: "reject" })).status, 404);
      const otherStore = seedStore(org);
      const manager2 = seedManager(org, [otherStore]);
      const crossStore = await call("POST", `/stores/${otherStore}/requests/${made.body.startDate}/${made.body.requestId}/decision`, { token: manager2.token, body: { action: "reject" } });
      assert.equal(crossStore.status, 404);
      const stranger = seedOrg("b");
      const theirs = seedStore(stranger);
      const sneaky = await call("POST", `/stores/${theirs}/requests/${made.body.startDate}/${made.body.requestId}/decision`, { token: stranger.owner.token, body: { action: "reject" } });
      assert.equal(sneaky.status, 404);
      const intoOurs = await call("POST", `/stores/${storeId}/requests/${made.body.startDate}/${made.body.requestId}/decision`, { token: stranger.owner.token, body: { action: "reject" } });
      assert.equal(intoOurs.status, 404);
      assert.equal(dynamo.get(`STORE#${storeId}`, `REQUEST#${made.body.startDate}#${made.body.requestId}`)!.status, "pending");
    });
  });

  it("tells a manager which of the days asked for the person still has a shift on", async () => {
    // Two weeks, so the shifts sit in more than one roster week
    const asked = await submit({ endDate: addDaysTo(FAR, 9) });
    assert.equal(asked.status, 201, asked.text);
    assert.equal(asked.body.rosteredOn, undefined, "the person asking is told nothing about the draft roster");
    assert.deepEqual((await inbox()).body.requests[0].rosteredOn, []);
    for (const day of [-1, 0, 8, 9, 10]) seedShift(staffId, addDaysTo(FAR, day));
    seedShift(otherStaffId, addDaysTo(FAR, 1));
    seedShift(staffId, addDaysTo(FAR, 2), { absence: { reason: "sick" } });
    const expected = [0, 8, 9].map((day) => addDaysTo(FAR, day));
    assert.deepEqual((await inbox()).body.requests[0].rosteredOn, expected);
    // Still said once it is approved, until the shifts come off, and never for one that was turned down
    assert.equal((await decide(asked.body, { action: "approve" })).status, 200);
    assert.deepEqual((await inbox()).body.requests[0].rosteredOn, expected);
    assert.equal((await decide(asked.body, { action: "cancel" })).status, 200);
    assert.deepEqual((await inbox()).body.requests[0].rosteredOn, []);
    // One a manager enters says so in its answer
    const entered = await call("POST", `/stores/${storeId}/requests`, { token: manager.token, body: { staffId, kind: "annualLeave", startDate: FAR, endDate: FAR, today: TODAY } });
    assert.equal(entered.status, 201, entered.text);
    assert.deepEqual(entered.body.rosteredOn, [FAR]);
  });

  it("never counts days already past as still rostered", async () => {
    const yesterday = addDaysTo(TODAY, -1);
    seedShift(staffId, yesterday);
    seedShift(staffId, TODAY);
    const sick = await submit({ kind: "personalLeave", startDate: yesterday, endDate: TODAY });
    assert.equal(sick.status, 201, sick.text);
    assert.deepEqual((await inbox()).body.requests[0].rosteredOn, [TODAY]);
  });
});

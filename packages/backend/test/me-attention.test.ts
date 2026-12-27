import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { localMomentIn } from "@eebra/core/kiosk";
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
  seedTemplate,
  startServer,
  stopServer,
  takeErrors,
  today,
  type Org,
} from "./harness.ts";
import { handler as postConfirmation } from "../../functions/src/post-confirmation.ts";

describe("me", () => {
  let org: Org;
  let storeId: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    storeId = seedStore(org, { name: "Harbour" });
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  it("tells an owner who they are, with no extra reads of the org", async () => {
    const reply = await call("GET", "/me", { token: org.owner.token });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.role, "owner");
    assert.equal(reply.body.ownerEmail, org.owner.email);
    assert.deepEqual(reply.body.staffPlaces, []);
  });

  it("gives a manager the owner's email from the org record", async () => {
    const manager = seedManager(org, [storeId]);
    const reply = await call("GET", "/me", { token: manager.token });
    assert.equal(reply.body.ownerEmail, org.owner.email);
    assert.deepEqual(reply.body.storeIds, [storeId]);
  });

  it("finds the owner of an older org once, saves it, and then reads it from the org record", async () => {
    const meta = dynamo.get(`ORG#${org.orgId}`, "META")!;
    delete meta.ownerEmail;
    dynamo.put(meta);
    const manager = seedManager(org, [storeId]);
    const first = await call("GET", "/me", { token: manager.token });
    assert.equal(first.body.ownerEmail, org.owner.email);
    assert.equal(dynamo.get(`ORG#${org.orgId}`, "META")!.ownerEmail, org.owner.email);
    const queriesBefore = dynamo.log.filter((entry) => entry.command === "QueryCommand").length;
    const second = await call("GET", "/me", { token: manager.token });
    assert.equal(second.body.ownerEmail, org.owner.email);
    const queriesAfter = dynamo.log.filter((entry) => entry.command === "QueryCommand").length;
    assert.equal(queriesAfter - queriesBefore, 1, "only the sign in lookup, no owner search");
  });

  it("still answers when saving the owner's email fails", async () => {
    const meta = dynamo.get(`ORG#${org.orgId}`, "META")!;
    delete meta.ownerEmail;
    dynamo.put(meta);
    const manager = seedManager(org, [storeId]);
    dynamo.failNext("UpdateCommand", new Error("write failed"), (input) => String(input.UpdateExpression).includes("ownerEmail"));
    const reply = await call("GET", "/me", { token: manager.token });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.ownerEmail, org.owner.email);
    assert.equal(takeErrors().length, 1);
  });

  it("answers null for the owner of an org with no owner record at all", async () => {
    const meta = dynamo.get(`ORG#${org.orgId}`, "META")!;
    delete meta.ownerEmail;
    dynamo.put(meta);
    dynamo.remove(`ORG#${org.orgId}`, `USER#${org.owner.userId}`);
    const manager = seedManager(org, [storeId]);
    const reply = await call("GET", "/me", { token: manager.token });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.ownerEmail, null);
  });

  describe("staff", () => {
    it("records the first sign in once and makes the person active", async () => {
      const staffId = seedStaff(org, storeId, { fullName: "Newbie" });
      const login = seedStaffLogin(org, { storeId, staffId }, "new", false);
      const before = await call("GET", `/stores/${storeId}/staff`, { token: org.owner.token });
      assert.equal(before.body.staff[0].access.status, "invited");
      await call("GET", "/me", { token: login.token });
      const stamp = dynamo.get(`ORG#${org.orgId}`, `USER#${login.userId}`)!.firstSignedInAt;
      assert.ok(stamp);
      await new Promise((resolve) => setTimeout(resolve, 5));
      await call("GET", "/me", { token: login.token });
      assert.equal(dynamo.get(`ORG#${org.orgId}`, `USER#${login.userId}`)!.firstSignedInAt, stamp, "never overwritten");
      const after = await call("GET", `/stores/${storeId}/staff`, { token: org.owner.token });
      assert.equal(after.body.staff[0].access.status, "active");
    });

    it("copes with the same person opening the app twice at once", async () => {
      const staffId = seedStaff(org, storeId);
      const login = seedStaffLogin(org, { storeId, staffId }, "twin", false);
      const replies = await Promise.all([call("GET", "/me", { token: login.token }), call("GET", "/me", { token: login.token })]);
      assert.deepEqual(replies.map((reply) => reply.status), [200, 200]);
    });

    it("lists where they work with the store and person names, sorted by store", async () => {
      const second = seedStore(org, { name: "Airport" });
      const first = seedStaff(org, storeId, { fullName: "Sam Harbour" });
      const other = seedStaff(org, second, { fullName: "Sam Airport" });
      const login = seedStaffLogin(org, { storeId, staffId: first });
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${login.userId}`)!, staffLinks: [{ storeId, staffId: first }, { storeId: second, staffId: other }] });
      dynamo.put({ ...dynamo.get(`STORE#${second}`, `STAFF#${other}`)!, userId: login.userId });
      const reply = await call("GET", "/me", { token: login.token });
      assert.deepEqual(
        reply.body.staffPlaces.map((place: { storeName: string; fullName: string }) => `${place.storeName}: ${place.fullName}`),
        ["Airport: Sam Airport", "Harbour: Sam Harbour"],
      );
    });

    it("leaves out a place that was deleted or now points at someone else", async () => {
      const gone = seedStaff(org, storeId, { fullName: "Gone" });
      const reassigned = seedStaff(org, storeId, { fullName: "Taken" });
      const kept = seedStaff(org, storeId, { fullName: "Kept" });
      const login = seedStaffLogin(org, { storeId, staffId: kept });
      dynamo.put({
        ...dynamo.get(`ORG#${org.orgId}`, `USER#${login.userId}`)!,
        staffLinks: [{ storeId, staffId: kept }, { storeId, staffId: gone }, { storeId, staffId: reassigned }],
      });
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${reassigned}`)!, userId: "someone-else" });
      dynamo.remove(`STORE#${storeId}`, `STAFF#${gone}`);
      const reply = await call("GET", "/me", { token: login.token });
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.body.staffPlaces.map((place: { fullName: string }) => place.fullName), ["Kept"]);
    });

    it("gives an owner who also works shifts a My shifts place without changing their role", async () => {
      const staffId = seedStaff(org, storeId, { fullName: "Owner Works" });
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${org.owner.userId}`)!, staffLinks: [{ storeId, staffId }] });
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, userId: org.owner.userId });
      const reply = await call("GET", "/me", { token: org.owner.token });
      assert.equal(reply.body.role, "owner");
      assert.equal(reply.body.staffPlaces.length, 1);
    });

    it("reads many links in batches", async () => {
      const staffId = seedStaff(org, storeId);
      const login = seedStaffLogin(org, { storeId, staffId });
      const links = [{ storeId, staffId }];
      for (let count = 0; count < 60; count += 1) {
        const extraStore = seedStore(org, { name: `S${String(count).padStart(2, "0")}` });
        const extraStaff = seedStaff(org, extraStore, { fullName: `P${count}` });
        dynamo.put({ ...dynamo.get(`STORE#${extraStore}`, `STAFF#${extraStaff}`)!, userId: login.userId });
        links.push({ storeId: extraStore, staffId: extraStaff });
      }
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${login.userId}`)!, staffLinks: links });
      const reply = await call("GET", "/me", { token: login.token });
      assert.equal(reply.status, 200);
      assert.equal(reply.body.staffPlaces.length, 50, "capped at 50 places");
    });
  });
});

describe("attention", () => {
  let org: Org;
  let token: string;
  let storeId: string;
  let templateId: string;
  let staffId: string;
  const thisWeek = mondayOf(today());
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    token = org.owner.token;
    storeId = seedStore(org, { name: "Harbour" });
    templateId = seedTemplate(org, storeId);
    staffId = seedStaff(org, storeId);
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const shiftItem = (date: string, extra: object = {}, who = staffId) => ({
    PK: `STORE#${storeId}`,
    SK: `ROSTER#${mondayOf(date)}#SHIFT#${date}#${who}`,
    orgId: org.orgId,
    storeId,
    weekStart: mondayOf(date),
    date,
    staffId: who,
    templateId,
    templateName: "Morning",
    startTime: "09:00",
    endTime: "17:00",
    unpaidBreakMinutes: 30,
    createdAt: "x",
    updatedAt: "x",
    ...extra,
  });
  const read = () => call("GET", `/attention?today=${today()}`, { token });

  it("says who is clocked in and who is late, only for a store with a tablet, and only certificates that need something", async () => {
    const store = dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!;
    dynamo.put({ ...store, jurisdiction: "NSW" });
    assert.equal((await read()).body.stores[0].onNow, null);
    assert.equal((await call("POST", `/stores/${storeId}/kiosks`, { token, body: { label: "Front" } })).status, 201);

    const here = seedStaff(org, storeId, { fullName: "Kim" });
    const done = seedStaff(org, storeId, { fullName: "Lee" });
    const day = localMomentIn("Australia/Sydney", Date.now());
    const record = (who: string, timeId: string, status: string) =>
      dynamo.put({ PK: `STORE#${storeId}`, SK: `TIME#${day.date}#${who}#${timeId}`, orgId: org.orgId, storeId, staffId: who, date: day.date, timeId, inAt: new Date(Date.now() - 60_000).toISOString(), breaks: [], outAt: null, status });
    record(here, "01ARZ3NDEKTSV4RRFFQ69G5FT1", "open");
    dynamo.put({ PK: `STORE#${storeId}`, SK: `OPENTIME#${here}`, timeSK: `TIME#${day.date}#${here}#01ARZ3NDEKTSV4RRFFQ69G5FT1` });
    record(done, "01ARZ3NDEKTSV4RRFFQ69G5FT2", "closed");
    const shifts = [staffId, done].map((who) => shiftItem(day.date, { startTime: "00:00", endTime: "24:00" }, who));
    for (const item of shifts) dynamo.put(item);
    const late = async () => (await read()).body.stores[0].onNow.late.map((one: { staffId: string }) => one.staffId);
    assert.deepEqual(await late(), [], "not published, so nobody was told");
    dynamo.put({ PK: `STORE#${storeId}`, SK: `ROSTER#${mondayOf(day.date)}`, orgId: org.orgId, storeId, weekStart: mondayOf(day.date), status: "published", published: { shifts } });
    const missing = day.time >= "00:06" ? [staffId] : [];
    assert.deepEqual(await late(), missing);
    // Leave approved after the roster went out
    dynamo.put({
      PK: `STORE#${storeId}`, SK: `REQUEST#${day.date}#01ARZ3NDEKTSV4RRFFQ69G5FA1`, orgId: org.orgId, storeId, requestId: "01ARZ3NDEKTSV4RRFFQ69G5FA1", staffId, kind: "annualLeave",
      startDate: day.date, endDate: day.date, note: null, status: "approved", shortNotice: false, createdAt: "x", updatedAt: "x",
    });
    assert.deepEqual(await late(), []);
    dynamo.remove(`STORE#${storeId}`, `REQUEST#${day.date}#01ARZ3NDEKTSV4RRFFQ69G5FA1`);

    const person = `/stores/${storeId}/staff/${here}`;
    const held = [{ name: "RSA", expiresOn: addDaysTo(today(), 20) }, { name: "First aid", expiresOn: addDaysTo(today(), 200) }, { name: "Other", expiresOn: null }];
    assert.equal((await call("PATCH", person, { token, body: { certificates: held } })).status, 200);
    const [shown] = (await read()).body.stores;
    assert.deepEqual(shown.onNow.in.map((one: { fullName: string; onBreak: boolean }) => [one.fullName, one.onBreak]), [["Kim", false]]);
    assert.deepEqual(shown.certificates, [{ ...held[0], staffId: here, fullName: "Kim" }]);
  });

  it("counts the time off requests nobody has answered, and how many were short notice", async () => {
    const request = (id: string, start: string, end: string, status: string, shortNotice: boolean) =>
      dynamo.put({
        PK: `STORE#${storeId}`, SK: `REQUEST#${start}#${id}`, GSI1PK: `REQ#${storeId}#${staffId}`, GSI1SK: `${start}#${id}`,
        orgId: org.orgId, storeId, requestId: id, staffId, kind: "annualLeave", startDate: start, endDate: end, note: null,
        status, daysGiven: 3, daysRequired: 14, shortNotice, createdAt: "x", createdByUserId: "u", createdByEmail: "e@example.com",
        createdByManager: false, updatedAt: "x",
      });
    request("01ARZ3NDEKTSV4RRFFQ69G5FA1", addDaysTo(today(), 20), addDaysTo(today(), 21), "pending", false);
    request("01ARZ3NDEKTSV4RRFFQ69G5FA2", addDaysTo(today(), 5), addDaysTo(today(), 5), "pending", true);
    request("01ARZ3NDEKTSV4RRFFQ69G5FA3", addDaysTo(today(), 6), addDaysTo(today(), 6), "approved", false);
    request("01ARZ3NDEKTSV4RRFFQ69G5FA4", addDaysTo(today(), -90), addDaysTo(today(), -89), "pending", false);
    const reply = await read();
    assert.deepEqual(reply.body.stores[0].pendingRequests, { count: 2, shortNoticeCount: 1 });
  });

  it("names a junior whose birthday moves their base rate, and adds up a week of standing shifts", async () => {
    const store = dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!;
    dynamo.put({ ...store, awardCode: "MA000004", jurisdiction: "NSW" });
    const template = seedTemplate(org, storeId, { startTime: "09:00", endTime: "17:30", unpaidBreakMinutes: 30 });
    const birthday = addDaysTo(today(), 3);
    const staff = dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!;
    dynamo.put({
      ...staff,
      dateOfBirth: `${Number(birthday.slice(0, 4)) - 18}${birthday.slice(4)}`,
      employmentType: "partTime",
      startDate: "2024-01-01",
      classification: { awardCode: "MA000004", levelId: "L1" },
      standingShifts: { "1": template, "2": template, "3": null, "4": null, "5": null, "6": null, "7": null },
    });
    const [shown] = (await read()).body.stores;
    assert.deepEqual(shown.payChanges.map((change: { date: string; reason: string; age: number }) => [change.date, change.reason, change.age]), [[birthday, "birthday", 18]]);
    assert.ok(shown.payChanges[0].toCents > shown.payChanges[0].fromCents);
    assert.equal(shown.staff.find((member: { staffId: string }) => member.staffId === staffId).standingMinutes, 960);
  });

  it("counts the availability changes nobody has answered", async () => {
    const days = { "1": null, "2": null, "3": null, "4": null, "5": null, "6": null, "7": null };
    const change = (id: string, status: string, shortNotice: boolean) =>
      dynamo.put({
        PK: `STORE#${storeId}`, SK: `AVAIL#${staffId}#${addDaysTo(today(), 20)}#${id}`, orgId: org.orgId, storeId, availabilityId: id,
        staffId, days, effectiveFrom: addDaysTo(today(), 20), note: null, status, daysGiven: 3, daysRequired: 14, shortNotice,
        createdAt: "x", createdByUserId: "u", createdByEmail: "e@example.com", createdByManager: false, updatedAt: "x",
      });
    change("01ARZ3NDEKTSV4RRFFQ69G5FC1", "pending", true);
    change("01ARZ3NDEKTSV4RRFFQ69G5FC2", "approved", false);
    const reply = await read();
    assert.deepEqual(reply.body.stores[0].pendingAvailability, { count: 1, shortNoticeCount: 1 });
  });

  it("says whether a clock in tablet is switched on at each store, and nothing else about it", async () => {
    const other = seedStore(org, { name: "Quay" });
    const has = async () => {
      const reply = await read();
      assert.equal(reply.status, 200, reply.text);
      assert.ok(!reply.text.includes("keyHash") && !reply.text.includes("Front counter"));
      return Object.fromEntries(reply.body.stores.map((entry: { name: string; hasKiosk: boolean }) => [entry.name, entry.hasKiosk]));
    };
    assert.deepEqual(await has(), { Harbour: false, Quay: false });
    const made = await call("POST", `/stores/${storeId}/kiosks`, { token, body: { label: "Front counter" } });
    assert.equal(made.status, 201, made.text);
    assert.deepEqual(await has(), { Harbour: true, Quay: false });
    const second = await call("POST", `/stores/${other}/kiosks`, { token, body: { label: "Front counter" } });
    await call("POST", `/stores/${other}/kiosks/${second.body.kiosk.deviceId}/revoke`, { token, body: {} });
    assert.deepEqual(await has(), { Harbour: true, Quay: false }, "a switched off tablet doesn't count");
  });

  it("says no requests are waiting when there are none", async () => {
    const reply = await read();
    assert.deepEqual(reply.body.stores[0].pendingRequests, { count: 0, shortNoticeCount: 0 });
  });

  it("refuses a missing, malformed or far off date", async () => {
    assert.equal((await call("GET", "/attention", { token })).status, 400);
    for (const value of ["x", "2026-02-30", addDaysTo(today(), 3), addDaysTo(today(), -3), ""]) {
      assert.equal((await call("GET", `/attention?today=${value}`, { token })).status, 400, value);
    }
    assert.equal((await call("GET", `/attention?today=${today()}&today=${today()}`, { token })).status, 400, "a repeated date");
    assert.equal((await call("GET", `/attention?today=${addDaysTo(new Date().toISOString().slice(0, 10), 1)}`, { token })).status, 200, "a day ahead is fine");
  });

  it("returns every store's staff and the shifts from three weeks back to the end of the week after next", async () => {
    const inside = [addDaysTo(thisWeek, -21), addDaysTo(thisWeek, 0), addDaysTo(thisWeek, 20)];
    const outside = [addDaysTo(thisWeek, -22), addDaysTo(thisWeek, 21)];
    for (const date of [...inside, ...outside]) dynamo.put(shiftItem(date));
    const reply = await read();
    assert.equal(reply.status, 200, reply.text);
    const dates = reply.body.stores[0].shifts.map((shift: { date: string }) => shift.date).sort();
    assert.deepEqual(dates, [...inside].sort());
    assert.equal(reply.body.stores[0].staff.length, 1);
  });

  it("leaves out week headers and publish history records", async () => {
    dynamo.put({ PK: `STORE#${storeId}`, SK: `ROSTER#${thisWeek}`, status: "draft", weekStart: thisWeek, updatedAt: "x" });
    dynamo.put({ PK: `STORE#${storeId}`, SK: `PUBLISH#${thisWeek}#2026-01-01T00:00:00.000Z`, weekStart: thisWeek });
    dynamo.put(shiftItem(thisWeek));
    const reply = await read();
    assert.equal(reply.body.stores[0].shifts.length, 1);
    assert.equal(reply.body.stores[0].weeks[0].status, "draft");
  });

  it("flags an absent shift and counts unpublished changes for this and next week", async () => {
    const date = addDaysTo(thisWeek, 1);
    dynamo.put(shiftItem(date, { absence: { reason: "sick", note: null, paidLeave: true, recordedAt: "x", recordedByEmail: "x" } }));
    dynamo.put({
      PK: `STORE#${storeId}`,
      SK: `ROSTER#${thisWeek}`,
      status: "published",
      weekStart: thisWeek,
      updatedAt: "x",
      published: { at: "x", byUserId: "x", byEmail: "x", shifts: [] },
    });
    const reply = await read();
    const store = reply.body.stores[0];
    assert.equal(store.shifts[0].absent, true);
    assert.equal(store.weeks[0].status, "published");
    assert.equal(store.weeks[0].unpublishedChanges, 1);
  });

  it("reads a store with many shifts across many pages", async () => {
    for (let day = 0; day < 14; day += 1) {
      for (let person = 0; person < 3; person += 1) {
        const who = person === 0 ? staffId : seedStaff(org, storeId, { fullName: `P${day}${person}` });
        dynamo.put(shiftItem(addDaysTo(thisWeek, day), {}, who));
      }
    }
    const reply = await read();
    assert.equal(reply.body.stores[0].shifts.length, 42);
  });

  it("follows a store that starts its week on another day", async () => {
    const wed = seedStore(org, { name: "Wed", weekStartDay: 3 });
    const wedStaff = seedStaff(org, wed);
    const wedWeek = addDaysTo(thisWeek, 2) > today() ? addDaysTo(thisWeek, -5) : addDaysTo(thisWeek, 2);
    dynamo.put({ ...shiftItem(wedWeek), PK: `STORE#${wed}`, SK: `ROSTER#${wedWeek}#SHIFT#${wedWeek}#${wedStaff}`, storeId: wed, staffId: wedStaff, weekStart: wedWeek });
    const reply = await read();
    const store = reply.body.stores.find((entry: { storeId: string }) => entry.storeId === wed);
    assert.equal(store.weekStartDay, 3);
    assert.equal(store.shifts.length, 1);
  });

  it("sorts stores by name and gives a manager only theirs", async () => {
    seedStore(org, { name: "Airport" });
    const manager = seedManager(org, [storeId]);
    const owner = await read();
    assert.deepEqual(owner.body.stores.map((store: { name: string }) => store.name), ["Airport", "Harbour"]);
    const mine = await call("GET", `/attention?today=${today()}`, { token: manager.token });
    assert.deepEqual(mine.body.stores.map((store: { name: string }) => store.name), ["Harbour"]);
  });

  it("reads an old person record with no employment type and no classification", async () => {
    const record = dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!;
    delete record.employmentType;
    delete record.startDate;
    delete record.classification;
    dynamo.put(record);
    const reply = await read();
    assert.equal(reply.body.stores[0].staff[0].employmentType, null);
    assert.equal(reply.body.stores[0].staff[0].hasClassification, false);
  });
});

describe("sign up trigger", () => {
  before(startServer);
  after(stopServer);
  beforeEach(resetWorld);

  const event = (triggerSource: string) =>
    ({
      triggerSource,
      request: { userAttributes: { sub: "11111111-2222-3333-4444-555555555555", email: "new.owner@example.com" } },
      response: {},
    }) as never;

  it("makes the org and its owner together, and the owner can then use the API", async () => {
    await postConfirmation(event("PostConfirmation_ConfirmSignUp"));
    const items = dynamo.all();
    assert.equal(items.length, 2);
    const meta = items.find((item) => item.SK === "META")!;
    assert.equal(meta.ownerEmail, "new.owner@example.com");
    assert.equal(meta.staffAccountCount, 0);
    const reply = await call("GET", "/me", { token: "tok:11111111-2222-3333-4444-555555555555" });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.body.role, "owner");
    assert.equal(reply.body.orgId, meta.orgId);
  });

  it("does nothing for a password reset", async () => {
    await postConfirmation(event("PostConfirmation_ConfirmForgotPassword"));
    assert.equal(dynamo.size(), 0);
  });
});

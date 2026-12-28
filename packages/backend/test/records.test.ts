import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { addDaysTo, call, dynamo, resetWorld, seedManager, seedOrg, seedStaff, seedStaffLogin, seedStore, seedTemplate, startServer, stopServer, takeErrors, type Org } from "./harness.ts";

// The owner's download. The file is put together in the browser (core store-records tests cover it); these check what
// is read, what is never sent, that nothing is missed or repeated between spans, and who may ask.

const WEEK = "2026-12-14";
const STAMP = "2026-12-14T00:00:00.000Z";
const ID = (last: string) => `01J0000000000000000000000${last}`;

describe("the owner's download of a store's records", () => {
  let org: Org;
  let storeId: string;
  let alex: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    storeId = seedStore(org, { name: "Corner", awardCode: "MA000004", jurisdiction: "NSW" });
    alex = seedStaff(org, storeId, { fullName: "Alex Alpha", classification: { awardCode: "MA000004", levelId: "L1" } });
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const put = (SK: string, item: Record<string, unknown>) => dynamo.put({ PK: `STORE#${storeId}`, SK, orgId: org.orgId, storeId, ...item });
  const start = (token = org.owner.token, store = storeId) => call("GET", `/stores/${store}/records`, { token });
  const days = (from: string, to: string, token = org.owner.token) => call("GET", `/stores/${storeId}/records/days?from=${from}&to=${to}`, { token });

  function seedClock(date: string, last: string) {
    const timeId = ID(last);
    put(`TIME#${date}#${alex}#${timeId}`, {
      staffId: alex, timeId, date, fullName: "Alex Alpha", timeZone: "Australia/Sydney", inAt: `${date}T00:00:00.000Z`, breaks: [], outAt: `${date}T04:00:00.000Z`, status: "closed",
      punches: [{ action: "clockIn", at: STAMP, deviceId: "SECRETDEVICE" }], rostered: null, earlyStartMinutes: 0, lateFinishMinutes: 0, needsDecision: ["unrostered"], version: 2, createdAt: STAMP, updatedAt: STAMP,
    });
    return timeId;
  }
  function seedShift(weekStart: string, date: string, extra: Record<string, unknown> = {}) {
    put(`ROSTER#${weekStart}#SHIFT#${date}#${alex}`, { weekStart, date, staffId: alex, templateId: ID("T"), templateName: "Open", startTime: "09:00", endTime: "13:00", unpaidBreakMinutes: 0, createdAt: STAMP, updatedAt: STAMP, ...extra });
  }

  it("says what the store is now and which days it has records for, and never PINs, keys or login ids", async () => {
    seedTemplate(org, storeId);
    seedStaffLogin(org, { storeId, staffId: alex });
    put(`PIN#${alex}`, { staffId: alex, pinHash: "SECRETHASH", pinSalt: "SECRETSALT" });
    put(`KIOSK#${ID("K")}`, { keyHash: "SECRETKEY" });
    seedClock("2024-02-03", "1");
    seedShift(WEEK, WEEK);
    const reply = await start();
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.body.firstDay, "2024-02-03");
    assert.equal(reply.body.lastDay, addDaysTo(WEEK, 6), "to the end of the last roster week");
    assert.equal(reply.body.store.award, "General Retail Industry Award 2020");
    assert.equal(reply.body.staff[0].level, "Retail employee level 1");
    assert.equal(reply.body.staff[0].canSignIn, true);
    assert.equal(reply.body.shiftTemplates.length, 1);
    assert.doesNotMatch(reply.text, /SECRET|userId|orgId|"PK"/);
  });

  it("answers an empty store with no days", async () => {
    const empty = seedStore(org);
    const reply = await start(org.owner.token, empty);
    assert.deepEqual([reply.body.firstDay, reply.body.lastDay, reply.body.timeZone, reply.body.staff], [null, null, null, []]);
  });

  it("gives everything dated in the span, once, with corrections and answers beside the kiosk's times", async () => {
    const timeId = seedClock(WEEK, "1");
    const next = addDaysTo(WEEK, 7);
    seedClock(next, "2");
    put(`CORRECT#${WEEK}#${alex}#${timeId}#01`, {
      staffId: alex, timeId, date: WEEK, number: 1, at: STAMP, byEmail: "boss@example.com", byUserId: org.owner.userId, reason: "Left early",
      before: { inAt: `${WEEK}T00:00:00.000Z`, outAt: `${WEEK}T04:00:00.000Z`, breaks: [] }, beforeNotWorked: false, after: { inAt: `${WEEK}T00:00:00.000Z`, outAt: `${WEEK}T03:00:00.000Z`, breaks: [] },
    });
    seedShift(WEEK, WEEK, { absence: { reason: "sick", note: "Flu", paidLeave: false, recordedAt: STAMP, recordedByEmail: "boss@example.com" } });
    put(`ROSTER#${WEEK}`, { weekStart: WEEK, status: "published", published: { at: STAMP, byUserId: org.owner.userId, byEmail: "boss@example.com", shifts: [{ date: WEEK, staffId: alex, templateName: "Open", startTime: "09:00", endTime: "13:00", unpaidBreakMinutes: 0 }] } });
    put(`PUBLISH#${WEEK}#${STAMP}`, { weekStart: WEEK, at: STAMP, byUserId: org.owner.userId, byEmail: "boss@example.com", firstPublish: true, shiftCount: 1, changeCount: 0, changes: [], names: {} });
    put(`AGREE#${WEEK}#${STAMP}#${WEEK}#${alex}`, { weekStart: WEEK, publishAt: STAMP, date: WEEK, staffId: alex, userId: "SECRETUSER", email: "alex@example.com", agreedAt: STAMP, change: {} });
    put(`REQUEST#${addDaysTo(WEEK, 6)}#${ID("R")}`, {
      requestId: ID("R"), staffId: alex, kind: "annualLeave", startDate: addDaysTo(WEEK, 6), endDate: next, note: null, status: "pending", daysGiven: 20, daysRequired: 14, shortNotice: false,
      createdAt: STAMP, createdByUserId: "SECRETUSER", createdByEmail: "alex@example.com", createdByManager: false, updatedAt: STAMP,
    });
    const first = await days(WEEK, addDaysTo(WEEK, 6));
    assert.equal(first.status, 200, first.text);
    assert.equal(first.body.clock.length, 1);
    assert.equal(first.body.clock[0].record.outAt, `${WEEK}T03:00:00.000Z`);
    assert.equal(first.body.clock[0].original.outAt, `${WEEK}T04:00:00.000Z`);
    assert.equal(first.body.clock[0].corrections[0].reason, "Left early");
    assert.equal(first.body.weeks.length, 1);
    assert.equal(first.body.weeks[0].published.length, 1);
    assert.equal(first.body.weeks[0].draft[0].absence.note, "Flu");
    assert.deepEqual([first.body.requests.length, first.body.publishes.length, first.body.agreements.length], [1, 1, 1]);
    assert.doesNotMatch(first.text, /SECRET|UserId|orgId|"PK"/);
    const second = await days(next, addDaysTo(next, 6));
    assert.deepEqual([second.body.clock.length, second.body.weeks.length, second.body.requests.length, second.body.publishes.length], [1, 0, 0, 0]);
  });

  it("finds time off that began earlier and runs into the period, and nothing else", async () => {
    const request = (startDate: string, endDate: string, last: string, extra: Record<string, unknown> = {}) =>
      put(`REQUEST#${startDate}#${ID(last)}`, {
        requestId: ID(last), staffId: alex, kind: "annualLeave", startDate, endDate, note: last, status: "approved", daysGiven: 20, daysRequired: 14, shortNotice: false,
        createdAt: STAMP, createdByUserId: "SECRETUSER", createdByEmail: "alex@example.com", createdByManager: false, updatedAt: STAMP, ...extra,
      });
    request(addDaysTo(WEEK, -365), WEEK, "1");
    request(addDaysTo(WEEK, -1), addDaysTo(WEEK, 3), "2");
    request(addDaysTo(WEEK, -9), addDaysTo(WEEK, -1), "3");
    request(WEEK, WEEK, "4");
    request(addDaysTo(WEEK, -2), WEEK, "5", { orgId: "someone-else" });
    const reply = await call("GET", `/stores/${storeId}/records/earlier-requests?from=${WEEK}`, { token: org.owner.token });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(reply.body.requests.map((one: { note: string }) => one.note), ["1", "2"]);
    assert.doesNotMatch(reply.text, /SECRET/);
    assert.equal((await call("GET", `/stores/${storeId}/records/earlier-requests?from=soon`, { token: org.owner.token })).status, 400);
  });

  it("names deleted people from the activity history, and never another business's", async () => {
    const log = (at: string, staffId: string, aboutName: string, orgId = org.orgId) =>
      dynamo.put({ PK: `ORG#${orgId}`, SK: `ACTIVITY#${at}#${staffId}`, GSI1PK: `ACT#${storeId}`, GSI1SK: `${at}#${staffId}`, orgId, aboutStaffId: staffId, aboutName });
    log("2026-01-01T00:00:00.000Z", ID("G"), "Kim Old");
    log("2026-02-01T00:00:00.000Z", ID("G"), "Kim New");
    log("2026-02-01T00:00:00.000Z", alex, "Alex Alpha");
    log("2026-02-01T00:00:00.000Z", ID("H"), "Not yours", "someone-else");
    assert.deepEqual((await start()).body.formerStaff, [{ staffId: ID("G"), fullName: "Kim New" }]);
  });

  it("keeps what Fair Work asks for about someone deleted, for the owner only, and nothing else about them", async () => {
    const saved = dynamo.get(`STORE#${storeId}`, `STAFF#${alex}`)!;
    dynamo.put({ ...saved, dateOfBirth: "2008-03-04", startDate: "2025-02-01", positionTitle: "Barista", contactEmail: "private@example.com", contactPhone: "0400000000", certificates: [{ name: "First aid", expiresOn: null }], tradeQualified: true, standingShifts: { "1": ID("T"), "2": null, "3": ID("T"), "4": ID("X"), "5": null, "6": null, "7": null } });
    put(`TEMPLATE#${ID("T")}`, { templateId: ID("T"), name: "Open", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 });
    assert.equal((await call("DELETE", `/stores/${storeId}/staff/${alex}`, { token: org.owner.token })).status, 204);
    const reply = await start();
    const [former] = reply.body.formerStaff;
    assert.equal(reply.body.formerStaff.length, 1);
    assert.deepEqual([former.staffId, former.fullName, former.details.dateOfBirth, former.details.startDate, former.details.level, former.details.positionTitle, former.details.employmentType, former.details.payDetails, former.details.removedByEmail], [alex, saved.fullName, "2008-03-04", "2025-02-01", "Retail employee level 1", "Barista", "casual", "Trade qualified", org.owner.email]);
    assert.doesNotMatch(JSON.stringify([former, dynamo.get(`STORE#${storeId}`, `FORMER#${alex}`)]), /private@example|0400000000|First aid|pinHash/);
    // Their usual week in words, so it still reads once the shift itself is gone
    assert.equal(former.details.usualShifts, "Mon Open 9:00am to 5:00pm, Wed Open 9:00am to 5:00pm");
    // Enough to go on estimating the weeks they worked
    assert.deepEqual(reply.body.wages.formerPeople.map((one: { staffId: string; dateOfBirth: string }) => [one.staffId, one.dateOfBirth]), [[alex, "2008-03-04"]]);
    assert.ok(!reply.body.wages.people.some((one: { staffId: string }) => one.staffId === alex));
    assert.doesNotMatch((await call("GET", `/stores/${storeId}/staff`, { token: org.owner.token })).text, new RegExp(alex));
  });

  it("says who locked a week, and leaves out items of another business", async () => {
    put(`ROSTER#${WEEK}`, { weekStart: WEEK, status: "locked", lockedAt: STAMP, lockedByEmail: "boss@example.com", published: { at: STAMP, byUserId: "SECRETUSER", byEmail: "boss@example.com", shifts: [] } });
    seedShift(WEEK, WEEK, { orgId: "someone-else" });
    const reply = await days(WEEK, WEEK);
    assert.deepEqual(reply.body.weeks, [{ weekStart: WEEK, status: "locked", published: [], locked: { at: STAMP, byEmail: "boss@example.com" }, draft: [] }]);
    assert.ok((await start()).body.settings.some((one: { label: string }) => one.label === "Opening hours"));
  });

  it("refuses spans that are too long, backwards or not dates", async () => {
    assert.equal((await days(WEEK, addDaysTo(WEEK, 30))).status, 200);
    for (const [from, to] of [[WEEK, addDaysTo(WEEK, 31)], [WEEK, addDaysTo(WEEK, -1)], ["2026-02-30", WEEK], [WEEK, "x"]] as const) {
      assert.equal((await days(from, to)).status, 400, `${from} to ${to}`);
    }
    assert.equal((await call("GET", `/stores/${storeId}/records?all=1`, { token: org.owner.token })).status, 400);
  });

  it("works on a removed store, until it is being deleted for good", async () => {
    const store = dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!;
    dynamo.put({ ...store, removedAt: STAMP });
    assert.equal((await start()).status, 200);
    assert.equal((await days(WEEK, WEEK)).status, 200);
    dynamo.put({ ...store, removedAt: STAMP, deletingSince: STAMP });
    assert.equal((await start()).status, 409);
    assert.equal((await days(WEEK, WEEK)).status, 409);
  });

  it("is for the owner of that business only", async () => {
    const manager = seedManager(org, [storeId], "own");
    const staff = seedStaffLogin(org, { storeId, staffId: alex });
    for (const token of [manager.token, staff.token]) {
      assert.equal((await start(token)).status, 403);
      assert.equal((await days(WEEK, WEEK, token)).status, 403);
    }
    assert.equal((await start(seedOrg("b").owner.token)).status, 404);
    assert.equal((await start(org.owner.token, "bad")).status, 400);
    assert.equal((await start(org.owner.token, randomUUID())).status, 400);
  });
});

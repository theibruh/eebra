import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { utcFromLocal } from "@eebra/core/kiosk";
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
  type Login,
  type Org,
} from "./harness.ts";

// The wage cost report's raw data: roster shifts, clock records and decisions for whole weeks. The money is worked
// out in the browser (core wage-report tests cover it); these check what is read, what is never sent, and who may ask.

const ZONE = "Australia/Sydney" as const;
// Monday 28 June 2027: a six week range from here crosses 1 July, when pay rates change
const FROM = "2027-06-28";
let counter = 0;

function at(date: string, time: string): string {
  return new Date(utcFromLocal(ZONE, date, time)).toISOString();
}

function nextId(): string {
  counter += 1;
  return `01J00000000000000000${String(counter).padStart(6, "0")}`;
}

describe("wage cost report", () => {
  let org: Org;
  let otherOrg: Org;
  let storeId: string;
  let otherStoreId: string;
  let sundayStoreId: string;
  let alex: string;
  let manager: Login;
  let ownManager: Login;
  let staff: Login;

  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    otherOrg = seedOrg("b");
    storeId = seedStore(org, { name: "Corner", awardCode: "MA000003", jurisdiction: "NSW" });
    otherStoreId = seedStore(org, { name: "Mall", awardCode: "MA000003", jurisdiction: "NSW" });
    sundayStoreId = seedStore(org, { name: "Sunday start", weekStartDay: 7 });
    alex = seedStaff(org, storeId, { fullName: "Alex Alpha" });
    manager = seedManager(org, [otherStoreId], "m");
    ownManager = seedManager(org, [storeId], "own");
    staff = seedStaffLogin(org, { storeId, staffId: alex }, "alex");
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  function seedShift(weekStart: string, date: string, extra: Record<string, unknown> = {}) {
    dynamo.put({
      PK: `STORE#${storeId}`,
      SK: `ROSTER#${weekStart}#SHIFT#${date}#${alex}`,
      orgId: org.orgId,
      storeId,
      weekStart,
      staffId: alex,
      date,
      templateId: nextId(),
      templateName: "Open",
      startTime: "09:00",
      endTime: "13:00",
      unpaidBreakMinutes: 0,
      createdAt: "2027-01-01T00:00:00.000Z",
      updatedAt: "2027-01-01T00:00:00.000Z",
      ...extra,
    });
  }

  function seedRecord(date: string, extra: Record<string, unknown> = {}) {
    const timeId = nextId();
    dynamo.put({
      PK: `STORE#${storeId}`,
      SK: `TIME#${date}#${alex}#${timeId}`,
      orgId: org.orgId,
      storeId,
      staffId: alex,
      timeId,
      date,
      fullName: "Alex Alpha",
      timeZone: ZONE,
      inAt: at(date, "09:00"),
      breaks: [],
      outAt: at(date, "13:00"),
      status: "closed",
      punches: [{ action: "clockIn", at: at(date, "09:00"), deviceId: "SECRETDEVICE" }],
      rostered: null,
      earlyStartMinutes: 0,
      lateFinishMinutes: 0,
      needsDecision: ["unrostered"],
      version: 1,
      createdAt: at(date, "09:00"),
      updatedAt: at(date, "09:00"),
      ...extra,
    });
    return timeId;
  }

  function seedDecision(date: string, timeId: string) {
    dynamo.put({
      PK: `STORE#${storeId}`,
      SK: `DECISION#${date}#${alex}#${timeId}#unrostered`,
      orgId: org.orgId,
      storeId,
      staffId: alex,
      timeId,
      date,
      kind: "unrostered",
      choice: "approve",
      reason: "Private manager reason",
      finishAt: null,
      decidedAt: "2027-07-01T00:00:00.000Z",
      decidedByUserId: org.owner.userId,
      decidedByEmail: "boss@example.com",
    });
  }

  const report = (query: string, token = org.owner.token, store = storeId) => call("GET", `/stores/${store}/reports/costs?${query}`, { token });

  it("reads roster shifts from 3 weeks before to the week after, and clock times a day either side", async () => {
    const lastWeek = addDaysTo(FROM, 35);
    seedShift(addDaysTo(FROM, -21), addDaysTo(FROM, -21));
    seedShift(addDaysTo(FROM, -28), addDaysTo(FROM, -27));
    seedShift(addDaysTo(lastWeek, 7), addDaysTo(lastWeek, 13));
    seedShift(addDaysTo(lastWeek, 14), addDaysTo(lastWeek, 14));
    // A header is never sent as a shift
    dynamo.put({ PK: `STORE#${storeId}`, SK: `ROSTER#${FROM}`, orgId: org.orgId, storeId, weekStart: FROM, status: "draft" });
    const dayBefore = seedRecord(addDaysTo(FROM, -1));
    seedRecord(addDaysTo(FROM, -2));
    const dayAfter = seedRecord(addDaysTo(lastWeek, 7));
    seedRecord(addDaysTo(lastWeek, 8));
    seedDecision(addDaysTo(FROM, -1), dayBefore);

    const reply = await report(`from=${FROM}&weeks=6`);
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(reply.body.weekStarts, [0, 7, 14, 21, 28, 35].map((days) => addDaysTo(FROM, days)));
    assert.equal(reply.body.timeZone, ZONE);
    assert.deepEqual(reply.body.shifts.map((shift: { date: string }) => shift.date).sort(), [addDaysTo(FROM, -21), addDaysTo(lastWeek, 13)]);
    assert.deepEqual(reply.body.records.map((record: { timeId: string }) => record.timeId).sort(), [dayBefore, dayAfter].sort());
    assert.deepEqual(reply.body.decisions, [{ timeId: dayBefore, kind: "unrostered", choice: "approve", finishAt: null }]);
  });

  it("never sends kiosk ids, punches, sick call notes, decision reasons or who decided", async () => {
    seedShift(FROM, FROM, { absence: { reason: "sick", note: "Private note about a cold", paidLeave: true, recordedAt: "x", recordedByEmail: "boss@example.com" } });
    const timeId = seedRecord(FROM);
    seedDecision(FROM, timeId);
    const reply = await report(`from=${FROM}&weeks=1`);
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(reply.body.shifts[0].absence, { reason: "sick", paidLeave: true });
    assert.doesNotMatch(reply.text, /SECRETDEVICE|punches|Private|boss@example\.com/);
  });

  it("leaves out anything in the store's partition that belongs to another business", async () => {
    seedRecord(FROM, { orgId: otherOrg.orgId });
    const reply = await report(`from=${FROM}&weeks=1`);
    assert.equal(reply.body.records.length, 0);
  });

  it("refuses a range longer than 6 weeks, a bad week count, a bad date and other query fields", async () => {
    for (const query of [
      `from=${FROM}&weeks=7`,
      `from=${FROM}&weeks=0`,
      `from=${FROM}&weeks=-1`,
      `from=${FROM}&weeks=2.5`,
      `from=${FROM}&weeks=abc`,
      `from=${FROM}`,
      `weeks=1`,
      `from=2027-02-30&weeks=1`,
      `from=28-06-2027&weeks=1`,
      `from=${FROM}&weeks=1&staffId=${alex}`,
      `from=${FROM}&from=${FROM}&weeks=1`,
    ]) {
      const reply = await report(query);
      assert.equal(reply.status, 400, `${query}: ${reply.text}`);
    }
  });

  it("follows each store's own week start day", async () => {
    assert.equal((await report(`from=${addDaysTo(FROM, 1)}&weeks=1`)).status, 400);
    // Sunday 27 June 2027 starts a week at the Sunday store, and a Monday doesn't
    assert.equal((await report(`from=${FROM}&weeks=1`, org.owner.token, sundayStoreId)).status, 400);
    const sunday = await report(`from=${addDaysTo(FROM, -1)}&weeks=6`, org.owner.token, sundayStoreId);
    assert.equal(sunday.status, 200, sunday.text);
    // No state: clock times can't be costed, so no time zone
    assert.equal(sunday.body.timeZone, null);
  });

  it("covers a month across a pay rate change in one call", async () => {
    // July 2027 touches the weeks from 28 June to 26 July: five weeks, the first one starting before 1 July
    seedShift(FROM, "2027-06-29");
    seedShift(FROM, "2027-07-01");
    seedShift("2027-07-26", "2027-07-31");
    const reply = await report(`from=${FROM}&weeks=5`);
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(reply.body.shifts.map((shift: { date: string }) => shift.date).sort(), ["2027-06-29", "2027-07-01", "2027-07-31"]);
  });

  it("lets the owner and the store's manager in, and refuses another store's manager, staff and another business", async () => {
    assert.equal((await report(`from=${FROM}&weeks=1`, ownManager.token)).status, 200);
    assert.equal((await report(`from=${FROM}&weeks=1`, manager.token)).status, 403);
    assert.equal((await report(`from=${FROM}&weeks=1`, staff.token)).status, 403);
    assert.equal((await report(`from=${FROM}&weeks=1`, otherOrg.owner.token)).status, 404);
    assert.equal((await call("GET", `/stores/${storeId}/reports/costs?from=${FROM}&weeks=1`)).status, 401);
  });

  it("answers an unknown report path with a JSON 404", async () => {
    const reply = await call("GET", `/stores/${storeId}/reports/other`, { token: org.owner.token });
    assert.equal(reply.status, 404);
  });
});

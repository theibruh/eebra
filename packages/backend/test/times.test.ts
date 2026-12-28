import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { utcFromLocal } from "@eebra/core/kiosk";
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

// The manager's clock times for a week (rostered against clocked, with the decisions made) and a staff member's
// own clocked hours against the published roster. Records are seeded straight into the table; the kiosk tests
// cover how they are made.

const ZONE = "Australia/Sydney" as const;
const TODAY = today();
const WEEK = mondayOf(TODAY);
const LAST_WEEK = addDaysTo(WEEK, -7);
let timeCounter = 0;

function at(date: string, time: string): string {
  return new Date(utcFromLocal(ZONE, date, time)).toISOString();
}

function timeId(): string {
  timeCounter += 1;
  return `01J0000000000000000000${String(timeCounter).padStart(4, "0")}`.slice(0, 26).replace(/[ILOU]/g, "0");
}

describe("clock times", () => {
  let org: Org;
  let otherOrg: Org;
  let storeId: string;
  let otherStoreId: string;
  let alex: string;
  let bo: string;
  let staff: Login;
  let manager: Login;

  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    otherOrg = seedOrg("b");
    storeId = seedStore(org, { name: "Corner", awardCode: "MA000003", jurisdiction: "NSW" });
    otherStoreId = seedStore(org, { name: "Mall", awardCode: "MA000003", jurisdiction: "NSW" });
    alex = seedStaff(org, storeId, { fullName: "Alex Alpha" });
    bo = seedStaff(org, storeId, { fullName: "Bo Beta" });
    staff = seedStaffLogin(org, { storeId, staffId: alex }, "alex");
    manager = seedManager(org, [otherStoreId], "m");
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  function seedRecord(fields: { staffId?: string; date: string; inAt: string; outAt: string | null; rostered?: boolean; status?: string; needsDecision?: string[]; breaks?: unknown[]; store?: string }) {
    const id = timeId();
    const staffId = fields.staffId ?? alex;
    const store = fields.store ?? storeId;
    const record = {
      PK: `STORE#${store}`,
      SK: `TIME#${fields.date}#${staffId}#${id}`,
      orgId: org.orgId,
      storeId: store,
      staffId,
      timeId: id,
      date: fields.date,
      fullName: staffId === alex ? "Alex Alpha" : "Bo Beta",
      timeZone: ZONE,
      inAt: fields.inAt,
      breaks: fields.breaks ?? [],
      outAt: fields.outAt,
      status: fields.status ?? (fields.outAt ? "closed" : "open"),
      punches: [{ action: "clockIn", at: fields.inAt, deviceId: "SECRETDEVICE" }],
      rostered:
        fields.rostered === false
          ? null
          : { date: fields.date, startTime: "09:00", endTime: "13:00", unpaidBreakMinutes: 0, templateName: "Open", startAt: at(fields.date, "09:00"), endAt: at(fields.date, "13:00") },
      earlyStartMinutes: 0,
      lateFinishMinutes: 0,
      needsDecision: fields.needsDecision ?? [],
      earlyLateWindowMinutes: 10,
      overstayMinutes: 10,
      version: 1,
      createdAt: fields.inAt,
      updatedAt: fields.inAt,
    };
    dynamo.put(record);
    return record;
  }

  function seedDecision(record: { date: string; staffId: string; timeId: string; SK: string }, kind: string, choice: string, finishAt: string | null = null) {
    dynamo.put({
      PK: `STORE#${storeId}`,
      SK: `DECISION#${record.date}#${record.staffId}#${record.timeId}#${kind}`,
      orgId: org.orgId,
      storeId,
      staffId: record.staffId,
      timeId: record.timeId,
      timeSK: record.SK,
      date: record.date,
      kind,
      choice,
      reason: "Private manager reason",
      finishAt,
      decidedAt: new Date().toISOString(),
      decidedByUserId: org.owner.userId,
      decidedByEmail: "boss@example.com",
    });
  }

  function publishWeek(weekStart: string, shifts: { date: string; staffId: string; startTime: string; endTime: string }[], status = "published") {
    dynamo.put({
      PK: `STORE#${storeId}`,
      SK: `ROSTER#${weekStart}`,
      orgId: org.orgId,
      storeId,
      weekStart,
      status,
      published: {
        at: new Date().toISOString(),
        byUserId: org.owner.userId,
        byEmail: "boss@example.com",
        shifts: shifts.map((shift) => ({ ...shift, templateName: "Open", unpaidBreakMinutes: 0 })),
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }

  function seedDraftShift(date: string, extra: Record<string, unknown> = {}) {
    const staffId = (extra.staffId as string | undefined) ?? alex;
    dynamo.put({
      PK: `STORE#${storeId}`,
      SK: `ROSTER#${WEEK}#SHIFT#${date}#${staffId}`,
      orgId: org.orgId,
      storeId,
      weekStart: WEEK,
      staffId,
      date,
      templateId: timeId(),
      templateName: "Open",
      startTime: "09:00",
      endTime: "13:00",
      unpaidBreakMinutes: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      ...extra,
    });
  }

  const week = (weekStart = WEEK, token = org.owner.token, store = storeId) => call("GET", `/stores/${store}/times?weekStart=${weekStart}`, { token });
  const myTimes = (who: Login = staff, day = TODAY) => call("GET", `/my/times?today=${day}`, { token: who.token });

  describe("manager week", () => {
    it("returns the week's records and decisions, the day before the week, and never the kiosk ids", async () => {
      const monday = seedRecord({ date: WEEK, inAt: at(WEEK, "08:30"), outAt: at(WEEK, "13:00"), needsDecision: ["earlyStart"] });
      seedDecision(monday, "earlyStart", "rostered");
      const before = seedRecord({ date: addDaysTo(WEEK, -1), inAt: at(addDaysTo(WEEK, -1), "22:00"), outAt: at(WEEK, "02:00") });
      seedRecord({ date: addDaysTo(WEEK, -2), inAt: at(addDaysTo(WEEK, -2), "09:00"), outAt: at(addDaysTo(WEEK, -2), "13:00") });
      seedRecord({ date: addDaysTo(WEEK, 8), inAt: at(addDaysTo(WEEK, 8), "09:00"), outAt: at(addDaysTo(WEEK, 8), "13:00") });
      const reply = await week();
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.timeZone, ZONE);
      assert.deepEqual(reply.body.records.map((record: { timeId: string }) => record.timeId).sort(), [monday.timeId, before.timeId].sort());
      assert.equal(reply.body.decisions.length, 1);
      assert.equal(reply.body.decisions[0].choice, "rostered");
      assert.equal(reply.body.decisions[0].decidedByEmail, "boss@example.com");
      assert.doesNotMatch(reply.text, /SECRETDEVICE|punches/);
    });

    it("compares with the published copy, and keeps shifts added since apart", async () => {
      publishWeek(WEEK, [{ date: WEEK, staffId: alex, startTime: "09:00", endTime: "13:00" }], "locked");
      seedDraftShift(WEEK, { startTime: "06:00", absence: { reason: "sick", note: "Private note", paidLeave: false, recordedAt: "x", recordedByEmail: "boss@example.com" } });
      seedDraftShift(addDaysTo(WEEK, 1), { staffId: bo });
      const reply = await week();
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.rosterWeek.source, "published");
      assert.equal(reply.body.rosterWeek.changesNotCounted, 2);
      assert.deepEqual(
        reply.body.shifts.map((shift: { staffId: string; startTime: string; absence: unknown }) => [shift.staffId, shift.startTime, shift.absence]),
        [[alex, "09:00", { reason: "sick", paidLeave: false }]],
      );
      assert.deepEqual(reply.body.notPublished.map((shift: { staffId: string }) => shift.staffId), [bo]);
      assert.doesNotMatch(reply.text, /Private note|boss@example\.com/);
    });

    it("uses the draft while a week isn't published, and says so", async () => {
      seedDraftShift(WEEK, { startTime: "06:00" });
      const reply = await week();
      assert.deepEqual(reply.body.rosterWeek, { weekStart: WEEK, source: "draft", publishedAt: null, changesNotCounted: 0 });
      assert.deepEqual(reply.body.shifts.map((shift: { startTime: string }) => shift.startTime), ["06:00"]);
    });

    it("works out a forgotten clock out and an overstay as it reads, without writing anything", async () => {
      const longAgo = new Date(Date.now() - 20 * 3600000).toISOString();
      const forgottenDate = longAgo.slice(0, 10);
      seedRecord({ date: forgottenDate, inAt: longAgo, outAt: null, store: otherStoreId });
      const ownerView = await week(mondayOf(forgottenDate), org.owner.token, otherStoreId);
      assert.equal(ownerView.status, 200, ownerView.text);
      const found = ownerView.body.records[0];
      assert.equal(found.forgotten, true);
      assert.equal(found.status, "open");
      // Read only: the record is still open in the table
      assert.equal(dynamo.partition(`STORE#${otherStoreId}`, "TIME#")[0]!.status, "open");
      // A manager of that store sees it too
      assert.equal((await week(mondayOf(forgottenDate), manager.token, otherStoreId)).status, 200);
    });

    it("refuses a week that doesn't start on the store's week start day, a missing week, and other query fields", async () => {
      assert.equal((await week(addDaysTo(WEEK, 1))).status, 400);
      assert.equal((await call("GET", `/stores/${storeId}/times`, { token: org.owner.token })).status, 400);
      assert.equal((await call("GET", `/stores/${storeId}/times?weekStart=${WEEK}&staffId=${alex}`, { token: org.owner.token })).status, 400);
      assert.equal((await call("GET", `/stores/${storeId}/times?weekStart=not-a-date`, { token: org.owner.token })).status, 400);
    });

    it("refuses a manager of another store, staff, and another business", async () => {
      assert.equal((await week(WEEK, manager.token)).status, 403);
      assert.equal((await week(WEEK, staff.token)).status, 403);
      assert.equal((await week(WEEK, otherOrg.owner.token)).status, 404);
    });

    it("reads the day after the week too, since a shift clocked in before midnight Sunday starts in this week", async () => {
      const nextMonday = addDaysTo(WEEK, 7);
      const early = seedRecord({ date: nextMonday, inAt: at(addDaysTo(WEEK, 6), "23:50"), outAt: at(nextMonday, "06:00") });
      seedRecord({ date: addDaysTo(WEEK, 8), inAt: at(addDaysTo(WEEK, 8), "09:00"), outAt: at(addDaysTo(WEEK, 8), "13:00") });
      const reply = await week();
      assert.deepEqual(reply.body.records.map((record: { timeId: string }) => record.timeId), [early.timeId]);
    });

    it("gives no worked minutes for a record closed with no clock out", async () => {
      seedRecord({ date: WEEK, inAt: at(WEEK, "09:00"), outAt: null, status: "noClockOut", needsDecision: ["missingClockOut"] });
      const reply = await week();
      assert.equal(reply.body.records[0].workedMinutes, null);
    });

    it("never lets a manager decide their own clock times, but the owner can decide anyone's", async () => {
      const working = seedManager(org, [storeId], "worker");
      const userKey = { PK: `ORG#${org.orgId}`, SK: `USER#${working.userId}` };
      dynamo.put({ ...dynamo.get(userKey.PK, userKey.SK)!, staffLinks: [{ storeId, staffId: bo }] });
      const own = seedRecord({ staffId: bo, date: WEEK, inAt: at(WEEK, "10:00"), outAt: at(WEEK, "12:00"), rostered: false, needsDecision: ["unrostered"] });
      const path = `/stores/${storeId}/times/${own.date}/${bo}/${own.timeId}/decision`;
      const refused = await call("POST", path, { token: working.token, body: { kind: "unrostered", choice: "approve" } });
      assert.equal(refused.status, 403, refused.text);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "DECISION#").length, 0);
      const someoneElse = seedRecord({ date: WEEK, inAt: at(WEEK, "14:00"), outAt: at(WEEK, "15:00"), rostered: false, needsDecision: ["unrostered"] });
      const allowed = await call("POST", `/stores/${storeId}/times/${someoneElse.date}/${alex}/${someoneElse.timeId}/decision`, {
        token: working.token,
        body: { kind: "unrostered", choice: "approve" },
      });
      assert.equal(allowed.status, 201, allowed.text);
      assert.equal((await call("POST", path, { token: org.owner.token, body: { kind: "unrostered", choice: "approve" } })).status, 201);
    });

    it("deleting someone clears a pointer left with no open record behind it", async () => {
      const closed = seedRecord({ date: WEEK, inAt: at(WEEK, "09:00"), outAt: at(WEEK, "13:00") });
      dynamo.put({ PK: `STORE#${storeId}`, SK: `OPENTIME#${bo}`, staffId: bo, timeSK: closed.SK.replace(alex, bo), inAt: closed.inAt });
      const reply = await call("DELETE", `/stores/${storeId}/staff/${bo}`, { token: org.owner.token });
      assert.equal(reply.status, 204, reply.text);
      assert.equal(dynamo.get(`STORE#${storeId}`, `OPENTIME#${bo}`), undefined);
    });
    it("still reaches the decision route behind it", async () => {
      const record = seedRecord({ date: WEEK, inAt: at(WEEK, "10:00"), outAt: at(WEEK, "12:00"), rostered: false, needsDecision: ["unrostered"] });
      const reply = await call("POST", `/stores/${storeId}/times/${record.date}/${alex}/${record.timeId}/decision`, {
        token: org.owner.token,
        body: { kind: "unrostered", choice: "approve" },
      });
      assert.equal(reply.status, 201, reply.text);
    });
  });

  describe("my times", () => {
    it("shows only my own records with hours after decisions, against the published roster, with no money, reasons or who decided", async () => {
      const early = seedRecord({ date: WEEK, inAt: at(WEEK, "08:30"), outAt: at(WEEK, "13:00"), needsDecision: ["earlyStart"] });
      seedDecision(early, "earlyStart", "rostered");
      seedRecord({ staffId: bo, date: WEEK, inAt: at(WEEK, "09:00"), outAt: at(WEEK, "13:00") });
      publishWeek(WEEK, [
        { date: WEEK, staffId: alex, startTime: "09:00", endTime: "13:00" },
        { date: WEEK, staffId: bo, startTime: "09:00", endTime: "13:00" },
      ]);
      const reply = await myTimes();
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.places.length, 1);
      const place = reply.body.places[0];
      assert.deepEqual(place.weeks.map((entry: { weekStart: string }) => entry.weekStart), [addDaysTo(WEEK, -14), LAST_WEEK, WEEK]);
      const thisWeek = place.weeks[2];
      assert.equal(thisWeek.published, true);
      assert.equal(thisWeek.shifts.length, 1);
      assert.equal(thisWeek.shifts[0].paidMinutes, 240);
      assert.equal(thisWeek.times.length, 1);
      assert.equal(thisWeek.times[0].workedMinutes, 270);
      assert.equal(thisWeek.times[0].pay.paidMinutes, 240);
      assert.equal(thisWeek.times[0].pay.startFrom, "rostered");
      assert.doesNotMatch(reply.text, /Private manager reason|boss@example\.com|Bo Beta|SECRETDEVICE|Cents|cents/);
    });

    it("never shows a draft week's shifts", async () => {
      publishWeek(WEEK, [{ date: WEEK, staffId: alex, startTime: "09:00", endTime: "13:00" }], "draft");
      const reply = await myTimes();
      const thisWeek = reply.body.places[0].weeks[2];
      assert.equal(thisWeek.published, false);
      assert.deepEqual(thisWeek.shifts, []);
    });

    it("never shows staff an unpublished change to a published week", async () => {
      publishWeek(WEEK, [{ date: WEEK, staffId: alex, startTime: "09:00", endTime: "13:00" }]);
      seedDraftShift(WEEK, { startTime: "06:00", templateName: "SECRETDRAFT" });
      seedDraftShift(addDaysTo(WEEK, 1), { templateName: "SECRETDRAFT" });
      const reply = await myTimes();
      assert.deepEqual(reply.body.places[0].weeks[2].shifts.map((shift: { startTime: string }) => shift.startTime), ["09:00"]);
      assert.doesNotMatch(reply.text, /SECRETDRAFT|06:00|notPublished|changesNotCounted/);
    });

    it("costs nothing in hours for a clock in not approved, and a night shift stays on the day it started", async () => {
      seedRecord({ date: LAST_WEEK, inAt: at(LAST_WEEK, "10:00"), outAt: at(LAST_WEEK, "12:00"), rostered: false, needsDecision: ["unrostered"] });
      const rejected = seedRecord({ date: addDaysTo(LAST_WEEK, 1), inAt: at(addDaysTo(LAST_WEEK, 1), "10:00"), outAt: at(addDaysTo(LAST_WEEK, 1), "12:00"), rostered: false, needsDecision: ["unrostered"] });
      seedDecision(rejected, "unrostered", "reject");
      const sunday = addDaysTo(LAST_WEEK, 6);
      seedRecord({ date: sunday, inAt: at(sunday, "22:00"), outAt: at(WEEK, "02:00"), rostered: false, needsDecision: ["unrostered"] });
      const reply = await myTimes();
      const lastWeek = reply.body.places[0].weeks[1];
      const statuses = lastWeek.times.map((entry: { pay: { status: string; paidMinutes: number } }) => [entry.pay.status, entry.pay.paidMinutes]);
      assert.deepEqual(statuses, [["waitingApproval", 0], ["notApproved", 0], ["waitingApproval", 0]]);
      assert.equal(lastWeek.times[2].workedMinutes, 240);
      assert.equal(reply.body.places[0].weeks[2].times.length, 0);
    });

    it("drops a store when access was removed or the person deleted, and refuses a bad today", async () => {
      seedRecord({ date: WEEK, inAt: at(WEEK, "09:00"), outAt: at(WEEK, "13:00") });
      const entry = dynamo.get(`STORE#${storeId}`, `STAFF#${alex}`)!;
      const { userId: _removed, ...withoutLogin } = entry;
      dynamo.put(withoutLogin);
      const reply = await myTimes();
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.body.places, []);
      assert.equal((await myTimes(staff, "2020-01-01")).status, 400);
      assert.equal((await call("GET", `/my/times?today=${TODAY}&staffId=${bo}`, { token: staff.token })).status, 400);
    });

    it("an owner with no staff link gets no places", async () => {
      const reply = await myTimes(org.owner);
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.body.places, []);
    });
  });

  it("says which published days someone was marked away or given off, never why, and tells managers who had leave", async () => {
    const week0 = mondayOf(TODAY);
    const days = [week0, addDaysTo(week0, 1), addDaysTo(week0, 2)];
    publishWeek(week0, days.map((date) => ({ date, staffId: alex, startTime: "09:00", endTime: "13:00" })));
    seedDraftShift(days[0]!, { absence: { reason: "sick", note: "Private note", paidLeave: false, recordedAt: "x", recordedByEmail: "boss@example.com" } });
    const seedLeave = (status: string, date: string, id: string) =>
      dynamo.put({ PK: `STORE#${storeId}`, SK: `REQUEST#${date}#${id}`, GSI1PK: `REQ#${storeId}#${alex}`, GSI1SK: `${date}#${id}`, orgId: org.orgId, storeId, staffId: alex, requestId: id, kind: "other", note: "Private wedding", startDate: date, endDate: date, status });
    seedLeave("approved", days[1]!, "R1");
    seedLeave("pending", days[2]!, "R2");
    const reply = await myTimes();
    assert.equal(reply.status, 200, reply.text);
    const mine = reply.body.places[0].weeks[2].shifts.map((shift: { away: boolean }) => shift.away);
    assert.deepEqual(mine, [true, true, false]);
    assert.doesNotMatch(reply.text, /Private|sick|wedding/);
    const seen = await week(week0);
    assert.deepEqual(seen.body.approvedLeave, [{ staffId: alex, startDate: days[1], endDate: days[1] }]);
    assert.doesNotMatch(seen.text, /wedding/);
  });
});

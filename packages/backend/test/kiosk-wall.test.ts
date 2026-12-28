import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { localMomentIn } from "@eebra/core/kiosk";
import { weekStartFor } from "@eebra/core/roster-week";
import { call, dynamo, resetWorld, startServer, stopServer, takeErrors } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";

// What the tablet is told about each person's day, shown under their name before any PIN.

const ZONE = "Australia/Sydney" as const;
const MINUTE = 60000;

describe("the times under each name on the tablet", () => {
  let world: World;
  let key: string;
  before(startServer);
  after(stopServer);
  beforeEach(async () => {
    resetWorld();
    world = buildWorld();
    dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, `STORE#${world.storeA1}`)!, jurisdiction: "NSW", awardCode: "MA000004" });
    key = (await call("POST", `/stores/${world.storeA1}/kiosks`, { token: world.a.owner.token, body: { label: "Counter" } })).body.key;
    const pin = await call("PUT", `/stores/${world.storeA1}/pins/${world.staffA1}`, { token: world.a.owner.token, body: { pin: "4821" } });
    assert.equal(pin.status, 200, pin.text);
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const local = (minutes: number) => localMomentIn(ZONE, Date.now() + minutes * MINUTE);
  // Minutes from now, in the store's own time
  function publishDay(weekStart: string, shown: object[]) {
    dynamo.put({ PK: `STORE#${world.storeA1}`, SK: `ROSTER#${weekStart}`, orgId: world.a.orgId, storeId: world.storeA1, weekStart, status: "published", published: { at: new Date().toISOString(), byUserId: "x", byEmail: "x", shifts: shown } });
  }
  function seedShift(from: number, to: number, extra: Record<string, unknown> = {}, publish = true) {
    const start = local(from);
    const weekStart = weekStartFor(start.date, 1);
    dynamo.put({
      PK: `STORE#${world.storeA1}`, SK: `ROSTER#${weekStart}#SHIFT#${start.date}#${world.staffA1}`, orgId: world.a.orgId, storeId: world.storeA1, weekStart, date: start.date,
      staffId: world.staffA1, templateId: null, templateName: "Secret name", startTime: start.time, endTime: local(to).time, unpaidBreakMinutes: 30,
      breaks: [{ kind: "meal", minutes: 30, startTime: null }], staffNote: "Bring the keys", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...extra,
    });
    if (publish) publishDay(weekStart, [dynamo.get(`STORE#${world.storeA1}`, `ROSTER#${weekStart}#SHIFT#${start.date}#${world.staffA1}`)!]);
    return start;
  }
  const me = () => call("GET", "/kiosk/me", { headers: { "x-eebra-kiosk": key } });
  const day = async () => (await me()).body.staff.find((person: { staffId: string }) => person.staffId === world.staffA1).day;
  const clock = async (action: string) => {
    const reply = await call("POST", "/kiosk/clock", { headers: { "x-eebra-kiosk": key }, body: { staffId: world.staffA1, pin: "4821", action } });
    assert.ok(reply.status < 300, reply.text);
  };

  it("follows someone through their day, and says nothing but times", async () => {
    // Started a minute ago, so the shift is always on the store's day now or just before midnight
    const start = seedShift(-1, 300);
    const due = await day();
    assert.equal(due.shift.startTime, start.time);
    assert.deepEqual(due.shift.breaks, [{ kind: "meal", minutes: 30, startTime: null }]);
    assert.deepEqual([due.open, due.finishedAt], [null, null]);

    await clock("clockIn");
    await clock("mealStart");
    const eating = await day();
    assert.deepEqual(eating.open.breaks.map((piece: { kind: string; endAt: string | null }) => [piece.kind, piece.endAt]), [["meal", null]]);
    assert.equal(eating.open.breakMinutes.meal, 30);
    assert.equal(eating.shift.startTime, start.time);

    await clock("breakEnd");
    await clock("clockOut");
    const done = await day();
    assert.deepEqual([done.shift, done.open], [null, null]);
    assert.ok(done.finishedAt);
    const text = (await me()).text;
    for (const secret of ["Secret name", "Bring the keys", "needsDecision", "deviceId"]) assert.ok(!text.includes(secret), secret);
  });

  it("shows leave and a sick call only as no shift", async () => {
    const nothing = { shift: null, open: null, finishedAt: null };
    const start = seedShift(-1, 300, { absence: { reason: "sick", at: new Date().toISOString() } });
    assert.deepEqual(await day(), nothing);
    seedShift(-1, 300);
    const id = "01J00000000000000000000009";
    const leave = (status: string) =>
      dynamo.put({ PK: `STORE#${world.storeA1}`, SK: `REQUEST#${start.date}#${id}`, GSI1PK: `REQ#${world.storeA1}#${world.staffA1}`, GSI1SK: `${start.date}#${id}`, requestId: id, orgId: world.a.orgId, storeId: world.storeA1, staffId: world.staffA1, kind: "personalLeave", startDate: start.date, endDate: start.date, status });
    leave("pending");
    assert.ok((await day()).shift, "leave nobody has approved changes nothing");
    leave("approved");
    assert.deepEqual(await day(), nothing);
    assert.ok(!(await me()).text.includes("personalLeave"));
  });

  it("holds a published week to what staff were shown", async () => {
    const start = seedShift(-1, 300);
    const weekStart = weekStartFor(start.date, 1);
    const shown = { date: start.date, staffId: world.staffA1, templateName: "Day", startTime: start.time, endTime: local(200).time, unpaidBreakMinutes: 0 };
    publishDay(weekStart, [shown]);
    assert.equal((await day()).shift.endTime, shown.endTime);
  });

  it("never shows a shift nobody published, one added since, or one taken off, but shows a cover shift", async () => {
    const start = seedShift(-30, 300, {}, false);
    const weekStart = weekStartFor(start.date, 1);
    assert.equal((await day()).shift, null, "a draft week");
    publishDay(weekStart, []);
    assert.equal((await day()).shift, null, "added since");
    seedShift(-30, 300, { coversStaffId: "01J00000000000000000000008" }, false);
    assert.ok((await day()).shift, "covering, so they were asked");
    seedShift(-30, 300);
    dynamo.put({ ...dynamo.get(`STORE#${world.storeA1}`, `ROSTER#${weekStart}#SHIFT#${start.date}#${world.staffA1}`)!, SK: `ROSTER#${weekStart}#GONE` });
    assert.ok((await day()).shift);
  });

  it("leaves the times out for a store with no state, and still lists the names", async () => {
    dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, `STORE#${world.storeA1}`)!, jurisdiction: null });
    const reply = await me();
    assert.equal(reply.status, 200);
    assert.deepEqual(Object.keys(reply.body.staff[0]).sort(), ["displayName", "staffId"]);
  });
});

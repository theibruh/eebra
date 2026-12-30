import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { localMomentIn } from "@eebra/core/kiosk";
import { weekStartFor } from "@eebra/core/roster-week";
import { call, dynamo, resetWorld, seedStaff, startServer, stopServer, takeErrors } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";

// Clock in, breaks and clock out on a kiosk: real server times, one open record per person, the roster shift
// it belongs to, early and late past the store's window, and the odd cases (double taps, switched off kiosks,
// deleted people, other stores).

const KIOSK_HEADER = "x-eebra-kiosk";
const ZONE = "Australia/Sydney" as const;
const MINUTE = 60000;

function kioskCall(method: string, path: string, key: string, body?: unknown) {
  return call(method, path, { body, headers: { [KIOSK_HEADER]: key } });
}

describe("kiosk clock in and out", () => {
  let world: World;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    world = buildWorld();
    setStore(world.storeA1, { jurisdiction: "NSW" });
    setStore(world.storeA2, { jurisdiction: "NSW" });
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  function setStore(storeId: string, fields: Record<string, unknown>) {
    dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, `STORE#${storeId}`)!, ...fields });
  }

  async function makeKiosk(storeId = world.storeA1, label = "Front counter iPad") {
    const reply = await call("POST", `/stores/${storeId}/kiosks`, { token: world.a.owner.token, body: { label } });
    assert.equal(reply.status, 201, reply.text);
    return reply.body as { kiosk: { deviceId: string }; key: string };
  }

  async function setPin(staffId: string, pin: string, storeId = world.storeA1) {
    const reply = await call("PUT", `/stores/${storeId}/pins/${staffId}`, { token: world.a.owner.token, body: { pin } });
    assert.equal(reply.status, 200, reply.text);
  }

  // A roster shift for a person, from and to moments given as minutes from now, in the store's own time
  function seedShift(staffId: string, fromMinutes: number, toMinutes: number, extra: Record<string, unknown> = {}, storeId = world.storeA1) {
    const start = localMomentIn(ZONE, Date.now() + fromMinutes * MINUTE);
    const end = localMomentIn(ZONE, Date.now() + toMinutes * MINUTE);
    const weekStart = weekStartFor(start.date, 1);
    dynamo.put({
      PK: `STORE#${storeId}`,
      SK: `ROSTER#${weekStart}#SHIFT#${start.date}#${staffId}`,
      orgId: world.a.orgId,
      storeId,
      weekStart,
      date: start.date,
      staffId,
      templateId: world.templateA1,
      templateName: "Open",
      startTime: start.time,
      endTime: end.time,
      unpaidBreakMinutes: 30,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...extra,
    });
    return { date: start.date, startTime: start.time, endTime: end.time };
  }

  function clock(key: string, action: string, staffId = world.staffA1, pin = "4821") {
    return kioskCall("POST", "/kiosk/clock", key, { staffId, pin, action });
  }

  function timeRecords(storeId = world.storeA1) {
    return dynamo.partition(`STORE#${storeId}`, "TIME#");
  }

  it("answers 503 when the table is at its limit, so the tablet keeps the tap, and the next try works", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    const busy = () =>
      new TransactionCanceledException({ message: "busy", $metadata: {}, CancellationReasons: [{ Code: "None" }, { Code: "ThrottlingError" }] });
    for (const [action, done] of [["clockIn", 201], ["mealStart", 200], ["breakEnd", 200], ["clockOut", 200]] as const) {
      dynamo.failNext("TransactWriteCommand", busy());
      // A break is one plain write when it has nothing else to save, and that can be turned away too
      dynamo.failNext("UpdateCommand", Object.assign(new Error("busy"), { name: "ThrottlingException" }), (input) => JSON.stringify(input.Key).includes("TIME#"));
      const refused = await clock(made.key, action);
      assert.equal(refused.status, 503, `${action}: ${refused.text}`);
      assert.equal(takeErrors().length, 1);
      dynamo.clearFailures();
      const again = await clock(made.key, action);
      assert.equal(again.status, done, `${action}: ${again.text}`);
    }
    assert.equal(timeRecords().length, 1);
  });

  it("clocks a full shift: in, meal break, back, rest break, back, out, with server times and the kiosk of every tap", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    const shift = seedShift(world.staffA1, 5, 8 * 60);

    const before = await kioskCall("POST", "/kiosk/status", made.key, { staffId: world.staffA1, pin: "4821" });
    assert.equal(before.status, 200, before.text);
    assert.equal(before.body.state, "out");
    assert.deepEqual(before.body.allowedActions, ["clockIn"]);
    assert.equal(before.body.shift.startTime, shift.startTime);
    assert.equal(before.body.shift.unpaidBreakMinutes, 30);
    assert.equal(localMomentIn(ZONE, Date.parse(before.body.shift.startAt)).time, shift.startTime);
    assert.equal(localMomentIn(ZONE, Date.parse(before.body.shift.endAt)).time, shift.endTime);
    assert.equal(before.body.timeZone, ZONE);

    const started = Date.now();
    const clockedIn = await clock(made.key, "clockIn");
    assert.equal(clockedIn.status, 201, clockedIn.text);
    assert.equal(clockedIn.body.state, "in");
    assert.ok(Math.abs(Date.parse(clockedIn.body.at) - started) < 5000, "server time");
    assert.equal(clockedIn.body.record.rostered.startTime, shift.startTime);
    assert.deepEqual(clockedIn.body.record.needsDecision, [], "a few minutes early is inside the window");
    assert.ok(clockedIn.body.record.earlyStartMinutes >= 3 && clockedIn.body.record.earlyStartMinutes <= 5);

    const onMeal = await clock(made.key, "mealStart");
    assert.equal(onMeal.status, 200, onMeal.text);
    assert.equal(onMeal.body.record.breaks[0].kind, "meal");
    // The kiosk counts the break down from the 30 minutes on their roster
    assert.equal(onMeal.body.record.breakMinutes.meal, 30);
    assert.ok([10, 20].includes(onMeal.body.record.breakMinutes.rest));
    assert.deepEqual(onMeal.body.allowedActions, ["breakEnd", "clockOut"]);
    // A second tap, or the other kind of break, says which one is going
    for (const action of ["mealStart", "restStart"]) {
      const twice = await clock(made.key, action);
      assert.equal(twice.status, 409);
      assert.equal(twice.body.reason, "alreadyOnBreak");
      assert.match(twice.body.error, /already on a meal break, since \d{1,2}:\d{2}(am|pm)/);
      assert.equal(twice.body.open.breaks[0].kind, "meal");
    }
    assert.equal((await clock(made.key, "breakEnd")).status, 200);
    assert.equal((await clock(made.key, "restStart")).status, 200);
    assert.equal((await clock(made.key, "breakEnd")).status, 200);
    const out = await clock(made.key, "clockOut");
    assert.equal(out.status, 200, out.text);
    assert.equal(out.body.state, "out");
    assert.deepEqual(out.body.allowedActions, ["clockIn"]);

    const [record] = timeRecords();
    assert.ok(record);
    assert.equal(record.status, "closed");
    assert.equal(record.date, shift.date);
    assert.equal(record.fullName, "Alex Alpha");
    assert.deepEqual((record.breaks as { kind: string; endAt: string | null }[]).map((piece) => [piece.kind, piece.endAt !== null]), [["meal", true], ["rest", true]]);
    const punches = record.punches as { action: string; deviceId: string; at: string }[];
    assert.deepEqual(punches.map((punch) => punch.action), ["clockIn", "mealStart", "breakEnd", "restStart", "breakEnd", "clockOut"]);
    assert.ok(punches.every((punch) => punch.deviceId === made.kiosk.deviceId));
    // Times are saved to the millisecond, never rounded to a minute
    assert.equal(record.inAt, clockedIn.body.at);
    assert.equal(dynamo.get(`STORE#${world.storeA1}`, `OPENTIME#${world.staffA1}`), undefined, "the open pointer goes at clock out");
    // Nothing secret or about the device goes back to the kiosk
    assert.ok(!out.text.includes(made.kiosk.deviceId));
    assert.ok(!out.text.includes("pinHash"));

    // A new shift can start again later
    assert.equal((await clock(made.key, "clockIn")).status, 201);
    assert.equal(timeRecords().length, 2);
  });

  it("opens only one record when two clock ins land at the same moment", async () => {
    const made = await makeKiosk();
    const other = await makeKiosk(world.storeA1, "Back room");
    await setPin(world.staffA1, "4821");
    const replies = await Promise.all([clock(made.key, "clockIn"), clock(other.key, "clockIn"), clock(made.key, "clockIn")]);
    const statuses = replies.map((reply) => reply.status).sort();
    assert.equal(statuses.filter((status) => status === 201).length, 1, JSON.stringify(replies.map((reply) => reply.body)));
    assert.ok(statuses.every((status) => status === 201 || status === 409));
    assert.equal(timeRecords().length, 1);
    const again = await clock(made.key, "clockIn");
    assert.equal(again.status, 409);
    assert.equal(again.body.reason, "alreadyIn");
    assert.match(again.body.error, /already clocked in, since/);
    assert.equal(again.body.state, "in");
  });

  it("refuses moves that don't fit, and clock out on a break ends the break", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    for (const action of ["clockOut", "mealStart", "restStart", "breakEnd"]) {
      const reply = await clock(made.key, action);
      assert.equal(reply.status, 409, action);
      assert.equal(reply.body.reason, "notIn");
    }
    await clock(made.key, "clockIn");
    assert.equal((await clock(made.key, "breakEnd")).body.reason, "notOnBreak");
    await clock(made.key, "restStart");
    const out = await clock(made.key, "clockOut");
    assert.equal(out.status, 200);
    const [record] = timeRecords();
    const breaks = record!.breaks as { startAt: string; endAt: string | null; kind: string }[];
    assert.equal(breaks[0]!.endAt, record!.outAt);
    assert.equal(breaks[0]!.kind, "rest");
  });

  it("refuses the old untyped break and any made up action", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    await clock(made.key, "clockIn");
    for (const action of ["breakStart", "mealbreak", "mealEnd"]) {
      const reply = await clock(made.key, action);
      assert.equal(reply.status, 400, action);
      assert.match(reply.body.error, /mealStart, restStart/);
    }
    assert.deepEqual(timeRecords()[0]!.breaks, []);
  });

  it("stops at 3 meal breaks and 4 rest breaks in one shift", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    await clock(made.key, "clockIn");
    const fill = async (action: string, times: number) => {
      for (let round = 0; round < times; round += 1) {
        assert.equal((await clock(made.key, action)).status, 200);
        assert.equal((await clock(made.key, "breakEnd")).status, 200);
      }
    };
    await fill("mealStart", 3);
    const fourthMeal = await clock(made.key, "mealStart");
    assert.equal(fourthMeal.status, 409);
    assert.equal(fourthMeal.body.reason, "tooManyBreaks");
    assert.deepEqual(fourthMeal.body.allowedActions, ["restStart", "clockOut"]);
    await fill("restStart", 4);
    const fifthRest = await clock(made.key, "restStart");
    assert.equal(fifthRest.status, 409);
    assert.deepEqual(fifthRest.body.allowedActions, ["clockOut"]);
  });

  it("marks a clock in with no rostered shift, or on a sick call, for a manager to approve", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    await setPin(world.staffA1Other, "5937");
    seedShift(world.staffA1Other, -60, 6 * 60, { absence: { reason: "sick", note: null, paidLeave: false, recordedAt: "x", recordedByEmail: "x" } });
    const none = await clock(made.key, "clockIn");
    assert.equal(none.status, 201);
    assert.equal(none.body.record.rostered, null);
    assert.deepEqual(none.body.record.needsDecision, ["unrostered"]);
    const sick = await clock(made.key, "clockIn", world.staffA1Other, "5937");
    assert.equal(sick.status, 201);
    assert.deepEqual(sick.body.record.needsDecision, ["unrostered"]);
    // The record's date is the store's own date at clock in
    assert.equal(sick.body.record.date, localMomentIn(ZONE, Date.now()).date);
  });

  it("holds people to the published copy of a published week, the draft only for sick calls and added shifts", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    await setPin(world.staffA1Other, "5937");
    // Published 5 minutes from now, then moved 2 hours later in the draft and never republished
    const told = localMomentIn(ZONE, Date.now() + 5 * MINUTE);
    const toldEnd = localMomentIn(ZONE, Date.now() + 8 * 60 * MINUTE);
    seedShift(world.staffA1, 2 * 60, 10 * 60);
    // Called in to cover after publishing: only in the draft
    const cover = seedShift(world.staffA1Other, 5, 6 * 60);
    const weekStart = weekStartFor(told.date, 1);
    dynamo.put({
      PK: `STORE#${world.storeA1}`,
      SK: `ROSTER#${weekStart}`,
      orgId: world.a.orgId,
      storeId: world.storeA1,
      weekStart,
      status: "published",
      published: {
        at: new Date().toISOString(),
        byUserId: "x",
        byEmail: "x",
        shifts: [{ date: told.date, staffId: world.staffA1, templateName: "Open", startTime: told.time, endTime: toldEnd.time, unpaidBreakMinutes: 30, staffNote: "Bring the keys" }],
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const status = await kioskCall("POST", "/kiosk/status", made.key, { staffId: world.staffA1, pin: "4821" });
    assert.equal(status.status, 200, status.text);
    assert.equal(status.body.shift.startTime, told.time, "the kiosk shows the published time");
    const moved = await clock(made.key, "clockIn");
    assert.equal(moved.status, 201, moved.text);
    assert.equal(moved.body.record.rostered.startTime, told.time);
    // The note shows after the PIN, before and after clocking in, and is never on the names screen or in the clock record
    assert.equal(status.body.shift.staffNote, "Bring the keys");
    const clockedIn = await kioskCall("POST", "/kiosk/status", made.key, { staffId: world.staffA1, pin: "4821" });
    assert.equal(clockedIn.body.shift.staffNote, "Bring the keys");
    assert.equal((await kioskCall("GET", "/kiosk/me", made.key)).text.includes("Bring the keys"), false);
    assert.equal(JSON.stringify(dynamo.partition(`STORE#${world.storeA1}`, "TIME#")).includes("Bring the keys"), false);
    assert.deepEqual(moved.body.record.needsDecision, [], "on time for the shift they were told about");

    const covering = await clock(made.key, "clockIn", world.staffA1Other, "5937");
    assert.equal(covering.status, 201, covering.text);
    assert.equal(covering.body.record.rostered.startTime, cover.startTime);
  });

  it("treats a sick call on a published shift as not rostered", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    const shift = seedShift(world.staffA1, 5, 6 * 60, { absence: { reason: "sick", note: null, paidLeave: false, recordedAt: "x", recordedByEmail: "x" } });
    const weekStart = weekStartFor(shift.date, 1);
    dynamo.put({
      PK: `STORE#${world.storeA1}`,
      SK: `ROSTER#${weekStart}`,
      orgId: world.a.orgId,
      storeId: world.storeA1,
      weekStart,
      status: "locked",
      published: {
        at: new Date().toISOString(),
        byUserId: "x",
        byEmail: "x",
        shifts: [{ date: shift.date, staffId: world.staffA1, templateName: "Open", startTime: shift.startTime, endTime: shift.endTime, unpaidBreakMinutes: 30 }],
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const sick = await clock(made.key, "clockIn");
    assert.equal(sick.status, 201, sick.text);
    assert.equal(sick.body.record.rostered, null);
    assert.deepEqual(sick.body.record.needsDecision, ["unrostered"]);
  });

  it("flags an early start and a late finish past the store's window, and keeps the real times", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    seedShift(world.staffA1, 40, 5 * 60);
    const early = await clock(made.key, "clockIn");
    assert.deepEqual(early.body.record.needsDecision, ["earlyStart"]);
    assert.ok(early.body.record.earlyStartMinutes >= 38);
    // Pretend the shift finished 25 minutes ago
    const [open] = timeRecords();
    const rostered = open!.rostered as Record<string, unknown>;
    dynamo.put({ ...open!, rostered: { ...rostered, endAt: new Date(Date.now() - 25 * MINUTE).toISOString() } });
    const out = await clock(made.key, "clockOut");
    assert.deepEqual(out.body.record.needsDecision, ["earlyStart", "lateFinish"]);
    assert.ok(out.body.record.lateFinishMinutes >= 24);
    const [closed] = timeRecords();
    assert.equal(closed!.outAt, out.body.at);
  });

  it("uses the store's own window, saved by the owner only", async () => {
    const bad = await call("PATCH", `/stores/${world.storeA1}`, { token: world.a.owner.token, body: { kioskSettings: { earlyLateWindowMinutes: 61 } } });
    assert.equal(bad.status, 400);
    for (const kioskSettings of [{}, { other: 1 }, { overstayMinutes: 2 }, null, "x"]) {
      const reply = await call("PATCH", `/stores/${world.storeA1}`, { token: world.a.owner.token, body: { kioskSettings } });
      assert.equal(reply.status, 400, JSON.stringify(kioskSettings));
    }
    const listed = await call("GET", "/stores", { token: world.managerA1.token });
    assert.deepEqual(listed.body.stores.find((store: { storeId: string }) => store.storeId === world.storeA1).kioskSettings, {
      earlyLateWindowMinutes: 10,
      overstayMinutes: 10,
    });
    const byManager = await call("PATCH", `/stores/${world.storeA1}`, { token: world.managerA1.token, body: { kioskSettings: { earlyLateWindowMinutes: 0 } } });
    assert.equal(byManager.status, 403);
    const saved = await call("PATCH", `/stores/${world.storeA1}`, { token: world.a.owner.token, body: { kioskSettings: { earlyLateWindowMinutes: 0 } } });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.body.kioskSettings, { earlyLateWindowMinutes: 0, overstayMinutes: 10 });

    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    seedShift(world.staffA1, 5, 5 * 60);
    const early = await clock(made.key, "clockIn");
    assert.deepEqual(early.body.record.needsDecision, ["earlyStart"]);
    const [record] = timeRecords();
    assert.equal(record!.earlyLateWindowMinutes, 0);
  });

  it("lets another kiosk of the store clock someone out after the first is switched off", async () => {
    const first = await makeKiosk();
    const second = await makeKiosk(world.storeA1, "Back room");
    await setPin(world.staffA1, "4821");
    await clock(first.key, "clockIn");
    await call("POST", `/stores/${world.storeA1}/kiosks/${first.kiosk.deviceId}/revoke`, { token: world.a.owner.token, body: {} });
    assert.equal((await clock(first.key, "clockOut")).status, 401);
    const out = await clock(second.key, "clockOut");
    assert.equal(out.status, 200, out.text);
    const [record] = timeRecords();
    const punches = record!.punches as { deviceId: string }[];
    assert.deepEqual(punches.map((punch) => punch.deviceId), [first.kiosk.deviceId, second.kiosk.deviceId]);
  });

  it("keeps each store separate, and a kiosk never reaches another store's people", async () => {
    const a1 = await makeKiosk();
    const a2 = await makeKiosk(world.storeA2, "A two counter");
    await setPin(world.staffA1, "4821");
    await clock(a1.key, "clockIn");
    // The same person has no PIN or record at A2
    const elsewhere = await clock(a2.key, "clockIn");
    assert.equal(elsewhere.status, 404);
    assert.equal(elsewhere.body.reason, "noPin");
    const stranger = await clock(a1.key, "clockIn", world.staffB1);
    assert.equal(stranger.status, 404);
    assert.equal(timeRecords(world.storeA2).length, 0);
    // Someone at A2 clocks in there on their own record
    const a2Person = seedStaff(world.a, world.storeA2, { fullName: "Cy Gamma" });
    await setPin(a2Person, "5937", world.storeA2);
    assert.equal((await clock(a2.key, "clockIn", a2Person, "5937")).status, 201);
    assert.equal(timeRecords(world.storeA2).length, 1);
  });

  it("closes the open record as missing a clock out when the person is deleted while clocked in", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1Other, "5937");
    await clock(made.key, "clockIn", world.staffA1Other, "5937");
    const deleted = await call("DELETE", `/stores/${world.storeA1}/staff/${world.staffA1Other}`, { token: world.a.owner.token });
    assert.equal(deleted.status, 204, deleted.text);
    assert.equal(dynamo.get(`STORE#${world.storeA1}`, `OPENTIME#${world.staffA1Other}`), undefined);
    const [record] = timeRecords();
    assert.equal(record!.status, "noClockOut");
    assert.equal(record!.outAt, null, "no finish time is guessed");
    assert.deepEqual(record!.needsDecision, ["unrostered", "missingClockOut"]);
    assert.equal(record!.fullName, "Bo Beta");
    assert.equal((await clock(made.key, "clockOut", world.staffA1Other, "5937")).status, 404);
  });

  it("gives the kiosk its org and the server's time for the wall clock", async () => {
    const made = await makeKiosk();
    const me = await kioskCall("GET", "/kiosk/me", made.key);
    assert.equal(me.body.orgId, world.a.orgId);
    assert.ok(Math.abs(Date.parse(me.body.serverTime) - Date.now()) < 5000);
  });

  it("refuses a store with no state before any PIN is counted, and odd bodies plainly", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    setStore(world.storeA1, { jurisdiction: null });
    for (let round = 0; round < 6; round += 1) {
      const reply = await clock(made.key, "clockIn", world.staffA1, "9999");
      assert.equal(reply.status, 409);
      assert.equal(reply.body.reason, "noTimeZone");
    }
    const status = await kioskCall("POST", "/kiosk/status", made.key, { staffId: world.staffA1, pin: "4821" });
    assert.equal(status.body.reason, "noTimeZone");
    setStore(world.storeA1, { jurisdiction: "NSW" });
    // No wrong tries were counted while the store had no state
    assert.equal((await clock(made.key, "clockIn")).status, 201);

    for (const body of [
      { staffId: world.staffA1, pin: "4821" },
      { staffId: world.staffA1, pin: "4821", action: "clockin" },
      { staffId: world.staffA1, pin: "4821", action: "clockOut", at: "2027-01-01T00:00:00.000Z" },
      { staffId: world.staffA1, pin: 4821, action: "clockOut" },
    ]) {
      const reply = await kioskCall("POST", "/kiosk/clock", made.key, body);
      assert.equal(reply.status, 400, JSON.stringify(body));
    }
    const wrong = await clock(made.key, "clockOut", world.staffA1, "9999");
    assert.equal(wrong.status, 403);
    assert.equal(wrong.body.reason, "wrongPin");
    assert.equal(timeRecords()[0]!.status, "open", "a wrong PIN changes nothing");
  });

  it("finds a shift that started yesterday and runs past midnight", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    // Started 20 hours ago and finishes in 2 hours, so its day is usually yesterday's store date
    const shift = seedShift(world.staffA1, -20 * 60, 2 * 60);
    const reply = await clock(made.key, "clockIn");
    assert.equal(reply.status, 201);
    assert.equal(reply.body.record.rostered?.date, shift.date);
    assert.equal(reply.body.record.date, shift.date);
  });

  it("closes a forgotten clock out from yesterday as missing a clock out, and lets them clock in", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    await clock(made.key, "clockIn");
    const [open] = timeRecords();
    dynamo.put({ ...open!, inAt: new Date(Date.now() - 17 * 3600000).toISOString() });
    const status = await kioskCall("POST", "/kiosk/status", made.key, { staffId: world.staffA1, pin: "4821" });
    assert.equal(status.body.state, "out");
    assert.match(status.body.missedClockOut, /had no clock out, so a manager will set the finish time/);
    const old = dynamo.get(`STORE#${world.storeA1}`, String(open!.SK))!;
    assert.equal(old.status, "noClockOut");
    assert.equal(old.outAt, null);
    assert.ok((old.needsDecision as string[]).includes("missingClockOut"));
    const fresh = await clock(made.key, "clockIn");
    assert.equal(fresh.status, 201, fresh.text);
    assert.equal(timeRecords().length, 2);
  });

  it("tells a clock out on a forgotten record what happened instead of saving a 17 hour shift", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    await clock(made.key, "clockIn");
    const [open] = timeRecords();
    dynamo.put({ ...open!, inAt: new Date(Date.now() - 17 * 3600000).toISOString() });
    const out = await clock(made.key, "clockOut");
    assert.equal(out.status, 409);
    assert.equal(out.body.reason, "missedClockOut");
    assert.match(out.body.error, /You're not clocked in now/);
    assert.equal(timeRecords()[0]!.status, "noClockOut");
  });

  it("tells a second clock out tap when the first one landed", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    await clock(made.key, "clockIn");
    assert.equal((await clock(made.key, "clockOut")).status, 200);
    const again = await clock(made.key, "clockOut");
    assert.equal(again.status, 409);
    assert.equal(again.body.reason, "alreadyOut");
    assert.match(again.body.error, /^You clocked out at \d{1,2}:\d{2}(am|pm)$/);
  });

  it("closes once when two clock outs land at the same moment", async () => {
    const made = await makeKiosk();
    const other = await makeKiosk(world.storeA1, "Back room");
    await setPin(world.staffA1, "4821");
    await clock(made.key, "clockIn");
    const replies = await Promise.all([clock(made.key, "clockOut"), clock(other.key, "clockOut")]);
    assert.equal(replies.filter((reply) => reply.status === 200).length, 1, JSON.stringify(replies.map((reply) => reply.body)));
    const refused = replies.find((reply) => reply.status !== 200)!;
    assert.equal(refused.status, 409);
    assert.equal(refused.body.state ?? "out", "out");
    const [record] = timeRecords();
    assert.equal((record!.punches as unknown[]).length, 2);
  });

  it("counts wrong PINs on the clock route toward the lockout", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    let last = null;
    for (let attempt = 0; attempt < 5; attempt += 1) last = await clock(made.key, "clockIn", world.staffA1, "9999");
    assert.equal(last!.status, 423);
    const right = await clock(made.key, "clockIn");
    assert.equal(right.status, 423);
    assert.equal(timeRecords().length, 0);
  });

  it("says when today's shift is while it is still too early to clock in for it", async () => {
    const made = await makeKiosk();
    await setPin(world.staffA1, "4821");
    const status = () => kioskCall("POST", "/kiosk/status", made.key, { staffId: world.staffA1, pin: "4821" });
    assert.equal((await status()).body.laterToday, null);
    const later = seedShift(world.staffA1, 4 * 60, 8 * 60);
    assert.equal((await status()).body.laterToday, null, "nobody has told them about a draft");
    const weekStart = weekStartFor(later.date, 1);
    const shift = dynamo.get(`STORE#${world.storeA1}`, `ROSTER#${weekStart}#SHIFT#${later.date}#${world.staffA1}`)!;
    dynamo.put({ PK: `STORE#${world.storeA1}`, SK: `ROSTER#${weekStart}`, orgId: world.a.orgId, storeId: world.storeA1, weekStart, status: "published", published: { at: new Date().toISOString(), shifts: [shift] } });
    const reply = await status();
    assert.equal(reply.body.shift, null);
    // Late at night, four hours on is tomorrow
    const isToday = later.date === localMomentIn(ZONE, Date.now()).date;
    assert.deepEqual(reply.body.laterToday, isToday ? { startTime: later.startTime, endTime: later.endTime } : null);
    dynamo.put({
      PK: `STORE#${world.storeA1}`,
      SK: `REQUEST#${later.date}#01JZZZZZZZZZZZZZZZZZZZZZZZ`,
      GSI1PK: `REQ#${world.storeA1}#${world.staffA1}`,
      GSI1SK: later.date,
      status: "approved",
      startDate: later.date,
      endDate: later.date,
    });
    assert.equal((await status()).body.laterToday, null, "they have the day off");
  });
});

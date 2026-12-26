import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { utcFromLocal } from "@eebra/core/kiosk";
import { addDaysTo, call, dynamo, resetWorld, seedManager, seedOrg, seedStaff, seedStore, startServer, stopServer, takeErrors, today, type Login, type Org } from "./harness.ts";

// The one rule that protects pay: a manager who also works shifts can't approve or change their own hours unless the
// owner gave them admin access. Every way hours can change is tried here. A new one belongs in `ways`.

const ZONE = "Australia/Sydney" as const;
const DAY = addDaysTo(today(), -2);
const LATER = addDaysTo(today(), 40);
const DAYS = Object.fromEntries(["1", "2", "3", "4", "5", "6", "7"].map((day) => [day, { from: "09:00", to: "17:00" }]));
const TIME_ID = "01J00000000000000000000001";
const at = (time: string) => new Date(utcFromLocal(ZONE, DAY, time)).toISOString();

describe("a manager's own hours", () => {
  let org: Org;
  let storeId: string;
  let mia: string;
  let bo: string;
  let manager: Login;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    storeId = seedStore(org, { name: "Pub", awardCode: "MA000009", jurisdiction: "NSW", hospitalityBusiness: "other" });
    mia = seedStaff(org, storeId, { fullName: "Mia Manager" });
    bo = seedStaff(org, storeId, { fullName: "Bo Beta" });
    manager = seedManager(org, [storeId], "mia");
    dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!, staffLinks: [{ storeId, staffId: mia }] });
    dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${mia}`)!, userId: manager.userId });
    for (const staffId of [mia, bo]) {
      dynamo.put({
        PK: `STORE#${storeId}`, SK: `TIME#${DAY}#${staffId}#${TIME_ID}`, orgId: org.orgId, storeId, staffId, timeId: TIME_ID, date: DAY, fullName: "Someone", timeZone: ZONE,
        inAt: at("08:00"), breaks: [], outAt: at("18:00"), status: "closed", punches: [], rostered: { date: DAY, startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30, templateName: "Day", startAt: at("09:00"), endAt: at("17:00") },
        earlyStartMinutes: 60, lateFinishMinutes: 60, needsDecision: ["earlyStart", "lateFinish", "noMealBreak"], noteKeys: {}, earlyLateWindowMinutes: 10, overstayMinutes: 10, version: 1, createdAt: at("08:00"), updatedAt: at("18:00"),
      });
    }
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const times = { reason: "Forgot", startDate: DAY, finishDate: DAY, breaks: [] };
  const base = () => `/stores/${storeId}`;
  const record = (staffId: string) => `${base()}/times/${DAY}/${staffId}/${TIME_ID}`;
  const send = (path: string, body: unknown, token = manager.token) => call("POST", path, { token, body });

  function ways(staffId: string): Record<string, () => ReturnType<typeof call>> {
    return {
      "answer an early start": () => send(`${record(staffId)}/decision`, { kind: "earlyStart", choice: "clockIn" }),
      "answer a late finish": () => send(`${record(staffId)}/decision`, { kind: "lateFinish", choice: "clockOut" }),
      "say a missed meal break was offered": () => send(`${record(staffId)}/decision`, { kind: "noMealBreak", choice: "declined", reason: "Went home early" }),
      "add a meal break that wasn't clocked": () => send(`${record(staffId)}/decision`, { kind: "noMealBreak", choice: "hadBreak", breakStart: "12:00", breakEnd: "12:30" }),
      "correct the times": () => send(`${record(staffId)}/corrections`, { ...times, version: 1, startTime: "07:00", finishTime: "18:00" }),
      "mark it as not worked": () => send(`${record(staffId)}/corrections`, { version: 1, reason: "Wrong", notWorked: true }),
      "add a shift nobody clocked": () => send(`${base()}/times`, { ...times, staffId, startTime: "20:00", finishTime: "21:00" }),
      "enter their own leave": () => send(`${base()}/requests`, { staffId, kind: "annualLeave", startDate: LATER, endDate: LATER, today: today() }),
      "set their own availability": () => send(`${base()}/availability`, { staffId, days: DAYS, effectiveFrom: LATER, today: today() }),
    };
  }

  it("can't be approved or changed by them in any way, and nothing is saved by trying", async () => {
    const before = JSON.stringify(dynamo.all());
    for (const [way, tryIt] of Object.entries(ways(mia))) {
      const reply = await tryIt();
      assert.equal(reply.status, 403, `${way}: ${reply.text}`);
      assert.equal(reply.body.ownerDecides, true, way);
    }
    // Nor can they cut the link that says the hours are theirs
    for (const path of [`${base()}/staff/${mia}`, `${base()}/staff/${mia}/access`]) {
      const reply = await call("DELETE", path, { token: manager.token });
      assert.equal(reply.status, 403, `DELETE ${path}: ${reply.text}`);
    }
    assert.equal(JSON.stringify(dynamo.all()), before);
  });

  it("the same requests work for someone else, and each leaves who, when and what on the history", async () => {
    for (const [way, tryIt] of Object.entries(ways(bo))) {
      if (way === "mark it as not worked" || way === "correct the times" || way === "add a meal break that wasn't clocked") continue;
      const before = dynamo.partition(`ORG#${org.orgId}`, "ACTIVITY#").length;
      const reply = await tryIt();
      assert.ok(reply.status < 300, `${way}: ${reply.text}`);
      const entries = dynamo.partition(`ORG#${org.orgId}`, "ACTIVITY#");
      assert.equal(entries.length, before + 1, way);
      const entry = entries[entries.length - 1]!;
      assert.equal(entry.byUserId, manager.userId, way);
      assert.ok(entry.at && entry.what, way);
    }
    // A correction keeps the times before and after, on its own item
    const fixed = await send(`${record(bo)}/corrections`, { ...times, version: dynamo.get(`STORE#${storeId}`, `TIME#${DAY}#${bo}#${TIME_ID}`)!.version, startTime: "08:30", finishTime: "18:00" });
    assert.equal(fixed.status, 201, fixed.text);
    const kept = dynamo.partition(`STORE#${storeId}`, "CORRECT#");
    assert.equal(kept.length, 1);
    assert.equal((kept[0]!.before as { inAt: string }).inAt, at("08:00"));
    assert.equal((kept[0]!.after as { inAt: string }).inAt, at("08:30"));
    assert.equal(kept[0]!.byEmail, manager.email);
  });

  const weekOf = (date: string) => addDaysTo(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
  const NEXT = addDaysTo(today(), 3);
  function putShift(staffId: string, date: string, extra: Record<string, unknown> = {}): string {
    const stamp = "2026-01-01T00:00:00.000Z";
    const weekStart = weekOf(date);
    dynamo.put({ PK: `STORE#${storeId}`, SK: `ROSTER#${weekStart}`, orgId: org.orgId, storeId, weekStart, status: "draft", createdAt: stamp, updatedAt: stamp });
    dynamo.put({
      PK: `STORE#${storeId}`, SK: `ROSTER#${weekStart}#SHIFT#${date}#${staffId}`, orgId: org.orgId, storeId, weekStart, date, staffId, templateId: null, templateName: "One-off",
      startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 0, breaks: [], createdAt: stamp, updatedAt: stamp, ...extra,
    });
    return stamp;
  }
  const shiftPath = (staffId: string, date: string) => `${base()}/rosters/${weekOf(date)}/shifts/${date}/${staffId}`;
  const longer = { startTime: "07:00", endTime: "19:00", breaks: [] };

  function rosterWays(staffId: string, updatedAt: string): Record<string, () => ReturnType<typeof call>> {
    const token = manager.token;
    return {
      "tick extra hours agreed": () => call("PATCH", shiftPath(staffId, NEXT), { token, body: { updatedAt, extraHoursAgreed: true } }),
      "give themselves paid leave": () => call("PATCH", shiftPath(staffId, NEXT), { token, body: { updatedAt, absence: { reason: "sick", paidLeave: true, note: null } } }),
      "lengthen a shift that has been": () => call("PATCH", `${shiftPath(staffId, DAY)}/details`, { token, body: { updatedAt, times: longer } }),
      "replace a shift that has been": () => call("PUT", shiftPath(staffId, DAY), { token, body: { times: longer } }),
      "clear a shift that has been": () => call("DELETE", shiftPath(staffId, DAY), { token }),
    };
  }

  it("on the roster: no paid leave, pay ticks or changes to a day that has passed, but shifts to come are fine", async () => {
    const stamp = putShift(mia, NEXT);
    putShift(mia, DAY);
    const before = JSON.stringify(dynamo.all());
    for (const [way, tryIt] of Object.entries(rosterWays(mia, stamp))) {
      const reply = await tryIt();
      assert.equal(reply.status, 403, `${way}: ${reply.text}`);
      assert.equal(reply.body.ownerDecides, true, way);
    }
    assert.equal(JSON.stringify(dynamo.all()), before);
    // Leave the owner made paid can't be made longer, but its reason can be put right and it stays paid
    const paid = putShift(mia, NEXT, { absence: { reason: "sick", paidLeave: true, note: null, recordedAt: stamp, recordedByEmail: org.owner.email } });
    const stretched = await call("PATCH", `${shiftPath(mia, NEXT)}/details`, { token: manager.token, body: { updatedAt: paid, times: longer } });
    assert.equal(stretched.status, 403, stretched.text);
    const reason = await call("PATCH", shiftPath(mia, NEXT), { token: manager.token, body: { updatedAt: paid, absence: { reason: "other", paidLeave: true, note: "Moved" } } });
    assert.equal(reason.status, 200, reason.text);
    putShift(mia, NEXT);
    // Someone has to roster the manager, and a sick manager has to be able to find cover
    const away = await call("PATCH", shiftPath(mia, NEXT), { token: manager.token, body: { updatedAt: stamp, absence: { reason: "sick", paidLeave: false, note: null } } });
    assert.equal(away.status, 200, away.text);
    const moved = await call("PUT", shiftPath(mia, NEXT), { token: manager.token, body: { times: longer } });
    assert.equal(moved.status, 200, moved.text);
    assert.match(String(dynamo.partition(`ORG#${org.orgId}`, "ACTIVITY#").at(-1)!.before), /marked as away/);
  });

  it("the same roster changes work for someone else, and with admin access", async () => {
    for (const who of ["bo", "mia"] as const) {
      const staffId = who === "bo" ? bo : mia;
      if (who === "mia") dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!, adminAccess: true });
      for (const way of Object.keys(rosterWays(staffId, ""))) {
        const stamp = putShift(staffId, NEXT);
        putShift(staffId, DAY);
        const reply = await rosterWays(staffId, stamp)[way]!();
        assert.ok(reply.status < 300, `${who}, ${way}: ${reply.text}`);
        const entry = dynamo.partition(`ORG#${org.orgId}`, "ACTIVITY#").at(-1)!;
        assert.deepEqual([entry.ownItem, entry.usedAdminAccess], [who === "mia", who === "mia"], way);
      }
    }
  });

  it("can't change what their own pay is worked out from, but can fix their name and phone", async () => {
    const path = `${base()}/staff/${mia}`;
    const patch = (body: unknown) => call("PATCH", path, { token: manager.token, body });
    const saved = (await call("GET", `${base()}/staff`, { token: manager.token })).body.staff as Record<string, unknown>[];
    const me = saved.find((person) => person.staffId === mia)!;
    const otherType = me.employmentType === "casual" ? "partTime" : "casual";
    for (const body of [{ employmentType: otherType }, { dateOfBirth: "1970-01-01" }, { startDate: "2019-01-01" }, { personAllowances: { hasFirstAid: true, hasLiquorLicence: false, launders: false, providesOwnTools: false } }]) {
      const reply = await patch(body);
      assert.equal(reply.status, 403, `${JSON.stringify(body)}: ${reply.text}`);
      assert.equal(reply.body.ownerDecides, true);
    }
    // The form sends everything back, changed or not
    const fine = await patch({ fullName: "Mia M", contactPhone: "0400 000 000", employmentType: me.employmentType, dateOfBirth: me.dateOfBirth });
    assert.equal(fine.status, 200, fine.text);
    const other = await call("PATCH", `${base()}/staff/${bo}`, { token: manager.token, body: { employmentType: otherType } });
    assert.equal(other.status, 200, other.text);
    const entry = dynamo.partition(`ORG#${org.orgId}`, "ACTIVITY#").at(-1)!;
    assert.ok(entry.before && entry.after && entry.before !== entry.after, "the type before and after is kept");
    dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!, adminAccess: true });
    assert.equal((await patch({ employmentType: otherType })).status, 200);
  });

  it("another manager can't cut the link that says the hours are theirs", async () => {
    const friend = seedManager(org, [storeId], "friend");
    for (const path of [`${base()}/staff/${mia}`, `${base()}/staff/${mia}/access`]) {
      const reply = await call("DELETE", path, { token: friend.token });
      assert.equal(reply.status, 403, `DELETE ${path}: ${reply.text}`);
    }
    assert.equal(dynamo.get(`STORE#${storeId}`, `STAFF#${mia}`)!.userId, manager.userId);
  });

  it("admin access allows them, marked on the history as their own", async () => {
    dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!, adminAccess: true });
    const reply = await ways(mia)["answer an early start"]!();
    assert.equal(reply.status, 201, reply.text);
    const entry = dynamo.partition(`ORG#${org.orgId}`, "ACTIVITY#").at(-1)!;
    assert.deepEqual([entry.ownItem, entry.usedAdminAccess], [true, true]);
  });
});

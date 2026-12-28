import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ulid } from "ulid";
import { ACTIVITY_PAGE_SIZE, buildActivityRecord } from "@eebra/core/activity";
import { addDaysTo, call, dynamo, resetWorld, seedStaff, startServer, stopServer, takeErrors, today, type Login } from "./harness.ts";
import { transactionClash } from "./fakes/fake-dynamo.ts";
import { buildWorld, type World } from "./world.ts";

// The activity history (one permanent record per change, saved with it) and admin access (who may decide their own)

const LATER = addDaysTo(today(), 40);
const DAYS = Object.fromEntries(["1", "2", "3", "4", "5", "6", "7"].map((day) => [day, { from: "09:00", to: "17:00" }]));

let world: World;

function history(orgId = world.a.orgId) {
  return dynamo.partition(`ORG#${orgId}`, "ACTIVITY#");
}

// Makes a manager also a person on a store's Staff list, as the invite route would leave them
function linkToStaff(login: Login, storeId: string, staffId: string): void {
  const userKey = [`ORG#${world.a.orgId}`, `USER#${login.userId}`] as const;
  const user = dynamo.get(...userKey)!;
  dynamo.put({ ...user, staffLinks: [...((user.staffLinks as unknown[]) ?? []), { storeId, staffId }] });
  dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, userId: login.userId });
}

async function setAdmin(manager: Login, adminAccess: boolean) {
  const reply = await call("PATCH", `/managers/${manager.userId}`, { token: world.a.owner.token, body: { adminAccess } });
  assert.equal(reply.status, 200, reply.text);
  return reply;
}

function setUp(): void {
  resetWorld();
  world = buildWorld();
}

describe("activity history: one record for each change", () => {
  before(startServer);
  after(stopServer);
  beforeEach(setUp);
  afterEach(() => assert.deepEqual(takeErrors(), []));

  // Does one change and hands back the only record it left
  async function oneRecord(run: () => ReturnType<typeof call>, action: string, words: RegExp) {
    const before = history().length;
    const reply = await run();
    assert.ok(reply.status < 300, `${action}: ${reply.status} ${reply.text}`);
    const added = history().slice(before);
    assert.deepEqual(added.map((entry) => entry.action), [action]);
    assert.match(String(added[0]!.what), words);
    assert.ok(JSON.stringify(added[0]).length < 2500, "stays small");
    return { reply, record: added[0]! };
  }
  async function noRecord(run: () => ReturnType<typeof call>, status?: number) {
    const before = history().length;
    const reply = await run();
    if (status !== undefined) assert.equal(reply.status, status, reply.text);
    assert.equal(history().length, before, "nothing changed, so nothing on the history");
  }

  it("covers the Staff list, sign ins and PINs", async () => {
    const token = world.managerA1.token;
    const base = `/stores/${world.storeA1}`;
    const added = await oneRecord(
      () => call("POST", `${base}/staff`, { token, body: { fullName: "Eve New", dateOfBirth: "1990-02-03", employmentType: "casual" } }),
      "staff.add",
      /^added Eve New to the Staff list$/,
    );
    assert.equal(added.record.byUserId, world.managerA1.userId);
    assert.equal(added.record.byRole, "manager");
    assert.equal(added.record.storeId, world.storeA1);
    assert.equal(added.record.GSI1PK, `ACT#${world.storeA1}`);
    const path = `${base}/staff/${added.reply.body.staffId}`;
    const edited = await oneRecord(() => call("PATCH", path, { token, body: { dateOfBirth: "1991-05-06", contactPhone: "0400 111 222" } }), "staff.edit", /date of birth and phone$/);
    for (const secret of ["1990-02-03", "1991-05-06", "0400 111 222"]) assert.ok(!JSON.stringify(edited.record).includes(secret));
    // Saving the whole form again with nothing different
    await noRecord(() => call("PATCH", path, { token, body: { fullName: "Eve New", employmentType: "casual", dateOfBirth: "1991-05-06", standingShifts: { "1": null } } }), 200);

    const pin = await oneRecord(() => call("PUT", `${base}/pins/${added.reply.body.staffId}`, { token, body: { pin: "4821" } }), "pin.set", /Eve New's kiosk PIN/);
    assert.ok(!JSON.stringify(Object.values(pin.record).filter((v) => v !== pin.record.activityId)).includes('"4821"'));
    assert.ok(!("pin" in pin.record) && !JSON.stringify(pin.record).includes("pinHash"));
    await oneRecord(() => call("DELETE", `${base}/pins/${added.reply.body.staffId}`, { token }), "pin.remove", /removed Eve New's kiosk PIN/);
    await noRecord(() => call("DELETE", `${base}/pins/${added.reply.body.staffId}`, { token }), 204);

    await oneRecord(() => call("POST", `${path}/access`, { token, body: { email: "eve@example.com" } }), "signIn.invited", /invited Eve New/);
    // An invite is sent again at most once in a few minutes
    const eve = dynamo.all().find((item) => item.email === "eve@example.com" && String(item.SK).startsWith("USER#"))!;
    dynamo.put({ ...eve, createdAt: "2026-01-01T00:00:00.000Z" });
    await oneRecord(() => call("POST", `${path}/access`, { token, body: { email: "eve@example.com" } }), "signIn.resent", /invite email again/);
    await oneRecord(() => call("DELETE", `${path}/access`, { token }), "signIn.remove", /removed Eve New's sign in/);
    await noRecord(() => call("DELETE", `${path}/access`, { token }), 204);
    await oneRecord(() => call("DELETE", path, { token }), "staff.delete", /deleted Eve New/);
    await noRecord(() => call("DELETE", path, { token }), 404);
  });

  it("covers shifts, the roster week, publish, lock and unlock", async () => {
    const token = world.a.owner.token;
    const base = `/stores/${world.storeA1}`;
    const template = await oneRecord(() => call("POST", `${base}/shift-templates`, { token, body: { name: "Late", startTime: "10:00", endTime: "18:00" } }), "template.add", /Late/);
    const templatePath = `${base}/shift-templates/${template.reply.body.templateId}`;
    const change = await oneRecord(() => call("PATCH", templatePath, { token, body: { endTime: "19:00" } }), "template.edit", /Late/);
    assert.match(String(change.record.before), /6:00pm/);
    assert.match(String(change.record.after), /7:00pm/);
    await noRecord(() => call("PATCH", templatePath, { token, body: { endTime: "19:00" } }), 200);

    const week = `${base}/rosters/${world.weekStart}`;
    const cell = `${week}/shifts/${world.weekDate}/${world.staffA1}`;
    const put = await oneRecord(() => call("PUT", cell, { token, body: { templateId: template.reply.body.templateId } }), "roster.assign", /Alex Alpha/);
    assert.equal(put.record.before, null);
    const sick = await oneRecord(
      () => call("PATCH", cell, { token, body: { updatedAt: put.reply.body.updatedAt, absence: { reason: "sick", note: "Private illness", paidLeave: false } } }),
      "roster.mark",
      /Alex Alpha/,
    );
    assert.ok(!/sick|illness/i.test(JSON.stringify(sick.record)), "why someone is away is never on the history");
    await oneRecord(() => call("DELETE", cell, { token }), "roster.clear", /Alex Alpha/);
    await noRecord(() => call("DELETE", cell, { token }), 204);

    const loaded = await call("GET", week, { token });
    await oneRecord(() => call("POST", `${week}/publish`, { token, body: { updatedAt: loaded.body.updatedAt } }), "roster.publish", /published/);
    await noRecord(() => call("POST", `${week}/publish`, { token, body: { updatedAt: "2000-01-01T00:00:00.000Z" } }), 409);
    await oneRecord(() => call("POST", `${week}/lock`, { token, body: { today: today() } }), "roster.lock", /locked/);
    await noRecord(() => call("PUT", cell, { token, body: { templateId: world.templateA1 } }), 409);
    await noRecord(() => call("POST", `${week}/unlock`, { token: world.managerA1.token, body: {} }), 403);
    await oneRecord(() => call("POST", `${week}/unlock`, { token, body: {} }), "roster.unlock", /unlocked/);
    await oneRecord(() => call("DELETE", templatePath, { token }), "template.delete", /Late/);
    await noRecord(() => call("DELETE", templatePath, { token }), 404);
  });

  it("records a fill once, however many shifts it adds", async () => {
    const token = world.managerA1.token;
    const weekStart = addDaysTo(world.weekStart, 42);
    for (const staffId of [world.staffA1, world.staffA1Other]) {
      dynamo.put({
        ...dynamo.get(`STORE#${world.storeA1}`, `STAFF#${staffId}`)!,
        standingShifts: { "1": world.templateA1, "2": world.templateA1, "3": null, "4": null, "5": null, "6": null, "7": null },
      });
    }
    const path = `/stores/${world.storeA1}/rosters/${weekStart}/fill`;
    const { record, reply } = await oneRecord(() => call("POST", path, { token, body: { today: today() } }), "roster.fill", /4/);
    assert.equal(reply.body.added.length, 4);
    assert.equal(record.storeId, world.storeA1);
    await noRecord(() => call("POST", path, { token, body: { today: today() } }), 200);
  });

  it("covers stores, kiosks, managers and admin access", async () => {
    const token = world.a.owner.token;
    const kiosk = await oneRecord(() => call("POST", `/stores/${world.storeA1}/kiosks`, { token, body: { label: "Front" } }), "kiosk.on", /Front/);
    const secret = String(kiosk.reply.body.key).split(".").pop()!;
    assert.ok(!JSON.stringify(kiosk.record).includes(secret));
    const revoke = `/stores/${world.storeA1}/kiosks/${kiosk.reply.body.kiosk.deviceId}/revoke`;
    await oneRecord(() => call("POST", revoke, { token, body: {} }), "kiosk.off", /Front/);
    await noRecord(() => call("POST", revoke, { token, body: {} }), 200);

    const store = await oneRecord(() => call("POST", "/stores", { token, body: { name: "Third", awardCode: "MA000004", jurisdiction: "NSW" } }), "store.add", /Third/);
    const storePath = `/stores/${store.reply.body.storeId}`;
    const edit = await oneRecord(
      () => call("PATCH", storePath, { token, body: { name: "Third St", awardCode: "MA000004", jurisdiction: "NSW", policies: { leaveNoticeDays: 7 }, openingHours: null, address: null, weekStartDay: 1 } }),
      "store.edit",
      /settings: name and notice rules$/,
    );
    assert.equal(edit.record.before, "Third");
    assert.equal(edit.record.after, "Third St");
    await noRecord(() => call("PATCH", storePath, { token, body: { name: "Third St", policies: { leaveNoticeDays: 7 }, kioskSettings: { overstayMinutes: 10 } } }), 200);
    await oneRecord(() => call("POST", `${storePath}/remove`, { token, body: {} }), "store.remove", /^removed the store Third St$/);
    await noRecord(() => call("POST", `${storePath}/remove`, { token, body: {} }), 200);
    await oneRecord(() => call("POST", `${storePath}/restore`, { token, body: {} }), "store.restore", /^restored the store Third St$/);
    await noRecord(() => call("POST", `${storePath}/restore`, { token, body: {} }), 200);
    await noRecord(() => call("POST", `${storePath}/delete`, { token, body: { confirmName: "Third St" } }), 409);

    const invited = await oneRecord(() => call("POST", "/managers", { token, body: { email: "m3@example.com", storeIds: [world.storeA1] } }), "manager.invite", /m3@example.com/);
    assert.equal(invited.record.storeId, null);
    assert.equal(invited.record.GSI1PK, undefined);
    const managerPath = `/managers/${invited.reply.body.manager.userId}`;
    const moved = await oneRecord(() => call("PATCH", managerPath, { token, body: { storeIds: [world.storeA2] } }), "manager.stores", /m3@example.com/);
    assert.deepEqual([moved.record.before, moved.record.after], ["A one", "A two"]);
    await noRecord(() => call("PATCH", managerPath, { token, body: { storeIds: [world.storeA2] } }), 200);
    await oneRecord(() => call("PATCH", managerPath, { token, body: { adminAccess: true } }), "manager.adminOn", /admin access/);
    await noRecord(() => call("PATCH", managerPath, { token, body: { adminAccess: true } }), 200);
    await oneRecord(() => call("PATCH", managerPath, { token, body: { adminAccess: false } }), "manager.adminOff", /admin access/);
    await oneRecord(() => call("DELETE", managerPath, { token }), "manager.remove", /m3@example.com/);
    await noRecord(() => call("DELETE", managerPath, { token }), 204);

    const promoted = await oneRecord(() => call("POST", "/managers", { token, body: { email: world.staffLoginA.email, storeIds: [world.storeA1] } }), "manager.promote", /manager/);
    assert.equal(promoted.reply.body.manager.adminAccess, false);
  });

  it("covers requests and availability entered and decided by a manager", async () => {
    const token = world.managerA1.token;
    const base = `/stores/${world.storeA1}`;
    const entered = await oneRecord(
      () => call("POST", `${base}/requests`, { token, body: { staffId: world.staffA1, kind: "personalLeave", startDate: LATER, endDate: addDaysTo(LATER, 2), today: today(), note: "Surgery" } }),
      "request.enter",
      /Alex Alpha's personal leave/,
    );
    assert.ok(!JSON.stringify(entered.record).includes("Surgery"));
    const saved = entered.reply.body.request ?? entered.reply.body;
    const decide = `${base}/requests/${saved.startDate}/${saved.requestId}/decision`;
    await oneRecord(() => call("POST", decide, { token, body: { action: "cancel" } }), "request.cancel", /cancelled Alex Alpha's/);
    await noRecord(() => call("POST", decide, { token, body: { action: "cancel" } }), 409);
    const set = await oneRecord(
      () => call("POST", `${base}/availability`, { token, body: { staffId: world.staffA1, days: DAYS, effectiveFrom: LATER, today: today() } }),
      "availability.set",
      /Alex Alpha/,
    );
    const pattern = set.reply.body.availability ?? set.reply.body;
    await oneRecord(
      () => call("POST", `${base}/availability/${world.staffA1}/${LATER}/${pattern.availabilityId}/decision`, { token, body: { action: "cancel" } }),
      "availability.cancel",
      /Alex Alpha/,
    );
  });

  it("leaves no change and no record when the write is refused, and only one when a clash is tried again", async () => {
    const token = world.a.owner.token;
    const path = `/stores/${world.storeA1}/staff/${world.staffA1}`;
    for (let round = 0; round < 3; round += 1) dynamo.failNext("TransactWriteCommand", transactionClash(2));
    await noRecord(() => call("PATCH", path, { token, body: { fullName: "Lost" } }), 409);
    assert.equal(dynamo.get(`STORE#${world.storeA1}`, `STAFF#${world.staffA1}`)!.fullName, "Alex Alpha");
    dynamo.failNext("TransactWriteCommand", transactionClash(2));
    await oneRecord(() => call("PATCH", path, { token, body: { fullName: "Kept" } }), "staff.edit", /name/);
  });
});

describe("GET /activity", () => {
  before(startServer);
  after(stopServer);
  beforeEach(setUp);
  afterEach(() => assert.deepEqual(takeErrors(), []));

  function seedRecord(at: string, storeId: string | null, by: Login, orgId = world.a.orgId, kind: "staff" | "managers" = "staff") {
    const record = buildActivityRecord({
      actor: { orgId, userId: by.userId, email: by.email, role: "manager" },
      store: storeId ? { storeId, name: "Shop" } : null,
      event: { kind, action: "test", what: `did ${at}` },
      at,
      activityId: ulid(),
      ownItem: false,
      usedAdminAccess: false,
    });
    dynamo.put({ ...record });
    return record;
  }
  const minute = (count: number) => new Date(Date.UTC(2026, 10, 1) + count * 60000).toISOString();

  it("pages newest first with nothing missed or shown twice, with and without a store", async () => {
    const total = ACTIVITY_PAGE_SIZE * 2 + 7;
    // Three share each minute, so the place in the list must hold when times are equal
    for (let count = 0; count < total; count += 1) seedRecord(minute(Math.floor(count / 3)), count % 2 ? world.storeA1 : world.storeA2, world.managerA1);
    for (const [query, expected] of [["", total], [`store=${world.storeA1}`, Math.floor(total / 2)]] as const) {
      const seen: string[] = [];
      let last = "9";
      let before: string | null = null;
      do {
        const reply = await call("GET", `/activity?${query}${before ? `&before=${encodeURIComponent(before)}` : ""}`, { token: world.a.owner.token });
        assert.equal(reply.status, 200, reply.text);
        assert.ok(reply.body.entries.length <= ACTIVITY_PAGE_SIZE);
        assert.equal("people" in reply.body, before === null);
        for (const entry of reply.body.entries) {
          assert.ok(entry.at <= last);
          last = entry.at;
          seen.push(entry.id);
        }
        before = reply.body.nextBefore;
      } while (before);
      assert.equal(seen.length, expected);
      assert.equal(new Set(seen).size, expected);
    }
  });

  it("keeps going past a long run of records that don't match the filter", async () => {
    const wanted = seedRecord(minute(0), world.storeA1, world.managerA2);
    for (let count = 1; count <= 1100; count += 1) seedRecord(minute(count), world.storeA1, world.managerA1);
    const path = `/activity?by=${world.managerA2.userId}`;
    const first = await call("GET", path, { token: world.a.owner.token });
    assert.deepEqual(first.body.entries, []);
    assert.ok(first.body.nextBefore, "there is more to look through");
    const second = await call("GET", `${path}&before=${encodeURIComponent(first.body.nextBefore)}`, { token: world.a.owner.token });
    assert.deepEqual(second.body.entries.map((entry: { id: string }) => entry.id), [wanted.activityId]);
    assert.equal(second.body.nextBefore, null);
  });

  it("shows owners everything, managers only their own stores and nothing about managers, and staff nothing", async () => {
    seedRecord(minute(1), world.storeA1, world.managerA1);
    seedRecord(minute(2), world.storeA2, world.managerA2);
    seedRecord(minute(3), null, world.a.owner, world.a.orgId, "managers");
    seedRecord(minute(4), world.storeB1, world.b.owner, world.b.orgId);
    const owner = await call("GET", "/activity", { token: world.a.owner.token });
    assert.equal(owner.body.entries.length, 3);
    assert.equal(owner.body.people.length, 3);
    const manager = await call("GET", "/activity", { token: world.managerA1.token });
    assert.deepEqual(manager.body.entries.map((entry: { storeId: string }) => entry.storeId), [world.storeA1]);
    assert.deepEqual(manager.body.people.map((person: { userId: string }) => person.userId).sort(), [world.a.owner.userId, world.managerA1.userId].sort());
    assert.equal((await call("GET", "/activity?kind=managers", { token: world.managerA1.token })).body.entries.length, 0);
    assert.equal((await call("GET", `/activity?by=${world.managerA2.userId}`, { token: world.managerA1.token })).body.entries.length, 0);
    assert.equal((await call("GET", `/activity?store=${world.storeA2}`, { token: world.managerA1.token })).status, 403);
    assert.equal((await call("GET", "/activity", { token: world.staffLoginA.token })).status, 403);
    // Another business's store answers just like one that never existed
    const stranger = await call("GET", `/activity?store=${world.storeB1}`, { token: world.a.owner.token });
    const ghost = await call("GET", `/activity?store=${ulid()}`, { token: world.a.owner.token });
    assert.equal(stranger.text, ghost.text);
    assert.deepEqual(stranger.body.entries, []);
    assert.equal(stranger.body.nextBefore, null);
  });

  it("refuses odd filters", async () => {
    for (const query of ["store=x", "by=a%20b", "kind=nope", "before=x", "before=", "nope=1", "store=a&store=b", "by=a&by=b", "before=a&before=b"]) {
      assert.equal((await call("GET", `/activity?${query}`, { token: world.a.owner.token })).status, 400, query);
    }
  });

  it("keeps a deleted store's history for the owner", async () => {
    const made = await call("POST", "/stores", { token: world.a.owner.token, body: { name: "Gone", awardCode: "MA000004", jurisdiction: "NSW" } });
    const storePath = `/stores/${made.body.storeId}`;
    const person = await call("POST", `${storePath}/staff`, { token: world.a.owner.token, body: { fullName: "Eve Gone", dateOfBirth: "1990-02-03", employmentType: "casual" } });
    assert.equal(person.status, 201);
    assert.equal((await call("POST", `${storePath}/remove`, { token: world.a.owner.token, body: {} })).status, 200);
    // Long enough ago for the delete to start straight away
    const saved = dynamo.get(`ORG#${world.a.orgId}`, `STORE#${made.body.storeId}`)!;
    dynamo.put({ ...saved, removedAt: new Date(Date.now() - 3600000).toISOString() });
    let done = false;
    for (let step = 0; step < 5 && !done; step += 1) {
      const reply = await call("POST", `${storePath}/delete`, { token: world.a.owner.token, body: { confirmName: "Gone" } });
      assert.equal(reply.status, 200, reply.text);
      done = reply.body.done;
    }
    assert.ok(done);
    assert.equal((await call("POST", `${storePath}/delete`, { token: world.a.owner.token, body: { confirmName: "Gone" } })).status, 404);
    const reply = await call("GET", `/activity?store=${made.body.storeId}`, { token: world.a.owner.token });
    assert.deepEqual(reply.body.entries.map((entry: { action: string }) => entry.action), ["store.delete", "store.deleteStart", "store.remove", "staff.add", "store.add"]);
    assert.ok(reply.body.entries.every((entry: { storeName: string }) => entry.storeName === "Gone"));
  });

  it("has no way to change or delete a record", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      assert.equal((await call(method, "/activity", { token: world.a.owner.token, body: {} })).status, 404);
    }
  });
});

describe("admin access: deciding your own", () => {
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    setUp();
    mine = seedStaff(world.a, world.storeA1, { fullName: "Mia Manager" });
    linkToStaff(world.managerA1, world.storeA1, mine);
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));
  let mine: string;

  function seedClockRecord(staffId: string) {
    const timeId = ulid();
    const inAt = new Date(Date.now() - 3 * 3600000).toISOString();
    const outAt = new Date(Date.now() - 3600000).toISOString();
    dynamo.put({
      PK: `STORE#${world.storeA1}`, SK: `TIME#${today()}#${staffId}#${timeId}`, orgId: world.a.orgId, storeId: world.storeA1, staffId, timeId,
      fullName: "Test Person", date: today(), timeZone: "Australia/Sydney", inAt, breaks: [], outAt, status: "closed", rostered: null, needsDecision: ["unrostered"], noteKeys: {},
      earlyLateWindowMinutes: 10, overstayMinutes: 10, version: 1, createdAt: inAt, updatedAt: outAt,
    });
    return `/stores/${world.storeA1}/times/${today()}/${staffId}/${timeId}/decision`;
  }

  // The three kinds, each as the call that approves the manager's own waiting item
  async function ownItems(token: string): Promise<Record<string, () => ReturnType<typeof call>>> {
    const base = `/stores/${world.storeA1}`;
    const asked = await call("POST", "/my/requests", { token, body: { storeId: world.storeA1, kind: "annualLeave", startDate: LATER, endDate: LATER, today: today() } });
    assert.equal(asked.status, 201, asked.text);
    const pattern = await call("POST", "/my/availability", { token, body: { storeId: world.storeA1, days: DAYS, effectiveFrom: LATER, today: today() } });
    assert.equal(pattern.status, 201, pattern.text);
    const clockPath = seedClockRecord(mine);
    return {
      request: () => call("POST", `${base}/requests/${LATER}/${asked.body.requestId}/decision`, { token, body: { action: "approve" } }),
      availability: () => call("POST", `${base}/availability/${mine}/${LATER}/${pattern.body.availabilityId}/decision`, { token, body: { action: "approve" } }),
      clock: () => call("POST", clockPath, { token, body: { kind: "unrostered", choice: "approve" } }),
    };
  }

  it("refuses all three the same way without it, and leaves nothing on the history", async () => {
    const items = await ownItems(world.managerA1.token);
    const before = history().length;
    const replies = [];
    for (const [label, decide] of Object.entries(items)) {
      const reply = await decide();
      assert.equal(reply.status, 403, `${label}: ${reply.text}`);
      assert.equal(reply.body.ownerDecides, true);
      replies.push(reply.text);
    }
    assert.equal(new Set(replies).size, 1, "the same answer for each");
    // Entering one for yourself is approving it yourself
    const base = `/stores/${world.storeA1}`;
    const entered = await call("POST", `${base}/requests`, { token: world.managerA1.token, body: { staffId: mine, kind: "annualLeave", startDate: LATER, endDate: LATER, today: today() } });
    assert.equal(entered.status, 403, entered.text);
    const set = await call("POST", `${base}/availability`, { token: world.managerA1.token, body: { staffId: mine, days: DAYS, effectiveFrom: LATER, today: today() } });
    assert.equal(set.status, 403, set.text);
    assert.equal(history().length, before);
    // Someone else's is still theirs to decide
    const other = await call("POST", seedClockRecord(world.staffA1Other), { token: world.managerA1.token, body: { kind: "unrostered", choice: "approve" } });
    assert.ok(other.status < 300, other.text);
  });

  it("allows all three with it, each marked as their own, and stops the moment it is taken away", async () => {
    await setAdmin(world.managerA1, true);
    const items = await ownItems(world.managerA1.token);
    assert.equal((await items.request!()).status, 200);
    assert.equal((await items.availability!()).status, 200);
    const own = history().filter((entry) => entry.byUserId === world.managerA1.userId);
    assert.equal(own.length, 2);
    for (const entry of own) {
      assert.equal(entry.ownItem, true);
      assert.equal(entry.usedAdminAccess, true);
      assert.match(String(entry.what), /approved their own/);
    }
    await setAdmin(world.managerA1, false);
    const refused = await items.clock!();
    assert.equal(refused.status, 403, refused.text);
    await setAdmin(world.managerA1, true);
    assert.ok((await items.clock!()).status < 300);
  });

  it("refuses when it is taken away between the sign in check and the save", async () => {
    await setAdmin(world.managerA1, true);
    const items = await ownItems(world.managerA1.token);
    const before = history().length;
    const key = [`ORG#${world.a.orgId}`, `USER#${world.managerA1.userId}`] as const;
    dynamo.onCommand((command) => {
      if (command === "TransactWriteCommand") dynamo.put({ ...dynamo.get(...key)!, adminAccess: false });
    });
    for (const decide of Object.values(items)) {
      dynamo.put({ ...dynamo.get(...key)!, adminAccess: true });
      const reply = await decide();
      assert.equal(reply.status, 403, reply.text);
    }
    assert.equal(history().length, before);
  });

  it("owners always decide their own", async () => {
    const ownerStaff = seedStaff(world.a, world.storeA1, { fullName: "Olga Owner" });
    linkToStaff(world.a.owner, world.storeA1, ownerStaff);
    const reply = await call("POST", seedClockRecord(ownerStaff), { token: world.a.owner.token, body: { kind: "unrostered", choice: "approve" } });
    assert.ok(reply.status < 300, reply.text);
    const last = history().at(-1)!;
    assert.equal(last.ownItem, true);
    assert.equal(last.usedAdminAccess, false);
  });

  it("does not count their own waiting items on their Dashboard, and does for the owner", async () => {
    await ownItems(world.managerA1.token);
    const read = async (token: string) => {
      const reply = await call("GET", `/attention?today=${today()}`, { token });
      return reply.body.stores.find((entry: { storeId: string }) => entry.storeId === world.storeA1);
    };
    const manager = await read(world.managerA1.token);
    assert.equal(manager.pendingRequests.count, 0);
    assert.equal(manager.pendingAvailability.count ?? manager.pendingAvailability, 0);
    const owner = await read(world.a.owner.token);
    assert.equal(owner.pendingRequests.count, 1);
    await setAdmin(world.managerA1, true);
    assert.equal((await read(world.managerA1.token)).pendingRequests.count, 1);
  });

  it("lets an admin manager unlock a week at their own store only", async () => {
    const week = (storeId: string) => `/stores/${storeId}/rosters/${world.weekStart}`;
    for (const storeId of [world.storeA1, world.storeA2]) {
      assert.equal((await call("POST", `${week(storeId)}/publish`, { token: world.a.owner.token, body: { updatedAt: null } })).status, 200);
      assert.equal((await call("POST", `${week(storeId)}/lock`, { token: world.a.owner.token, body: { today: today() } })).status, 200);
    }
    assert.equal((await call("POST", `${week(world.storeA1)}/unlock`, { token: world.managerA1.token, body: {} })).status, 403);
    await setAdmin(world.managerA1, true);
    assert.equal((await call("POST", `${week(world.storeA2)}/unlock`, { token: world.managerA1.token, body: {} })).status, 403);
    assert.equal((await call("POST", `${week(world.storeA1)}/unlock`, { token: world.managerA1.token, body: {} })).status, 200);
    assert.equal(history().at(-1)!.usedAdminAccess, true);
  });

  it("gives nothing else: no stores, no managers, no admin access for anyone", async () => {
    await setAdmin(world.managerA1, true);
    const token = world.managerA1.token;
    const before = history().length;
    for (const [method, path, body] of [
      ["POST", "/stores", { name: "Mine", awardCode: "MA000004", jurisdiction: "NSW" }],
      ["PATCH", `/stores/${world.storeA1}`, { name: "Mine" }],
      ["POST", `/stores/${world.storeA1}/remove`, {}],
      ["POST", `/stores/${world.storeA1}/restore`, {}],
      ["POST", `/stores/${world.storeA1}/delete`, { confirmName: "A one" }],
      ["GET", "/managers", undefined],
      ["POST", "/managers", { email: "friend@example.com", storeIds: [world.storeA1] }],
      ["PATCH", `/managers/${world.managerA1.userId}`, { storeIds: [world.storeA1, world.storeA2] }],
      ["PATCH", `/managers/${world.managerA2.userId}`, { adminAccess: true }],
      ["DELETE", `/managers/${world.managerA2.userId}`, undefined],
    ] as const) {
      assert.equal((await call(method, path, { token, body })).status, 403, `${method} ${path}`);
    }
    assert.equal(history().length, before);
  });

  it("is given only through a clean owner request, and shows on /me and the managers list", async () => {
    const path = `/managers/${world.managerA1.userId}`;
    const token = world.a.owner.token;
    for (const body of [{}, { adminAccess: "yes" }, { adminAccess: null }, { adminAccess: true, role: "owner" }, { adminAccess: true, storeIds: [] }, [], { storeIds: [world.storeB1] }]) {
      assert.equal((await call("PATCH", path, { token, body })).status, 400, JSON.stringify(body));
    }
    assert.equal((await call("PATCH", path, { token: world.b.owner.token, body: { adminAccess: true } })).status, 404);
    // Not for staff logins or the owner's own login
    for (const login of [world.staffLoginA, world.a.owner]) {
      assert.equal((await call("PATCH", `/managers/${login.userId}`, { token, body: { adminAccess: true } })).status, 404);
    }
    assert.equal((await call("GET", "/me", { token: world.managerA1.token })).body.adminAccess, false);
    const given = await setAdmin(world.managerA1, true);
    assert.equal(given.body.manager.adminAccess, true);
    assert.ok(given.body.manager.adminAccessSince);
    assert.deepEqual(given.body.manager.storeIds, [world.storeA1], "their stores stay");
    assert.equal((await call("GET", "/me", { token: world.managerA1.token })).body.adminAccess, true);
    const taken = await setAdmin(world.managerA1, false);
    assert.equal(taken.body.manager.adminAccessSince, null);
  });

  it("leaves one record when the owner double taps", async () => {
    const path = `/managers/${world.managerA1.userId}`;
    const both = await Promise.all([1, 2].map(() => call("PATCH", path, { token: world.a.owner.token, body: { adminAccess: true } })));
    for (const reply of both) assert.equal(reply.status, 200, reply.text);
    assert.equal(history().filter((entry) => entry.action === "manager.adminOn").length, 1);
  });

  it("won't let any manager cut the link that says which items are theirs, admin access or not", async () => {
    const path = `/stores/${world.storeA1}/staff/${mine}`;
    for (const adminAccess of [false, true]) {
      await setAdmin(world.managerA1, adminAccess);
      for (const target of [path, `${path}/access`]) {
        const reply = await call("DELETE", target, { token: world.managerA1.token });
        assert.equal(reply.status, 403, reply.text);
      }
    }
    assert.ok(dynamo.get(`STORE#${world.storeA1}`, `STAFF#${mine}`)!.userId);
    assert.equal((await call("DELETE", `${path}/access`, { token: world.a.owner.token })).status, 204);
  });
});

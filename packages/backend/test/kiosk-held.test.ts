import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { constants, createPublicKey, publicEncrypt, randomUUID } from "node:crypto";
import { sealText } from "@eebra/core/held-taps";
import { call, dynamo, resetWorld, seedStaff, startServer, stopServer, takeErrors } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";

// Taps a tablet kept while it couldn't reach Eebra: sent later, used once, at the time they were tapped, and never lost.

const MINUTE = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();

describe("taps a kiosk kept without a connection", () => {
  let world: World;
  let kiosk: { key: string; deviceId: string; sealKey: string };
  before(startServer);
  after(stopServer);
  beforeEach(async () => {
    resetWorld();
    world = buildWorld();
    dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, `STORE#${world.storeA1}`)!, jurisdiction: "NSW" });
    kiosk = await makeKiosk();
    await setPin(world.staffA1, "4821");
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const token = () => world.a.owner.token;
  const kioskCall = (method: string, path: string, body?: unknown, key = kiosk.key) => call(method, path, { body, headers: { "x-eebra-kiosk": key } });
  async function makeKiosk() {
    const made = await call("POST", `/stores/${world.storeA1}/kiosks`, { token: token(), body: { label: "Counter" } });
    const me = await kioskCall("GET", "/kiosk/me", undefined, made.body.key);
    return { key: made.body.key as string, deviceId: made.body.kiosk.deviceId as string, sealKey: me.body.sealKey as string };
  }
  async function setPin(staffId: string, pin: string) {
    assert.equal((await call("PUT", `/stores/${world.storeA1}/pins/${staffId}`, { token: token(), body: { pin } })).status, 200);
  }
  // What the tablet makes. pin is locked with the tablet's key.
  function tap(action: string, at: string, { staffId = world.staffA1, pin = "4821", sealKey = kiosk.sealKey } = {}) {
    const plain = { tapId: randomUUID() as string, staffId, action: action as "clockIn", at };
    const key = createPublicKey({ key: Buffer.from(sealKey, "base64"), format: "der", type: "spki" });
    return { ...plain, sealed: publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(sealText(plain, pin))).toString("base64") };
  }
  const send = (body: unknown, key = kiosk.key) => kioskCall("POST", "/kiosk/held", body, key);
  async function took(body: unknown) {
    const reply = await send(body);
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(reply.body, { received: true });
  }
  const records = () => dynamo.partition(`STORE#${world.storeA1}`, "TIME#");
  const notes = (kind: string) => dynamo.partition(`STORE#${world.storeA1}`, "NOTE#").filter((note) => note.kind === kind);
  const clock = (action: string, staffId = world.staffA1, pin = "4821") => kioskCall("POST", "/kiosk/clock", { staffId, pin, action });

  it("a whole shift tapped with no connection lands at the times it was tapped, for a manager to confirm once", async () => {
    const times = { in: ago(500), meal: ago(300), back: ago(270), out: ago(20) };
    await took(tap("clockIn", times.in));
    await took(tap("mealStart", times.meal));
    await took(tap("breakEnd", times.back));
    await took(tap("clockOut", times.out));
    const [record] = records();
    assert.equal(records().length, 1);
    assert.equal(record!.inAt, times.in);
    assert.deepEqual(record!.breaks, [{ kind: "meal", startAt: times.meal, endAt: times.back }]);
    assert.equal(record!.outAt, times.out);
    assert.equal(record!.status, "closed");
    assert.ok((record!.needsDecision as string[]).includes("tabletTime"));
    assert.equal(notes("tabletTime").length, 1);
    assert.equal(notes("heldTap").length, 0);
    assert.ok((record!.punches as { sentAt?: string }[]).every((punch) => punch.sentAt));

    const inbox = await call("GET", "/inbox", { token: token() });
    const note = inbox.body.notes.find((one: { kind: string }) => one.kind === "tabletTime");
    assert.equal(note.words.question, "Are these times right?");
    assert.match(note.words.detail, /meal break/);
    const path = `/stores/${world.storeA1}/times/${record!.date}/${world.staffA1}/${record!.timeId}/decision`;
    assert.equal((await call("POST", path, { token: token(), body: { kind: "tabletTime", choice: "approve" } })).status, 201);
    const after = await call("GET", "/inbox", { token: token() });
    const closed = after.body.notes.find((one: { kind: string }) => one.kind === "tabletTime");
    assert.equal(closed.waiting, false);
    assert.equal(closed.resolved.words, "Times are right");
  });

  it("the same tap sent again, also at the same moment, counts once", async () => {
    const one = tap("clockIn", ago(30));
    const replies = await Promise.all([send(one), send(one), send(one)]);
    assert.ok(replies.some((reply) => reply.status === 200));
    await took(one);
    await took(one);
    assert.equal(records().length, 1);
    assert.equal(notes("heldTap").length, 0);
  });

  it("a tap whose answer was lost, but which arrived, isn't counted twice", async () => {
    assert.equal((await clock("clockIn")).status, 201);
    await took(tap("clockIn", new Date().toISOString()));
    assert.equal(records().length, 1);
    assert.equal(records()[0]!.tabletUntil, undefined);
    assert.equal(notes("heldTap").length + notes("tabletTime").length, 0);
  });

  // A record as if they had clocked in on the pad, this long ago
  async function startedOnline(minutes: number) {
    await took(tap("clockIn", ago(minutes)));
    const [record] = records();
    // Through JSON, so what is undefined isn't there at all
    dynamo.put(JSON.parse(JSON.stringify({ ...record!, tabletUntil: undefined, needsDecision: [], noteKeys: {}, punches: (record!.punches as object[]).map((punch) => ({ ...punch, sentAt: undefined })) })));
    for (const note of notes("tabletTime")) dynamo.remove(note.PK as string, note.SK as string);
  }

  it("started online, finished with no connection: only then is there something to confirm", async () => {
    await startedOnline(200);
    assert.equal(notes("tabletTime").length, 0);
    await took(tap("clockOut", ago(10)));
    assert.deepEqual([records()[0]!.status, notes("tabletTime").length], ["closed", 1]);
    assert.ok((records()[0]!.needsDecision as string[]).includes("tabletTime"));
  });

  it("an outage that runs overnight: the finish still lands after Eebra closed the shift, and that question goes", async () => {
    const out = ago(9 * 60);
    await startedOnline(17 * 60);
    await call("GET", "/inbox", { token: token() });
    assert.equal(records()[0]!.status, "noClockOut");
    assert.equal(notes("missingClockOut").filter((note) => note.GSI1PK).length, 1);
    await took(tap("clockOut", out));
    const [record] = records();
    assert.deepEqual([records().length, record!.status, record!.outAt], [1, "closed", out]);
    assert.equal((record!.needsDecision as string[]).includes("missingClockOut"), false);
    assert.equal(notes("missingClockOut").filter((note) => note.GSI1PK).length, 0);
    assert.equal(notes("heldTap").length, 0);
    assert.equal(dynamo.partition(`STORE#${world.storeA1}`, "OPENTIME#").length, 0);
  });

  it("a finish a manager already set stands, and nothing is counted on top of it", async () => {
    const start = Date.now() - 17 * 60 * MINUTE;
    await startedOnline(17 * 60);
    await call("GET", "/inbox", { token: token() });
    const [record] = records();
    const finish = new Date(start + 8 * 60 * MINUTE);
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(finish).map((part) => [part.type, part.value]));
    const answer = await call("POST", `/stores/${world.storeA1}/times/${record!.date}/${world.staffA1}/${record!.timeId}/decision`, { token: token(), body: { kind: "missingClockOut", choice: "setFinish", reason: "Asked", finishDate: `${parts.year}-${parts.month}-${parts.day}`, finishTime: `${parts.hour}:${parts.minute}` } });
    assert.equal(answer.status, 201, answer.text);
    const at = (hours: number) => new Date(start + hours * 60 * MINUTE).toISOString();
    await took(tap("clockOut", at(3.5)));
    await took(tap("clockIn", at(4)));
    await took(tap("clockOut", at(7.9)));
    assert.equal(records().length, 1);
    assert.equal(notes("heldTap").length, 3);
  });

  it("a start, an end by mistake and a start again within three minutes are all kept", async () => {
    await took(tap("clockIn", ago(60)));
    await took(tap("clockOut", ago(59)));
    await took(tap("clockIn", ago(58)));
    await took(tap("clockIn", ago(57)));
    assert.deepEqual(records().map((record) => record.status).sort(), ["closed", "open"]);
    assert.equal(notes("heldTap").length, 0);
  });

  it("someone deleted from the staff list is still named, and it isn't called a wrong PIN", async () => {
    await took(tap("clockIn", ago(300)));
    await took(tap("clockOut", ago(200)));
    const name = dynamo.get(`STORE#${world.storeA1}`, `STAFF#${world.staffA1}`)!.fullName;
    dynamo.remove(`STORE#${world.storeA1}`, `STAFF#${world.staffA1}`);
    await took(tap("clockIn", ago(100)));
    assert.deepEqual(notes("heldTap").map((note) => [note.tapWhy, note.fullName]), [["gone", name]]);
  });

  it("a manager can't confirm a time that came in after they looked", async () => {
    await took(tap("clockIn", ago(200)));
    const note = (await call("GET", "/inbox", { token: token() })).body.notes.find((one: { kind: string }) => one.kind === "tabletTime");
    await took(tap("clockOut", ago(10)));
    const path = `/stores/${world.storeA1}/times/${note.time.date}/${world.staffA1}/${note.time.timeId}/decision`;
    const answer = (seenAt: string) => call("POST", path, { token: token(), body: { kind: "tabletTime", choice: "approve", seenAt } });
    assert.equal((await answer(note.seenAt)).status, 409);
    const fresh = (await call("GET", "/inbox", { token: token() })).body.notes.find((one: { kind: string; waiting: boolean }) => one.kind === "tabletTime" && one.waiting);
    assert.equal((await answer(fresh.seenAt)).status, 201);
  });

  it("another kept tap after a manager confirmed is asked about again", async () => {
    await took(tap("clockIn", ago(200)));
    const [record] = records();
    const path = `/stores/${world.storeA1}/times/${record!.date}/${world.staffA1}/${record!.timeId}/decision`;
    assert.equal((await call("POST", path, { token: token(), body: { kind: "tabletTime", choice: "approve" } })).status, 201);
    // Another kept tap after that answer is asked about again
    await took(tap("clockOut", ago(10)));
    assert.equal(notes("tabletTime").length, 2);
    assert.equal(notes("tabletTime").filter((note) => note.GSI1PK).length, 1);
    assert.equal((await call("POST", path, { token: token(), body: { kind: "tabletTime", choice: "approve" } })).status, 201);
  });

  it("a wrong PIN, or one moved from another tap, is never used and the manager hears of it", async () => {
    await took(tap("clockIn", ago(30), { pin: "9753" }));
    const good = tap("clockIn", ago(30));
    await took({ ...good, tapId: randomUUID() });
    await took({ ...good, at: ago(400) });
    await took({ ...tap("clockIn", ago(20)), sealed: `${"A".repeat(342)}==` });
    assert.equal(records().length, 0);
    assert.equal(notes("heldTap").length, 4);
    assert.ok(notes("heldTap").every((note) => note.tapWhy === "pin" && note.needsDecision === false));
    const inbox = await call("GET", "/inbox", { token: token() });
    assert.match(inbox.body.notes[0].words.title, /tapped Start shift, and it isn't on their clock times/);
    assert.ok(inbox.body.notes[0].day);
  });

  it("wrong PINs count towards the same lockout as on the pad, and the answer never says which were right", async () => {
    for (let index = 0; index < 5; index += 1) await took(tap("clockIn", ago(30), { pin: "9753" }));
    assert.equal((await clock("clockIn")).status, 423);
  });

  it("taps that no longer fit become notes: ending what never started, before something already there, too old, from the future", async () => {
    await took(tap("clockOut", ago(30)));
    assert.equal((await clock("clockIn")).status, 201);
    await took(tap("clockIn", ago(60)));
    await took(tap("clockIn", ago(8 * 24 * 60)));
    await took(tap("clockOut", ago(-60)));
    assert.deepEqual(notes("heldTap").map((note) => note.tapWhy).sort(), ["ahead", "fit", "old", "order"]);
    assert.equal(records().length, 1);
  });

  it("a manager's own correction ends the question", async () => {
    await took(tap("clockIn", ago(300)));
    await took(tap("clockOut", ago(60)));
    const [record] = records();
    const reply = await call("POST", `/stores/${world.storeA1}/times/${record!.date}/${world.staffA1}/${record!.timeId}/corrections`, { token: token(), body: { version: record!.version, reason: "Tablet clock was wrong", notWorked: true } });
    assert.equal(reply.status, 201, reply.text);
    assert.deepEqual(reply.body.needsDecision, []);
    assert.equal(notes("tabletTime").filter((note) => note.GSI1PK).length, 0);
  });

  it("a switched off tablet can't send, and the private key never leaves", async () => {
    const all = await Promise.all([kioskCall("GET", "/kiosk/me"), call("GET", `/stores/${world.storeA1}/kiosks`, { token: token() })]);
    const secret = dynamo.get(`STORE#${world.storeA1}`, `KIOSK#${kiosk.deviceId}`)!.sealPrivate as string;
    for (const reply of all) assert.ok(!reply.text.includes(secret) && !reply.text.includes("sealPrivate"));
    await call("POST", `/stores/${world.storeA1}/kiosks/${kiosk.deviceId}/revoke`, { token: token(), body: {} });
    assert.equal((await send(tap("clockIn", ago(5)))).status, 401);
  });

  it("a tablet from before this existed gets a key the next time it opens", async () => {
    const item = { ...dynamo.get(`STORE#${world.storeA1}`, `KIOSK#${kiosk.deviceId}`)! };
    delete item.sealPublic;
    delete item.sealPrivate;
    dynamo.put(item);
    const { sealKey } = (await kioskCall("GET", "/kiosk/me")).body;
    await took(tap("clockIn", ago(5), { sealKey }));
    assert.equal(records().length, 1);
  });

  it("one tablet can't flood the Inbox", async () => {
    const item = dynamo.get(`STORE#${world.storeA1}`, `KIOSK#${kiosk.deviceId}`)!;
    dynamo.put({ ...item, heldNotes: { date: new Date().toISOString().slice(0, 10), count: 100 } });
    assert.equal((await send(tap("clockOut", ago(5)))).status, 409);
    assert.equal(notes("heldTap").length, 0);
  });

  it("50 people on Monday morning, from three tablets, with double taps: everyone once", async () => {
    const people = Array.from({ length: 50 }, (_, index) => seedStaff(world.a, world.storeA1, { fullName: `Person ${index}` }));
    for (const staffId of people) await setPin(staffId, "4821");
    const tablets = [kiosk, await makeKiosk(), await makeKiosk()];
    // Each tablet's queue goes one after another, the tablets at the same time, and every fourth person taps twice
    await Promise.all(
      tablets.map(async (tablet, which) => {
        for (const [index, staffId] of people.entries()) {
          if (index % 3 !== which) continue;
          const body = { staffId, pin: "4821", action: "clockIn" };
          const replies = await Promise.all([kioskCall("POST", "/kiosk/clock", body, tablet.key), ...(index % 4 === 0 ? [kioskCall("POST", "/kiosk/clock", body, tablet.key)] : [])]);
          assert.ok(replies.some((reply) => reply.status === 201), replies.map((reply) => reply.text).join());
        }
      }),
    );
    assert.equal(records().length, 50);
    assert.equal(new Set(records().map((record) => record.staffId)).size, 50);
    // And home again with the connection down: kept, then sent
    const finish = new Date().toISOString();
    for (const [index, staffId] of people.entries()) {
      const tablet = tablets[(index + 1) % 3]!;
      assert.equal((await send(tap("clockOut", finish, { staffId, sealKey: tablet.sealKey }), tablet.key)).status, 200);
    }
    assert.equal(records().filter((record) => record.status === "closed").length, 50);
    assert.equal(notes("heldTap").length, 0);
  });
});

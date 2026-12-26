import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { localMomentIn } from "@eebra/core/kiosk";
import { weekStartFor } from "@eebra/core/roster-week";
import { call, dynamo, resetWorld, startServer, stopServer, takeErrors } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";

// The manager's inbox: notes written with the punch they are about, read and unread per person, decisions on
// early starts, late finishes, clock ins with no shift and missing clock outs, never edited, one per kind, and
// overstays worked out when the inbox is read.

const KIOSK_HEADER = "x-eebra-kiosk";
const ZONE = "Australia/Sydney" as const;
const MINUTE = 60000;

describe("clock time inbox and decisions", () => {
  let world: World;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    world = buildWorld();
    for (const storeId of [world.storeA1, world.storeA2]) {
      dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, `STORE#${storeId}`)!, jurisdiction: "NSW" });
    }
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  async function makeKiosk(storeId = world.storeA1) {
    const reply = await call("POST", `/stores/${storeId}/kiosks`, { token: world.a.owner.token, body: { label: "Front" } });
    assert.equal(reply.status, 201, reply.text);
    return reply.body.key as string;
  }

  async function setPin(staffId: string, pin = "4821", storeId = world.storeA1) {
    const reply = await call("PUT", `/stores/${storeId}/pins/${staffId}`, { token: world.a.owner.token, body: { pin } });
    assert.equal(reply.status, 200, reply.text);
  }

  function seedShift(staffId: string, fromMinutes: number, toMinutes: number, storeId = world.storeA1) {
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
    });
  }

  function clock(key: string, action: string, staffId = world.staffA1, pin = "4821") {
    return call("POST", "/kiosk/clock", { body: { staffId, pin, action }, headers: { [KIOSK_HEADER]: key } });
  }

  function timeRecord(storeId = world.storeA1) {
    const records = dynamo.partition(`STORE#${storeId}`, "TIME#");
    assert.equal(records.length, 1);
    return records[0]!;
  }

  function notes(storeId = world.storeA1) {
    return dynamo.partition(`STORE#${storeId}`, "NOTE#");
  }

  function decisionPath(record: Record<string, unknown>, storeId = world.storeA1) {
    return `/stores/${storeId}/times/${record.date}/${record.staffId}/${record.timeId}/decision`;
  }

  async function earlyClockIn() {
    const key = await makeKiosk();
    await setPin(world.staffA1);
    // Rostered to start in 30 minutes, so clocking in now is 30 minutes early (window 10)
    seedShift(world.staffA1, 30, 300);
    const reply = await clock(key, "clockIn");
    assert.equal(reply.status, 201, reply.text);
    return key;
  }

  it("writes an early start note with the clock in, lists it unread and waiting, and counts it on the dashboard", async () => {
    await earlyClockIn();
    const record = timeRecord();
    const saved = notes();
    assert.equal(saved.length, 1);
    assert.equal(saved[0]!.kind, "earlyStart");
    assert.equal(saved[0]!.timeSK, record.SK);
    assert.deepEqual(record.noteKeys, { earlyStart: saved[0]!.SK });

    const inbox = await call("GET", "/inbox", { token: world.a.owner.token });
    assert.equal(inbox.status, 200, inbox.text);
    assert.equal(inbox.body.notes.length, 1);
    const note = inbox.body.notes[0];
    assert.equal(note.unread, true);
    assert.equal(note.waiting, true);
    assert.match(note.words.title, /^Alex clocked in (28|29|30) minutes early$/);
    assert.match(note.words.question, /^Pay from .+ or from .+\?$/);
    assert.deepEqual(note.time, { date: record.date, staffId: world.staffA1, timeId: record.timeId });
    assert.equal(inbox.body.unreadCount, 1);
    assert.equal(inbox.body.waitingCount, 1);

    const today = new Date().toISOString().slice(0, 10);
    const attention = await call("GET", `/attention?today=${today}`, { token: world.a.owner.token });
    const store = attention.body.stores.find((entry: { storeId: string }) => entry.storeId === world.storeA1);
    assert.equal(store.pendingClockDecisions, 1);
  });

  it("keeps read state per person and only for stores the caller can see", async () => {
    await earlyClockIn();
    const inbox = await call("GET", "/inbox", { token: world.a.owner.token });
    const note = inbox.body.notes[0];
    const key = { storeId: note.storeId, createdAt: note.createdAt, noteId: note.noteId };

    // A manager of the other store, and a stranger, can't see or mark it
    const otherManager = await call("GET", "/inbox", { token: world.managerA2.token });
    assert.deepEqual(otherManager.body.notes, []);
    assert.equal((await call("POST", "/inbox/read", { token: world.managerA2.token, body: { notes: [key] } })).body.marked, 0);
    assert.equal((await call("POST", "/inbox/read", { token: world.b.owner.token, body: { notes: [key] } })).body.marked, 0);
    assert.deepEqual(notes()[0]!.readBy, []);

    const marked = await call("POST", "/inbox/read", { token: world.a.owner.token, body: { notes: [key] } });
    assert.equal(marked.body.marked, 1);
    // A second tap changes nothing
    assert.equal((await call("POST", "/inbox/read", { token: world.a.owner.token, body: { notes: [key] } })).body.marked, 0);
    assert.deepEqual(notes()[0]!.readBy, [world.a.owner.userId]);
    assert.equal((await call("GET", "/inbox", { token: world.a.owner.token })).body.unreadCount, 0);
    // Still unread for the store's manager
    const manager = await call("GET", "/inbox", { token: world.managerA1.token });
    assert.equal(manager.body.unreadCount, 1);
  });

  it("refuses bad read lists and an inbox query", async () => {
    for (const body of [{ notes: [] }, { notes: "x" }, { notes: [{ storeId: world.storeA1 }] }, { notes: [{ storeId: world.storeA1, createdAt: "today", noteId: world.staffA1 }] }, { notes: Array(101).fill({}) }]) {
      const reply = await call("POST", "/inbox/read", { token: world.a.owner.token, body });
      assert.equal(reply.status, 400, JSON.stringify(body).slice(0, 80));
    }
    assert.equal((await call("GET", "/inbox?unread=1", { token: world.a.owner.token })).status, 400);
  });

  it("saves a decision on its own record, settles the note, leaves the clock times untouched and refuses a second", async () => {
    await earlyClockIn();
    const before = timeRecord();
    const path = decisionPath(before);
    // Paying from the rostered start pays less than the clock, so it needs a reason
    const noReason = await call("POST", path, { token: world.managerA1.token, body: { kind: "earlyStart", choice: "rostered" } });
    assert.equal(noReason.status, 400);
    const made = await call("POST", path, { token: world.managerA1.token, body: { kind: "earlyStart", choice: "rostered", reason: "Came early for a coffee, no work" } });
    assert.equal(made.status, 201, made.text);
    assert.equal(made.body.decision.decidedByEmail, world.managerA1.email);

    const decisions = dynamo.partition(`STORE#${world.storeA1}`, "DECISION#");
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0]!.choice, "rostered");
    assert.equal(decisions[0]!.reason, "Came early for a coffee, no work");
    const afterwards = timeRecord();
    assert.deepEqual({ ...afterwards, version: before.version, updatedAt: before.updatedAt }, before, "nothing the kiosk saved is changed by a decision");
    assert.equal(afterwards.version, (before.version as number) + 1);
    const note = notes()[0]!;
    assert.ok(note.resolvedAt);
    assert.equal(note.GSI1PK, undefined);

    const again = await call("POST", path, { token: world.a.owner.token, body: { kind: "earlyStart", choice: "clockIn" } });
    assert.equal(again.status, 409);
    assert.match(again.body.error, /already decided/);
    assert.equal(again.body.decision.choice, "rostered");

    const inbox = await call("GET", "/inbox", { token: world.a.owner.token });
    assert.equal(inbox.body.waitingCount, 0);
    assert.match(inbox.body.notes[0].resolved.words, /^Paid from /);
    assert.equal(inbox.body.notes[0].resolved.answered, true);
    const today = new Date().toISOString().slice(0, 10);
    const attention = await call("GET", `/attention?today=${today}`, { token: world.a.owner.token });
    assert.equal(attention.body.stores.find((entry: { storeId: string }) => entry.storeId === world.storeA1).pendingClockDecisions, 0);
  });

  it("notes a missing meal break at clock out when the store's award requires one, and never without an award", async () => {
    for (const awardCode of ["MA000009", null]) {
      resetWorld();
      world = buildWorld();
      dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, `STORE#${world.storeA1}`)!, jurisdiction: "NSW", awardCode });
      const key = await makeKiosk();
      await setPin(world.staffA1);
      assert.equal((await clock(key, "clockIn")).status, 201);
      // Clocked in 7 hours ago, approved while they were still working
      const open = timeRecord();
      assert.equal((await call("POST", decisionPath(open), { token: world.managerA1.token, body: { kind: "unrostered", choice: "approve" } })).status, 201);
      dynamo.put({ ...timeRecord(), inAt: new Date(Date.now() - 7 * 60 * MINUTE).toISOString() });
      assert.equal((await clock(key, "clockOut")).status, 200);
      const kinds = notes().map((note) => note.kind).sort();
      assert.deepEqual(kinds, awardCode ? ["noMealBreak", "unrostered"] : ["unrostered"]);
      assert.deepEqual(timeRecord().needsDecision, awardCode ? ["unrostered", "noMealBreak"] : ["unrostered"]);
    }
  });

  // Clocked in on a rostered shift, then the clock moved back: a meal break from breakAt to breakAt + 35 minutes in
  async function lateBreakShift(options: { breakAt: number; workedFor?: number; awardCode?: string; rosteredFrom?: number; unrostered?: boolean }) {
    dynamo.put({ ...dynamo.get(`ORG#${world.a.orgId}`, `STORE#${world.storeA1}`)!, jurisdiction: "NSW", awardCode: options.awardCode ?? "MA000119" });
    dynamo.put({ ...dynamo.get(`STORE#${world.storeA1}`, `STAFF#${world.staffA1}`)!, dateOfBirth: "1990-05-05", employmentType: "casual", classification: { awardCode: options.awardCode ?? "MA000119", levelId: "L1" } });
    const key = await makeKiosk();
    await setPin(world.staffA1);
    if (!options.unrostered) seedShift(world.staffA1, 0, 60);
    assert.equal((await clock(key, "clockIn")).status, 201);
    const workedFor = options.workedFor ?? 8 * 60;
    const start = Math.floor((Date.now() - workedFor * MINUTE) / MINUTE) * MINUTE;
    const moment = (minutes: number) => new Date(start + minutes * MINUTE).toISOString();
    const open = timeRecord();
    dynamo.put({
      ...open,
      inAt: moment(0),
      breaks: [{ startAt: moment(options.breakAt), endAt: moment(options.breakAt + 35), kind: "meal" }],
      rostered: options.unrostered ? null : { ...(open.rostered as object), startAt: moment(options.rosteredFrom ?? 0), endAt: new Date(Date.now() + 5 * MINUTE).toISOString() },
    });
    assert.equal((await clock(key, "clockOut")).status, 200);
    return { key, moment };
  }

  it("tells a manager once about a meal break that came late, with its cost, and asks nothing", async () => {
    const { moment } = await lateBreakShift({ breakAt: 6 * 60 + 40 });
    const [note, ...others] = notes();
    assert.equal(others.length, 0);
    assert.equal(note!.kind, "lateMealBreak");
    assert.equal(note!.needsDecision, false);
    assert.equal(note!.GSI1PK, undefined);
    assert.deepEqual([note!.minutes, note!.extraFromAt, note!.breakAt, note!.extraPercent], [40, moment(360), moment(400), 50]);
    assert.ok(!JSON.stringify(note).toLowerCase().includes("cents"), "nothing about money is stored");
    assert.deepEqual(timeRecord().needsDecision, []);
    assert.equal((timeRecord().noteKeys as Record<string, string>).lateMealBreak, note!.SK);

    const inbox = await call("GET", "/inbox", { token: world.managerA1.token });
    assert.equal(inbox.body.waitingCount, 0);
    assert.equal(inbox.body.unreadCount, 1);
    const [shown] = inbox.body.notes;
    assert.equal(shown.waiting, false);
    assert.match(shown.words.title, /meal break came 40 minutes late$/);
    assert.match(shown.words.detail, /an extra 50%, about \$\d+\.\d\d more$/);

    // Someone who can't be costed any more: the same words, no amount
    dynamo.put({ ...dynamo.get(`STORE#${world.storeA1}`, `STAFF#${world.staffA1}`)!, classification: null });
    const again = await call("GET", "/inbox", { token: world.managerA1.token });
    assert.match(again.body.notes[0].words.detail, /an extra 50%$/);
  });

  it("says nothing about a break in time, one inside the store's own window, or an award that pays no extra", async () => {
    for (const options of [{ breakAt: 300 }, { breakAt: 370 }, { breakAt: 400, awardCode: "MA000004" }]) {
      resetWorld();
      world = buildWorld();
      await lateBreakShift(options);
      assert.deepEqual(notes().map((note) => note.kind), [], JSON.stringify(options));
    }
  });

  it("closes the late break note when the corrected times owe no extra", async () => {
    await lateBreakShift({ breakAt: 400 });
    const record = timeRecord();
    const local = localMomentIn(ZONE, Date.parse(String(record.inAt)));
    const finish = localMomentIn(ZONE, Date.parse(String(record.inAt)) + 300 * MINUTE);
    const corrected = await call("POST", `/stores/${world.storeA1}/times/${record.date}/${record.staffId}/${record.timeId}/corrections`, {
      token: world.managerA1.token,
      body: { version: record.version, reason: "They left early", startDate: local.date, startTime: local.time, finishDate: finish.date, finishTime: finish.time, breaks: [] },
    });
    assert.equal(corrected.status, 201, corrected.text);
    const shown = (await call("GET", "/inbox", { token: world.managerA1.token })).body.notes.find((note: { kind: string }) => note.kind === "lateMealBreak");
    assert.equal(shown.resolved.words, "Times corrected");
    assert.equal(shown.resolved.answered, false);
    assert.doesNotMatch(shown.words.detail, /about \$/);

  });

  const lateNotes = () => notes().filter((note) => note.kind === "lateMealBreak");
  const answer = async (body: Record<string, unknown>) => {
    const reply = await call("POST", decisionPath(timeRecord()), { token: world.managerA1.token, body });
    assert.equal(reply.status, 201, reply.text);
  };

  it("keeps the late break note when an answer changes nothing about it, and replaces it when it does", async () => {
    await lateBreakShift({ breakAt: 400, rosteredFrom: 30 });
    dynamo.put({ ...timeRecord(), needsDecision: ["earlyStart", "lateFinish"], earlyStartMinutes: 30, lateFinishMinutes: 20, rostered: { ...(timeRecord().rostered as object), endAt: new Date(Date.now() - 20 * MINUTE).toISOString() } });
    // Paying to the rostered finish has nothing to do with when the break was due
    await answer({ kind: "lateFinish", choice: "rostered", reason: "Wasn't asked to stay" });
    assert.equal(lateNotes().length, 1);
    assert.equal(lateNotes()[0]!.resolvedAt, undefined);
    // Paying from the rostered start, 30 minutes later, leaves 10 of the 40 minutes: inside the store's window
    await answer({ kind: "earlyStart", choice: "rostered", reason: "Wasn't asked to" });
    const shown = (await call("GET", "/inbox", { token: world.managerA1.token })).body.notes.find((note: { kind: string }) => note.kind === "lateMealBreak");
    assert.equal(shown.resolved.words, "Paid hours changed");
    // Back to the clock in: 40 minutes late again, told again
    await answer({ kind: "earlyStart", choice: "clockIn", reason: "They were asked", replaces: 1 });
    assert.deepEqual(lateNotes().map((note) => [note.minutes, note.resolvedAt === undefined]), [[40, false], [40, true]]);
  });

  it("tells about the late break once an unrostered shift is approved, and takes it back if it isn't", async () => {
    const { key } = await lateBreakShift({ breakAt: 400, unrostered: true });
    assert.ok(key);
    assert.deepEqual(notes().map((note) => note.kind), ["unrostered"]);
    await answer({ kind: "unrostered", choice: "approve" });
    assert.deepEqual(lateNotes().map((note) => note.minutes), [40]);
    await answer({ kind: "unrostered", choice: "reject", reason: "Wrong person", replaces: 1 });
    assert.ok(lateNotes()[0]!.resolvedAt);
    assert.equal(lateNotes().length, 1);
  });

  it("says when someone waiting for approval finished, once they have", async () => {
    const key = await makeKiosk();
    await setPin(world.staffA1);
    assert.equal((await clock(key, "clockIn")).status, 201);
    const detail = async () => (await call("GET", "/inbox", { token: world.managerA1.token })).body.notes[0].words.detail as string;
    assert.doesNotMatch(await detail(), /, out /);
    dynamo.put({ ...timeRecord(), inAt: new Date(Date.now() - 60 * MINUTE).toISOString() });
    assert.equal((await clock(key, "clockOut")).status, 200);
    assert.match(await detail(), /^Clocked in .+, out \d+:\d\d(am|pm)/);
    // Looked up on each read, never saved on the note
    assert.equal(notes()[0]!.outAt ?? null, null);
  });

  it("lets only one of two managers deciding at the same moment win", async () => {
    const key = await makeKiosk();
    await setPin(world.staffA1);
    // No shift at all: an unrostered clock in
    assert.equal((await clock(key, "clockIn")).status, 201);
    const record = timeRecord();
    assert.deepEqual(record.needsDecision, ["unrostered"]);
    const path = decisionPath(record);
    const [first, second] = await Promise.all([
      call("POST", path, { token: world.managerA1.token, body: { kind: "unrostered", choice: "approve" } }),
      call("POST", path, { token: world.a.owner.token, body: { kind: "unrostered", choice: "reject", reason: "Not needed today" } }),
    ]);
    assert.deepEqual([first.status, second.status].sort(), [201, 409]);
    assert.equal(dynamo.partition(`STORE#${world.storeA1}`, "DECISION#").length, 1);
  });

  it("refuses a decision the record doesn't need, from another store, another business or the wrong manager", async () => {
    await earlyClockIn();
    const record = timeRecord();
    const path = decisionPath(record);
    const notNeeded = await call("POST", path, { token: world.a.owner.token, body: { kind: "unrostered", choice: "approve" } });
    assert.equal(notNeeded.status, 409);
    const lateNotYet = await call("POST", path, { token: world.a.owner.token, body: { kind: "lateFinish", choice: "clockOut" } });
    assert.equal(lateNotYet.status, 409);
    const finishOnOpen = await call("POST", path, {
      token: world.a.owner.token,
      body: { kind: "missingClockOut", choice: "setFinish", reason: "x", finishDate: record.date, finishTime: "17:00" },
    });
    assert.equal(finishOnOpen.status, 409);
    // The same record ids under the other store's path find nothing
    const otherStore = await call("POST", decisionPath(record, world.storeA2), { token: world.a.owner.token, body: { kind: "earlyStart", choice: "clockIn" } });
    assert.equal(otherStore.status, 404);
    const wrongManager = await call("POST", path, { token: world.managerA2.token, body: { kind: "earlyStart", choice: "clockIn" } });
    assert.equal(wrongManager.status, 403);
    const stranger = await call("POST", decisionPath(record, world.storeB1), { token: world.b.owner.token, body: { kind: "earlyStart", choice: "clockIn" } });
    assert.equal(stranger.status, 404);
    const staff = await call("POST", path, { token: world.staffLoginA.token, body: { kind: "earlyStart", choice: "clockIn" } });
    assert.equal(staff.status, 403);
    const badKey = await call("POST", `/stores/${world.storeA1}/times/2026-02-30/${world.staffA1}/${record.timeId}/decision`, {
      token: world.a.owner.token,
      body: { kind: "earlyStart", choice: "clockIn" },
    });
    assert.equal(badKey.status, 400);
    assert.equal(dynamo.partition(`STORE#${world.storeA1}`, "DECISION#").length, 0);
  });

  it("notes a late finish at clock out and shows who is still clocked in past their finish", async () => {
    const key = await makeKiosk();
    await setPin(world.staffA1);
    seedShift(world.staffA1, -60, 60);
    assert.equal((await clock(key, "clockIn")).status, 201);
    // Pretend the shift ended 25 minutes ago
    const open = timeRecord();
    const endAt = new Date(Date.now() - 25 * MINUTE).toISOString();
    dynamo.put({ ...open, rostered: { ...(open.rostered as Record<string, unknown>), endAt } });

    const inbox = await call("GET", "/inbox", { token: world.a.owner.token });
    assert.equal(inbox.body.live.length, 1);
    assert.match(inbox.body.live[0].words, /^Alex is still clocked in, 25 minutes past their .+ finish$/);
    assert.deepEqual(inbox.body.notes, [], "an overstay is never stored");

    assert.equal((await clock(key, "clockOut")).status, 200);
    const closed = timeRecord();
    assert.deepEqual(closed.needsDecision, ["lateFinish"]);
    const lateNotes = notes().filter((note) => note.kind === "lateFinish");
    assert.equal(lateNotes.length, 1);
    assert.equal((closed.noteKeys as Record<string, string>).lateFinish, lateNotes[0]!.SK);
    const after = await call("GET", "/inbox", { token: world.a.owner.token });
    assert.deepEqual(after.body.live, []);
    const made = await call("POST", decisionPath(closed), { token: world.a.owner.token, body: { kind: "lateFinish", choice: "clockOut" } });
    assert.equal(made.status, 201, made.text);
  });

  it("lists every waiting note when the database hands them back a few at a time, and stops at the newest 50 answered ones", async () => {
    await earlyClockIn();
    const first = notes()[0]!;
    const copy = (index: number, fields: Record<string, unknown>) => {
      const createdAt = new Date(Date.now() - (index + 1) * MINUTE).toISOString();
      const noteId = `01AAAAAAAAAAAAAAAAAAAAAA${String(index).padStart(2, "0")}`;
      dynamo.put({ ...first, SK: `NOTE#${createdAt}#${noteId}`, noteId, createdAt, ...fields });
    };
    // The practice database gives 7 items a page
    for (let index = 0; index < 13; index += 1) copy(index, { GSI1SK: `x${index}` });
    const read = await call("GET", "/inbox", { token: world.a.owner.token });
    assert.equal(read.body.notes.length, 14);
    assert.equal(read.body.waitingCount, 14);
    for (let index = 13; index < 75; index += 1) copy(index, { needsDecision: false, GSI1PK: undefined, GSI1SK: undefined });
    assert.equal((await call("GET", "/inbox", { token: world.a.owner.token })).body.notes.length, 50);
  });

  it("counts a forgotten clock out on the dashboard before anyone opens the inbox, and once after", async () => {
    const key = await makeKiosk();
    await setPin(world.staffA1);
    seedShift(world.staffA1, -5, 300);
    assert.equal((await clock(key, "clockIn")).status, 201);
    const count = async (token = world.a.owner.token) => {
      const reply = await call("GET", `/attention?today=${new Date().toISOString().slice(0, 10)}`, { token });
      assert.equal(reply.status, 200, reply.text);
      return reply.body.stores.find((entry: { storeId: string }) => entry.storeId === world.storeA1).pendingClockDecisions;
    };
    assert.equal(await count(), 0, "clocked in just now");
    dynamo.put({ ...timeRecord(), inAt: new Date(Date.now() - 17 * 60 * MINUTE).toISOString() });
    assert.equal(await count(), 1, "nobody has opened the inbox");
    assert.equal(timeRecord().status, "open", "looking at the dashboard writes nothing");
    assert.equal((await call("GET", "/inbox", { token: world.a.owner.token })).body.waitingCount, 1);
    assert.equal(await count(), 1, "still one once its note is written");
  });

  it("closes a forgotten clock out when the inbox is read, and takes a finish time with a reason", async () => {
    const key = await makeKiosk();
    await setPin(world.staffA1);
    assert.equal((await clock(key, "clockIn")).status, 201);
    const open = timeRecord();
    const inAt = new Date(Date.now() - 17 * 60 * MINUTE).toISOString();
    dynamo.put({ ...open, inAt });

    const inbox = await call("GET", "/inbox", { token: world.a.owner.token });
    assert.equal(inbox.status, 200, inbox.text);
    const kinds = inbox.body.notes.map((note: { kind: string }) => note.kind).sort();
    assert.deepEqual(kinds, ["missingClockOut", "unrostered"]);
    const closed = timeRecord();
    assert.equal(closed.status, "noClockOut");
    assert.equal(dynamo.get(`STORE#${world.storeA1}`, `OPENTIME#${world.staffA1}`), undefined);
    // A second read writes no second note
    await call("GET", "/inbox", { token: world.a.owner.token });
    assert.equal(notes().filter((note) => note.kind === "missingClockOut").length, 1);

    const path = decisionPath(closed);
    const inLocal = localMomentIn(ZONE, Date.parse(inAt));
    const later = localMomentIn(ZONE, Date.parse(inAt) + 8 * 60 * MINUTE);
    const before = await call("POST", path, {
      token: world.a.owner.token,
      body: { kind: "missingClockOut", choice: "setFinish", reason: "Asked them", finishDate: inLocal.date, finishTime: inLocal.time },
    });
    assert.equal(before.status, 400);
    const noReason = await call("POST", path, {
      token: world.a.owner.token,
      body: { kind: "missingClockOut", choice: "setFinish", finishDate: later.date, finishTime: later.time },
    });
    assert.equal(noReason.status, 400);
    const made = await call("POST", path, {
      token: world.a.owner.token,
      body: { kind: "missingClockOut", choice: "setFinish", reason: "Asked them", finishDate: later.date, finishTime: later.time },
    });
    assert.equal(made.status, 201, made.text);
    assert.ok(made.body.decision.finishAt);
    assert.equal(timeRecord().outAt, null, "the real record still has no clock out");
  });

  it("writes one note when a person is held after too many wrong PINs", async () => {
    const key = await makeKiosk();
    await setPin(world.staffA1);
    const pinItem = dynamo.get(`STORE#${world.storeA1}`, `PIN#${world.staffA1}`)!;
    // Two locks already today, so the next lock holds them for a manager
    dynamo.put({
      ...pinItem,
      pinLockout: { failures: 4, windowStartedAt: new Date().toISOString(), lockedUntil: null, recentLocks: 2, firstLockAt: new Date().toISOString(), heldForManager: false },
    });
    const wrong = await clock(key, "clockIn", world.staffA1, "9999");
    assert.equal(wrong.status, 423, wrong.text);
    assert.equal(wrong.body.reason, "personHeld");
    const held = notes().filter((note) => note.kind === "personHeld");
    assert.equal(held.length, 1);
    assert.equal(held[0]!.GSI1PK, undefined, "a lockout needs no decision");
    assert.equal((await clock(key, "clockIn", world.staffA1, "9999")).status, 423);
    assert.equal(notes().filter((note) => note.kind === "personHeld").length, 1);
    const inbox = await call("GET", "/inbox", { token: world.managerA1.token });
    assert.match(inbox.body.notes[0].words.title, /locked out of the kiosk/);
    assert.equal(inbox.body.waitingCount, 0);
  });

  it("notes a missing clock out when someone clocked in is deleted, and the decision still works on their record", async () => {
    const key = await makeKiosk();
    await setPin(world.staffA1Other);
    assert.equal((await clock(key, "clockIn", world.staffA1Other)).status, 201);
    const removed = await call("DELETE", `/stores/${world.storeA1}/staff/${world.staffA1Other}`, { token: world.a.owner.token });
    assert.equal(removed.status, 204, removed.text);
    const record = timeRecord();
    assert.equal(record.status, "noClockOut");
    const missing = notes().filter((note) => note.kind === "missingClockOut");
    assert.equal(missing.length, 1);
    assert.equal(missing[0]!.fullName, "Bo Beta");
    const inbox = await call("GET", "/inbox", { token: world.a.owner.token });
    assert.match(inbox.body.notes.find((note: { kind: string }) => note.kind === "missingClockOut").words.title, /^Bo didn't clock out$/);
    const made = await call("POST", decisionPath(record), { token: world.a.owner.token, body: { kind: "unrostered", choice: "approve" } });
    assert.equal(made.status, 201, made.text);
  });

  it("decides a record made before the inbox existed (no note to settle)", async () => {
    const key = await makeKiosk();
    await setPin(world.staffA1);
    assert.equal((await clock(key, "clockIn")).status, 201);
    const record = timeRecord();
    const { noteKeys: _dropped, ...older } = record;
    dynamo.put(older);
    for (const note of notes()) dynamo.remove(note.PK as string, note.SK as string);
    const made = await call("POST", decisionPath(record), { token: world.a.owner.token, body: { kind: "unrostered", choice: "approve" } });
    assert.equal(made.status, 201, made.text);
    assert.equal(dynamo.partition(`STORE#${world.storeA1}`, "DECISION#").length, 1);
  });

  it("refuses a manager taken off a store from reading or deciding its clock times", async () => {
    await earlyClockIn();
    const record = timeRecord();
    const inbox = await call("GET", "/inbox", { token: world.managerA1.token });
    const note = inbox.body.notes[0];
    // The owner takes store A1 away from the manager
    const changed = await call("PATCH", `/managers/${world.managerA1.userId}`, { token: world.a.owner.token, body: { storeIds: [world.storeA2] } });
    assert.equal(changed.status, 200, changed.text);
    const read = await call("POST", "/inbox/read", { token: world.managerA1.token, body: { notes: [{ storeId: note.storeId, createdAt: note.createdAt, noteId: note.noteId }] } });
    assert.equal(read.body.marked, 0);
    const decided = await call("POST", decisionPath(record), { token: world.managerA1.token, body: { kind: "earlyStart", choice: "clockIn" } });
    assert.equal(decided.status, 403);
    assert.deepEqual((await call("GET", "/inbox", { token: world.managerA1.token })).body.notes, []);
  });
});

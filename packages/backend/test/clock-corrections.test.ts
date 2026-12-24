import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { utcFromLocal } from "@eebra/core/kiosk";
import { weekStartFor } from "@eebra/core/roster-week";
import { addDaysTo, call, dynamo, mondayOf, resetWorld, seedManager, seedOrg, seedStaff, seedStaffLogin, seedStore, startServer, stopServer, takeErrors, today, type Login, type Org } from "./harness.ts";

// Correcting clock times: the kiosk's record stays as it was, corrections and changed answers are added beside it,
// every page reads the latest, and the inbox asks again only what the corrected times still ask.

const ZONE = "Australia/Sydney" as const;
const DAY = addDaysTo(today(), -2);
const WEEK = mondayOf(DAY);
let counter = 0;

function at(date: string, time: string): string {
  return new Date(utcFromLocal(ZONE, date, time)).toISOString();
}

describe("correcting clock times", () => {
  let org: Org;
  let otherOrg: Org;
  let storeId: string;
  let otherStoreId: string;
  let alex: string;
  let bo: string;
  let mia: string;
  let staff: Login;
  let manager: Login;
  let otherManager: Login;
  let miaManager: Login;

  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    otherOrg = seedOrg("b");
    storeId = seedStore(org, { name: "Pub", awardCode: "MA000009", jurisdiction: "NSW", hospitalityBusiness: "other" });
    otherStoreId = seedStore(org, { name: "Mall", awardCode: "MA000004", jurisdiction: "NSW" });
    alex = seedStaff(org, storeId, { fullName: "Alex Alpha" });
    bo = seedStaff(org, storeId, { fullName: "Bo Beta" });
    mia = seedStaff(org, storeId, { fullName: "Mia Manager" });
    staff = seedStaffLogin(org, { storeId, staffId: alex }, "alex");
    manager = seedManager(org, [storeId], "m");
    otherManager = seedManager(org, [otherStoreId], "n");
    miaManager = seedManager(org, [storeId], "mia");
    dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${miaManager.userId}`)!, staffLinks: [{ storeId, staffId: mia }] });
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  function seedRecord(fields: { staffId?: string; date?: string; from?: string; to?: string | null; toDate?: string; rostered?: boolean; status?: string; needs?: string[]; breaks?: unknown[]; inAt?: string; note?: string } = {}) {
    counter += 1;
    const timeId = `01J0000000000000000000${String(counter).padStart(4, "0")}`;
    const staffId = fields.staffId ?? alex;
    const date = fields.date ?? DAY;
    const inAt = fields.inAt ?? at(date, fields.from ?? "09:00");
    const outAt = fields.to === null ? null : at(fields.toDate ?? date, fields.to ?? "13:00");
    const SK = `TIME#${date}#${staffId}#${timeId}`;
    const needs = fields.needs ?? [];
    const noteKeys: Record<string, string> = {};
    for (const kind of needs) {
      const noteId = `01K0000000000000000000${String(counter).padStart(4, "0")}`;
      const noteSK = `NOTE#${inAt}#${noteId}`;
      noteKeys[kind] = noteSK;
      dynamo.put({
        PK: `STORE#${storeId}`, SK: noteSK, orgId: org.orgId, storeId, noteId, kind, createdAt: inAt, staffId, fullName: "Alex Alpha", timeZone: ZONE, timeSK: SK, inAt, outAt,
        rosteredStartAt: at(date, "09:00"), rosteredEndAt: at(date, "13:00"), minutes: 60, readBy: [], needsDecision: true, GSI1PK: `DECIDE#${storeId}`, GSI1SK: `${inAt}#${noteId}`,
      });
    }
    const record = {
      PK: `STORE#${storeId}`, SK, orgId: org.orgId, storeId, staffId, timeId, date, fullName: staffId === alex ? "Alex Alpha" : staffId === bo ? "Bo Beta" : "Mia Manager", timeZone: ZONE,
      inAt, breaks: fields.breaks ?? [], outAt, status: fields.status ?? (outAt ? "closed" : "open"), punches: [{ action: "clockIn", at: inAt, deviceId: "SECRETDEVICE" }],
      rostered: fields.rostered === false ? null : { date, startTime: "09:00", endTime: "13:00", unpaidBreakMinutes: 0, templateName: "Open", startAt: at(date, "09:00"), endAt: at(date, "13:00") },
      earlyStartMinutes: 0, lateFinishMinutes: 0, needsDecision: needs, noteKeys, earlyLateWindowMinutes: 10, overstayMinutes: 10, version: 1, createdAt: inAt, updatedAt: inAt,
    };
    dynamo.put(record);
    return record;
  }

  type Seeded = ReturnType<typeof seedRecord>;
  const base = () => `/stores/${storeId}/times`;
  const pathOf = (record: Seeded) => `${base()}/${record.date}/${record.staffId}/${record.timeId}`;
  const times = (extra: Record<string, unknown> = {}) => ({ startDate: DAY, startTime: "09:00", finishDate: DAY, finishTime: "13:00", breaks: [], reason: "Forgot to clock out on time", ...extra });
  const correct = (record: Seeded, body: Record<string, unknown>, token = manager.token) => call("POST", `${pathOf(record)}/corrections`, { token, body: { version: 1, ...body } });
  const decide = (record: Seeded, body: Record<string, unknown>, token = manager.token) => call("POST", `${pathOf(record)}/decision`, { token, body });
  const add = (body: Record<string, unknown> = {}, token = manager.token) => call("POST", base(), { token, body: { staffId: alex, ...times(), ...body } });
  const partition = (prefix: string) => dynamo.partition(`STORE#${storeId}`, prefix);
  const saved = (record: Seeded) => dynamo.get(record.PK, record.SK)!;
  const waitingNotes = () => partition("NOTE#").filter((note) => note.GSI1PK);
  const history = () => dynamo.partition(`ORG#${org.orgId}`, "ACTIVITY#");
  async function weekView(token = manager.token) {
    const reply = await call("GET", `${base()}?weekStart=${WEEK}`, { token });
    assert.equal(reply.status, 200, reply.text);
    return reply.body;
  }
  const viewOf = async (record: { timeId: string }) => (await weekView()).records.find((one: { timeId: string }) => one.timeId === record.timeId);

  it("adds the correction beside the record, and every reader uses it", async () => {
    const record = seedRecord({ breaks: [{ startAt: at(DAY, "11:00"), endAt: at(DAY, "11:10"), kind: "rest" }] });
    const reply = await correct(record, times({ finishTime: "12:00", breaks: [{ kind: "rest", startTime: "11:00", endTime: "11:10" }] }));
    assert.equal(reply.status, 201, reply.text);

    // What the kiosk saved is all still there
    const kept = saved(record);
    for (const field of ["inAt", "outAt", "breaks", "punches", "status", "rostered"] as const) assert.deepEqual(kept[field], record[field], field);
    const [correction] = partition("CORRECT#");
    assert.equal(correction!.reason, "Forgot to clock out on time");
    assert.equal(correction!.byEmail, manager.email);
    assert.equal((correction!.before as { outAt: string }).outAt, at(DAY, "13:00"));
    assert.equal((correction!.after as { outAt: string }).outAt, at(DAY, "12:00"));

    const view = await viewOf(record);
    assert.equal(view.outAt, at(DAY, "12:00"));
    assert.equal(view.original.outAt, at(DAY, "13:00"));
    assert.equal(view.workedMinutes, 180);
    assert.equal(view.version, 2);
    assert.equal(view.corrections.length, 1);
    const report = await call("GET", `/stores/${storeId}/reports/costs?from=${WEEK}&weeks=1`, { token: manager.token });
    assert.equal(report.body.records[0].outAt, at(DAY, "12:00"));
    assert.ok(!report.text.includes("Forgot"), "no reasons in the report");
    const mine = await call("GET", `/my/times?today=${today()}`, { token: staff.token });
    const own = mine.body.places[0].weeks.flatMap((week: { times: unknown[] }) => week.times)[0];
    assert.equal(own.pay.paidMinutes, 180);
    assert.equal(own.changes[0].before.outAt, at(DAY, "13:00"));
    assert.ok(!mine.text.includes("Forgot") && !mine.text.includes(manager.email), "staff see that it changed, not who or the wording");

    const events = history();
    assert.equal(events.length, 1);
    assert.equal(events[0]!.action, "clock.corrected");
    assert.match(events[0]!.before as string, /9:00am to 1:00pm/);
    assert.match(events[0]!.after as string, /9:00am to 12:00pm/);
  });

  it("a second correction from an old page is refused, and two at the same moment never both save", async () => {
    const record = seedRecord();
    const both = await Promise.all([correct(record, times({ finishTime: "12:00" })), correct(record, times({ finishTime: "12:30" }), org.owner.token)]);
    assert.deepEqual(both.map((reply) => reply.status).sort(), [201, 409]);
    const late = await correct(record, times({ finishTime: "11:00" }));
    assert.equal(late.status, 409);
    assert.match(late.body.error, /changed since you opened/);
    assert.equal(partition("CORRECT#").length, 1);
    assert.equal(history().length, 1);
    assert.equal((await correct(record, { ...times({ finishTime: "11:00" }), version: 2 })).status, 201);
    assert.equal((await viewOf(record)).outAt, at(DAY, "11:00"));
  });

  it("refuses bad bodies, future times, an empty reason and the same times again", async () => {
    const record = seedRecord();
    for (const [body, pattern] of [
      [times({ reason: " " }), /Say why/],
      [times({ finishTime: "09:00" }), /after the start/],
      [times({ finishDate: addDaysTo(today(), 1) }), /future|24 hours/],
      [times(), /already saved/],
      [times({ breaks: [{ kind: "meal", startTime: "14:00", endTime: "14:30" }] }), /inside the shift/],
      [{ ...times({ finishTime: "12:00" }), notWorked: true }, /either/],
      [{ ...times({ finishTime: "12:00" }), notWorked: false }, /either/],
      [{ ...times({ finishTime: "12:00" }), version: "1" }, /version/],
      [{ ...times({ finishTime: "12:00" }), byEmail: "x" }, /Unknown field/],
    ] as const) {
      const reply = await correct(record, body);
      assert.equal(reply.status, 400, reply.text);
      assert.match(reply.body.error, pattern);
    }
    const moved = await correct(record, times({ startDate: addDaysTo(DAY, -4), finishDate: addDaysTo(DAY, -4), finishTime: "12:00" }));
    assert.equal(moved.status, 400);
    assert.match(moved.body.error, /another day/);
    assert.deepEqual(saved(record), record);
  });

  it("only the store's own managers, and never their own times without admin access", async () => {
    const record = seedRecord();
    const body = times({ finishTime: "12:00" });
    assert.equal((await correct(record, body, otherManager.token)).status, 403);
    assert.equal((await correct(record, body, staff.token)).status, 403);
    assert.equal((await correct(record, body, otherOrg.owner.token)).status, 404);
    const own = seedRecord({ staffId: mia });
    for (const reply of [await correct(own, body, miaManager.token), await add({ staffId: mia, ...times({ startTime: "18:00", finishTime: "19:00" }) }, miaManager.token)]) {
      assert.equal(reply.status, 403);
      assert.equal(reply.body.ownerDecides, true);
    }
    dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${miaManager.userId}`)!, adminAccess: true });
    assert.equal((await correct(own, body, miaManager.token)).status, 201);
    assert.equal(history()[0]!.usedAdminAccess, true);
    assert.equal(history()[0]!.ownItem, true);
  });

  it("someone still clocked in can't be edited, a clock out forgotten 16 hours ago can", async () => {
    const open = seedRecord({ staffId: bo, date: today(), inAt: new Date(Date.now() - 3600000).toISOString(), to: null });
    dynamo.put({ PK: open.PK, SK: `OPENTIME#${bo}`, staffId: bo, timeSK: open.SK, inAt: open.inAt });
    const refused = await call("POST", `${pathOf(open)}/corrections`, { token: manager.token, body: { version: 1, reason: "Mistake", notWorked: true } });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /still clocked in/);

    const forgotten = seedRecord({ to: null });
    dynamo.put({ PK: forgotten.PK, SK: `OPENTIME#${alex}`, staffId: alex, timeSK: forgotten.SK, inAt: forgotten.inAt });
    const reply = await correct(forgotten, times());
    assert.equal(reply.status, 201, reply.text);
    assert.equal(dynamo.get(forgotten.PK, `OPENTIME#${alex}`), undefined);
    const view = await viewOf(forgotten);
    assert.equal(view.status, "closed");
    assert.deepEqual(view.needsDecision, []);
    assert.equal(waitingNotes().length, 0, "the missing clock out note is settled by the correction");
  });

  it("marks one as not worked, keeps it, and brings it back", async () => {
    const record = seedRecord({ rostered: false, needs: ["unrostered"] });
    assert.equal((await correct(record, { reason: "Tapped the wrong name", notWorked: true })).status, 201);
    let view = await viewOf(record);
    assert.equal(view.notWorked, true);
    assert.deepEqual(view.needsDecision, []);
    assert.equal(waitingNotes().length, 0);
    assert.equal((await decide(record, { kind: "unrostered", choice: "approve" })).status, 409);
    assert.equal((await correct(record, { version: 2, reason: "Again", notWorked: true })).status, 409);
    const back = await correct(record, { ...times({ reason: "It was them after all" }), version: 2 });
    assert.equal(back.status, 201, back.text);
    view = await viewOf(record);
    assert.equal(view.notWorked, false);
    assert.equal(view.outAt, record.outAt);
    assert.equal(waitingNotes().length, 1, "asked again");
  });

  it("asks again about a finish that was corrected, and an answer changes with a reason", async () => {
    const record = seedRecord({ to: "14:00", needs: ["lateFinish"] });
    assert.equal((await decide(record, { kind: "lateFinish", choice: "rostered", reason: "Was chatting" })).status, 201);
    const again = await decide(record, { kind: "lateFinish", choice: "clockOut" });
    assert.equal(again.status, 409);
    assert.equal(again.body.decision.number, 1);
    assert.equal((await decide(record, { kind: "lateFinish", choice: "clockOut", replaces: 1 })).status, 400, "a change needs a reason");
    assert.equal((await decide(record, { kind: "lateFinish", choice: "rostered", reason: "Same", replaces: 1 })).status, 400);
    const changed = await decide(record, { kind: "lateFinish", choice: "clockOut", reason: "They were asked to stay", replaces: 1 });
    assert.equal(changed.status, 201, changed.text);
    assert.equal(changed.body.decision.number, 2);
    assert.equal((await decide(record, { kind: "lateFinish", choice: "rostered", reason: "Old page", replaces: 1 })).status, 409);
    assert.equal(partition("DECISION#").length, 2);
    let week = await weekView();
    assert.deepEqual(week.decisions.map((made: { choice: string }) => made.choice), ["clockOut"]);
    assert.deepEqual(week.pastDecisions.map((made: { choice: string }) => made.choice), ["rostered"]);
    let inbox = await call("GET", "/inbox", { token: manager.token });
    assert.equal(inbox.body.notes[0].resolved.words, "Paid to 2:00pm (changed)");
    assert.equal(history().find((event) => event.action === "clock.lateFinish.clockOut.changed")!.before, "Paid to 1:00pm");

    // The finish was wrong too: the answer was about 2pm, so 3pm is asked about and paid meanwhile
    assert.equal((await correct(record, { ...times({ finishTime: "15:00" }), version: 3 })).status, 201);
    week = await weekView();
    assert.deepEqual(week.decisions, []);
    assert.deepEqual(week.records[0].needsDecision, ["lateFinish"]);
    inbox = await call("GET", "/inbox", { token: manager.token });
    assert.equal(inbox.body.waitingCount, 1);
    const [fresh, old] = inbox.body.notes;
    assert.match(fresh.words.title, /2 hours late/);
    assert.equal(fresh.waiting, true);
    assert.equal(old.resolved.words, "Paid to 2:00pm (changed). The times were corrected since");
    assert.equal((await decide(record, { kind: "lateFinish", choice: "clockOut" })).status, 201);
    assert.equal(partition("DECISION#").length, 3);
  });

  it("settles a waiting note the corrected times no longer raise", async () => {
    const record = seedRecord({ to: "14:00", needs: ["lateFinish"] });
    assert.equal((await correct(record, times())).status, 201);
    const inbox = await call("GET", "/inbox", { token: manager.token });
    assert.equal(inbox.body.waitingCount, 0);
    assert.equal(inbox.body.notes[0].resolved.words, "Times corrected");
  });

  it("asks about a missing meal break once a finish is known, and takes each answer", async () => {
    const record = seedRecord({ to: null, status: "noClockOut", needs: ["missingClockOut"] });
    const set = await decide(record, { kind: "missingClockOut", choice: "setFinish", finishDate: DAY, finishTime: "17:00", reason: "Asked them" });
    assert.equal(set.status, 201, set.text);
    const [note] = waitingNotes();
    assert.equal(note!.kind, "noMealBreak");
    assert.equal(note!.extraFromAt, at(DAY, "15:00"));
    const inbox = await call("GET", "/inbox", { token: manager.token });
    const shown = inbox.body.notes.find((one: { kind: string }) => one.kind === "noMealBreak");
    assert.match(shown.words.hint, /extra 50% from 3:00pm/);
    assert.deepEqual(shown.words.choices.map((choice: { choice: string }) => choice.choice), ["hadBreak", "notGiven", "declined"]);

    assert.equal((await decide(record, { kind: "noMealBreak", choice: "declined" })).status, 400, "declined needs a reason");
    assert.equal((await decide(record, { kind: "noMealBreak", choice: "declined", reason: "Wanted to finish early" })).status, 201);
    assert.equal(waitingNotes().length, 0);
    // They had one after all: a correction, and the question goes away
    assert.equal((await decide(record, { kind: "noMealBreak", choice: "hadBreak", breakStart: "12:00", breakEnd: "12:30" })).status, 409);
    assert.equal((await decide(record, { kind: "noMealBreak", choice: "hadBreak", breakStart: "12:00", breakEnd: "12:10", replaces: 1 })).status, 400);
    const had = await decide(record, { kind: "noMealBreak", choice: "hadBreak", breakStart: "12:00", breakEnd: "12:30", replaces: 1 });
    assert.equal(had.status, 201, had.text);
    const view = await viewOf(record);
    assert.deepEqual(view.breaks, [{ startAt: at(DAY, "12:00"), endAt: at(DAY, "12:30"), kind: "meal" }]);
    assert.deepEqual(view.needsDecision, []);
    assert.equal(view.outAt, at(DAY, "17:00"));
    assert.equal(waitingNotes().length, 0);
    assert.equal((await decide(record, { kind: "noMealBreak", choice: "notGiven" })).status, 409);
  });

  it("asks about the meal break once for a shift clocked in two pieces, and not when lunch was the gap", async () => {
    const morning = seedRecord({ from: "09:00", to: "14:30", needs: ["noMealBreak"] });
    const afternoon = seedRecord({ from: "15:15", to: "17:45" });
    // Lunch was 45 minutes clocked out: the morning's question goes, and the afternoon has none
    assert.equal((await correct(afternoon, times({ startTime: "15:15", finishTime: "17:30" }))).status, 201);
    assert.deepEqual(saved(morning).needsDecision, []);
    assert.equal(saved(morning).version, 2);
    assert.equal(waitingNotes().filter((note) => note.kind === "noMealBreak").length, 0);
    // Only 10 minutes away after all: one question, on the last piece, about the whole shift
    assert.equal((await correct(afternoon, times({ version: 2, startTime: "14:40", finishTime: "17:30" }))).status, 201);
    const asked = waitingNotes().filter((note) => note.kind === "noMealBreak");
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.timeSK, afternoon.SK);
    assert.equal(asked[0]!.inAt, at(DAY, "09:00"));
    assert.deepEqual(saved(morning).needsDecision, []);
    // One answer settles it, and changing the morning after never asks a second time
    assert.equal((await decide(afternoon, { kind: "noMealBreak", choice: "declined", reason: "Wanted to finish early" })).status, 201);
    assert.equal((await correct(morning, times({ version: 2, startTime: "09:05", finishTime: "14:30" }))).status, 201);
    assert.equal(waitingNotes().filter((note) => note.kind === "noMealBreak").length, 0);
    // The afternoon didn't happen: the morning is the whole shift again
    assert.equal((await correct(afternoon, { version: Number(saved(afternoon).version), reason: "Wrong person", notWorked: true })).status, 201);
    assert.equal(waitingNotes().filter((note) => note.kind === "noMealBreak").length, 0, "5h 25m needs none under Hospitality");
  });

  it("not approving hours drops the meal break question, approving them again brings it back", async () => {
    const record = seedRecord({ rostered: false, to: "17:00", needs: ["unrostered"] });
    assert.equal((await decide(record, { kind: "unrostered", choice: "approve" })).status, 201);
    assert.deepEqual(waitingNotes().map((note) => note.kind), ["noMealBreak"]);
    assert.equal((await decide(record, { kind: "unrostered", choice: "reject", reason: "Not here", replaces: 1 })).status, 201);
    assert.equal(waitingNotes().length, 0);
    assert.equal((await decide(record, { kind: "unrostered", choice: "approve", reason: "They were", replaces: 2 })).status, 201);
    assert.deepEqual(waitingNotes().map((note) => note.kind), ["noMealBreak"]);
  });

  it("adds a forgotten shift matched to the roster, marked as added, once", async () => {
    const weekStart = weekStartFor(DAY, 1);
    dynamo.put({
      PK: `STORE#${storeId}`, SK: `ROSTER#${weekStart}#SHIFT#${DAY}#${alex}`, orgId: org.orgId, storeId, weekStart, date: DAY, staffId: alex, templateId: "01ARZ3NDEKTSV4RRFFQ69G5FAV", templateName: "Close",
      startTime: "20:00", endTime: "02:00", unpaidBreakMinutes: 0, createdAt: at(DAY, "00:00"), updatedAt: at(DAY, "00:00"),
    });
    const body = { startTime: "20:00", finishDate: addDaysTo(DAY, 1), finishTime: "02:00", reason: "Tablet was flat" };
    const both = await Promise.all([add(body), add(body, org.owner.token)]);
    assert.deepEqual(both.map((reply) => reply.status).sort(), [201, 409], both.map((reply) => reply.text).join());
    const [record] = partition("TIME#");
    assert.equal(record!.date, DAY);
    assert.equal((record!.rostered as { templateName: string }).templateName, "Close");
    assert.deepEqual(record!.punches, []);
    const view = await viewOf(record as unknown as { timeId: string });
    assert.equal(view.added, true);
    assert.equal(view.addedBy.reason, "Tablet was flat");
    assert.equal(history().length, 1);
    assert.equal(history()[0]!.action, "clock.added");
    const mine = await call("GET", `/my/times?today=${today()}`, { token: staff.token });
    const own = mine.body.places[0].weeks.flatMap((week: { times: unknown[] }) => week.times)[0];
    assert.equal(own.added, true);
    assert.equal(own.pay.status, "paid");
    assert.ok(!mine.text.includes("Tablet was flat"));
    // An hour inside it, or one ending inside it, is refused in words
    const clash = await add({ startTime: "19:00", finishTime: "20:30" });
    assert.equal(clash.status, 409);
    assert.match(clash.body.error, /runs into another clock time they have, 8:00pm/);
  });

  it("an added shift with no rostered one is paid without an approval", async () => {
    const reply = await add();
    assert.equal(reply.status, 201, reply.text);
    assert.deepEqual(reply.body.needsDecision, []);
    assert.equal(partition("NOTE#").length, 0);
  });

  it("refuses adding for someone not on the list, a far off year, or a store with no state", async () => {
    assert.equal((await add({ staffId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" })).status, 404);
    assert.equal((await add({ staffId: "x" })).status, 400);
    assert.equal((await add({ startDate: "1999-01-04", finishDate: "1999-01-04" })).status, 400);
    dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!, jurisdiction: null });
    assert.equal((await add()).status, 409);
    assert.equal(partition("TIME#").length, 0);
  });

  it("a deleted person's old times can still be corrected, a removed store's can't", async () => {
    const record = seedRecord();
    dynamo.remove(`STORE#${storeId}`, `STAFF#${alex}`);
    assert.equal((await correct(record, times({ finishTime: "12:00" }))).status, 201);
    dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!, removedAt: new Date().toISOString() });
    assert.equal((await correct(record, { ...times({ finishTime: "11:00" }), version: 2 })).status, 410);
  });

  it("stops at the most corrections one record takes", async () => {
    const record = seedRecord();
    for (let number = 1; number <= 20; number += 1) {
      const reply = await correct(record, { ...times({ finishTime: number % 2 === 0 ? "12:00" : "11:00" }), version: number });
      assert.equal(reply.status, 201, `${number}: ${reply.text}`);
    }
    const over = await correct(record, { ...times({ finishTime: "10:00" }), version: 21 });
    assert.equal(over.status, 409);
    assert.match(over.body.error, /corrected 20 times/);
  });

  it("a correction in a locked week is saved, and the week says it is locked", async () => {
    dynamo.put({ PK: `STORE#${storeId}`, SK: `ROSTER#${WEEK}`, orgId: org.orgId, storeId, weekStart: WEEK, status: "locked", published: { at: at(DAY, "00:00"), byUserId: "u", byEmail: "e", shifts: [] }, lockedAt: at(DAY, "00:00"), createdAt: at(DAY, "00:00"), updatedAt: at(DAY, "00:00") });
    const record = seedRecord();
    assert.equal((await weekView()).rosterLocked, true);
    assert.equal((await correct(record, times({ finishTime: "12:00" }))).status, 201);
  });
});

import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { addDaysTo, call, dynamo, mondayOf, resetWorld, seedManager, seedOrg, seedStaff, seedStaffLogin, seedStore, seedTemplate, startServer, stopServer, takeErrors, today, type Org } from "./harness.ts";

const meal = (startTime: string | null, minutes = 30) => ({ kind: "meal", minutes, startTime });
const TEN_TO_THREE = { startTime: "10:00", endTime: "15:00", breaks: [] };

describe("one-off shifts and notes for staff", () => {
  let org: Org;
  let token: string;
  let storeId: string;
  let sam: string;
  let kim: string;
  let open: string;
  let week: string;
  let date: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    token = org.owner.token;
    storeId = seedStore(org, { awardCode: "MA000004", jurisdiction: "NSW" });
    sam = seedStaff(org, storeId, { fullName: "Sam Alpha" });
    kim = seedStaff(org, storeId, { fullName: "Kim Beta" });
    open = seedTemplate(org, storeId, { name: "Open", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30, breaks: [meal("12:30")] });
    week = addDaysTo(mondayOf(today()), 14);
    date = addDaysTo(week, 4);
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const weekPath = (start = week) => `/stores/${storeId}/rosters/${start}`;
  const cell = (staffId = sam, on = date) => `${weekPath()}/shifts/${on}/${staffId}`;
  const put = (body: object, staffId = sam) => call("PUT", cell(staffId), { token, body });
  const details = (body: object, staffId = sam) => call("PATCH", `${cell(staffId)}/details`, { token, body });
  const saved = (staffId = sam) => dynamo.get(`STORE#${storeId}`, `ROSTER#${week}#SHIFT#${date}#${staffId}`);
  const publish = async () => {
    const { updatedAt } = (await call("GET", weekPath(), { token })).body;
    const reply = await call("POST", `${weekPath()}/publish`, { token, body: { updatedAt } });
    assert.equal(reply.status, 200, reply.text);
    return reply.body;
  };

  it("adds a shift with its own times and a note, without a saved shift", async () => {
    const reply = await put({ times: TEN_TO_THREE, staffNote: " Bring the keys ", expectUpdatedAt: null });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual([reply.body.templateId, reply.body.templateName, reply.body.paidMinutes, reply.body.staffNote], [null, "One-off", 300, "Bring the keys"]);
    assert.equal((await call("GET", `/stores/${storeId}/shift-templates`, { token })).body.templates.length, 1);
    // A second tap finds the box taken
    assert.equal((await put({ times: TEN_TO_THREE, expectUpdatedAt: null })).status, 409);
  });

  it("takes a shift past midnight", async () => {
    const reply = await put({ times: { startTime: "18:00", endTime: "02:00", breaks: [meal("00:30")] } });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual([reply.body.paidMinutes, reply.body.crossesMidnight], [450, true]);
  });

  it("refuses odd times, both ways at once, and unknown fields", async () => {
    for (const body of [
      {}, { times: null }, { times: { ...TEN_TO_THREE, endTime: "10:00" } }, { times: { startTime: "10:00", endTime: "15:00" } }, { times: { ...TEN_TO_THREE, breaks: [meal("18:00")] } },
      { times: TEN_TO_THREE, templateId: open }, { times: { ...TEN_TO_THREE, templateName: "x" } }, { times: TEN_TO_THREE, staffNote: "a".repeat(141) }, { times: TEN_TO_THREE, staffNote: 4 }, { times: TEN_TO_THREE, note: "x" }, { coversStaffId: null },
    ]) {
      assert.equal((await put(body)).status, 400, JSON.stringify(body));
    }
    assert.equal(saved(), undefined);
  });

  it("changes the times of a saved shift for one day, keeping its name and note", async () => {
    const first = (await put({ templateId: open, staffNote: "Bring the keys" })).body;
    const reply = await details({ updatedAt: first.updatedAt, times: TEN_TO_THREE });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual([reply.body.templateId, reply.body.templateName, reply.body.startTime, reply.body.endTime, reply.body.staffNote], [null, "Open", "10:00", "15:00", "Bring the keys"]);
    assert.equal(dynamo.get(`STORE#${storeId}`, `TEMPLATE#${open}`)!.startTime, "09:00");
    const line = dynamo.partition(`ORG#${org.orgId}`, "ACTIVITY#").find((one) => one.action === "roster.change")!;
    assert.equal(line.before, "9:00am to 5:00pm, Meal 12:30pm, 30m");
    assert.equal(line.after, "10:00am to 3:00pm, no breaks");
  });

  it("a note alone leaves the shift a saved one, and an empty note takes it off", async () => {
    const first = (await put({ templateId: open })).body;
    const noted = (await details({ updatedAt: first.updatedAt, staffNote: "Bring the keys" })).body;
    assert.equal(noted.templateId, open);
    const cleared = (await details({ updatedAt: noted.updatedAt, staffNote: "  " })).body;
    assert.equal(cleared.staffNote, null);
    assert.equal("staffNote" in saved()!, false);
    assert.equal((await details({ updatedAt: cleared.updatedAt })).status, 400);
  });

  it("new times clear an agreement to extra hours even when the length is the same, and keep a sick call", async () => {
    const first = (await put({ templateId: open })).body;
    const ticked = (await call("PATCH", cell(), { token, body: { updatedAt: first.updatedAt, extraHoursAgreed: true, noSchoolToday: true } })).body;
    const moved = (await details({ updatedAt: ticked.updatedAt, times: { startTime: "10:00", endTime: "18:00", breaks: [meal("12:30")] } })).body;
    assert.equal(moved.extraHoursAgreed, false);
    assert.equal(moved.noSchoolToday, true);
    const away = (await call("PATCH", cell(), { token, body: { updatedAt: moved.updatedAt, absence: { reason: "sick", note: "", paidLeave: false } } })).body;
    const after = await details({ updatedAt: away.updatedAt, times: TEN_TO_THREE });
    assert.equal(after.status, 200, after.text);
    assert.equal(after.body.absence.reason, "sick");
    // Someone who still has the old shift on screen can't save over it
    assert.equal((await details({ updatedAt: away.updatedAt, staffNote: "x" })).status, 409);
  });

  it("someone covering gets the absent person's own times and breaks, but not their note", async () => {
    const first = (await put({ times: { startTime: "10:00", endTime: "16:00", breaks: [meal("13:00")] }, staffNote: "Your last day, thank you" })).body;
    assert.equal((await put({ coversStaffId: sam }, kim)).status, 409, "not away yet");
    await call("PATCH", cell(), { token, body: { updatedAt: first.updatedAt, absence: { reason: "sick", note: "", paidLeave: false } } });
    const reply = await put({ coversStaffId: sam }, kim);
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual([reply.body.startTime, reply.body.endTime, reply.body.templateId, reply.body.staffNote, reply.body.coversStaffId], ["10:00", "16:00", null, null, sam]);
    assert.deepEqual(reply.body.breaks, [meal("13:00")]);
    assert.equal(reply.body.absence, null);
  });

  it("copying last week brings one-off times and one day's breaks, not the note", async () => {
    await put({ templateId: open }, kim);
    const kims = (await details({ updatedAt: saved(kim)!.updatedAt as string, times: { startTime: "09:00", endTime: "17:00", breaks: [meal("13:30")] } }, kim)).body;
    assert.equal(kims.templateId, null);
    await put({ times: TEN_TO_THREE, staffNote: "Bring the keys" });
    const next = addDaysTo(week, 7);
    const reply = await call("POST", `${weekPath(next)}/fill`, { token, body: { today: today(), from: "lastWeek" } });
    assert.equal(reply.status, 200, reply.text);
    const added = reply.body.added as { staffId: string; templateName: string; startTime: string; breaks: unknown; staffNote: string | null }[];
    const [kimNext, samNext] = [added.find((one) => one.staffId === kim)!, added.find((one) => one.staffId === sam)!];
    assert.deepEqual([kimNext.templateName, kimNext.breaks], ["Open", [meal("13:30")]]);
    assert.deepEqual([samNext.templateName, samNext.startTime, samNext.staffNote], ["One-off", "10:00", null]);
  });

  it("staff see the note once it is published, with nothing to agree to, and other people's stay private", async () => {
    const staff = seedStaffLogin(org, { storeId, staffId: sam });
    const mine = async () => (await call("GET", `/my/roster?today=${today()}`, { token: staff.token })).body;
    const first = (await put({ times: TEN_TO_THREE })).body;
    await put({ templateId: open, staffNote: "Only for Kim" }, kim);
    await publish();
    await details({ updatedAt: first.updatedAt, staffNote: "Bring the keys" });
    assert.equal((await mine()).weeks[0].shifts[0].staffNote, null);
    await publish();
    const now = await mine();
    assert.equal(now.weeks[0].shifts[0].staffNote, "Bring the keys");
    assert.equal(now.changes[0].cannotAgree, "noNeed");
    assert.equal(JSON.stringify(now).includes("Only for Kim"), false);
  });

  it("a locked week and another business can't be changed", async () => {
    const first = (await put({ times: TEN_TO_THREE })).body;
    const other = seedOrg("b");
    assert.equal((await call("PATCH", `${cell()}/details`, { token: other.owner.token, body: { updatedAt: first.updatedAt, staffNote: "x" } })).status, 404);
    const elsewhere = seedManager(org, [seedStore(org)]);
    assert.equal((await call("PATCH", `${cell()}/details`, { token: elsewhere.token, body: { updatedAt: first.updatedAt, staffNote: "x" } })).status, 403);
    dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `ROSTER#${week}`)!, status: "locked" });
    assert.equal((await details({ updatedAt: first.updatedAt, times: { ...TEN_TO_THREE, endTime: "16:00" } })).status, 409);
    assert.equal((await put({ times: TEN_TO_THREE }, kim)).status, 409);
  });
});

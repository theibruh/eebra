import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { addDaysTo, call, dynamo, mondayOf, resetWorld, seedOrg, seedStaff, seedStaffLogin, seedStore, seedTemplate, startServer, stopServer, takeErrors, today, type Org } from "./harness.ts";

const meal = (startTime: string | null, minutes = 30) => ({ kind: "meal", minutes, startTime });
const rest = (startTime: string | null, minutes = 10) => ({ kind: "rest", minutes, startTime });

describe("planned breaks", () => {
  let org: Org;
  let token: string;
  let storeId: string;
  let staffId: string;
  let withBreaks: string;
  let old: string;
  let week: string;
  let date: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    token = org.owner.token;
    storeId = seedStore(org, { awardCode: "MA000004", jurisdiction: "NSW" });
    staffId = seedStaff(org, storeId, { fullName: "Alex Alpha" });
    withBreaks = seedTemplate(org, storeId, { name: "Day", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30, breaks: [meal("12:30"), rest("10:30")] });
    old = seedTemplate(org, storeId, { name: "Old", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 });
    week = addDaysTo(mondayOf(today()), 14);
    date = addDaysTo(week, 1);
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const templates = () => `/stores/${storeId}/shift-templates`;
  const weekPath = () => `/stores/${storeId}/rosters/${week}`;
  const cell = () => `${weekPath()}/shifts/${date}/${staffId}`;
  const assign = async (templateId: string) => (await call("PUT", cell(), { token, body: { templateId } })).body;
  // The same times as now, with other breaks
  const change = (updatedAt: string, breaks: unknown, extra: object = {}) => {
    const now = dynamo.get(`STORE#${storeId}`, `ROSTER#${week}#SHIFT#${date}#${staffId}`);
    return call("PATCH", `${cell()}/details`, { token, body: { updatedAt, times: { startTime: now?.startTime ?? "09:00", endTime: now?.endTime ?? "17:00", breaks }, ...extra } });
  };
  const publish = async () => {
    const { updatedAt } = (await call("GET", weekPath(), { token })).body;
    const reply = await call("POST", `${weekPath()}/publish`, { token, body: { updatedAt } });
    assert.equal(reply.status, 200, reply.text);
    return reply.body;
  };
  const saved = () => dynamo.get(`STORE#${storeId}`, `ROSTER#${week}#SHIFT#${date}#${staffId}`)!;

  describe("on a template", () => {
    it("saves them and works out the unpaid total from the meal breaks only", async () => {
      const reply = await call("POST", templates(), { token, body: { name: "Mid", startTime: "10:00", endTime: "18:00", breaks: [meal("13:00", 45), rest(null)] } });
      assert.equal(reply.status, 201, reply.text);
      assert.equal(reply.body.unpaidBreakMinutes, 45);
      assert.equal(reply.body.paidMinutes, 435);
      assert.deepEqual(reply.body.breaks, [meal("13:00", 45), rest(null)]);
    });

    it("refuses breaks that don't fit, overlap or are odd, and both ways of saying it at once", async () => {
      const base = { name: "Mid", startTime: "10:00", endTime: "18:00" };
      for (const breaks of [[meal("09:00")], [meal("17:45")], [meal("13:00"), rest("13:10")], [meal(null, 3)], [{ kind: "nap", minutes: 10, startTime: null }], [{ ...meal(null), paid: true }], "none", null, Array(7).fill(rest(null))]) {
        const reply = await call("POST", templates(), { token, body: { ...base, breaks } });
        assert.equal(reply.status, 400, JSON.stringify(breaks));
      }
      assert.equal((await call("POST", templates(), { token, body: { ...base, breaks: [], unpaidBreakMinutes: 0 } })).status, 400);
    });

    it("refuses new times that leave a saved break outside the shift", async () => {
      const reply = await call("PATCH", `${templates()}/${withBreaks}`, { token, body: { endTime: "12:00" } });
      assert.equal(reply.status, 400);
      assert.match(reply.body.error, /meal break at 12:30pm/);
    });

    it("an old page sending only the total keeps the breaks when it is the same, and replaces them when it isn't", async () => {
      const same = await call("PATCH", `${templates()}/${withBreaks}`, { token, body: { name: "Day shift", unpaidBreakMinutes: 30 } });
      assert.equal(same.body.breaks.length, 2);
      const other = await call("PATCH", `${templates()}/${withBreaks}`, { token, body: { unpaidBreakMinutes: 45 } });
      assert.equal(other.body.breaks, null);
      assert.equal(other.body.unpaidBreakMinutes, 45);
    });

    it("an old template has no breaks listed, never made up ones", async () => {
      const listed = (await call("GET", templates(), { token })).body.templates.find((one: { templateId: string }) => one.templateId === old);
      assert.equal(listed.breaks, null);
      assert.equal(listed.unpaidBreakMinutes, 30);
    });
  });

  describe("on one person's shift", () => {
    it("copies the template's, and a change touches only that shift", async () => {
      const shift = await assign(withBreaks);
      assert.deepEqual(shift.breaks, [meal("12:30"), rest("10:30")]);
      const reply = await change(shift.updatedAt, [meal("13:15"), rest("10:30")]);
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.body.breaks, [meal("13:15"), rest("10:30")]);
      // Changed by hand, so nothing later puts the saved shift's breaks back
      assert.equal(reply.body.templateId, null);
      assert.equal(reply.body.templateName, "Day");
      assert.deepEqual(saved().breaks, [meal("13:15"), rest("10:30")]);
      assert.deepEqual(dynamo.get(`STORE#${storeId}`, `TEMPLATE#${withBreaks}`)!.breaks, [meal("12:30"), rest("10:30")]);
    });

    it("fill copies them too", async () => {
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, standingShifts: { "2": withBreaks } });
      const reply = await call("POST", `${weekPath()}/fill`, { token, body: { today: today() } });
      assert.deepEqual(reply.body.added[0].breaks, [meal("12:30"), rest("10:30")]);
    });

    it("a different unpaid total changes the paid hours and clears an agreement to other hours", async () => {
      const shift = await assign(old);
      const ticked = (await call("PATCH", cell(), { token, body: { updatedAt: shift.updatedAt, extraHoursAgreed: true, noSchoolToday: true } })).body;
      const moved = (await change(ticked.updatedAt, [meal("12:00")])).body;
      assert.equal(moved.extraHoursAgreed, true);
      const longer = (await change(moved.updatedAt, [meal("12:00", 60)])).body;
      assert.equal(longer.paidMinutes, 420);
      assert.equal(longer.extraHoursAgreed, false);
      assert.equal(longer.noSchoolToday, true);
    });

    it("refuses an old view, an empty box, a bad break and a locked week", async () => {
      assert.equal((await change("2026-01-01T00:00:00.000Z", [])).status, 404);
      const shift = await assign(withBreaks);
      assert.equal((await change("2026-01-01T00:00:00.000Z", [])).status, 409);
      assert.equal((await change("yesterday", [])).status, 400);
      assert.equal((await change(shift.updatedAt, [meal("20:00")])).status, 400);
      assert.equal((await change(shift.updatedAt, [], { templateId: old })).status, 400);
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `ROSTER#${week}`)!, status: "locked" });
      const locked = await change(shift.updatedAt, []);
      assert.equal(locked.status, 409);
      assert.match(locked.body.error, /locked/);
      assert.equal(saved().updatedAt, shift.updatedAt);
    });

    it("the same breaks again change nothing, not even the history", async () => {
      const shift = await assign(withBreaks);
      const lines = dynamo.partition(`ORG#${org.orgId}`, "ACTIVITY#").length;
      const reply = await change(shift.updatedAt, [rest("10:30"), meal("12:30")]);
      assert.equal(reply.body.updatedAt, shift.updatedAt);
      assert.equal(dynamo.partition(`ORG#${org.orgId}`, "ACTIVITY#").length, lines);
    });

    it("writes down who moved a break, from what to what", async () => {
      const shift = await assign(withBreaks);
      await change(shift.updatedAt, [meal("13:15")]);
      const line = dynamo.partition(`ORG#${org.orgId}`, "ACTIVITY#").find((one) => one.action === "roster.change")!;
      assert.equal(line.before, "Rest 10:30am, 10m; Meal 12:30pm, 30m");
      assert.equal(line.after, "Meal 1:15pm, 30m");
    });
  });

  describe("after publishing", () => {
    it("a moved break waits for Publish changes, staff then see it, and nobody has to agree", async () => {
      const staff = seedStaffLogin(org, { storeId, staffId });
      const mine = async () => (await call("GET", `/my/roster?today=${today()}`, { token: staff.token })).body;
      const shift = await assign(withBreaks);
      const first = await publish();
      assert.deepEqual(first.published.shifts[0].breaks, [meal("12:30"), rest("10:30")]);
      await change(shift.updatedAt, [meal("13:15"), rest("10:30")]);
      assert.equal((await mine()).weeks[0].shifts[0].breaks[0].startTime, "12:30");
      const second = await publish();
      const now = await mine();
      assert.equal(now.weeks[0].shifts[0].breaks[0].startTime, "13:15");
      assert.equal(now.changes.length, 1);
      assert.equal(now.changes[0].cannotAgree, "noNeed");
      const agreed = await call("POST", "/my/roster/agreements", { token: staff.token, body: { storeId, weekStart: week, publishAt: second.published.at, date, today: today() } });
      assert.equal(agreed.status, 409);
    });

    it("a break moved later never loses a change of hours still waiting for an answer", async () => {
      const staff = seedStaffLogin(org, { storeId, staffId });
      const late = seedTemplate(org, storeId, { name: "Late", startTime: "12:00", endTime: "20:00", unpaidBreakMinutes: 30, breaks: [meal("16:00")] });
      await assign(withBreaks);
      await publish();
      const moved = await assign(late);
      const second = await publish();
      await change(moved.updatedAt, [meal("16:30")]);
      await publish();
      const agreed = await call("POST", "/my/roster/agreements", { token: staff.token, body: { storeId, weekStart: week, publishAt: second.published.at, date, today: today() } });
      assert.equal(agreed.status, 201, agreed.text);
    });
  });
});

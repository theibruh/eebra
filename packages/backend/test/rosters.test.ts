import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addDaysTo,
  call,
  dynamo,
  mondayOf,
  resetWorld,
  seedOrg,
  seedStaff,
  seedStore,
  seedTemplate,
  startServer,
  stopServer,
  takeErrors,
  today,
  type Org,
} from "./harness.ts";
import { planStandingFill } from "@eebra/core/standing-shifts";
import { transactionClash } from "./fakes/fake-dynamo.ts";

const staffIdPlaceholder = "@@STAFF@@";

describe("rosters", () => {
  let org: Org;
  let token: string;
  let storeId: string;
  let staffId: string;
  let otherStaff: string;
  let templateId: string;
  let lateTemplate: string;
  // A week that has already ended, so it can be locked, and one still to come, for fill
  let pastWeek: string;
  let futureWeek: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    token = org.owner.token;
    storeId = seedStore(org, { awardCode: "MA000004", jurisdiction: "NSW" });
    staffId = seedStaff(org, storeId, { fullName: "Alex Alpha" });
    otherStaff = seedStaff(org, storeId, { fullName: "Bo Beta" });
    templateId = seedTemplate(org, storeId, { name: "Morning", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 });
    lateTemplate = seedTemplate(org, storeId, { name: "Late", startTime: "18:00", endTime: "02:00", unpaidBreakMinutes: 0 });
    pastWeek = addDaysTo(mondayOf(today()), -21);
    futureWeek = addDaysTo(mondayOf(today()), 14);
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const week = (weekStart: string) => `/stores/${storeId}/rosters/${weekStart}`;
  const cell = (weekStart: string, date: string, who = staffId) => `${week(weekStart)}/shifts/${date}/${who}`;
  const assign = (weekStart: string, date: string, template = templateId, who = staffId, extra: object = {}) =>
    call("PUT", cell(weekStart, date, who), { token, body: { templateId: template, ...extra } });
  const header = (weekStart: string) => dynamo.get(`STORE#${storeId}`, `ROSTER#${weekStart}`);

  describe("reading a week", () => {
    it("returns an empty week with no status", async () => {
      const reply = await call("GET", week(pastWeek), { token });
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.status, null);
      assert.equal(reply.body.days.length, 7);
      assert.deepEqual(reply.body.shifts, []);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "ROSTER#").length, 0, "reading creates nothing");
    });

    it("refuses a date that is not the store's week start, or not a date", async () => {
      assert.equal((await call("GET", week(addDaysTo(pastWeek, 1)), { token })).status, 400);
      for (const bad of ["2026-13-01", "2026-02-30", "tomorrow", "2026-1-1"]) {
        assert.equal((await call("GET", week(bad), { token })).status, 400, bad);
      }
    });

    it("splits this week's shifts from nearby ones and finds the overnight shift from the day before", async () => {
      await assign(pastWeek, addDaysTo(pastWeek, 2));
      await assign(addDaysTo(pastWeek, -7), addDaysTo(pastWeek, -1), lateTemplate);
      await assign(addDaysTo(pastWeek, 7), addDaysTo(pastWeek, 7));
      const reply = await call("GET", week(pastWeek), { token });
      assert.equal(reply.body.shifts.length, 1);
      assert.equal(reply.body.nearbyShifts.length, 2);
      assert.equal(reply.body.previousOvernight.length, 1);
      assert.equal(reply.body.previousOvernight[0].templateName, "Late");
      assert.equal(reply.body.status, "draft");
    });

    it("sends the approved and waiting time off that touches the week, and nothing else", async () => {
      const put = (id: string, start: string, end: string, status: string, who = staffId) =>
        dynamo.put({
          PK: `STORE#${storeId}`, SK: `REQUEST#${start}#${id}`, GSI1PK: `REQ#${storeId}#${who}`, GSI1SK: `${start}#${id}`,
          orgId: org.orgId, storeId, requestId: id, staffId: who, kind: "annualLeave", startDate: start, endDate: end,
          note: "private note", status, daysGiven: 20, daysRequired: 14, shortNotice: false, createdAt: "x", createdByUserId: "u",
          createdByEmail: "e@example.com", createdByManager: false, updatedAt: "x",
        });
      put("01ARZ3NDEKTSV4RRFFQ69G5FA1", addDaysTo(pastWeek, 2), addDaysTo(pastWeek, 3), "approved");
      put("01ARZ3NDEKTSV4RRFFQ69G5FA2", addDaysTo(pastWeek, -30), addDaysTo(pastWeek, 0), "pending", otherStaff);
      put("01ARZ3NDEKTSV4RRFFQ69G5FA3", addDaysTo(pastWeek, 6), addDaysTo(pastWeek, 9), "approved");
      put("01ARZ3NDEKTSV4RRFFQ69G5FA4", addDaysTo(pastWeek, 1), addDaysTo(pastWeek, 1), "rejected");
      put("01ARZ3NDEKTSV4RRFFQ69G5FA5", addDaysTo(pastWeek, 1), addDaysTo(pastWeek, 1), "cancelled");
      put("01ARZ3NDEKTSV4RRFFQ69G5FA6", addDaysTo(pastWeek, 7), addDaysTo(pastWeek, 8), "approved");
      put("01ARZ3NDEKTSV4RRFFQ69G5FA8", addDaysTo(pastWeek, 8), addDaysTo(pastWeek, 9), "approved");
      put("01ARZ3NDEKTSV4RRFFQ69G5FA7", addDaysTo(pastWeek, -20), addDaysTo(pastWeek, -8), "approved");
      const reply = await call("GET", week(pastWeek), { token });
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(
        reply.body.timeOff.map((item: { requestId: string }) => item.requestId).sort(),
        ["01ARZ3NDEKTSV4RRFFQ69G5FA1", "01ARZ3NDEKTSV4RRFFQ69G5FA2", "01ARZ3NDEKTSV4RRFFQ69G5FA3", "01ARZ3NDEKTSV4RRFFQ69G5FA6"],
        "a request that starts before the week, one that runs past it, and one from the morning after (for an overnight last shift)",
      );
      assert.ok(!JSON.stringify(reply.body.timeOff).includes("private note"), "notes stay off the roster");
      const first = reply.body.timeOff.find((item: { requestId: string }) => item.requestId.endsWith("FA1"));
      assert.deepEqual(Object.keys(first).sort(), ["endDate", "kind", "requestId", "shortNotice", "staffId", "startDate", "status"]);
    });

    it("sends the approved availability in force for the week, and nothing else", async () => {
      const days = { "1": null, "2": null, "3": null, "4": null, "5": null, "6": null, "7": null };
      const put = (id: string, from: string, status: string, who = staffId) =>
        dynamo.put({
          PK: `STORE#${storeId}`, SK: `AVAIL#${who}#${from}#${id}`, orgId: org.orgId, storeId, availabilityId: id, staffId: who,
          days, effectiveFrom: from, note: "private", status, daysGiven: 20, daysRequired: 14, shortNotice: false, createdAt: "x",
          createdByUserId: "u", createdByEmail: "e@example.com", createdByManager: false, updatedAt: "x",
        });
      put("01ARZ3NDEKTSV4RRFFQ69G5FB1", addDaysTo(pastWeek, -60), "approved");
      put("01ARZ3NDEKTSV4RRFFQ69G5FB2", addDaysTo(pastWeek, -20), "approved");
      put("01ARZ3NDEKTSV4RRFFQ69G5FB3", addDaysTo(pastWeek, 3), "approved");
      put("01ARZ3NDEKTSV4RRFFQ69G5FB4", addDaysTo(pastWeek, 7), "approved");
      put("01ARZ3NDEKTSV4RRFFQ69G5FB7", addDaysTo(pastWeek, 8), "approved");
      put("01ARZ3NDEKTSV4RRFFQ69G5FB5", addDaysTo(pastWeek, -5), "pending");
      put("01ARZ3NDEKTSV4RRFFQ69G5FB6", addDaysTo(pastWeek, -5), "rejected", otherStaff);
      const reply = await call("GET", week(pastWeek), { token });
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(
        reply.body.availability.map((item: { effectiveFrom: string }) => item.effectiveFrom).sort(),
        [addDaysTo(pastWeek, -20), addDaysTo(pastWeek, 3), addDaysTo(pastWeek, 7)].sort(),
        "the pattern in force, the one that starts mid week, and one from the morning after (for an overnight last shift)",
      );
      assert.ok(!JSON.stringify(reply.body.availability).includes("private"));
    });

    it("sends an empty time off list for a quiet week", async () => {
      const reply = await call("GET", week(pastWeek), { token });
      assert.deepEqual(reply.body.timeOff, []);
    });

    it("works for a store whose week starts on another day, and refuses the wrong day", async () => {
      const wed = seedStore(org, { weekStartDay: 3 });
      const wedStaff = seedStaff(org, wed);
      const wedTemplate = seedTemplate(org, wed);
      const wednesday = addDaysTo(mondayOf(today()), 2);
      const ok = await call("PUT", `/stores/${wed}/rosters/${wednesday}/shifts/${addDaysTo(wednesday, 6)}/${wedStaff}`, { token, body: { templateId: wedTemplate } });
      assert.equal(ok.status, 200, ok.text);
      const monday = await call("GET", `/stores/${wed}/rosters/${mondayOf(today())}`, { token });
      assert.equal(monday.status, 400);
    });

    it("reads many shifts across many pages", async () => {
      for (let day = 0; day < 7; day += 1) {
        for (let person = 0; person < 4; person += 1) {
          const who = person === 0 ? staffId : person === 1 ? otherStaff : seedStaff(org, storeId, { fullName: `P${person}${day}` });
          await assign(pastWeek, addDaysTo(pastWeek, day), templateId, who);
        }
      }
      const reply = await call("GET", week(pastWeek), { token });
      assert.equal(reply.body.shifts.length, 28);
    });
  });

  describe("assigning", () => {
    it("copies the template onto the shift and starts the week as a draft", async () => {
      const date = addDaysTo(pastWeek, 2);
      const reply = await assign(pastWeek, date);
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.templateName, "Morning");
      assert.equal(reply.body.startTime, "09:00");
      assert.equal(reply.body.paidMinutes, 450);
      assert.equal(reply.body.absence, null);
      assert.equal(header(pastWeek)!.status, "draft");
    });

    it("replaces the shift in a cell and clears its ticks", async () => {
      const date = addDaysTo(pastWeek, 2);
      const first = await assign(pastWeek, date);
      await call("PATCH", cell(pastWeek, date), { token, body: { updatedAt: first.body.updatedAt, extraHoursAgreed: true } });
      const second = await assign(pastWeek, date, lateTemplate);
      assert.equal(second.body.templateName, "Late");
      assert.equal(second.body.extraHoursAgreed, false);
      assert.equal(dynamo.partition(`STORE#${storeId}`, `ROSTER#${pastWeek}#SHIFT#`).length, 1);
    });

    it("keeps the shift's times even when the template is edited or deleted afterwards", async () => {
      const date = addDaysTo(pastWeek, 2);
      await assign(pastWeek, date);
      dynamo.remove(`STORE#${storeId}`, `TEMPLATE#${templateId}`);
      const reply = await call("GET", week(pastWeek), { token });
      assert.equal(reply.body.shifts[0].startTime, "09:00");
    });

    it("refuses an unknown person or template, and ones from another store", async () => {
      const date = addDaysTo(pastWeek, 2);
      const ghost = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
      assert.equal((await assign(pastWeek, date, templateId, ghost)).status, 404);
      assert.equal((await assign(pastWeek, date, ghost)).status, 404);
      const other = seedStore(org);
      assert.equal((await assign(pastWeek, date, seedTemplate(org, other))).status, 404);
      assert.equal((await assign(pastWeek, date, templateId, seedStaff(org, other))).status, 404);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "ROSTER#").length, 0, "nothing was created");
    });

    it("refuses dates outside the week, odd dates, a bad body and unknown fields", async () => {
      assert.equal((await assign(pastWeek, addDaysTo(pastWeek, 7))).status, 400);
      assert.equal((await assign(pastWeek, addDaysTo(pastWeek, -1))).status, 400);
      assert.equal((await assign(pastWeek, "2026-02-30")).status, 400);
      assert.equal((await call("PUT", cell(pastWeek, addDaysTo(pastWeek, 1)), { token, body: {} })).status, 400);
      assert.equal((await call("PUT", cell(pastWeek, addDaysTo(pastWeek, 1)), { token, body: { templateId: "nope" } })).status, 400);
      assert.equal((await assign(pastWeek, addDaysTo(pastWeek, 1), templateId, staffId, { startTime: "00:00" })).status, 400);
      assert.equal((await call("PUT", `${week(pastWeek)}/shifts/${addDaysTo(pastWeek, 1)}/not-an-id`, { token, body: { templateId } })).status, 400);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "ROSTER#").length, 0);
    });

    it("refuses any change to a locked week", async () => {
      const date = addDaysTo(pastWeek, 2);
      const put = await assign(pastWeek, date);
      const publish = await call("POST", `${week(pastWeek)}/publish`, { token, body: { updatedAt: header(pastWeek)!.updatedAt } });
      assert.equal(publish.status, 200, publish.text);
      const lock = await call("POST", `${week(pastWeek)}/lock`, { token, body: { today: today() } });
      assert.equal(lock.status, 200, lock.text);
      assert.equal((await assign(pastWeek, date, lateTemplate)).status, 409);
      assert.equal((await assign(pastWeek, addDaysTo(pastWeek, 3))).status, 409);
      assert.equal((await call("DELETE", cell(pastWeek, date), { token })).status, 409);
      const patch = await call("PATCH", cell(pastWeek, date), { token, body: { updatedAt: put.body.updatedAt, extraHoursAgreed: true } });
      assert.equal(patch.status, 409);
      assert.equal(dynamo.partition(`STORE#${storeId}`, `ROSTER#${pastWeek}#SHIFT#`).length, 1);
    });

    it("tells a clash between two edits at the same moment to try again", async () => {
      dynamo.failNext("TransactWriteCommand", transactionClash(2));
      const reply = await assign(pastWeek, addDaysTo(pastWeek, 2));
      assert.equal(reply.status, 409);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "ROSTER#").length, 0);
    });
  });

  describe("clearing", () => {
    it("removes the shift, moves the week's updatedAt, and is safe to repeat", async () => {
      const date = addDaysTo(pastWeek, 2);
      await assign(pastWeek, date);
      const stamp = header(pastWeek)!.updatedAt;
      await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal((await call("DELETE", cell(pastWeek, date), { token })).status, 204);
      assert.equal(dynamo.partition(`STORE#${storeId}`, `ROSTER#${pastWeek}#SHIFT#`).length, 0);
      const moved = header(pastWeek)!.updatedAt;
      assert.notEqual(moved, stamp);
      assert.equal((await call("DELETE", cell(pastWeek, date), { token })).status, 204);
      assert.equal(header(pastWeek)!.updatedAt, moved, "clearing an empty cell leaves the week alone");
    });

    it("answers 204 for a week that was never started and creates nothing", async () => {
      assert.equal((await call("DELETE", cell(futureWeek, addDaysTo(futureWeek, 1)), { token })).status, 204);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "ROSTER#").length, 0);
    });

    it("with expectUpdatedAt, clears only the shift it expects and refuses one changed or cleared meanwhile", async () => {
      const date = addDaysTo(pastWeek, 2);
      const first = await assign(pastWeek, date);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const second = await assign(pastWeek, date, lateTemplate);
      const stale = await call("DELETE", `${cell(pastWeek, date)}?expectUpdatedAt=${encodeURIComponent(first.body.updatedAt)}`, { token });
      assert.equal(stale.status, 409, stale.text);
      assert.equal(dynamo.partition(`STORE#${storeId}`, `ROSTER#${pastWeek}#SHIFT#`).length, 1, "the newer shift stays");
      const fresh = await call("DELETE", `${cell(pastWeek, date)}?expectUpdatedAt=${encodeURIComponent(second.body.updatedAt)}`, { token });
      assert.equal(fresh.status, 204, fresh.text);
      assert.equal(dynamo.partition(`STORE#${storeId}`, `ROSTER#${pastWeek}#SHIFT#`).length, 0);
      const gone = await call("DELETE", `${cell(pastWeek, date)}?expectUpdatedAt=${encodeURIComponent(second.body.updatedAt)}`, { token });
      assert.equal(gone.status, 409, "already cleared counts as changed");
    });

    it("refuses a bad expectUpdatedAt and any other query field", async () => {
      const date = addDaysTo(pastWeek, 2);
      await assign(pastWeek, date);
      for (const query of ["expectUpdatedAt=yesterday", "expectUpdatedAt=", "other=1", "expectUpdatedAt=2026-01-01T00:00:00.000Z&expectUpdatedAt=2026-01-01T00:00:00.000Z"]) {
        const reply = await call("DELETE", `${cell(pastWeek, date)}?${query}`, { token });
        assert.equal(reply.status, 400, query);
      }
      assert.equal(dynamo.partition(`STORE#${storeId}`, `ROSTER#${pastWeek}#SHIFT#`).length, 1);
    });
  });

  describe("assigning with expectUpdatedAt", () => {
    it("null puts a shift only into an empty box", async () => {
      const date = addDaysTo(pastWeek, 2);
      const empty = await assign(pastWeek, date, templateId, staffId, { expectUpdatedAt: null });
      assert.equal(empty.status, 200, empty.text);
      const filled = await assign(pastWeek, date, lateTemplate, staffId, { expectUpdatedAt: null });
      assert.equal(filled.status, 409);
      assert.match(filled.body.error, /already has a shift/);
      const saved = dynamo.partition(`STORE#${storeId}`, `ROSTER#${pastWeek}#SHIFT#`);
      assert.equal(saved.length, 1);
      assert.equal(saved[0]!.templateId, templateId, "the first shift was kept");
    });

    it("a stamp replaces only the shift it expects, never one changed meanwhile, such as a sick call", async () => {
      const date = addDaysTo(pastWeek, 2);
      const first = await assign(pastWeek, date);
      const sick = await call("PATCH", cell(pastWeek, date), {
        token,
        body: { updatedAt: first.body.updatedAt, absence: { reason: "sick", note: null, paidLeave: false } },
      });
      assert.equal(sick.status, 200, sick.text);
      const stale = await assign(pastWeek, date, lateTemplate, staffId, { expectUpdatedAt: first.body.updatedAt });
      assert.equal(stale.status, 409);
      assert.match(stale.body.error, /just changed somewhere else/);
      assert.equal((dynamo.get(`STORE#${storeId}`, `ROSTER#${pastWeek}#SHIFT#${date}#${staffId}`)!.absence as { reason: string } | undefined)?.reason, "sick");
      const fresh = await assign(pastWeek, date, lateTemplate, staffId, { expectUpdatedAt: sick.body.updatedAt });
      assert.equal(fresh.status, 200, fresh.text);
      assert.equal(fresh.body.templateName, "Late");
    });

    it("refuses a bad stamp, and a stamp together with a cover", async () => {
      const date = addDaysTo(pastWeek, 2);
      assert.equal((await assign(pastWeek, date, templateId, staffId, { expectUpdatedAt: "soon" })).status, 400);
      assert.equal((await assign(pastWeek, date, templateId, staffId, { expectUpdatedAt: 5 })).status, 400);
      const both = await assign(pastWeek, date, templateId, staffId, { expectUpdatedAt: "2026-01-01T00:00:00.000Z", coversStaffId: otherStaff });
      assert.equal(both.status, 400);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "ROSTER#").length, 0);
    });
  });

  describe("ticks, sick calls and cover", () => {
    let date: string;
    let stamp: string;
    beforeEach(async () => {
      date = addDaysTo(pastWeek, 2);
      stamp = (await assign(pastWeek, date)).body.updatedAt;
    });

    it("saves ticks without moving the week's updatedAt", async () => {
      const weekStamp = header(pastWeek)!.updatedAt;
      const reply = await call("PATCH", cell(pastWeek, date), { token, body: { updatedAt: stamp, extraHoursAgreed: true, noSchoolToday: true } });
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.extraHoursAgreed, true);
      assert.equal(reply.body.noSchoolToday, true);
      assert.equal(reply.body.dayOffMoved, false);
      assert.equal(header(pastWeek)!.updatedAt, weekStamp);
    });

    it("refuses a stale view of the shift (409) and an empty cell (404)", async () => {
      const first = await call("PATCH", cell(pastWeek, date), { token, body: { updatedAt: stamp, extraHoursAgreed: true } });
      assert.equal(first.status, 200);
      const stale = await call("PATCH", cell(pastWeek, date), { token, body: { updatedAt: stamp, extraHoursAgreed: false } });
      assert.equal(stale.status, 409);
      const empty = await call("PATCH", cell(pastWeek, addDaysTo(pastWeek, 3)), { token, body: { updatedAt: stamp, extraHoursAgreed: true } });
      assert.equal(empty.status, 404);
    });

    for (const [label, body] of [
      ["no changes", { updatedAt: "x" }],
      ["no updatedAt", { extraHoursAgreed: true }],
      ["a tick that isn't true or false", { updatedAt: "x", extraHoursAgreed: "yes" }],
      ["an unknown field", { updatedAt: "x", extraHoursAgreed: true, templateId: "x" }],
      ["an absence with an unknown reason", { updatedAt: "x", absence: { reason: "holiday" } }],
      ["a note over 100 characters", { updatedAt: "x", absence: { reason: "sick", note: "n".repeat(101) } }],
      ["a paid no show", { updatedAt: "x", absence: { reason: "noShow", paidLeave: true } }],
      ["a shift covering its own person", { updatedAt: "x", coversStaffId: staffIdPlaceholder }],
      ["a bad covers id", { updatedAt: "x", coversStaffId: "abc" }],
    ] as const) {
      it(`refuses ${label}`, async () => {
        const fixed = JSON.parse(JSON.stringify(body).replace(staffIdPlaceholder, staffId));
        const reply = await call("PATCH", cell(pastWeek, date), { token, body: fixed });
        assert.equal(reply.status, 400, reply.text);
      });
    }

    it("records a sick call with who and when, and undoes it with null", async () => {
      const sick = await call("PATCH", cell(pastWeek, date), { token, body: { updatedAt: stamp, absence: { reason: "sick", note: "  flu " } } });
      assert.equal(sick.status, 200, sick.text);
      assert.equal(sick.body.absence.reason, "sick");
      assert.equal(sick.body.absence.note, "flu");
      assert.equal(sick.body.absence.paidLeave, true);
      assert.equal(sick.body.absence.recordedByEmail, org.owner.email);
      const undone = await call("PATCH", cell(pastWeek, date), { token, body: { updatedAt: sick.body.updatedAt, absence: null } });
      assert.equal(undone.body.absence, null);
    });

    it("lets someone cover only a person who is marked away, into an empty cell", async () => {
      const early = await assign(pastWeek, date, templateId, otherStaff, { coversStaffId: staffId });
      assert.equal(early.status, 409, "alex is not away yet");
      await call("PATCH", cell(pastWeek, date), { token, body: { updatedAt: stamp, absence: { reason: "sick" } } });
      const covered = await assign(pastWeek, date, templateId, otherStaff, { coversStaffId: staffId });
      assert.equal(covered.status, 200, covered.text);
      assert.equal(covered.body.coversStaffId, staffId);
      const again = await assign(pastWeek, date, lateTemplate, otherStaff, { coversStaffId: staffId });
      assert.equal(again.status, 409, "a cover never replaces a shift already in the cell");
      const unlink = await call("PATCH", cell(pastWeek, date, otherStaff), { token, body: { updatedAt: covered.body.updatedAt, coversStaffId: null } });
      assert.equal(unlink.body.coversStaffId, null);
    });

    it("refuses to link a cover to someone who isn't away", async () => {
      const cover = await assign(pastWeek, date, templateId, otherStaff);
      const link = await call("PATCH", cell(pastWeek, date, otherStaff), { token, body: { updatedAt: cover.body.updatedAt, coversStaffId: staffId } });
      assert.equal(link.status, 409, link.text);
    });

    it("lets a stale PATCH lose when the shift was replaced in between", async () => {
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand") {
          const saved = dynamo.get(`STORE#${storeId}`, `ROSTER#${pastWeek}#SHIFT#${date}#${staffId}`)!;
          dynamo.put({ ...saved, updatedAt: "2099-01-01T00:00:00.000Z", templateName: "Replaced" });
        }
      });
      const reply = await call("PATCH", cell(pastWeek, date), { token, body: { updatedAt: stamp, extraHoursAgreed: true } });
      assert.equal(reply.status, 409);
      assert.equal(dynamo.get(`STORE#${storeId}`, `ROSTER#${pastWeek}#SHIFT#${date}#${staffId}`)!.extraHoursAgreed, undefined);
    });
  });

  describe("fill from the week before", () => {
    const nextWeek = () => addDaysTo(futureWeek, 7);
    const copyWeek = (from: unknown = "lastWeek") => call("POST", `${week(nextWeek())}/fill`, { token, body: { today: today(), from } });

    it("copies last week's shifts to the same weekdays, and says so in the history", async () => {
      await assign(futureWeek, addDaysTo(futureWeek, 1), lateTemplate);
      await assign(futureWeek, addDaysTo(futureWeek, 3));
      const shown = await call("GET", week(nextWeek()), { token });
      const nearby = shown.body.nearbyShifts.find((shift: { date: string }) => shift.date === addDaysTo(futureWeek, 1));
      assert.equal(nearby.templateId, lateTemplate);
      assert.equal(nearby.coversStaffId, null);
      const reply = await copyWeek();
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.body.added.map((shift: { date: string }) => shift.date).sort(), [addDaysTo(nextWeek(), 1), addDaysTo(nextWeek(), 3)]);
      const copied = dynamo.get(`STORE#${storeId}`, `ROSTER#${nextWeek()}#SHIFT#${addDaysTo(nextWeek(), 1)}#${staffId}`)!;
      assert.equal(copied.templateName, "Late");
      assert.ok(dynamo.all().some((item) => item.action === "roster.fill" && String(item.what).includes("from the week before")));
      const again = await copyWeek();
      assert.deepEqual([again.body.added.length, again.body.skipped.length], [0, 2], "nothing is replaced");
    });

    it("leaves a sick call and its cover behind", async () => {
      const date = addDaysTo(futureWeek, 2);
      await assign(futureWeek, date);
      const key = `ROSTER#${futureWeek}#SHIFT#${date}#${staffId}`;
      const saved = dynamo.get(`STORE#${storeId}`, key)!;
      dynamo.put({ ...saved, absence: { reason: "sick", paidLeave: true, note: "flu", markedAt: "2026-01-01T00:00:00.000Z", markedByEmail: "x@example.com" }, coversStaffId: undefined });
      const reply = await copyWeek();
      assert.equal(reply.body.added.length, 1, "the sick person's own shift comes along");
      const copied = dynamo.get(`STORE#${storeId}`, `ROSTER#${nextWeek()}#SHIFT#${addDaysTo(date, 7)}#${staffId}`)!;
      assert.equal(copied.absence, undefined);
      dynamo.put({ ...saved, coversStaffId: "01J00000000000000000000B0B" });
      dynamo.remove(`STORE#${storeId}`, String(copied.SK));
      const cover = await copyWeek();
      assert.deepEqual([cover.body.added.length, cover.body.skipped[0].reason], [0, "wasCover"]);
    });

    it("refuses a locked week, and works when the store's week starts on a Thursday", async () => {
      await assign(futureWeek, addDaysTo(futureWeek, 1));
      await assign(nextWeek(), nextWeek());
      dynamo.put({ ...header(nextWeek())!, status: "locked" });
      assert.equal((await copyWeek()).status, 409);
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!, weekStartDay: 4 });
      const thursday = addDaysTo(futureWeek, 17);
      await assign(thursday, addDaysTo(thursday, 5));
      const reply = await call("POST", `${week(addDaysTo(thursday, 7))}/fill`, { token, body: { today: today(), from: "lastWeek" } });
      assert.deepEqual(reply.body.added.map((shift: { date: string }) => shift.date), [addDaysTo(thursday, 12)]);
    });

    it("refuses a source it doesn't know", async () => {
      for (const from of ["nextWeek", 5, {}, "constructor"]) assert.equal((await copyWeek(from)).status, 400);
    });
  });

  describe("fill from standing shifts", () => {
    const fill = (weekStart: string, body: unknown = { today: today() }) => call("POST", `${week(weekStart)}/fill`, { token, body });
    beforeEach(() => {
      const record = dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!;
      dynamo.put({ ...record, standingShifts: { "1": templateId, "2": templateId, "3": null, "4": null, "5": null, "6": null, "7": null } });
    });

    it("adds each standing shift once and never replaces a filled cell", async () => {
      const monday = futureWeek;
      await assign(futureWeek, addDaysTo(monday, 1), lateTemplate);
      const reply = await fill(futureWeek);
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.added.length, 1);
      assert.equal(reply.body.added[0].date, monday);
      assert.ok(reply.body.skipped.some((skip: { reason: string }) => skip.reason === "filled"));
      const tuesday = dynamo.get(`STORE#${storeId}`, `ROSTER#${futureWeek}#SHIFT#${addDaysTo(monday, 1)}#${staffId}`)!;
      assert.equal(tuesday.templateName, "Late", "the manager's own shift stays");
      const second = await fill(futureWeek);
      assert.equal(second.body.added.length, 0);
    });

    it("skips past days, closed days and deleted templates", async () => {
      const hours = Object.fromEntries(
        ["1", "2", "3", "4", "5", "6", "7"].map((day) => [day, day === "1" ? null : { open: "08:00", close: "20:00", minStaff: 1 }]),
      );
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!, openingHours: hours });
      const closed = await fill(futureWeek);
      assert.deepEqual(closed.body.added.map((shift: { date: string }) => shift.date), [addDaysTo(futureWeek, 1)]);
      assert.ok(closed.body.skipped.some((skip: { reason: string }) => skip.reason === "closed"));
      dynamo.remove(`STORE#${storeId}`, `TEMPLATE#${templateId}`);
      const gone = await fill(addDaysTo(futureWeek, 7));
      assert.equal(gone.body.added.length, 0);
      const past = await fill(pastWeek);
      assert.equal(past.body.added.length, 0, "days before today are never filled");
    });

    it("refuses a locked week and a bad today", async () => {
      await assign(pastWeek, addDaysTo(pastWeek, 2));
      await call("POST", `${week(pastWeek)}/publish`, { token, body: { updatedAt: header(pastWeek)!.updatedAt } });
      await call("POST", `${week(pastWeek)}/lock`, { token, body: { today: today() } });
      assert.equal((await fill(pastWeek)).status, 409);
      for (const body of [{}, { today: "nope" }, { today: addDaysTo(today(), 5) }, { today: 5 }, null]) {
        assert.equal((await fill(futureWeek, body)).status, 400, JSON.stringify(body));
      }
      assert.equal((await call("POST", `${week(futureWeek)}/fill`, { token })).status, 400, "no body at all");
    });

    it("stops when the week is locked part way through", async () => {
      let locked = false;
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand" && !locked) {
          locked = true;
          dynamo.put({ ...(dynamo.get(`STORE#${storeId}`, `ROSTER#${futureWeek}`) ?? { PK: `STORE#${storeId}`, SK: `ROSTER#${futureWeek}` }), status: "locked" });
        }
      });
      const reply = await fill(futureWeek);
      assert.equal(reply.status, 409, reply.text);
    });

    it("keeps a shift put into a cell while the fill runs, and retries a clash", async () => {
      dynamo.failNext("TransactWriteCommand", transactionClash(2));
      const reply = await fill(futureWeek);
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.added.length, 2);
    });

    it("skips a person's rostered day off", async () => {
      const record = dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!;
      dynamo.put({ ...record, employmentType: "fullTime", dayOffPattern: { everyWeeks: 1, firstDate: futureWeek } });
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!, awardCode: "MA000119" });
      const reply = await fill(futureWeek);
      assert.equal(reply.status, 200, reply.text);
      assert.ok(reply.body.skipped.some((skip: { reason: string }) => skip.reason === "dayOff") || reply.body.added.length === 1);
    });
    const putRequest = (id: string, start: string, end: string, status: string, who = staffId) =>
      dynamo.put({
        PK: `STORE#${storeId}`, SK: `REQUEST#${start}#${id}`, GSI1PK: `REQ#${storeId}#${who}`, GSI1SK: `${start}#${id}`,
        orgId: org.orgId, storeId, requestId: id, staffId: who, kind: "annualLeave", startDate: start, endDate: end,
        note: null, status, daysGiven: 20, daysRequired: 14, shortNotice: false, createdAt: "x", createdByUserId: "u",
        createdByEmail: "e@example.com", createdByManager: false, updatedAt: "x",
      });
    const putAvailability = (id: string, from: string, status: string, days: Record<string, unknown>, who = staffId) =>
      dynamo.put({
        PK: `STORE#${storeId}`, SK: `AVAIL#${who}#${from}#${id}`, orgId: org.orgId, storeId, availabilityId: id, staffId: who,
        days, effectiveFrom: from, note: null, status, daysGiven: 20, daysRequired: 14, shortNotice: false, createdAt: "x",
        createdByUserId: "u", createdByEmail: "e@example.com", createdByManager: false, updatedAt: "x",
      });
    const reasons = (reply: { body: { skipped: Array<{ date: string; staffId: string; reason: string }> } }) =>
      reply.body.skipped.map((skip) => [skip.date, skip.staffId, skip.reason]);

    it("skips days of approved time off, including leave that started before the week, and a request still waiting", async () => {
      // Leave from ten days before the week to its Monday, approved
      putRequest("01ARZ3NDEKTSV4RRFFQ69G5FC1", addDaysTo(futureWeek, -10), futureWeek, "approved");
      // Tuesday asked for but not answered yet, and a rejected and a cancelled request on Tuesday
      putRequest("01ARZ3NDEKTSV4RRFFQ69G5FC2", addDaysTo(futureWeek, 1), addDaysTo(futureWeek, 1), "pending");
      putRequest("01ARZ3NDEKTSV4RRFFQ69G5FC3", addDaysTo(futureWeek, 1), addDaysTo(futureWeek, 1), "rejected");
      putRequest("01ARZ3NDEKTSV4RRFFQ69G5FC4", addDaysTo(futureWeek, 1), addDaysTo(futureWeek, 1), "cancelled");
      // Someone else's approved leave on Tuesday changes nothing for this person
      putRequest("01ARZ3NDEKTSV4RRFFQ69G5FC5", addDaysTo(futureWeek, 1), addDaysTo(futureWeek, 1), "approved", otherStaff);
      const reply = await fill(futureWeek);
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.body.added, []);
      assert.deepEqual(reasons(reply), [[futureWeek, staffId, "timeOff"], [addDaysTo(futureWeek, 1), staffId, "timeOffWaiting"]]);
      assert.equal(dynamo.get(`STORE#${storeId}`, `ROSTER#${futureWeek}#SHIFT#${futureWeek}#${staffId}`), undefined);
      // Once the waiting request is turned down, the day fills
      putRequest("01ARZ3NDEKTSV4RRFFQ69G5FC2", addDaysTo(futureWeek, 1), addDaysTo(futureWeek, 1), "rejected");
      const after = await fill(futureWeek);
      assert.deepEqual(after.body.added.map((shift: { date: string }) => shift.date), [addDaysTo(futureWeek, 1)]);
    });

    it("writes nothing, not even a week header, when every standing shift is on leave", async () => {
      putRequest("01ARZ3NDEKTSV4RRFFQ69G5FC6", futureWeek, addDaysTo(futureWeek, 6), "approved");
      const reply = await fill(futureWeek);
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.added.length, 0);
      assert.equal(reply.body.skipped.length, 2);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "ROSTER#").length, 0, "no empty header left behind");
    });

    it("skips a standing shift outside approved availability, using the pattern in force each day", async () => {
      const anyTime = { from: "00:00", to: "24:00" };
      const everyDay = { "1": anyTime, "2": anyTime, "3": anyTime, "4": anyTime, "5": anyTime, "6": anyTime, "7": anyTime };
      // In force before the week: any time. From the week's Tuesday: afternoons only on Tuesdays.
      putAvailability("01ARZ3NDEKTSV4RRFFQ69G5FD1", addDaysTo(futureWeek, -40), "approved", everyDay);
      putAvailability("01ARZ3NDEKTSV4RRFFQ69G5FD2", addDaysTo(futureWeek, 1), "approved", { ...everyDay, "2": { from: "13:00", to: "24:00" } });
      // A waiting change that rules out Mondays does not count yet, nor a rejected one
      putAvailability("01ARZ3NDEKTSV4RRFFQ69G5FD3", addDaysTo(futureWeek, -5), "pending", { ...everyDay, "1": null });
      putAvailability("01ARZ3NDEKTSV4RRFFQ69G5FD4", addDaysTo(futureWeek, -4), "rejected", { ...everyDay, "1": null });
      const reply = await fill(futureWeek);
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.body.added.map((shift: { date: string }) => shift.date), [futureWeek]);
      assert.deepEqual(reasons(reply), [[addDaysTo(futureWeek, 1), staffId, "outsideAvailability"]]);
    });

    it("skips leave on the last day of the week only, and checks an overnight Sunday shift into the next week's availability", async () => {
      const record = dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!;
      dynamo.put({ ...record, standingShifts: { "1": null, "2": null, "3": null, "4": null, "5": null, "6": templateId, "7": lateTemplate } });
      const other = dynamo.get(`STORE#${storeId}`, `STAFF#${otherStaff}`)!;
      dynamo.put({ ...other, standingShifts: { "1": null, "2": null, "3": null, "4": null, "5": null, "6": null, "7": lateTemplate } });
      const sunday = addDaysTo(futureWeek, 6);
      putRequest("01ARZ3NDEKTSV4RRFFQ69G5FC7", sunday, addDaysTo(sunday, 3), "approved");
      const anyTime = { from: "00:00", to: "24:00" };
      const everyDay = { "1": anyTime, "2": anyTime, "3": anyTime, "4": anyTime, "5": anyTime, "6": anyTime, "7": anyTime };
      // Bo can work any time, but from the Monday after the week not before 6am, so Sunday 6pm to 2am no longer fits
      putAvailability("01ARZ3NDEKTSV4RRFFQ69G5FD6", addDaysTo(futureWeek, -40), "approved", everyDay, otherStaff);
      putAvailability("01ARZ3NDEKTSV4RRFFQ69G5FD7", addDaysTo(futureWeek, 7), "approved", { ...everyDay, "1": { from: "06:00", to: "24:00" } }, otherStaff);
      const reply = await fill(futureWeek);
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.body.added.map((shift: { date: string; staffId: string }) => [shift.date, shift.staffId]), [[addDaysTo(futureWeek, 5), staffId]]);
      assert.deepEqual(
        reasons(reply).sort(),
        [[sunday, otherStaff, "outsideAvailability"], [sunday, staffId, "timeOff"]].sort(),
      );
      const weekView = await call("GET", week(futureWeek), { token });
      assert.ok(
        weekView.body.availability.some((item: { effectiveFrom: string }) => item.effectiveFrom === addDaysTo(futureWeek, 7)),
        "the week sends the pattern from the morning after, so the browser plan agrees",
      );
    });

    const everyWeekday = () => ({ "1": templateId, "2": templateId, "3": templateId, "4": templateId, "5": templateId, "6": templateId, "7": templateId });

    it("stops at a person's max weekly hours, counting shifts already on the roster, and says the hours", async () => {
      const record = dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!;
      dynamo.put({ ...record, maxWeeklyHours: 20, standingShifts: everyWeekday() });
      // 7.5 paid hours on Sunday already, so only Monday fits as well
      await assign(futureWeek, addDaysTo(futureWeek, 6));
      const reply = await fill(futureWeek);
      assert.deepEqual(reply.body.added.map((shift: { date: string }) => shift.date), [futureWeek]);
      const tuesday = reply.body.skipped.find((skip: { date: string }) => skip.date === addDaysTo(futureWeek, 1));
      assert.equal(tuesday.reason, "maxHours");
      assert.match(tuesday.detail, /22h 30m this week, over their 20h limit/);
    });

    it("never breaks a must fix roster rule, reading the weeks either side", async () => {
      const record = dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!;
      dynamo.put({ ...record, standingShifts: everyWeekday() });
      // Retail: worked Wednesday to Sunday the week before, so Monday is day 6 in a row and Tuesday would be day 7
      const weekBefore = addDaysTo(futureWeek, -7);
      for (const day of [2, 3, 4, 5, 6]) await assign(weekBefore, addDaysTo(weekBefore, day));
      const reply = await fill(futureWeek);
      const added = reply.body.added.map((shift: { date: string }) => shift.date).sort();
      assert.ok(added.includes(futureWeek) && !added.includes(addDaysTo(futureWeek, 1)), added.join());
      const tuesday = reply.body.skipped.find((skip: { date: string }) => skip.date === addDaysTo(futureWeek, 1));
      assert.equal(tuesday.reason, "rosterRule");
      assert.match(tuesday.detail, /day 7 in a row/);
    });

    it("leaves today alone, like Suggest cheapest roster", async () => {
      const record = dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!;
      dynamo.put({ ...record, standingShifts: everyWeekday() });
      const thisWeek = mondayOf(today());
      const reply = await fill(thisWeek);
      assert.equal(reply.status, 200, reply.text);
      assert.ok(reply.body.added.every((shift: { date: string }) => shift.date > today()));
      assert.equal(reply.body.skipped.find((skip: { date: string }) => skip.date === today()).reason, "today");
    });

    it("sends the browser everything the fill used, so its preview gives the same answer", async () => {
      const record = dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!;
      dynamo.put({ ...record, employmentType: "partTime", maxWeeklyHours: 40, standingShifts: { ...everyWeekday(), "7": lateTemplate } });
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${otherStaff}`)!, maxWeeklyHours: 10, standingShifts: everyWeekday() });
      await assign(addDaysTo(futureWeek, 7), addDaysTo(futureWeek, 7));
      await assign(addDaysTo(futureWeek, -7), addDaysTo(futureWeek, -1), lateTemplate);
      putRequest("01ARZ3NDEKTSV4RRFFQ69G5FE1", addDaysTo(futureWeek, 2), addDaysTo(futureWeek, 2), "pending");
      // Only the Monday after the week, which the Sunday night shift runs into
      putRequest("01ARZ3NDEKTSV4RRFFQ69G5FE2", addDaysTo(futureWeek, 7), addDaysTo(futureWeek, 7), "approved");
      const [weekView, staffView, templateView] = await Promise.all([
        call("GET", week(futureWeek), { token }),
        call("GET", `/stores/${storeId}/staff`, { token }),
        call("GET", `/stores/${storeId}/shift-templates`, { token }),
      ]);
      const list = (body: unknown, name: string) => (Array.isArray(body) ? body : (body as Record<string, unknown[]>)[name]!) as never[];
      const preview = planStandingFill({
        weekStart: futureWeek,
        today: today(),
        awardCode: "MA000004",
        openingHours: null,
        people: list(staffView.body, "staff"),
        templates: new Map(list(templateView.body, "templates").map((template: { templateId: string }) => [template.templateId, template as never])),
        shifts: [...weekView.body.shifts, ...weekView.body.nearbyShifts],
        timeOff: weekView.body.timeOff,
        availability: weekView.body.availability,
      });
      const reply = await fill(futureWeek);
      const key = (item: { date: string; staffId: string; reason?: string; detail?: string }) => `${item.date}|${item.staffId}|${item.reason ?? ""}|${item.detail ?? ""}`;
      assert.deepEqual(reply.body.added.map(key).sort(), preview.add.map(key).sort());
      assert.deepEqual(reply.body.skipped.map(key).sort(), preview.skipped.map(key).sort());
      const reasonsSeen = new Set(preview.skipped.map((skip) => skip.reason));
      for (const reason of ["timeOffWaiting", "timeOff", "maxHours"] as const) assert.ok(reasonsSeen.has(reason), reason);
    });

    it("fills as usual for someone with no availability on record", async () => {
      const anyTime = { from: "00:00", to: "24:00" };
      putAvailability("01ARZ3NDEKTSV4RRFFQ69G5FD5", addDaysTo(futureWeek, -40), "approved", {
        "1": null, "2": null, "3": anyTime, "4": anyTime, "5": anyTime, "6": anyTime, "7": anyTime,
      }, otherStaff);
      const reply = await fill(futureWeek);
      assert.equal(reply.body.added.length, 2);
      assert.deepEqual(reply.body.skipped, []);
    });
  });

  describe("publish, lock and unlock", () => {
    const publish = (weekStart: string, updatedAt: string | null) => call("POST", `${week(weekStart)}/publish`, { token, body: { updatedAt } });
    const lock = (weekStart: string, when = today()) => call("POST", `${week(weekStart)}/lock`, { token, body: { today: when } });

    it("publishes a week with the copy staff will see and writes one history record", async () => {
      await assign(pastWeek, addDaysTo(pastWeek, 2));
      const reply = await publish(pastWeek, header(pastWeek)!.updatedAt as string);
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.status, "published");
      assert.equal(reply.body.published.shifts.length, 1);
      assert.equal(header(pastWeek)!.status, "published");
      const history = dynamo.partition(`STORE#${storeId}`, `PUBLISH#${pastWeek}#`);
      assert.equal(history.length, 1);
      assert.equal(history[0]!.firstPublish, true);
      assert.equal(history[0]!.byEmail, org.owner.email);
    });

    it("publishes a week that has no shifts, with null, and refuses a stale or wrong stamp", async () => {
      const empty = await publish(futureWeek, null);
      assert.equal(empty.status, 200, empty.text);
      assert.equal((await publish(addDaysTo(futureWeek, 7), "2020-01-01T00:00:00.000Z")).status, 409, "a stamp for a week with no header");
      await assign(pastWeek, addDaysTo(pastWeek, 2));
      assert.equal((await publish(pastWeek, null)).status, 409);
      assert.equal((await publish(pastWeek, "2020-01-01T00:00:00.000Z")).status, 409);
      assert.equal(dynamo.partition(`STORE#${storeId}`, `PUBLISH#${pastWeek}#`).length, 0, "a refused publish leaves no record");
    });

    it("refuses odd bodies", async () => {
      for (const body of [{}, { updatedAt: 5 }, { updatedAt: "" }, { updatedAt: null, extra: 1 }, []]) {
        const reply = await call("POST", `${week(futureWeek)}/publish`, { token, body });
        assert.equal(reply.status, 400, JSON.stringify(body));
      }
    });

    it("refuses when a shift was added between the read and the write", async () => {
      await assign(pastWeek, addDaysTo(pastWeek, 2));
      const seen = header(pastWeek)!.updatedAt as string;
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand") dynamo.put({ ...header(pastWeek)!, updatedAt: "2099-01-01T00:00:00.000Z" });
      });
      const reply = await publish(pastWeek, seen);
      assert.equal(reply.status, 409, reply.text);
      assert.equal(dynamo.partition(`STORE#${storeId}`, `PUBLISH#${pastWeek}#`).length, 0);
      assert.equal(header(pastWeek)!.status, "draft");
    });

    it("records changes on a republish, including who was removed and added", async () => {
      const a = addDaysTo(pastWeek, 1);
      const b = addDaysTo(pastWeek, 2);
      await assign(pastWeek, a);
      await assign(pastWeek, b, templateId, otherStaff);
      await publish(pastWeek, header(pastWeek)!.updatedAt as string);
      await call("DELETE", cell(pastWeek, a), { token });
      await assign(pastWeek, b, lateTemplate, otherStaff);
      const second = await publish(pastWeek, header(pastWeek)!.updatedAt as string);
      assert.equal(second.status, 200, second.text);
      const history = await call("GET", `${week(pastWeek)}/history`, { token });
      assert.equal(history.body.entries.length, 2);
      assert.equal(history.body.entries[0].changeCount, 2);
      assert.equal(history.body.entries[1].firstPublish, true);
      assert.equal(history.body.entries[0].names[staffId], "Alex Alpha");
    });

    it("pages the history ten at a time, newest first", async () => {
      await assign(pastWeek, addDaysTo(pastWeek, 1));
      for (let count = 0; count < 12; count += 1) {
        const reply = await publish(pastWeek, header(pastWeek)!.updatedAt as string);
        assert.equal(reply.status, 200, reply.text);
        await new Promise((resolve) => setTimeout(resolve, 3));
      }
      const first = await call("GET", `${week(pastWeek)}/history`, { token });
      assert.equal(first.body.entries.length, 10);
      assert.ok(first.body.nextBefore);
      const second = await call("GET", `${week(pastWeek)}/history?before=${first.body.nextBefore}`, { token });
      assert.equal(second.body.entries.length, 2);
      assert.equal(second.body.nextBefore, null);
      const ats = [...first.body.entries, ...second.body.entries].map((entry: { at: string }) => entry.at);
      assert.deepEqual(ats, [...ats].sort().reverse());
      assert.equal(new Set(ats).size, 12);
    });

    it("refuses odd history queries", async () => {
      for (const query of ["before=yesterday", "before=2026-12-20", "limit=5", "before=2026-13-45T00:00:00.000Z"]) {
        assert.equal((await call("GET", `${week(pastWeek)}/history?${query}`, { token })).status, 400, query);
      }
      assert.equal((await call("GET", `${week(pastWeek)}/history?before=a&before=b`, { token })).status, 400);
    });

    it("keeps history of one week apart from another", async () => {
      await assign(pastWeek, addDaysTo(pastWeek, 1));
      await publish(pastWeek, header(pastWeek)!.updatedAt as string);
      const other = await call("GET", `${week(addDaysTo(pastWeek, 7))}/history`, { token });
      assert.deepEqual(other.body.entries, []);
    });

    it("locks only a published week that has ended and has no unpublished changes", async () => {
      assert.equal((await lock(pastWeek)).status, 409, "never started");
      await assign(pastWeek, addDaysTo(pastWeek, 2));
      assert.equal((await lock(pastWeek)).status, 409, "a draft");
      await publish(pastWeek, header(pastWeek)!.updatedAt as string);
      await assign(pastWeek, addDaysTo(pastWeek, 3));
      assert.equal((await lock(pastWeek)).status, 409, "an unpublished change");
      await publish(pastWeek, header(pastWeek)!.updatedAt as string);
      const locked = await lock(pastWeek);
      assert.equal(locked.status, 200, locked.text);
      assert.equal(locked.body.status, "locked");
      assert.equal(locked.body.lockedByEmail, org.owner.email);
      assert.equal((await lock(pastWeek)).status, 200, "locking twice is fine");
    });

    it("will not lock a week that has not ended yet", async () => {
      const thisWeek = mondayOf(today());
      await assign(thisWeek, today());
      await publish(thisWeek, header(thisWeek)!.updatedAt as string);
      const reply = await lock(thisWeek);
      assert.equal(reply.status, 409, reply.text);
      assert.equal(header(thisWeek)!.status, "published");
    });

    it("refuses lock bodies with a missing, bad or far off date", async () => {
      await assign(pastWeek, addDaysTo(pastWeek, 2));
      await publish(pastWeek, header(pastWeek)!.updatedAt as string);
      for (const body of [{}, { today: "x" }, { today: addDaysTo(today(), 9) }, { today: today(), other: 1 }, []]) {
        assert.equal((await call("POST", `${week(pastWeek)}/lock`, { token, body })).status, 400, JSON.stringify(body));
      }
    });

    it("lets only the owner unlock, puts it back to published, and refuses a week that isn't locked", async () => {
      await assign(pastWeek, addDaysTo(pastWeek, 2));
      await publish(pastWeek, header(pastWeek)!.updatedAt as string);
      await lock(pastWeek);
      const unlocked = await call("POST", `${week(pastWeek)}/unlock`, { token, body: {} });
      assert.equal(unlocked.status, 200, unlocked.text);
      assert.equal(unlocked.body.status, "published");
      assert.equal(unlocked.body.lockedAt, null);
      assert.equal("lockedAt" in header(pastWeek)!, false);
      assert.equal((await call("POST", `${week(pastWeek)}/unlock`, { token, body: {} })).status, 200, "unlocking a published week is fine");
      assert.equal((await call("POST", `${week(addDaysTo(pastWeek, 7))}/unlock`, { token, body: {} })).status, 409, "no header");
      await assign(addDaysTo(pastWeek, 7), addDaysTo(pastWeek, 8));
      assert.equal((await call("POST", `${week(addDaysTo(pastWeek, 7))}/unlock`, { token, body: {} })).status, 409, "a draft");
      assert.ok(dynamo.get(`STORE#${storeId}`, `ROSTER#${pastWeek}`), "the header survived");
    });

    it("allows edits again after an unlock, and the week stays published", async () => {
      const date = addDaysTo(pastWeek, 2);
      await assign(pastWeek, date);
      await publish(pastWeek, header(pastWeek)!.updatedAt as string);
      await lock(pastWeek);
      await call("POST", `${week(pastWeek)}/unlock`, { token, body: {} });
      const reply = await assign(pastWeek, date, lateTemplate);
      assert.equal(reply.status, 200, reply.text);
      assert.equal(header(pastWeek)!.status, "published");
    });

    it("keeps a lock from landing when the week changed during it", async () => {
      await assign(pastWeek, addDaysTo(pastWeek, 2));
      await publish(pastWeek, header(pastWeek)!.updatedAt as string);
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand") dynamo.put({ ...header(pastWeek)!, updatedAt: "2099-01-01T00:00:00.000Z" });
      });
      const reply = await lock(pastWeek);
      assert.equal(reply.status, 409, reply.text);
      assert.equal(header(pastWeek)!.status, "published");
    });
  });
});

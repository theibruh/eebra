import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addDaysTo,
  call,
  dynamo,
  mondayOf,
  resetWorld,
  seedManager,
  seedOrg,
  seedStaff,
  seedStaffLogin,
  seedStore,
  seedTemplate,
  startServer,
  stopServer,
  takeErrors,
  today,
  type Login,
  type Org,
} from "./harness.ts";

const TODAY = today();

describe("my roster", () => {
  let org: Org;
  let storeId: string;
  let staffId: string;
  let otherStaffId: string;
  let morning: string;
  let late: string;
  let overnight: string;
  let staff: Login;
  let otherStaff: Login;
  // Next week, so every day in it is still to come, and a week already over
  let nextWeek: string;
  let pastWeek: string;

  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    storeId = seedStore(org, { name: "Corner", awardCode: "MA000004", jurisdiction: "NSW" });
    staffId = seedStaff(org, storeId, { fullName: "Alex Alpha", employmentType: "partTime" });
    otherStaffId = seedStaff(org, storeId, { fullName: "Bo Beta" });
    morning = seedTemplate(org, storeId, { name: "Morning", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 });
    late = seedTemplate(org, storeId, { name: "Late", startTime: "12:00", endTime: "20:00", unpaidBreakMinutes: 30 });
    overnight = seedTemplate(org, storeId, { name: "Night", startTime: "22:00", endTime: "06:00", unpaidBreakMinutes: 0 });
    staff = seedStaffLogin(org, { storeId, staffId }, "alex");
    otherStaff = seedStaffLogin(org, { storeId, staffId: otherStaffId }, "bo");
    nextWeek = addDaysTo(mondayOf(TODAY), 7);
    pastWeek = addDaysTo(mondayOf(TODAY), -7);
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  const owner = () => org.owner.token;
  const weekPath = (weekStart: string, store = storeId) => `/stores/${store}/rosters/${weekStart}`;
  const assign = (weekStart: string, date: string, template: string, who = staffId, store = storeId) =>
    call("PUT", `${weekPath(weekStart, store)}/shifts/${date}/${who}`, { token: owner(), body: { templateId: template } });
  const publish = async (weekStart: string, store = storeId) => {
    const header = dynamo.get(`STORE#${store}`, `ROSTER#${weekStart}`);
    const reply = await call("POST", `${weekPath(weekStart, store)}/publish`, { token: owner(), body: { updatedAt: header?.updatedAt ?? null } });
    assert.equal(reply.status, 200, reply.text);
    return reply.body.published.at as string;
  };
  const mine = (who: Login = staff, day = TODAY) => call("GET", `/my/roster?today=${day}`, { token: who.token });
  const agree = (fields: Record<string, unknown>, who: Login = staff) =>
    call("POST", "/my/roster/agreements", { token: who.token, body: { storeId, weekStart: nextWeek, today: TODAY, ...fields } });

  // Publishes next week with a morning on day 2, then changes it to a late and publishes again
  async function publishedChange() {
    const date = addDaysTo(nextWeek, 1);
    await assign(nextWeek, date, morning);
    await assign(nextWeek, date, morning, otherStaffId);
    await publish(nextWeek);
    await assign(nextWeek, date, late);
    await assign(nextWeek, date, late, otherStaffId);
    const publishAt = await publish(nextWeek);
    return { date, publishAt };
  }

  describe("reading", () => {
    it("lists the store and no weeks while nothing is published", async () => {
      const reply = await mine();
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(reply.body.places.map((place: { storeName: string }) => place.storeName), ["Corner"]);
      assert.equal(reply.body.places[0].weekStarts.length, 9);
      assert.equal(reply.body.places[0].weekStarts[2], mondayOf(TODAY));
      assert.deepEqual(reply.body.weeks, []);
      assert.deepEqual(reply.body.changes, []);
    });

    it("never shows a draft, and after publishing shows only the published copy of their own shifts", async () => {
      const date = addDaysTo(nextWeek, 2);
      await assign(nextWeek, date, morning);
      await assign(nextWeek, date, morning, otherStaffId);
      assert.deepEqual((await mine()).body.weeks, [], "a draft week is not shown");

      await publish(nextWeek);
      const published = await mine();
      assert.equal(published.body.weeks.length, 1);
      const week = published.body.weeks[0];
      assert.equal(week.weekStart, nextWeek);
      assert.equal(week.status, "published");
      assert.deepEqual(week.shifts.map((shift: { date: string; startTime: string; paidMinutes: number }) => [shift.date, shift.startTime, shift.paidMinutes]), [
        [date, "09:00", 450],
      ]);
      assert.equal(JSON.stringify(published.body).includes(otherStaffId), false, "nothing about the other person");

      // The manager changes the draft but doesn't publish: staff still see the morning, and no change is listed
      await assign(nextWeek, date, late);
      await assign(nextWeek, addDaysTo(date, 1), morning);
      const afterDraft = await mine();
      assert.deepEqual(afterDraft.body.weeks[0].shifts.map((shift: { startTime: string }) => shift.startTime), ["09:00"]);
      assert.deepEqual(afterDraft.body.changes, []);
    });

    it("shows an overnight shift on the day it starts", async () => {
      await assign(nextWeek, nextWeek, overnight);
      await publish(nextWeek);
      const shift = (await mine()).body.weeks[0].shifts[0];
      assert.equal(shift.date, nextWeek);
      assert.equal(shift.crossesMidnight, true);
      assert.equal(shift.paidMinutes, 480);
    });

    it("marks a shift they called in sick for as away, with nothing about why, and only theirs", async () => {
      const [date, workDate] = [addDaysTo(nextWeek, 1), addDaysTo(nextWeek, 2)];
      await assign(nextWeek, date, morning);
      await assign(nextWeek, workDate, morning);
      await assign(nextWeek, date, morning, otherStaffId);
      await publish(nextWeek);
      const saved = dynamo.get(`STORE#${storeId}`, `ROSTER#${nextWeek}#SHIFT#${date}#${staffId}`)!;
      const reply = await call("PATCH", `${weekPath(nextWeek)}/shifts/${date}/${staffId}`, {
        token: owner(),
        body: { updatedAt: saved.updatedAt, absence: { reason: "sick", note: "Private illness", paidLeave: true } },
      });
      assert.equal(reply.status, 200, reply.text);
      const read = await mine();
      const days = Object.fromEntries(read.body.weeks[0].shifts.map((shift: { date: string; away?: boolean }) => [shift.date, shift.away]));
      assert.deepEqual(days, { [date]: true, [workDate]: undefined });
      assert.doesNotMatch(read.text, /Private illness|sick|paidLeave|recordedBy/);
      assert.equal((await mine(otherStaff)).body.weeks[0].shifts[0].away, undefined);
    });

    it("shows a locked week that has ended, inside the two weeks back", async () => {
      await assign(pastWeek, pastWeek, morning);
      await publish(pastWeek);
      const lock = await call("POST", `${weekPath(pastWeek)}/lock`, { token: owner(), body: { today: TODAY } });
      assert.equal(lock.status, 200, lock.text);
      const weeks = (await mine()).body.weeks;
      assert.deepEqual(weeks.map((week: { weekStart: string; status: string }) => [week.weekStart, week.status]), [[pastWeek, "locked"]]);
    });

    it("leaves out weeks outside two back and six ahead", async () => {
      const farAhead = addDaysTo(mondayOf(TODAY), 7 * 7);
      const farBack = addDaysTo(mondayOf(TODAY), -7 * 3);
      for (const weekStart of [farAhead, farBack]) {
        await assign(weekStart, weekStart, morning);
        await publish(weekStart);
      }
      assert.deepEqual((await mine()).body.weeks, []);
    });

    it("lists changes to their own shifts with before and after, newest first", async () => {
      const { date, publishAt } = await publishedChange();
      const reply = await mine();
      assert.equal(reply.body.changes.length, 1, "only Alex's change, not Bo's");
      const change = reply.body.changes[0];
      assert.equal(change.publishAt, publishAt);
      assert.equal(change.date, date);
      assert.equal(change.kind, "changed");
      assert.equal(change.before.startTime, "09:00");
      assert.equal(change.after.startTime, "12:00");
      assert.equal(change.current, true);
      assert.equal(change.agreedAt, null);
      assert.equal(change.cannotAgree, null);
      assert.equal((await mine(otherStaff)).body.changes.length, 1);
      // Nothing of the history record beyond the person's own change: no names, no publisher email
      assert.equal(reply.text.includes(org.owner.email), false);
      assert.equal(reply.text.includes("Bo Beta"), false);
    });

    it("marks an older change replaced once a later publish changes the same day again", async () => {
      const { date } = await publishedChange();
      await assign(nextWeek, date, overnight);
      await publish(nextWeek);
      const changes = (await mine()).body.changes;
      assert.deepEqual(changes.map((change: { current: boolean; cannotAgree: string | null }) => [change.current, change.cannotAgree]), [
        [true, null],
        [false, "replaced"],
      ]);
    });

    it("reads every publish, not just the newest ten", async () => {
      const date = addDaysTo(nextWeek, 3);
      await assign(nextWeek, date, morning);
      await publish(nextWeek);
      for (let round = 0; round < 11; round++) {
        await assign(nextWeek, date, round % 2 === 0 ? late : morning);
        await publish(nextWeek);
      }
      const changes = (await mine()).body.changes;
      assert.equal(changes.length, 11);
      assert.equal(changes.filter((change: { current: boolean }) => change.current).length, 1);
      assert.equal(changes[0].current, true);
    });

    it("covers every store a person works at, each with its own week start day", async () => {
      const second = seedStore(org, { name: "Station", weekStartDay: 3 });
      const secondStaff = seedStaff(org, second, { fullName: "Alex Alpha" });
      const user = dynamo.get(`ORG#${org.orgId}`, `USER#${staff.userId}`)!;
      dynamo.put({ ...user, staffLinks: [...(user.staffLinks as object[]), { storeId: second, staffId: secondStaff }] });
      dynamo.put({ ...dynamo.get(`STORE#${second}`, `STAFF#${secondStaff}`)!, userId: staff.userId });
      const secondTemplate = seedTemplate(org, second);
      const places = (await mine()).body.places;
      const station = places.find((place: { storeId: string }) => place.storeId === second);
      assert.equal(station.weekStartDay, 3);
      const wednesdayWeek = station.weekStarts[3] as string;
      await assign(wednesdayWeek, wednesdayWeek, secondTemplate, secondStaff, second);
      await publish(wednesdayWeek, second);
      await assign(nextWeek, nextWeek, morning);
      await publish(nextWeek);
      const weeks = (await mine()).body.weeks;
      assert.deepEqual(weeks.map((week: { storeId: string }) => week.storeId).sort(), [second, storeId].sort());
    });

    it("shows nothing for a store once access is removed or the person was deleted", async () => {
      await assign(nextWeek, nextWeek, morning);
      await publish(nextWeek);
      // The Staff list entry now points at a different login
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, userId: otherStaff.userId });
      const reply = await mine();
      assert.deepEqual(reply.body.places, []);
      assert.deepEqual(reply.body.weeks, []);
      dynamo.remove(`STORE#${storeId}`, `STAFF#${staffId}`);
      assert.deepEqual((await mine()).body.places, []);
    });

    it("gives an owner or manager who is on a Staff list their own shifts too", async () => {
      const manager = seedManager(org, [storeId]);
      const managerStaff = seedStaff(org, storeId, { fullName: "Mia Manager" });
      const user = dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!;
      dynamo.put({ ...user, staffLinks: [{ storeId, staffId: managerStaff }] });
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${managerStaff}`)!, userId: manager.userId });
      await assign(nextWeek, nextWeek, morning, managerStaff);
      await publish(nextWeek);
      const reply = await mine(manager);
      assert.equal(reply.body.weeks[0].shifts.length, 1);
      // An owner on no Staff list gets an empty page, not an error
      const ownerReply = await call("GET", `/my/roster?today=${TODAY}`, { token: owner() });
      assert.equal(ownerReply.status, 200);
      assert.deepEqual(ownerReply.body.places, []);
    });

    it("refuses a bad or missing today and unknown fields", async () => {
      assert.equal((await call("GET", "/my/roster", { token: staff.token })).status, 400);
      assert.equal((await mine(staff, "2020-01-01")).status, 400);
      assert.equal((await mine(staff, "tomorrow")).status, 400);
      assert.equal((await call("GET", `/my/roster?today=${TODAY}&storeId=${storeId}`, { token: staff.token })).status, 400);
    });
  });

  describe("agreeing to a change", () => {
    it("saves one agreement with a copy of the change, and a second tap gives back the first", async () => {
      const { date, publishAt } = await publishedChange();
      const first = await agree({ publishAt, date });
      assert.equal(first.status, 201, first.text);
      assert.equal(first.body.date, date);
      const saved = dynamo.partition(`STORE#${storeId}`, "AGREE#");
      assert.equal(saved.length, 1);
      assert.equal(saved[0]!.userId, staff.userId);
      assert.equal(saved[0]!.staffId, staffId);
      assert.equal(saved[0]!.orgId, org.orgId);
      assert.equal((saved[0]!.change as { after: { startTime: string } }).after.startTime, "12:00");

      const again = await agree({ publishAt, date });
      assert.equal(again.status, 200);
      assert.equal(again.body.agreedAt, first.body.agreedAt);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "AGREE#").length, 1);

      const listed = (await mine()).body.changes[0];
      assert.equal(listed.agreedAt, first.body.agreedAt);
      assert.equal(listed.cannotAgree, null);
    });

    it("shows managers who agreed in the publish history", async () => {
      const { date, publishAt } = await publishedChange();
      await agree({ publishAt, date });
      const history = await call("GET", `${weekPath(nextWeek)}/history`, { token: owner() });
      assert.equal(history.status, 200);
      const entry = history.body.entries[0];
      assert.equal(entry.at, publishAt);
      assert.deepEqual(Object.keys(entry.agreements), [`${date}|${staffId}`]);
      assert.deepEqual(history.body.entries[1].agreements, {});
    });

    it("refuses another person's change, a change that doesn't exist and a store they're not on", async () => {
      const { date, publishAt } = await publishedChange();
      // Bo has a change that day too; Alex can only ever agree as Alex
      const asBo = await agree({ publishAt, date }, otherStaff);
      assert.equal(asBo.status, 201, "Bo agrees to Bo's own change");
      const saved = dynamo.partition(`STORE#${storeId}`, "AGREE#");
      assert.ok(saved.every((record) => record.staffId === otherStaffId));

      assert.equal((await agree({ publishAt, date: addDaysTo(date, 1) })).status, 404, "no change that day");
      assert.equal((await agree({ publishAt: "2020-01-01T00:00:00.000Z", date })).status, 404, "no such publish");
      const otherStore = seedStore(org);
      assert.equal((await agree({ storeId: otherStore, publishAt, date })).status, 404);

      // Someone from another business trying the same change
      const stranger = seedOrg("b");
      const strangerReply = await call("POST", "/my/roster/agreements", {
        token: stranger.owner.token,
        body: { storeId, weekStart: nextWeek, publishAt, date, today: TODAY },
      });
      assert.equal(strangerReply.status, 404);
      // A manager of the store who is not on its Staff list can't agree for anyone
      const manager = seedManager(org, [storeId]);
      assert.equal((await agree({ publishAt, date }, manager)).status, 404);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "AGREE#").length, 1);
    });

    it("refuses a change that was replaced, and a day already past", async () => {
      const { date, publishAt } = await publishedChange();
      await assign(nextWeek, date, overnight);
      await publish(nextWeek);
      const replaced = await agree({ publishAt, date });
      assert.equal(replaced.status, 409);

      await assign(pastWeek, pastWeek, morning);
      await publish(pastWeek);
      await assign(pastWeek, pastWeek, late);
      const pastAt = await publish(pastWeek);
      const past = await agree({ weekStart: pastWeek, publishAt: pastAt, date: pastWeek });
      assert.equal(past.status, 409);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "AGREE#").length, 0);
      const listedPast = (await mine()).body.changes.find((change: { weekStart: string }) => change.weekStart === pastWeek);
      assert.equal(listedPast.cannotAgree, "dayPassed");
    });

    it("still lets them agree to a change the manager has since edited in the draft but not published", async () => {
      const { date, publishAt } = await publishedChange();
      await assign(nextWeek, date, overnight);
      assert.equal((await agree({ publishAt, date })).status, 201);
    });

    it("refuses bad input", async () => {
      const { date, publishAt } = await publishedChange();
      assert.equal((await agree({ publishAt, date: addDaysTo(nextWeek, 8) })).status, 400, "a day outside the week");
      assert.equal((await agree({ publishAt: "yesterday", date })).status, 400);
      assert.equal((await agree({ publishAt, date, staffId })).status, 400, "the person never comes from the body");
      assert.equal((await agree({ publishAt, date, today: "2020-01-01" })).status, 400);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "AGREE#").length, 0);
    });
  });

  it("marks a published shift on their approved day off as away", async () => {
    const date = addDaysTo(nextWeek, 1);
    await assign(nextWeek, date, morning);
    await assign(nextWeek, addDaysTo(date, 1), morning);
    await publish(nextWeek);
    const leave = await call("POST", `/stores/${storeId}/requests`, { token: owner(), body: { staffId, kind: "annualLeave", startDate: date, endDate: date, today: TODAY, reason: "Family" } });
    assert.equal(leave.status, 201, leave.text);
    const read = await mine();
    const shifts = read.body.weeks[0].shifts.map((shift: { date: string; away?: boolean; dayOff?: boolean }) => [shift.date, shift.away, shift.dayOff]);
    assert.deepEqual(shifts, [[date, true, true], [addDaysTo(date, 1), undefined, undefined]]);
    assert.doesNotMatch(read.text, /annualLeave|Family/);
  });

  it("asks for no agreement to a shift taken off for their own approved leave", async () => {
    const date = addDaysTo(nextWeek, 1);
    await assign(nextWeek, date, morning);
    await assign(nextWeek, addDaysTo(date, 1), morning);
    await publish(nextWeek);
    for (const day of [date, addDaysTo(date, 1)]) assert.equal((await call("DELETE", `${weekPath(nextWeek)}/shifts/${day}/${staffId}`, { token: owner() })).status, 204);
    const publishAt = await publish(nextWeek);
    assert.deepEqual((await mine()).body.changes.map((change: { cannotAgree: string | null }) => change.cannotAgree), [null, null]);
    const leave = await call("POST", `/stores/${storeId}/requests`, { token: owner(), body: { staffId, kind: "annualLeave", startDate: date, endDate: date, today: TODAY, reason: "Family" } });
    assert.equal(leave.status, 201, leave.text);
    const changes = (await mine()).body.changes.map((change: { date: string; cannotAgree: string | null }) => [change.date, change.cannotAgree]).sort();
    assert.deepEqual(changes, [[date, "ownLeave"], [addDaysTo(date, 1), null]]);
    const refused = await agree({ publishAt, date });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /day off/);
    assert.equal((await agree({ publishAt, date: addDaysTo(date, 1) })).status, 201);
  });
});

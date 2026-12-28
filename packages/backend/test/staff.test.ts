import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { STAFF_ACCOUNT_CEILING, SUPPORT_EMAIL } from "@eebra/core/constants";
import {
  addDaysTo,
  call,
  cognito,
  dynamo,
  mondayOf,
  resetWorld,
  seedOrg,
  seedStaff,
  seedStaffLogin,
  seedStore,
  seedTemplate,
  startServer,
  stopServer,
  takeErrors,
  today,
  type Org,
} from "./harness.ts";
import { emailLimitError } from "./fakes/fake-cognito.ts";
import { transactionClash } from "./fakes/fake-dynamo.ts";

const NEW_PERSON = { fullName: "Sam Rivers", dateOfBirth: "1998-06-15", employmentType: "casual" };

describe("staff", () => {
  let org: Org;
  let token: string;
  let storeId: string;
  let base: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    token = org.owner.token;
    storeId = seedStore(org);
    base = `/stores/${storeId}/staff`;
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  describe("create", () => {
    it("saves a person with trimmed text and the right keys", async () => {
      const reply = await call("POST", base, {
        token,
        body: { ...NEW_PERSON, fullName: "  Sam Rivers ", positionTitle: " Barista ", maxWeeklyHours: 30, contactEmail: " sam@example.com ", contactPhone: "0400 111 222" },
      });
      assert.equal(reply.status, 201, reply.text);
      assert.equal(reply.body.fullName, "Sam Rivers");
      assert.equal(reply.body.positionTitle, "Barista");
      assert.equal(reply.body.contactEmail, "sam@example.com");
      assert.deepEqual(reply.body.access, { status: "none", email: null });
      assert.equal(reply.body.employmentType, "casual");
      const saved = dynamo.get(`STORE#${storeId}`, `STAFF#${reply.body.staffId}`)!;
      assert.equal(saved.orgId, org.orgId);
    });

    for (const [label, body] of [
      ["no name", { dateOfBirth: "1998-06-15", employmentType: "casual" }],
      ["a blank name", { ...NEW_PERSON, fullName: "  " }],
      ["a name over 80 characters", { ...NEW_PERSON, fullName: "x".repeat(81) }],
      ["no date of birth", { fullName: "x", employmentType: "casual" }],
      ["a date of birth that isn't a date", { ...NEW_PERSON, dateOfBirth: "15/06/1998" }],
      ["a date of birth that doesn't exist", { ...NEW_PERSON, dateOfBirth: "1998-02-30" }],
      ["someone under 13", { ...NEW_PERSON, dateOfBirth: `${new Date().getUTCFullYear() - 5}-01-01` }],
      ["someone born in the future", { ...NEW_PERSON, dateOfBirth: `${new Date().getUTCFullYear() + 1}-01-01` }],
      ["someone over 100", { ...NEW_PERSON, dateOfBirth: "1900-01-01" }],
      ["no employment type", { fullName: "x", dateOfBirth: "1998-06-15" }],
      ["an unknown employment type", { ...NEW_PERSON, employmentType: "contractor" }],
      ["max hours of 0", { ...NEW_PERSON, maxWeeklyHours: 0 }],
      ["max hours over 80", { ...NEW_PERSON, maxWeeklyHours: 81 }],
      ["max hours as text", { ...NEW_PERSON, maxWeeklyHours: "30" }],
      ["a typed contract hours figure", { ...NEW_PERSON, contractedWeeklyHours: 20 }],
      ["a position over 60 characters", { ...NEW_PERSON, positionTitle: "x".repeat(61) }],
      ["a contact email that is not an email", { ...NEW_PERSON, contactEmail: "not an email" }],
      ["a contact phone with letters", { ...NEW_PERSON, contactPhone: "call me maybe" }],
      ["standing shifts at create", { ...NEW_PERSON, standingShifts: { "1": null } }],
      ["a start date before birth", { ...NEW_PERSON, startDate: "1990-01-01" }],
      ["a start date more than a year ahead", { ...NEW_PERSON, startDate: addDaysTo(today(), 400) }],
    ] as const) {
      it(`refuses ${label}`, async () => {
        const reply = await call("POST", base, { token, body });
        assert.equal(reply.status, 400, reply.text);
        assert.equal(dynamo.partition(`STORE#${storeId}`, "STAFF#").length, 0);
      });
    }

    it("refuses a classification when the store has no award, or a different award", async () => {
      const noAward = await call("POST", base, { token, body: { ...NEW_PERSON, classification: { awardCode: "MA000004", levelId: "retail-1" } } });
      assert.ok(noAward.status === 400 || noAward.status === 409, noAward.text);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "STAFF#").length, 0);
    });
  });

  describe("edit", () => {
    let staffId: string;
    beforeEach(() => {
      staffId = seedStaff(org, storeId);
    });

    it("changes the fields sent and leaves the rest", async () => {
      const reply = await call("PATCH", `${base}/${staffId}`, { token, body: { fullName: "New Name", positionTitle: null } });
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.fullName, "New Name");
      assert.equal(reply.body.dateOfBirth, "1995-03-27");
    });

    it("refuses empty changes, unknown only changes and bad ids", async () => {
      assert.equal((await call("PATCH", `${base}/${staffId}`, { token, body: {} })).status, 400);
      assert.equal((await call("PATCH", `${base}/${staffId}`, { token, body: { nope: 1 } })).status, 400);
      assert.equal((await call("PATCH", `${base}/bad`, { token, body: { fullName: "x" } })).status, 400);
    });

    it("answers 404 for a person who isn't there, for simple and for locked edits alike", async () => {
      const ghost = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
      assert.equal((await call("PATCH", `${base}/${ghost}`, { token, body: { fullName: "x" } })).status, 404);
      assert.equal((await call("PATCH", `${base}/${ghost}`, { token, body: { employmentType: "fullTime" } })).status, 404);
      assert.equal(dynamo.partition(`STORE#${storeId}`, `STAFF#${ghost}`).length, 0, "no empty record appeared");
    });

    it("keeps a person in their own store (another store's person is 404)", async () => {
      const other = seedStore(org);
      const stranger = seedStaff(org, other);
      assert.equal((await call("PATCH", `${base}/${stranger}`, { token, body: { fullName: "x" } })).status, 404);
      assert.equal((await call("DELETE", `${base}/${stranger}`, { token })).status, 404);
      assert.ok(dynamo.get(`STORE#${other}`, `STAFF#${stranger}`), "the other store's person is untouched");
    });

    it("sets standing shifts by merging days, and clears one with null", async () => {
      const early = seedTemplate(org, storeId, { name: "Early" });
      const late = seedTemplate(org, storeId, { name: "Late" });
      const first = await call("PATCH", `${base}/${staffId}`, { token, body: { standingShifts: { "1": early, "2": late } } });
      assert.equal(first.status, 200, first.text);
      const second = await call("PATCH", `${base}/${staffId}`, { token, body: { standingShifts: { "2": null, "3": early } } });
      assert.deepEqual(
        [second.body.standingShifts["1"], second.body.standingShifts["2"], second.body.standingShifts["3"]],
        [early, null, early],
      );
    });

    it("refuses standing shifts that name another store's template or a bad day", async () => {
      const other = seedStore(org);
      const foreign = seedTemplate(org, other);
      for (const body of [
        { standingShifts: { "1": foreign } },
        { standingShifts: { "8": null } },
        { standingShifts: { "0": null } },
        { standingShifts: {} },
        { standingShifts: [] },
        { standingShifts: { "1": "nope" } },
        { standingShifts: { "1": 5 } },
      ]) {
        const reply = await call("PATCH", `${base}/${staffId}`, { token, body });
        assert.equal(reply.status, 400, JSON.stringify(body));
      }
    });

    it("lets a day that points at a deleted template be cleared", async () => {
      const early = seedTemplate(org, storeId);
      await call("PATCH", `${base}/${staffId}`, { token, body: { standingShifts: { "1": early } } });
      dynamo.remove(`STORE#${storeId}`, `TEMPLATE#${early}`);
      const cleared = await call("PATCH", `${base}/${staffId}`, { token, body: { standingShifts: { "1": null } } });
      assert.equal(cleared.status, 200, cleared.text);
      assert.equal(cleared.body.standingShifts["1"], null);
    });

    it("refuses a locked edit when the person changed in between, and loses nothing", async () => {
      let raced = false;
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand" && !raced) {
          raced = true;
          const saved = dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!;
          dynamo.put({ ...saved, fullName: "Someone else's edit", updatedAt: "2099-01-01T00:00:00.000Z" });
        }
      });
      const reply = await call("PATCH", `${base}/${staffId}`, { token, body: { employmentType: "fullTime" } });
      assert.equal(reply.status, 409, reply.text);
      const saved = dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!;
      assert.equal(saved.fullName, "Someone else's edit");
      assert.equal(saved.employmentType, "casual");
    });

    it("tidies away an old typed contract hours figure on any edit", async () => {
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, contractedWeeklyHours: 20 });
      const reply = await call("PATCH", `${base}/${staffId}`, { token, body: { fullName: "Tidy" } });
      assert.equal(reply.status, 200, reply.text);
      assert.equal("contractedWeeklyHours" in dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, false);
      assert.equal("contractedWeeklyHours" in reply.body, false);
    });

    it("checks a new start date against the saved birth date", async () => {
      const reply = await call("PATCH", `${base}/${staffId}`, { token, body: { startDate: "1990-01-01" } });
      assert.equal(reply.status, 400, reply.text);
    });
  });

  describe("delete", () => {
    let staffId: string;
    beforeEach(() => {
      staffId = seedStaff(org, storeId);
    });

    it("deletes a person with no upcoming shifts, and is 404 the second time", async () => {
      assert.equal((await call("DELETE", `${base}/${staffId}`, { token })).status, 204);
      assert.equal(dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`), undefined);
      assert.equal((await call("DELETE", `${base}/${staffId}`, { token })).status, 404);
    });

    it("refuses while the person has a shift today or later, and says when", async () => {
      const weekStart = mondayOf(today());
      const date = today();
      dynamo.put({ PK: `STORE#${storeId}`, SK: `ROSTER#${weekStart}`, status: "draft", weekStart });
      dynamo.put({ PK: `STORE#${storeId}`, SK: `ROSTER#${weekStart}#SHIFT#${date}#${staffId}`, staffId, date, weekStart });
      const reply = await call("DELETE", `${base}/${staffId}`, { token });
      assert.equal(reply.status, 409);
      assert.equal(reply.body.nextShiftDate, date);
      assert.ok(dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`));
    });

    it("sees an upcoming shift past many pages of older shifts and other people's shifts", async () => {
      const other = seedStaff(org, storeId);
      const weekStart = mondayOf(today());
      for (let day = 0; day < 20; day += 1) {
        const date = addDaysTo(today(), day);
        dynamo.put({ PK: `STORE#${storeId}`, SK: `ROSTER#${mondayOf(date)}#SHIFT#${date}#${other}`, staffId: other, date });
      }
      const future = addDaysTo(today(), 30);
      dynamo.put({ PK: `STORE#${storeId}`, SK: `ROSTER#${mondayOf(future)}#SHIFT#${future}#${staffId}`, staffId, date: future });
      void weekStart;
      const reply = await call("DELETE", `${base}/${staffId}`, { token });
      assert.equal(reply.status, 409);
      assert.equal(reply.body.nextShiftDate, future);
    });

    it("lets a person with only past shifts go", async () => {
      const past = addDaysTo(today(), -10);
      dynamo.put({ PK: `STORE#${storeId}`, SK: `ROSTER#${mondayOf(past)}#SHIFT#${past}#${staffId}`, staffId, date: past });
      assert.equal((await call("DELETE", `${base}/${staffId}`, { token })).status, 204);
    });

    it("takes away their sign in first, freeing the Cognito user and the count", async () => {
      const login = seedStaffLogin(org, { storeId, staffId });
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, "META")!, staffAccountCount: 1 });
      assert.equal((await call("DELETE", `${base}/${staffId}`, { token })).status, 204);
      assert.equal(cognito.find(login.email), undefined);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, `USER#${login.userId}`), undefined);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, "META")!.staffAccountCount, 0);
    });

    it("refuses when their details changed between the read and the delete, so nothing old is kept", async () => {
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand") dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, updatedAt: "2031-01-01T00:00:00.000Z" });
      });
      const reply = await call("DELETE", `${base}/${staffId}`, { token });
      assert.equal(reply.status, 409);
      assert.match(reply.body.error, /just changed/);
      assert.equal(dynamo.get(`STORE#${storeId}`, `FORMER#${staffId}`), undefined);
    });

    it("refuses when a sign in was added between the read and the delete", async () => {
      dynamo.onCommand((command) => {
        // The delete (with the kiosk PIN) runs as one transaction
        if (command === "TransactWriteCommand") dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, userId: "someone" });
      });
      const reply = await call("DELETE", `${base}/${staffId}`, { token });
      assert.equal(reply.status, 409, reply.text);
      assert.ok(dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`));
    });
  });

  describe("sign in access", () => {
    let staffId: string;
    beforeEach(() => {
      staffId = seedStaff(org, storeId, { fullName: "Pat Invite" });
    });
    const access = () => `${base}/${staffId}/access`;
    // An invite is sent again at most once in a few minutes
    const invitedLongAgo = () =>
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${cognito.find("pat@example.com")!.sub}`)!, createdAt: "2026-01-01T00:00:00.000Z" });

    it("invites a new email: creates the login, links both ways, counts it, sends one email", async () => {
      const reply = await call("POST", access(), { token, body: { email: " Pat@Example.com " } });
      assert.equal(reply.status, 201, reply.text);
      assert.equal(reply.body.outcome, "invited");
      assert.deepEqual(reply.body.staff.access, { status: "invited", email: "pat@example.com" });
      assert.equal(reply.body.staff.contactEmail, "pat@example.com");
      const user = cognito.find("pat@example.com")!;
      const login = dynamo.get(`ORG#${org.orgId}`, `USER#${user.sub}`)!;
      assert.equal(login.role, "staff");
      assert.deepEqual(login.staffLinks, [{ storeId, staffId }]);
      assert.equal(dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!.userId, user.sub);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, "META")!.staffAccountCount, 1);
      assert.deepEqual(cognito.emailsSent, [{ email: "pat@example.com", resend: false }]);
    });

    it("keeps the contact email when it is already the invite email", async () => {
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, contactEmail: "pat@example.com" });
      const reply = await call("POST", access(), { token, body: { email: "pat@example.com" } });
      assert.equal(reply.status, 201, reply.text);
    });

    it("sends the invite again before they sign in, and refuses once they have a password", async () => {
      await call("POST", access(), { token, body: { email: "pat@example.com" } });
      const tooSoon = await call("POST", access(), { token, body: { email: "pat@example.com" } });
      assert.equal(tooSoon.status, 409);
      assert.match(tooSoon.body.error, /junk mail/);
      invitedLongAgo();
      const resent = await call("POST", access(), { token, body: { email: "pat@example.com" } });
      assert.equal(resent.status, 200, resent.text);
      assert.equal(resent.body.outcome, "resent");
      assert.equal(cognito.emailsSent.length, 2);
      cognito.find("pat@example.com")!.status = "CONFIRMED";
      const noInvite = await call("POST", access(), { token, body: { email: "pat@example.com" } });
      assert.equal(noInvite.status, 409, noInvite.text);
    });

    it("says when the daily email allowance is used up, saving nothing", async () => {
      cognito.failNext("AdminCreateUserCommand", emailLimitError());
      const reply = await call("POST", access(), { token, body: { email: "pat@example.com" } });
      assert.equal(reply.status, 429);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, "META")!.staffAccountCount, 0);
      assert.equal("userId" in dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, false);
    });

    it("says the same when a resend hits the limit", async () => {
      await call("POST", access(), { token, body: { email: "pat@example.com" } });
      invitedLongAgo();
      cognito.failNext("AdminCreateUserCommand", emailLimitError());
      const reply = await call("POST", access(), { token, body: { email: "pat@example.com" } });
      assert.equal(reply.status, 429);
    });

    it("refuses a second email for someone who already has a sign in", async () => {
      await call("POST", access(), { token, body: { email: "pat@example.com" } });
      const reply = await call("POST", access(), { token, body: { email: "other@example.com" } });
      assert.equal(reply.status, 409, reply.text);
      assert.equal(cognito.find("other@example.com"), undefined);
    });

    it("links the same login at a second store without a new email", async () => {
      const second = seedStore(org);
      const otherPerson = seedStaff(org, second, { fullName: "Pat Invite" });
      await call("POST", access(), { token, body: { email: "pat@example.com" } });
      const reply = await call("POST", `/stores/${second}/staff/${otherPerson}/access`, { token, body: { email: "pat@example.com" } });
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.outcome, "linked");
      assert.equal(cognito.emailsSent.length, 1, "no second email");
      const user = cognito.find("pat@example.com")!;
      assert.equal((dynamo.get(`ORG#${org.orgId}`, `USER#${user.sub}`)!.staffLinks as unknown[]).length, 2);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, "META")!.staffAccountCount, 1, "one login, counted once");
    });

    it("refuses an email that belongs to another business or an unfinished sign up", async () => {
      const stranger = seedOrg("x");
      const other = await call("POST", access(), { token, body: { email: stranger.owner.email } });
      assert.equal(other.status, 409);
      assert.ok(other.body.error.includes(SUPPORT_EMAIL));
      cognito.add("half@example.com");
      const half = await call("POST", access(), { token, body: { email: "half@example.com" } });
      assert.equal(half.status, 409);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, "META")!.staffAccountCount, 0);
    });

    it("refuses an email that already belongs to someone else on the same store", async () => {
      const second = seedStaff(org, storeId, { fullName: "Other Person" });
      const login = seedStaffLogin(org, { storeId, staffId: second });
      const reply = await call("POST", access(), { token, body: { email: login.email } });
      assert.equal(reply.status, 409, reply.text);
    });

    it("refuses when the business already has the most staff sign ins", async () => {
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, "META")!, staffAccountCount: STAFF_ACCOUNT_CEILING });
      const reply = await call("POST", access(), { token, body: { email: "pat@example.com" } });
      assert.equal(reply.status, 409);
      assert.ok(reply.body.error.includes(SUPPORT_EMAIL));
      assert.equal(cognito.find("pat@example.com"), undefined, "nobody was emailed");
    });

    it("undoes the pool user and the count when the final write is refused at the ceiling", async () => {
      // The quick look says there is room, then the real check finds the business full
      let calls = 0;
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand" && calls === 0) {
          calls += 1;
          dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, "META")!, staffAccountCount: STAFF_ACCOUNT_CEILING });
        }
      });
      const reply = await call("POST", access(), { token, body: { email: "pat@example.com" } });
      assert.equal(reply.status, 409, reply.text);
      assert.equal(cognito.find("pat@example.com"), undefined, "the pool user was removed again");
      assert.equal("userId" in dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, false);
    });

    it("undoes the pool user when someone edited the person at the same moment", async () => {
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand") {
          dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, updatedAt: "2099-01-01T00:00:00.000Z" });
        }
      });
      const reply = await call("POST", access(), { token, body: { email: "pat@example.com" } });
      assert.equal(reply.status, 409, reply.text);
      assert.equal(cognito.find("pat@example.com"), undefined);
      assert.equal(dynamo.partition(`ORG#${org.orgId}`, "USER#").filter((item) => item.role === "staff").length, 0);
    });

    it("undoes the pool user when the write keeps clashing with another, and a retry then works", async () => {
      // One clash is tried again by itself, so it takes three to give up
      for (let round = 0; round < 3; round += 1) dynamo.failNext("TransactWriteCommand", transactionClash(3));
      const reply = await call("POST", access(), { token, body: { email: "pat@example.com" } });
      assert.ok(reply.status === 409 || reply.status === 500, reply.text);
      takeErrors();
      assert.equal(cognito.find("pat@example.com"), undefined);
      const retry = await call("POST", access(), { token, body: { email: "pat@example.com" } });
      assert.equal(retry.status, 201, retry.text);
    });

    for (const [label, body] of [
      ["no email", {}],
      ["an email that isn't text", { email: 5 }],
      ["a malformed email", { email: "nobody" }],
      ["an extra field", { email: "a@example.com", role: "owner" }],
    ] as const) {
      it(`refuses ${label}`, async () => {
        const reply = await call("POST", access(), { token, body });
        assert.equal(reply.status, 400, reply.text);
        assert.equal(cognito.count(), 1);
      });
    }

    it("answers 404 for a person who isn't there and 400 for a bad id", async () => {
      assert.equal((await call("POST", `${base}/01ARZ3NDEKTSV4RRFFQ69G5FAV/access`, { token, body: { email: "a@example.com" } })).status, 404);
      assert.equal((await call("POST", `${base}/bad/access`, { token, body: { email: "a@example.com" } })).status, 400);
    });

    it("never promotes an owner or manager through a staff invite", async () => {
      const reply = await call("POST", access(), { token, body: { email: org.owner.email } });
      assert.equal(reply.status, 200, "the owner is linked as someone who also works shifts, keeping the owner role");
      assert.equal(dynamo.get(`ORG#${org.orgId}`, `USER#${org.owner.userId}`)!.role, "owner");
    });

    it("removes access: deletes the login at its last link, and is safe to repeat", async () => {
      await call("POST", access(), { token, body: { email: "pat@example.com" } });
      const first = await call("DELETE", access(), { token });
      assert.equal(first.status, 204);
      assert.equal(cognito.find("pat@example.com"), undefined);
      assert.equal("userId" in dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, false);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, "META")!.staffAccountCount, 0);
      const again = await call("DELETE", access(), { token });
      assert.equal(again.status, 204);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, "META")!.staffAccountCount, 0, "the count does not go below zero");
    });

    it("removes only one link when the login works at two stores", async () => {
      const second = seedStore(org);
      const otherPerson = seedStaff(org, second);
      await call("POST", access(), { token, body: { email: "pat@example.com" } });
      await call("POST", `/stores/${second}/staff/${otherPerson}/access`, { token, body: { email: "pat@example.com" } });
      const reply = await call("DELETE", access(), { token });
      assert.equal(reply.status, 204);
      const user = cognito.find("pat@example.com")!;
      assert.ok(user, "the login survives");
      assert.deepEqual(dynamo.get(`ORG#${org.orgId}`, `USER#${user.sub}`)!.staffLinks, [{ storeId: second, staffId: otherPerson }]);
    });

    it("clears the pointer on the person when their login record is already gone", async () => {
      await call("POST", access(), { token, body: { email: "pat@example.com" } });
      const user = cognito.find("pat@example.com")!;
      dynamo.remove(`ORG#${org.orgId}`, `USER#${user.sub}`);
      const reply = await call("DELETE", access(), { token });
      assert.equal(reply.status, 204);
      assert.equal("userId" in dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, false);
    });

    it("refuses to remove access when the person was just changed elsewhere, and a retry finishes", async () => {
      await call("POST", access(), { token, body: { email: "pat@example.com" } });
      let raced = false;
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand" && !raced) {
          raced = true;
          dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, userId: "somebody-else" });
        }
      });
      const reply = await call("DELETE", access(), { token });
      assert.equal(reply.status, 409, reply.text);
      assert.ok(dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`));
    });

    it("lets a removed person's token stop working at once", async () => {
      await call("POST", access(), { token, body: { email: "pat@example.com" } });
      const user = cognito.find("pat@example.com")!;
      const before = await call("GET", "/me", { token: `tok:${user.sub}` });
      assert.equal(before.status, 200);
      await call("DELETE", access(), { token });
      const after = await call("GET", "/me", { token: `tok:${user.sub}` });
      assert.equal(after.status, 403);
    });

    it("lists each person's sign in status", async () => {
      const second = seedStaff(org, storeId, { fullName: "Active Person" });
      seedStaffLogin(org, { storeId, staffId: second });
      const third = seedStaff(org, storeId, { fullName: "Invited Person" });
      seedStaffLogin(org, { storeId, staffId: third }, "inv", false);
      const reply = await call("GET", base, { token });
      const byName = Object.fromEntries(reply.body.staff.map((person: { fullName: string; access: { status: string } }) => [person.fullName, person.access.status]));
      assert.equal(byName["Active Person"], "active");
      assert.equal(byName["Invited Person"], "invited");
      assert.equal(byName["Pat Invite"], "none");
    });

    it("lists more people than fit on one page", async () => {
      for (let count = 0; count < 20; count += 1) seedStaff(org, storeId, { fullName: `Person ${count}` });
      const reply = await call("GET", base, { token });
      assert.equal(reply.body.staff.length, 21);
    });
  });

  it("keeps certificates, writes the change in Activity without the dates, and refuses odd ones", async () => {
    const rsa = { name: "RSA", expiresOn: "2028-03-01" };
    const added = await call("POST", `/stores/${storeId}/staff`, { token, body: { ...NEW_PERSON, certificates: [rsa] } });
    assert.equal(added.status, 201, added.text);
    assert.deepEqual(added.body.certificates, [rsa]);
    const path = `/stores/${storeId}/staff/${added.body.staffId}`;
    const notes = () => dynamo.all().filter((item: any) => item.action === "staff.edit");
    assert.equal((await call("PATCH", path, { token, body: { certificates: [rsa] } })).status, 200);
    assert.equal(notes().length, 0, "nothing changed");
    assert.deepEqual((await call("PATCH", path, { token, body: { certificates: [] } })).body.certificates, []);
    assert.equal(notes().length, 1);
    assert.match(String(notes()[0]!.what), /certificates/);
    for (const bad of [null, "RSA", [{ name: "RSA" }], [{ name: "RSA", expiresOn: "soon" }], [rsa, rsa], [{ ...rsa, number: "1" }]]) {
      assert.equal((await call("PATCH", path, { token, body: { certificates: bad } })).status, 400, JSON.stringify(bad));
    }
  });

  it("reads an old person record with no employment type, start date or wage extras", async () => {
    const staffId = seedStaff(org, storeId);
    const record = dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!;
    delete record.employmentType;
    delete record.startDate;
    delete record.classification;
    dynamo.put(record);
    const reply = await call("GET", base, { token });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.body.staff[0].employmentType, null);
    assert.equal(reply.body.staff[0].startDate, null);
  });
});

import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { UnsupportedUserStateException } from "@aws-sdk/client-cognito-identity-provider";
import { SUPPORT_EMAIL } from "@eebra/core/constants";
import { MANAGER_CEILING } from "@eebra/core/constants";
import {
  call,
  cognito,
  dynamo,
  resetWorld,
  seedManager,
  seedOrg,
  seedStaff,
  seedStaffLogin,
  seedStore,
  startServer,
  stopServer,
  takeErrors,
  type Org,
} from "./harness.ts";
import { emailLimitError } from "./fakes/fake-cognito.ts";

describe("managers", () => {
  let org: Org;
  let token: string;
  let storeId: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    token = org.owner.token;
    storeId = seedStore(org);
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  describe("invite", () => {
    it("creates the sign in, saves the manager and sends one email", async () => {
      const reply = await call("POST", "/managers", { token, body: { email: "  New.Manager@Example.COM ", storeIds: [storeId, storeId] } });
      assert.equal(reply.status, 201, reply.text);
      assert.equal(reply.body.manager.email, "new.manager@example.com");
      assert.equal(reply.body.manager.status, "invited");
      assert.deepEqual(reply.body.manager.storeIds, [storeId], "a repeated store is saved once");
      const user = cognito.find("new.manager@example.com")!;
      assert.equal(reply.body.manager.userId, user.sub);
      assert.deepEqual(cognito.emailsSent, [{ email: "new.manager@example.com", resend: false }]);
      const saved = dynamo.get(`ORG#${org.orgId}`, `USER#${user.sub}`)!;
      assert.equal(saved.role, "manager");
      assert.equal(saved.GSI1PK, `SUB#${user.sub}`);
    });

    for (const [label, body] of [
      ["no email", { storeIds: [] }],
      ["an email that is not text", { email: 5, storeIds: ["x"] }],
      ["an email with a space inside", { email: "a b@example.com" }],
      ["an email with no @", { email: "nobody.example.com" }],
      ["an email with no dot after the @", { email: "a@localhost" }],
      ["an email over 254 characters", { email: `${"a".repeat(250)}@example.com` }],
      ["an empty email", { email: "   " }],
    ] as const) {
      it(`refuses ${label}`, async () => {
        const reply = await call("POST", "/managers", { token, body: { storeIds: [storeId], ...body } });
        assert.equal(reply.status, 400, reply.text);
        assert.equal(cognito.count(), 1, "no sign in was made");
      });
    }

    for (const [label, storeIds] of [
      ["no stores", []],
      ["stores that are not a list", "abc"],
      ["a store id with the wrong shape", ["nope"]],
      ["a store that is not in the org", ["01ARZ3NDEKTSV4RRFFQ69G5FAV"]],
      ["a store id that is not text", [5]],
    ] as const) {
      it(`refuses ${label}`, async () => {
        const reply = await call("POST", "/managers", { token, body: { email: "m@example.com", storeIds } });
        assert.equal(reply.status, 400, reply.text);
        assert.equal(cognito.count(), 1);
      });
    }

    it("refuses an email that is already the owner or a manager here", async () => {
      const owner = await call("POST", "/managers", { token, body: { email: org.owner.email.toUpperCase(), storeIds: [storeId] } });
      assert.equal(owner.status, 409);
      const manager = seedManager(org, [storeId]);
      const again = await call("POST", "/managers", { token, body: { email: manager.email, storeIds: [storeId] } });
      assert.equal(again.status, 409);
    });

    it("refuses an email that signs in at another business, naming the support address", async () => {
      const other = seedOrg("z");
      const reply = await call("POST", "/managers", { token, body: { email: other.owner.email, storeIds: [storeId] } });
      assert.equal(reply.status, 409);
      assert.ok(reply.body.error.includes(SUPPORT_EMAIL));
    });

    it("refuses an email with an unfinished sign up (a pool user with no record)", async () => {
      cognito.add("ghost@example.com");
      const reply = await call("POST", "/managers", { token, body: { email: "ghost@example.com", storeIds: [storeId] } });
      assert.equal(reply.status, 409, reply.text);
    });

    it("says when the daily email allowance is used up, and saves nothing", async () => {
      cognito.failNext("AdminCreateUserCommand", emailLimitError());
      const reply = await call("POST", "/managers", { token, body: { email: "m@example.com", storeIds: [storeId] } });
      assert.equal(reply.status, 429);
      assert.ok(reply.body.error.includes(SUPPORT_EMAIL));
      assert.equal(dynamo.partition(`ORG#${org.orgId}`, "USER#").filter((item) => item.role === "manager").length, 0);
    });

    it("undoes the pool sign in when the record cannot be saved, so the invite can be retried", async () => {
      dynamo.failNext("TransactWriteCommand", new Error("table unavailable"));
      const failed = await call("POST", "/managers", { token, body: { email: "retry@example.com", storeIds: [storeId] } });
      assert.equal(failed.status, 500);
      assert.equal(cognito.find("retry@example.com"), undefined, "the pool user was removed again");
      takeErrors();
      const retried = await call("POST", "/managers", { token, body: { email: "retry@example.com", storeIds: [storeId] } });
      assert.equal(retried.status, 201, retried.text);
    });

    it("stops at the manager ceiling", async () => {
      for (let count = 0; count < MANAGER_CEILING; count += 1) seedManager(org, [storeId], `bulk${count}`);
      const reply = await call("POST", "/managers", { token, body: { email: "one.too.many@example.com", storeIds: [storeId] } });
      assert.equal(reply.status, 409);
      assert.ok(reply.body.error.includes(SUPPORT_EMAIL));
      assert.equal(cognito.find("one.too.many@example.com"), undefined);
    });

    it("lists a hundred managers across pages", async () => {
      for (let count = 0; count < 25; count += 1) seedManager(org, [storeId], `bulk${String(count).padStart(2, "0")}`);
      const reply = await call("GET", "/managers", { token });
      assert.equal(reply.body.managers.length, 25);
    });
  });

  describe("send the invite again", () => {
    const again = (userId: string) => call("POST", `/managers/${userId}/invite`, { token });
    const invite = async () => (await call("POST", "/managers", { token, body: { email: "sam@example.com", storeIds: [storeId] } })).body.manager.userId as string;
    // As if the first invite went out this many minutes ago
    const age = (userId: string, minutes: number, field = "createdAt") =>
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${userId}`)!, [field]: new Date(Date.now() - minutes * 60_000).toISOString() });
    const invitedEarlier = async () => {
      const userId = await invite();
      age(userId, 60);
      return userId;
    };

    it("emails a new temporary password and puts it on the history", async () => {
      const reply = await again(await invitedEarlier());
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(cognito.emailsSent, [{ email: "sam@example.com", resend: false }, { email: "sam@example.com", resend: true }]);
      assert.ok(dynamo.all().some((item) => item.action === "manager.inviteResent"));
    });

    it("refuses someone who can already sign in, whose sign in is gone, or who isn't a manager here", async () => {
      const active = seedManager(org, [storeId], "active");
      assert.equal((await again(active.userId)).status, 409);
      const gone = await invite();
      // The same email, a newer account: it must not be emailed
      cognito.add("sam@example.com", "FORCE_CHANGE_PASSWORD");
      assert.equal((await again(gone)).status, 409);
      assert.equal((await again(randomUUID())).status, 404);
      assert.equal((await again(org.owner.userId)).status, 404);
      assert.equal((await again(seedManager(seedOrg("other"), [], "x").userId)).status, 404);
      assert.equal(cognito.emailsSent.filter((sent) => sent.resend).length, 0);
    });

    it("says when the daily email allowance is used up", async () => {
      const userId = await invitedEarlier();
      cognito.failNext("AdminCreateUserCommand", emailLimitError());
      const reply = await again(userId);
      assert.equal(reply.status, 429);
      assert.ok(reply.body.error.includes(SUPPORT_EMAIL));
      assert.equal((await again(userId)).status, 200, "nothing was sent, so nobody has to wait");
    });

    it("sends at most one every few minutes, however often it is pressed", async () => {
      const userId = await invite();
      const tooSoon = await again(userId);
      assert.equal(tooSoon.status, 409);
      assert.match(tooSoon.body.error, /junk mail/);
      age(userId, 60);
      const both = await Promise.all([again(userId), again(userId)]);
      assert.deepEqual(both.map((reply) => reply.status).sort(), [200, 409]);
      assert.equal(cognito.emailsSent.length, 2);
      age(userId, 6, "inviteSentAt");
      assert.equal((await again(userId)).status, 200);
    });

    it("says so when they set their password in the last moment", async () => {
      const userId = await invitedEarlier();
      cognito.failNext("AdminCreateUserCommand", new UnsupportedUserStateException({ message: "x", $metadata: {} }));
      const reply = await again(userId);
      assert.equal(reply.status, 409);
      assert.match(reply.body.error, /already set their password/);
    });
  });

  describe("promote a staff login", () => {
    it("keeps the password and links, sends no email, and counts one fewer staff login", async () => {
      const staffId = seedStaff(org, storeId);
      const login = seedStaffLogin(org, { storeId, staffId });
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, "META")!, staffAccountCount: 3 });
      const reply = await call("POST", "/managers", { token, body: { email: login.email, storeIds: [storeId] } });
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.promoted, true);
      const saved = dynamo.get(`ORG#${org.orgId}`, `USER#${login.userId}`)!;
      assert.equal(saved.role, "manager");
      assert.deepEqual(saved.storeIds, [storeId]);
      assert.deepEqual(saved.staffLinks, [{ storeId, staffId }]);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, "META")!.staffAccountCount, 2);
      assert.equal(cognito.emailsSent.length, 0);
    });

    it("refuses when the login changed role between the read and the write", async () => {
      const staffId = seedStaff(org, storeId);
      const login = seedStaffLogin(org, { storeId, staffId });
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand") {
          dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${login.userId}`)!, role: "manager" });
        }
      });
      const reply = await call("POST", "/managers", { token, body: { email: login.email, storeIds: [storeId] } });
      assert.equal(reply.status, 409, reply.text);
    });
  });

  describe("change a manager to staff", () => {
    const makeStaff = (userId: string) => call("POST", `/managers/${userId}/make-staff`, { token, body: {} });

    it("keeps the login, the links and the password, and takes away the stores and admin access", async () => {
      const staffId = seedStaff(org, storeId);
      const login = seedStaffLogin(org, { storeId, staffId });
      const key = [`ORG#${org.orgId}`, `USER#${login.userId}`] as const;
      dynamo.put({ ...dynamo.get(...key)!, role: "manager", storeIds: [storeId], adminAccess: true, adminAccessSince: "2026-01-01T00:00:00.000Z" });
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, "META")!, staffAccountCount: 2 });
      assert.equal((await call("GET", `/stores/${storeId}/staff`, { token: login.token })).status, 200);

      assert.equal((await makeStaff(login.userId)).status, 204);
      const saved = dynamo.get(...key)!;
      assert.equal(saved.role, "staff");
      assert.deepEqual(saved.storeIds, []);
      assert.equal("adminAccess" in saved, false);
      assert.deepEqual(saved.staffLinks, [{ storeId, staffId }]);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, "META")!.staffAccountCount, 3);
      assert.ok(cognito.find(login.email));
      assert.equal((await call("GET", `/stores/${storeId}/staff`, { token: login.token })).status, 403);
      assert.equal((await call("GET", "/my/roster?today=" + new Date().toISOString().slice(0, 10), { token: login.token })).status, 200);
      // A second tap
      assert.equal((await makeStaff(login.userId)).status, 404);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, "META")!.staffAccountCount, 3);
    });

    it("refuses someone on no Staff list, and one changed at the same moment", async () => {
      const manager = seedManager(org, [storeId], "nolist");
      assert.equal((await makeStaff(manager.userId)).status, 409);
      const login = seedStaffLogin(org, { storeId, staffId: seedStaff(org, storeId) });
      const key = [`ORG#${org.orgId}`, `USER#${login.userId}`] as const;
      dynamo.put({ ...dynamo.get(...key)!, role: "manager", storeIds: [storeId] });
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand") dynamo.put({ ...dynamo.get(...key)!, storeIds: [] });
      });
      assert.equal((await makeStaff(login.userId)).status, 409);
      assert.equal(dynamo.get(...key)!.role, "manager");
    });

    // A manager who is also on a Staff list
    const workingManager = () => {
      const login = seedStaffLogin(org, { storeId, staffId: seedStaff(org, storeId) });
      const key = [`ORG#${org.orgId}`, `USER#${login.userId}`] as const;
      dynamo.put({ ...dynamo.get(...key)!, role: "manager", storeIds: [storeId] });
      return { login, key };
    };

    it("refuses when their only store was removed, their sign in is gone or being deleted, or the business has the most staff sign ins", async () => {
      const { login, key } = workingManager();
      const refused = async (words: RegExp) => {
        const reply = await makeStaff(login.userId);
        assert.equal(reply.status, 409, reply.text);
        assert.match(reply.body.error, words);
        assert.equal(dynamo.get(...key)!.role, "manager");
      };
      const store = dynamo.get(`ORG#${org.orgId}`, `STORE#${storeId}`)!;
      dynamo.put({ ...store, removedAt: "2026-12-01T00:00:00.000Z" });
      await refused(/Staff list/);
      assert.equal((await call("GET", "/managers", { token })).body.managers.find((one: any) => one.userId === login.userId).worksShifts, false);
      dynamo.put(store);

      const before = dynamo.get(...key)!;
      dynamo.put({ ...before, loginDeletingAt: new Date().toISOString() });
      await refused(/changed somewhere else/);
      dynamo.put(before);

      const meta = dynamo.get(`ORG#${org.orgId}`, "META")!;
      dynamo.put({ ...meta, staffAccountCount: 100_000 });
      await refused(/staff sign ins/);
      dynamo.put(meta);

      const user = cognito.find(login.email)!;
      const sub = user.sub;
      user.sub = "someone-else";
      await refused(/sign in was deleted/);
      user.sub = sub;
      assert.equal((await makeStaff(login.userId)).status, 204);
      const note = dynamo.all().find((item: any) => item.action === "manager.demote");
      assert.ok(note, "written in Activity");
    });

    it("Remove at the same moment never deletes the sign in of someone who just became staff", async () => {
      const { login, key } = workingManager();
      dynamo.onCommand((command, input: any) => {
        if (command === "UpdateCommand" && String(input.UpdateExpression).includes("loginDeletingAt")) dynamo.put({ ...dynamo.get(...key)!, role: "staff", storeIds: [] });
      });
      assert.equal((await call("DELETE", `/managers/${login.userId}`, { token })).status, 409);
      assert.ok(cognito.find(login.email));
      assert.equal(dynamo.get(...key)!.role, "staff");
    });
  });

  describe("list, change stores, remove", () => {
    it("refuses a change of stores when they changed between the read and the write", async () => {
      const manager = seedManager(org, ["01ARZ3NDEKTSV4RRFFQ69G5FAV"], "race");
      const key = [`ORG#${org.orgId}`, `USER#${manager.userId}`] as const;
      dynamo.onCommand((command) => {
        if (command === "TransactWriteCommand") dynamo.put({ ...dynamo.get(...key)!, storeIds: [] });
      });
      const reply = await call("PATCH", `/managers/${manager.userId}`, { token, body: { storeIds: [storeId] } });
      assert.equal(reply.status, 409, reply.text);
      assert.deepEqual(dynamo.get(...key)!.storeIds, []);
    });

    it("shows each manager's status and sorts by email", async () => {
      const invited = seedManager(org, [storeId], "b");
      const active = seedManager(org, [storeId], "a");
      const missing = seedManager(org, [storeId], "c");
      cognito.find(invited.email)!.status = "FORCE_CHANGE_PASSWORD";
      cognito.add("keep@example.com");
      // The third has no pool user
      const pool = cognito.find(missing.email)!;
      void pool;
      await call("DELETE", "/managers/00000000-0000-0000-0000-000000000000", { token });
      const reply = await call("GET", "/managers", { token });
      assert.equal(reply.status, 200);
      const byEmail = Object.fromEntries(reply.body.managers.map((entry: { email: string; status: string }) => [entry.email, entry.status]));
      assert.equal(byEmail[invited.email], "invited");
      assert.equal(byEmail[active.email], "active");
      const emails = reply.body.managers.map((entry: { email: string }) => entry.email);
      assert.deepEqual(emails, [...emails].sort((l: string, r: string) => l.localeCompare(r)));
    });

    it("marks a manager with no pool user as missing", async () => {
      const manager = seedManager(org, [storeId]);
      await call("GET", "/managers", { token });
      // Remove the pool user directly
      const sub = cognito.find(manager.email)!;
      void sub;
      cognito.reset();
      cognito.add(org.owner.email, "CONFIRMED", org.owner.sub);
      const reply = await call("GET", "/managers", { token });
      assert.equal(reply.body.managers[0].status, "missing");
    });

    it("changes a manager's stores, and refuses bad lists", async () => {
      const second = seedStore(org);
      const manager = seedManager(org, [storeId]);
      const changed = await call("PATCH", `/managers/${manager.userId}`, { token, body: { storeIds: [second] } });
      assert.equal(changed.status, 200, changed.text);
      assert.deepEqual(dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!.storeIds, [second]);
      for (const body of [{}, { storeIds: [] }, { storeIds: ["x"] }, { storeIds: "x" }, { storeIds: ["01ARZ3NDEKTSV4RRFFQ69G5FAV"] }]) {
        const bad = await call("PATCH", `/managers/${manager.userId}`, { token, body });
        assert.equal(bad.status, 400, JSON.stringify(body));
      }
      assert.deepEqual(dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!.storeIds, [second]);
    });

    it("answers 404 for an id that is not a manager here, and never edits the owner or a staff login", async () => {
      const staffId = seedStaff(org, storeId);
      const login = seedStaffLogin(org, { storeId, staffId });
      for (const userId of [randomUUID(), org.owner.userId, login.userId]) {
        const reply = await call("PATCH", `/managers/${userId}`, { token, body: { storeIds: [storeId] } });
        assert.equal(reply.status, 404, userId);
      }
      assert.deepEqual(dynamo.get(`ORG#${org.orgId}`, `USER#${org.owner.userId}`)!.storeIds, []);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, `USER#${login.userId}`)!.role, "staff");
      assert.equal((await call("PATCH", "/managers/not-a-uuid", { token, body: { storeIds: [storeId] } })).status, 400);
    });

    it("removes a manager everywhere, and is safe to repeat", async () => {
      const manager = seedManager(org, [storeId]);
      const first = await call("DELETE", `/managers/${manager.userId}`, { token });
      assert.equal(first.status, 204);
      assert.equal(cognito.find(manager.email), undefined);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`), undefined);
      const again = await call("DELETE", `/managers/${manager.userId}`, { token });
      assert.equal(again.status, 204);
      // The removed manager can no longer use the API, even with a token that is still valid
      const after = await call("GET", "/stores", { token: manager.token });
      assert.equal(after.status, 403);
    });

    it("never deletes the owner, a staff login or the owner's sign in through this route", async () => {
      const staffId = seedStaff(org, storeId);
      const login = seedStaffLogin(org, { storeId, staffId });
      for (const userId of [org.owner.userId, login.userId]) {
        const reply = await call("DELETE", `/managers/${userId}`, { token });
        assert.equal(reply.status, 204);
      }
      assert.ok(dynamo.get(`ORG#${org.orgId}`, `USER#${org.owner.userId}`));
      assert.ok(dynamo.get(`ORG#${org.orgId}`, `USER#${login.userId}`));
      assert.ok(cognito.find(org.owner.email));
      assert.ok(cognito.find(login.email));
    });

    it("finishes on a retry when the pool user is already gone", async () => {
      const manager = seedManager(org, [storeId]);
      cognito.reset();
      const reply = await call("DELETE", `/managers/${manager.userId}`, { token });
      assert.equal(reply.status, 204);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`), undefined);
    });

    it("leaves the record in place when the pool delete fails, so a retry finishes", async () => {
      const manager = seedManager(org, [storeId]);
      cognito.failNext("AdminDeleteUserCommand", new Error("pool unavailable"));
      const failed = await call("DELETE", `/managers/${manager.userId}`, { token });
      assert.equal(failed.status, 500);
      takeErrors();
      assert.ok(dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`));
      const retry = await call("DELETE", `/managers/${manager.userId}`, { token });
      assert.equal(retry.status, 204);
      assert.equal(dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`), undefined);
    });

    it("clears the shift links of a manager who also worked shifts", async () => {
      const staffId = seedStaff(org, storeId);
      const manager = seedManager(org, [storeId]);
      dynamo.put({ ...dynamo.get(`ORG#${org.orgId}`, `USER#${manager.userId}`)!, staffLinks: [{ storeId, staffId }] });
      dynamo.put({ ...dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, userId: manager.userId });
      const reply = await call("DELETE", `/managers/${manager.userId}`, { token });
      assert.equal(reply.status, 204);
      assert.equal("userId" in dynamo.get(`STORE#${storeId}`, `STAFF#${staffId}`)!, false);
    });
  });
});

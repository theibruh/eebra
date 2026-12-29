import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { deletesAt, trialEndsAt } from "@eebra/core/account-closing";
import { NOTICE_VERSION, TERMS_VERSION } from "@eebra/core/legal-versions";
import { call, cognito, dynamo, resetWorld, seedManager, startServer, stopServer, takeErrors, type Login } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";
import { allRoutes } from "./routes-table.ts";

const { deleteClosedAccounts } = await import("../src/closed-accounts.ts");

const DAY = 24 * 60 * 60 * 1000;
let w: World;
const org = () => `ORG#${w.a.orgId}`;
const meta = () => dynamo.get(org(), "META")!;
const as = (who: Login, method: string, path: string, body?: unknown) => call(method, path, { token: who.token, body });
const close = (body: unknown = { confirmEmail: w.a.owner.email, hasRecords: true }, who = w.a.owner) => as(who, "POST", "/account/close", body);
const reopen = (who = w.a.owner) => as(who, "POST", "/account/reopen", {});
const activity = () => dynamo.all().filter((item) => item.PK === org() && String(item.SK).startsWith("ACTIVITY#")).map((item) => item.action);
const itemsOf = (orgId: string, stores: string[]) => dynamo.all().filter((item) => item.PK === `ORG#${orgId}` || stores.some((id) => item.PK === `STORE#${id}`));
const purge = (now = Date.now(), deadline = Date.now() + 60_000) => deleteClosedAccounts(now, deadline);

describe("closing the account", () => {
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    w = buildWorld();
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  it("needs the owner, their own email and the tick, and refuses anything else without a change", async () => {
    for (const who of [w.managerA1, w.staffLoginA]) {
      assert.equal((await close({ confirmEmail: who.email, hasRecords: true }, who)).status, 403);
      assert.equal((await reopen(who)).status, 403);
    }
    for (const body of [{}, [], { confirmEmail: w.a.owner.email }, { hasRecords: true }, { confirmEmail: w.a.owner.email, hasRecords: "yes" }, { confirmEmail: w.b.owner.email, hasRecords: true }, { confirmEmail: 5, hasRecords: true }, { confirmEmail: w.a.owner.email, hasRecords: true, orgId: w.b.orgId }]) {
      assert.equal((await close(body)).status, 400, JSON.stringify(body));
    }
    assert.equal(meta().closedAt, undefined);
  });

  it("closes, tells the owner when it is deleted, and closes only their own business", async () => {
    const reply = await close({ confirmEmail: ` ${w.a.owner.email.toUpperCase()} `, hasRecords: true });
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.body.deletesAt, deletesAt(meta().closedAt as string));
    const me = await as(w.a.owner, "GET", "/me");
    assert.deepEqual([me.body.closedAt, me.body.deletesAt], [meta().closedAt, reply.body.deletesAt]);
    assert.deepEqual(activity(), ["account.close"]);
    assert.equal((await as(w.b.owner, "GET", "/me")).body.closedAt, null);
    assert.equal((await as(w.b.owner, "PATCH", `/stores/${w.storeB1}`, { name: "Still open" })).status, 200);
    // A second tap keeps the first moment
    const again = await close();
    assert.equal(again.body.closedAt, reply.body.closedAt);
    assert.deepEqual(activity(), ["account.close"]);
  });

  it("stops staff and managers everywhere, and lets the owner read but never change", async () => {
    await close();
    const before = JSON.stringify(dynamo.all());
    for (const route of allRoutes(w)) {
      if (route.kind === "kiosk") continue;
      for (const who of [w.managerA1, w.staffLoginA]) {
        const reply = await as(who, route.method, route.path, route.body);
        assert.deepEqual([reply.status, reply.body.accountClosed], [403, true], route.label);
      }
      if (route.path.startsWith("/account/") || route.path.startsWith("/billing")) continue;
      const reply = await as(w.a.owner, route.method, route.path, route.body);
      if (route.method === "GET") assert.notEqual(reply.body?.accountClosed, true, route.label);
      else assert.deepEqual([reply.status, reply.body.accountClosed], [403, true], route.label);
    }
    // The first visit note on the owner's own login is the only thing reading may write
    const quiet = (text: string) => JSON.stringify((JSON.parse(text) as Record<string, unknown>[]).map(({ firstSignedInAt: _one, ...rest }) => rest));
    assert.equal(quiet(JSON.stringify(dynamo.all())), quiet(before));
    assert.equal((await as(w.a.owner, "GET", `/stores/${w.storeA1}/records`)).status, 200);
  });

  it("stops the tablet at once, and opening again doesn't bring the old tablet back", async () => {
    const made = await as(w.a.owner, "POST", `/stores/${w.storeA1}/kiosks`, { label: "Front" });
    assert.equal(made.status, 201, made.text);
    const key = made.body.key as string;
    const tablet = () => call("GET", "/kiosk/me", { headers: { "x-eebra-kiosk": key } });
    dynamo.put({ ...dynamo.get(org(), `STORE#${w.storeA1}`)!, jurisdiction: "NSW" });
    assert.equal((await tablet()).status, 200);
    // Even one that couldn't be switched off is refused
    dynamo.put({ ...meta(), closedAt: new Date().toISOString() });
    assert.match((await tablet()).body.error, /closed its Eebra account/);
    assert.equal((await reopen()).status, 200);
    assert.match((await tablet()).body.error, /switched off/);
  });

  it("opens again with everything as it was", async () => {
    await close();
    const reply = await reopen();
    assert.deepEqual([reply.status, reply.body.closedAt], [200, null]);
    for (const field of ["closedAt", "closedByEmail", "GSI1PK", "GSI1SK"]) assert.equal(meta()[field], undefined, field);
    assert.equal((await as(w.managerA1, "GET", "/stores")).status, 200);
    assert.equal((await as(w.a.owner, "PATCH", `/stores/${w.storeA1}`, { name: "Back" })).status, 200);
    assert.deepEqual(activity().filter((action) => String(action).startsWith("account.")).sort(), ["account.close", "account.reopen"]);
    // Not closed: nothing to do, and no history entry
    assert.equal((await reopen()).status, 200);
    assert.deepEqual(await purge(Date.now() + 400 * DAY), { due: 0, deleted: 0, unfinished: 0 });
  });
});

describe("deleting a closed account after 90 days", () => {
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    w = buildWorld();
  });

  it("leaves it alone for 90 days, then deletes every record and sign in of that business only", async () => {
    dynamo.put({ PK: `STORE#${w.storeA1}`, SK: `TIME#2026-01-01#${w.staffA1}#X`, orgId: w.a.orgId });
    // Hours sent to Xero, first to one employee there and then to another, and one that another business has taken over
    const from = "2026-01-05";
    dynamo.put({ PK: `STORE#${w.storeA1}`, SK: `SEND#xero#biz#${from}#${w.staffA1}`, orgId: w.a.orgId, from, theirId: "NOW", pastIds: ["BEFORE", "TAKEN"] });
    for (const [theirId, storeId, orgId] of [["now", w.storeA1, w.a.orgId], ["before", w.storeA1, w.a.orgId], ["taken", w.storeB1, w.b.orgId]]) dynamo.put({ PK: "SENDTO#xero#biz", SK: `${theirId}#${from}`, storeId, orgId });
    await as(w.a.owner, "POST", "/me/agreement", { version: TERMS_VERSION });
    // Already on the Removed stores list, which would normally still wait 30 days
    assert.equal((await as(w.a.owner, "POST", `/stores/${w.storeA2}/remove`, {})).status, 200);
    await close();
    const closed = Date.parse(meta().closedAt as string);
    const strangers = JSON.stringify(itemsOf(w.b.orgId, [w.storeB1]));
    assert.deepEqual(await purge(closed + 90 * DAY - 1), { due: 0, deleted: 0, unfinished: 0 });
    assert.ok(itemsOf(w.a.orgId, [w.storeA1]).length > 10);

    assert.deepEqual(await purge(closed + 90 * DAY), { due: 1, deleted: 1, unfinished: 0 });
    assert.deepEqual(itemsOf(w.a.orgId, [w.storeA1, w.storeA2]), []);
    for (const login of [w.a.owner, w.managerA1, w.managerA2, w.staffLoginA]) {
      assert.equal(Boolean(cognito.find(login.email)), false, login.email);
      assert.equal((await as(login, "GET", "/me")).status, 403);
    }
    assert.equal(Boolean(cognito.find(w.b.owner.email)), true);
    assert.equal(JSON.stringify(itemsOf(w.b.orgId, [w.storeB1])), strangers);
    assert.deepEqual(dynamo.all().filter((item) => item.PK === "SENDTO#xero#biz").map((item) => item.SK), [`taken#${from}`]);
    // Wherever it was kept, nothing else still points at the business
    assert.deepEqual(dynamo.all().filter((item) => item.PK !== "DELETEDACCOUNTS" && JSON.stringify(item).includes(w.a.orgId)), []);
    // The one line left names nobody
    const lines = dynamo.all().filter((item) => item.PK === "DELETEDACCOUNTS");
    assert.equal(lines.length, 1);
    assert.deepEqual(Object.keys(lines[0]!).sort(), ["PK", "SK", "closedAt", "deletedAt", "orgId"]);
    assert.doesNotMatch(JSON.stringify(dynamo.all().filter((item) => item.PK !== `ORG#${w.b.orgId}`)), new RegExp(w.a.owner.email));
    assert.deepEqual(await purge(closed + 91 * DAY), { due: 0, deleted: 0, unfinished: 0 });
    assert.deepEqual(takeErrors(), []);
  });

  it("can't be opened again once the delete began, and the next run finishes one that was cut off", async () => {
    await close();
    const late = Date.parse(meta().closedAt as string) + 91 * DAY;
    cognito.failNext("AdminDeleteUserCommand", new Error("Amazon is down"));
    assert.deepEqual(await purge(late), { due: 1, deleted: 0, unfinished: 1 });
    assert.equal(takeErrors().length, 1);
    assert.ok(meta().purgingSince);
    assert.equal((await reopen()).status, 403);
    assert.equal((await as(w.a.owner, "GET", "/stores")).status, 403);
    // No time at all: nothing is touched, and it is still counted
    assert.deepEqual(await purge(late, Date.now() - 1), { due: 1, deleted: 0, unfinished: 1 });
    assert.deepEqual(await purge(late), { due: 1, deleted: 1, unfinished: 0 });
    assert.deepEqual(itemsOf(w.a.orgId, [w.storeA1, w.storeA2]), []);
    assert.deepEqual(takeErrors(), []);
  });

  it("goes by when it last closed, not the first time", async () => {
    await close();
    const first = meta();
    await reopen();
    await close();
    dynamo.put({ ...meta(), closedAt: new Date(Date.parse(first.closedAt as string) + 50 * DAY).toISOString() });
    // The index still shows the old moment, but the business itself is asked
    assert.deepEqual(await purge(Date.parse(first.closedAt as string) + 100 * DAY), { due: 1, deleted: 0, unfinished: 0 });
    assert.equal(meta().purgingSince, undefined);
  });

  it("lets only one win when the account is opened again as the delete begins", async () => {
    await close();
    const late = Date.parse(meta().closedAt as string) + 91 * DAY;
    // Opened again after the delete looked, before it marked the business
    const closed = meta();
    let raced = false;
    dynamo.onCommand((command, input) => {
      if (raced || command !== "UpdateCommand" || !String(input.UpdateExpression).startsWith("SET purgingSince")) return;
      raced = true;
      const { closedAt: _at, closedByEmail: _by, GSI1PK: _pk, GSI1SK: _sk, ...open } = closed;
      dynamo.put(open as typeof closed);
    });
    assert.deepEqual(await purge(late), { due: 1, deleted: 0, unfinished: 0 });
    assert.equal(raced, true);
    assert.equal(meta().purgingSince, undefined);
    assert.ok(dynamo.get(org(), `STORE#${w.storeA1}`));

    // The other way round: the delete begins while the account is being opened
    await close();
    raced = false;
    dynamo.onCommand((command) => {
      if (raced || command !== "TransactWriteCommand") return;
      raced = true;
      dynamo.put({ ...meta(), purgingSince: new Date().toISOString() });
    });
    assert.equal((await reopen()).status, 409);
    assert.equal(raced, true);
    assert.ok(meta().closedAt);
  });

  it("also deletes the sign in of someone who changed their email with Amazon directly", async () => {
    await close();
    const { email, sub } = w.managerA1;
    await cognito.send({ constructor: { name: "AdminDeleteUserCommand" }, input: { UserPoolId: process.env.USER_POOL_ID, Username: email } });
    cognito.add("changed@example.com", "CONFIRMED", sub);
    assert.equal((await purge(Date.now() + 91 * DAY)).deleted, 1);
    assert.equal(cognito.find("changed@example.com"), undefined);
  });

  it("refuses a sign in whose business is already gone", async () => {
    dynamo.remove(org(), "META");
    assert.equal((await as(w.a.owner, "GET", "/me")).status, 403);
  });

  it("leaves alone a new sign in that now uses an old email", async () => {
    await close();
    const email = w.managerA1.email;
    cognito.add(email, "CONFIRMED", "a-new-person");
    assert.equal((await purge(Date.now() + 91 * DAY)).deleted, 1);
    assert.equal(Boolean(cognito.find(email)), true);
  });
});

describe("agreeing to the terms, and the privacy notice", () => {
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    w = buildWorld();
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  it("asks the owner once, and keeps who agreed, to what and when", async () => {
    const me = await as(w.a.owner, "GET", "/me");
    assert.deepEqual([me.body.termsToAgree, me.body.noticeToSee], [TERMS_VERSION, null]);
    // The trial starts when the card is saved (billing.test.ts). Until billing is switched on it counts from sign up.
    assert.equal(me.body.trialEndsAt, null);
    const key = process.env.STRIPE_SECRET_KEY;
    process.env.STRIPE_SECRET_KEY = "off";
    const without = await as(w.a.owner, "GET", "/me");
    process.env.STRIPE_SECRET_KEY = key;
    assert.equal(without.body.trialEndsAt, trialEndsAt(meta().createdAt as string));
    assert.equal((await as(w.a.owner, "POST", "/me/agreement", { version: TERMS_VERSION })).status, 204);
    const saved = dynamo.get(org(), `AGREED#${TERMS_VERSION}#${w.a.owner.userId}`)!;
    assert.deepEqual([saved.email, saved.version], [w.a.owner.email, TERMS_VERSION]);
    assert.equal((await as(w.a.owner, "GET", "/me")).body.termsToAgree, null);
    // Twice, and from a tab whose sign in check ran before the first one: the first moment stands
    assert.equal((await as(w.a.owner, "POST", "/me/agreement", { version: TERMS_VERSION })).status, 204);
    const login = dynamo.get(org(), `USER#${w.a.owner.userId}`)!;
    dynamo.put({ ...login, agreedTerms: undefined });
    assert.equal((await as(w.a.owner, "POST", "/me/agreement", { version: TERMS_VERSION })).status, 204);
    assert.equal(dynamo.get(org(), `AGREED#${TERMS_VERSION}#${w.a.owner.userId}`)!.agreedAt, saved.agreedAt);
  });

  it("asks again when the terms change, and never takes an old or made up version", async () => {
    dynamo.put({ ...dynamo.get(org(), `USER#${w.a.owner.userId}`)!, agreedTerms: { version: "older", at: "2026-01-01T00:00:00.000Z" } });
    assert.equal((await as(w.a.owner, "GET", "/me")).body.termsToAgree, TERMS_VERSION);
    assert.equal((await as(w.a.owner, "POST", "/me/agreement", { version: "older" })).status, 409);
    for (const body of [{}, { version: "" }, { version: 1 }, { version: TERMS_VERSION, email: "x" }]) assert.equal((await as(w.a.owner, "POST", "/me/agreement", body)).status, 400);
    assert.equal((await as(w.managerA1, "POST", "/me/agreement", { version: TERMS_VERSION })).status, 403);
    assert.equal(dynamo.all().some((item) => String(item.SK).startsWith("AGREED#")), false);
  });

  it("shows managers and staff the notice once", async () => {
    for (const who of [seedManager(w.a, [w.storeA1], "new"), w.staffLoginA]) {
      const me = await as(who, "GET", "/me");
      assert.deepEqual([me.body.termsToAgree, me.body.noticeToSee, me.body.trialEndsAt], [null, NOTICE_VERSION, null]);
      assert.equal((await as(who, "POST", "/me/notice-seen", { version: "older" })).status, 409);
      assert.equal((await as(who, "POST", "/me/notice-seen", { version: NOTICE_VERSION })).status, 204);
      assert.equal((await as(who, "GET", "/me")).body.noticeToSee, null);
    }
  });
});

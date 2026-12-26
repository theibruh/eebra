import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ulid } from "ulid";
import { INVITES_PER_ADDRESS_PER_DAY, INVITES_PER_DAY, STORE_CEILING, STORE_STAFF_CEILING, STORE_TEMPLATE_CEILING } from "@eebra/core/constants";
import { call, cognito, dynamo, resetWorld, seedOrg, seedStaff, seedStaffLogin, seedStore, seedTemplate, startServer, stopServer, takeErrors, type Org } from "./harness.ts";

// Nothing one business does can send endless emails or fill the table

describe("limits", () => {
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

  const countItem = () => dynamo.get(`ORG#${org.orgId}`, "INVITECOUNT") as { day: string; total: number; addresses: Record<string, number>; version: number } | undefined;
  const invite = (staffId: string, email: string) => call("POST", `/stores/${storeId}/staff/${staffId}/access`, { token, body: { email } });
  const inviteManager = (email: string) => call("POST", "/managers", { token, body: { email, storeIds: [storeId] } });

  it("stops emailing one address when someone is removed and invited over and over", async () => {
    const staffId = seedStaff(org, storeId);
    for (let round = 0; round < INVITES_PER_ADDRESS_PER_DAY; round += 1) {
      assert.equal((await invite(staffId, "pat@example.com")).status, 201);
      assert.equal((await call("DELETE", `/stores/${storeId}/staff/${staffId}/access`, { token })).status, 204);
    }
    assert.equal(cognito.emailsSent.length, INVITES_PER_ADDRESS_PER_DAY);
    const refused = await invite(staffId, "pat@example.com");
    assert.equal(refused.status, 429, refused.text);
    // The managers page is no way round it
    assert.equal((await inviteManager("pat@example.com")).status, 429);
    assert.equal(cognito.emailsSent.length, INVITES_PER_ADDRESS_PER_DAY);
    assert.equal(cognito.find("pat@example.com"), undefined, "no half made sign in is left");
    // Someone else can still be invited, and no email address is kept in the count
    assert.equal((await invite(staffId, "sam@example.com")).status, 201);
    assert.equal(JSON.stringify(countItem()).includes("@"), false);
  });

  it("stops at the business's daily total, and starts again the next day", async () => {
    const day = new Date().toISOString().slice(0, 10);
    dynamo.put({ PK: `ORG#${org.orgId}`, SK: "INVITECOUNT", day, total: INVITES_PER_DAY, addresses: {}, version: 7 });
    const refused = await inviteManager("mo@example.com");
    assert.equal(refused.status, 429, refused.text);
    assert.equal(cognito.emailsSent.length, 0);
    dynamo.put({ PK: `ORG#${org.orgId}`, SK: "INVITECOUNT", day: "2026-01-01", total: INVITES_PER_DAY, addresses: { old: 5 }, version: 7 });
    assert.equal((await inviteManager("mo@example.com")).status, 201);
    assert.equal(countItem()!.total, 1);
    assert.equal(Object.keys(countItem()!.addresses).length, 1);
  });

  it("sending an invite again counts too, and a refused one doesn't start the five minute wait", async () => {
    const staffId = seedStaff(org, storeId);
    assert.equal((await invite(staffId, "pat@example.com")).status, 201);
    const key = [`ORG#${org.orgId}`, `USER#${cognito.find("pat@example.com")!.sub}`] as const;
    dynamo.put({ ...dynamo.get(...key)!, createdAt: "2026-01-01T00:00:00.000Z" });
    const seen = countItem()!;
    dynamo.put({ PK: `ORG#${org.orgId}`, SK: "INVITECOUNT", ...seen, addresses: Object.fromEntries(Object.keys(seen.addresses).map((address) => [address, INVITES_PER_ADDRESS_PER_DAY])) });
    assert.equal((await invite(staffId, "pat@example.com")).status, 429);
    assert.equal("inviteSentAt" in dynamo.get(...key)!, false);
    assert.equal(cognito.emailsSent.length, 1);
  });

  it("counts every one of several invites sent at once", async () => {
    const people = Array.from({ length: 4 }, () => seedStaff(org, storeId));
    const replies = await Promise.all(people.map((staffId, index) => invite(staffId, `p${index}@example.com`)));
    const sent = replies.filter((reply) => reply.status === 201).length;
    assert.equal(sent, 4, replies.map((reply) => reply.text).join());
    assert.equal(countItem()!.total, 4);
  });

  it("twelve at once either go out or are asked to try again, never an error", async () => {
    const people = Array.from({ length: 12 }, () => seedStaff(org, storeId));
    const replies = await Promise.all(people.map((staffId, index) => invite(staffId, `q${index}@example.com`)));
    assert.ok(replies.every((reply) => reply.status === 201 || reply.status === 409), replies.map((reply) => reply.text).join());
    assert.equal(cognito.emailsSent.length, replies.filter((reply) => reply.status === 201).length);
    assert.equal(countItem()!.total, cognito.emailsSent.length);
  });

  it("gives nothing to an account whose email isn't confirmed, or isn't the one it joined with", async () => {
    const mallory = seedStaffLogin(org, { storeId, staffId: seedStaff(org, storeId) }, "mallory");
    const staffId = seedStaff(org, storeId);
    const target = seedStore(org);
    // They changed their own account's email to the new manager's
    const account = cognito.find(mallory.email) ?? cognito.add(mallory.email, "CONFIRMED", mallory.userId);
    const taken = cognito.add("boss@example.com", "CONFIRMED", account.sub);
    for (const verified of [false, true]) {
      taken.emailVerified = verified;
      const promoted = await call("POST", "/managers", { token, body: { email: "boss@example.com", storeIds: [target] } });
      assert.equal(promoted.status, 409, promoted.text);
      assert.equal((await invite(staffId, "boss@example.com")).status, 409);
    }
    assert.equal(dynamo.get(`ORG#${org.orgId}`, `USER#${mallory.userId}`)!.role, "staff");
    assert.equal(cognito.emailsSent.length, 0);
  });

  it("caps stores in a business, people in a store and saved shifts in a store", async () => {
    for (let count = 1; count < STORE_CEILING; count += 1) seedStore(org);
    const store = await call("POST", "/stores", { token, body: { name: "Corner shop", awardCode: "MA000004", jurisdiction: "NSW" } });
    assert.equal(store.status, 409, store.text);

    const template = { name: "Late", startTime: "10:00", endTime: "18:00" };
    for (let count = 1; count < STORE_TEMPLATE_CEILING; count += 1) seedTemplate(org, storeId);
    assert.equal((await call("POST", `/stores/${storeId}/shift-templates`, { token, body: template })).status, 201);
    assert.equal((await call("POST", `/stores/${storeId}/shift-templates`, { token, body: template })).status, 409);

    for (let count = 0; count < STORE_STAFF_CEILING; count += 1) dynamo.put({ PK: `STORE#${storeId}`, SK: `STAFF#${ulid()}` });
    const person = await call("POST", `/stores/${storeId}/staff`, { token, body: { fullName: "Eve", dateOfBirth: "1990-01-01", employmentType: "casual" } });
    assert.equal(person.status, 409, person.text);
  });
});

import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { trialEndsAt } from "@eebra/core/account-closing";
import type { EmailWords } from "@eebra/core/billing-emails";
import { call, dynamo, resetWorld, seedOrg, seedStore, startServer, stopServer, stripe, takeErrors, type Login, type Org } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";

const { lookAtBilling } = await import("../src/billing/nightly.ts");
const { useMailer } = await import("../src/billing/mailer.ts");
const { stripeSettings } = await import("../src/stripe/settings.ts");
const { deleteClosedAccounts } = await import("../src/closed-accounts.ts");
const { PLAN_HOLD_MS } = await import("../src/billing/billing-store.ts");

const DAY = 864e5;
const newStore = (name: string) => ({ name, awardCode: "MA000004", jurisdiction: "NSW" });
const ABN = "51 824 753 556";
const OTHER_ABN = "53 004 085 616";
let w: World;
let sent: { to: string; words: EmailWords }[] = [];
const as = (who: Login, method: string, path: string, body?: unknown) => call(method, path, { token: who.token, body });
const post = (org: Org, path: string, body: unknown = {}) => as(org.owner, "POST", `/billing${path}`, body);
const billing = (org: Org) => dynamo.get(`ORG#${org.orgId}`, "BILLING")! as Record<string, any>;
const meta = (org: Org) => dynamo.get(`ORG#${org.orgId}`, "META")!;
const state = async (org: Org) => (await as(org.owner, "GET", "/billing")).body.state as string;
const night = (now = Date.now()) => lookAtBilling(stripeSettings(), now, Date.now() + 60_000);
const history = (org: Org) => dynamo.all().filter((item) => item.PK === `ORG#${org.orgId}` && String(item.SK).startsWith("ACTIVITY#")).map((item) => item.action);
const tell = (type: string, object: Record<string, unknown>, options = {}) => call("POST", "/stripe/messages", stripe.message(type, object, options));

// A business that just signed up, with one store unless told otherwise
function signUp(label: string, stores = 1): Org {
  const org = seedOrg(label);
  const { billingStartedAt: _, ...rest } = meta(org);
  dynamo.put(rest as never);
  for (let count = 0; count < stores; count += 1) seedStore(org, { name: `Store ${count + 1}` });
  return org;
}
async function cardPageFor(org: Org, abn = ABN): Promise<string> {
  const reply = await post(org, "/card", { abn });
  assert.equal(reply.status, 200, reply.text);
  return new URL(reply.body.url).searchParams.get("session")!;
}
async function addCard(org: Org, abn = ABN, fingerprint = "print-1") {
  const sessionId = await cardPageFor(org, abn);
  stripe.typeCard(sessionId, fingerprint);
  return post(org, "/card/done", { sessionId });
}
async function choose(org: Org, plan = "monthly", stores = 1) {
  return post(org, "/plan", { plan, cents: (plan === "monthly" ? 5900 : 59000) * stores });
}
// In the past, so the trial is over without moving our own clock
function endTrial(org: Org, daysAgo = 1): void {
  dynamo.put({ ...billing(org), trialEndsAt: new Date(Date.now() - daysAgo * DAY).toISOString() } as never);
}
async function paying(label: string, plan = "monthly", stores = 1): Promise<Org> {
  const org = signUp(label, stores);
  await addCard(org);
  endTrial(org);
  const reply = await choose(org, plan, stores);
  assert.equal(reply.status, 200, reply.text);
  return org;
}

function eachTime(): void {
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    w = buildWorld();
    sent = [];
    useMailer(async (to, words) => void sent.push({ to, words }));
  });
  afterEach(() => useMailer(null));
}
const quiet = () => afterEach(() => assert.deepEqual(takeErrors(), []));

describe("starting a trial", () => {
  eachTime();
  quiet();

  it("asks for a card before anything can be made, and lets the owner look, agree and leave", async () => {
    const org = signUp("new", 0);
    const refused = await as(org.owner, "POST", "/stores", newStore("First"));
    assert.deepEqual([refused.status, refused.body.cardNeeded], [403, true]);
    assert.equal((await as(org.owner, "GET", "/stores")).status, 200);
    assert.equal((await as(org.owner, "GET", "/me")).body.billing.state, "needsCard");
    assert.equal((await as(org.owner, "PATCH", "/me/settings", { showTips: true })).status, 200);
    assert.equal((await addCard(org)).body.state, "trial");
    assert.equal((await as(org.owner, "POST", "/stores", newStore("First"))).status, 201);
  });

  it("starts five free months the day the card is saved, takes no money, and keeps no card number", async () => {
    const org = signUp("new");
    const reply = await addCard(org);
    assert.equal(reply.body.trialEndsAt, trialEndsAt(billing(org).trialStartedAt));
    assert.deepEqual(reply.body.card, { brand: "visa", last4: "4242", expMonth: 8, expYear: 2032 });
    assert.deepEqual(stripe.invoices, []);
    assert.doesNotMatch(JSON.stringify(dynamo.all()), /4242424242424242|print-1/);
    // The address of an old card page changes nothing
    const first = billing(org).trialEndsAt;
    const session = [...stripe.sessions.keys()][0]!;
    assert.equal((await post(org, "/card/done", { sessionId: session })).status, 200);
    assert.equal(billing(org).trialEndsAt, first);
    assert.equal((await post(org, "/card", { abn: OTHER_ABN })).status, 409);
  });

  it("starts it from Stripe's message when the owner closed the window, and only once when both arrive", async () => {
    const org = signUp("new");
    const sessionId = await cardPageFor(org);
    // The page isn't finished
    assert.equal((await post(org, "/card/done", { sessionId })).status, 409);
    stripe.typeCard(sessionId, "print-1");
    const customer = stripe.sessions.get(sessionId)!.customer;
    // Stripe also says the customer changed, which must not get in the way
    const all = await Promise.all([tell("customer.updated", { id: customer }), tell("checkout.session.completed", { id: sessionId, customer }), post(org, "/card/done", { sessionId })]);
    assert.deepEqual(all.map((reply) => reply.status), [200, 200, 200]);
    assert.equal(await state(org), "trial");
    assert.equal(dynamo.all().filter((item) => String(item.PK).startsWith("TRIALUSED#")).length, 3);
  });

  it("a customer.updated message before the card is finished doesn't stop the trial starting", async () => {
    const org = signUp("new");
    const sessionId = await cardPageFor(org);
    await tell("customer.updated", { id: stripe.sessions.get(sessionId)!.customer });
    stripe.typeCard(sessionId, "print-1");
    assert.equal((await post(org, "/card/done", { sessionId })).body.state, "trial");
  });

  it("gives one trial for each ABN, email and card, and offers a plan instead", async () => {
    await addCard(signUp("first"), ABN, "print-1");
    const sameAbn = signUp("second");
    assert.equal((await addCard(sameAbn, ABN, "print-2")).body.state, "trialUsed");
    const sameCard = signUp("third");
    assert.equal((await addCard(sameCard, OTHER_ABN, "print-1")).body.state, "trialUsed");
    assert.equal((await as(sameCard.owner, "POST", "/stores", newStore("Sneaky"))).status, 403);
    // Neither attempt used up anything of theirs
    assert.equal((await addCard(signUp("fourth"), OTHER_ABN, "print-2")).body.state, "trial");
    // A plan lets them in, and is paid today
    const paid = await choose(sameCard);
    assert.deepEqual([paid.status, paid.body.state], [200, "paying"]);
    assert.deepEqual(stripe.paid(billing(sameCard).customerId), [5900]);
    assert.equal((await as(sameCard.owner, "POST", "/stores", newStore("Welcome"))).status, 201);
  });

  it("refuses an ABN that isn't one, someone else's card page, and every other role", async () => {
    const org = signUp("new");
    for (const abn of ["", "123", "51 824 753 557", 5, null]) assert.equal((await post(org, "/card", { abn })).status, 400);
    const theirs = await cardPageFor(org);
    stripe.typeCard(theirs, "print-1");
    const other = signUp("other");
    await cardPageFor(other, OTHER_ABN);
    assert.equal((await post(other, "/card/done", { sessionId: theirs })).status, 409);
    assert.equal(await state(other), "needsCard");
    for (const sessionId of ["", "cs_../customers", "cs_nope", 4]) assert.ok([400, 409].includes((await post(org, "/card/done", { sessionId })).status));
    for (const who of [w.managerA1, w.staffLoginA]) {
      for (const [method, path] of [["GET", ""], ["POST", "/card"], ["POST", "/card/done"], ["POST", "/plan"], ["POST", "/stop"], ["POST", "/keep"], ["POST", "/pay"], ["POST", "/refresh"], ["POST", "/portal"]] as const) assert.equal((await as(who, method, `/billing${path}`, method === "POST" ? {} : undefined)).status, 403, path);
      assert.equal((await as(who, "GET", "/me")).body.billing, null);
    }
  });
});

describe("choosing, changing and stopping a plan", () => {
  eachTime();
  quiet();

  it("chosen in the trial keeps the free time, and is first paid when the trial ends", async () => {
    const org = signUp("new", 2);
    await addCard(org);
    const reply = await choose(org, "monthly", 2);
    assert.deepEqual([reply.status, reply.body.state, reply.body.plan.stores], [200, "chosen", 2]);
    const customer = billing(org).customerId;
    assert.deepEqual(stripe.paid(customer), []);
    assert.equal(Math.floor(Date.parse(reply.body.plan.paidUntil) / 1000), Math.floor(Date.parse(reply.body.trialEndsAt) / 1000));
    // Called off: never charged, and the trial goes on
    assert.equal((await post(org, "/stop")).body.state, "trial");
      await choose(org, "yearly", 2);
    stripe.advance(Date.parse(billing(org).trialEndsAt) + DAY);
    assert.deepEqual(stripe.paid(customer), [118000]);
    const agreed = dynamo.all().filter((item) => String(item.SK).startsWith("PLANAGREED#"));
    assert.deepEqual(agreed.map((item) => [item.email, item.price]).sort(), [[org.owner.email, "$1,180 a year"], [org.owner.email, "$118 a month"]]);
  });

  it("never starts two plans from a double tap, two tabs or a lost answer", async () => {
    const org = signUp("new");
    await addCard(org);
    endTrial(org);
    stripe.slowMs = 60;
    const both = await Promise.all([choose(org), choose(org), choose(org, "yearly")]);
    stripe.slowMs = 0;
    assert.deepEqual(both.map((reply) => reply.status).sort(), [200, 409, 409]);
    assert.equal(stripe.plans.length, 1);
    assert.equal(stripe.paid(billing(org).customerId).length, 1);

    const second = signUp("second");
    await addCard(second, OTHER_ABN, "print-2");
    endTrial(second);
    stripe.trouble(/^POST \/subscriptions$/, "lostAfter");
    const lost = await choose(second);
    assert.equal(lost.status, 409);
    assert.match(lost.body.error, /didn't answer/);
    assert.equal(takeErrors().length, 1);
    // Straight away is too soon, and after that the one that started is found
    assert.equal((await choose(second)).status, 409);
    dynamo.put({ ...billing(second), planBusyUntil: Date.now() - PLAN_HOLD_MS } as never);
    assert.equal((await choose(second)).body.state, "paying");
    assert.deepEqual(stripe.paid(billing(second).customerId), [5900]);
  });

  it("takes only the price on the owner's screen", async () => {
    const org = signUp("new", 2);
    await addCard(org);
    for (const cents of [5900, 11801, 0, -1, "11800", null]) assert.equal((await post(org, "/plan", { plan: "monthly", cents })).status, 409);
    for (const plan of ["weekly", null, 1]) assert.equal((await post(org, "/plan", { plan, cents: 11800 })).status, 400);
    assert.equal(stripe.plans.length, 0);
  });

  it("says why when the bank says no, charges nothing, and lets them try again at once", async () => {
    const org = signUp("new");
    await addCard(org);
    endTrial(org);
    stripe.declineEverything(billing(org).customerId, "insufficient_funds");
    const reply = await choose(org);
    assert.equal(reply.status, 402);
    assert.match(reply.body.error, /isn't enough money.*haven't been charged/);
    assert.doesNotMatch(reply.text, /never shown/);
    stripe.declineEverything(billing(org).customerId, undefined);
    assert.equal((await choose(org)).body.state, "paying");
  });

  it("changes between monthly and yearly when the time paid for runs out, with nothing to pay now", async () => {
    const org = await paying("new", "monthly");
    const until = billing(org).plan.paidUntil;
    let reply = await choose(org, "yearly");
    assert.deepEqual([reply.body.state, reply.body.plan.kind, reply.body.plan.nextKind, reply.body.plan.paidUntil], ["paying", "monthly", "yearly", until]);
    // Called off, then chosen again. Stripe hears of it only in the last days.
    assert.equal((await choose(org, "monthly")).body.plan.nextKind, null);
    await choose(org, "yearly");
    await night(Date.parse(until) - 5 * DAY);
    assert.equal(billing(org).plan.kind, "monthly");
    await night(Date.parse(until) - 2 * DAY);
    reply = await as(org.owner, "GET", "/billing");
    assert.deepEqual([reply.body.plan.kind, reply.body.plan.paidUntil], ["yearly", until]);
    const customer = billing(org).customerId;
    assert.deepEqual(stripe.paid(customer), [5900]);
    assert.equal(reply.body.plan.nextKind, null);
    stripe.advance(Date.parse(until) + DAY);
    assert.deepEqual(stripe.paid(customer), [5900, 59000]);
    // The same plan again is no change
    await post(org, "/refresh");
    assert.equal((await choose(org, "yearly")).status, 200);
    assert.deepEqual(stripe.paid(customer), [5900, 59000]);
  });

  it("stopping keeps the time paid for, can be undone, and then closes the account with no more payments", async () => {
    const org = await paying("new");
    const until = Date.parse(billing(org).plan.paidUntil);
    assert.equal((await post(org, "/stop")).body.state, "stopping");
    assert.equal((await post(org, "/stop")).status, 200);
    assert.equal((await choose(org)).status, 409);
    assert.equal((await post(org, "/keep")).body.state, "paying");
    await post(org, "/stop");
    assert.deepEqual(await night(), { looked: 1, emailed: 0, closed: 0, unfinished: 0 });
    stripe.advance(until + DAY);
    assert.equal((await night(until + DAY)).closed, 1);
    assert.ok(meta(org).closedAt);
    assert.deepEqual(stripe.paid(billing(org).customerId), [5900]);
    assert.deepEqual(sent, []);
    assert.deepEqual(history(org).sort(), ["account.closeUnpaid", "plan.choose", "plan.keep", "plan.stop", "plan.stop"]);
  });

  it("opens Stripe's page for receipts and the card, for their own business", async () => {
    const org = signUp("new");
    assert.equal((await post(org, "/portal", { only: null })).status, 409);
    await addCard(org);
    for (const only of ["card", null]) {
      assert.equal((await post(org, "/portal", { only })).status, 200);
      assert.deepEqual([stripe.lastPortal!.customer, stripe.lastPortal!.flow], [billing(org).customerId, only === "card" ? "payment_method_update" : null]);
    }
    assert.equal(stripe.configurations.length, 1);
    assert.equal((await post(org, "/portal", { only: "x" })).status, 400);
    stripe.changeCard(billing(org).customerId, "print-9", { brand: "mastercard", last4: "4444" });
    assert.equal((await post(org, "/refresh")).body.card.last4, "4444");
  });
});

describe("stores on a plan", () => {
  eachTime();

  it("adds and takes off a store for the days left", async () => {
    const org = await paying("new", "yearly");
    const added = await as(org.owner, "POST", "/stores", newStore("Second"));
    assert.equal(added.status, 201);
    const customer = billing(org).customerId;
    assert.equal(billing(org).plan.stores, 2);
    const [, extra] = stripe.paid(customer);
    assert.ok(extra! > 58900 && extra! <= 59000);
    const id = added.body.storeId;
    await as(org.owner, "POST", `/stores/${id}/remove`, {});
    assert.equal(billing(org).plan.stores, 1);
    assert.ok(stripe.customers.get(customer)!.credit > 58900);
    await as(org.owner, "POST", `/stores/${id}/restore`, {});
    assert.equal(billing(org).plan.stores, 2);
    assert.deepEqual(takeErrors(), []);
  });

  it("a store taken off after changing plan still gets its days back", async () => {
    const org = await paying("new", "yearly", 3);
    assert.equal((await choose(org, "monthly", 3)).body.plan.nextKind, "monthly");
    const [store] = (await as(org.owner, "GET", "/stores")).body.stores ?? (await as(org.owner, "GET", "/stores")).body;
    await as(org.owner, "POST", `/stores/${store.storeId}/remove`, {});
    assert.ok(stripe.customers.get(billing(org).customerId)!.credit > 58900);
    assert.deepEqual(takeErrors(), []);
  });

  it("stores added to a plan that is stopping are paid for too", async () => {
    const org = await paying("new", "yearly");
    await post(org, "/stop");
    assert.equal((await as(org.owner, "POST", "/stores", newStore("Second"))).status, 201);
    assert.deepEqual([billing(org).plan.stores, billing(org).plan.stopping], [2, true]);
    assert.equal(stripe.paid(billing(org).customerId).length, 2);
    assert.deepEqual(takeErrors(), []);
  });

  it("still saves the store when Stripe is down, and the night puts the plan right", async () => {
    const org = await paying("new");
    stripe.trouble(/^POST \/subscriptions\//, "serverError");
    assert.equal((await as(org.owner, "POST", "/stores", newStore("Second"))).status, 201);
    assert.equal(billing(org).plan.stores, 1);
    assert.equal(takeErrors().length, 1);
    await night();
    assert.equal(billing(org).plan.stores, 2);
  });
});

describe("a payment that fails", () => {
  eachTime();
  quiet();

  async function failed(): Promise<{ org: Org; at: number }> {
    const org = await paying("new");
    const customer = billing(org).customerId;
    stripe.declineEverything(customer, "expired_card");
    stripe.advance(Date.parse(billing(org).plan.paidUntil) + 2 * 3600_000);
    assert.equal((await tell("invoice.payment_failed", { id: "in_1", customer })).status, 200);
    return { org, at: Date.parse(billing(org).failedSince) };
  }

  it("keeps everything working, emails once, and can be paid with another card", async () => {
    const { org, at } = await failed();
    const view = (await as(org.owner, "GET", "/billing")).body;
    assert.deepEqual([view.state, Date.parse(view.payBy)], ["failed", at + 14 * DAY]);
    assert.equal((await as(org.owner, "POST", "/stores", newStore("Still open"))).status, 201);
    await night(at + 1000);
    await night(at + DAY);
    assert.deepEqual(sent.map((one) => [one.to, one.words.subject]), [[org.owner.email, "Your Eebra payment didn't go through"]]);
    const no = await post(org, "/pay");
    assert.equal(no.status, 402);
    assert.match(no.body.error, /expired/);
    assert.equal((await choose(org, "yearly", 2)).status, 409);
    stripe.changeCard(billing(org).customerId, "print-2");
    assert.equal((await post(org, "/pay")).body.state, "paying");
    assert.equal(billing(org).failedSince, null);
    assert.equal((await night(at + 20 * DAY)).closed, 0);
  });

  it("closes after 14 days with the plan ended first, even if Stripe gave up sooner, and a plan opens it again", async () => {
    const { org, at } = await failed();
    await night(at + 1000);
    stripe.giveUp(billing(org).customerId);
    assert.equal((await night(at + 13 * DAY)).closed, 0);
    assert.equal(meta(org).closedAt, undefined);
    assert.equal((await night(at + 14 * DAY + 2000)).closed, 1);
    assert.equal(stripe.plans.every((plan) => plan.status === "canceled"), true);
    const reopen = await as(org.owner, "POST", "/account/reopen", {});
    assert.equal(reopen.status, 409);
    stripe.changeCard(billing(org).customerId, "print-2");
    await post(org, "/refresh");
    const back = await choose(org);
    assert.deepEqual([back.status, back.body.state, back.body.closed], [200, "paying", false], back.text);
    assert.equal(meta(org).closedAt, undefined);
    assert.equal((await as(org.owner, "POST", "/stores", newStore("Back"))).status, 201);
  });
});

describe("a trial that ends with no plan", () => {
  eachTime();
  quiet();

  it("emails 14 days before and again near the end, closes, and never charges the card", async () => {
    const org = signUp("new");
    await addCard(org);
    const end = Date.parse(billing(org).trialEndsAt);
    await night(end - 16 * DAY);
    assert.equal(sent.length, 0);
    for (const days of [15, 13, 4, 3, 2, 1]) await night(end - days * DAY);
    assert.match(sent[0]!.words.subject, /^Your Eebra trial ends on /);
    assert.match(sent[1]!.words.subject, /^Your Eebra trial is about to end/);
    assert.deepEqual(sent.map((one) => one.to), [org.owner.email, org.owner.email]);
    assert.equal(sent.length, 2);
    dynamo.put({ ...billing(org), trialEndsAt: new Date(Date.now() - DAY).toISOString(), emailed: { trialSoon: new Date(Date.now() - 15 * DAY).toISOString(), trialLast: new Date().toISOString() } } as never);
    assert.equal((await night()).closed, 1);
    assert.deepEqual(stripe.invoices, []);
    assert.equal((await as(org.owner, "GET", "/me")).body.billing.state, "over");
    assert.equal((await as(org.owner, "GET", "/stores")).status, 200);
    // Records stay open to them, nothing else, and a plan brings it all back
    assert.equal((await as(org.owner, "POST", "/stores", newStore("x"))).status, 403);
    assert.equal((await as(org.owner, "POST", "/account/reopen", {})).status, 409);
    assert.equal((await choose(org)).body.closed, false);
    assert.equal(meta(org).closedAt, undefined);
    assert.equal(billing(org).opensWithPlan, undefined);
  });

  it("a late email moves the end of the trial, so the day it names is the day a plan is first paid", async () => {
    const org = signUp("new");
    await addCard(org);
    dynamo.put({ ...billing(org), trialEndsAt: new Date(Date.now() + 5 * DAY).toISOString() } as never);
    await night();
    const end = Date.parse(billing(org).trialEndsAt);
    assert.ok(Math.abs(end - Date.now() - 14 * DAY) < 60_000);
    const plan = await choose(org);
    assert.deepEqual([plan.body.state, Math.floor(Date.parse(plan.body.plan.paidUntil) / 1000)], ["chosen", Math.floor(end / 1000)]);
  });

  it("never closes anyone who couldn't be emailed", async () => {
    const org = signUp("new");
    await addCard(org);
    useMailer(null);
    const end = Date.parse(billing(org).trialEndsAt);
    assert.deepEqual(await night(end + 100 * DAY), { looked: 1, emailed: 0, closed: 0, unfinished: 0 });
    useMailer(async () => {
      throw new Error("Amazon said no to owner@example.com");
    });
    assert.deepEqual(await night(end + 100 * DAY), { looked: 1, emailed: 0, closed: 0, unfinished: 1 });
    const [line] = takeErrors();
    assert.doesNotMatch(line!, /@/);
    assert.equal(meta(org).closedAt, undefined);
  });

  it("opens the account again even when the answer about the new plan was lost", async () => {
    const org = signUp("new");
    await addCard(org);
    dynamo.put({ ...billing(org), trialEndsAt: new Date(Date.now() - DAY).toISOString(), emailed: { trialSoon: new Date(Date.now() - 15 * DAY).toISOString() } } as never);
    // Both emails are due in the same night at most one at a time
    await night();
    assert.ok(meta(org).closedAt);
    stripe.trouble(/^POST \/subscriptions$/, "lostAfter");
    assert.equal((await choose(org)).status, 409);
    takeErrors();
    assert.ok(meta(org).closedAt);
    await tell("invoice.paid", { id: "in_1", customer: billing(org).customerId });
    assert.equal(meta(org).closedAt, undefined);
    assert.equal(await state(org), "paying");
  });
});

describe("closing the account with a plan", () => {
  eachTime();

  const close = (org: Org) => as(org.owner, "POST", "/account/close", { confirmEmail: org.owner.email, hasRecords: true });

  it("stops the payments first, and stays open if it can't", async () => {
    const org = await paying("new");
    stripe.trouble(/^POST \/subscriptions\//, "lostBefore");
    const refused = await close(org);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /still open/);
    assert.equal(meta(org).closedAt, undefined);
    assert.equal(takeErrors().length, 1);
    assert.equal((await close(org)).status, 200);
    const until = Date.parse(billing(org).plan.paidUntil);
    // The time already paid for is still theirs
    assert.equal((await as(org.owner, "POST", "/account/reopen", {})).status, 200);
    assert.equal(await state(org), "stopping");
    await close(org);
    stripe.advance(until + DAY);
    assert.deepEqual(stripe.paid(billing(org).customerId), [5900]);
    assert.deepEqual(takeErrors(), []);
  });

  it("asks Stripe what is running, so a lost answer never leaves a closed account paying", async () => {
    // Keep my plan reached Stripe, but the answer never came back
    const kept = await paying("kept");
    await post(kept, "/stop");
    stripe.trouble(/^POST \/subscriptions\//, "lostAfter");
    assert.equal((await post(kept, "/keep")).status, 409);
    assert.equal(billing(kept).plan.stopping, true);
    assert.equal((await close(kept)).status, 200);
    // The same for a plan that started
    const chosen = signUp("chosen");
    await addCard(chosen, OTHER_ABN, "print-2");
    endTrial(chosen);
    stripe.trouble(/^POST \/subscriptions$/, "lostAfter");
    assert.equal((await choose(chosen)).status, 409);
    assert.equal((await close(chosen)).status, 200);
    takeErrors();
    stripe.advance(Date.now() + 70 * DAY);
    for (const org of [kept, chosen]) assert.deepEqual(stripe.paid(billing(org).customerId), [5900]);
  });

  it("stops a plan that turns up on a closed account, that night or when Stripe says", async () => {
    for (const [label, look] of [["night", () => night()], ["message", (org: Org) => tell("invoice.paid", { customer: billing(org).customerId })]] as const) {
      const org = await paying(label);
      dynamo.put({ ...meta(org), closedAt: new Date().toISOString() } as never);
      await look(org);
      assert.equal(stripe.plans.every((plan) => plan.stopping || plan.status === "canceled"), true, label);
      resetWorld();
    }
  });

  it("stopping in the hour before a renewal is charged takes nothing", async () => {
    const org = await paying("new");
    stripe.advance(Date.parse(billing(org).plan.paidUntil) + 600_000);
    // The change of plan can't hide the bill either
    assert.equal((await choose(org, "yearly")).status, 409);
    assert.equal((await post(org, "/stop")).body.plan, null);
    stripe.advance(Date.now() + 90 * DAY);
    assert.deepEqual(stripe.paid(billing(org).customerId), [5900]);
    assert.deepEqual(takeErrors(), []);
  });

  it("a failed payment can't be hidden by changing plan before the message arrives", async () => {
    const org = await paying("new");
    stripe.declineEverything(billing(org).customerId, "expired_card");
    stripe.advance(Date.parse(billing(org).plan.paidUntil) + DAY);
    assert.equal((await choose(org, "yearly")).status, 409);
    assert.equal(await state(org), "failed");
    // Found by the night, it is emailed once
    await night();
    await night(Date.now() + DAY);
    assert.equal(sent.length, 1);
  });

  it("a fault at Stripe while adding a card can be tried again soon after", async () => {
    const org = signUp("new");
    stripe.trouble(/^POST \/customers$/, "serverError");
    assert.equal((await post(org, "/card", { abn: ABN })).status, 409);
    takeErrors();
    const real = Date.now;
    Date.now = () => real() + 11 * 60_000;
    try {
      assert.equal((await post(org, "/card", { abn: ABN })).status, 200);
    } finally {
      Date.now = real;
    }
  });

  it("in the trial it ends the plan, and opening again gives back the rest of the trial", async () => {
    const org = signUp("new");
    await addCard(org);
    await choose(org);
    await close(org);
    assert.equal(stripe.plans[0]!.status, "canceled");
    assert.equal((await as(org.owner, "POST", "/account/reopen", {})).status, 200);
    assert.equal(await state(org), "trial");
  });

  it("deleting it removes the card at Stripe and every name, but still knows it had a trial for two years", async () => {
    const org = await paying("new");
    const customer = billing(org).customerId;
    await close(org);
    const later = Date.now() + 91 * DAY;
    stripe.trouble(/^DELETE \/customers/, "serverError");
    assert.equal((await deleteClosedAccounts(later, Date.now() + 60_000)).unfinished, 1);
    assert.equal(takeErrors().length, 1);
    assert.equal((await deleteClosedAccounts(later, Date.now() + 60_000)).deleted, 1);
    assert.equal(stripe.customers.has(customer), false);
    const left = dynamo.all().filter((item) => item.PK !== "DELETEDACCOUNTS" && JSON.stringify(item).includes(org.orgId));
    assert.deepEqual(left, []);
    const notes = dynamo.all().filter((item) => String(item.PK).startsWith("TRIALUSED#"));
    assert.equal(notes.length, 3);
    assert.doesNotMatch(JSON.stringify(notes), /51824753556|example\.com|print-1/);
    assert.equal((await addCard(signUp("again"), ABN, "print-7")).body.state, "trialUsed");
    await night(later + 700 * DAY);
    assert.equal((await addCard(signUp("still"), ABN, "print-8")).body.state, "trialUsed");
    await night(later + 740 * DAY);
    assert.equal((await addCard(signUp("forgotten"), ABN, "print-9")).body.state, "trial");
  });
});

describe("messages from Stripe", () => {
  eachTime();
  quiet();

  it("believes only what Stripe signed, just now, and byte for byte", async () => {
    const org = await paying("new");
    const customer = billing(org).customerId;
    const before = stripe.calls.length;
    const good = stripe.message("invoice.paid", { customer });
    const bad = [
      stripe.message("invoice.paid", { customer }, { secret: "whsec_other" }),
      stripe.message("invoice.paid", { customer }, { at: Date.now() - 10 * 60_000 }),
      { ...good, rawBody: good.rawBody.replace("paid", "PAID") },
      { ...good, headers: {} },
      { ...good, headers: { "stripe-signature": good.headers["stripe-signature"]!.replace("v1=", "v0=") } },
      { ...good, headers: { "stripe-signature": "t=,v1=,=,," } },
    ];
    for (const message of bad) assert.equal((await call("POST", "/stripe/messages", message)).status, 401);
    assert.equal(stripe.calls.length, before);
    assert.equal((await call("POST", "/stripe/messages", good)).status, 200);
    // The same one twice, one about nothing we follow, and one about a customer that isn't ours
    assert.equal((await call("POST", "/stripe/messages", good)).status, 200);
    for (const [type, object] of [["charge.refunded", { customer }], ["invoice.paid", { customer: "cus_nobody" }], ["invoice.paid", {}]] as const) assert.equal((await tell(type, object)).status, 200);
  });

  it("asks Stripe to send it again when something failed", async () => {
    const org = await paying("new");
    stripe.trouble(/^GET \/subscriptions/, "serverError");
    assert.equal((await tell("invoice.paid", { customer: billing(org).customerId })).status, 500);
    assert.equal(takeErrors().length, 1);
  });
});

describe("billing switched off", () => {
  eachTime();
  quiet();

  it("asks nobody for a card, shows nothing and closes nothing", async () => {
    const key = process.env.STRIPE_SECRET_KEY;
    try {
      for (const value of ["", "off"]) {
        process.env.STRIPE_SECRET_KEY = value;
        const org = signUp(`off${value}`);
        assert.equal((await as(org.owner, "POST", "/stores", newStore("Free"))).status, 201);
        assert.equal((await as(org.owner, "GET", "/me")).body.billing, null);
        assert.equal((await as(org.owner, "GET", "/billing")).status, 404);
        assert.equal((await tell("invoice.paid", { customer: "cus_1" })).status, 401);
        assert.deepEqual(await night(Date.now() + 900 * DAY), { looked: 0, emailed: 0, closed: 0, unfinished: 0 });
      }
      assert.deepEqual(stripe.calls, []);
    } finally {
      process.env.STRIPE_SECRET_KEY = key;
    }
  });
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { abnWords, billingStateOf, billingViewOf, cardExpired, cardWords, closesAt, dollars, emailDue, planCents, pricePhrase, priceWorking, readAbn, trialNoteForgottenAt, YEARLY_SAVING_CENTS, type BillingRecord, type SavedPlan } from "./billing.ts";
import { billingEmail } from "./billing-emails.ts";

const DAY = 864e5;
const END = "2027-06-25T04:00:00.000Z";
const end = Date.parse(END);
const iso = (at: number) => new Date(at).toISOString();
const plan: SavedPlan = { kind: "monthly", stores: 2, subscriptionId: "sub_1", itemId: "si_1", paidUntil: END, stopping: false };
const card = { id: "pm_1", brand: "visa", last4: "4242", expMonth: 8, expYear: 2029 };
const record = (more: Partial<BillingRecord> = {}): BillingRecord => ({ PK: "ORG#1", SK: "BILLING", GSI1PK: "BILLING", GSI1SK: "1", orgId: "1", ownerEmail: "o@example.com", abn: "51824753556", customerId: "cus_1", card, trialEndsAt: END, ...more });

test("prices are $59 a month and $590 a year for each store, and explain themselves", () => {
  assert.deepEqual([planCents("monthly", 1), planCents("monthly", 2), planCents("yearly", 3)], [5900, 11800, 177000]);
  assert.equal(planCents("monthly", 0), 5900);
  assert.deepEqual([pricePhrase("yearly", 2), priceWorking("yearly", 2), priceWorking("monthly", 1)], ["$1,180 a year", "2 stores × $590", "1 store × $59"]);
  assert.equal(YEARLY_SAVING_CENTS, 11800);
  assert.equal(dollars(2905), "$29.05");
});

test("an ABN is checked the way the Tax Office does", () => {
  assert.equal(readAbn("51 824 753 556"), "51824753556");
  assert.equal(abnWords("51824753556"), "51 824 753 556");
  for (const wrong of ["51 824 753 557", "5182475355", "", "00000000000", "abcdefghijk", 51824753556, null, "1".repeat(5000)]) assert.equal(readAbn(wrong), null);
});

test("where a business stands", () => {
  const at = end - DAY;
  const state = (more: Partial<BillingRecord>, now = at) => billingStateOf(record(more), now);
  assert.equal(billingStateOf(null, at), "needsCard");
  assert.equal(state({ trialEndsAt: undefined, card: null }), "needsCard");
  assert.equal(state({ trialEndsAt: undefined, trialRefused: true }), "trialUsed");
  assert.equal(state({}), "trial");
  assert.equal(state({}, end), "over");
  assert.equal(state({ plan }), "chosen");
  assert.equal(state({ plan }, end), "paying");
  assert.equal(state({ plan: { ...plan, stopping: true } }, end), "stopping");
  assert.equal(state({ plan, failedSince: iso(end) }, end + 1), "failed");
  assert.equal(state({ planEndedAt: iso(end) }, end + 1), "over");
  // A plan called off in the trial leaves the trial as it was
  assert.equal(state({ planEndedAt: iso(at - DAY) }), "trial");
});

test("the trial never closes before its email has been out for 14 days", () => {
  assert.equal(closesAt(record()), null);
  // Looked at once a night, so it goes a day early to never be late
  assert.equal(emailDue(record(), end - 15 * DAY - 1), null);
  assert.equal(emailDue(record(), end - 15 * DAY), "trialSoon");
  const onTime = record({ emailed: { trialSoon: iso(end - 14 * DAY) } });
  assert.equal(closesAt(onTime), end);
  assert.equal(emailDue(onTime, end - 4 * DAY), null);
  assert.equal(emailDue(onTime, end - 3 * DAY), "trialLast");
  assert.equal(emailDue(record({ emailed: { ...onTime.emailed, trialLast: iso(end) } }), end), null);
  // Sent 5 days late, so it closes 5 days later, and both emails say so
  const late = record({ emailed: { trialSoon: iso(end - 9 * DAY) } });
  assert.equal(closesAt(late), end + 5 * DAY);
  assert.equal(emailDue(late, end + DAY), null);
  assert.equal(emailDue(late, end + 2 * DAY), "trialLast");
  assert.match(billingEmail("trialSoon", record(), "https://x.au/", end - 9 * DAY).subject, /Wednesday 30 June 2027/);
  assert.match(billingEmail("trialLast", late, "https://x.au", end + 2 * DAY).text, /closes on Wednesday 30 June 2027/);
});

test("with a plan there is nothing to email or close, until a payment fails", () => {
  assert.deepEqual([emailDue(record({ plan }), end + DAY), closesAt(record({ plan }))], [null, null]);
  const failedSince = iso(end);
  const failed = record({ plan, failedSince });
  assert.deepEqual([emailDue(failed, end), closesAt(failed)], ["paymentFailed", null]);
  // The email about an earlier failure doesn't count for this one
  assert.equal(emailDue(record({ plan, failedSince, emailed: { paymentFailed: iso(end - DAY) } }), end), "paymentFailed");
  const told = record({ plan, failedSince, emailed: { paymentFailed: iso(end + DAY) } });
  assert.deepEqual([emailDue(told, end + 2 * DAY), closesAt(told)], [null, end + 15 * DAY]);
  // Even if Stripe gave up on it sooner
  assert.equal(closesAt({ ...told, plan: null, planEndedAt: iso(end + 3 * DAY) }), end + 15 * DAY);
  assert.equal(billingViewOf(told, 2, false, end + 2 * DAY).payBy, iso(end + 15 * DAY));
});

test("a plan the owner stopped closes the account on the day it runs out, but never cuts the trial short", () => {
  assert.equal(closesAt(record({ planEndedAt: iso(end + 60 * DAY) })), end + 60 * DAY);
  assert.equal(closesAt(record({ planEndedAt: iso(end - 60 * DAY) })), null);
  // And nobody who paid for months is told their trial is ending
  assert.equal(emailDue(record({ planEndedAt: iso(end + 60 * DAY) }), end + 61 * DAY), null);
});

test("the owner's page gets no Stripe codes", () => {
  const view = JSON.stringify(billingViewOf(record({ plan, trialNotes: ["secret"] }), 2, false, end));
  assert.doesNotMatch(view, /sub_|si_|pm_|cus_|secret|o@example/);
});

test("cards and dates read as people say them", () => {
  assert.equal(cardWords(card), "Visa ending 4242");
  assert.equal(cardWords({ brand: "new", last4: "1111" }), "Card ending 1111");
  assert.deepEqual([cardExpired(card, Date.UTC(2029, 7, 31)), cardExpired(card, Date.UTC(2029, 8, 1))], [false, true]);
  assert.equal(trialNoteForgottenAt(Date.parse("2028-02-29T00:00:00.000Z")), "2030-03-01T00:00:00.000Z");
});

test("the emails say the price, the day, and that doing nothing costs nothing", () => {
  const email = billingEmail("trialSoon", record(), "https://x.au/", end - 14 * DAY);
  for (const words of [email.text, email.html]) {
    assert.match(words, /\$59 a month per store, or \$590 a year/);
    assert.match(words, /Friday 25 June 2027/);
    assert.match(words, /won't be charged/);
    assert.match(words, /https:\/\/x\.au\/billing/);
    assert.doesNotMatch(words, /GST|undefined|NaN/);
  }
  assert.match(billingEmail("paymentFailed", record({ plan }), "https://x.au", end).text, /\$118 a month.*still works.*Friday 9 July 2027/s);
});

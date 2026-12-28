import { test } from "node:test";
import assert from "node:assert/strict";
import { closedLongEnough, daysUntilDeleted, deletesAt, emailMatches, trialEndsAt } from "./account-closing.ts";

const CLOSED = "2027-01-10T03:00:00.000Z";

test("a closed account is deleted 90 days on, to the moment", () => {
  assert.equal(deletesAt(CLOSED), "2027-04-10T03:00:00.000Z");
  assert.ok(CLOSED > closedLongEnough(Date.parse("2027-04-10T02:59:59.999Z")));
  assert.ok(CLOSED <= closedLongEnough(Date.parse("2027-04-10T03:00:00.000Z")));
});

test("days left round up and never go below 0", () => {
  assert.equal(daysUntilDeleted(CLOSED, Date.parse(CLOSED)), 90);
  assert.equal(daysUntilDeleted(CLOSED, Date.parse(CLOSED) + 1), 90);
  assert.equal(daysUntilDeleted(CLOSED, Date.parse(CLOSED) - 60_000), 90, "a computer whose clock is behind");
  assert.equal(daysUntilDeleted(CLOSED, Date.parse("2027-04-10T02:00:00.000Z")), 1);
  assert.equal(daysUntilDeleted(CLOSED, Date.parse("2027-05-01T00:00:00.000Z")), 0);
});

test("the typed email matches whatever its capitals or spaces, and nothing else does", () => {
  assert.ok(emailMatches(" Boss@Example.com ", "boss@example.com"));
  for (const typed of ["", "boss", "boss@example.co", null, undefined, 5, ["boss@example.com"]]) assert.ok(!emailMatches(typed, "boss@example.com"));
  assert.ok(!emailMatches("", ""));
});

test("the trial is five calendar months, ending on the last day of a shorter month", () => {
  assert.equal(trialEndsAt("2027-01-25T04:00:00.000Z"), "2027-06-25T04:00:00.000Z");
  assert.equal(trialEndsAt("2026-09-30T04:00:00.000Z"), "2027-02-28T04:00:00.000Z");
  assert.equal(trialEndsAt("2027-10-31T04:00:00.000Z"), "2028-03-31T04:00:00.000Z");
  assert.equal(trialEndsAt("2027-09-30T04:00:00.000Z"), "2028-02-29T04:00:00.000Z");
});

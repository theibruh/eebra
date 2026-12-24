import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  REMOVAL_SETTLE_SECONDS,
  daysToWait,
  deletableFrom,
  isRemovedStore,
  settleSecondsLeft,
  storeNameMatches,
} from "./store-removal.ts";

const REMOVED_AT = "2026-12-24T04:00:00.000Z";
const at = (iso: string) => Date.parse(iso);

describe("store removal", () => {
  it("reads a store with no removal time as a normal store", () => {
    assert.equal(isRemovedStore({}), false);
    assert.equal(isRemovedStore({ removedAt: REMOVED_AT }), true);
  });

  it("only makes a store with clock in records wait, 30 full days", () => {
    assert.equal(deletableFrom(REMOVED_AT, false), null);
    assert.equal(deletableFrom(REMOVED_AT, true), "2027-01-23T04:00:00.000Z");
    assert.equal(daysToWait(REMOVED_AT, false, at(REMOVED_AT)), 0);
    assert.equal(daysToWait(REMOVED_AT, true, at(REMOVED_AT)), 30);
    assert.equal(daysToWait(REMOVED_AT, true, at("2027-01-23T03:59:59.999Z")), 1);
    assert.equal(daysToWait(REMOVED_AT, true, at("2027-01-23T04:00:00.000Z")), 0);
    assert.equal(daysToWait(REMOVED_AT, true, at("2027-06-01T00:00:00.000Z")), 0);
  });

  it("waits for requests already on their way in, longer than the API's 20 second limit", () => {
    assert.ok(REMOVAL_SETTLE_SECONDS > 20);
    assert.equal(settleSecondsLeft(REMOVED_AT, at(REMOVED_AT)), REMOVAL_SETTLE_SECONDS);
    assert.equal(settleSecondsLeft(REMOVED_AT, at(REMOVED_AT) + REMOVAL_SETTLE_SECONDS * 1000 - 1), 1);
    assert.equal(settleSecondsLeft(REMOVED_AT, at(REMOVED_AT) + REMOVAL_SETTLE_SECONDS * 1000), 0);
  });

  it("matches the exact name, forgiving only what a phone or the page changes", () => {
    assert.equal(storeNameMatches("Corner shop", "Corner shop"), true);
    assert.equal(storeNameMatches("  Corner  shop ", "Corner shop"), true);
    assert.equal(storeNameMatches("Sam\u2019s \u201Cbest\u201D \u2014 cafe", "Sam's \"best\" - cafe"), true);
    assert.equal(storeNameMatches("Caf\u0065\u0301", "Caf\u00e9"), true);
    assert.equal(storeNameMatches("corner shop", "Corner shop"), false);
    assert.equal(storeNameMatches("Corner shop 2", "Corner shop"), false);
    assert.equal(storeNameMatches("Corner", "Corner shop"), false);
    assert.equal(storeNameMatches("", "Corner shop"), false);
    for (const odd of [undefined, null, 5, {}, ["Corner shop"]]) assert.equal(storeNameMatches(odd, "Corner shop"), false);
  });
});

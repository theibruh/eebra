import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_STORE_POLICIES,
  checkNotice,
  daysBetween,
  mergeStorePolicies,
  readStorePoliciesPatch,
  storePoliciesOf,
} from "./store-policies.ts";

test("a store with nothing saved runs on 14 days for all three", () => {
  assert.deepEqual(storePoliciesOf({}), { leaveNoticeDays: 14, unavailableNoticeDays: 14, availabilityNoticeDays: 14 });
  assert.deepEqual(storePoliciesOf({ policies: null }), DEFAULT_STORE_POLICIES);
});

test("saved numbers win, and a missing or damaged key reads as the default", () => {
  const read = storePoliciesOf({ policies: { leaveNoticeDays: 7, unavailableNoticeDays: -1, availabilityNoticeDays: 2.5 } });
  assert.deepEqual(read, { leaveNoticeDays: 7, unavailableNoticeDays: 14, availabilityNoticeDays: 14 });
});

test("a patch carries only the keys sent", () => {
  const reading = readStorePoliciesPatch({ leaveNoticeDays: 0 });
  assert.deepEqual(reading, { ok: true, patch: { leaveNoticeDays: 0 } });
});

test("refuses a bad patch", () => {
  for (const bad of [null, "7", [], 5, {}, { leaveNoticeDays: -1 }, { leaveNoticeDays: 91 }, { leaveNoticeDays: 1.5 }, { leaveNoticeDays: "7" }, { leaveNoticeDays: null }, { surprise: 1 }, { leaveNoticeDays: 7, surprise: 1 }]) {
    assert.equal(readStorePoliciesPatch(bad).ok, false, JSON.stringify(bad));
  }
});

test("accepts the edges, 0 and 90", () => {
  assert.equal(readStorePoliciesPatch({ leaveNoticeDays: 0, unavailableNoticeDays: 90 }).ok, true);
});

test("merging writes every key so a later change to the defaults never moves a store", () => {
  assert.deepEqual(mergeStorePolicies({}, { leaveNoticeDays: 30 }), {
    leaveNoticeDays: 30,
    unavailableNoticeDays: 14,
    availabilityNoticeDays: 14,
  });
  assert.deepEqual(mergeStorePolicies({ policies: { leaveNoticeDays: 30, availabilityNoticeDays: 3 } }, { unavailableNoticeDays: 1 }), {
    leaveNoticeDays: 30,
    unavailableNoticeDays: 1,
    availabilityNoticeDays: 3,
  });
});

test("days between counts calendar days across month, year and leap day", () => {
  assert.equal(daysBetween("2026-12-20", "2026-12-20"), 0);
  assert.equal(daysBetween("2026-12-20", "2026-12-21"), 1);
  assert.equal(daysBetween("2026-12-20", "2027-01-03"), 14);
  assert.equal(daysBetween("2028-02-28", "2028-03-01"), 2);
  assert.equal(daysBetween("2026-12-21", "2026-12-20"), -1);
});

test("notice is counted from the request day to the first day affected", () => {
  assert.deepEqual(checkNotice("2026-12-20", "2027-01-03", 14), { daysGiven: 14, daysRequired: 14, enough: true });
  assert.equal(checkNotice("2026-12-20", "2027-01-02", 14).enough, false);
  assert.equal(checkNotice("2026-12-20", "2026-12-20", 0).enough, true);
  assert.equal(checkNotice("2026-12-20", "2026-12-19", 0).enough, false);
});

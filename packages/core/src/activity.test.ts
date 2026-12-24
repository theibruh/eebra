import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ACTIVITY_SIDE_CEILING, ACTIVITY_TEXT_CEILING, activityOf, activityRange, buildActivityRecord, listWords, type ActivityEvent } from "./activity.ts";

const AT = "2026-12-24T01:02:03.004Z";
const sam = { staffId: "p1", name: "Sam Lee" };

function build(event: ActivityEvent, ownItem = false, store: { storeId: string; name: string } | null = { storeId: "s1", name: "Bondi" }) {
  return buildActivityRecord({
    actor: { orgId: "o1", userId: "u1", email: "m@example.com", role: "manager" },
    store, event, at: AT, activityId: "A1", ownItem, usedAdminAccess: ownItem,
  });
}

describe("activity records", () => {
  it("reads as a sentence about someone else, or about their own", () => {
    const event = activityOf.requestDecided(sam, "approve", { kind: "annualLeave", startDate: "2027-01-04", endDate: "2027-01-06", shortNotice: false }, AT);
    assert.equal(build(event).what, "approved Sam Lee's annual leave, 4 to 6 Jan 2027");
    assert.equal(build(event, true).what, "approved their own annual leave, 4 to 6 Jan 2027");
  });
  it("keys by business in time order, and by store only when it belongs to one", () => {
    const kept = build(activityOf.pinSet(sam));
    assert.deepEqual([kept.PK, kept.SK, kept.GSI1PK, kept.GSI1SK], ["ORG#o1", `ACTIVITY#${AT}#A1`, "ACT#s1", `${AT}#A1`]);
    const team = build(activityOf.adminAccessChanged({ userId: "u2", email: "x@example.com" }, true), false, null);
    assert.ok(!("GSI1PK" in team));
    assert.equal(team.storeId, null);
  });
  it("keeps every part to a set size and on one line, whatever was typed", () => {
    const huge = "x\n".repeat(5000);
    const record = build({ kind: "staff", action: "staff.edit", what: `changed {whose} ${huge}`, about: { staffId: "p1", name: huge }, before: huge, after: huge }, false, { storeId: "s1", name: huge });
    assert.ok(record.what.length <= ACTIVITY_TEXT_CEILING);
    assert.ok(record.before!.length <= ACTIVITY_SIDE_CEILING);
    assert.ok(!JSON.stringify(record).includes("\\n"));
    assert.ok(JSON.stringify(record).length < 2500);
  });
  it("never reads a name as a placeholder", () => {
    assert.equal(build(activityOf.staffAdded({ staffId: "p1", name: "{whose}" })).what, "added {whose} to the Staff list");
  });
  it("says nothing when nothing really changed", () => {
    const saved = { staffId: "p1", fullName: "Sam Lee", personAllowances: { a: 1, b: 2 }, startDate: null };
    assert.equal(activityOf.staffEdited(saved, { fullName: "Sam Lee", personAllowances: { b: 2, a: 1 }, startDate: null }), null);
    assert.match(activityOf.staffEdited(saved, { startDate: "2026-01-01" })!.what, /start date$/);
    assert.equal(activityOf.storeEdited({ name: "Bondi" }, { name: "Bondi" }), null);
  });
  it("writes ranges and lists the way people say them", () => {
    assert.equal(activityRange("2026-12-30", "2027-01-02", AT), "30 Dec to 2 Jan 2027");
    assert.equal(activityRange("2026-12-30", "2026-12-30", AT), "30 Dec");
    assert.equal(listWords([]), "none");
    assert.equal(listWords(["A", "B", "C"]), "A, B and C");
    assert.equal(listWords(["A", "B", "C", "D", "E", "F"]), "A, B, C, D and 2 more");
  });
});

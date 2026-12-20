import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeInviteEmail,
  planAccessRemoval,
  planStaffInvite,
  staffAccessStatus,
  type LoginSummary,
} from "./staff-access.ts";

const ORG = "ORG1";
const WARRAWONG = { storeId: "STORE_A", staffId: "SAM_A" };
const WOLLONGONG = { storeId: "STORE_B", staffId: "SAM_B" };

function login(overrides: Partial<LoginSummary> = {}): LoginSummary {
  return {
    userId: "user-sam",
    orgId: ORG,
    email: "sam@shop.com",
    role: "staff",
    staffLinks: [],
    firstSignedInAt: null,
    ...overrides,
  };
}

test("an email nobody uses makes a new login", () => {
  assert.deepEqual(planStaffInvite({ orgId: ORG, link: WARRAWONG, linkedLogin: null, emailLogin: null }), { kind: "create" });
});

test("Sam already invited at Wollongong is linked at Warrawong, with no new login", () => {
  const sam = login({ staffLinks: [WOLLONGONG] });
  assert.deepEqual(planStaffInvite({ orgId: ORG, link: WARRAWONG, linkedLogin: null, emailLogin: sam }), {
    kind: "link",
    login: sam,
  });
});

test("a manager who also works shifts is linked, keeping their manager login", () => {
  const dave = login({ userId: "user-dave", email: "dave@shop.com", role: "manager" });
  const plan = planStaffInvite({ orgId: ORG, link: WARRAWONG, linkedLogin: null, emailLogin: dave });
  assert.equal(plan.kind, "link");
});

test("an email from another business is refused", () => {
  const elsewhere = login({ orgId: "ORG2" });
  assert.deepEqual(planStaffInvite({ orgId: ORG, link: WARRAWONG, linkedLogin: null, emailLogin: elsewhere }), {
    kind: "otherBusiness",
  });
});

test("an unfinished sign up with that email is refused", () => {
  assert.deepEqual(planStaffInvite({ orgId: ORG, link: WARRAWONG, linkedLogin: null, emailLogin: "noRecord" }), {
    kind: "unfinishedAccount",
  });
});

test("a login already used by another person at the same store is refused", () => {
  const sam = login({ staffLinks: [{ storeId: WARRAWONG.storeId, staffId: "SOMEONE_ELSE" }] });
  assert.deepEqual(planStaffInvite({ orgId: ORG, link: WARRAWONG, linkedLogin: null, emailLogin: sam }), {
    kind: "loginTakenAtStore",
  });
});

test("inviting again before they sign in sends the email again", () => {
  const sam = login({ staffLinks: [WARRAWONG] });
  assert.deepEqual(planStaffInvite({ orgId: ORG, link: WARRAWONG, linkedLogin: sam, emailLogin: sam }), {
    kind: "resend",
    login: sam,
  });
});

test("inviting someone already signed in does nothing", () => {
  const sam = login({ staffLinks: [WARRAWONG], firstSignedInAt: "2026-12-20T01:00:00.000Z" });
  assert.deepEqual(planStaffInvite({ orgId: ORG, link: WARRAWONG, linkedLogin: sam, emailLogin: sam }), {
    kind: "alreadyActive",
  });
});

test("a different email for someone already linked asks to remove the old access first", () => {
  const sam = login({ staffLinks: [WARRAWONG] });
  for (const emailLogin of [null, "noRecord" as const, login({ userId: "user-other", email: "other@shop.com" })]) {
    assert.deepEqual(planStaffInvite({ orgId: ORG, link: WARRAWONG, linkedLogin: sam, emailLogin }), {
      kind: "linkedToOtherLogin",
      linkedEmail: "sam@shop.com",
    });
  }
});

test("status reads none, invited or active", () => {
  assert.equal(staffAccessStatus(null), "none");
  assert.equal(staffAccessStatus(login()), "invited");
  assert.equal(staffAccessStatus(login({ firstSignedInAt: "2026-12-20T01:00:00.000Z" })), "active");
});

test("removing one of two stores keeps the login", () => {
  const sam = login({ staffLinks: [WARRAWONG, WOLLONGONG] });
  assert.deepEqual(planAccessRemoval(sam, WARRAWONG), { kind: "unlink", remainingLinks: [WOLLONGONG] });
});

test("removing a staff login's last store deletes the login", () => {
  assert.deepEqual(planAccessRemoval(login({ staffLinks: [WARRAWONG] }), WARRAWONG), { kind: "deleteLogin" });
});

test("removing a manager's only shift link never deletes their manager login", () => {
  const dave = login({ role: "manager", staffLinks: [WARRAWONG] });
  assert.deepEqual(planAccessRemoval(dave, WARRAWONG), { kind: "unlink", remainingLinks: [] });
});

test("invite emails are trimmed and lowercased, and junk is refused", () => {
  assert.equal(normalizeInviteEmail("  Sam@Shop.COM "), "sam@shop.com");
  assert.equal(normalizeInviteEmail("not an email"), null);
  assert.equal(normalizeInviteEmail(""), null);
  assert.equal(normalizeInviteEmail(42), null);
  assert.equal(normalizeInviteEmail(`${"a".repeat(115)}@b.com`), null);
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isOwnEntry, mayUnlockWeek, rulingOn } from "./manager-access.ts";

const links = [{ storeId: "s1", staffId: "me" }];
const manager = { role: "manager" as const, userId: "u1", staffLinks: links, adminAccess: false };
const admin = { ...manager, adminAccess: true };
const owner = { ...manager, role: "owner" as const };

describe("deciding your own", () => {
  it("goes by the linked Staff list entry, at that store only", () => {
    assert.equal(isOwnEntry(manager, "s1", "me"), true);
    assert.equal(isOwnEntry(manager, "s1", "other"), false);
    assert.equal(isOwnEntry(manager, "s2", "me"), false);
  });
  it("leaves a manager's own to the owner unless they have admin access", () => {
    const mine = { storeId: "s1", staffId: "me" };
    assert.deepEqual(rulingOn(manager, mine), { own: true, allowed: false, usesAdminAccess: false });
    assert.deepEqual(rulingOn(admin, mine), { own: true, allowed: true, usesAdminAccess: true });
    assert.deepEqual(rulingOn(owner, mine), { own: true, allowed: true, usesAdminAccess: false });
  });
  it("never needs admin access for someone else's", () => {
    for (const person of [manager, admin, owner]) {
      assert.deepEqual(rulingOn(person, { storeId: "s1", staffId: "other" }), { own: false, allowed: true, usesAdminAccess: false });
    }
  });
  it("counts what they asked for themselves as their own even with the link gone", () => {
    const item = { storeId: "s1", staffId: "me", askedByUserId: "u1" };
    assert.equal(rulingOn({ ...manager, staffLinks: [] }, item).allowed, false);
  });
  it("lets owners and admin managers unlock a week, nobody else", () => {
    assert.equal(mayUnlockWeek(owner), true);
    assert.equal(mayUnlockWeek(admin), true);
    assert.equal(mayUnlockWeek(manager), false);
    assert.equal(mayUnlockWeek({ role: "staff", adminAccess: true }), false);
  });
});

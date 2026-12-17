import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkStartAfterBirth,
  classificationForStore,
  classificationLevels,
  readStaffClassification,
  readStartDate,
} from "./staff-wage-settings.ts";

test("each award offers its own real levels", () => {
  assert.deepEqual(
    classificationLevels("MA000004").map((level) => level.id),
    ["L1", "L2", "L3", "L4", "L5", "L6", "L7", "L8"],
  );
  assert.deepEqual(
    classificationLevels("MA000003").map((level) => level.id),
    ["L1", "L2", "L3_upTo1", "L3_2plus"],
  );
});

test("a classification from the right award with a real level is accepted", () => {
  assert.deepEqual(readStaffClassification({ awardCode: "MA000003", levelId: "L3_2plus" }), {
    ok: true,
    value: { awardCode: "MA000003", levelId: "L3_2plus" },
  });
  assert.deepEqual(readStaffClassification(null), { ok: true, value: null });
});

test("a level from the other award, an unknown award or a bad shape is refused", () => {
  assert.equal(readStaffClassification({ awardCode: "MA000003", levelId: "L8" }).ok, false);
  assert.equal(readStaffClassification({ awardCode: "MA000119", levelId: "L1" }).ok, false);
  assert.equal(readStaffClassification({ awardCode: "MA000004" }).ok, false);
  assert.equal(readStaffClassification("Level 1").ok, false);
  assert.equal(readStaffClassification(["MA000004", "L1"]).ok, false);
});

test("a saved level reads as not set once the store pays under a different award", () => {
  const saved = { awardCode: "MA000004" as const, levelId: "L2" };
  assert.deepEqual(classificationForStore(saved, "MA000004"), saved);
  assert.equal(classificationForStore(saved, "MA000003"), null);
  assert.equal(classificationForStore(saved, null), null);
  assert.equal(classificationForStore(undefined, "MA000004"), null);
  assert.equal(classificationForStore({ awardCode: "MA000004", levelId: "gone" }, "MA000004"), null);
});

test("start date must be a real date no more than a year ahead", () => {
  const today = "2026-12-17";
  assert.deepEqual(readStartDate("2025-02-03", today), { ok: true, value: "2025-02-03" });
  assert.deepEqual(readStartDate("2027-12-17", today), { ok: true, value: "2027-12-17" });
  assert.deepEqual(readStartDate(null, today), { ok: true, value: null });
  assert.equal(readStartDate("2028-01-20", today).ok, false);
  assert.equal(readStartDate("2025-02-30", today).ok, false);
  assert.equal(readStartDate("3/2/2025", today).ok, false);
  assert.equal(readStartDate("", today).ok, false);
});

test("start date must come after the date of birth", () => {
  assert.equal(checkStartAfterBirth("2024-06-01", "2008-03-27"), null);
  assert.equal(checkStartAfterBirth(null, "2008-03-27"), null);
  assert.notEqual(checkStartAfterBirth("2008-03-27", "2008-03-27"), null);
  assert.notEqual(checkStartAfterBirth("2001-01-01", "2008-03-27"), null);
});

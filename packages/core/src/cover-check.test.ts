import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDayCover } from "./cover-check.ts";

const nineToFive = { open: "09:00", close: "17:00", minStaff: 1 };
const shift = (startTime: string, endTime: string) => ({ startTime, endTime });

test("closed day has no gaps", () => {
  assert.deepEqual(checkDayCover(null, [shift("09:00", "17:00")], []), { status: "closed", minStaff: 0, gaps: [] });
});

test("one shift covering the whole day is covered", () => {
  const result = checkDayCover(nineToFive, [shift("09:00", "17:00")], []);
  assert.equal(result.status, "covered");
  assert.deepEqual(result.gaps, []);
});

test("no shifts means nobody on all day", () => {
  const result = checkDayCover(nineToFive, [], []);
  assert.equal(result.status, "uncovered");
  assert.deepEqual(result.gaps, [{ startMinute: 540, endMinute: 1020, level: "none", fewestOn: 0 }]);
});

test("a hole between two shifts is found", () => {
  const result = checkDayCover(nineToFive, [shift("09:00", "13:00"), shift("14:00", "17:00")], []);
  assert.deepEqual(result.gaps, [{ startMinute: 780, endMinute: 840, level: "none", fewestOn: 0 }]);
});

test("time outside opening hours is ignored", () => {
  const result = checkDayCover(nineToFive, [shift("06:00", "20:00")], []);
  assert.equal(result.status, "covered");
});

test("below minimum staff is short, not uncovered", () => {
  const needTwo = { open: "09:00", close: "17:00", minStaff: 2 };
  const result = checkDayCover(needTwo, [shift("09:00", "17:00"), shift("12:00", "17:00")], []);
  assert.equal(result.status, "short");
  assert.deepEqual(result.gaps, [{ startMinute: 540, endMinute: 720, level: "short", fewestOn: 1 }]);
});

test("nobody on beats short for the day status, and ranges stay separate", () => {
  const needTwo = { open: "09:00", close: "17:00", minStaff: 2 };
  const result = checkDayCover(needTwo, [shift("09:00", "17:00"), shift("09:00", "12:00"), shift("14:00", "16:00")], []);
  assert.equal(result.status, "short");
  assert.deepEqual(result.gaps, [
    { startMinute: 720, endMinute: 840, level: "short", fewestOn: 1 },
    { startMinute: 960, endMinute: 1020, level: "short", fewestOn: 1 },
  ]);
  const withHole = checkDayCover(needTwo, [shift("09:00", "12:00"), shift("09:00", "12:00")], []);
  assert.equal(withHole.status, "uncovered");
});

test("a shift running past midnight covers to the close", () => {
  const lateNight = { open: "18:00", close: "24:00", minStaff: 1 };
  const result = checkDayCover(lateNight, [shift("18:00", "02:00")], []);
  assert.equal(result.status, "covered");
});

test("the previous day's overnight shift covers the early morning", () => {
  const earlyOpen = { open: "00:00", close: "08:00", minStaff: 1 };
  const result = checkDayCover(earlyOpen, [shift("03:00", "08:00")], [shift("22:00", "03:00"), shift("09:00", "17:00")]);
  assert.equal(result.status, "covered");
});

test("previous day shifts that end before midnight are ignored", () => {
  const result = checkDayCover(nineToFive, [], [shift("09:00", "17:00")]);
  assert.equal(result.status, "uncovered");
});

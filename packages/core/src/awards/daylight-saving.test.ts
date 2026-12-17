import { test } from "node:test";
import assert from "node:assert/strict";
import { addRealHours, clockChangesBetween, realHoursBetween } from "./daylight-saving.ts";

const at = (iso: string) => Date.parse(`${iso}Z`);

test("Daylight saving: NSW October night loses an hour", () => {
  // Sat 3 Oct 2026 22:00 to Sun 4 Oct 06:00 by the clock is 7 real hours
  assert.equal(realHoursBetween(at("2026-10-03T22:00"), at("2026-10-04T06:00"), "NSW"), 7);
  const changes = clockChangesBetween(at("2026-10-03T22:00"), at("2026-10-04T06:00"), "NSW");
  assert.equal(changes.length, 1);
  assert.equal(changes[0]!.factor, 0);
  assert.equal(changes[0]!.fromMs, at("2026-10-04T02:00"));
});

test("Daylight saving: NSW April night gains an hour", () => {
  // Sat 3 Apr 2027 22:00 to Sun 4 Apr 06:00 by the clock is 9 real hours
  assert.equal(realHoursBetween(at("2027-04-03T22:00"), at("2027-04-04T06:00"), "NSW"), 9);
  const changes = clockChangesBetween(at("2027-04-03T22:00"), at("2027-04-04T06:00"), "NSW");
  assert.equal(changes[0]!.factor, 2);
});

test("Daylight saving: QLD, NT and WA have no clock change", () => {
  for (const j of ["QLD", "NT", "WA"] as const) {
    assert.equal(realHoursBetween(at("2026-10-03T22:00"), at("2026-10-04T06:00"), j), 8);
    assert.equal(realHoursBetween(at("2027-04-03T22:00"), at("2027-04-04T06:00"), j), 8);
  }
});

test("Daylight saving: VIC, ACT, TAS and SA follow the same nights", () => {
  for (const j of ["VIC", "ACT", "TAS", "SA"] as const) {
    assert.equal(realHoursBetween(at("2026-10-03T22:00"), at("2026-10-04T06:00"), j), 7);
    assert.equal(realHoursBetween(at("2027-04-03T22:00"), at("2027-04-04T06:00"), j), 9);
  }
});

test("Daylight saving: an ordinary night is untouched", () => {
  assert.equal(realHoursBetween(at("2026-10-10T22:00"), at("2026-10-11T06:00"), "NSW"), 8);
  assert.equal(clockChangesBetween(at("2026-10-10T22:00"), at("2026-10-11T06:00"), "NSW").length, 0);
});

test("Daylight saving: a shift ending before 2am on the change night is untouched", () => {
  assert.equal(realHoursBetween(at("2026-10-03T22:00"), at("2026-10-04T02:00"), "NSW"), 4);
  assert.equal(realHoursBetween(at("2027-04-04T03:00"), at("2027-04-04T07:00"), "NSW"), 4);
});

test("Daylight saving: adding real hours skips or repeats the changed hour", () => {
  // October: 1:00am plus 2 real hours is 4:00am on the clock
  assert.equal(addRealHours(at("2026-10-04T01:00"), 2, "NSW"), at("2026-10-04T04:00"));
  // April: 1:00am plus 3 real hours is 3:00am on the clock
  assert.equal(addRealHours(at("2027-04-04T01:00"), 3, "NSW"), at("2027-04-04T03:00"));
  // April: halfway through the repeated hour
  assert.equal(addRealHours(at("2027-04-04T02:00"), 1, "NSW"), at("2027-04-04T02:30"));
  // QLD: plain clock arithmetic
  assert.equal(addRealHours(at("2026-10-04T01:00"), 2, "QLD"), at("2026-10-04T03:00"));
});

test("Daylight saving: adding then measuring gives back the same hours", () => {
  for (const start of ["2026-10-03T23:00", "2026-10-04T01:30", "2027-04-04T00:15", "2027-04-04T02:45"]) {
    for (const hours of [0.5, 1, 2.25, 4]) {
      const end = addRealHours(at(start), hours, "NSW");
      assert.equal(realHoursBetween(at(start), end, "NSW"), hours, `${start} + ${hours}h`);
    }
  }
});

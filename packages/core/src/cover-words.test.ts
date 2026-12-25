import { test } from "node:test";
import assert from "node:assert/strict";
import type { CoverGap } from "./cover-check.ts";
import { dayListWords, describeGap, groupSameGaps } from "./cover-words.ts";

const nobody = (startMinute: number, endMinute: number): CoverGap => ({ startMinute, endMinute, level: "none", fewestOn: 0 });

test("a gap says who is missing and when, with 1440 as midnight", () => {
  assert.equal(describeGap(nobody(540, 1260), 1), "Nobody on 9:00am to 9:00pm");
  assert.equal(describeGap({ startMinute: 1020, endMinute: 1440, level: "short", fewestOn: 1 }, 3), "Only 1 on 5:00pm to midnight (need 3)");
});

test("days with the same gaps share a line, others keep their own, in date order", () => {
  const groups = groupSameGaps([
    { date: "2026-12-28", minStaff: 1, gaps: [nobody(540, 1260)] },
    { date: "2026-12-29", minStaff: 1, gaps: [nobody(540, 720)] },
    { date: "2026-12-30", minStaff: 1, gaps: [nobody(540, 1260)] },
  ]);
  assert.deepEqual(groups.map((group) => [group.text, group.dates]), [
    ["Nobody on 9:00am to 9:00pm", ["2026-12-28", "2026-12-30"]],
    ["Nobody on 9:00am to 12:00pm", ["2026-12-29"]],
  ]);
});

test("too few staff is a different problem when the minimum differs", () => {
  const short: CoverGap = { startMinute: 540, endMinute: 720, level: "short", fewestOn: 1 };
  assert.equal(
    groupSameGaps([
      { date: "2026-12-28", minStaff: 2, gaps: [short] },
      { date: "2026-12-29", minStaff: 3, gaps: [short] },
    ]).length,
    2,
  );
});

test("days in words: one, a pair, a range across the new year, and a mix", () => {
  assert.equal(dayListWords([]), "");
  assert.equal(dayListWords(["2026-12-28"]), "Mon 28 Dec");
  assert.equal(dayListWords(["2026-12-28", "2026-12-29"]), "Mon 28 Dec and Tue 29 Dec");
  assert.equal(
    dayListWords(["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]),
    "Mon 28 Dec to Sun 3 Jan",
  );
  assert.equal(
    dayListWords(["2026-12-28", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-03"]),
    "Mon 28 Dec, Wed 30 Dec to Fri 1 Jan and Sun 3 Jan",
  );
});

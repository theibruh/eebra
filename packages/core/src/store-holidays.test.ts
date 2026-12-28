import { test } from "node:test";
import assert from "node:assert/strict";
import { storeHolidayNames } from "./store-holidays.ts";

test("a store's public holidays by name, with the hours of a part day one", () => {
  const store = (jurisdiction: "NSW" | "NT" | "TAS" | null) => ({ jurisdiction, holidayRegion: null });
  assert.deepEqual(storeHolidayNames(store("NSW"), "2027-03-26"), ["Good Friday"]);
  assert.deepEqual(storeHolidayNames(store("NSW"), "2027-03-24"), []);
  assert.deepEqual(storeHolidayNames(store("NT"), "2026-12-24"), ["Christmas Eve from 7:00pm"]);
  assert.deepEqual(storeHolidayNames(store("NSW"), "2026-12-24"), []);
  assert.deepEqual(storeHolidayNames(store(null), "2027-03-26"), []);
});

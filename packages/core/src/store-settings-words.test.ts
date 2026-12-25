import { test } from "node:test";
import assert from "node:assert/strict";
import { storeSettingWords } from "./store-settings-words.ts";

test("a store with nothing set reads its defaults", () => {
  assert.deepEqual(storeSettingWords({}).map((one) => `${one.label}: ${one.value}`), [
    "Roster week starts on: Monday",
    "Opening hours: Not set",
    "Leave notice: 14 days",
    "Days they can't work notice: 14 days",
    "Availability change notice: 14 days",
    "Kiosk: early or late window: 10 minutes",
    "Kiosk: overstay after: 10 minutes",
  ]);
});

test("settings are named in words, and only the ones that count for the store", () => {
  const day = { open: "09:00", close: "24:00", minStaff: 2 };
  const words = Object.fromEntries(
    storeSettingWords({
      weekStartDay: 3, awardCode: "MA000004", jurisdiction: "NSW", spanException: "newsagency", inBrokenHill: true, hospitalityBusiness: "motel",
      openingHours: { "1": day, "2": day, "3": day, "4": day, "5": day, "6": day, "7": null }, policies: { leaveNoticeDays: 1 }, kioskSettings: { overstayMinutes: 25 },
    }).map((one) => [one.label, one.value]),
  );
  assert.equal(words["Roster week starts on"], "Wednesday");
  assert.equal(words["Broken Hill"], "Yes, the Broken Hill allowance is paid");
  assert.equal(words["Ordinary hours"], "Newsagency, ordinary hours from 5:00am");
  assert.equal(words["Kind of business"], undefined, "Hospitality only");
  assert.match(words["Opening hours"]!, /^Mon 9:00am to midnight, at least 2 on; .*; Sun closed$/);
  assert.equal(words["Leave notice"], "1 day");
  assert.equal(words["Kiosk: overstay after"], "25 minutes");
  assert.equal(storeSettingWords({ awardCode: "MA000009", hospitalityBusiness: "motel" }).find((one) => one.label === "Kind of business")?.value, "Motel");
  assert.match(storeSettingWords({ jurisdiction: "QLD", holidayRegion: "brisbane" })[1]!.value, /^Brisbane area/);
});

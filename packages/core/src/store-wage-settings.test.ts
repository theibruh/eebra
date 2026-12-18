import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NO_WAGE_SETTINGS,
  defaultHolidayRegion,
  includeRegionsFor,
  laundryArrangementFor,
  mergeStoreWageSettings,
  readStoreWageSettingsPatch,
  storeWageSettingsOf,
  type StoreWageSettings,
} from "./store-wage-settings.ts";
import { holidaysOn } from "./awards/public-holidays.ts";

const retailNsw: StoreWageSettings = {
  awardCode: "MA000004",
  jurisdiction: "NSW",
  holidayRegion: null,
  spanException: "newsagency",
  inBrokenHill: true,
  hospitalityBusiness: null,
};

function mergedOrThrow(saved: StoreWageSettings, body: Record<string, unknown>, mode: "create" | "update") {
  const reading = readStoreWageSettingsPatch(body);
  if (!reading.ok) throw new Error(reading.message);
  const outcome = mergeStoreWageSettings(saved, reading.patch, mode);
  if (!outcome.ok) throw new Error(outcome.message);
  return outcome.settings;
}

function mergeMessage(saved: StoreWageSettings, body: Record<string, unknown>, mode: "create" | "update"): string {
  const reading = readStoreWageSettingsPatch(body);
  if (!reading.ok) return reading.message;
  const outcome = mergeStoreWageSettings(saved, reading.patch, mode);
  return outcome.ok ? "accepted" : outcome.message;
}

test("old stores without the fields read as not set", () => {
  assert.deepEqual(storeWageSettingsOf({}), NO_WAGE_SETTINGS);
});

test("create needs an award and a state", () => {
  assert.equal(mergeMessage(NO_WAGE_SETTINGS, { jurisdiction: "NSW" }, "create"), "Award is required");
  assert.equal(mergeMessage(NO_WAGE_SETTINGS, { awardCode: "MA000004" }, "create"), "State is required");
});

test("create in NSW needs no region and defaults the rest", () => {
  assert.deepEqual(mergedOrThrow(NO_WAGE_SETTINGS, { awardCode: "MA000003", jurisdiction: "NSW" }, "create"), {
    awardCode: "MA000003",
    jurisdiction: "NSW",
    holidayRegion: null,
    spanException: null,
    inBrokenHill: false,
    hospitalityBusiness: null,
  });
});

test("create in a state with regional holidays needs a region from that state", () => {
  assert.match(mergeMessage(NO_WAGE_SETTINGS, { awardCode: "MA000004", jurisdiction: "QLD" }, "create"), /Pick which part of QLD/);
  assert.match(
    mergeMessage(NO_WAGE_SETTINGS, { awardCode: "MA000004", jurisdiction: "QLD", holidayRegion: "hobart" }, "create"),
    /Pick which part of QLD/,
  );
  assert.equal(
    mergedOrThrow(NO_WAGE_SETTINGS, { awardCode: "MA000004", jurisdiction: "QLD", holidayRegion: "brisbane" }, "create").holidayRegion,
    "brisbane",
  );
});

test("a region is refused for a state without regional holidays", () => {
  assert.match(
    mergeMessage(NO_WAGE_SETTINGS, { awardCode: "MA000004", jurisdiction: "SA", holidayRegion: "perth" }, "create"),
    /SA has no regional holidays/,
  );
});

test("unknown values are refused", () => {
  assert.match(mergeMessage(NO_WAGE_SETTINGS, { awardCode: "MA000010" }, "update"), /Award must be/);
  assert.match(mergeMessage(NO_WAGE_SETTINGS, { awardCode: null }, "update"), /Award must be/);
  assert.match(mergeMessage(NO_WAGE_SETTINGS, { jurisdiction: "nsw" }, "update"), /State must be/);
  assert.match(mergeMessage(NO_WAGE_SETTINGS, { holidayRegion: "sydney" }, "update"), /not one Eebra knows/);
  assert.match(mergeMessage(NO_WAGE_SETTINGS, { spanException: "lateTrading" }, "update"), /Store type must be/);
  assert.match(mergeMessage(NO_WAGE_SETTINGS, { inBrokenHill: "yes" }, "update"), /true or false/);
});

test("an old store can be filled in one field at a time", () => {
  const withAward = mergedOrThrow(NO_WAGE_SETTINGS, { awardCode: "MA000004" }, "update");
  assert.equal(withAward.awardCode, "MA000004");
  assert.equal(withAward.jurisdiction, null);
  assert.match(mergeMessage(NO_WAGE_SETTINGS, { holidayRegion: "brisbane" }, "update"), /Pick the store's state/);
});

test("the span exception is Retail only, and clears when the award changes to Fast Food", () => {
  assert.match(
    mergeMessage({ ...retailNsw, awardCode: "MA000003", spanException: null }, { spanException: "videoShop" }, "update"),
    /only apply under the General Retail award/,
  );
  assert.equal(mergedOrThrow(retailNsw, { awardCode: "MA000003" }, "update").spanException, null);
  assert.equal(mergedOrThrow(retailNsw, { awardCode: "MA000004" }, "update").spanException, "newsagency");
});

test("Broken Hill is NSW only, and clears when the state changes", () => {
  assert.match(mergeMessage({ ...retailNsw, jurisdiction: "SA", inBrokenHill: false }, { inBrokenHill: true }, "update"), /set the state to NSW/);
  const moved = mergedOrThrow(retailNsw, { jurisdiction: "SA" }, "update");
  assert.equal(moved.inBrokenHill, false);
  assert.equal(moved.holidayRegion, null);
});

test("changing state to one with regions needs the region sent too", () => {
  assert.match(mergeMessage(retailNsw, { jurisdiction: "VIC" }, "update"), /Pick which part of VIC/);
  assert.equal(mergedOrThrow(retailNsw, { jurisdiction: "VIC", holidayRegion: "melbourneCup" }, "update").holidayRegion, "melbourneCup");
});

test("an edit that leaves the state alone keeps the saved region", () => {
  const tas: StoreWageSettings = { ...NO_WAGE_SETTINGS, awardCode: "MA000004", jurisdiction: "TAS", holidayRegion: "restOfTas" };
  assert.equal(mergedOrThrow(tas, { awardCode: "MA000003" }, "update").holidayRegion, "restOfTas");
  assert.equal(mergedOrThrow(tas, { jurisdiction: "TAS" }, "update").holidayRegion, "restOfTas");
});

test("the default region is the capital city one", () => {
  assert.equal(defaultHolidayRegion("QLD"), "brisbane");
  assert.equal(defaultHolidayRegion("TAS"), "hobart");
  assert.equal(defaultHolidayRegion("VIC"), "melbourneCup");
  assert.equal(defaultHolidayRegion("WA"), "perth");
  assert.equal(defaultHolidayRegion("NSW"), null);
});

test("region choices pick the right regional holidays", () => {
  const names = (date: string, state: Parameters<typeof includeRegionsFor>[0], region: Parameters<typeof includeRegionsFor>[1]) =>
    holidaysOn(date, state, includeRegionsFor(state, region)).map((holiday) => holiday.name);

  assert.deepEqual(names("2026-11-03", "VIC", "melbourneCup"), ["Melbourne Cup"]);
  assert.deepEqual(names("2026-11-03", "VIC", "localCupHoliday"), []);
  assert.deepEqual(names("2026-08-12", "QLD", "brisbane"), ["Royal Queensland Show"]);
  assert.deepEqual(names("2026-08-12", "QLD", "restOfQld"), []);
  assert.deepEqual(names("2026-09-28", "WA", "perth"), ["King's Birthday"]);
  assert.deepEqual(names("2026-09-28", "WA", "regionalWa"), []);
  assert.deepEqual(names("2026-02-09", "TAS", "hobart"), ["Royal Hobart Regatta"]);
  assert.deepEqual(names("2026-02-09", "TAS", "restOfTas"), []);
  assert.deepEqual(names("2026-11-02", "TAS", "restOfTas"), ["Recreation Day"]);
  assert.deepEqual(names("2026-11-02", "TAS", "hobart"), []);
  // Easter Tuesday is for the Tasmanian public service, never a store
  assert.deepEqual(names("2026-04-07", "TAS", "hobart"), []);
  assert.deepEqual(names("2026-04-07", "TAS", "restOfTas"), []);
});

test("Restaurant and Hospitality can be picked, and Hospitality needs its business type", () => {
  assert.equal(mergedOrThrow(NO_WAGE_SETTINGS, { awardCode: "MA000119", jurisdiction: "NSW" }, "create").awardCode, "MA000119");
  assert.match(
    mergeMessage(NO_WAGE_SETTINGS, { awardCode: "MA000009", jurisdiction: "NSW" }, "create"),
    /Pick what kind of hospitality business/,
  );
  const motel = mergedOrThrow(NO_WAGE_SETTINGS, { awardCode: "MA000009", jurisdiction: "NSW", hospitalityBusiness: "motel" }, "create");
  assert.equal(motel.hospitalityBusiness, "motel");
  assert.match(mergeMessage(NO_WAGE_SETTINGS, { hospitalityBusiness: "hostel" }, "update"), /Business type must be/);
  assert.match(
    mergeMessage(NO_WAGE_SETTINGS, { awardCode: "MA000119", jurisdiction: "NSW", hospitalityBusiness: "motel" }, "create"),
    /only applies under the Hospitality award/,
  );
});

test("the business type clears when the store leaves Hospitality and is kept on unrelated edits", () => {
  const saved = { ...NO_WAGE_SETTINGS, awardCode: "MA000009" as const, jurisdiction: "NSW" as const, hospitalityBusiness: "catering" as const };
  assert.equal(mergedOrThrow(saved, { jurisdiction: "VIC", holidayRegion: "melbourneCup" }, "update").hospitalityBusiness, "catering");
  assert.equal(mergedOrThrow(saved, { awardCode: "MA000119" }, "update").hospitalityBusiness, null);
  assert.match(mergeMessage({ ...saved, awardCode: "MA000004", hospitalityBusiness: null }, { awardCode: "MA000009" }, "update"), /Pick what kind/);
});

test("only catering and motel give the engine a laundry arrangement", () => {
  assert.equal(laundryArrangementFor("catering"), "catering");
  assert.equal(laundryArrangementFor("motel"), "motel");
  assert.equal(laundryArrangementFor("other"), null);
  assert.equal(laundryArrangementFor(null), null);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { areaNameOf, copiedArea, defaultArea, liveAreaIds, readAreaId, readAreaIds, readStoreAreas, sameArea, worksInArea } from "./job-areas.ts";

const KITCHEN = { areaId: "01HZZZZZZZZZZZZZZZZZZZZZZA", name: "Kitchen" };
const BAR = { areaId: "01HZZZZZZZZZZZZZZZZZZZZZZB", name: "Bar" };
const GONE = "01HZZZZZZZZZZZZZZZZZZZZZZC";
const newId = () => "01HZZZZZZZZZZZZZZZZZZZZZZD";

test("a store's list keeps ids through a rename and gives new ones an id", () => {
  assert.deepEqual(readStoreAreas([{ areaId: KITCHEN.areaId, name: "  Hot   kitchen " }, { areaId: null, name: "Floor" }], [KITCHEN, BAR], newId), {
    ok: true,
    areas: [{ areaId: KITCHEN.areaId, name: "Hot kitchen" }, { areaId: newId(), name: "Floor" }],
  });
  assert.deepEqual(readStoreAreas([], [KITCHEN], newId), { ok: true, areas: [] });
});

test("a list with doubles, unknown ids, empty names or too many is refused", () => {
  const bad = [
    "Kitchen",
    [{ name: "Kitchen" }],
    [{ areaId: null, name: "" }],
    [{ areaId: null, name: "x".repeat(31) }],
    [{ areaId: null, name: "Bar" }, { areaId: null, name: "bar" }],
    [{ areaId: GONE, name: "Bar" }],
    [{ areaId: BAR.areaId, name: "Bar" }, { areaId: BAR.areaId, name: "Second bar" }],
    [{ areaId: null, name: "Bar", minStaff: 2 }],
    Array.from({ length: 13 }, (_, index) => ({ areaId: null, name: `Area ${index}` })),
  ];
  for (const raw of bad) assert.equal(readStoreAreas(raw, [BAR], newId).ok, false, JSON.stringify(raw));
});

test("people and shifts name areas by id", () => {
  assert.deepEqual(readAreaIds([BAR.areaId, BAR.areaId]), { ok: true, areaIds: [BAR.areaId] });
  assert.equal(readAreaIds("x").ok, false);
  assert.equal(readAreaIds(["x"]).ok, false);
  assert.deepEqual(readAreaId(null), { ok: true, areaId: null });
  assert.equal(readAreaId(3).ok, false);
});

test("no areas picked means anywhere", () => {
  assert.equal(worksInArea([], KITCHEN.areaId), true);
  assert.equal(worksInArea([BAR.areaId], KITCHEN.areaId), false);
  assert.equal(worksInArea([BAR.areaId], null), true);
  // Someone who only worked in an area that is gone can work anywhere again
  assert.deepEqual(liveAreaIds([GONE], [BAR]), []);
});

test("a new shift takes the saved shift's area, or the person's only one", () => {
  const areas = [KITCHEN, BAR];
  assert.deepEqual(defaultArea(areas, KITCHEN.areaId, [BAR.areaId]), KITCHEN);
  assert.deepEqual(defaultArea(areas, null, [BAR.areaId]), BAR);
  assert.deepEqual(defaultArea(areas, GONE, [BAR.areaId]), BAR);
  assert.equal(defaultArea(areas, null, [BAR.areaId, KITCHEN.areaId]), undefined);
  assert.equal(defaultArea(undefined, KITCHEN.areaId, [BAR.areaId]), undefined);
});

test("a renamed area is the same area and reads by its new name", () => {
  const shift = { area: { ...KITCHEN, name: "Old kitchen" } };
  assert.equal(sameArea(shift, { area: KITCHEN }), true);
  assert.equal(sameArea(shift, {}), false);
  assert.equal(areaNameOf(shift.area, [KITCHEN]), "Kitchen");
  assert.equal(areaNameOf(shift.area, []), "Old kitchen");
  assert.deepEqual(copiedArea({ area: null }), {});
});

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LEGACY_TIP_KEYS,
  TIP_IDS,
  firstUnseenTip,
  gettingStartedSteps,
  isTipId,
  readSeenTips,
  type GettingStartedStore,
} from "./first-time-help.ts";

function store(fields: Partial<GettingStartedStore> = {}): GettingStartedStore {
  return {
    storeId: "S1",
    name: "Harbour",
    hasAward: false,
    hasOpeningHours: false,
    staffCount: 0,
    hasStandingShifts: false,
    hasShiftTemplates: false,
    hasPublished: false,
    ...fields,
  };
}

test("tip ids are well formed, short and listed once", () => {
  assert.equal(new Set(TIP_IDS).size, TIP_IDS.length);
  for (const id of TIP_IDS) assert.match(id, /^[a-zA-Z0-9]{1,40}$/);
  for (const id of Object.values(LEGACY_TIP_KEYS)) assert.ok(isTipId(id), id);
});

test("only known tip ids are accepted", () => {
  assert.equal(isTipId("rosterSickCall"), true);
  for (const bad of ["", "nope", "ROSTERSICKCALL", "rosterSickCall ", null, 5, ["rosterSickCall"], {}, "__proto__", "constructor"]) {
    assert.equal(isTipId(bad), false, JSON.stringify(bad));
  }
});

test("a stored list keeps known ids once each and drops the rest", () => {
  assert.deepEqual(readSeenTips(undefined), []);
  assert.deepEqual(readSeenTips("rosterFill"), []);
  assert.deepEqual(readSeenTips(["rosterFill", "junk", "rosterFill", 7, "staffTap"]), ["rosterFill", "staffTap"]);
});

test("shows the first tip that applies and was not seen, never two", () => {
  const seen = new Set(["rosterTapShift"]);
  const candidates = [
    { id: "rosterTapShift" as const, when: true },
    { id: "rosterSickCall" as const, when: false },
    { id: "rosterFill" as const, when: true },
    { id: "rosterPublish" as const, when: true },
  ];
  assert.equal(firstUnseenTip(candidates, seen), "rosterFill");
  assert.equal(firstUnseenTip(candidates, new Set(["rosterTapShift", "rosterFill", "rosterPublish"])), null);
  assert.equal(firstUnseenTip([], new Set()), null);
});

test("a brand new business has nothing ticked and links nowhere in particular", () => {
  const progress = gettingStartedSteps([]);
  assert.equal(progress.doneCount, 0);
  assert.equal(progress.requiredCount, 6);
  assert.equal(progress.allDone, false);
  assert.ok(progress.steps.every((step) => !step.done && step.storeId === null));
  assert.deepEqual(
    progress.steps.map((step) => step.id),
    ["addStore", "award", "openingHours", "shifts", "staff", "standingShifts", "publish"],
  );
});

test("each step ticks itself off from real data", () => {
  const progress = gettingStartedSteps([store({ hasAward: true, staffCount: 2 })]);
  const done = Object.fromEntries(progress.steps.map((step) => [step.id, step.done]));
  assert.deepEqual(done, {
    addStore: true,
    award: true,
    openingHours: false,
    shifts: false,
    staff: true,
    standingShifts: false,
    publish: false,
  });
  assert.equal(progress.doneCount, 3);
});

test("standing shifts are optional and never hold the list open", () => {
  const progress = gettingStartedSteps([
    store({ hasAward: true, hasOpeningHours: true, staffCount: 3, hasShiftTemplates: true, hasPublished: true }),
  ]);
  assert.equal(progress.allDone, true);
  assert.equal(progress.steps.find((step) => step.id === "standingShifts")!.done, false);
});

test("a step counts once any store has it, and links to the first store by name still missing it", () => {
  const stores = [
    store({ storeId: "Z", name: "Zeta", hasAward: true }),
    store({ storeId: "B", name: "Beach" }),
    store({ storeId: "A", name: "Arcade", hasAward: true }),
  ];
  const progress = gettingStartedSteps(stores);
  const award = progress.steps.find((step) => step.id === "award")!;
  assert.equal(award.done, true);
  assert.equal(award.storeId, "A", "done steps link to the first store");
  const hours = progress.steps.find((step) => step.id === "openingHours")!;
  assert.equal(hours.done, false);
  assert.equal(hours.storeId, "A");
  const staffStores = [store({ storeId: "A", name: "Arcade", staffCount: 0 }), store({ storeId: "Z", name: "Zeta", staffCount: 0 })];
  assert.equal(gettingStartedSteps(staffStores).steps.find((step) => step.id === "staff")!.storeId, "A");
});

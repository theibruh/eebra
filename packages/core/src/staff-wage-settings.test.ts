import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NO_WAGE_EXTRAS,
  apprenticeStageOn,
  apprenticeYearOn,
  checkStartAfterBirth,
  classificationForStore,
  classificationLevels,
  isAdultApprentice,
  isDayOffOn,
  mergeStaffWageExtras,
  readStaffClassification,
  readStaffWageExtrasPatch,
  readStartDate,
  staffWageExtrasOf,
  type StaffWageContext,
  type StaffWageExtras,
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
  assert.equal(readStaffClassification({ awardCode: "MA000058", levelId: "L1" }).ok, false);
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

const today = "2026-12-17";
const retailCasual: StaffWageContext = {
  storeAwardCode: "MA000004",
  storeWeekStartDay: 1,
  employmentType: "casual",
  dateOfBirth: "2009-04-02",
};
const fastFood: StaffWageContext = { ...retailCasual, storeAwardCode: "MA000003" };
const noAward: StaffWageContext = { ...retailCasual, storeAwardCode: null };

function merge(saved: StaffWageExtras, body: Record<string, unknown>, context: StaffWageContext) {
  const reading = readStaffWageExtrasPatch(body, today);
  if (!reading.ok) return { ok: false as const, status: 400, message: reading.message };
  return mergeStaffWageExtras(saved, reading.patch, context);
}

test("older staff records read every extra as off or not set", () => {
  assert.deepEqual(staffWageExtrasOf({}), NO_WAGE_EXTRAS);
  assert.deepEqual(staffWageExtrasOf({ personAllowances: { launders: true } }).personAllowances, {
    hasFirstAid: false,
    hasLiquorLicence: false,
    launders: true,
    providesOwnTools: false,
  });
});

test("shiftwork, baking, the school student minimum and the 10 hour rest are Retail only", () => {
  for (const body of [
    { isShiftworker: true },
    { isFullTimeSchoolStudent: true },
    { hasRestAgreement: true },
    { personAllowances: { hasFirstAid: true, hasLiquorLicence: false, launders: false } },
    { apprentice: { schemeId: "fourYearFrom2014", startDate: "2025-02-03", keepsPriorRate: false } },
  ]) {
    const outcome = merge(NO_WAGE_EXTRAS, body, fastFood);
    assert.equal(outcome.ok, false, JSON.stringify(body));
    assert.equal(outcome.ok === false && outcome.status, 409);
    const unset = merge(NO_WAGE_EXTRAS, body, noAward);
    assert.equal(unset.ok === false && unset.status, 409);
    assert.equal(merge(NO_WAGE_EXTRAS, body, retailCasual).ok, true, JSON.stringify(body));
  }
});

test("laundry is in both awards", () => {
  const outcome = merge(NO_WAGE_EXTRAS, { personAllowances: { hasFirstAid: false, hasLiquorLicence: false, launders: true } }, fastFood);
  assert.equal(outcome.ok, true);
});

test("a stale Retail setting never blocks an unrelated edit after the store moves to Fast Food", () => {
  const saved = { ...NO_WAGE_EXTRAS, isShiftworker: true, hasRestAgreement: true };
  const outcome = merge(saved, { rosterCycle: { weeks: 4, firstWeekStart: "2027-01-04" } }, fastFood);
  assert.equal(outcome.ok, true);
});

test("baking needs shiftwork, and turning shiftwork off clears baking", () => {
  const baking = merge(NO_WAGE_EXTRAS, { isBakingProduction: true }, retailCasual);
  assert.equal(baking.ok === false && baking.status, 400);
  const both = merge(NO_WAGE_EXTRAS, { isShiftworker: true, isBakingProduction: true }, retailCasual);
  assert.ok(both.ok);
  const off = merge(both.extras, { isShiftworker: false }, retailCasual);
  assert.ok(off.ok);
  assert.equal(off.extras.isBakingProduction, false);
});

test("the school student minimum is for casuals, and clears when they stop being casual", () => {
  const partTime = { ...retailCasual, employmentType: "partTime" as const };
  const refused = merge(NO_WAGE_EXTRAS, { isFullTimeSchoolStudent: true }, partTime);
  assert.equal(refused.ok === false && refused.status, 400);
  const saved = { ...NO_WAGE_EXTRAS, isFullTimeSchoolStudent: true };
  const moved = merge(saved, {}, partTime);
  assert.ok(moved.ok);
  assert.equal(moved.extras.isFullTimeSchoolStudent, false);
});

test("an apprenticeship needs a real scheme that fits its start date, after the date of birth", () => {
  const scheme = (schemeId: string, startDate: string) => ({ apprentice: { schemeId, startDate, keepsPriorRate: false } });
  assert.equal(merge(NO_WAGE_EXTRAS, scheme("nope", "2025-02-03"), retailCasual).ok, false);
  assert.equal(merge(NO_WAGE_EXTRAS, scheme("fourYearBefore2014", "2025-02-03"), retailCasual).ok, false);
  assert.equal(merge(NO_WAGE_EXTRAS, scheme("fourYearFrom2014", "2013-02-03"), retailCasual).ok, false);
  assert.equal(merge(NO_WAGE_EXTRAS, scheme("fourYearFrom2014", "2009-01-01"), retailCasual).ok, false);
  assert.equal(merge(NO_WAGE_EXTRAS, scheme("fourYearFrom2014", "2025-02-30"), retailCasual).ok, false);
  const fine = merge(NO_WAGE_EXTRAS, scheme("fourYearFrom2014", "2025-02-03"), retailCasual);
  assert.ok(fine.ok);
  assert.deepEqual(fine.extras.apprentice, { schemeId: "fourYearFrom2014", startDate: "2025-02-03", keepsPriorRate: false });
  assert.ok(merge(fine.extras, { apprentice: null }, retailCasual).ok);
});

test("a roster cycle is 2 to 4 weeks and starts on the store's week start day", () => {
  assert.equal(merge(NO_WAGE_EXTRAS, { rosterCycle: { weeks: 1, firstWeekStart: "2027-01-04" } }, retailCasual).ok, false);
  assert.equal(merge(NO_WAGE_EXTRAS, { rosterCycle: { weeks: 5, firstWeekStart: "2027-01-04" } }, retailCasual).ok, false);
  assert.equal(merge(NO_WAGE_EXTRAS, { rosterCycle: { weeks: 2.5, firstWeekStart: "2027-01-04" } }, retailCasual).ok, false);
  // 5 January 2027 is a Tuesday
  const wrongDay = merge(NO_WAGE_EXTRAS, { rosterCycle: { weeks: 2, firstWeekStart: "2027-01-05" } }, retailCasual);
  assert.equal(wrongDay.ok === false && wrongDay.status, 400);
  assert.ok(merge(NO_WAGE_EXTRAS, { rosterCycle: { weeks: 2, firstWeekStart: "2027-01-05" } }, { ...retailCasual, storeWeekStartDay: 2 }).ok);
  assert.ok(merge(NO_WAGE_EXTRAS, { rosterCycle: { weeks: 4, firstWeekStart: "2027-01-04" } }, retailCasual).ok);
});

test("bad shapes are refused", () => {
  assert.equal(readStaffWageExtrasPatch({ isShiftworker: "yes" }, today).ok, false);
  assert.equal(readStaffWageExtrasPatch({ personAllowances: { hasFirstAid: true } }, today).ok, false);
  assert.equal(readStaffWageExtrasPatch({ apprentice: "4 year" }, today).ok, false);
  assert.equal(readStaffWageExtrasPatch({ rosterCycle: { weeks: 2 } }, today).ok, false);
});

test("apprentice year and adult status come from the dates", () => {
  assert.equal(apprenticeYearOn("2025-02-03", "2025-02-03"), 1);
  assert.equal(apprenticeYearOn("2025-02-03", "2026-02-02"), 1);
  assert.equal(apprenticeYearOn("2025-02-03", "2026-02-03"), 2);
  assert.equal(apprenticeYearOn("2024-02-29", "2027-03-01"), 4);
  assert.equal(isAdultApprentice("2004-02-03", "2025-02-03"), true);
  assert.equal(isAdultApprentice("2004-02-04", "2025-02-03"), false);
});

test("apprenticeStageOn counts 6 month stages", () => {
  assert.equal(apprenticeStageOn("2026-01-15", "2026-01-15"), 1);
  assert.equal(apprenticeStageOn("2026-01-15", "2026-07-14"), 1);
  assert.equal(apprenticeStageOn("2026-01-15", "2026-07-15"), 2);
  assert.equal(apprenticeStageOn("2026-01-15", "2027-01-15"), 3);
  assert.equal(apprenticeStageOn("2026-01-15", "2027-07-15"), 4);
});

const hospitalityFullTimer: StaffWageContext = { ...retailCasual, storeAwardCode: "MA000009", employmentType: "fullTime" };
const restaurantCasual: StaffWageContext = { ...retailCasual, storeAwardCode: "MA000119" };

test("serves alcohol and trade qualified are Restaurant and Hospitality only", () => {
  const served = merge(NO_WAGE_EXTRAS, { servesAlcohol: true, tradeQualified: true }, restaurantCasual);
  assert.ok(served.ok && served.extras.servesAlcohol && served.extras.tradeQualified);
  for (const context of [retailCasual, fastFood]) {
    const refused = merge(NO_WAGE_EXTRAS, { servesAlcohol: true }, context);
    assert.ok(!refused.ok && refused.status === 409);
  }
  const noAwardYet = merge(NO_WAGE_EXTRAS, { tradeQualified: true }, noAward);
  assert.ok(!noAwardYet.ok && /award first/.test(noAwardYet.message));
  const badShape = merge(NO_WAGE_EXTRAS, { servesAlcohol: "yes" }, restaurantCasual);
  assert.ok(!badShape.ok && badShape.status === 400);
  // A stale tick from another award never blocks an unrelated edit
  const stale = merge({ ...NO_WAGE_EXTRAS, servesAlcohol: true }, { isShiftworker: false }, retailCasual);
  assert.ok(stale.ok);
});

test("a Hospitality full timer's day length is 7.6 to 11.5 hours, in minutes", () => {
  const nine = merge(NO_WAGE_EXTRAS, { fullTimeDailyMinutes: 570 }, hospitalityFullTimer);
  assert.ok(nine.ok && nine.extras.fullTimeDailyMinutes === 570);
  for (const minutes of [455, 691, 480.5, "480"]) {
    const refused = merge(NO_WAGE_EXTRAS, { fullTimeDailyMinutes: minutes }, hospitalityFullTimer);
    assert.ok(!refused.ok && refused.status === 400, String(minutes));
  }
  const restaurant = merge(NO_WAGE_EXTRAS, { fullTimeDailyMinutes: 480 }, { ...hospitalityFullTimer, storeAwardCode: "MA000119" });
  assert.ok(!restaurant.ok && restaurant.status === 409);
  const casual = merge(NO_WAGE_EXTRAS, { fullTimeDailyMinutes: 480 }, { ...hospitalityFullTimer, employmentType: "casual" });
  assert.ok(!casual.ok && casual.status === 400);
  const cleared = merge(NO_WAGE_EXTRAS, { fullTimeDailyMinutes: null }, hospitalityFullTimer);
  assert.ok(cleared.ok && cleared.extras.fullTimeDailyMinutes === null);
});

test("the day length clears when a full timer becomes part time", () => {
  const moved = merge({ ...NO_WAGE_EXTRAS, fullTimeDailyMinutes: 570 }, {}, { ...hospitalityFullTimer, employmentType: "partTime" });
  assert.ok(moved.ok && moved.extras.fullTimeDailyMinutes === null);
});

test("own tools and Hospitality first aid follow the store's award", () => {
  const allowances = (extra: Record<string, boolean>) => ({
    personAllowances: { hasFirstAid: false, hasLiquorLicence: false, launders: false, providesOwnTools: false, ...extra },
  });
  const tools = merge(NO_WAGE_EXTRAS, allowances({ providesOwnTools: true }), restaurantCasual);
  assert.ok(tools.ok && tools.extras.personAllowances.providesOwnTools);
  const retailTools = merge(NO_WAGE_EXTRAS, allowances({ providesOwnTools: true }), retailCasual);
  assert.ok(!retailTools.ok && /tools allowance/.test(retailTools.message));
  const firstAid = merge(NO_WAGE_EXTRAS, allowances({ hasFirstAid: true, launders: true }), hospitalityFullTimer);
  assert.ok(firstAid.ok);
  const restaurantFirstAid = merge(NO_WAGE_EXTRAS, allowances({ hasFirstAid: true }), restaurantCasual);
  assert.ok(!restaurantFirstAid.ok && /first aid/.test(restaurantFirstAid.message));
  const restaurantLaundry = merge(NO_WAGE_EXTRAS, allowances({ launders: true }), restaurantCasual);
  assert.ok(restaurantLaundry.ok);
  // Older pages that do not send own tools read it as off
  const older = merge(NO_WAGE_EXTRAS, { personAllowances: { hasFirstAid: false, hasLiquorLicence: false, launders: true } }, restaurantCasual);
  assert.ok(older.ok && older.extras.personAllowances.providesOwnTools === false);
});

test("Restaurant and Hospitality apprentices can be saved", () => {
  const apprentice = { schemeId: "cookingFourYear", startDate: "2026-02-02", keepsPriorRate: false };
  assert.ok(merge(NO_WAGE_EXTRAS, { apprentice }, restaurantCasual).ok);
  const waiting = { schemeId: "waitingTwoYear", startDate: "2026-02-02", keepsPriorRate: false };
  assert.ok(merge(NO_WAGE_EXTRAS, { apprentice: waiting }, hospitalityFullTimer).ok);
  const wrongAward = merge(NO_WAGE_EXTRAS, { apprentice: waiting }, restaurantCasual);
  assert.ok(!wrongAward.ok && wrongAward.status === 400);
});

test("pay arrangements Eebra does not cost are full time only and follow the award", () => {
  assert.ok(merge(NO_WAGE_EXTRAS, { payArrangement: "loadedRate" }, hospitalityFullTimer).ok);
  const restaurantFullTimer = { ...hospitalityFullTimer, storeAwardCode: "MA000119" as const };
  assert.ok(merge(NO_WAGE_EXTRAS, { payArrangement: "annualised" }, restaurantFullTimer).ok);
  const noLoaded = merge(NO_WAGE_EXTRAS, { payArrangement: "loadedRate" }, restaurantFullTimer);
  assert.ok(!noLoaded.ok && noLoaded.status === 409);
  const retail = merge(NO_WAGE_EXTRAS, { payArrangement: "annualised" }, { ...hospitalityFullTimer, storeAwardCode: "MA000004" });
  assert.ok(!retail.ok && retail.status === 409);
  const casual = merge(NO_WAGE_EXTRAS, { payArrangement: "annualised" }, { ...hospitalityFullTimer, employmentType: "casual" });
  assert.ok(!casual.ok && casual.status === 400);
  const moved = merge({ ...NO_WAGE_EXTRAS, payArrangement: "managerSalary" }, {}, { ...hospitalityFullTimer, employmentType: "partTime" });
  assert.ok(moved.ok && moved.extras.payArrangement === null);
  const bad = merge(NO_WAGE_EXTRAS, { payArrangement: "salary" }, hospitalityFullTimer);
  assert.ok(!bad.ok && bad.status === 400);
});

test("a rostered day off pattern repeats every 1 to 4 weeks from its first date", () => {
  const fortnightly = { everyWeeks: 2, firstDate: "2027-01-08" };
  assert.equal(isDayOffOn(fortnightly, "2027-01-08"), true);
  assert.equal(isDayOffOn(fortnightly, "2027-01-22"), true);
  assert.equal(isDayOffOn(fortnightly, "2027-01-15"), false);
  assert.equal(isDayOffOn(fortnightly, "2027-01-09"), false);
  // Before the first one there is none, and across the April daylight saving change it still lands
  assert.equal(isDayOffOn(fortnightly, "2026-12-25"), false);
  assert.equal(isDayOffOn({ everyWeeks: 1, firstDate: "2027-03-29" }, "2027-04-05"), true);
  assert.equal(isDayOffOn(null, "2027-01-08"), false);
});

test("a rostered day off is for Restaurant and Hospitality full and part timers, and clears for a casual", () => {
  const pattern = { everyWeeks: 4, firstDate: "2027-01-08" };
  const saved = merge(NO_WAGE_EXTRAS, { dayOffPattern: pattern }, hospitalityFullTimer);
  assert.ok(saved.ok && saved.extras.dayOffPattern?.everyWeeks === 4);
  const partTime = merge(NO_WAGE_EXTRAS, { dayOffPattern: pattern }, { ...hospitalityFullTimer, storeAwardCode: "MA000119", employmentType: "partTime" });
  assert.ok(partTime.ok);
  const retail = merge(NO_WAGE_EXTRAS, { dayOffPattern: pattern }, { ...hospitalityFullTimer, storeAwardCode: "MA000004" });
  assert.ok(!retail.ok && retail.status === 409);
  const casual = merge(NO_WAGE_EXTRAS, { dayOffPattern: pattern }, { ...hospitalityFullTimer, employmentType: "casual" });
  assert.ok(!casual.ok && casual.status === 400);
  for (const bad of [{ everyWeeks: 5, firstDate: "2027-01-08" }, { everyWeeks: 0, firstDate: "2027-01-08" }, { everyWeeks: 2, firstDate: "2027-02-30" }, "friday"]) {
    const refused = merge(NO_WAGE_EXTRAS, { dayOffPattern: bad }, hospitalityFullTimer);
    assert.ok(!refused.ok && refused.status === 400, JSON.stringify(bad));
  }
  const nowCasual = merge({ ...NO_WAGE_EXTRAS, dayOffPattern: pattern }, {}, { ...hospitalityFullTimer, employmentType: "casual" });
  assert.ok(nowCasual.ok && nowCasual.extras.dayOffPattern === null);
  const staysPartTime = merge({ ...NO_WAGE_EXTRAS, dayOffPattern: pattern }, {}, { ...hospitalityFullTimer, employmentType: "partTime" });
  assert.ok(staysPartTime.ok && staysPartTime.extras.dayOffPattern !== null);
});

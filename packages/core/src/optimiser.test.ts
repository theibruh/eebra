import { test } from "node:test";
import assert from "node:assert/strict";
import { optimiseRoster, type OptimiserTemplate } from "./optimiser.ts";
import { addDays, weekDates } from "./roster-week.ts";
import { emptyStandingShifts, planStandingFill } from "./standing-shifts.ts";
import { type WeekAvailability } from "./staff-availability.ts";
import { type TimeOffItem } from "./staff-requests.ts";
import { WEEK, DAYS, MONDAY, TUESDAY, WEDNESDAY, SUNDAY, DAY_BEFORE, person, DAY_SHIFT, MORNING, AFTERNOON, LATE, hoursOn, shiftFrom, input, weekTotal, applied, assertNoNewMustFix, randomWeek } from "./optimiser-fixtures.ts";

test("refuses a locked week, a store with no award, no opening hours, no staff, no shifts or no days left", () => {
  assert.equal(optimiseRoster(input({ locked: true })).status, "locked");
  assert.equal(optimiseRoster(input({ store: { ...input().store, awardCode: null } })).status, "noAward");
  assert.equal(optimiseRoster(input({ store: { ...input().store, openingHours: null } })).status, "noOpeningHours");
  assert.equal(optimiseRoster(input({ people: [] })).status, "noStaff");
  assert.equal(optimiseRoster(input({ templates: [] })).status, "noTemplates");
  assert.equal(optimiseRoster(input({ today: SUNDAY })).status, "noDaysLeft");
  for (const status of ["locked", "noAward", "noOpeningHours"] as const) {
    const result = optimiseRoster(input({ locked: status === "locked", store: { ...input().store, awardCode: status === "noAward" ? null : "MA000003", openingHours: status === "noOpeningHours" ? null : input().store.openingHours } }));
    assert.deepEqual(result.changes, []);
  }
});

test("fills a day nobody is on", () => {
  const result = optimiseRoster(input());
  assert.equal(result.status, "ok");
  assert.deepEqual(result.changes, [
    { kind: "add", staffId: "P1", date: MONDAY, templateId: "T_DAY", previousTemplateId: null, previousTimes: null, why: "cover" },
  ]);
  assert.equal(result.gapsBefore.length, 1);
  assert.equal(result.gapsBefore[0]?.cover.status, "uncovered");
  assert.deepEqual(result.gapsLeft, []);
  assert.ok(weekTotal(result.after) > weekTotal(result.before));
  assert.equal(result.before.weekCents, 0);
});

test("picks the cheaper person: a 16 year old junior over an adult", () => {
  const result = optimiseRoster(input({ people: [person("ADULT"), person("JUNIOR", { dateOfBirth: "2010-06-01" })] }));
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0]?.staffId, "JUNIOR");
});

test("covers a short gap with the short shift, not the long one", () => {
  const result = optimiseRoster(
    input({
      store: { ...input().store, openingHours: hoursOn({ open: "09:00", close: "13:00", minStaff: 1 }, "1") },
      templates: [DAY_SHIFT, MORNING],
    }),
  );
  assert.deepEqual(result.changes.map((change) => change.templateId), ["T_AM"]);
});

test("meets a minimum of two with two people, and reports what one person can't cover", () => {
  const twoNeeded = input({ store: { ...input().store, openingHours: hoursOn({ open: "09:00", close: "17:00", minStaff: 2 }, "1") } });
  const both = optimiseRoster({ ...twoNeeded, people: [person("P1"), person("P2")] });
  assert.equal(both.changes.length, 2);
  assert.deepEqual(both.gapsLeft, []);
  const one = optimiseRoster(twoNeeded);
  assert.equal(one.changes.length, 1);
  assert.equal(one.gapsLeft.length, 1);
  assert.equal(one.gapsLeft[0]?.cover.status, "short");
});

test("never rosters someone on approved or waiting time off", () => {
  for (const status of ["approved", "pending"] as const) {
    const timeOff: TimeOffItem[] = [
      { requestId: "R1", staffId: "P1", kind: "annualLeave", startDate: MONDAY, endDate: MONDAY, status, shortNotice: false },
    ];
    const result = optimiseRoster(input({ timeOff }));
    assert.deepEqual(result.changes, [], status);
    assert.equal(result.gapsLeft.length, 1);
  }
  // A cancelled request doesn't stop it
  const cancelled = optimiseRoster(
    input({ timeOff: [{ requestId: "R1", staffId: "P1", kind: "annualLeave", startDate: MONDAY, endDate: MONDAY, status: "cancelled", shortNotice: false }] }),
  );
  assert.equal(cancelled.changes.length, 1);
});

test("never rosters someone outside their approved availability", () => {
  const weekendsOnly: WeekAvailability = { "1": null, "2": null, "3": null, "4": null, "5": null, "6": { from: "00:00", to: "24:00" }, "7": { from: "00:00", to: "24:00" } };
  const result = optimiseRoster(input({ availability: [{ staffId: "P1", effectiveFrom: "2026-01-01", days: weekendsOnly }] }));
  assert.deepEqual(result.changes, []);
  // Free from 1pm Monday: the afternoon half fits, the morning stays a gap
  const afternoons: WeekAvailability = { ...weekendsOnly, "1": { from: "13:00", to: "24:00" } };
  const half = optimiseRoster(input({ templates: [DAY_SHIFT, MORNING, AFTERNOON], availability: [{ staffId: "P1", effectiveFrom: "2026-01-01", days: afternoons }] }));
  assert.deepEqual(half.changes.map((change) => change.templateId), ["T_PM"]);
  assert.equal(half.gapsLeft.length, 1);
});

test("never takes someone past their max weekly hours", () => {
  const result = optimiseRoster(
    input({
      people: [person("P1", { maxWeeklyHours: 10 })],
      shifts: [shiftFrom("P1", TUESDAY, DAY_SHIFT)],
    }),
  );
  // 7.5 hours already, another 7.5 would make 15
  assert.deepEqual(result.changes, []);
  const roomForMorning = optimiseRoster(
    input({ people: [person("P1", { maxWeeklyHours: 12 })], shifts: [shiftFrom("P1", TUESDAY, DAY_SHIFT)], templates: [DAY_SHIFT, MORNING] }),
  );
  assert.deepEqual(roomForMorning.changes.map((change) => change.templateId), ["T_AM"]);
});

test("never changes today or a past day", () => {
  const everyDay = hoursOn({ open: "09:00", close: "17:00", minStaff: 1 }, "1", "2", "3", "4", "5", "6", "7");
  const result = optimiseRoster(input({ today: WEDNESDAY, store: { ...input().store, openingHours: everyDay }, people: [person("P1"), person("P2")] }));
  assert.ok(result.changes.length > 0);
  for (const change of result.changes) assert.ok(change.date > WEDNESDAY, change.date);
  assert.ok(result.gapsBefore.every((day) => day.date > WEDNESDAY));
});

test("keeps the draft as it is when cover is already met", () => {
  const draft = [shiftFrom("P1", MONDAY, DAY_SHIFT)];
  const result = optimiseRoster(input({ people: [person("P1"), person("JUNIOR", { dateOfBirth: "2010-06-01" })], shifts: draft }));
  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.after, result.before);
});

test("with rearrange on, swaps a draft shift for a cheaper person and never costs more", () => {
  const draft = [shiftFrom("ADULT", MONDAY, DAY_SHIFT)];
  const result = optimiseRoster(
    input({ rearrange: true, people: [person("ADULT"), person("JUNIOR", { dateOfBirth: "2010-06-01" })], shifts: draft }),
  );
  assert.ok(weekTotal(result.after) < weekTotal(result.before));
  assert.deepEqual(
    result.changes.map((change) => [change.kind, change.staffId, change.why]),
    [
      ["remove", "ADULT", "cheaper"],
      ["add", "JUNIOR", "cheaper"],
    ],
  );
  assert.deepEqual(result.gapsLeft, []);
});

test("with rearrange on, drops a shift cover doesn't need", () => {
  const draft = [shiftFrom("P1", MONDAY, DAY_SHIFT), shiftFrom("P2", MONDAY, DAY_SHIFT)];
  const result = optimiseRoster(input({ rearrange: true, people: [person("P1"), person("P2")], shifts: draft }));
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0]?.kind, "remove");
  assert.ok(weekTotal(result.after) < weekTotal(result.before));
});

test("with rearrange on, never moves a sick call, a cover shift, a ticked shift, an agreed shift or a shift outside opening hours", () => {
  const partTimer = person("PT", {
    employmentType: "partTime",
    standingShifts: { ...emptyStandingShifts(), "1": "T_DAY" },
  });
  const everyDay = hoursOn({ open: "09:00", close: "17:00", minStaff: 1 }, "1", "2", "3", "4");
  const stocktake: OptimiserTemplate = { templateId: "T_STOCK", startTime: "18:00", endTime: "22:00", unpaidBreakMinutes: 0 };
  const draft = [
    shiftFrom("PT", MONDAY, DAY_SHIFT),
    shiftFrom("A", MONDAY, DAY_SHIFT),
    shiftFrom("A", TUESDAY, DAY_SHIFT, { absence: { reason: "sick", paidLeave: false } }),
    shiftFrom("B", TUESDAY, DAY_SHIFT, { coversStaffId: "A" }),
    shiftFrom("C", TUESDAY, DAY_SHIFT),
    shiftFrom("C", WEDNESDAY, DAY_SHIFT, { extraHoursAgreed: true }),
    shiftFrom("B", WEDNESDAY, DAY_SHIFT, { staffNote: "Bring the keys" }),
    shiftFrom("D", WEDNESDAY, DAY_SHIFT),
    shiftFrom("D", DAYS[3]!, stocktake),
  ];
  const result = optimiseRoster(
    input({
      rearrange: true,
      store: { ...input().store, openingHours: everyDay },
      people: [partTimer, person("A"), person("B"), person("C"), person("D"), person("JUNIOR", { dateOfBirth: "2010-06-01" })],
      templates: [DAY_SHIFT, stocktake],
      shifts: draft,
      useStandingShifts: true,
    }),
  );
  const touched = new Set(result.changes.map((change) => `${change.date}|${change.staffId}`));
  for (const kept of [`${MONDAY}|PT`, `${TUESDAY}|A`, `${TUESDAY}|B`, `${WEDNESDAY}|B`, `${WEDNESDAY}|C`, `${DAYS[3]}|D`]) {
    assert.ok(!touched.has(kept), kept);
  }
  // Monday's second person and Tuesday's C aren't needed for cover, so they go; Wednesday's D is swapped for the junior
  assert.ok(touched.has(`${MONDAY}|A`));
  assert.ok(touched.has(`${TUESDAY}|C`));
  assert.ok(touched.has(`${WEDNESDAY}|D`));
});

test("only puts people on shifts in their own areas, except a usual shift, and never moves a shift in an area", () => {
  const kitchen: OptimiserTemplate = { ...DAY_SHIFT, areaId: "KITCHEN" };
  const cook = person("COOK", { areaIds: ["KITCHEN"] });
  // Cheaper, but works the bar
  const junior = person("JUNIOR", { dateOfBirth: "2010-06-01", areaIds: ["BAR"] });
  const result = optimiseRoster(input({ people: [cook, junior], templates: [kitchen] }));
  assert.deepEqual([...new Set(result.changes.map((change) => change.staffId))], ["COOK"]);
  const usual = person("JUNIOR", { dateOfBirth: "2010-06-01", areaIds: ["BAR"], employmentType: "partTime", standingShifts: { ...emptyStandingShifts(), "1": kitchen.templateId } });
  assert.deepEqual(optimiseRoster(input({ people: [usual], templates: [kitchen] })).changes.map((change) => change.why), ["standing"]);
  const draft = [shiftFrom("COOK", MONDAY, kitchen, { area: { areaId: "KITCHEN", name: "Kitchen" } })];
  const everyone = person("ANYWHERE", { dateOfBirth: "2010-06-01" });
  assert.deepEqual(optimiseRoster(input({ rearrange: true, people: [cook, everyone], templates: [kitchen], shifts: draft })).changes, []);
});

test("puts a part timer's standing shifts in first, and nobody else's", () => {
  const partTimer = person("PT", { employmentType: "partTime", standingShifts: { ...emptyStandingShifts(), "2": "T_DAY" } });
  const casual = person("CAS", { standingShifts: { ...emptyStandingShifts(), "3": "T_DAY" } });
  const result = optimiseRoster(input({ store: { ...input().store, openingHours: hoursOn(null) }, people: [partTimer, casual] }));
  // Every day closed: the part timer's Tuesday is skipped too, since a closed day is never rostered
  assert.deepEqual(result.changes, []);
  const open = optimiseRoster(
    input({ store: { ...input().store, openingHours: hoursOn({ open: "09:00", close: "17:00", minStaff: 1 }, "2", "3") }, people: [partTimer, casual] }),
  );
  const tuesday = open.changes.find((change) => change.date === TUESDAY);
  assert.deepEqual(tuesday, { kind: "add", staffId: "PT", date: TUESDAY, templateId: "T_DAY", previousTemplateId: null, previousTimes: null, why: "standing" });
  const wednesday = open.changes.find((change) => change.date === WEDNESDAY);
  assert.equal(wednesday?.why, "cover");
  const without = optimiseRoster(
    input({ useStandingShifts: false, store: { ...input().store, openingHours: hoursOn({ open: "09:00", close: "17:00", minStaff: 1 }, "2") }, people: [partTimer, casual] }),
  );
  assert.equal(without.changes[0]?.why, "cover");
});

test("a shift past midnight covers a store open until 24:00 and the next morning", () => {
  const hours = hoursOn({ open: "18:00", close: "24:00", minStaff: 1 }, "1");
  hours["2"] = { open: "00:00", close: "02:00", minStaff: 1 };
  const result = optimiseRoster(input({ store: { ...input().store, openingHours: hours }, templates: [LATE] }));
  assert.deepEqual(result.changes.map((change) => [change.date, change.templateId]), [[MONDAY, "T_LATE"]]);
  assert.deepEqual(result.gapsLeft, []);
});

test("never puts someone on a shift that overlaps their own shift from the night before", () => {
  const early: OptimiserTemplate = { templateId: "T_EARLY", startTime: "01:00", endTime: "09:00", unpaidBreakMinutes: 30 };
  const hours = hoursOn({ open: "01:00", close: "09:00", minStaff: 1 }, "1");
  const result = optimiseRoster(
    input({
      store: { ...input().store, openingHours: hours },
      templates: [early],
      nearbyShifts: [{ staffId: "P1", date: DAY_BEFORE, startTime: "18:00", endTime: "02:00", unpaidBreakMinutes: 30 }],
    }),
  );
  assert.deepEqual(result.changes, []);
});

test("never uses someone Eebra can't cost, and says who", () => {
  const result = optimiseRoster(input({ people: [person("NOLEVEL", { classification: null }), person("NOTYPE", { employmentType: null })] }));
  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.notCostable, ["NOLEVEL", "NOTYPE"]);
});

test("never adds a must fix roster rule: a Retail casual's third weekend day is left alone", () => {
  // Retail 15.7(d),(e) and 15.8 have must fix rules; build a week where adding a Sunday would break 15.8 style
  // limits and check through the rule checker that nothing new must be fixed
  const retail = { ...input().store, awardCode: "MA000004" as const };
  const people = [person("R1", { classification: { awardCode: "MA000004", levelId: "L1" } })];
  const everyDay = hoursOn({ open: "09:00", close: "17:00", minStaff: 1 }, "1", "2", "3", "4", "5", "6", "7");
  const result = optimiseRoster(input({ store: { ...retail, openingHours: everyDay }, people }));
  assertNoNewMustFix(input({ store: { ...retail, openingHours: everyDay }, people }), result);
  // One person can't work all seven days without a rule to fix, so some days are left
  assert.ok(result.changes.length < 7);
  assert.ok(result.gapsLeft.length > 0);
});

test("gives the same answer every time, whatever order the input comes in", () => {
  const people = [person("C"), person("A"), person("B", { dateOfBirth: "2009-01-01" })];
  const everyDay = hoursOn({ open: "09:00", close: "17:00", minStaff: 2 }, "1", "2", "3", "4", "5");
  const first = optimiseRoster(input({ people, store: { ...input().store, openingHours: everyDay }, templates: [DAY_SHIFT, MORNING, AFTERNOON] }));
  const second = optimiseRoster(
    input({ people: [...people].reverse(), store: { ...input().store, openingHours: everyDay }, templates: [AFTERNOON, DAY_SHIFT, MORNING] }),
  );
  assert.deepEqual(second.changes, first.changes);
  assert.deepEqual(second.after, first.after);
});

test("stops with what it has when it runs out of wage engine runs", () => {
  const everyDay = hoursOn({ open: "09:00", close: "17:00", minStaff: 1 }, "1", "2", "3", "4", "5", "6", "7");
  const base = input({ people: [person("A"), person("B"), person("C")], store: { ...input().store, openingHours: everyDay } });
  const result = optimiseRoster({ ...base, maxCostChecks: 5 });
  assert.equal(result.stoppedEarly, true);
  assert.ok(result.costChecks <= 5);
  assertNoNewMustFix(base, result);
  const full = optimiseRoster(base);
  assert.equal(full.stoppedEarly, false);
});

test("a store with 30 staff and 10 shifts finishes inside its budget", () => {
  const templates: OptimiserTemplate[] = Array.from({ length: 10 }, (_unused, index) => {
    const start = 6 + index;
    const end = Math.min(start + 4 + (index % 4) * 2, 24);
    const clock = (hour: number) => `${String(hour).padStart(2, "0")}:00`;
    return { templateId: `T${String(index).padStart(2, "0")}`, startTime: clock(start), endTime: clock(end), unpaidBreakMinutes: end - start > 5 ? 30 : 0 };
  });
  const people = Array.from({ length: 30 }, (_unused, index) =>
    person(`S${String(index).padStart(2, "0")}`, {
      dateOfBirth: index % 5 === 0 ? "2009-03-03" : "1992-04-04",
      employmentType: index % 7 === 0 ? "partTime" : index % 11 === 0 ? "fullTime" : "casual",
      maxWeeklyHours: index % 3 === 0 ? 20 : null,
    }),
  );
  const everyDay = hoursOn({ open: "07:00", close: "22:00", minStaff: 3 }, "1", "2", "3", "4", "5", "6", "7");
  const started = Date.now();
  const result = optimiseRoster(input({ people, templates, store: { ...input().store, openingHours: everyDay } }));
  const tookMs = Date.now() - started;
  assert.equal(result.status, "ok");
  assert.ok(result.changes.length > 0);
  assert.deepEqual(result.gapsLeft, []);
  assert.equal(result.stoppedEarly, false);
  // Printed so a slow change shows in the test output
  console.log(`30 staff, 10 shifts: ${result.changes.length} changes, ${result.costChecks} wage engine runs, ${tookMs} ms`);
  // Then rearranging that full week, the heaviest case
  const filled = input({ people, templates, store: { ...input().store, openingHours: everyDay } });
  const rearranged = optimiseRoster({ ...filled, shifts: applied(filled, result), rearrange: true });
  assert.ok(weekTotal(rearranged.after) <= weekTotal(rearranged.before));
  assert.deepEqual(rearranged.gapsLeft, []);
  assert.equal(rearranged.stoppedEarly, false);
  console.log(`rearranging it: ${rearranged.changes.length} changes, ${rearranged.costChecks} wage engine runs, stopped early ${rearranged.stoppedEarly}`);
});

test("never makes a must fix rule worse: a Restaurant part timer with one day off already keeps it", () => {
  const restaurant = { ...input().store, awardCode: "MA000119" as const, openingHours: hoursOn({ open: "09:00", close: "17:00", minStaff: 1 }, "1", "2", "3", "4", "5", "6", "7") };
  const partTimer = person("PT", { employmentType: "partTime", classification: { awardCode: "MA000119", levelId: "L1" } });
  // Working Monday to Saturday: one day off, which already breaks the two days off rule
  const draft = DAYS.slice(0, 6).map((date) => shiftFrom("PT", date, MORNING));
  const base = input({ store: restaurant, people: [partTimer], templates: [MORNING, AFTERNOON], shifts: draft, today: DAY_BEFORE });
  const result = optimiseRoster(base);
  assert.ok(!result.changes.some((change) => change.date === SUNDAY && change.kind !== "remove"), "took their last day off");
  assertNoNewMustFix(base, result);
});

test("never breaks a rule in next week: no late Sunday before an early start next Monday", () => {
  const restaurant = { ...input().store, awardCode: "MA000119" as const, openingHours: hoursOn({ open: "18:00", close: "24:00", minStaff: 1 }, "7") };
  const fullTimer = person("FT", { employmentType: "fullTime", classification: { awardCode: "MA000119", levelId: "L1" } });
  const nextMonday = addDays(WEEK, 7);
  const base = input({
    store: restaurant,
    people: [fullTimer],
    templates: [LATE],
    nearbyShifts: [{ staffId: "FT", date: nextMonday, startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: 30 }],
  });
  const result = optimiseRoster(base);
  assert.deepEqual(result.changes, []);
  assert.equal(result.gapsLeft.length, 1);
  // Without next Monday's shift it is fine
  assert.equal(optimiseRoster({ ...base, nearbyShifts: [] }).changes.length, 1);
});
test("never makes a Retail run of too many days in a row longer", () => {
  const retail = { ...input().store, awardCode: "MA000004" as const, openingHours: hoursOn({ open: "09:00", close: "17:00", minStaff: 1 }, "2") };
  const worker = person("R1", { classification: { awardCode: "MA000004", levelId: "L1" } });
  // Worked every day last week and this Monday already: Monday is day 8 in a row, which already breaks the rule
  const lastWeek = weekDates(addDays(WEEK, -7)).map((date) => ({ staffId: "R1", date, startTime: "09:00", endTime: "13:00", unpaidBreakMinutes: 0 }));
  const base = input({ store: retail, people: [worker], templates: [MORNING], shifts: [shiftFrom("R1", MONDAY, MORNING)], nearbyShifts: lastWeek });
  const result = optimiseRoster(base);
  assert.deepEqual(result.changes, [], "Tuesday would be day 9 in a row");
  // A fresh person is used instead
  const withOther = optimiseRoster({ ...base, people: [worker, person("R2", { classification: { awardCode: "MA000004", levelId: "L1" } })] });
  assert.deepEqual(withOther.changes.map((change) => change.staffId), ["R2"]);
});

test("Suggest and Fill put a part timer's usual shifts on exactly the same days", () => {
  let compared = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const base = randomWeek(seed, false);
    const result = optimiseRoster({ ...base, maxCostChecks: 400 });
    if (result.status !== "ok" || result.stoppedEarly) continue;
    const costable = base.people.filter((member) => member.employmentType === "partTime" && !result.notCostable.includes(member.staffId));
    const fill = planStandingFill({
      weekStart: base.weekStart,
      today: base.today,
      awardCode: base.store.awardCode,
      openingHours: base.store.openingHours,
      people: costable,
      templates: new Map(base.templates.map((template) => [template.templateId, template])),
      shifts: [...base.shifts, ...base.nearbyShifts],
      timeOff: base.timeOff,
      availability: base.availability,
    });
    const cells = (list: readonly { date: string; staffId: string; templateId: string | null }[]) => list.map((item) => `${item.date}|${item.staffId}|${item.templateId}`).sort();
    assert.deepEqual(cells(fill.add), cells(result.changes.filter((change) => change.why === "standing")), `seed ${seed}`);
    compared += fill.add.length + fill.skipped.length;
  }
  assert.ok(compared > 50, `only ${compared} usual shifts compared`);
});

test("a shift on someone's approved day off is no cover, so another person is found", () => {
  const off: TimeOffItem[] = [{ requestId: "R1", staffId: "P1", kind: "annualLeave", startDate: MONDAY, endDate: MONDAY, status: "approved", shortNotice: false }];
  const base = input({ people: [person("P1"), person("P2")], shifts: [shiftFrom("P1", MONDAY, DAY_SHIFT)] });
  assert.deepEqual(optimiseRoster(base).gapsBefore, []);
  const result = optimiseRoster({ ...base, timeOff: off });
  assert.equal(result.gapsBefore[0]?.cover.status, "uncovered");
  assert.deepEqual(result.changes.filter((change) => change.kind === "add").map((change) => change.staffId), ["P2"]);
  assert.deepEqual(result.gapsLeft, []);
});

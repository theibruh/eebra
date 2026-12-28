import { test } from "node:test";
import assert from "node:assert/strict";
import { collectAttention, groupAttention, storesWithoutKiosk, type AttentionShift, type AttentionStaff, type AttentionStoreInput } from "./attention.ts";
import type { DayOpeningHours, OpeningHours } from "./types.ts";
import { addDays, isoWeekday } from "./roster-week.ts";

// Wednesday. With Monday week starts, this week is 14 Dec and next week is 21 Dec.
const TODAY = "2026-12-16";
const nineToFive: DayOpeningHours = { open: "09:00", close: "17:00", minStaff: 1 };

// Monday to Saturday 9 to 5, closed Sunday
function weekdayHours(day: DayOpeningHours = nineToFive): OpeningHours {
  return { "1": day, "2": day, "3": day, "4": day, "5": day, "6": day, "7": null };
}

function shift(staffId: string, date: string, startTime = "09:00", endTime = "17:00"): AttentionShift {
  return { staffId, date, startTime, endTime, unpaidBreakMinutes: 0 };
}

// One 9 to 5 shift for staffId on every day from the first date to the last, inclusive
function dailyShifts(staffId: string, first: string, last: string): AttentionShift[] {
  const shifts: AttentionShift[] = [];
  for (let date = first; date <= last; date = addDays(date, 1)) shifts.push(shift(staffId, date));
  return shifts;
}

function store(overrides: Partial<AttentionStoreInput> = {}): AttentionStoreInput {
  return {
    storeId: "S1",
    name: "Test store",
    weekStartDay: 1,
    openingHours: weekdayHours(),
    staff: [{ staffId: "A", fullName: "Alex", maxWeeklyHours: null, employmentType: "casual" }],
    shifts: dailyShifts("A", TODAY, "2026-12-27"),
    ...overrides,
  };
}

test("every open day from today covered means nothing to show", () => {
  const result = collectAttention(store(), TODAY);
  assert.equal(result.thisWeekStart, "2026-12-14");
  assert.equal(result.nextWeekStart, "2026-12-21");
  assert.equal(result.total, 0);
});

test("days before today are skipped even when nobody is on", () => {
  // The default store has no shifts on Monday 14 or Tuesday 15
  assert.deepEqual(collectAttention(store(), TODAY).thisWeek, []);
});

test("an empty open day next week shows as nobody on", () => {
  const shifts = store().shifts.filter((item) => item.date !== "2026-12-23");
  const result = collectAttention(store({ shifts }), TODAY);
  assert.equal(result.total, 1);
  assert.deepEqual(result.nextWeek, [
    {
      kind: "cover",
      dates: ["2026-12-23"],
      weekStart: "2026-12-21",
      level: "none",
      minStaff: 1,
      gaps: [{ startMinute: 540, endMinute: 1020, level: "none", fewestOn: 0 }],
    },
  ]);
});

test("a day below the minimum is short", () => {
  const hours = weekdayHours();
  hours["4"] = { open: "09:00", close: "17:00", minStaff: 2 };
  const result = collectAttention(store({ openingHours: hours }), TODAY);
  const thursday = result.thisWeek.find((item) => item.kind === "cover" && item.dates.includes("2026-12-17"));
  assert.equal(thursday?.kind === "cover" && thursday.level, "short");
});

test("an empty week is one thing to fix, not one for every day", () => {
  const result = collectAttention(store({ shifts: [] }), TODAY);
  const cover = result.nextWeek.filter((item) => item.kind === "cover");
  assert.equal(cover.length, 1);
  assert.deepEqual(cover[0]?.kind === "cover" && cover[0].dates, [
    "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26",
  ]);
  assert.equal(result.total, result.thisWeek.length + result.nextWeek.length + result.setup.length + result.requests.length);
});

test("weekly hours count past days, and only staff with a limit", () => {
  const staff: AttentionStaff[] = [
    { staffId: "A", fullName: "Alex", maxWeeklyHours: null, employmentType: "casual" },
    { staffId: "B", fullName: "Bo", maxWeeklyHours: 20, employmentType: "partTime" },
  ];
  const shifts = [...store().shifts, ...dailyShifts("B", "2026-12-14", "2026-12-16")];
  const result = collectAttention(store({ staff, shifts }), TODAY);
  assert.deepEqual(result.thisWeek, [
    {
      kind: "overHours",
      weekStart: "2026-12-14",
      staffId: "B",
      fullName: "Bo",
      paidMinutes: 24 * 60,
      maxWeeklyHours: 20,
    },
  ]);
});

test("a store without opening hours asks for them and skips cover", () => {
  const result = collectAttention(store({ openingHours: null, shifts: [] }), TODAY);
  assert.deepEqual(result.setup, [{ kind: "noOpeningHours" }]);
  assert.equal(result.total, 1);
});

test("shifts of removed staff from today on are counted, and never cover a day", () => {
  const shifts = [
    ...store().shifts.filter((item) => item.date !== "2026-12-22"),
    shift("GONE", "2026-12-15"),
    shift("GONE", "2026-12-22"),
  ];
  const result = collectAttention(store({ shifts }), TODAY);
  assert.deepEqual(result.setup, [{ kind: "removedStaffShifts", weekStart: "2026-12-21", count: 1 }]);
  assert.equal(result.nextWeek.length, 1);
  assert.equal(result.nextWeek[0]?.kind === "cover" && result.nextWeek[0].dates.join(), "2026-12-22");
});

test("last week's overnight shift covers the first morning", () => {
  // Monday 21 Dec is today and the only open day, 6am to 2pm
  const hours: OpeningHours = { "1": { open: "06:00", close: "14:00", minStaff: 1 }, "2": null, "3": null, "4": null, "5": null, "6": null, "7": null };
  const shifts = [shift("A", "2026-12-20", "22:00", "08:00"), shift("A", "2026-12-21", "08:00", "14:00")];
  const result = collectAttention(store({ openingHours: hours, shifts }), "2026-12-21");
  assert.equal(result.thisWeekStart, "2026-12-21");
  // Next Monday has nobody on, which is fine here: only this week's first morning matters
  assert.deepEqual(result.thisWeek, []);
});

test("the store's own week start day sets the weeks", () => {
  // Weeks start on Wednesday, so on Tuesday 15 Dec this week began on 9 Dec
  const result = collectAttention(store({ weekStartDay: 3, openingHours: null }), "2026-12-15");
  assert.equal(result.thisWeekStart, "2026-12-09");
  assert.equal(result.nextWeekStart, "2026-12-16");
});

test("staff without an employment type are listed once per store, sorted by name", () => {
  const staff: AttentionStaff[] = [
    { staffId: "A", fullName: "Alex", maxWeeklyHours: null, employmentType: "casual" },
    { staffId: "C", fullName: "Cam", maxWeeklyHours: null, employmentType: null },
    { staffId: "B", fullName: "Bo", maxWeeklyHours: null, employmentType: null },
  ];
  const result = collectAttention(store({ staff }), TODAY);
  assert.deepEqual(result.setup, [{ kind: "noEmploymentType", fullNames: ["Bo", "Cam"] }]);
  assert.equal(result.total, 1);
});

test("staff who all have a type add no setup line", () => {
  const result = collectAttention(store(), TODAY);
  assert.deepEqual(result.setup, []);
});

test("pay setup lines: no award, no level, no start date at 18 to 20, part timer with no agreed shifts", () => {
  const base = { maxWeeklyHours: null, hasClassification: true, startDate: "2025-01-01", hasStandingShifts: true };
  const staff: AttentionStaff[] = [
    // Turns 19 on the day, no start date
    { ...base, staffId: "A", fullName: "Alex", employmentType: "casual", dateOfBirth: "2007-12-16", startDate: null },
    // 17, no start date: the service split only matters from 18
    { ...base, staffId: "B", fullName: "Bo", employmentType: "casual", dateOfBirth: "2009-06-01", startDate: null },
    // 21 tomorrow, so 20 today
    { ...base, staffId: "C", fullName: "Cam", employmentType: "casual", dateOfBirth: "2005-12-17", startDate: null },
    { ...base, staffId: "D", fullName: "Dee", employmentType: "partTime", dateOfBirth: "1990-01-01", hasStandingShifts: false },
    { ...base, staffId: "E", fullName: "Eli", employmentType: "fullTime", dateOfBirth: "1990-01-01", hasClassification: false, hasStandingShifts: false },
  ];
  const withAward = collectAttention(store({ staff, hasAward: true, shifts: [] }), TODAY).setup;
  assert.deepEqual(
    withAward.filter((item) => item.kind !== "noOpeningHours"),
    [
      { kind: "noClassification", fullNames: ["Eli"] },
      { kind: "noStartDate", fullNames: ["Alex", "Cam"] },
      { kind: "noAgreedShifts", fullNames: ["Dee"] },
    ],
  );
  const noAward = collectAttention(store({ staff, hasAward: false, shifts: [] }), TODAY).setup;
  assert.deepEqual(
    noAward.map((item) => item.kind),
    ["noAward", "noStartDate", "noAgreedShifts"],
  );
});

test("older data without the pay fields adds no pay setup lines", () => {
  const result = collectAttention(store(), TODAY);
  assert.deepEqual(result.setup, []);
});

test("a part timer with no standing shifts: \"no agreed shifts\" under Retail and Fast Food, \"no guaranteed hours\" elsewhere", () => {
  const partTimer = {
    staffId: "D",
    fullName: "Dee",
    maxWeeklyHours: null,
    employmentType: "partTime" as const,
    hasClassification: true,
    dateOfBirth: "1990-01-01",
    startDate: "2025-01-01",
    hasStandingShifts: false,
  };
  const store = (awardCode: "MA000004" | "MA000119" | "MA000009") => ({
    storeId: "S",
    name: "Shop",
    weekStartDay: 1,
    openingHours: null,
    hasAward: true,
    awardCode,
    staff: [partTimer],
    shifts: [],
  });
  const kinds = (awardCode: "MA000004" | "MA000119" | "MA000009") =>
    collectAttention(store(awardCode), "2027-03-09").setup.map((item) => item.kind);
  assert.ok(kinds("MA000004").includes("noAgreedShifts"));
  assert.ok(!kinds("MA000119").includes("noAgreedShifts"));
  assert.ok(!kinds("MA000009").includes("noAgreedShifts"));
  // Restaurant and Hospitality still need guaranteed hours, worded as such
  assert.ok(kinds("MA000119").includes("noGuaranteedHours"));
  assert.ok(kinds("MA000009").includes("noGuaranteedHours"));
  assert.ok(!kinds("MA000004").includes("noGuaranteedHours"));
});

// Roster rule warnings (Ticket 7 push 4, on the Dashboard)

function rulesStore(shifts: AttentionShift[], overrides: Partial<AttentionStoreInput> = {}): AttentionStoreInput {
  return store({
    awardCode: "MA000003",
    staff: [{ staffId: "A", fullName: "Alex", maxWeeklyHours: null, employmentType: "casual", dateOfBirth: "1990-01-01" }],
    shifts,
    ...overrides,
  });
}

test("a roster rule warning shows under its week, with the person, day and severity", () => {
  // Fast Food: an 8 hour shift with no unpaid break needs a meal break. Friday 18 Dec this week, Tuesday 22 Dec next week.
  const result = collectAttention(rulesStore([shift("A", "2026-12-18"), shift("A", "2026-12-22")]), TODAY);
  const rule = (items: typeof result.thisWeek) => items.filter((item) => item.kind === "rosterRule");
  assert.equal(rule(result.thisWeek).length, 1);
  assert.equal(rule(result.nextWeek).length, 1);
  const first = rule(result.thisWeek)[0];
  assert.ok(first?.kind === "rosterRule");
  assert.equal(first.fullName, "Alex");
  assert.equal(first.date, "2026-12-18");
  assert.equal(first.severity, "check");
  assert.equal(first.rule, "mealBreak");
});

test("roster rule warnings on days already past are skipped", () => {
  // Monday 14 Dec is before today (Wednesday 16 Dec)
  const result = collectAttention(rulesStore([shift("A", "2026-12-14")]), TODAY);
  assert.equal(result.thisWeek.filter((item) => item.kind === "rosterRule").length, 0);
});

test("a week note stays even when the run started before today", () => {
  // Hospitality part timer on Monday to Saturday this week: only 1 day off, a week note
  const result = collectAttention(
    rulesStore(dailyShifts("A", "2026-12-14", "2026-12-19").map((item) => ({ ...item, endTime: "13:00" })), {
      awardCode: "MA000009",
      staff: [{ staffId: "A", fullName: "Alex", maxWeeklyHours: null, employmentType: "partTime", dateOfBirth: "1990-01-01" }],
    }),
    TODAY,
  );
  const notes = result.thisWeek.filter((item) => item.kind === "rosterRule");
  assert.equal(notes.length, 1);
  assert.ok(notes[0]?.kind === "rosterRule" && notes[0].date === null && notes[0].severity === "mustFix");
  assert.equal(result.total, result.thisWeek.length + result.nextWeek.length + result.setup.length);
});

test("no rule warnings without an award, or for older data with no date of birth", () => {
  const shifts = [shift("A", "2026-12-18")];
  const noAward = collectAttention(rulesStore(shifts, { awardCode: null }), TODAY);
  assert.equal(noAward.thisWeek.filter((item) => item.kind === "rosterRule").length, 0);
  const noBirthday = collectAttention(
    rulesStore(shifts, { staff: [{ staffId: "A", fullName: "Alex", maxWeeklyHours: null, employmentType: "casual" }] }),
    TODAY,
  );
  assert.equal(noBirthday.thisWeek.filter((item) => item.kind === "rosterRule").length, 0);
});

test("shifts from 3 weeks back count toward this week's rules", () => {
  // Retail: worked every day from Monday 30 Nov, so this Wednesday 16 Dec is well past 6 days in a row
  const result = collectAttention(
    rulesStore(dailyShifts("A", "2026-11-30", "2026-12-16").map((item) => ({ ...item, endTime: "13:00" })), { awardCode: "MA000004" }),
    TODAY,
  );
  const rules = result.thisWeek.flatMap((item) => (item.kind === "rosterRule" ? [item.rule] : []));
  assert.ok(rules.includes("tooManyDaysInARow"));
});

test("without week statuses, no publish lines show (older answers)", () => {
  assert.equal(collectAttention(store(), TODAY).total, 0);
});

test("next week never started or still a draft asks to publish it; this week too while shifts are to come", () => {
  const result = collectAttention(store({ weeks: [] }), TODAY);
  assert.deepEqual(result.thisWeek, [{ kind: "notPublished", weekStart: "2026-12-14" }]);
  assert.deepEqual(result.nextWeek, [{ kind: "notPublished", weekStart: "2026-12-21" }]);
});

test("a draft this week with no shifts left to come is not listed, next week still is", () => {
  const shifts = store().shifts.filter((item) => item.date >= "2026-12-21");
  const result = collectAttention(store({ shifts, openingHours: null, weeks: [] }), TODAY);
  assert.deepEqual(result.thisWeek, []);
  assert.deepEqual(result.nextWeek, [{ kind: "notPublished", weekStart: "2026-12-21" }]);
});

test("published weeks show only their unpublished changes, locked weeks show nothing", () => {
  const weeks = [
    { weekStart: "2026-12-14", status: "locked" as const, unpublishedChanges: 0 },
    { weekStart: "2026-12-21", status: "published" as const, unpublishedChanges: 3 },
  ];
  const result = collectAttention(store({ weeks }), TODAY);
  assert.deepEqual(result.thisWeek, []);
  assert.deepEqual(result.nextWeek, [{ kind: "unpublishedChanges", weekStart: "2026-12-21", count: 3 }]);
  const clean = collectAttention(store({ weeks: [{ ...weeks[1]!, unpublishedChanges: 0 }, weeks[0]!] }), TODAY);
  assert.equal(clean.total, 0);
});

test("a store with no staff gets no publish lines", () => {
  const result = collectAttention(store({ staff: [], shifts: [], openingHours: null, weeks: [] }), TODAY);
  assert.deepEqual([...result.thisWeek, ...result.nextWeek], []);
});

test("a shift someone called in sick for doesn't cover the day, and their hours don't count", () => {
  const shifts = store().shifts.map((item) => (item.date === "2026-12-23" ? { ...item, absent: true } : item));
  const result = collectAttention(store({ shifts }), TODAY);
  assert.deepEqual(
    result.nextWeek.map((item) => (item.kind === "cover" ? [item.dates.join(), item.level] : [item.kind])),
    [["2026-12-23", "none"]],
  );
  // Next week has a shift every day, 56 hours. One of them sick leaves 48, under a 50 hour limit
  const limited = collectAttention(
    store({ shifts, staff: [{ staffId: "A", fullName: "Alex", maxWeeklyHours: 50, employmentType: "casual" }] }),
    TODAY,
  );
  assert.equal(limited.nextWeek.some((item) => item.kind === "overHours"), false);
  const worked = collectAttention(
    store({ staff: [{ staffId: "A", fullName: "Alex", maxWeeklyHours: 50, employmentType: "casual" }] }),
    TODAY,
  );
  assert.equal(worked.nextWeek.some((item) => item.kind === "overHours"), true);
});

test("pending time off requests are one line that counts toward the total", () => {
  const withRequests = collectAttention({ ...store(), pendingRequests: { count: 3, shortNoticeCount: 1 } }, TODAY);
  assert.deepEqual(withRequests.requests, [{ kind: "pendingRequests", count: 3, shortNoticeCount: 1 }]);
  assert.equal(withRequests.total, collectAttention(store(), TODAY).total + 1);
});

test("no pending requests, or an older answer without the field, adds no line", () => {
  assert.deepEqual(collectAttention({ ...store(), pendingRequests: { count: 0, shortNoticeCount: 0 } }, TODAY).requests, []);
  assert.deepEqual(collectAttention(store(), TODAY).requests, []);
});

test("pending availability changes are their own line and count toward the total", () => {
  const withChanges = collectAttention({ ...store(), pendingAvailability: { count: 2, shortNoticeCount: 1 } }, TODAY);
  assert.deepEqual(withChanges.requests, [{ kind: "pendingAvailability", count: 2, shortNoticeCount: 1 }]);
  assert.equal(withChanges.total, collectAttention(store(), TODAY).total + 1);
  assert.deepEqual(collectAttention({ ...store(), pendingAvailability: { count: 0, shortNoticeCount: 0 } }, TODAY).requests, []);
});

test("clock times waiting for a decision are their own line, skipped at zero or when not sent", () => {
  const waiting = collectAttention({ ...store(), pendingClockDecisions: 3 }, TODAY);
  assert.deepEqual(waiting.requests, [{ kind: "pendingClockDecisions", count: 3 }]);
  assert.equal(waiting.total, collectAttention(store(), TODAY).total + 1);
  assert.deepEqual(collectAttention({ ...store(), pendingClockDecisions: 0 }, TODAY).requests, []);
});

test("a shift on approved time off or outside availability is listed, with no award needed", () => {
  const base = store();
  const person = base.staff[0]!;
  const day = addDays(TODAY, 1);
  const withShift = {
    ...base,
    awardCode: null,
    shifts: [{ staffId: person.staffId, date: day, startTime: "10:00", endTime: "14:00", unpaidBreakMinutes: 0 }],
    timeOff: [{ requestId: "r", staffId: person.staffId, kind: "annualLeave" as const, startDate: day, endDate: day, status: "approved" as const, shortNotice: false }],
  };
  const result = collectAttention(withShift, TODAY);
  const lines = [...result.thisWeek, ...result.nextWeek].filter((item) => item.kind === "rosterRule");
  assert.equal(lines.some((item) => item.kind === "rosterRule" && item.rule === "timeOff" && item.severity === "mustFix"), true);

  const closedDay = isoWeekday(day);
  const days = Object.fromEntries(["1", "2", "3", "4", "5", "6", "7"].map((key) => [key, Number(key) === closedDay ? null : { from: "00:00", to: "24:00" }]));
  const outside = collectAttention(
    { ...withShift, timeOff: [], availability: [{ staffId: person.staffId, effectiveFrom: addDays(TODAY, -30), days: days as never }] },
    TODAY,
  );
  assert.equal([...outside.thisWeek, ...outside.nextWeek].some((item) => item.kind === "rosterRule" && item.rule === "outsideAvailability"), true);
});

test("a store with staff and no clock in tablet is offered one, without counting as a problem", () => {
  const none = { ...store(), hasKiosk: false };
  const named = { storeId: none.storeId, name: none.name };
  assert.deepEqual(storesWithoutKiosk([none]), [named]);
  assert.deepEqual(storesWithoutKiosk([{ ...none, hasKiosk: true }, store(), { ...none, staff: [] }]), [], "switched on, not known, and nobody to clock in yet");
  assert.equal(collectAttention(none, TODAY).total, collectAttention(store(), TODAY).total);
});

test("a pay change is listed on its own and never counts as a problem", () => {
  const change = { staffId: "A", fullName: "Alex", date: "2026-12-18", reason: "birthday", age: 19, fromCents: 1800, toCents: 2100, casualCents: null } as const;
  const result = collectAttention(store({ payChanges: [change, { ...change, date: TODAY }] }), TODAY);
  assert.deepEqual(result.pay.map((item) => item.kind === "payChange" && item.past), [false, true]);
  assert.equal(result.total, collectAttention(store(), TODAY).total);
});

test("a part timer whose standing shifts reach 38 hours is named, a full timer isn't", () => {
  const base = { maxWeeklyHours: null, hasStandingShifts: true } as const;
  const staff: AttentionStaff[] = [
    { ...base, staffId: "A", fullName: "Alex", employmentType: "partTime", standingMinutes: 38 * 60 },
    { ...base, staffId: "B", fullName: "Bo", employmentType: "fullTime", standingMinutes: 38 * 60 },
    { ...base, staffId: "C", fullName: "Cy", employmentType: "partTime", standingMinutes: 38 * 60 - 1 },
  ];
  assert.deepEqual(collectAttention(store({ staff }), TODAY).setup, [{ kind: "partTimeFullWeek", fullNames: ["Alex"] }]);
});

test("a store with no staff yet gets one line, not nobody on for every day", () => {
  const result = collectAttention(store({ staff: [], shifts: [] }), TODAY);
  assert.deepEqual(result.setup, [{ kind: "noStaff" }]);
  assert.equal([...result.thisWeek, ...result.nextWeek].some((item) => item.kind === "cover"), false);
});

test("three or more of the same roster rule become one group, and nothing is lost or moved ahead", () => {
  const rule = (staffId: string, kind: "mealBreak" | "timeOff", severity: "check" | "mustFix" = "check") =>
    ({ kind: "rosterRule", weekStart: "2026-12-28", staffId, fullName: staffId, date: "2026-12-28", severity, rule: kind, text: "x" }) as const;
  const publish = { kind: "notPublished", weekStart: "2026-12-28" } as const;
  const items = [rule("a", "mealBreak"), publish, rule("b", "timeOff"), rule("b", "mealBreak", "mustFix"), rule("c", "mealBreak"), rule("c", "timeOff")];
  const groups = groupAttention(items);
  assert.deepEqual(
    groups.map((group) => (group.together ? `${group.rule} ${group.items.length} ${group.mustFix}` : group.item.kind === "rosterRule" ? group.item.rule : group.item.kind)),
    ["mealBreak 3 true", "notPublished", "timeOff", "timeOff"],
  );
  assert.equal(groupAttention(items.slice(0, 4)).length, 4);
});

test("certificates that ran out or are about to are listed, soonest first, and count", () => {
  const held = (name: string, expiresOn: string | null) => ({ staffId: "A", fullName: "Alex", name, expiresOn });
  const clear = collectAttention(store(), TODAY).total;
  const result = collectAttention(store({ certificates: [held("First aid", "2027-01-15"), held("RSA", "2026-12-15"), held("Food handling", "2027-01-16"), held("Other", null)] }), TODAY);
  assert.deepEqual(result.certificates.map((item) => item.kind === "certificate" && [item.name, item.ranOut]), [["RSA", true], ["First aid", false]]);
  assert.equal(result.total, clear + 2);
});

test("a store with someone missing right now is never all clear", () => {
  const missing = { staffId: "A", fullName: "Alex", startTime: "09:00", phone: null, finished: false };
  const now = { timeZone: "Australia/Sydney" as const, at: "2026-12-15T22:10:00.000Z", in: [], late: [missing, { ...missing, staffId: "B", finished: true }] };
  assert.equal(collectAttention(store({ onNow: now }), TODAY).total, collectAttention(store(), TODAY).total + 1);
});

test("a shift on an approved day off doesn't cover the day, one still waiting for an answer does", () => {
  const off = (status: "approved" | "pending") => ({ requestId: "R1", staffId: "A", kind: "annualLeave" as const, startDate: "2026-12-18", endDate: "2026-12-18", status, shortNotice: false });
  const covers = (timeOff: AttentionStoreInput["timeOff"]) => collectAttention(store({ timeOff }), TODAY).thisWeek.filter((item) => item.kind === "cover");
  assert.deepEqual(covers([off("approved")]).map((item) => item.kind === "cover" && [item.dates, item.level]), [[["2026-12-18"], "none"]]);
  assert.deepEqual(covers([off("pending")]), []);
});

test("last week's final night on approved leave doesn't cover the first morning", () => {
  const early: DayOpeningHours = { open: "00:00", close: "06:00", minStaff: 1 };
  const monday = "2026-12-14";
  const given = store({
    openingHours: { "1": early, "2": null, "3": null, "4": null, "5": null, "6": null, "7": null },
    shifts: [shift("A", "2026-12-13", "22:00", "06:00"), shift("A", "2026-12-20", "22:00", "06:00")],
  });
  assert.equal(collectAttention(given, monday).thisWeek.filter((item) => item.kind === "cover").length, 0);
  const off = { requestId: "R1", staffId: "A", kind: "other" as const, startDate: "2026-12-13", endDate: "2026-12-13", status: "approved" as const, shortNotice: false };
  assert.equal(collectAttention({ ...given, timeOff: [off] }, monday).thisWeek.filter((item) => item.kind === "cover").length, 1);
});

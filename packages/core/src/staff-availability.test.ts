import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ANY_TIME_WINDOW,
  availabilityConflicts,
  availabilityFor,
  buildAvailabilityRecord,
  clockWords,
  describeWindowTimes,
  planAvailabilityNotice,
  readAvailabilityDays,
  readAvailabilityDraft,
  sameAvailability,
  shiftInsideAvailability,
  type AvailabilityPattern,
  type WeekAvailability,
} from "./staff-availability.ts";
import { DEFAULT_STORE_POLICIES } from "./store-policies.ts";

const TODAY = "2026-12-20";
// Monday to Friday 9 to 5, weekends off
const office: WeekAvailability = {
  "1": { from: "09:00", to: "17:00" },
  "2": { from: "09:00", to: "17:00" },
  "3": { from: "09:00", to: "17:00" },
  "4": { from: "09:00", to: "17:00" },
  "5": { from: "09:00", to: "17:00" },
  "6": null,
  "7": null,
};
// 2027-01-04 is a Monday
const pattern = (fields: Partial<AvailabilityPattern> = {}): AvailabilityPattern => ({ staffId: "P1", effectiveFrom: "2027-01-01", days: office, ...fields });
const shift = (date: string, startTime: string, endTime: string, staffId = "P1") => ({ staffId, date, startTime, endTime });

test("reads seven days of windows and nulls", () => {
  const reading = readAvailabilityDays(office);
  assert.equal(reading.ok, true);
  assert.equal(reading.ok && reading.days["1"]?.from, "09:00");
  assert.equal(reading.ok && reading.days["6"], null);
});

test("refuses odd days: missing, unknown, bad times, end before start, extra fields", () => {
  const { "7": _gone, ...missing } = office;
  const bad: unknown[] = [
    null,
    "week",
    [],
    missing,
    { ...office, "8": null },
    { ...office, "1": "9 to 5" },
    { ...office, "1": [] },
    { ...office, "1": { from: "9am", to: "17:00" } },
    { ...office, "1": { from: "09:00", to: "25:00" } },
    { ...office, "1": { from: "17:00", to: "09:00" } },
    { ...office, "1": { from: "09:00", to: "09:00" } },
    { ...office, "1": { from: "09:00", to: "17:00", extra: 1 } },
    { ...office, "1": { from: "24:00", to: "24:00" } },
  ];
  for (const value of bad) assert.equal(readAvailabilityDays(value).ok, false, JSON.stringify(value));
});

test("a day can run to midnight and any time is allowed", () => {
  assert.equal(readAvailabilityDays({ ...office, "5": { from: "18:00", to: "24:00" }, "6": ANY_TIME_WINDOW }).ok, true);
});

test("a draft needs a real start date that is today or later and within a year", () => {
  const good = readAvailabilityDraft({ days: office, effectiveFrom: "2027-01-04", note: " Uni " }, TODAY);
  assert.equal(good.ok && good.draft.note, "Uni");
  assert.equal(readAvailabilityDraft({ days: office, effectiveFrom: TODAY }, TODAY).ok, true);
  assert.equal(readAvailabilityDraft({ days: office, effectiveFrom: "2026-12-19" }, TODAY).ok, false);
  assert.equal(readAvailabilityDraft({ days: office, effectiveFrom: "2027-12-21" }, TODAY).ok, true);
  assert.equal(readAvailabilityDraft({ days: office, effectiveFrom: "2027-12-22" }, TODAY).ok, false);
  assert.equal(readAvailabilityDraft({ days: office, effectiveFrom: "nope" }, TODAY).ok, false);
  assert.equal(readAvailabilityDraft({ days: office }, TODAY).ok, false);
  assert.equal(readAvailabilityDraft({ days: office, effectiveFrom: TODAY, note: "x".repeat(201) }, TODAY).ok, false);
  assert.equal(readAvailabilityDraft({ days: office, effectiveFrom: TODAY, note: 4 }, TODAY).ok, false);
  assert.equal(readAvailabilityDraft({ days: "all", effectiveFrom: TODAY }, TODAY).ok, false);
});

test("notice is counted from today to the day the change starts", () => {
  assert.deepEqual(planAvailabilityNotice("2027-01-03", TODAY, DEFAULT_STORE_POLICIES), { daysGiven: 14, daysRequired: 14, shortNotice: false });
  assert.deepEqual(planAvailabilityNotice("2027-01-02", TODAY, DEFAULT_STORE_POLICIES), { daysGiven: 13, daysRequired: 14, shortNotice: true });
  assert.equal(planAvailabilityNotice(TODAY, TODAY, { ...DEFAULT_STORE_POLICIES, availabilityNoticeDays: 0 }).shortNotice, false);
});

test("the pattern in force is the latest approved one that has started", () => {
  const later = pattern({ effectiveFrom: "2027-03-01", days: { ...office, "6": ANY_TIME_WINDOW } });
  const patterns = [pattern(), later, pattern({ staffId: "P2", effectiveFrom: "2026-01-01" })];
  assert.equal(availabilityFor(patterns, "P1", "2026-12-31"), null, "nothing on record before the first one starts");
  assert.equal(availabilityFor(patterns, "P1", "2027-01-01")?.["6"], null);
  assert.equal(availabilityFor(patterns, "P1", "2027-02-28")?.["6"], null);
  assert.deepEqual(availabilityFor(patterns, "P1", "2027-03-01")?.["6"], ANY_TIME_WINDOW);
  assert.equal(availabilityFor(patterns, "P3", "2027-03-01"), null);
});

test("a shift inside the window is fine, outside it is not", () => {
  const patterns = [pattern()];
  assert.equal(shiftInsideAvailability(shift("2027-01-04", "09:00", "17:00"), patterns), true);
  assert.equal(shiftInsideAvailability(shift("2027-01-04", "10:00", "16:00"), patterns), true);
  assert.equal(shiftInsideAvailability(shift("2027-01-04", "08:59", "16:00"), patterns), false);
  assert.equal(shiftInsideAvailability(shift("2027-01-04", "10:00", "17:01"), patterns), false);
  assert.equal(shiftInsideAvailability(shift("2027-01-09", "10:00", "14:00"), patterns), false, "Saturday is off");
});

test("nothing on record means any time", () => {
  assert.equal(shiftInsideAvailability(shift("2027-01-09", "02:00", "23:00"), []), true);
  assert.equal(shiftInsideAvailability(shift("2026-12-28", "02:00", "23:00"), [pattern()]), true, "before the pattern starts");
});

test("a shift past midnight is checked against both days", () => {
  const evenings: WeekAvailability = { ...office, "5": { from: "18:00", to: "24:00" }, "6": { from: "00:00", to: "03:00" } };
  const patterns = [pattern({ days: evenings })];
  // Friday 8 Jan 6pm to 2am Saturday
  assert.equal(shiftInsideAvailability(shift("2027-01-08", "18:00", "02:00"), patterns), true);
  assert.equal(shiftInsideAvailability(shift("2027-01-08", "18:00", "04:00"), patterns), false, "runs past Saturday's window");
  const noSaturday = [pattern({ days: { ...evenings, "6": null } })];
  assert.equal(shiftInsideAvailability(shift("2027-01-08", "18:00", "02:00"), noSaturday), false, "Saturday is off");
  assert.equal(shiftInsideAvailability(shift("2027-01-08", "18:00", "00:00"), noSaturday), true, "ends at midnight sharp, as 00:00");
});

test("conflicts are checks for most people and must fix for Restaurant and Hospitality part timers", () => {
  const shifts = [shift("2027-01-04", "07:00", "12:00"), shift("2027-01-05", "10:00", "12:00")];
  const people = [{ staffId: "P1", employmentType: "partTime" as const }];
  const retail = availabilityConflicts(shifts, [pattern()], people, "MA000004");
  assert.equal(retail.length, 1);
  assert.equal(retail[0]?.severity, "check");
  assert.equal(retail[0]?.kind, "outsideAvailability");
  const restaurant = availabilityConflicts(shifts, [pattern()], people, "MA000119");
  assert.equal(restaurant[0]?.severity, "mustFix");
  assert.match(restaurant[0]?.clause ?? "", /10\.7\(a\)/);
  const casual = availabilityConflicts(shifts, [pattern()], [{ staffId: "P1", employmentType: "casual" }], "MA000119");
  assert.equal(casual[0]?.severity, "check");
  assert.deepEqual(availabilityConflicts(shifts, [], people, "MA000119"), []);
  assert.equal(availabilityConflicts(shifts, [pattern()], people, null)[0]?.severity, "check");
});

test("the words for a window and a time", () => {
  assert.equal(describeWindowTimes(null), "Not available");
  assert.equal(describeWindowTimes(ANY_TIME_WINDOW), "Any time");
  assert.equal(describeWindowTimes({ from: "09:00", to: "17:30" }), "9am to 5:30pm");
  assert.equal(describeWindowTimes({ from: "18:00", to: "24:00" }), "6pm to midnight");
  assert.equal(clockWords("00:00"), "12am");
  assert.equal(clockWords("12:15"), "12:15pm");
});

test("a new record is pending, keyed by person and start date", () => {
  const record = buildAvailabilityRecord({
    orgId: "O", storeId: "S", staffId: "P", availabilityId: "A",
    draft: { days: office, effectiveFrom: "2027-02-01", note: null },
    notice: { daysGiven: 43, daysRequired: 14, shortNotice: false },
    at: "2026-12-20T00:00:00.000Z", byUserId: "u", byEmail: "e@example.com", byManager: false,
  });
  assert.equal(record.PK, "STORE#S");
  assert.equal(record.SK, "AVAIL#P#2027-02-01#A");
  assert.equal(record.status, "pending");
});

test("a week is the same as another when every day is, and nothing on record is any time", () => {
  const free = Object.fromEntries(["1", "2", "3", "4", "5", "6", "7"].map((key) => [key, ANY_TIME_WINDOW])) as WeekAvailability;
  assert.equal(sameAvailability(free, null), true);
  assert.equal(sameAvailability(office, { ...office }), true);
  assert.equal(sameAvailability(office, null), false);
  assert.equal(sameAvailability({ ...free, "3": null }, null), false);
  assert.equal(sameAvailability(office, { ...office, "1": { from: "09:00", to: "17:30" } }), false);
});

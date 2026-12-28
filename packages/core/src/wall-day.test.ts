import assert from "node:assert/strict";
import { test } from "node:test";
import { inWallTab, sortForWall, wallDayOf, wallLines, type WallDay } from "./wall-day.ts";

// Sydney in January is 11 hours ahead of UTC
const ZONE = "Australia/Sydney" as const;
const DAY = "2027-01-12";
const at = (time: string, date = DAY) => new Date(Date.parse(`${date}T${time}:00.000Z`) - 11 * 3_600_000).toISOString();
const ms = (time: string, date = DAY) => Date.parse(at(time, date));
const BREAKS = [
  { kind: "rest" as const, minutes: 10, startTime: "10:30" },
  { kind: "meal" as const, minutes: 30, startTime: "12:30" },
  { kind: "rest" as const, minutes: 10, startTime: "15:00" },
];
const shift = (startTime = "09:00", endTime = "17:00", extra: object = {}) => ({ date: DAY, startTime, endTime, unpaidBreakMinutes: 30, templateName: "Day", absent: false, breaks: BREAKS, ...extra });
const LENGTHS = { meal: 30, rest: 10 };
type Input = Parameters<typeof wallDayOf>[0];
const read = (time: string, over: Partial<Input> = {}, date = DAY) => wallDayOf({ timeZone: ZONE, nowMillis: ms(time, date), shifts: [shift()], open: null, clocked: [], isAway: () => false, ...over });
const open = (breaks: NonNullable<Input["open"]>["breaks"] = [], over: object = {}) => ({ inAt: at("08:58"), breaks, rostered: shift(), breakMinutes: LENGTHS, ...over });
const words = (day: WallDay, time: string, date = DAY) => wallLines(day, ZONE, ms(time, date)).map((line) => (line.tone === "calm" ? line.words : `${line.words} [${line.tone}]`));
const had = (kind: "meal" | "rest", from: string, to: string | null) => ({ kind, startAt: at(from), endAt: to === null ? null : at(to) });

test("before a shift, at its start, and late", () => {
  const day = read("08:15");
  assert.deepEqual(words(day, "08:15"), ["Starts in 45m", "9:00am to 5:00pm"]);
  assert.deepEqual(words(day, "09:00"), ["Starts now", "Shift is 9:00am to 5:00pm"]);
  assert.deepEqual(words(day, "09:12"), ["12m late [late]", "Shift is 9:00am to 5:00pm"]);
  assert.deepEqual(words(day, "17:00"), ["Shift was 9:00am to 5:00pm"]);
});

test("at work: time left, the next break counting down, the later ones listed", () => {
  const day = read("09:30", { open: open() });
  assert.deepEqual(words(day, "09:30"), ["7h 30m left, finishes 5:00pm", "Rest break in 1h, 10:30am to 10:40am", "Meal break 12:30pm to 1:00pm", "Rest break 3:00pm to 3:10pm"]);
  assert.equal(words(day, "10:25")[1], "Rest break in 5m, 10:30am to 10:40am [red]");
  assert.equal(words(day, "10:30")[1], "Rest break now, 10:30am to 10:40am [red]");
  assert.equal(words(day, "10:55")[1], "Rest break was due 25m ago, 10:30am to 10:40am [red]");
});

test("a rest break nobody clocked stops asking, a meal break doesn't", () => {
  const day = read("09:30", { open: open() });
  assert.equal(words(day, "10:56")[1], "Meal break in 1h 34m, 12:30pm to 1:00pm");
  assert.equal(words(day, "14:30")[1], "Meal break was due 2h ago, 12:30pm to 1:00pm [red]");
});

test("the finish turns red 10 minutes before and stays red", () => {
  const day = read("16:00", { open: open([had("rest", "10:30", "10:40"), had("meal", "12:30", "13:00"), had("rest", "15:00", "15:10")]) });
  assert.deepEqual(words(day, "16:49"), ["11m left, finishes 5:00pm"]);
  assert.deepEqual(words(day, "16:50"), ["10m left, finishes 5:00pm [red]"]);
  assert.deepEqual(words(day, "17:00"), ["Finishes now, 5:00pm [red]"]);
  assert.deepEqual(words(day, "17:20"), ["Shift ended 20m ago [red]"]);
});

test("on a break: time left, when to be back, and later breaks don't shout", () => {
  const day = read("12:40", { open: open([had("rest", "10:30", "10:40"), had("meal", "12:32", null)]) });
  assert.deepEqual(words(day, "12:40"), ["Meal break, 22m left", "Back at 1:02pm", "4h 20m left, finishes 5:00pm", "Rest break 3:00pm to 3:10pm"]);
  assert.equal(words(day, "12:57")[0], "Meal break, 5m left [red]");
  assert.deepEqual(words(day, "13:06").slice(0, 2), ["Meal break, 4m over [red]", "Was due back 1:02pm"]);
});

test("a break with no planned time, one with no kind, and work off the roster", () => {
  assert.equal(words(read("10:00", { open: open([], { rostered: shift("09:00", "17:00", { breaks: [{ kind: "meal", minutes: 30, startTime: null }] }) }) }), "10:00")[1], "Meal break, 30m, any time");
  assert.deepEqual(words(read("10:00", { open: open([{ startAt: at("09:50"), endAt: null }], { rostered: null }) }), "10:00"), ["Break since 9:50am", "Working since 8:58am"]);
});

test("leave, a sick call and a day off all read the same", () => {
  const off = [read("10:00", { shifts: [] }), read("10:00", { shifts: [shift("09:00", "17:00", { absent: true })] }), read("10:00", { isAway: () => true })];
  for (const day of off) assert.deepEqual(words(day, "10:00"), ["No shift today"]);
});

test("once finished it says so, unless a manager marked those times as not worked or it was earlier work", () => {
  const clocked = (extra: object) => read("16:00", { clocked: [{ date: DAY, outAt: at("15:50"), notWorked: false, ...extra }] });
  assert.deepEqual(words(clocked({}), "16:00"), ["Finished 3:50pm"]);
  assert.deepEqual(words(clocked({ notWorked: true }), "16:00")[0], "7h late [late]");
  assert.deepEqual(words(clocked({ outAt: at("08:00") }), "16:00")[0], "7h late [late]");
  assert.deepEqual(words(clocked({ outAt: null }), "16:00"), ["No shift today"], "a forgotten clock out is the manager's to fix");
});

test("a night shift from yesterday still counts after midnight, and yesterday's day shift doesn't", () => {
  const night = shift("22:00", "06:00", { breaks: [{ kind: "meal", minutes: 30, startTime: "02:00" }] });
  const next = "2027-01-13";
  const late = read("01:00", { shifts: [night] }, next);
  assert.equal(words(late, "01:00", next)[0], "3h late [late]");
  const working = read("01:30", { shifts: [night], open: open([], { rostered: night, inAt: at("21:58") }) }, next);
  assert.deepEqual(words(working, "01:30", next), ["4h 30m left, finishes 6:00am", "Meal break in 30m, 2:00am to 2:30am"]);
  assert.deepEqual(words(read("01:30", {}, next), "01:30", next), ["No shift today"]);
});

test("a shift just after midnight shows from 3 hours before, as a clock in would count for it", () => {
  const early = { shifts: [shift("00:00", "08:00", { date: "2027-01-13", breaks: [] })] };
  assert.deepEqual(words(read("20:59", early), "20:59"), ["No shift today"]);
  assert.deepEqual(words(read("23:45", early), "23:45"), ["Starts in 15m", "12:00am to 8:00am"]);
});

test("a break after the clocks go forward counts down in real time", () => {
  // Sydney jumps from 2am to 3am on 4 October 2026. 11pm is 1pm UTC, and 4am is 5pm UTC.
  const night = shift("22:00", "06:00", { date: "2026-10-03", breaks: [{ kind: "meal", minutes: 30, startTime: "04:00" }] });
  const now = Date.parse("2026-10-03T13:00:00.000Z");
  const day = wallDayOf({ timeZone: ZONE, nowMillis: now, shifts: [night], open: { inAt: "2026-10-03T12:00:00.000Z", breaks: [], rostered: night, breakMinutes: LENGTHS }, clocked: [], isAway: () => false });
  assert.equal(wallLines(day, ZONE, now)[1]!.words, "Meal break in 4h, 4:00am to 4:30am");
});

test("a clock out forgotten since yesterday doesn't keep someone on shift", () => {
  assert.equal(read("08:00", { open: open([], { inAt: at("09:00", "2027-01-11") }) }).open, null);
});

test("order: at work by soonest finish, late, starting within the hour, then by name", () => {
  const person = (displayName: string, day?: WallDay) => ({ displayName, day });
  const now = "12:00";
  const people = [
    person("Amy", read(now, { shifts: [] })),
    person("Bob", read(now, { shifts: [shift("13:01")] })),
    person("Cat", read(now, { shifts: [shift("13:00")] })),
    person("Dan", read(now, { shifts: [shift("11:30")] })),
    person("Eve", read(now, { open: open() })),
    person("Flo", read(now, { open: open([had("meal", "11:50", null)], { rostered: shift("09:00", "12:05") }) })),
    person("Gus", read(now, { open: open([], { rostered: null }) })),
    person("Hal"),
  ];
  assert.deepEqual(sortForWall(people, ms(now)).map((one) => one.displayName), ["Flo", "Eve", "Gus", "Dan", "Cat", "Amy", "Bob", "Hal"]);
  const tab = (name: Parameters<typeof inWallTab>[0]) => people.filter((one) => inWallTab(name, one.day, ms(now))).map((one) => one.displayName);
  assert.equal(tab("everyone").length, 8);
  assert.deepEqual(tab("onShift"), ["Eve", "Flo", "Gus"], "someone on a break is still at work");
  assert.deepEqual([tab("late"), tab("meal"), tab("rest")], [["Dan"], ["Flo"], []]);
});

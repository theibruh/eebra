import assert from "node:assert/strict";
import { it } from "node:test";
import { calendarFile, type CalendarShift } from "./calendar-file.ts";

const NOW = Date.UTC(2026, 11, 27, 1, 0);
const shift: CalendarShift = { storeId: "STORE", storeName: "Harbour Bistro", staffId: "ANN", zone: "Australia/Sydney", date: "2026-12-28", startTime: "09:00", endTime: "17:00", name: "Open", lines: [] };

it("gives the exact moment in the store's time zone, so a phone set to another state is still right", () => {
  const file = calendarFile([shift], NOW);
  // Sydney is 11 hours ahead of UTC in summer
  assert.match(file, /DTSTART:20261227T220000Z\r\nDTEND:20261228T060000Z\r\n/);
  assert.match(calendarFile([{ ...shift, zone: "Australia/Brisbane" }], NOW), /DTSTART:20261227T230000Z/);
});

it("ends a night shift on the next day, with or without a time zone", () => {
  const night = { ...shift, startTime: "18:00", endTime: "02:00" };
  assert.match(calendarFile([night], NOW), /DTSTART:20261228T070000Z\r\nDTEND:20261228T150000Z/);
  assert.match(calendarFile([{ ...night, zone: null }], NOW), /DTSTART:20261228T180000\r\nDTEND:20261229T020000\r\n/);
});

it("keeps the real length on the night the clocks go forward", () => {
  const file = calendarFile([{ ...shift, date: "2026-10-03", startTime: "22:00", endTime: "06:00" }], NOW);
  assert.match(file, /DTSTART:20261003T120000Z\r\nDTEND:20261003T190000Z/);
});

it("can't be broken by what a manager typed", () => {
  const file = calendarFile([{ ...shift, name: "Bar; late, \\ odd", lines: ["Bring keys\nEND:VEVENT\r\nBEGIN:VALARM"] }], NOW);
  assert.match(file, /SUMMARY:Work: Bar\\; late\\, \\\\ odd\r\n/);
  assert.equal(file.match(/^BEGIN:/gm)?.length, 2);
  assert.equal(file.match(/^END:/gm)?.length, 2);
});

it("folds long lines at 75 bytes without cutting a letter in half", () => {
  const long = "Café ☕ ".repeat(40);
  const file = calendarFile([{ ...shift, lines: [long] }], NOW);
  for (const line of file.split("\r\n")) assert.ok(new TextEncoder().encode(line).length <= 75, line);
  assert.ok(file.replaceAll("\r\n ", "").includes(long.trimEnd()));
});

it("uses the same id for the same shift, with a higher number later", () => {
  const read = (at: number) => [/UID:(.*)/.exec(calendarFile([shift], at))![1], Number(/SEQUENCE:(\d+)/.exec(calendarFile([shift], at))![1])] as const;
  const [first, firstNumber] = read(NOW);
  const [second, secondNumber] = read(NOW + 3_600_000);
  assert.equal(first, second);
  assert.ok(secondNumber > firstNumber);
});

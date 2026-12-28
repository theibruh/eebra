import { test } from "node:test";
import assert from "node:assert/strict";
import { utcFromLocal } from "./kiosk.ts";
import {
  DECISION_CHOICES,
  dayWords,
  decidedWords,
  noteWords,
  overstayNow,
  overstayWords,
  planFinish,
  readClockDecision,
  readTimeKey,
  reasonNeeded,
  type ClockNoteRecord,
} from "./clock-inbox.ts";

const SYD = "Australia/Sydney" as const;
const ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const at = (date: string, time: string) => new Date(utcFromLocal(SYD, date, time)).toISOString();

function note(fields: Partial<ClockNoteRecord>): ClockNoteRecord {
  return {
    PK: "STORE#X",
    SK: "NOTE#x",
    orgId: "o",
    storeId: "s",
    noteId: "n",
    kind: "earlyStart",
    createdAt: at("2026-12-22", "08:51"),
    staffId: "p",
    fullName: "Sam Smith",
    timeZone: SYD,
    timeSK: "TIME#2026-12-22#p#t",
    inAt: at("2026-12-22", "08:51"),
    outAt: null,
    rosteredStartAt: at("2026-12-22", "09:00"),
    rosteredEndAt: at("2026-12-22", "17:00"),
    minutes: 9,
    readBy: [],
    needsDecision: true,
    ...fields,
  };
}

test("an early start asks pay from the clock in or the rostered start, and warns when the roster is right", () => {
  const words = noteWords(note({}));
  assert.equal(words.title, "Sam clocked in 9 minutes early");
  assert.equal(words.question, "Pay from 8:51am or from 9:00am?");
  assert.deepEqual(words.choices.map((choice) => choice.label), ["Pay from 8:51am", "Pay from 9:00am"]);
  assert.match(words.hint!, /weren't asked to start early and did no work/);
  assert.equal(words.detail, "Clocked in 8:51am Tue 22 Dec, rostered from 9:00am");
});

test("a late finish, a clock in with no shift, a missing clock out and a kiosk lockout each read plainly", () => {
  const late = noteWords(note({ kind: "lateFinish", outAt: at("2026-12-22", "18:25"), minutes: 85 }));
  assert.equal(late.title, "Sam clocked out 1 hour 25 min late");
  assert.equal(late.question, "Pay to 6:25pm or to 5:00pm?");
  const unrostered = noteWords(note({ kind: "unrostered", rosteredStartAt: null, rosteredEndAt: null, minutes: null }));
  assert.equal(unrostered.title, "Sam clocked in with no rostered shift");
  assert.equal(unrostered.detail, "Clocked in 8:51am Tue 22 Dec");
  const finished = noteWords(note({ kind: "unrostered", rosteredStartAt: null, rosteredEndAt: null, minutes: null, outAt: at("2026-12-22", "16:00") }));
  assert.equal(finished.detail, "Clocked in 8:51am Tue 22 Dec, out 4:00pm");
  assert.equal(noteWords({ ...note({ kind: "unrostered", rosteredStartAt: null, rosteredEndAt: null, minutes: null }), stillIn: true }).detail, "Clocked in 8:51am Tue 22 Dec, still in");
  const overnight = noteWords(note({ kind: "unrostered", rosteredStartAt: null, rosteredEndAt: null, minutes: null, outAt: at("2026-12-23", "01:00") }));
  assert.equal(overnight.detail, "Clocked in 8:51am Tue 22 Dec, out 1:00am Wed 23 Dec");
  assert.deepEqual(unrostered.choices.map((choice) => choice.choice), ["approve", "reject"]);
  const missing = noteWords(note({ kind: "missingClockOut" }));
  assert.equal(missing.title, "Sam didn't clock out");
  assert.match(missing.detail, /never clocked out\. Rostered to finish at 5:00pm Tue 22 Dec$/);
  assert.match(noteWords(note({ kind: "missingClockOut", rosteredStartAt: null, rosteredEndAt: null })).detail, /They weren't rostered$/);
  assert.deepEqual(missing.choices.map((choice) => choice.choice), ["setFinish"]);
  const held = noteWords(note({ kind: "personHeld", timeSK: null, inAt: null, rosteredStartAt: null, rosteredEndAt: null, minutes: null }));
  assert.equal(held.title, "Sam was locked out of the kiosk");
  assert.equal(held.question, null);
  assert.deepEqual(held.choices, []);
  assert.match(held.detail, /Tue 22 Dec/);
});

test("one minute reads singular and a whole hour has no minutes part", () => {
  assert.equal(noteWords(note({ minutes: 1 })).title, "Sam clocked in 1 minute early");
  assert.equal(noteWords(note({ kind: "lateFinish", outAt: at("2026-12-22", "19:00"), minutes: 120 })).title, "Sam clocked out 2 hours late");
});

test("reasons are needed when the choice pays less than the clock or sets a time", () => {
  assert.equal(reasonNeeded("clockIn"), false);
  assert.equal(reasonNeeded("clockOut"), false);
  assert.equal(reasonNeeded("approve"), false);
  assert.equal(reasonNeeded("rostered"), true);
  assert.equal(reasonNeeded("reject"), true);
  assert.equal(reasonNeeded("setFinish"), true);
});

test("reads a decision body and refuses mismatched choices, missing reasons and stray finish times", () => {
  assert.deepEqual(readClockDecision({ kind: "earlyStart", choice: "clockIn" }), {
    ok: true,
    input: { kind: "earlyStart", choice: "clockIn", reason: null, finishDate: null, finishTime: null },
  });
  assert.equal(readClockDecision({ kind: "earlyStart", choice: "approve" }).ok, false);
  assert.equal(readClockDecision({ kind: "lateFinish", choice: "rostered" }).ok, false);
  assert.equal(readClockDecision({ kind: "lateFinish", choice: "rostered", reason: "   " }).ok, false);
  assert.equal(readClockDecision({ kind: "lateFinish", choice: "rostered", reason: "Chatting, no work" }).ok, true);
  assert.equal(readClockDecision({ kind: "nope", choice: "approve" }).ok, false);
  assert.equal(readClockDecision({ kind: "unrostered", choice: "approve", finishTime: "10:00" }).ok, false);
  assert.equal(readClockDecision({ kind: "unrostered", choice: "approve", reason: "x".repeat(201) }).ok, false);
  assert.equal(readClockDecision({ kind: "missingClockOut", choice: "setFinish", reason: "Asked them" }).ok, false);
  assert.equal(readClockDecision({ kind: "missingClockOut", choice: "setFinish", reason: "Asked them", finishDate: "2026-12-22", finishTime: "25:00" }).ok, false);
  const good = readClockDecision({ kind: "missingClockOut", choice: "setFinish", reason: "Asked them", finishDate: "2026-12-22", finishTime: "17:30" });
  assert.ok(good.ok && good.input.finishTime === "17:30");
  for (const kind of Object.keys(DECISION_CHOICES)) assert.ok(DECISION_CHOICES[kind as keyof typeof DECISION_CHOICES].length > 0);
});

test("a set finish must come after the clock in and breaks, within 24 hours, and not in the future", () => {
  const record = { inAt: at("2026-12-22", "09:00"), breaks: [{ startAt: at("2026-12-22", "12:00"), endAt: null }] };
  const now = Date.parse(at("2026-12-24", "09:00"));
  assert.deepEqual(planFinish(record, SYD, "2026-12-22", "17:30", now), { ok: true, finishAt: at("2026-12-22", "17:30") });
  assert.equal(planFinish(record, SYD, "2026-12-22", "09:00", now).ok, false);
  assert.equal(planFinish(record, SYD, "2026-12-22", "11:00", now).ok, false);
  assert.equal(planFinish(record, SYD, "2026-12-23", "10:00", now).ok, false);
  // Inside a finished break would still take the whole break off, so it's refused
  const ended = { inAt: record.inAt, breaks: [{ startAt: at("2026-12-22", "12:00"), endAt: at("2026-12-22", "12:30") }] };
  assert.equal(planFinish(ended, SYD, "2026-12-22", "12:10", now).ok, false);
  assert.equal(planFinish(ended, SYD, "2026-12-22", "12:30", now).ok, true);
  // On the day clocks go forward (4 Oct 2026), a finish after the jump counts real hours
  const dst = planFinish({ inAt: at("2026-10-04", "01:00"), breaks: [] }, SYD, "2026-10-04", "09:00", now);
  assert.ok(dst.ok && Date.parse(dst.finishAt) - Date.parse(at("2026-10-04", "01:00")) === 7 * 3600000);
  // Past midnight is fine for a night shift
  assert.equal(planFinish(record, SYD, "2026-12-23", "02:00", now).ok, true);
  assert.equal(planFinish(record, SYD, "2026-12-22", "17:30", Date.parse(at("2026-12-22", "17:00"))).ok, false);
});

test("overstay counts only open records past the rostered finish plus the store's minutes", () => {
  const record = { status: "open", rostered: { endAt: at("2026-12-22", "17:00") }, overstayMinutes: 10 };
  assert.equal(overstayNow(record, Date.parse(at("2026-12-22", "17:10"))), null);
  assert.equal(overstayNow(record, Date.parse(at("2026-12-22", "17:11"))), 11);
  assert.equal(overstayNow({ ...record, status: "closed" }, Date.parse(at("2026-12-22", "19:00"))), null);
  assert.equal(overstayNow({ ...record, rostered: null }, Date.parse(at("2026-12-22", "19:00"))), null);
  assert.equal(overstayWords("Sam Smith", SYD, at("2026-12-22", "17:00"), 25), "Sam is still clocked in, 25 minutes past their 5:00pm finish");
});

test("decided words say what was chosen", () => {
  const early = note({});
  assert.equal(decidedWords(early, "clockIn", null), "Paid from 8:51am");
  assert.equal(decidedWords(early, "rostered", null), "Paid from 9:00am");
  const late = note({ kind: "lateFinish", outAt: at("2026-12-22", "17:25") });
  assert.equal(decidedWords(late, "rostered", null), "Paid to 5:00pm");
  assert.equal(decidedWords(late, "clockOut", null), "Paid to 5:25pm");
  assert.equal(decidedWords(note({ kind: "unrostered" }), "reject", null), "Not approved");
  assert.equal(decidedWords(note({ kind: "missingClockOut" }), "setFinish", at("2026-12-22", "17:30")), "Finish set to 5:30pm Tue 22 Dec");
});

test("day words and time keys", () => {
  assert.equal(dayWords("2026-12-25"), "Fri 25 Dec");
  const id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  assert.equal(readTimeKey("2026-12-22", id, id, ID), `TIME#2026-12-22#${id}#${id}`);
  assert.equal(readTimeKey("2026-13-22", id, id, ID), null);
  assert.equal(readTimeKey("2026-12-22", "x", id, ID), null);
});

test("a late meal break says when it was due, what it costs and how to avoid it, and asks nothing", () => {
  const fields = { kind: "lateMealBreak" as const, needsDecision: false, inAt: at("2026-12-22", "09:00"), extraFromAt: at("2026-12-22", "15:00"), breakAt: at("2026-12-22", "15:40"), extraPercent: 50, minutes: 40, minBreakMinutes: 30, opensAt: at("2026-12-22", "10:00"), notCounted: null };
  const words = noteWords(note(fields), 933);
  assert.equal(words.title, "Sam's meal break came 40 minutes late");
  assert.equal(words.detail, "Started work 9:00am Tue 22 Dec and went on break at 3:40pm. The award says by 3:00pm, so the time from 3:00pm until the break pays an extra 50%, about $9.33 more");
  assert.equal(words.hint, "Nothing to do, it's already in your wage estimate. To avoid it next time, start a meal break of at least 30 minutes between 1 and 6 hours after they start work.");
  assert.equal(words.question, null);
  assert.deepEqual(words.choices, []);
  // Without an amount it still reads as a whole sentence
  assert.match(noteWords(note(fields)).detail, /pays an extra 50%$/);
  assert.match(noteWords(note(fields)).hint!, /^Eebra can't work out the amount for Sam, so check it with whoever runs your payroll/);
  assert.match(noteWords(note({ ...fields, notCounted: { why: "short", minutes: 29 } }), 933).detail, /\$9\.33 more\. The earlier 29 minute break was too short to count$/);
  assert.match(noteWords(note({ ...fields, notCounted: { why: "early", minutes: 35 } }), 933).detail, /too soon after starting to count$/);
});

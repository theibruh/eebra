import { test } from "node:test";
import assert from "node:assert/strict";
import { pinFromSeal, readHeldTap, ruleHeldTap, sealText, type HeldTapRecord } from "./held-taps.ts";
import { PERSON_LOCKOUT, EMPTY_LOCKOUT, afterRightPin, afterWrongTry, lockSecondsLeft, triesLeft } from "./kiosk.ts";
import { inForce } from "./clock-corrections.ts";
import { recordPay } from "./clock-pay.ts";

const NOW = Date.parse("2026-12-28T06:00:00.000Z");
const at = (time: string) => `2026-12-28T${time}:00.000Z`;
const tap = { tapId: "3f2b8c1e-0000-4000-8000-000000000001", staffId: "S", action: "clockIn" as const, at: at("01:00") };
const record = (fields: Partial<HeldTapRecord> = {}): HeldTapRecord => ({ open: true, notWorked: false, inAt: at("01:00"), breaks: [], outAt: null, punches: [{ action: "clockIn", at: at("01:00") }], ...fields });

test("a locked PIN only opens for the tap it was locked with", () => {
  const text = sealText(tap, "4821");
  assert.equal(pinFromSeal(text, tap), "4821");
  assert.equal(pinFromSeal(text, { ...tap, at: at("02:00") }), null);
  assert.equal(pinFromSeal(text, { ...tap, staffId: "T" }), null);
  // Short enough for the lock, which holds 190 bytes
  assert.ok(sealText({ ...tap, staffId: "0".repeat(26), action: "mealStart" }, "123456").length <= 190);
});

test("only a whole and well shaped tap is read", () => {
  const good = { ...tap, sealed: `${"A".repeat(342)}==` };
  assert.ok(readHeldTap(good, /^S$/));
  for (const bad of [{ tapId: "x" }, { staffId: "T" }, { action: "lunch" }, { at: "yesterday" }, { sealed: "4821" }]) assert.equal(readHeldTap({ ...good, ...bad }, /^S$/), null);
});

test("a kept tap is used, dropped as the same one, or handed to a manager", () => {
  assert.deepEqual(ruleHeldTap(tap, [], NOW), { kind: "use" });
  assert.deepEqual(ruleHeldTap({ ...tap, at: at("01:02") }, [record()], NOW), { kind: "same" });
  assert.deepEqual(ruleHeldTap({ action: "clockOut", at: at("05:00") }, [record()], NOW), { kind: "use" });
  assert.deepEqual(ruleHeldTap({ action: "clockOut", at: at("00:30") }, [record()], NOW), { kind: "note", why: "order" });
  assert.deepEqual(ruleHeldTap({ ...tap, at: at("02:00") }, [record({ open: false, outAt: at("05:00") })], NOW), { kind: "note", why: "order" });
  // Marked as not worked: it no longer stands in the way
  assert.deepEqual(ruleHeldTap({ ...tap, at: at("02:00") }, [record({ open: false, outAt: at("05:00"), notWorked: true })], NOW), { kind: "use" });
  assert.deepEqual(ruleHeldTap({ ...tap, at: "2026-12-20T01:00:00.000Z" }, [], NOW), { kind: "note", why: "old" });
  assert.deepEqual(ruleHeldTap({ ...tap, at: at("07:00") }, [], NOW), { kind: "note", why: "ahead" });
});

test("times a tablet kept are paid as sent, and count as undecided until confirmed or typed again", () => {
  const saved = {
    date: "2026-12-28", staffId: "S", timeId: "T", inAt: at("01:00"), breaks: [], outAt: at("05:00"), status: "closed" as const, needsDecision: ["tabletTime" as const], tabletUntil: at("05:00"),
    rostered: { date: "2026-12-28", startTime: "12:00", endTime: "16:00", unpaidBreakMinutes: 0, startAt: at("01:00"), endAt: at("05:00") },
  };
  const about = { inAt: saved.inAt, outAt: null as string | null, breaks: [] };
  const answer = { timeId: "T", kind: "tabletTime" as const, choice: "approve" as const, finishAt: null };
  assert.deepEqual(recordPay(inForce(saved, [], []).record, [], NOW), { ...recordPay({ ...saved, needsDecision: [] }, [], NOW), undecided: ["tabletTime"] });
  // Confirmed before the finish came in, so it is asked again. Confirmed after: done.
  assert.equal(inForce(saved, [], [{ ...answer, about }]).decisions.length, 0);
  assert.equal(inForce(saved, [], [{ ...answer, about: { ...about, outAt: saved.outAt } }]).decisions.length, 1);
  assert.equal(inForce(saved, [], []).record.tabletTime, true);
  const typed = { timeId: "T", number: 1, at: at("05:30"), byEmail: "m", reason: "r", before: about, beforeNotWorked: false, after: { ...about, outAt: at("04:00") } };
  assert.equal(inForce(saved, [typed], []).record.tabletTime, false);
});

test("guessing a PIN slowly holds it after 20 wrong tries in a day, even with right ones in between", () => {
  let state = EMPTY_LOCKOUT;
  let now = NOW;
  for (let tries = 1; tries < 20; tries += 1) {
    state = afterWrongTry(state, PERSON_LOCKOUT, now);
    assert.equal(state.heldForManager, false);
    if (tries % 3 === 0) state = afterRightPin(state);
    now += 61 * 60_000;
  }
  assert.equal(state.heldForManager, false);
  assert.equal(triesLeft(state, PERSON_LOCKOUT, now), 1);
  state = afterWrongTry(state, PERSON_LOCKOUT, now);
  assert.equal(state.heldForManager, true);
  assert.ok(lockSecondsLeft(state, now + 86_400_000) > 0);
});

test("a day later the count starts again", () => {
  let state = EMPTY_LOCKOUT;
  for (let tries = 0; tries < 19; tries += 1) state = afterWrongTry(state, PERSON_LOCKOUT, NOW + tries * 61 * 60_000);
  state = afterWrongTry(state, PERSON_LOCKOUT, NOW + 25 * 3_600_000);
  assert.equal(state.dayFailures, 1);
  assert.equal(state.heldForManager, false);
});

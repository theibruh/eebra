import { test } from "node:test";
import assert from "node:assert/strict";
import { offerBlock, offerStarted, offeredShiftStands, previewOffer, type OfferPreviewInput } from "./shift-offers.ts";
import { DAY_SHIFT, LATE, MONDAY, TUESDAY, WEEK, input, person, shiftFrom } from "./optimiser-fixtures.ts";

const offered = { templateId: null, templateName: "Day", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 };

function previewInput(extra: Partial<OfferPreviewInput> = {}): OfferPreviewInput {
  return { store: input().store, weekStart: WEEK, people: [person("P1"), person("P2")], shifts: [], templatePaidMinutes: new Map(), ...extra };
}

test("a shift has started once the store's clock reaches it", () => {
  const offer = { date: MONDAY, startTime: "09:00" };
  assert.equal(offerStarted(offer, { date: MONDAY, time: "08:59" }), false);
  assert.equal(offerStarted(offer, { date: MONDAY, time: "09:00" }), true);
  assert.equal(offerStarted(offer, { date: TUESDAY, time: "00:00" }), true);
});

test("a shift that day blocks, even one they are away from; their own weekly limit doesn't", () => {
  const week = { awardCode: null, weekStart: WEEK, timeOff: [], availability: [] };
  const shift = shiftFrom("P1", MONDAY, DAY_SHIFT);
  const short = person("P1", { maxWeeklyHours: 4 });
  assert.equal(offerBlock(week, short, shift, []), null);
  assert.deepEqual(offerBlock(week, short, shift, [{ ...shiftFrom("P1", MONDAY, LATE), absence: {} }]), { reason: "sameDay" });
  // A late shift the night before that is still running
  assert.deepEqual(offerBlock(week, short, { ...shift, startTime: "01:00", endTime: "05:00", date: TUESDAY }, [shiftFrom("P1", MONDAY, LATE)]), { reason: "overlap" });
});

test("an offered shift only stands while the roster and what staff see both hold it", () => {
  const now = { ...offered, date: MONDAY, staffId: "P1" };
  assert.equal(offeredShiftStands({ shift: offered }, now, now), true);
  assert.equal(offeredShiftStands({ shift: offered }, { ...now, staffNote: "Keys" }, now), true);
  assert.equal(offeredShiftStands({ shift: offered }, { ...now, endTime: "18:00" }, now), false);
  assert.equal(offeredShiftStands({ shift: offered }, now, { ...now, endTime: "18:00" }), false);
  assert.equal(offeredShiftStands({ shift: offered }, { ...now, absence: {} }, now), false);
  assert.equal(offeredShiftStands({ shift: offered }, undefined, now), false);
});

test("the preview says what a swap adds, and nothing extra between two people paid the same", () => {
  const swap = { date: MONDAY, ownerStaffId: "P1", shift: offered };
  const same = previewOffer(previewInput({ shifts: [shiftFrom("P1", MONDAY, DAY_SHIFT)] }), swap, "P2")!;
  assert.equal(same.extraCents, 0);
  assert.equal(same.weekMinutes, 450);
  assert.deepEqual(same.rules.filter((rule) => rule.severity === "mustFix"), []);
  const junior = previewOffer(previewInput({ people: [person("P1"), person("P2", { dateOfBirth: "2010-06-01" })], shifts: [shiftFrom("P1", MONDAY, DAY_SHIFT)] }), swap, "P2")!;
  assert.ok(junior.extraCents! < 0);
});

test("the preview for an open shift gives the whole cost, the weekly limit and any rule it breaks", () => {
  const open = { date: TUESDAY, ownerStaffId: null, shift: offered };
  const plain = previewOffer(previewInput(), open, "P1")!;
  assert.ok(plain.extraCents! > 10_000);
  assert.equal(plain.pastLimitMinutes, null);
  // Eight hours with no break
  const tired = previewOffer(
    previewInput({ people: [person("P1", { maxWeeklyHours: 10 })], shifts: [{ ...shiftFrom("P1", MONDAY, LATE), endTime: "05:00" }] }),
    { ...open, shift: { ...offered, unpaidBreakMinutes: 0 } },
    "P1",
  )!;
  assert.equal(tired.pastLimitMinutes, 600);
  assert.ok(tired.rules.length > 0);
  assert.equal(previewOffer(previewInput(), open, "GONE"), null);
  assert.equal(previewOffer(previewInput({ people: [person("P1", { classification: null })] }), open, "P1")!.extraCents, null);
  assert.deepEqual(previewOffer(previewInput({ people: [person("P1", { classification: null })] }), open, "P1")!.notCosted, { staffId: "P1", why: "classification level not set" });
});

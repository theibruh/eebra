import { test } from "node:test";
import assert from "node:assert/strict";
import { ABSENCE_NOTE_CEILING, isWorkedShift, readAbsenceDraft } from "./shift-absence.ts";

test("null clears an absence", () => {
  assert.deepEqual(readAbsenceDraft(null), { ok: true, draft: null });
});

test("a reason alone is enough: the note reads as none and paid leave takes the reason's default", () => {
  assert.deepEqual(readAbsenceDraft({ reason: "sick" }), { ok: true, draft: { reason: "sick", note: null, paidLeave: true } });
  assert.deepEqual(readAbsenceDraft({ reason: "carer" }), { ok: true, draft: { reason: "carer", note: null, paidLeave: true } });
  assert.deepEqual(readAbsenceDraft({ reason: "noShow" }), { ok: true, draft: { reason: "noShow", note: null, paidLeave: false } });
  assert.deepEqual(readAbsenceDraft({ reason: "other" }), { ok: true, draft: { reason: "other", note: null, paidLeave: false } });
});

test("the note is trimmed, and an empty note reads as none", () => {
  const trimmed = readAbsenceDraft({ reason: "other", note: "  called at 6:40am  " });
  assert.deepEqual(trimmed, { ok: true, draft: { reason: "other", note: "called at 6:40am", paidLeave: false } });
  const blank = readAbsenceDraft({ reason: "other", note: "   " });
  assert.ok(blank.ok && blank.draft?.note === null);
});

test("a note of exactly the limit is kept, one character more is refused", () => {
  assert.ok(readAbsenceDraft({ reason: "sick", note: "x".repeat(ABSENCE_NOTE_CEILING) }).ok);
  const tooLong = readAbsenceDraft({ reason: "sick", note: "x".repeat(ABSENCE_NOTE_CEILING + 1) });
  assert.equal(tooLong.ok, false);
});

test("spaces around a note don't count toward the limit", () => {
  assert.ok(readAbsenceDraft({ reason: "sick", note: ` ${"x".repeat(ABSENCE_NOTE_CEILING)} ` }).ok);
});

test("a note with a line break or other control character is refused", () => {
  assert.equal(readAbsenceDraft({ reason: "sick", note: "line one\nline two" }).ok, false);
  assert.equal(readAbsenceDraft({ reason: "sick", note: "tab\there" }).ok, false);
});

test("bad shapes and unknown keys are refused", () => {
  assert.equal(readAbsenceDraft("sick").ok, false);
  assert.equal(readAbsenceDraft([]).ok, false);
  assert.equal(readAbsenceDraft({}).ok, false);
  assert.equal(readAbsenceDraft({ reason: "holiday" }).ok, false);
  assert.equal(readAbsenceDraft({ reason: "sick", note: 5 }).ok, false);
  assert.equal(readAbsenceDraft({ reason: "sick", paidLeave: "yes" }).ok, false);
  assert.equal(readAbsenceDraft({ reason: "sick", recordedByEmail: "me@example.com" }).ok, false);
});

test("paid leave can be turned off for sick or caring (no leave left) and on for other (compassionate), never for a no show", () => {
  const unpaidSick = readAbsenceDraft({ reason: "sick", paidLeave: false });
  assert.ok(unpaidSick.ok && unpaidSick.draft?.paidLeave === false);
  const paidOther = readAbsenceDraft({ reason: "other", paidLeave: true });
  assert.ok(paidOther.ok && paidOther.draft?.paidLeave === true);
  assert.equal(readAbsenceDraft({ reason: "noShow", paidLeave: true }).ok, false);
  assert.ok(readAbsenceDraft({ reason: "noShow", paidLeave: false }).ok);
});

test("a shift with no absence is worked, one with an absence is not", () => {
  assert.equal(isWorkedShift({}), true);
  assert.equal(isWorkedShift({ absence: null }), true);
  assert.equal(
    isWorkedShift({ absence: { reason: "sick", note: null, paidLeave: true, recordedAt: "x", recordedByEmail: "y" } }),
    false,
  );
});

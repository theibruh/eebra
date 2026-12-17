import { test } from "node:test";
import assert from "node:assert/strict";
import { JURISDICTIONS } from "./awards/public-holidays.ts";
import { SCHOOL_CALENDARS, SCHOOL_TERMS_LOADED_THROUGH_YEAR, isSchoolDay } from "./school-terms.ts";

const none = new Set<string>();

test("term dates are loaded at least six months ahead of today", () => {
  const lastLoaded = Date.parse(`${SCHOOL_TERMS_LOADED_THROUGH_YEAR}-12-31T00:00:00Z`);
  const sixMonths = 183 * 86_400_000;
  assert.ok(
    Date.now() < lastLoaded - sixMonths,
    `School term dates end in ${SCHOOL_TERMS_LOADED_THROUGH_YEAR}. Load the next year's dates for every state (see school-terms.ts).`,
  );
});

test("every state has eight terms in order, each inside its year", () => {
  for (const state of JURISDICTIONS) {
    const { terms } = SCHOOL_CALENDARS[state];
    assert.equal(terms.length, 8, state);
    terms.forEach((term, index) => {
      assert.ok(term.firstDay < term.lastDay, `${state} term ${index + 1}`);
      assert.equal(term.firstDay.slice(0, 4), term.lastDay.slice(0, 4), `${state} term ${index + 1}`);
      const next = terms[index + 1];
      if (next) assert.ok(term.lastDay < next.firstDay, `${state} terms overlap`);
    });
    assert.equal(terms.at(-1)?.lastDay.slice(0, 4), String(SCHOOL_TERMS_LOADED_THROUGH_YEAR), state);
  }
});

test("a school day is a weekday in term that is not a holiday or a student free day", () => {
  // Wednesday 10 March 2027, NSW term 1
  assert.equal(isSchoolDay("2027-03-10", "NSW", none), true);
  // Saturday in term
  assert.equal(isSchoolDay("2027-03-13", "NSW", none), false);
  // School holidays
  assert.equal(isSchoolDay("2027-01-12", "NSW", none), false);
  // Eastern division students start 3 Feb, Western 10 Feb: the later start is used
  assert.equal(isSchoolDay("2027-02-04", "NSW", none), false);
  assert.equal(isSchoolDay("2027-02-10", "NSW", none), true);
  // Queensland's student free Friday in term 3
  assert.equal(isSchoolDay("2027-09-03", "QLD", none), false);
  // First day of WA term 2
  assert.equal(isSchoolDay("2027-04-27", "WA", none), true);
  // King's Birthday, Monday 14 June 2027 in NSW, inside term 2
  assert.equal(isSchoolDay("2027-06-14", "NSW", none), false);
});

test("past the loaded years the answer is not known", () => {
  assert.equal(isSchoolDay(`${SCHOOL_TERMS_LOADED_THROUGH_YEAR + 1}-03-10`, "VIC", none), null);
});

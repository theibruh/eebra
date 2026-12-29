import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { NOTICE_VERSION, TERMS_VERSION } from "../legal-versions.ts";
import { CLOSED_ACCOUNT_DAYS, TRIAL_MONTHS } from "../account-closing.ts";
import { dollars, PAYMENT_GRACE_DAYS, STORE_PRICE_CENTS, TRIAL_EMAIL_DAYS, TRIAL_RECORD_YEARS } from "../billing.ts";
import { SUPPORT_EMAIL } from "../constants.ts";
import { PRIVACY_POLICY } from "./privacy-policy.ts";
import { readLegal } from "./reading.ts";
import { STAFF_NOTICE } from "./staff-notice.ts";
import { TERMS } from "./terms.ts";

// The words last checked, for each version people agreed to or were shown. A failure here means the words changed.
// Decide first: does the change matter to the people who already said yes? If so, give legal-versions.ts a new version,
// which asks them all again, and remember the terms promise 30 days' notice. If it is only a typo, keep the version.
// Either way check the new words against the law and the code, then put the new fingerprint here.
const CHECKED = {
  policy: "4f445e258bed885e",
  terms: { version: "draft-2026-12-29b", fingerprint: "492f31c7efce8a9a" },
  notice: { version: "draft-2026-12-29", fingerprint: "05d780b11d9cf67a" },
};
const fingerprint = (words: string) => createHash("sha256").update(words).digest("hex").slice(0, 16);

test("nobody's agreement silently changes: the words are the ones checked for this version", () => {
  assert.equal(fingerprint(PRIVACY_POLICY), CHECKED.policy);
  assert.deepEqual({ version: TERMS_VERSION, fingerprint: fingerprint(TERMS) }, CHECKED.terms);
  assert.deepEqual({ version: NOTICE_VERSION, fingerprint: fingerprint(STAFF_NOTICE) }, CHECKED.notice);
});

test("a version still called a draft has blanks, and a finished one has none", () => {
  assert.equal(readLegal(TERMS).hasBlanks, TERMS_VERSION.startsWith("draft"));
  assert.equal(readLegal(STAFF_NOTICE).hasBlanks, NOTICE_VERSION.startsWith("draft"));
});

test("the numbers promised are the ones the code uses", () => {
  assert.match(PRIVACY_POLICY, new RegExp(`closes its account \\| ${CLOSED_ACCOUNT_DAYS} days`));
  assert.match(TERMS, new RegExp(`After ${CLOSED_ACCOUNT_DAYS} days we delete`));
  assert.match(TERMS, new RegExp(`first ${TRIAL_MONTHS} months are free`));
  assert.ok(TERMS.includes(`${dollars(STORE_PRICE_CENTS.monthly)} a month for each store, or ${dollars(STORE_PRICE_CENTS.yearly)} a year for each store`));
  assert.ok(TERMS.includes(`for at least ${PAYMENT_GRACE_DAYS} days so you can fix it`) && TERMS.includes(`at least ${TRIAL_EMAIL_DAYS} days before the trial ends`));
  assert.ok(PRIVACY_POLICY.includes(`| ${TRIAL_RECORD_YEARS} years after the business is deleted`));
  for (const words of [PRIVACY_POLICY, TERMS, STAFF_NOTICE]) {
    for (const [email] of words.matchAll(/[\w.+-]+@[\w-]+\.[\w.]*\w/g)) assert.equal(email, SUPPORT_EMAIL);
  }
});

test("every part of the words is read, with headings that can be linked to", () => {
  for (const words of [PRIVACY_POLICY, TERMS, STAFF_NOTICE]) {
    const { title, blocks } = readLegal(words);
    assert.notEqual(title, "");
    const ids = blocks.flatMap((block) => (block.kind === "heading" ? [block.id] : []));
    assert.equal(new Set(ids).size, ids.length);
    for (const block of blocks) if (block.kind === "table") for (const row of block.rows) assert.equal(row.length, block.head.length);
    const drawn = JSON.stringify(blocks);
    // No marks left over that a reader would see
    assert.doesNotMatch(drawn, /\*\*|"words":"\||"words":"#/);
  }
  assert.deepEqual(readLegal("# T\n\nAsk **now** at a.b@c.com, [name].").blocks, [
    { kind: "paragraph", parts: [{ kind: "text", words: "Ask " }, { kind: "bold", words: "now" }, { kind: "text", words: " at " }, { kind: "email", words: "a.b@c.com" }, { kind: "text", words: ", " }, { kind: "blank", words: "[name]" }, { kind: "text", words: "." }] },
  ]);
});

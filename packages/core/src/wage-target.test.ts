import assert from "node:assert/strict";
import { it } from "node:test";
import { checkWageTarget, readWageTarget, wageTargetWords } from "./wage-target.ts";

it("says how far a week is under or over a budget", () => {
  const budget = { kind: "budget", dollars: 3500 } as const;
  assert.deepEqual(checkWageTarget(budget, 312_045), { words: "$379 under your $3,500 budget", over: false });
  assert.deepEqual(checkWageTarget(budget, 360_000), { words: "$100 over your $3,500 budget", over: true });
  assert.deepEqual(checkWageTarget(budget, 350_000), { words: "less than $1 under your $3,500 budget", over: false });
  assert.deepEqual(checkWageTarget(budget, 350_001), { words: "less than $1 over your $3,500 budget", over: true });
});

it("says what share of the expected sales a week is", () => {
  assert.deepEqual(checkWageTarget({ kind: "sales", dollars: 10_000, percent: null }, 312_045), { words: "31.2% of $10,000 expected sales", over: false });
  assert.deepEqual(checkWageTarget({ kind: "sales", dollars: 10_000, percent: 30 }, 312_045), { words: "31.2% of $10,000 expected sales. $120 over your 30% goal", over: true });
});

it("reads only a target that makes sense", () => {
  assert.deepEqual(readWageTarget(null), { ok: true, target: null });
  assert.deepEqual(readWageTarget({ kind: "sales", dollars: 9000 }), { ok: true, target: { kind: "sales", dollars: 9000, percent: null } });
  for (const bad of [5, [], {}, { kind: "budget" }, { kind: "budget", dollars: 0 }, { kind: "budget", dollars: 1.5 }, { kind: "budget", dollars: "5" }, { kind: "budget", dollars: 5, percent: 3 }, { kind: "sales", dollars: 5, percent: 101 }, { kind: "budget", dollars: 1_000_001 }]) {
    assert.equal(readWageTarget(bad).ok, false, JSON.stringify(bad));
  }
});

it("describes a target in words", () => {
  assert.equal(wageTargetWords(null), "Not set");
  assert.equal(wageTargetWords({ kind: "budget", dollars: 3500 }), "Wages up to $3,500 a week");
  assert.equal(wageTargetWords({ kind: "sales", dollars: 10_000, percent: 30 }), "Sales of $10,000 a week, wages up to 30% of that");
});

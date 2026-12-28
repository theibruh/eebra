import { test } from "node:test";
import assert from "node:assert/strict";
import { RECORDS_RETRY_MS, readRecordsSpans } from "./records-reading.ts";
import { addDays } from "./roster-week.ts";
import { recordsSpans, type RecordsPeriod, type StoreRecordsDays } from "./store-records.ts";

const PERIOD = { from: "2026-07-01", to: "2026-10-31" };
const answer = (span: RecordsPeriod): StoreRecordsDays => ({ ...span, weeks: [], clock: [], requests: [], publishes: [], agreements: [] });
const refusal = (statusCode: number) => Object.assign(new Error(`status ${statusCode}`), { statusCode });
const lengthOf = (span: RecordsPeriod) => (Date.parse(span.to) - Date.parse(span.from)) / 86_400_000 + 1;

// Reads with a pretend API; fail says which status a span gets on its nth try, or null for an answer
async function run(fail: (span: RecordsPeriod, tries: number) => number | null, extra: { stopped?: () => boolean; offline?: () => boolean } = {}) {
  const asked: RecordsPeriod[] = [];
  const waits: number[] = [];
  const tries = new Map<string, number>();
  const spans = recordsSpans(PERIOD);
  const result = await readRecordsSpans(spans, {
    read: async (span) => {
      asked.push(span);
      const key = `${span.from}|${span.to}`;
      tries.set(key, (tries.get(key) ?? 0) + 1);
      const status = fail(span, tries.get(key)!);
      if (status !== null) throw refusal(status);
      return answer(span);
    },
    wait: async (millis) => void waits.push(millis),
    ...extra,
  }).then(
    (days) => ({ days, failure: null }),
    (failure: Error) => ({ days: [] as StoreRecordsDays[], failure }),
  );
  return { ...result, asked, waits, spans };
}

function assertWhole(days: StoreRecordsDays[]) {
  assert.equal(days[0]!.from, addDays(PERIOD.from, -27));
  assert.equal(days.at(-1)!.to, addDays(PERIOD.to, 7));
  days.slice(1).forEach((one, index) => assert.equal(one.from, addDays(days[index]!.to, 1), "each day once, in order"));
}

test("every span is read once when nothing goes wrong", async () => {
  const { days, asked, spans, waits } = await run(() => null);
  assert.deepEqual(asked, spans);
  assertWhole(days);
  assert.deepEqual(waits, []);
});

for (const status of [0, 429, 500, 502, 504]) {
  test(`a passing ${status} is waited out and the same span asked for again`, async () => {
    const { days, asked, spans, waits } = await run((span, tries) => (span.from === "2026-06-04" && tries === 1 ? status : null));
    assertWhole(days);
    assert.equal(asked.length, spans.length + 1);
    assert.deepEqual(waits, [RECORDS_RETRY_MS]);
  });
}

for (const status of [0, 502]) {
  test(`answers too big (${status}) are halved, and later spans start at the size that worked`, async () => {
    const { days, asked } = await run((span) => (lengthOf(span) > 16 ? status : null));
    assertWhole(days);
    assert.equal(asked.filter((span) => lengthOf(span) > 16).length, 2, "only the first span is tried whole");
  });
}

test("a week that still fails stops it with that failure", async () => {
  const { failure, asked } = await run((span) => (span.from <= "2026-06-06" && span.to >= "2026-06-06" ? 0 : null));
  assert.equal(failure?.message, "status 0");
  assert.ok(asked.every((span) => lengthOf(span) >= 4));
  assert.ok(asked.length <= 8, `${asked.length} tries`);
});

for (const status of [401, 403, 404, 409]) {
  test(`a ${status} is never tried again or split`, async () => {
    const { failure, asked } = await run(() => status);
    assert.equal(failure?.message, `status ${status}`);
    assert.equal(asked.length, 1);
  });
}

test("too many requests is tried again but never split, and no connection stops at once", async () => {
  assert.equal((await run(() => 429)).asked.length, 2);
  assert.equal((await run(() => 0, { offline: () => true })).asked.length, 1);
});

test("Stop ends it before the next span", async () => {
  let reads = 0;
  const { asked, failure } = await run(() => ((reads += 1), null), { stopped: () => reads >= 2 });
  assert.equal(failure, null);
  assert.equal(asked.length, 2);
});

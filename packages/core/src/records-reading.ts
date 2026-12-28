import { addDays } from "./roster-week.ts";
import { RECORDS_MAX_DAYS, type RecordsPeriod, type StoreRecordsDays } from "./store-records.ts";

// Reads a store's dated records one span after another for the owner's download. An answer can be too big or too slow
// for the API, and the browser then often sees no status at all (0), just like a dropped connection. So a failure like
// that is waited out and tried once more, then the span is halved, down to a week. Anything else (signed out, the
// store being deleted) stops it at once. Half the records are never handed back: it gives everything or it throws.

export const SMALLEST_SPAN_DAYS = 7;
export const RECORDS_RETRY_MS = 1500;

export interface RecordsReadingSteps {
  read: (span: RecordsPeriod) => Promise<StoreRecordsDays>;
  // Before each of the spans asked for, for the progress words
  onSpan?: (span: RecordsPeriod, index: number) => void;
  // True once the person pressed Stop or left. What was read so far is then dropped by the caller.
  stopped?: () => boolean;
  // True when the device says it has no connection, so there is nothing to wait for
  offline?: () => boolean;
  wait?: (millis: number) => Promise<void>;
}

const lengthOf = (span: RecordsPeriod) => Math.round((Date.parse(span.to) - Date.parse(span.from)) / 86_400_000) + 1;

function statusOf(caught: unknown): number | null {
  const status = typeof caught === "object" && caught !== null && "statusCode" in caught ? caught.statusCode : null;
  return typeof status === "number" ? status : null;
}

export async function readRecordsSpans(spans: readonly RecordsPeriod[], steps: RecordsReadingSteps): Promise<StoreRecordsDays[]> {
  const { read, onSpan, stopped = () => false, offline = () => false, wait = (millis) => new Promise((resolve) => setTimeout(resolve, millis)) } = steps;
  const found: StoreRecordsDays[] = [];
  // Once a span had to be halved the later ones start at that size, since they are likely as full
  let largest = RECORDS_MAX_DAYS;

  async function halve(span: RecordsPeriod): Promise<void> {
    const middle = addDays(span.from, Math.ceil(lengthOf(span) / 2));
    await take({ from: span.from, to: addDays(middle, -1) });
    await take({ from: middle, to: span.to });
  }

  async function take(span: RecordsPeriod): Promise<void> {
    if (stopped()) return;
    if (lengthOf(span) > largest) return halve(span);
    for (let attempt = 1; ; attempt += 1) {
      try {
        found.push(await read(span));
        return;
      } catch (caught) {
        const status = statusOf(caught);
        const mayPass = status !== null && (status === 0 || status === 429 || status >= 500);
        if (!mayPass || offline()) throw caught;
        if (stopped()) return;
        if (attempt === 1) {
          await wait(RECORDS_RETRY_MS);
          continue;
        }
        // Too many requests is about how often, so asking for less at a time wouldn't help
        if (status === 429 || lengthOf(span) <= SMALLEST_SPAN_DAYS) throw caught;
        largest = Math.ceil(lengthOf(span) / 2);
        return halve(span);
      }
    }
  }

  for (const [index, span] of spans.entries()) {
    if (stopped()) break;
    onSpan?.(span, index);
    await take(span);
  }
  return found;
}

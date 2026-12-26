// Daylight saving. The engine works in local clock time (each instant is a
// clock reading stored as if it were UTC), which is what decides penalty
// bands. On the two nights a year the clocks change, an hour of clock time
// either never happens or happens twice, so hours worked differ from the
// clock. These helpers turn clock time into real hours worked.
//
// NSW, VIC, ACT, TAS and SA (since 2008): clocks go forward from 2:00am to
// 3:00am on the first Sunday in October, and back from 3:00am to 2:00am on
// the first Sunday in April. QLD, NT and WA do not use daylight saving.
// Sources: Standard Time Act 1987 (NSW), Summer Time Act 1972 (Vic),
// Standard Time and Summer Time Act 1972 (ACT), Daylight Saving Act 2007
// (Tas), Daylight Saving Act 1971 (SA).

import type { Jurisdiction } from "./public-holidays.ts";

const MS_PER_HOUR = 3_600_000;
const DAYLIGHT_SAVING = new Set<Jurisdiction>(["NSW", "VIC", "ACT", "TAS", "SA"]);

// A clock hour from 2:00am to 3:00am that happens zero times (factor 0, the
// clocks go forward) or twice (factor 2, the clocks go back).
export interface ClockChange {
  fromMs: number;
  toMs: number;
  factor: 0 | 2;
}

function firstSundayMs(year: number, monthIndex: number): number {
  const d = new Date(Date.UTC(year, monthIndex, 1));
  d.setUTCDate(1 + ((7 - d.getUTCDay()) % 7));
  return d.getTime();
}

// Clock changes whose hour overlaps the stretch from aMs to bMs
export function clockChangesBetween(aMs: number, bMs: number, jurisdiction: Jurisdiction): ClockChange[] {
  if (!DAYLIGHT_SAVING.has(jurisdiction)) return [];
  const out: ClockChange[] = [];
  const firstYear = new Date(aMs).getUTCFullYear();
  const lastYear = new Date(bMs).getUTCFullYear();
  for (let year = firstYear; year <= lastYear; year++) {
    for (const [month, factor] of [[3, 2], [9, 0]] as const) {
      const fromMs = firstSundayMs(year, month) + 2 * MS_PER_HOUR;
      const toMs = fromMs + MS_PER_HOUR;
      if (toMs > aMs && fromMs < bMs) out.push({ fromMs, toMs, factor });
    }
  }
  return out.sort((x, y) => x.fromMs - y.fromMs);
}

// Real hours worked between two clock readings
export function realHoursBetween(aMs: number, bMs: number, jurisdiction: Jurisdiction): number {
  if (bMs <= aMs) return 0;
  let hours = (bMs - aMs) / MS_PER_HOUR;
  for (const c of clockChangesBetween(aMs, bMs, jurisdiction)) {
    const overlap = (Math.min(bMs, c.toMs) - Math.max(aMs, c.fromMs)) / MS_PER_HOUR;
    hours += overlap * (c.factor - 1);
  }
  return hours;
}

// Real hours of a rostered shift, whose start and finish are only clock times. A time in the hour that happens twice is
// taken as the first one, and a time in the skipped hour as an hour later, the same way a clock in is matched to it.
export function rosteredHoursBetween(aMs: number, bMs: number, jurisdiction: Jurisdiction): number {
  if (bMs <= aMs) return 0;
  let hours = (bMs - aMs) / MS_PER_HOUR;
  for (const change of clockChangesBetween(aMs, bMs, jurisdiction)) {
    if (aMs < change.toMs && bMs >= change.toMs) hours += change.factor - 1;
  }
  return hours;
}

// The clock reading after working the given real hours from startMs
export function addRealHours(startMs: number, hours: number, jurisdiction: Jurisdiction): number {
  let cursor = startMs;
  let remaining = hours;
  const changes = clockChangesBetween(startMs, startMs + (hours + 2) * MS_PER_HOUR, jurisdiction);
  for (const c of changes) {
    if (c.toMs <= cursor) continue;
    if (c.fromMs > cursor) {
      const before = (c.fromMs - cursor) / MS_PER_HOUR;
      if (remaining <= before) break;
      remaining -= before;
      cursor = c.fromMs;
    }
    const realInWindow = ((c.toMs - cursor) / MS_PER_HOUR) * c.factor;
    if (c.factor === 2 && remaining <= realInWindow) {
      return cursor + Math.round((remaining / 2) * MS_PER_HOUR);
    }
    remaining -= realInWindow;
    cursor = c.toMs;
  }
  return cursor + Math.round(remaining * MS_PER_HOUR);
}

// The words for gaps in cover, shared by the Dashboard and the Roster page.
// Days with exactly the same gaps are one line, so an empty week reads as one problem and not seven.
import type { CoverGap } from "./cover-check.ts";
import { addDays } from "./roster-week.ts";
import { formatClockTime } from "./shift-math.ts";

// Minutes from midnight as 2:00pm, with 1440 read as midnight
export function minuteClock(minute: number): string {
  if (minute >= 24 * 60) return "midnight";
  const hourPart = String(Math.floor(minute / 60)).padStart(2, "0");
  const minutePart = String(minute % 60).padStart(2, "0");
  return formatClockTime(`${hourPart}:${minutePart}`);
}

export function describeGap(gap: CoverGap, minStaff: number): string {
  const span = `${minuteClock(gap.startMinute)} to ${minuteClock(gap.endMinute)}`;
  return gap.level === "none" ? `Nobody on ${span}` : `Only ${gap.fewestOn} on ${span} (need ${minStaff})`;
}

export interface DayGaps {
  date: string;
  minStaff: number;
  gaps: CoverGap[];
}

export interface SameGaps {
  // In date order, at least one
  dates: string[];
  minStaff: number;
  gaps: CoverGap[];
  // Every gap in words
  text: string;
}

// Puts days with the same gaps together, in the order the first of them comes
export function groupSameGaps(days: readonly DayGaps[]): SameGaps[] {
  const groups = new Map<string, SameGaps>();
  for (const { date, minStaff, gaps } of days) {
    const text = gaps.map((gap) => describeGap(gap, minStaff)).join(", ");
    const group = groups.get(text);
    if (group) group.dates.push(date);
    else groups.set(text, { dates: [date], minStaff, gaps, text });
  }
  return [...groups.values()];
}

// "Mon 28 Dec"
function shortDay(date: string): string {
  const parts = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
    .formatToParts(new Date(`${date}T00:00:00Z`));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")}`;
}

// "Mon 28 Dec", "Mon 28 Dec to Sun 3 Jan", or "Mon 28 Dec, Wed 30 Dec to Fri 1 Jan and Sun 3 Jan".
// Three or more days in a row become a range. Dates must be in order.
export function dayListWords(dates: readonly string[]): string {
  const runs: string[][] = [];
  for (const date of dates) {
    const run = runs[runs.length - 1];
    const last = run?.[run.length - 1];
    if (run && last !== undefined && addDays(last, 1) === date) run.push(date);
    else runs.push([date]);
  }
  const words = runs.flatMap((run) =>
    run.length >= 3 ? [`${shortDay(run[0] ?? "")} to ${shortDay(run[run.length - 1] ?? "")}`] : run.map(shortDay),
  );
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

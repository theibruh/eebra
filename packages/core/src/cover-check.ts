// Finds the times in one trading day when nobody, or too few people, are rostered on.
// Unpaid breaks are ignored because we don't know when they are taken.
import type { DayOpeningHours } from "./types.ts";
import { MINUTES_PER_DAY, minuteOfDay } from "./shift-math.ts";

// Only the times matter, so roster shift records and the web's shift views both fit
export interface CoverShift {
  startTime: string;
  endTime: string;
}

export type CoverLevel = "none" | "short";

export interface CoverGap {
  // Minutes from that day's midnight, 0 to 1440
  startMinute: number;
  endMinute: number;
  // none means nobody on, short means fewer than minStaff
  level: CoverLevel;
  // Lowest headcount anywhere inside the range
  fewestOn: number;
}

export type CoverStatus = "closed" | "covered" | "short" | "uncovered";

export interface DayCover {
  // The worst problem in the day, used for the strip colour
  status: CoverStatus;
  minStaff: number;
  // In time order, with neighbouring ranges of the same level merged
  gaps: CoverGap[];
}

interface Span {
  from: number;
  to: number;
}

function shiftSpan(shift: CoverShift): Span {
  const from = minuteOfDay(shift.startTime);
  let to = minuteOfDay(shift.endTime);
  if (to <= from) {
    to += MINUTES_PER_DAY;
  }
  return { from, to };
}

// previousDayShifts may hold every shift of the day before. Only the part after midnight counts.
export function checkDayCover(
  hours: DayOpeningHours | null,
  todayShifts: CoverShift[],
  previousDayShifts: CoverShift[],
): DayCover {
  if (hours === null) {
    return { status: "closed", minStaff: 0, gaps: [] };
  }

  // minuteOfDay reads 24:00 as 1440, which is what a midnight close needs
  const openMinute = minuteOfDay(hours.open);
  const closeMinute = minuteOfDay(hours.close);

  const spans: Span[] = [];
  const keepWithinHours = (span: Span) => {
    const from = Math.max(span.from, openMinute);
    const to = Math.min(span.to, closeMinute);
    if (to > from) {
      spans.push({ from, to });
    }
  };
  for (const shift of todayShifts) {
    keepWithinHours(shiftSpan(shift));
  }
  for (const shift of previousDayShifts) {
    const span = shiftSpan(shift);
    if (span.to > MINUTES_PER_DAY) {
      keepWithinHours({ from: 0, to: span.to - MINUTES_PER_DAY });
    }
  }

  // Headcount can only change where a shift starts or ends, so check each slice between those points
  const edgeSet = new Set<number>([openMinute, closeMinute]);
  for (const span of spans) {
    edgeSet.add(span.from);
    edgeSet.add(span.to);
  }
  const edges = [...edgeSet].sort((left, right) => left - right);

  const gaps: CoverGap[] = [];
  for (let index = 0; index + 1 < edges.length; index++) {
    const sliceStart = edges[index]!;
    const sliceEnd = edges[index + 1]!;
    const onCount = spans.filter((span) => span.from <= sliceStart && span.to >= sliceEnd).length;
    if (onCount >= hours.minStaff) {
      continue;
    }
    const level: CoverLevel = onCount === 0 ? "none" : "short";
    const previous = gaps.at(-1);
    if (previous && previous.level === level && previous.endMinute === sliceStart) {
      previous.endMinute = sliceEnd;
      previous.fewestOn = Math.min(previous.fewestOn, onCount);
    } else {
      gaps.push({ startMinute: sliceStart, endMinute: sliceEnd, level, fewestOn: onCount });
    }
  }

  let status: CoverStatus = "covered";
  if (gaps.some((gap) => gap.level === "none")) {
    status = "uncovered";
  } else if (gaps.length > 0) {
    status = "short";
  }
  return { status, minStaff: hours.minStaff, gaps };
}

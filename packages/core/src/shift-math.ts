export const MINUTES_PER_DAY = 1440;
const NOON_MINUTE = 720;

export type ShiftPeriod = "AM" | "PM";

export interface ShiftSpan {
  startMinute: number;
  // Goes past 1440 when the shift runs past midnight
  endMinute: number;
  grossMinutes: number;
  paidMinutes: number;
  crossesMidnight: boolean;
  period: ShiftPeriod;
}

const CLOCK_SHAPE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isClockTime(raw: string): boolean {
  return CLOCK_SHAPE.test(raw);
}

export function minuteOfDay(clockTime: string): number {
  const hourPart = Number(clockTime.slice(0, 2));
  const minutePart = Number(clockTime.slice(3, 5));
  return hourPart * 60 + minutePart;
}

// Callers must reject a start equal to the end, because that would read as a 24 hour shift
export function measureShift(startTime: string, endTime: string, unpaidBreakMinutes: number): ShiftSpan {
  const startMinute = minuteOfDay(startTime);
  let endMinute = minuteOfDay(endTime);
  const crossesMidnight = endMinute <= startMinute;
  if (crossesMidnight) {
    endMinute += MINUTES_PER_DAY;
  }
  const grossMinutes = endMinute - startMinute;
  const paidMinutes = Math.max(0, grossMinutes - unpaidBreakMinutes);
  const period: ShiftPeriod = startMinute < NOON_MINUTE ? "AM" : "PM";
  return { startMinute, endMinute, grossMinutes, paidMinutes, crossesMidnight, period };
}

// Turns 450 into 7h 30m for display
export function formatDuration(totalMinutes: number): string {
  const hoursPart = Math.floor(totalMinutes / 60);
  const minutesPart = totalMinutes % 60;
  if (totalMinutes === 0) return "0h";
  if (hoursPart === 0) return `${minutesPart}m`;
  if (minutesPart === 0) return `${hoursPart}h`;
  return `${hoursPart}h ${minutesPart}m`;
}

// Turns 14:30 into 2:30pm for display
export function formatClockTime(clockTime: string): string {
  const total = minuteOfDay(clockTime);
  const hour24 = Math.floor(total / 60);
  const minutePart = total % 60;
  // 24:00 is midnight
  const suffix = hour24 % 24 < 12 ? "am" : "pm";
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${String(minutePart).padStart(2, "0")}${suffix}`;
}
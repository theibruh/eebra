import { addDays } from "@eebra/core/roster-week";
import { formatClockTime } from "@eebra/core/shift-math";

// Date and time words shared by the pages. Calendar dates are YYYY-MM-DD strings, never time zone shifted.

// Today on this device's clock as YYYY-MM-DD
export function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export function formatDay(calendarDate: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-AU", { ...options, timeZone: "UTC" }).format(new Date(`${calendarDate}T00:00:00Z`));
}

// "9am" and "9:30am", where there is little room
export function shortClockTime(clockTime: string): string {
  return formatClockTime(clockTime).replace(":00", "");
}

// "Mon 4 Jan", with the year added when it isn't this year
export function dayLabel(calendarDate: string): string {
  const sameYear = calendarDate.slice(0, 4) === localToday().slice(0, 4);
  return formatDay(calendarDate, sameYear ? { weekday: "short", day: "numeric", month: "short" } : { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

// "Mon 4 Jan" for one day, "Mon 4 Jan to Fri 8 Jan" for several
export function dayRangeLabel(startDate: string, endDate: string): string {
  return startDate === endDate ? dayLabel(startDate) : `${dayLabel(startDate)} to ${dayLabel(endDate)}`;
}

// "3:04pm" on this device's clock, written like every other time in Eebra
export function stampTime(isoStamp: string): string {
  return new Date(isoStamp).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", hour12: true }).replace(/\s/g, "").toLowerCase();
}

// "20 December 2026" from a saved time stamp, on this device's clock
export function dateWords(isoStamp: string): string {
  return new Date(isoStamp).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });
}

// "20 Dec, 3:04pm" from a saved time stamp, on this device's clock
export function stampLabel(isoStamp: string): string {
  const at = new Date(isoStamp);
  if (Number.isNaN(at.getTime())) return "";
  return `${new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short" }).format(at)}, ${stampTime(isoStamp)}`;
}

// "21 to 27 Dec", or "28 Dec to 3 Jan" across a month
export function weekRange(weekStart: string): string {
  return dayRange(weekStart, addDays(weekStart, 6));
}

export function dayRange(from: string, last: string): string {
  const sameMonth = from.slice(0, 7) === last.slice(0, 7);
  const first = formatDay(from, sameMonth ? { day: "numeric" } : { day: "numeric", month: "short" });
  return `${first} to ${formatDay(last, { day: "numeric", month: "short" })}`;
}

import { formatClockTime } from "@eebra/core/shift-math";

// A calendar date in words, such as "Mon 4 Jan". Dates are kept as UTC midnight so no time zone can shift the day.
export function formatDay(calendarDate: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-AU", { ...options, timeZone: "UTC" }).format(new Date(`${calendarDate}T00:00:00Z`));
}

// "9am" and "9:30am", where there is little room
export function shortClockTime(clockTime: string): string {
  return formatClockTime(clockTime).replace(":00", "");
}

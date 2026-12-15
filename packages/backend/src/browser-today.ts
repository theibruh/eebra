import { addDays, isCalendarDate } from "@eebra/core/roster-week";

// The browser sends its own date. Australia is up to a day ahead of the server's UTC date, so allow one day either way.
export function readBrowserToday(raw: unknown): { today: string } | { error: string } {
  if (typeof raw !== "string" || !isCalendarDate(raw)) {
    return { error: "today must be a date like 2026-12-14" };
  }
  const serverToday = new Date().toISOString().slice(0, 10);
  if (raw < addDays(serverToday, -1) || raw > addDays(serverToday, 1)) {
    return { error: "today is too far from the current date" };
  }
  return { today: raw };
}

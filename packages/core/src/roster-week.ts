// Calendar date helpers for roster weeks. Dates are plain YYYY-MM-DD strings.
// All maths runs in UTC so the server and browser time zones never shift a day.

const DAYS_PER_WEEK = 7;

// Indexed by isoWeekday minus 1, so Monday is first
export const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
const MS_PER_DAY = 86_400_000;
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

function toUtcDate(calendarDate: string): Date {
  return new Date(`${calendarDate}T00:00:00Z`);
}

function fromUtcDate(moment: Date): string {
  return moment.toISOString().slice(0, 10);
}

// True only for a real date in YYYY-MM-DD form, so 2026-02-30 is rejected
export function isCalendarDate(raw: string): boolean {
  if (!DATE_SHAPE.test(raw)) return false;
  const parsed = toUtcDate(raw);
  return !Number.isNaN(parsed.getTime()) && fromUtcDate(parsed) === raw;
}

// 1 is Monday up to 7 is Sunday, matching a store's weekStartDay
export function isoWeekday(calendarDate: string): number {
  const jsDay = toUtcDate(calendarDate).getUTCDay();
  return jsDay === 0 ? 7 : jsDay;
}

export function addDays(calendarDate: string, dayCount: number): string {
  return fromUtcDate(new Date(toUtcDate(calendarDate).getTime() + dayCount * MS_PER_DAY));
}

// The seven dates of the week that starts on weekStart
export function weekDates(weekStart: string): string[] {
  return Array.from({ length: DAYS_PER_WEEK }, (_unused, offset) => addDays(weekStart, offset));
}

// The start of the week holding calendarDate, for a store whose week starts on weekStartDay
export function weekStartFor(calendarDate: string, weekStartDay: number): string {
  const stepsBack = (isoWeekday(calendarDate) - weekStartDay + DAYS_PER_WEEK) % DAYS_PER_WEEK;
  return addDays(calendarDate, -stepsBack);
}

// True when calendarDate is one of the seven days starting at weekStart
export function isWithinWeek(calendarDate: string, weekStart: string): boolean {
  return calendarDate >= weekStart && calendarDate <= addDays(weekStart, DAYS_PER_WEEK - 1);
}

// Whole years old on a date. Both are YYYY-MM-DD, so the month and day compare as text.
export function ageOn(dateOfBirth: string, onDate: string): number {
  const years = Number(onDate.slice(0, 4)) - Number(dateOfBirth.slice(0, 4));
  return onDate.slice(5) < dateOfBirth.slice(5) ? years - 1 : years;
}

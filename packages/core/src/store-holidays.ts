import type { CalendarDate } from "./awards/award-types.ts";
import { holidaysOn, type Jurisdiction } from "./awards/public-holidays.ts";
import { formatClockTime } from "./shift-math.ts";
import { includeRegionsFor, type HolidayRegionId } from "./store-wage-settings.ts";

// The public holidays a store has on a day, as the Roster's day header says them. The same list and regions the wage engine
// pays from, so a day that costs more always says why. Empty for a store with no state yet.
export function storeHolidayNames(store: { jurisdiction: Jurisdiction | null; holidayRegion: HolidayRegionId | null }, date: CalendarDate): string[] {
  if (store.jurisdiction === null) return [];
  const names = holidaysOn(date, store.jurisdiction, includeRegionsFor(store.jurisdiction, store.holidayRegion)).map((holiday) =>
    holiday.partDay ? `${holiday.name} from ${formatClockTime(holiday.partDay.from)}` : holiday.name,
  );
  return [...new Set(names)];
}

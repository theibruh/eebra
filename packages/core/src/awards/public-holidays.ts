// Australian public holidays by state and territory for 2026 and 2027.
// Source: https://www.fairwork.gov.au/employment-conditions/public-holidays
// Fair Work's lists consolidate each jurisdiction's legislated holidays and are what
// employers use for award penalty rates (modern award clause "Public holidays").
//
// Cross checked against sources.md (verified across 6 agents on 16 Dec 2026).
// Part day windows are legislated under each state's Holidays Act and apply only
// during the declared hours.
//
// Regions: some holidays only apply in part of a state. The engine respects the
// region tag so a store that is outside the region does not get the penalty rate.
// Known regions:
//   - "brisbane": Royal Queensland Show (QLD)
//   - "hobart": Royal Hobart Regatta, Royal Hobart Show (TAS)
//   - "nonRegattaAreas": Recreation Day in TAS areas that don't observe the Regatta
//   - "publicService": TAS Easter Tuesday (Tasmanian Public Service generally)
//   - "metro": Melbourne Cup (some VIC regional areas hold it on a different date)
//   - "metroPerth": WA King's Birthday (some WA regional areas hold it on a different date)

import type { CalendarDate, ClockTime } from "./award-types.ts";

export type Jurisdiction = "ACT" | "NSW" | "NT" | "QLD" | "SA" | "TAS" | "VIC" | "WA";

export const JURISDICTIONS = ["ACT", "NSW", "NT", "QLD", "SA", "TAS", "VIC", "WA"] as const;

export interface PublicHoliday {
  date: CalendarDate;
  name: string;
  jurisdiction: Jurisdiction;
  // True for "Additional holiday for X" type entries
  substitute: boolean;
  // When set, the holiday applies only during this window on that day
  partDay?: { from: ClockTime; to: ClockTime };
  // When set, the holiday applies only in this region of the jurisdiction
  region?: string;
}

// Note on Victoria 2027: "Friday before the AFL Grand Final" is subject to the AFL
// schedule. Fair Work lists it as "Date to be proclaimed". It is left out until the
// date is published. Add it to this list when proclaimed.

export const PUBLIC_HOLIDAYS: readonly PublicHoliday[] = [
  // ACT 2026
  { date: "2026-01-01", name: "New Year's Day", jurisdiction: "ACT", substitute: false },
  { date: "2026-01-26", name: "Australia Day", jurisdiction: "ACT", substitute: false },
  { date: "2026-03-09", name: "Canberra Day", jurisdiction: "ACT", substitute: false },
  { date: "2026-04-03", name: "Good Friday", jurisdiction: "ACT", substitute: false },
  { date: "2026-04-04", name: "Easter Saturday", jurisdiction: "ACT", substitute: false },
  { date: "2026-04-05", name: "Easter Sunday", jurisdiction: "ACT", substitute: false },
  { date: "2026-04-06", name: "Easter Monday", jurisdiction: "ACT", substitute: false },
  { date: "2026-04-25", name: "Anzac Day", jurisdiction: "ACT", substitute: false },
  { date: "2026-04-27", name: "Additional holiday for Anzac Day", jurisdiction: "ACT", substitute: true },
  { date: "2026-06-01", name: "Reconciliation Day", jurisdiction: "ACT", substitute: false },
  { date: "2026-06-08", name: "King's Birthday", jurisdiction: "ACT", substitute: false },
  { date: "2026-10-05", name: "Labour Day", jurisdiction: "ACT", substitute: false },
  { date: "2026-12-25", name: "Christmas Day", jurisdiction: "ACT", substitute: false },
  { date: "2026-12-26", name: "Boxing Day", jurisdiction: "ACT", substitute: false },
  { date: "2026-12-28", name: "Additional holiday for Boxing Day", jurisdiction: "ACT", substitute: true },

  // ACT 2027
  { date: "2027-01-01", name: "New Year's Day", jurisdiction: "ACT", substitute: false },
  { date: "2027-01-26", name: "Australia Day", jurisdiction: "ACT", substitute: false },
  { date: "2027-03-08", name: "Canberra Day", jurisdiction: "ACT", substitute: false },
  { date: "2027-03-26", name: "Good Friday", jurisdiction: "ACT", substitute: false },
  { date: "2027-03-27", name: "Easter Saturday", jurisdiction: "ACT", substitute: false },
  { date: "2027-03-28", name: "Easter Sunday", jurisdiction: "ACT", substitute: false },
  { date: "2027-03-29", name: "Easter Monday", jurisdiction: "ACT", substitute: false },
  { date: "2027-04-25", name: "Additional holiday for Anzac Day", jurisdiction: "ACT", substitute: true },
  { date: "2027-04-26", name: "Anzac Day", jurisdiction: "ACT", substitute: false },
  { date: "2027-05-31", name: "Reconciliation Day", jurisdiction: "ACT", substitute: false },
  { date: "2027-06-14", name: "King's Birthday", jurisdiction: "ACT", substitute: false },
  { date: "2027-10-04", name: "Labour Day", jurisdiction: "ACT", substitute: false },
  { date: "2027-12-25", name: "Christmas Day", jurisdiction: "ACT", substitute: false },
  { date: "2027-12-26", name: "Boxing Day", jurisdiction: "ACT", substitute: false },
  { date: "2027-12-27", name: "Additional holiday for Christmas Day", jurisdiction: "ACT", substitute: true },
  { date: "2027-12-28", name: "Additional holiday for Boxing Day", jurisdiction: "ACT", substitute: true },

  // NSW 2026
  { date: "2026-01-01", name: "New Year's Day", jurisdiction: "NSW", substitute: false },
  { date: "2026-01-26", name: "Australia Day", jurisdiction: "NSW", substitute: false },
  { date: "2026-04-03", name: "Good Friday", jurisdiction: "NSW", substitute: false },
  { date: "2026-04-04", name: "Easter Saturday", jurisdiction: "NSW", substitute: false },
  { date: "2026-04-05", name: "Easter Sunday", jurisdiction: "NSW", substitute: false },
  { date: "2026-04-06", name: "Easter Monday", jurisdiction: "NSW", substitute: false },
  { date: "2026-04-25", name: "Anzac Day", jurisdiction: "NSW", substitute: false },
  { date: "2026-04-27", name: "Additional holiday for Anzac Day", jurisdiction: "NSW", substitute: true },
  { date: "2026-06-08", name: "King's Birthday", jurisdiction: "NSW", substitute: false },
  { date: "2026-10-05", name: "Labour Day", jurisdiction: "NSW", substitute: false },
  { date: "2026-12-25", name: "Christmas Day", jurisdiction: "NSW", substitute: false },
  { date: "2026-12-26", name: "Boxing Day", jurisdiction: "NSW", substitute: false },
  { date: "2026-12-28", name: "Additional holiday for Boxing Day", jurisdiction: "NSW", substitute: true },

  // NSW 2027
  { date: "2027-01-01", name: "New Year's Day", jurisdiction: "NSW", substitute: false },
  { date: "2027-01-26", name: "Australia Day", jurisdiction: "NSW", substitute: false },
  { date: "2027-03-26", name: "Good Friday", jurisdiction: "NSW", substitute: false },
  { date: "2027-03-27", name: "Easter Saturday", jurisdiction: "NSW", substitute: false },
  { date: "2027-03-28", name: "Easter Sunday", jurisdiction: "NSW", substitute: false },
  { date: "2027-03-29", name: "Easter Monday", jurisdiction: "NSW", substitute: false },
  { date: "2027-04-25", name: "Anzac Day", jurisdiction: "NSW", substitute: false },
  { date: "2027-04-26", name: "Additional holiday for Anzac Day", jurisdiction: "NSW", substitute: true },
  { date: "2027-06-14", name: "King's Birthday", jurisdiction: "NSW", substitute: false },
  { date: "2027-10-04", name: "Labour Day", jurisdiction: "NSW", substitute: false },
  { date: "2027-12-25", name: "Christmas Day", jurisdiction: "NSW", substitute: false },
  { date: "2027-12-26", name: "Boxing Day", jurisdiction: "NSW", substitute: false },
  { date: "2027-12-27", name: "Additional holiday for Christmas Day", jurisdiction: "NSW", substitute: true },
  { date: "2027-12-28", name: "Additional holiday for Boxing Day", jurisdiction: "NSW", substitute: true },

  // NT 2026
  { date: "2026-01-01", name: "New Year's Day", jurisdiction: "NT", substitute: false },
  { date: "2026-01-26", name: "Australia Day", jurisdiction: "NT", substitute: false },
  { date: "2026-04-03", name: "Good Friday", jurisdiction: "NT", substitute: false },
  { date: "2026-04-04", name: "Easter Saturday", jurisdiction: "NT", substitute: false },
  { date: "2026-04-05", name: "Easter Sunday", jurisdiction: "NT", substitute: false },
  { date: "2026-04-06", name: "Easter Monday", jurisdiction: "NT", substitute: false },
  { date: "2026-04-25", name: "Anzac Day", jurisdiction: "NT", substitute: false },
  { date: "2026-05-04", name: "May Day", jurisdiction: "NT", substitute: false },
  { date: "2026-06-08", name: "King's Birthday", jurisdiction: "NT", substitute: false },
  { date: "2026-08-03", name: "Picnic Day", jurisdiction: "NT", substitute: false },
  { date: "2026-12-24", name: "Christmas Eve", jurisdiction: "NT", substitute: false, partDay: { from: "19:00", to: "24:00" } },
  { date: "2026-12-25", name: "Christmas Day", jurisdiction: "NT", substitute: false },
  { date: "2026-12-26", name: "Boxing Day", jurisdiction: "NT", substitute: false },
  { date: "2026-12-28", name: "Additional holiday for Boxing Day", jurisdiction: "NT", substitute: true },
  { date: "2026-12-31", name: "New Year's Eve", jurisdiction: "NT", substitute: false, partDay: { from: "19:00", to: "24:00" } },

  // NT 2027
  { date: "2027-01-01", name: "New Year's Day", jurisdiction: "NT", substitute: false },
  { date: "2027-01-26", name: "Australia Day", jurisdiction: "NT", substitute: false },
  { date: "2027-03-26", name: "Good Friday", jurisdiction: "NT", substitute: false },
  { date: "2027-03-27", name: "Easter Saturday", jurisdiction: "NT", substitute: false },
  { date: "2027-03-28", name: "Easter Sunday", jurisdiction: "NT", substitute: false },
  { date: "2027-03-29", name: "Easter Monday", jurisdiction: "NT", substitute: false },
  { date: "2027-04-26", name: "Anzac Day", jurisdiction: "NT", substitute: false },
  { date: "2027-05-03", name: "May Day", jurisdiction: "NT", substitute: false },
  { date: "2027-06-14", name: "King's Birthday", jurisdiction: "NT", substitute: false },
  { date: "2027-08-02", name: "Picnic Day", jurisdiction: "NT", substitute: false },
  { date: "2027-12-24", name: "Christmas Eve", jurisdiction: "NT", substitute: false, partDay: { from: "19:00", to: "24:00" } },
  { date: "2027-12-25", name: "Christmas Day", jurisdiction: "NT", substitute: false },
  { date: "2027-12-26", name: "Boxing Day", jurisdiction: "NT", substitute: false },
  { date: "2027-12-27", name: "Additional holiday for Christmas Day", jurisdiction: "NT", substitute: true },
  { date: "2027-12-28", name: "Additional holiday for Boxing Day", jurisdiction: "NT", substitute: true },
  { date: "2027-12-31", name: "New Year's Eve", jurisdiction: "NT", substitute: false, partDay: { from: "19:00", to: "24:00" } },

  // QLD 2026
  { date: "2026-01-01", name: "New Year's Day", jurisdiction: "QLD", substitute: false },
  { date: "2026-01-26", name: "Australia Day", jurisdiction: "QLD", substitute: false },
  { date: "2026-04-03", name: "Good Friday", jurisdiction: "QLD", substitute: false },
  { date: "2026-04-04", name: "The day after Good Friday", jurisdiction: "QLD", substitute: false },
  { date: "2026-04-05", name: "Easter Sunday", jurisdiction: "QLD", substitute: false },
  { date: "2026-04-06", name: "Easter Monday", jurisdiction: "QLD", substitute: false },
  { date: "2026-04-25", name: "Anzac Day", jurisdiction: "QLD", substitute: false },
  { date: "2026-05-04", name: "Labour Day", jurisdiction: "QLD", substitute: false },
  { date: "2026-08-12", name: "Royal Queensland Show", jurisdiction: "QLD", substitute: false, region: "brisbane" },
  { date: "2026-10-05", name: "King's Birthday", jurisdiction: "QLD", substitute: false },
  { date: "2026-12-24", name: "Christmas Eve", jurisdiction: "QLD", substitute: false, partDay: { from: "18:00", to: "24:00" } },
  { date: "2026-12-25", name: "Christmas Day", jurisdiction: "QLD", substitute: false },
  { date: "2026-12-26", name: "Boxing Day", jurisdiction: "QLD", substitute: false },
  { date: "2026-12-28", name: "Additional holiday for Boxing Day", jurisdiction: "QLD", substitute: true },

  // QLD 2027
  { date: "2027-01-01", name: "New Year's Day", jurisdiction: "QLD", substitute: false },
  { date: "2027-01-26", name: "Australia Day", jurisdiction: "QLD", substitute: false },
  { date: "2027-03-26", name: "Good Friday", jurisdiction: "QLD", substitute: false },
  { date: "2027-03-27", name: "The day after Good Friday", jurisdiction: "QLD", substitute: false },
  { date: "2027-03-28", name: "Easter Sunday", jurisdiction: "QLD", substitute: false },
  { date: "2027-03-29", name: "Easter Monday", jurisdiction: "QLD", substitute: false },
  { date: "2027-04-26", name: "Anzac Day", jurisdiction: "QLD", substitute: false },
  { date: "2027-05-03", name: "Labour Day", jurisdiction: "QLD", substitute: false },
  { date: "2027-08-11", name: "Royal Queensland Show", jurisdiction: "QLD", substitute: false, region: "brisbane" },
  { date: "2027-10-04", name: "King's Birthday", jurisdiction: "QLD", substitute: false },
  { date: "2027-12-24", name: "Christmas Eve", jurisdiction: "QLD", substitute: false, partDay: { from: "18:00", to: "24:00" } },
  { date: "2027-12-25", name: "Christmas Day", jurisdiction: "QLD", substitute: false },
  { date: "2027-12-26", name: "Boxing Day", jurisdiction: "QLD", substitute: false },
  { date: "2027-12-27", name: "Additional holiday for Christmas Day", jurisdiction: "QLD", substitute: true },
  { date: "2027-12-28", name: "Additional holiday for Boxing Day", jurisdiction: "QLD", substitute: true },

  // SA 2026
  { date: "2026-01-01", name: "New Year's Day", jurisdiction: "SA", substitute: false },
  { date: "2026-01-26", name: "Australia Day", jurisdiction: "SA", substitute: false },
  { date: "2026-03-09", name: "Adelaide Cup Day", jurisdiction: "SA", substitute: false },
  { date: "2026-04-03", name: "Good Friday", jurisdiction: "SA", substitute: false },
  { date: "2026-04-04", name: "Easter Saturday", jurisdiction: "SA", substitute: false },
  { date: "2026-04-05", name: "Easter Sunday", jurisdiction: "SA", substitute: false },
  { date: "2026-04-06", name: "Easter Monday", jurisdiction: "SA", substitute: false },
  { date: "2026-04-25", name: "Anzac Day", jurisdiction: "SA", substitute: false },
  { date: "2026-06-08", name: "King's Birthday", jurisdiction: "SA", substitute: false },
  { date: "2026-10-05", name: "Labour Day", jurisdiction: "SA", substitute: false },
  { date: "2026-12-24", name: "Christmas Eve", jurisdiction: "SA", substitute: false, partDay: { from: "19:00", to: "24:00" } },
  { date: "2026-12-25", name: "Christmas Day", jurisdiction: "SA", substitute: false },
  { date: "2026-12-26", name: "Proclamation Day", jurisdiction: "SA", substitute: false },
  { date: "2026-12-28", name: "Additional holiday for Proclamation Day", jurisdiction: "SA", substitute: true },
  { date: "2026-12-31", name: "New Year's Eve", jurisdiction: "SA", substitute: false, partDay: { from: "19:00", to: "24:00" } },

  // SA 2027
  { date: "2027-01-01", name: "New Year's Day", jurisdiction: "SA", substitute: false },
  { date: "2027-01-26", name: "Australia Day", jurisdiction: "SA", substitute: false },
  { date: "2027-03-08", name: "Adelaide Cup Day", jurisdiction: "SA", substitute: false },
  { date: "2027-03-26", name: "Good Friday", jurisdiction: "SA", substitute: false },
  { date: "2027-03-27", name: "Easter Saturday", jurisdiction: "SA", substitute: false },
  { date: "2027-03-28", name: "Easter Sunday", jurisdiction: "SA", substitute: false },
  { date: "2027-03-29", name: "Easter Monday", jurisdiction: "SA", substitute: false },
  { date: "2027-04-25", name: "Anzac Day", jurisdiction: "SA", substitute: false },
  { date: "2027-06-14", name: "King's Birthday", jurisdiction: "SA", substitute: false },
  { date: "2027-10-04", name: "Labour Day", jurisdiction: "SA", substitute: false },
  { date: "2027-12-24", name: "Christmas Eve", jurisdiction: "SA", substitute: false, partDay: { from: "19:00", to: "24:00" } },
  { date: "2027-12-25", name: "Christmas Day", jurisdiction: "SA", substitute: false },
  { date: "2027-12-26", name: "Proclamation Day", jurisdiction: "SA", substitute: false },
  { date: "2027-12-27", name: "Additional holiday for Christmas Day", jurisdiction: "SA", substitute: true },
  { date: "2027-12-28", name: "Additional holiday for Proclamation Day", jurisdiction: "SA", substitute: true },
  { date: "2027-12-31", name: "New Year's Eve", jurisdiction: "SA", substitute: false, partDay: { from: "19:00", to: "24:00" } },

  // TAS 2026
  { date: "2026-01-01", name: "New Year's Day", jurisdiction: "TAS", substitute: false },
  { date: "2026-01-26", name: "Australia Day", jurisdiction: "TAS", substitute: false },
  { date: "2026-02-09", name: "Royal Hobart Regatta", jurisdiction: "TAS", substitute: false, region: "hobart" },
  { date: "2026-03-09", name: "Eight Hours Day", jurisdiction: "TAS", substitute: false },
  { date: "2026-04-03", name: "Good Friday", jurisdiction: "TAS", substitute: false },
  { date: "2026-04-06", name: "Easter Monday", jurisdiction: "TAS", substitute: false },
  { date: "2026-04-07", name: "Easter Tuesday", jurisdiction: "TAS", substitute: false, region: "publicService" },
  { date: "2026-04-25", name: "Anzac Day", jurisdiction: "TAS", substitute: false },
  { date: "2026-06-08", name: "King's Birthday", jurisdiction: "TAS", substitute: false },
  { date: "2026-10-22", name: "Royal Hobart Show", jurisdiction: "TAS", substitute: false, region: "hobart" },
  { date: "2026-11-02", name: "Recreation Day", jurisdiction: "TAS", substitute: false, region: "nonRegattaAreas" },
  { date: "2026-12-25", name: "Christmas Day", jurisdiction: "TAS", substitute: false },
  { date: "2026-12-28", name: "Boxing Day", jurisdiction: "TAS", substitute: false },

  // TAS 2027
  { date: "2027-01-01", name: "New Year's Day", jurisdiction: "TAS", substitute: false },
  { date: "2027-01-26", name: "Australia Day", jurisdiction: "TAS", substitute: false },
  { date: "2027-02-08", name: "Royal Hobart Regatta", jurisdiction: "TAS", substitute: false, region: "hobart" },
  { date: "2027-03-08", name: "Eight Hours Day", jurisdiction: "TAS", substitute: false },
  { date: "2027-03-26", name: "Good Friday", jurisdiction: "TAS", substitute: false },
  { date: "2027-03-28", name: "Easter Sunday", jurisdiction: "TAS", substitute: false },
  { date: "2027-03-29", name: "Easter Monday", jurisdiction: "TAS", substitute: false },
  { date: "2027-03-30", name: "Easter Tuesday", jurisdiction: "TAS", substitute: false, region: "publicService" },
  { date: "2027-04-25", name: "Anzac Day", jurisdiction: "TAS", substitute: false },
  { date: "2027-06-14", name: "King's Birthday", jurisdiction: "TAS", substitute: false },
  { date: "2027-10-21", name: "Royal Hobart Show", jurisdiction: "TAS", substitute: false, region: "hobart" },
  { date: "2027-11-01", name: "Recreation Day", jurisdiction: "TAS", substitute: false, region: "nonRegattaAreas" },
  { date: "2027-12-25", name: "Christmas Day", jurisdiction: "TAS", substitute: false },
  { date: "2027-12-27", name: "Additional holiday for Christmas Day", jurisdiction: "TAS", substitute: true },
  { date: "2027-12-28", name: "Boxing Day", jurisdiction: "TAS", substitute: false },

  // VIC 2026
  { date: "2026-01-01", name: "New Year's Day", jurisdiction: "VIC", substitute: false },
  { date: "2026-01-26", name: "Australia Day", jurisdiction: "VIC", substitute: false },
  { date: "2026-03-09", name: "Labour Day", jurisdiction: "VIC", substitute: false },
  { date: "2026-04-03", name: "Good Friday", jurisdiction: "VIC", substitute: false },
  { date: "2026-04-04", name: "Saturday before Easter Sunday", jurisdiction: "VIC", substitute: false },
  { date: "2026-04-05", name: "Easter Sunday", jurisdiction: "VIC", substitute: false },
  { date: "2026-04-06", name: "Easter Monday", jurisdiction: "VIC", substitute: false },
  { date: "2026-04-25", name: "Anzac Day", jurisdiction: "VIC", substitute: false },
  { date: "2026-06-08", name: "King's Birthday", jurisdiction: "VIC", substitute: false },
  { date: "2026-09-25", name: "Friday before the AFL Grand Final", jurisdiction: "VIC", substitute: false },
  { date: "2026-11-03", name: "Melbourne Cup", jurisdiction: "VIC", substitute: false, region: "metro" },
  { date: "2026-12-25", name: "Christmas Day", jurisdiction: "VIC", substitute: false },
  { date: "2026-12-26", name: "Boxing Day", jurisdiction: "VIC", substitute: false },
  { date: "2026-12-28", name: "Additional holiday for Boxing Day", jurisdiction: "VIC", substitute: true },

  // VIC 2027 (Friday before AFL Grand Final is not yet proclaimed)
  { date: "2027-01-01", name: "New Year's Day", jurisdiction: "VIC", substitute: false },
  { date: "2027-01-26", name: "Australia Day", jurisdiction: "VIC", substitute: false },
  { date: "2027-03-08", name: "Labour Day", jurisdiction: "VIC", substitute: false },
  { date: "2027-03-26", name: "Good Friday", jurisdiction: "VIC", substitute: false },
  { date: "2027-03-27", name: "Saturday before Easter Sunday", jurisdiction: "VIC", substitute: false },
  { date: "2027-03-28", name: "Easter Sunday", jurisdiction: "VIC", substitute: false },
  { date: "2027-03-29", name: "Easter Monday", jurisdiction: "VIC", substitute: false },
  { date: "2027-04-25", name: "Anzac Day", jurisdiction: "VIC", substitute: false },
  { date: "2027-06-14", name: "King's Birthday", jurisdiction: "VIC", substitute: false },
  { date: "2027-11-02", name: "Melbourne Cup", jurisdiction: "VIC", substitute: false, region: "metro" },
  { date: "2027-12-25", name: "Christmas Day", jurisdiction: "VIC", substitute: false },
  { date: "2027-12-26", name: "Boxing Day", jurisdiction: "VIC", substitute: false },
  { date: "2027-12-27", name: "Additional holiday for Christmas Day", jurisdiction: "VIC", substitute: true },
  { date: "2027-12-28", name: "Additional holiday for Boxing Day", jurisdiction: "VIC", substitute: true },

  // WA 2026
  { date: "2026-01-01", name: "New Year's Day", jurisdiction: "WA", substitute: false },
  { date: "2026-01-26", name: "Australia Day", jurisdiction: "WA", substitute: false },
  { date: "2026-03-02", name: "Labour Day", jurisdiction: "WA", substitute: false },
  { date: "2026-04-03", name: "Good Friday", jurisdiction: "WA", substitute: false },
  { date: "2026-04-05", name: "Easter Sunday", jurisdiction: "WA", substitute: false },
  { date: "2026-04-06", name: "Easter Monday", jurisdiction: "WA", substitute: false },
  { date: "2026-04-25", name: "Anzac Day", jurisdiction: "WA", substitute: false },
  { date: "2026-04-27", name: "Additional holiday for Anzac Day", jurisdiction: "WA", substitute: true },
  { date: "2026-06-01", name: "Western Australia Day", jurisdiction: "WA", substitute: false },
  { date: "2026-09-28", name: "King's Birthday", jurisdiction: "WA", substitute: false, region: "metroPerth" },
  { date: "2026-12-25", name: "Christmas Day", jurisdiction: "WA", substitute: false },
  { date: "2026-12-26", name: "Boxing Day", jurisdiction: "WA", substitute: false },
  { date: "2026-12-28", name: "Additional holiday for Boxing Day", jurisdiction: "WA", substitute: true },

  // WA 2027
  { date: "2027-01-01", name: "New Year's Day", jurisdiction: "WA", substitute: false },
  { date: "2027-01-26", name: "Australia Day", jurisdiction: "WA", substitute: false },
  { date: "2027-03-01", name: "Labour Day", jurisdiction: "WA", substitute: false },
  { date: "2027-03-26", name: "Good Friday", jurisdiction: "WA", substitute: false },
  { date: "2027-03-28", name: "Easter Sunday", jurisdiction: "WA", substitute: false },
  { date: "2027-03-29", name: "Easter Monday", jurisdiction: "WA", substitute: false },
  { date: "2027-04-25", name: "Anzac Day", jurisdiction: "WA", substitute: false },
  { date: "2027-04-26", name: "Additional holiday for Anzac Day", jurisdiction: "WA", substitute: true },
  { date: "2027-06-07", name: "Western Australia Day", jurisdiction: "WA", substitute: false },
  { date: "2027-09-27", name: "King's Birthday", jurisdiction: "WA", substitute: false, region: "metroPerth" },
  { date: "2027-12-25", name: "Christmas Day", jurisdiction: "WA", substitute: false },
  { date: "2027-12-26", name: "Boxing Day", jurisdiction: "WA", substitute: false },
  { date: "2027-12-27", name: "Additional holiday for Christmas Day", jurisdiction: "WA", substitute: true },
  { date: "2027-12-28", name: "Additional holiday for Boxing Day", jurisdiction: "WA", substitute: true },
];

// Returns holidays in a jurisdiction for a calendar year. Regional holidays are
// filtered by `includeRegions` when given: pass an empty set to drop them all.
export function publicHolidaysFor(
  jurisdiction: Jurisdiction,
  year: number,
  includeRegions: ReadonlySet<string> | null = null,
): PublicHoliday[] {
  const prefix = `${year}-`;
  const matches: PublicHoliday[] = [];
  for (const holiday of PUBLIC_HOLIDAYS) {
    if (holiday.jurisdiction !== jurisdiction) continue;
    if (!holiday.date.startsWith(prefix)) continue;
    if (holiday.region != null && includeRegions != null && !includeRegions.has(holiday.region)) continue;
    matches.push(holiday);
  }
  return matches;
}

// Public holidays that apply at a store on a specific date. Part day holidays only
// count during their window, which the caller still has to apply to the shift.
export function holidaysOn(
  date: CalendarDate,
  jurisdiction: Jurisdiction,
  includeRegions: ReadonlySet<string> | null = null,
): PublicHoliday[] {
  const matches: PublicHoliday[] = [];
  for (const holiday of PUBLIC_HOLIDAYS) {
    if (holiday.jurisdiction !== jurisdiction) continue;
    if (holiday.date !== date) continue;
    if (holiday.region != null && includeRegions != null && !includeRegions.has(holiday.region)) continue;
    matches.push(holiday);
  }
  return matches;
}

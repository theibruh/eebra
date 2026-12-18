// The wage settings on a store: which award it pays under, which state's public
// holidays apply, which regional holidays apply inside that state, the Retail
// span exceptions, and whether the store is in Broken Hill. Pure, used by the
// stores route to check a create or edit, and by the browser for pick lists.

import type { AwardCode } from "./awards/award-types.ts";
import { JURISDICTIONS, type Jurisdiction } from "./awards/public-holidays.ts";

export const AWARD_CODES = ["MA000004", "MA000003", "MA000119", "MA000009"] as const satisfies readonly AwardCode[];

// Awards where a part timer's hours past their agreed hours are overtime unless agreed in
// writing (Retail 10.6, Fast Food 10.5), so their standing shifts are their agreed hours.
// Restaurant and Hospitality part timers may be rostered past their guaranteed hours at
// ordinary rates. Kept as a list so pages need not load the award data; a test checks it
// against the data.
export const PART_TIME_AGREED_HOURS_AWARDS = ["MA000004", "MA000003"] as const satisfies readonly AwardCode[];

export function partTimeAgreedHoursMatter(awardCode: AwardCode | null | undefined): boolean {
  return (PART_TIME_AGREED_HOURS_AWARDS as readonly string[]).includes(awardCode ?? "");
}

export const AWARD_LABELS: Record<AwardCode, string> = {
  MA000004: "General Retail Industry Award",
  MA000003: "Fast Food Industry Award",
  MA000119: "Restaurant Industry Award",
  MA000009: "Hospitality Industry (General) Award",
};

// Retail clause 15.2(a) and (b). Late trading (15.2(c)) is not picked here,
// it is read from the store's opening hours when a roster is costed.
export const SPAN_EXCEPTION_CHOICES = ["newsagency", "videoShop"] as const;
export type StoreSpanException = (typeof SPAN_EXCEPTION_CHOICES)[number];

export const SPAN_EXCEPTION_LABELS: Record<StoreSpanException, string> = {
  newsagency: "Newsagency, ordinary hours from 5:00am",
  videoShop: "Video shop, ordinary hours until midnight",
};

// Hospitality 26.6(d)(e): catering companies and motels have set laundry
// amounts. Any other Hospitality business agrees an amount Eebra cannot know.
export const HOSPITALITY_BUSINESS_CHOICES = ["catering", "motel", "other"] as const;
export type HospitalityBusiness = (typeof HOSPITALITY_BUSINESS_CHOICES)[number];

export const HOSPITALITY_BUSINESS_LABELS: Record<HospitalityBusiness, string> = {
  catering: "Catering company",
  motel: "Motel",
  other: "Hotel, pub, bar or other",
};

// What the wage engine reads for the person's laundry amounts
export function laundryArrangementFor(business: HospitalityBusiness | null): "catering" | "motel" | null {
  return business === "catering" || business === "motel" ? business : null;
}

export interface HolidayRegionChoice {
  id: string;
  label: string;
  // Region tags from the public holiday list that apply to a store with this choice
  includeRegions: readonly string[];
}

// Only these four states have holidays that apply in part of the state. The
// first choice in each list is the capital city one, offered as the default.
// Tasmanian Easter Tuesday ("publicService") is never included, it is for
// the state public service only.
export const HOLIDAY_REGION_CHOICES = {
  QLD: [
    { id: "brisbane", label: "Brisbane area (Ekka show day is a holiday)", includeRegions: ["brisbane"] },
    { id: "restOfQld", label: "Rest of Queensland (local show days not included)", includeRegions: [] },
  ],
  TAS: [
    { id: "hobart", label: "Hobart and the south (Regatta and Hobart Show)", includeRegions: ["hobart"] },
    { id: "restOfTas", label: "Rest of Tasmania (Recreation Day)", includeRegions: ["nonRegattaAreas"] },
  ],
  VIC: [
    { id: "melbourneCup", label: "Melbourne Cup Day is a holiday here", includeRegions: ["metro"] },
    { id: "localCupHoliday", label: "A local council holiday replaces Cup Day (not included)", includeRegions: [] },
  ],
  WA: [
    { id: "perth", label: "Perth (King's Birthday on the state date)", includeRegions: ["metroPerth"] },
    { id: "regionalWa", label: "Regional area with its own King's Birthday date (not included)", includeRegions: [] },
  ],
} as const satisfies Partial<Record<Jurisdiction, readonly HolidayRegionChoice[]>>;

type RegionChoiceMap = typeof HOLIDAY_REGION_CHOICES;
export type HolidayRegionId = RegionChoiceMap[keyof RegionChoiceMap][number]["id"];

const ALL_REGION_IDS: ReadonlySet<string> = new Set(
  Object.values(HOLIDAY_REGION_CHOICES).flatMap((choices) => choices.map((choice) => choice.id)),
);

export function holidayRegionChoices(jurisdiction: Jurisdiction): readonly HolidayRegionChoice[] {
  return (HOLIDAY_REGION_CHOICES as Partial<Record<Jurisdiction, readonly HolidayRegionChoice[]>>)[jurisdiction] ?? [];
}

// The capital city choice, or null for a state with no regional holidays
export function defaultHolidayRegion(jurisdiction: Jurisdiction): HolidayRegionId | null {
  const first = holidayRegionChoices(jurisdiction)[0];
  return first ? (first.id as HolidayRegionId) : null;
}

// The region tags to hand the wage engine. Always a set, never null, because
// the engine reads null as "every region", which would wrongly add the
// Tasmanian public service holiday and both sides of every regional split.
export function includeRegionsFor(jurisdiction: Jurisdiction, region: HolidayRegionId | null): ReadonlySet<string> {
  const match = holidayRegionChoices(jurisdiction).find((choice) => choice.id === region);
  return new Set(match ? match.includeRegions : []);
}

export interface StoreWageSettings {
  awardCode: AwardCode | null;
  jurisdiction: Jurisdiction | null;
  holidayRegion: HolidayRegionId | null;
  spanException: StoreSpanException | null;
  inBrokenHill: boolean;
  // Hospitality only, required there
  hospitalityBusiness: HospitalityBusiness | null;
}

// What a create or edit sends. A missing key means unchanged.
export interface StoreWageSettingsPatch {
  awardCode?: AwardCode;
  jurisdiction?: Jurisdiction;
  holidayRegion?: HolidayRegionId | null;
  spanException?: StoreSpanException | null;
  inBrokenHill?: boolean;
  hospitalityBusiness?: HospitalityBusiness | null;
}

export const NO_WAGE_SETTINGS: StoreWageSettings = {
  awardCode: null,
  jurisdiction: null,
  holidayRegion: null,
  spanException: null,
  inBrokenHill: false,
  hospitalityBusiness: null,
};

// Stores made before wage settings existed have none of the fields, which read as not set
export function storeWageSettingsOf(record: {
  awardCode?: AwardCode | null;
  jurisdiction?: Jurisdiction | null;
  holidayRegion?: HolidayRegionId | null;
  spanException?: StoreSpanException | null;
  inBrokenHill?: boolean;
  hospitalityBusiness?: HospitalityBusiness | null;
}): StoreWageSettings {
  return {
    awardCode: record.awardCode ?? null,
    jurisdiction: record.jurisdiction ?? null,
    holidayRegion: record.holidayRegion ?? null,
    spanException: record.spanException ?? null,
    inBrokenHill: record.inBrokenHill ?? false,
    hospitalityBusiness: record.hospitalityBusiness ?? null,
  };
}

type PatchReading = { ok: true; patch: StoreWageSettingsPatch } | { ok: false; message: string };

// Checks the shape of each wage field in a request body. How the fields fit
// together is checked by mergeStoreWageSettings once the saved store is known.
export function readStoreWageSettingsPatch(body: Record<string, unknown>): PatchReading {
  const patch: StoreWageSettingsPatch = {};

  if ("awardCode" in body) {
    const raw = body.awardCode;
    if (typeof raw !== "string" || !(AWARD_CODES as readonly string[]).includes(raw)) {
      return {
        ok: false,
        message: "Award must be MA000004 (General Retail), MA000003 (Fast Food), MA000119 (Restaurant) or MA000009 (Hospitality)",
      };
    }
    patch.awardCode = raw as AwardCode;
  }

  if ("jurisdiction" in body) {
    const raw = body.jurisdiction;
    if (typeof raw !== "string" || !(JURISDICTIONS as readonly string[]).includes(raw)) {
      return { ok: false, message: `State must be one of ${JURISDICTIONS.join(", ")}` };
    }
    patch.jurisdiction = raw as Jurisdiction;
  }

  if ("holidayRegion" in body) {
    const raw = body.holidayRegion;
    if (raw !== null && (typeof raw !== "string" || !ALL_REGION_IDS.has(raw))) {
      return { ok: false, message: "Holiday region is not one Eebra knows" };
    }
    patch.holidayRegion = raw as HolidayRegionId | null;
  }

  if ("spanException" in body) {
    const raw = body.spanException;
    if (raw !== null && (typeof raw !== "string" || !(SPAN_EXCEPTION_CHOICES as readonly string[]).includes(raw))) {
      return { ok: false, message: "Store type must be newsagency, videoShop or null" };
    }
    patch.spanException = raw as StoreSpanException | null;
  }

  if ("inBrokenHill" in body) {
    if (typeof body.inBrokenHill !== "boolean") {
      return { ok: false, message: "Broken Hill must be true or false" };
    }
    patch.inBrokenHill = body.inBrokenHill;
  }

  if ("hospitalityBusiness" in body) {
    const raw = body.hospitalityBusiness;
    if (raw !== null && (typeof raw !== "string" || !(HOSPITALITY_BUSINESS_CHOICES as readonly string[]).includes(raw))) {
      return { ok: false, message: "Business type must be catering, motel, other or null" };
    }
    patch.hospitalityBusiness = raw as HospitalityBusiness | null;
  }

  return { ok: true, patch };
}

export function hasWageSettings(patch: StoreWageSettingsPatch): boolean {
  return Object.keys(patch).length > 0;
}

type MergeOutcome = { ok: true; settings: StoreWageSettings } | { ok: false; message: string };

// Puts a create or edit on top of the saved settings and checks the result.
// A field that depends on another is cleared when the other changes and the
// request does not send it again: the span exception when the award stops
// being Retail, Broken Hill when the state stops being NSW, and the region
// when the state changes to one without regional holidays. A state with
// regional holidays needs its region sent with it. A Hospitality store needs
// its business type (catering, motel or other); it clears under other awards.
export function mergeStoreWageSettings(
  saved: StoreWageSettings,
  patch: StoreWageSettingsPatch,
  mode: "create" | "update",
): MergeOutcome {
  const awardCode = patch.awardCode ?? saved.awardCode;
  const jurisdiction = patch.jurisdiction ?? saved.jurisdiction;

  if (mode === "create" && awardCode === null) {
    return { ok: false, message: "Award is required" };
  }
  if (mode === "create" && jurisdiction === null) {
    return { ok: false, message: "State is required" };
  }

  const stateChanged = mode === "create" || (patch.jurisdiction !== undefined && patch.jurisdiction !== saved.jurisdiction);
  let holidayRegion: HolidayRegionId | null;
  if (patch.holidayRegion !== undefined) {
    holidayRegion = patch.holidayRegion;
  } else if (stateChanged) {
    holidayRegion = null;
  } else {
    holidayRegion = saved.holidayRegion;
  }
  if (jurisdiction === null) {
    if (holidayRegion !== null) return { ok: false, message: "Pick the store's state before its holiday region" };
  } else {
    const choices = holidayRegionChoices(jurisdiction);
    if (choices.length === 0 && holidayRegion !== null) {
      return { ok: false, message: `${jurisdiction} has no regional holidays to pick from` };
    }
    if (choices.length > 0 && !choices.some((choice) => choice.id === holidayRegion)) {
      return { ok: false, message: `Pick which part of ${jurisdiction} the store is in, for its regional holidays` };
    }
  }

  let spanException: StoreSpanException | null;
  if (patch.spanException !== undefined) {
    spanException = patch.spanException;
    if (spanException !== null && awardCode !== "MA000004") {
      return { ok: false, message: "Newsagency and video shop hours only apply under the General Retail award" };
    }
  } else {
    spanException = awardCode === "MA000004" ? saved.spanException : null;
  }

  let inBrokenHill: boolean;
  if (patch.inBrokenHill !== undefined) {
    inBrokenHill = patch.inBrokenHill;
    if (inBrokenHill && jurisdiction !== "NSW") {
      return { ok: false, message: "Broken Hill is in NSW, so set the state to NSW first" };
    }
  } else {
    inBrokenHill = jurisdiction === "NSW" ? saved.inBrokenHill : false;
  }

  let hospitalityBusiness: HospitalityBusiness | null;
  if (patch.hospitalityBusiness !== undefined) {
    hospitalityBusiness = patch.hospitalityBusiness;
    if (hospitalityBusiness !== null && awardCode !== "MA000009") {
      return { ok: false, message: "The business type only applies under the Hospitality award" };
    }
  } else {
    hospitalityBusiness = awardCode === "MA000009" ? saved.hospitalityBusiness : null;
  }
  if (awardCode === "MA000009" && hospitalityBusiness === null) {
    return { ok: false, message: "Pick what kind of hospitality business this is (catering company, motel, or other)" };
  }

  return {
    ok: true,
    settings: { awardCode, jurisdiction, holidayRegion, spanException, inBrokenHill, hospitalityBusiness },
  };
}

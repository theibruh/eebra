import { KIOSK_SETTING_KEYS, KIOSK_SETTING_LIMITS, kioskSettingsOf } from "./clock-times.ts";
import { WEEKDAY_NAMES } from "./roster-week.ts";
import { formatClockTime } from "./shift-math.ts";
import { POLICY_KEYS, POLICY_LABELS, storePoliciesOf } from "./store-policies.ts";
import { wageTargetWords } from "./wage-target.ts";
import { HOSPITALITY_BUSINESS_LABELS, SPAN_EXCEPTION_LABELS, holidayRegionChoices } from "./store-wage-settings.ts";
import { WEEKDAY_KEYS, type StoreRecord } from "./types.ts";

export interface SettingWords {
  label: string;
  value: string;
}

type SavedSettings = Pick<
  StoreRecord,
  "weekStartDay" | "openingHours" | "awardCode" | "jurisdiction" | "holidayRegion" | "spanException" | "inBrokenHill" | "hospitalityBusiness" | "policies" | "kioskSettings" | "areas" | "wageTarget"
>;

// A store's settings in words, one line each, for the owner's records download. The award and the state have their own
// lines there. Settings that only belong to some stores (a part of the state, Broken Hill) are left out for the others.
export function storeSettingWords(store: SavedSettings): SettingWords[] {
  const lines: SettingWords[] = [{ label: "Roster week starts on", value: WEEKDAY_NAMES[(store.weekStartDay ?? 1) - 1] ?? WEEKDAY_NAMES[0]! }];
  const region = store.jurisdiction ? holidayRegionChoices(store.jurisdiction).find((choice) => choice.id === store.holidayRegion) : undefined;
  if (region) lines.push({ label: "Public holidays", value: region.label });
  if (store.jurisdiction === "NSW" && store.inBrokenHill) lines.push({ label: "Broken Hill", value: "Yes, the Broken Hill allowance is paid" });
  if (store.awardCode === "MA000004" && store.spanException) lines.push({ label: "Ordinary hours", value: SPAN_EXCEPTION_LABELS[store.spanException] });
  if (store.awardCode === "MA000009" && store.hospitalityBusiness) lines.push({ label: "Kind of business", value: HOSPITALITY_BUSINESS_LABELS[store.hospitalityBusiness] });
  const hours = store.openingHours;
  lines.push({
    label: "Opening hours",
    value: hours
      ? WEEKDAY_KEYS.map((key) => {
          const day = hours[key];
          const name = WEEKDAY_NAMES[Number(key) - 1]!.slice(0, 3);
          return day ? `${name} ${formatClockTime(day.open)} to ${day.close === "24:00" ? "midnight" : formatClockTime(day.close)}, at least ${day.minStaff} on` : `${name} closed`;
        }).join("; ")
      : "Not set",
  });
  if (store.areas && store.areas.length > 0) lines.push({ label: "Areas", value: store.areas.map((area) => area.name).join(", ") });
  if (store.wageTarget) lines.push({ label: "Weekly wage target", value: wageTargetWords(store.wageTarget) });
  const policies = storePoliciesOf(store);
  for (const key of POLICY_KEYS) lines.push({ label: POLICY_LABELS[key], value: `${policies[key]} ${policies[key] === 1 ? "day" : "days"}` });
  const kiosk = kioskSettingsOf(store);
  for (const key of KIOSK_SETTING_KEYS) lines.push({ label: `Kiosk: ${KIOSK_SETTING_LIMITS[key].label.toLowerCase()}`, value: `${kiosk[key]} minutes` });
  return lines;
}

import type { AwardCode } from "@eebra/core/awards/award-types";
import { JURISDICTIONS, type Jurisdiction } from "@eebra/core/awards/public-holidays";
import {
  AWARD_CODES,
  AWARD_LABELS,
  HOSPITALITY_BUSINESS_CHOICES,
  HOSPITALITY_BUSINESS_LABELS,
  SPAN_EXCEPTION_CHOICES,
  SPAN_EXCEPTION_LABELS,
  defaultHolidayRegion,
  holidayRegionChoices,
  type HolidayRegionId,
  type HospitalityBusiness,
  type StoreSpanException,
  type StoreWageSettings,
  type StoreWageSettingsPatch,
} from "@eebra/core/store-wage-settings";
import "./opening-hours-fields.css";

export const STATE_NAMES: Record<Jurisdiction, string> = {
  ACT: "Australian Capital Territory",
  NSW: "New South Wales",
  NT: "Northern Territory",
  QLD: "Queensland",
  SA: "South Australia",
  TAS: "Tasmania",
  VIC: "Victoria",
  WA: "Western Australia",
};

const SHORT_AWARD_NAMES: Record<AwardCode, string> = {
  MA000004: "General Retail",
  MA000003: "Fast Food",
  MA000119: "Restaurant",
  MA000009: "Hospitality",
};

// What the form holds. An empty string means nothing picked yet.
export interface WageDraft {
  awardCode: AwardCode | "";
  jurisdiction: Jurisdiction | "";
  holidayRegion: HolidayRegionId | "";
  spanException: StoreSpanException | "";
  inBrokenHill: boolean;
  // Hospitality only: catering company, motel or other
  hospitalityBusiness: HospitalityBusiness | "";
  // The award the store had when the form opened, to warn before it changes
  savedAwardCode: AwardCode | null;
}

export function wageDraftFromSaved(saved: StoreWageSettings | null): WageDraft {
  return {
    awardCode: saved?.awardCode ?? "",
    jurisdiction: saved?.jurisdiction ?? "",
    holidayRegion: saved?.holidayRegion ?? "",
    spanException: saved?.spanException ?? "",
    inBrokenHill: saved?.inBrokenHill ?? false,
    hospitalityBusiness: saved?.hospitalityBusiness ?? "",
    savedAwardCode: saved?.awardCode ?? null,
  };
}

// One line for the stores table, like "Fast Food, NSW"
export function describeWageSettings(settings: StoreWageSettings): string | null {
  if (settings.awardCode === null || settings.jurisdiction === null) return null;
  return `${SHORT_AWARD_NAMES[settings.awardCode]}, ${settings.jurisdiction}`;
}

// A new store needs an award and state. An older store without them can be saved
// without picking them, so renaming it never forces a decision.
export function findWageProblem(draft: WageDraft, adding: boolean): string | null {
  const untouched = draft.awardCode === "" && draft.jurisdiction === "";
  if (untouched && !adding) return null;
  if (draft.awardCode === "") return "Pick the award this store pays under.";
  if (draft.jurisdiction === "") return "Pick the state the store is in.";
  if (holidayRegionChoices(draft.jurisdiction).length > 0 && draft.holidayRegion === "") {
    return "Pick which part of the state the store is in, for its regional holidays.";
  }
  if (draft.awardCode === "MA000009" && draft.hospitalityBusiness === "") {
    return "Pick what kind of hospitality business this is.";
  }
  return null;
}

// The fields to send, or null to leave an older store's wage settings alone
export function wagePayload(draft: WageDraft): StoreWageSettingsPatch | null {
  if (draft.awardCode === "" || draft.jurisdiction === "") return null;
  const hasRegions = holidayRegionChoices(draft.jurisdiction).length > 0;
  return {
    awardCode: draft.awardCode,
    jurisdiction: draft.jurisdiction,
    holidayRegion: hasRegions && draft.holidayRegion !== "" ? draft.holidayRegion : null,
    spanException: draft.awardCode === "MA000004" && draft.spanException !== "" ? draft.spanException : null,
    inBrokenHill: draft.jurisdiction === "NSW" && draft.inBrokenHill,
    hospitalityBusiness:
      draft.awardCode === "MA000009" && draft.hospitalityBusiness !== "" ? draft.hospitalityBusiness : null,
  };
}

interface StoreWageFieldsProps {
  draft: WageDraft;
  disabled: boolean;
  onChange: (next: WageDraft) => void;
}

export function StoreWageFields({ draft, disabled, onChange }: StoreWageFieldsProps) {
  const regionChoices = draft.jurisdiction === "" ? [] : holidayRegionChoices(draft.jurisdiction);
  const awardChanging = draft.savedAwardCode !== null && draft.awardCode !== draft.savedAwardCode;

  function pickState(value: string) {
    const jurisdiction = value as Jurisdiction | "";
    const region = jurisdiction === "" ? null : defaultHolidayRegion(jurisdiction);
    onChange({
      ...draft,
      jurisdiction,
      holidayRegion: region ?? "",
      inBrokenHill: jurisdiction === "NSW" ? draft.inBrokenHill : false,
    });
  }

  return (
    <section className="hoursSection" aria-labelledby="storeWageHeading">
      <div>
        <h3 id="storeWageHeading" className="hoursHeading">
          Award and state
        </h3>
        <p className="hoursIntro">Eebra uses these to estimate wages, penalty rates and public holidays.</p>
      </div>

      <div>
        <label className="fieldLabel" htmlFor="storeAwardInput">
          Award
        </label>
        <select
          id="storeAwardInput"
          className="textField storePickerSelect"
          value={draft.awardCode}
          disabled={disabled}
          onChange={(event) => {
            const awardCode = event.target.value as AwardCode | "";
            onChange({
              ...draft,
              awardCode,
              spanException: awardCode === "MA000004" ? draft.spanException : "",
              hospitalityBusiness: awardCode === "MA000009" ? draft.hospitalityBusiness : "",
            });
          }}
        >
          <option value="">Pick an award</option>
          {AWARD_CODES.map((code) => (
            <option key={code} value={code}>
              {AWARD_LABELS[code]}
            </option>
          ))}
        </select>
        {awardChanging ? (
          <p className="fieldHint">
            Changing the award means every person at this store needs a new classification level, picked from the
            new award.
          </p>
        ) : (
          <ul className="fieldHint awardHints">
            <li>Most shops use General Retail. Takeaway and quick service food use Fast Food.</li>
            <li>Counter café: mostly eat in is Restaurant, mostly takeaway is Fast Food.</li>
            <li>
              A café or restaurant inside a hotel, pub or club usually falls under that venue's award, even if you
              lease the space.
            </li>
            <li>A café inside a service station, theme park or bookshop may be under an award Eebra doesn't support yet.</li>
          </ul>
        )}
      </div>

      {draft.awardCode === "MA000009" && (
        <div>
          <label className="fieldLabel" htmlFor="storeBusinessInput">
            Kind of business
          </label>
          <select
            id="storeBusinessInput"
            className="textField storePickerSelect"
            value={draft.hospitalityBusiness}
            disabled={disabled}
            onChange={(event) =>
              onChange({ ...draft, hospitalityBusiness: event.target.value as HospitalityBusiness | "" })
            }
          >
            <option value="">Pick one</option>
            {HOSPITALITY_BUSINESS_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {HOSPITALITY_BUSINESS_LABELS[choice]}
              </option>
            ))}
          </select>
          <p className="fieldHint">Catering companies and motels have set laundry amounts under the award.</p>
        </div>
      )}

      {draft.awardCode === "MA000004" && (
        <div>
          <label className="fieldLabel" htmlFor="storeSpanInput">
            Store type
          </label>
          <select
            id="storeSpanInput"
            className="textField storePickerSelect"
            value={draft.spanException}
            disabled={disabled}
            onChange={(event) => onChange({ ...draft, spanException: event.target.value as StoreSpanException | "" })}
          >
            <option value="">A regular shop</option>
            {SPAN_EXCEPTION_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {SPAN_EXCEPTION_LABELS[choice]}
              </option>
            ))}
          </select>
          <p className="fieldHint">Newsagencies and video shops have longer ordinary hours under the award.</p>
        </div>
      )}

      <div>
        <label className="fieldLabel" htmlFor="storeStateInput">
          State
        </label>
        <select
          id="storeStateInput"
          className="textField storePickerSelect"
          value={draft.jurisdiction}
          disabled={disabled}
          onChange={(event) => pickState(event.target.value)}
        >
          <option value="">Pick a state</option>
          {JURISDICTIONS.map((code) => (
            <option key={code} value={code}>
              {STATE_NAMES[code]}
            </option>
          ))}
        </select>
      </div>

      {regionChoices.length > 0 && (
        <div>
          <label className="fieldLabel" htmlFor="storeRegionInput">
            Regional public holidays
          </label>
          <select
            id="storeRegionInput"
            className="textField storePickerSelect"
            value={draft.holidayRegion}
            disabled={disabled}
            onChange={(event) => onChange({ ...draft, holidayRegion: event.target.value as HolidayRegionId | "" })}
          >
            {regionChoices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {draft.jurisdiction === "NSW" && (
        <label className="hoursCheckRow">
          <input
            type="checkbox"
            className="hoursCheck"
            checked={draft.inBrokenHill}
            disabled={disabled}
            onChange={() => onChange({ ...draft, inBrokenHill: !draft.inBrokenHill })}
          />
          The store is in Broken Hill (adds the Broken Hill allowance)
        </label>
      )}
    </section>
  );
}

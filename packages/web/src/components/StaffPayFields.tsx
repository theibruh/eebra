import { Link } from "react-router-dom";
import type { AwardCode } from "@eebra/core/awards/award-types";
import { AWARDS } from "@eebra/core/awards/base-rate";
import type { EmploymentType } from "@eebra/core/types";
import {
  MAX_ROSTER_CYCLE_WEEKS,
  MIN_ROSTER_CYCLE_WEEKS,
  classificationLevels,
  isAdultApprentice,
  type StaffClassification,
  type StaffWageExtras,
} from "@eebra/core/staff-wage-settings";
import "./opening-hours-fields.css";

const WEEKDAY_NAMES = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const CYCLE_CHOICES = Array.from(
  { length: MAX_ROSTER_CYCLE_WEEKS - MIN_ROSTER_CYCLE_WEEKS + 1 },
  (_unused, index) => MIN_ROSTER_CYCLE_WEEKS + index,
);

// What the form holds. Empty strings mean not set.
export interface PayDraft {
  levelId: string;
  startDate: string;
  isShiftworker: boolean;
  isBakingProduction: boolean;
  isFullTimeSchoolStudent: boolean;
  hasRestAgreement: boolean;
  hasFirstAid: boolean;
  hasLiquorLicence: boolean;
  launders: boolean;
  isApprentice: boolean;
  apprenticeSchemeId: string;
  apprenticeStartDate: string;
  apprenticeKeepsPriorRate: boolean;
  cycleWeeks: string;
  cycleFirstWeek: string;
}

// What the page already has saved for a person, or the blank start for someone new
export interface SavedPay extends StaffWageExtras {
  classification: StaffClassification | null;
  startDate: string | null;
}

export function payDraftFromSaved(saved: SavedPay | null): PayDraft {
  return {
    levelId: saved?.classification?.levelId ?? "",
    startDate: saved?.startDate ?? "",
    isShiftworker: saved?.isShiftworker ?? false,
    isBakingProduction: saved?.isBakingProduction ?? false,
    isFullTimeSchoolStudent: saved?.isFullTimeSchoolStudent ?? false,
    hasRestAgreement: saved?.hasRestAgreement ?? false,
    hasFirstAid: saved?.personAllowances.hasFirstAid ?? false,
    hasLiquorLicence: saved?.personAllowances.hasLiquorLicence ?? false,
    launders: saved?.personAllowances.launders ?? false,
    isApprentice: (saved?.apprentice ?? null) !== null,
    apprenticeSchemeId: saved?.apprentice?.schemeId ?? "",
    apprenticeStartDate: saved?.apprentice?.startDate ?? "",
    apprenticeKeepsPriorRate: saved?.apprentice?.keepsPriorRate ?? false,
    cycleWeeks: saved?.rosterCycle ? String(saved.rosterCycle.weeks) : "",
    cycleFirstWeek: saved?.rosterCycle?.firstWeekStart ?? "",
  };
}

function awardOf(code: AwardCode | null) {
  return code === null ? null : (AWARDS.find((award) => award.code === code) ?? null);
}

// Which settings mean anything under the store's award and for this person
function visibility(awardCode: AwardCode | null, employmentType: EmploymentType | "") {
  const award = awardOf(awardCode);
  return {
    shiftwork: award?.shiftwork != null,
    schoolStudent: award?.minimumEngagement.schoolStudent != null && employmentType === "casual",
    restAgreement: award?.restBetweenShifts?.agreedMinHours != null,
    retailAllowances: awardCode === "MA000004",
    apprentice: award?.apprentices != null,
    // Retail part timers have no averaging (their hours are agreed per day)
    rosterCycle: award !== null && !(awardCode === "MA000004" && employmentType === "partTime"),
  };
}

function isoWeekday(date: string): number {
  const jsDay = new Date(`${date}T00:00:00Z`).getUTCDay();
  return jsDay === 0 ? 7 : jsDay;
}

export function findPayProblem(draft: PayDraft, awardCode: AwardCode | null, weekStartDay: number): string | null {
  const shown = visibility(awardCode, "casual");
  if (shown.apprentice && draft.isApprentice) {
    if (draft.apprenticeSchemeId === "") return "Pick the apprenticeship type.";
    if (draft.apprenticeStartDate === "") return "Add the date the apprenticeship started.";
  }
  if (draft.cycleWeeks !== "") {
    if (draft.cycleFirstWeek === "") return "Add the first week of the roster cycle.";
    if (isoWeekday(draft.cycleFirstWeek) !== weekStartDay) {
      return `The roster cycle's first week must start on a ${WEEKDAY_NAMES[weekStartDay]}, like the store's weeks.`;
    }
  }
  return null;
}

// The pay fields to send: only the ones that differ from what is saved, so a
// setting left over from an earlier award never blocks an unrelated save
export function payChanges(
  draft: PayDraft,
  saved: SavedPay | null,
  awardCode: AwardCode | null,
  employmentType: EmploymentType | "",
): Record<string, unknown> {
  const shown = visibility(awardCode, employmentType);
  const base = payDraftFromSaved(saved);
  const pick = <K extends keyof PayDraft>(key: K, visible: boolean): PayDraft[K] => (visible ? draft[key] : base[key]);

  const isShiftworker = pick("isShiftworker", shown.shiftwork);
  const wanted = {
    classification:
      awardCode !== null && draft.levelId !== "" ? { awardCode, levelId: draft.levelId } : null,
    startDate: draft.startDate === "" ? null : draft.startDate,
    isShiftworker,
    isBakingProduction: isShiftworker && pick("isBakingProduction", shown.shiftwork),
    isFullTimeSchoolStudent: employmentType === "casual" && pick("isFullTimeSchoolStudent", shown.schoolStudent),
    hasRestAgreement: pick("hasRestAgreement", shown.restAgreement),
    personAllowances: {
      hasFirstAid: pick("hasFirstAid", shown.retailAllowances),
      hasLiquorLicence: pick("hasLiquorLicence", shown.retailAllowances),
      launders: draft.launders,
    },
    apprentice: !shown.apprentice
      ? (saved?.apprentice ?? null)
      : draft.isApprentice
        ? {
            schemeId: draft.apprenticeSchemeId,
            startDate: draft.apprenticeStartDate,
            keepsPriorRate: draft.apprenticeKeepsPriorRate,
          }
        : null,
    rosterCycle: !shown.rosterCycle
      ? (saved?.rosterCycle ?? null)
      : draft.cycleWeeks === ""
        ? null
        : { weeks: Number(draft.cycleWeeks), firstWeekStart: draft.cycleFirstWeek },
  };

  const before = {
    classification: saved?.classification ?? null,
    startDate: saved?.startDate ?? null,
    isShiftworker: saved?.isShiftworker ?? false,
    isBakingProduction: saved?.isBakingProduction ?? false,
    isFullTimeSchoolStudent: saved?.isFullTimeSchoolStudent ?? false,
    hasRestAgreement: saved?.hasRestAgreement ?? false,
    personAllowances: saved?.personAllowances ?? { hasFirstAid: false, hasLiquorLicence: false, launders: false },
    apprentice: saved?.apprentice ?? null,
    rosterCycle: saved?.rosterCycle ?? null,
  };

  const changes: Record<string, unknown> = {};
  for (const key of Object.keys(wanted) as (keyof typeof wanted)[]) {
    if (JSON.stringify(wanted[key]) !== JSON.stringify(before[key])) changes[key] = wanted[key];
  }
  return changes;
}

interface CheckProps {
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
  label: string;
  hint?: string;
}

function Check({ checked, disabled, onToggle, label, hint }: CheckProps) {
  return (
    <div>
      <label className="hoursCheckRow">
        <input type="checkbox" className="hoursCheck" checked={checked} disabled={disabled} onChange={onToggle} />
        {label}
      </label>
      {hint && <p className="fieldHint staffCheckHint">{hint}</p>}
    </div>
  );
}

interface StaffPayFieldsProps {
  draft: PayDraft;
  onChange: (next: PayDraft) => void;
  disabled: boolean;
  awardCode: AwardCode | null;
  employmentType: EmploymentType | "";
  dateOfBirth: string;
  weekStartDay: number;
  isOwner: boolean;
  todayIso: string;
}

export function StaffPayFields(props: StaffPayFieldsProps) {
  const { draft, onChange, disabled, awardCode, employmentType } = props;
  const award = awardOf(awardCode);
  const levels = awardCode === null ? [] : classificationLevels(awardCode);
  const chosenLevel = levels.find((level) => level.id === draft.levelId);
  const shown = visibility(awardCode, employmentType);
  const set = (changes: Partial<PayDraft>) => onChange({ ...draft, ...changes });
  const adultApprentice =
    props.dateOfBirth !== "" &&
    draft.apprenticeStartDate !== "" &&
    isAdultApprentice(props.dateOfBirth, draft.apprenticeStartDate);

  return (
    <section className="hoursSection" aria-labelledby="staffPayHeading">
      <div>
        <h3 id="staffPayHeading" className="hoursHeading">
          Pay details
        </h3>
        <p className="hoursIntro">
          {award ? `Paid under the ${award.name}.` : "This store has no award set yet, so pay can't be worked out."}
        </p>
      </div>

      <div className="staffFormGrid">
        <div>
          <label className="fieldLabel" htmlFor="staffLevelPick">
            Classification level
          </label>
          <select
            id="staffLevelPick"
            className="textField storePickerSelect"
            value={draft.levelId}
            disabled={disabled || awardCode === null}
            onChange={(event) => set({ levelId: event.target.value })}
          >
            <option value="">Not set</option>
            {levels.map((level) => (
              <option key={level.id} value={level.id}>
                {level.label}
              </option>
            ))}
          </select>
          {awardCode === null ? (
            <p className="fieldHint">
              {props.isOwner ? (
                <>
                  Set the award on the <Link to="/stores">Stores page</Link> first.
                </>
              ) : (
                "The owner needs to set this store's award first."
              )}
            </p>
          ) : (
            <p className="fieldHint">{chosenLevel ? chosenLevel.description : "Sets their base pay rate."}</p>
          )}
        </div>
        <div>
          <label className="fieldLabel" htmlFor="staffStartDate">
            Start date (optional)
          </label>
          <input
            id="staffStartDate"
            className="textField"
            type="date"
            value={draft.startDate}
            disabled={disabled}
            onChange={(event) => set({ startDate: event.target.value })}
          />
          <p className="fieldHint">Their first day here. Juniors aged 18 to 20 earn more after 6 months.</p>
        </div>
      </div>

      {award && (
        <details className="staffMoreSettings">
          <summary>More pay settings</summary>
          <div className="staffMoreBody">
            {shown.shiftwork && (
              <Check
                checked={draft.isShiftworker}
                disabled={disabled}
                onToggle={() => set({ isShiftworker: !draft.isShiftworker, isBakingProduction: false })}
                label="Employed as a shiftworker"
                hint="Their contract is for shiftwork, so late and overnight shifts use shiftwork rates and breaks are paid."
              />
            )}
            {shown.shiftwork && draft.isShiftworker && (
              <Check
                checked={draft.isBakingProduction}
                disabled={disabled}
                onToggle={() => set({ isBakingProduction: !draft.isBakingProduction })}
                label="Bakes in store (baking production)"
              />
            )}
            {shown.schoolStudent && (
              <Check
                checked={draft.isFullTimeSchoolStudent}
                disabled={disabled}
                onToggle={() => set({ isFullTimeSchoolStudent: !draft.isFullTimeSchoolStudent })}
                label="Full time secondary school student"
                hint="With a parent's OK, shifts between 3pm and 6:30pm on school days can be as short as 1.5 hours."
              />
            )}
            {shown.restAgreement && (
              <Check
                checked={draft.hasRestAgreement}
                disabled={disabled}
                onToggle={() => set({ hasRestAgreement: !draft.hasRestAgreement })}
                label="Agreed to a 10 hour break between shifts, instead of 12"
              />
            )}
            {shown.retailAllowances && (
              <>
                <Check
                  checked={draft.hasFirstAid}
                  disabled={disabled}
                  onToggle={() => set({ hasFirstAid: !draft.hasFirstAid })}
                  label="First aid officer (first aid allowance)"
                />
                <Check
                  checked={draft.hasLiquorLicence}
                  disabled={disabled}
                  onToggle={() => set({ hasLiquorLicence: !draft.hasLiquorLicence })}
                  label="Holds the store's liquor licence (liquor licence allowance)"
                />
              </>
            )}
            <Check
              checked={draft.launders}
              disabled={disabled}
              onToggle={() => set({ launders: !draft.launders })}
              label="Washes their own work uniform (laundry allowance)"
            />

            {shown.apprentice && (
              <>
                <Check
                  checked={draft.isApprentice}
                  disabled={disabled}
                  onToggle={() => set({ isApprentice: !draft.isApprentice })}
                  label="Apprentice"
                />
                {draft.isApprentice && (
                  <div className="staffFormGrid">
                    <div>
                      <label className="fieldLabel" htmlFor="staffApprenticeScheme">
                        Apprenticeship type
                      </label>
                      <select
                        id="staffApprenticeScheme"
                        className="textField storePickerSelect"
                        value={draft.apprenticeSchemeId}
                        disabled={disabled}
                        onChange={(event) => set({ apprenticeSchemeId: event.target.value })}
                      >
                        <option value="">Pick a type</option>
                        {award.apprentices!.schemes.map((scheme) => (
                          <option key={scheme.id} value={scheme.id}>
                            {scheme.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="fieldLabel" htmlFor="staffApprenticeStart">
                        Apprenticeship started
                      </label>
                      <input
                        id="staffApprenticeStart"
                        className="textField"
                        type="date"
                        value={draft.apprenticeStartDate}
                        max={props.todayIso}
                        disabled={disabled}
                        onChange={(event) => set({ apprenticeStartDate: event.target.value })}
                      />
                      <p className="fieldHint">The year of the apprenticeship is worked out from this.</p>
                    </div>
                    {adultApprentice && (
                      <Check
                        checked={draft.apprenticeKeepsPriorRate}
                        disabled={disabled}
                        onToggle={() => set({ apprenticeKeepsPriorRate: !draft.apprenticeKeepsPriorRate })}
                        label="Worked here before the apprenticeship (keeps their old rate if higher)"
                        hint="At least 6 months full time, or 12 months part time or regular casual."
                      />
                    )}
                  </div>
                )}
              </>
            )}

            {shown.rosterCycle && (
              <div className="staffFormGrid">
                <div>
                  <label className="fieldLabel" htmlFor="staffCycleWeeks">
                    Hours averaged over
                  </label>
                  <select
                    id="staffCycleWeeks"
                    className="textField storePickerSelect"
                    value={draft.cycleWeeks}
                    disabled={disabled}
                    onChange={(event) => set({ cycleWeeks: event.target.value })}
                  >
                    <option value="">One week (the usual)</option>
                    {CYCLE_CHOICES.map((weeks) => (
                      <option key={weeks} value={weeks}>
                        {weeks} weeks
                      </option>
                    ))}
                  </select>
                  <p className="fieldHint">
                    {employmentType === "casual"
                      ? "Only matters if they work close to 38 hours a week. Most casuals can leave this."
                      : "Only when their hours are averaged over a roster cycle, agreed in writing."}
                  </p>
                </div>
                {draft.cycleWeeks !== "" && (
                  <div>
                    <label className="fieldLabel" htmlFor="staffCycleFirst">
                      First week of a cycle
                    </label>
                    <input
                      id="staffCycleFirst"
                      className="textField"
                      type="date"
                      value={draft.cycleFirstWeek}
                      disabled={disabled}
                      onChange={(event) => set({ cycleFirstWeek: event.target.value })}
                    />
                    <p className="fieldHint">A {WEEKDAY_NAMES[props.weekStartDay]} that starts a cycle.</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </details>
      )}
    </section>
  );
}

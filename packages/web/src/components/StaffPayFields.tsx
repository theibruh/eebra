import { Link } from "react-router-dom";
import type { AwardCode } from "@eebra/core/awards/award-types";
import { AWARDS } from "@eebra/core/awards/base-rate";
import type { EmploymentType } from "@eebra/core/types";
import {
  MAX_DAY_OFF_EVERY_WEEKS,
  MAX_FULL_TIME_DAY_MINUTES,
  MAX_ROSTER_CYCLE_WEEKS,
  MIN_DAY_OFF_EVERY_WEEKS,
  MIN_FULL_TIME_DAY_MINUTES,
  MIN_ROSTER_CYCLE_WEEKS,
  PAY_ARRANGEMENT_LABELS,
  apprenticeYearOn,
  classificationLevels,
  isAdultApprentice,
  payArrangementsFor,
  type PayArrangement,
  type StaffClassification,
  type StaffWageExtras,
} from "@eebra/core/staff-wage-settings";
import "./opening-hours-fields.css";

const WEEKDAY_NAMES = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const CYCLE_CHOICES = Array.from(
  { length: MAX_ROSTER_CYCLE_WEEKS - MIN_ROSTER_CYCLE_WEEKS + 1 },
  (_unused, index) => MIN_ROSTER_CYCLE_WEEKS + index,
);

// Common ways a Hospitality full timer's 38 hours are arranged. Empty means the usual 7.6 hour day.
const DAY_LENGTH_CHOICES = [
  { value: "480", label: "8 hours, with a day off every 4 weeks" },
  { value: "570", label: "9.5 hours, 4 days a week" },
] as const;
const OTHER_DAY_LENGTH = "other";

const DAY_OFF_CHOICES = Array.from(
  { length: MAX_DAY_OFF_EVERY_WEEKS - MIN_DAY_OFF_EVERY_WEEKS + 1 },
  (_unused, index) => MIN_DAY_OFF_EVERY_WEEKS + index,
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
  providesOwnTools: boolean;
  servesAlcohol: boolean;
  tradeQualified: boolean;
  // "" for the usual 7.6 hours, a choice's minutes, or "other" with dayLengthHours typed
  dayLength: string;
  dayLengthHours: string;
  payArrangement: PayArrangement | "";
  // "" for no rostered days off, or how many weeks apart they come, with one of the dates
  dayOffEvery: string;
  dayOffDate: string;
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
    providesOwnTools: saved?.personAllowances.providesOwnTools ?? false,
    servesAlcohol: saved?.servesAlcohol ?? false,
    tradeQualified: saved?.tradeQualified ?? false,
    ...dayLengthDraft(saved?.fullTimeDailyMinutes ?? null),
    payArrangement: saved?.payArrangement ?? "",
    dayOffEvery: saved?.dayOffPattern ? String(saved.dayOffPattern.everyWeeks) : "",
    dayOffDate: saved?.dayOffPattern?.firstDate ?? "",
    isApprentice: (saved?.apprentice ?? null) !== null,
    apprenticeSchemeId: saved?.apprentice?.schemeId ?? "",
    apprenticeStartDate: saved?.apprentice?.startDate ?? "",
    apprenticeKeepsPriorRate: saved?.apprentice?.keepsPriorRate ?? false,
    cycleWeeks: saved?.rosterCycle ? String(saved.rosterCycle.weeks) : "",
    cycleFirstWeek: saved?.rosterCycle?.firstWeekStart ?? "",
  };
}

function dayLengthDraft(minutes: number | null): { dayLength: string; dayLengthHours: string } {
  if (minutes === null || minutes === MIN_FULL_TIME_DAY_MINUTES) return { dayLength: "", dayLengthHours: "" };
  if (DAY_LENGTH_CHOICES.some((choice) => choice.value === String(minutes))) {
    return { dayLength: String(minutes), dayLengthHours: "" };
  }
  return { dayLength: OTHER_DAY_LENGTH, dayLengthHours: String(Math.round((minutes / 60) * 100) / 100) };
}

// The day length to save in minutes, null for the usual 7.6 hours, or undefined when the typed hours are not valid
function dayLengthMinutes(draft: PayDraft): number | null | undefined {
  if (draft.dayLength === "") return null;
  if (draft.dayLength !== OTHER_DAY_LENGTH) return Number(draft.dayLength);
  const typed = Number(draft.dayLengthHours.trim());
  if (draft.dayLengthHours.trim() === "" || !Number.isFinite(typed)) return undefined;
  const minutes = Math.round(typed * 60);
  if (minutes < MIN_FULL_TIME_DAY_MINUTES || minutes > MAX_FULL_TIME_DAY_MINUTES) return undefined;
  return minutes;
}

function awardOf(code: AwardCode | null) {
  return code === null ? null : (AWARDS.find((award) => award.code === code) ?? null);
}

// Under 21 on the given day, when junior rates can apply
function isJuniorOn(dateOfBirth: string, today: string): boolean {
  if (dateOfBirth === "") return false;
  return apprenticeYearOn(dateOfBirth, today) - 1 < 21;
}

// Which settings mean anything under the store's award and for this person
function visibility(awardCode: AwardCode | null, employmentType: EmploymentType | "", junior: boolean) {
  const award = awardOf(awardCode);
  const allowanceIds = new Set(award ? award.allowances.flatMap((table) => table.value.allowances.map((line) => line.id)) : []);
  return {
    shiftwork: award?.shiftwork != null,
    schoolStudent: award?.minimumEngagement.schoolStudent != null && employmentType === "casual",
    restAgreement: award?.restBetweenShifts?.agreedMinHours != null,
    firstAid: ["firstAid", "firstAidFullTime", "firstAidPartTimeCasual"].some((id) => allowanceIds.has(id)),
    liquorLicence: allowanceIds.has("liquorLicence"),
    ownTools: allowanceIds.has("tools"),
    // Juniors who serve alcohol get the adult rate; anyone trade qualified gets at least the standard rate
    servesAlcohol: award?.junior.adultRateWhen.servesAlcohol === true && junior,
    tradeQualified: award?.junior.adultRateWhen.tradeQualified === true,
    dayLength:
      employmentType === "fullTime" &&
      award?.overtime.triggers.fullTime.triggers.some((trigger) => trigger.kind === "pastArrangedDailyHours") === true,
    payArrangement: employmentType === "fullTime" && payArrangementsFor(awardCode).length > 0,
    // Restaurant and Hospitality full and part timers
    dayOff:
      employmentType !== "" && award?.overtime.rosteredDayOff?.employmentTypes.includes(employmentType) === true,
    apprentice: award?.apprentices != null,
    // Retail part timers have no averaging (their hours are agreed per day)
    rosterCycle: award !== null && !(awardCode === "MA000004" && employmentType === "partTime"),
  };
}

function isoWeekday(date: string): number {
  const jsDay = new Date(`${date}T00:00:00Z`).getUTCDay();
  return jsDay === 0 ? 7 : jsDay;
}

export function findPayProblem(
  draft: PayDraft,
  awardCode: AwardCode | null,
  weekStartDay: number,
  employmentType: EmploymentType | "",
): string | null {
  const shown = visibility(awardCode, employmentType, false);
  if (shown.dayLength && dayLengthMinutes(draft) === undefined) {
    return "Type a normal day of 7.6 to 11.5 hours.";
  }
  if (shown.dayOff && draft.dayOffEvery !== "" && draft.dayOffDate === "") {
    return "Add the date of one of their rostered days off.";
  }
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
  dateOfBirth: string,
  todayIso: string,
): Record<string, unknown> {
  const shown = visibility(awardCode, employmentType, isJuniorOn(dateOfBirth, todayIso));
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
      hasFirstAid: pick("hasFirstAid", shown.firstAid),
      hasLiquorLicence: pick("hasLiquorLicence", shown.liquorLicence),
      launders: draft.launders,
      providesOwnTools: pick("providesOwnTools", shown.ownTools),
    },
    servesAlcohol: pick("servesAlcohol", shown.servesAlcohol),
    tradeQualified: pick("tradeQualified", shown.tradeQualified),
    // Only full timers have these, and the server clears them for anyone else
    fullTimeDailyMinutes:
      employmentType !== "fullTime" ? null : shown.dayLength ? (dayLengthMinutes(draft) ?? null) : (saved?.fullTimeDailyMinutes ?? null),
    payArrangement:
      employmentType !== "fullTime"
        ? null
        : shown.payArrangement
          ? draft.payArrangement === ""
            ? null
            : draft.payArrangement
          : (saved?.payArrangement ?? null),
    // Casuals have none, and the server clears it for them
    dayOffPattern:
      employmentType !== "fullTime" && employmentType !== "partTime"
        ? null
        : !shown.dayOff
          ? (saved?.dayOffPattern ?? null)
          : draft.dayOffEvery === ""
            ? null
            : { everyWeeks: Number(draft.dayOffEvery), firstDate: draft.dayOffDate },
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
    personAllowances: saved?.personAllowances ?? {
      hasFirstAid: false,
      hasLiquorLicence: false,
      launders: false,
      providesOwnTools: false,
    },
    servesAlcohol: saved?.servesAlcohol ?? false,
    tradeQualified: saved?.tradeQualified ?? false,
    fullTimeDailyMinutes: saved?.fullTimeDailyMinutes ?? null,
    payArrangement: saved?.payArrangement ?? null,
    dayOffPattern: saved?.dayOffPattern ?? null,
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
  storeId: string;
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
  const shown = visibility(awardCode, employmentType, isJuniorOn(props.dateOfBirth, props.todayIso));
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
            className="textField pickerSelect"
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
                  Set the award on the <Link to={`/stores?store=${props.storeId}`}>Stores page</Link> first.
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

      {shown.dayLength && (
        <div className="staffFormGrid">
          <div>
            <label className="fieldLabel" htmlFor="staffDayLength">
              Normal working day
            </label>
            <select
              id="staffDayLength"
              className="textField pickerSelect"
              value={draft.dayLength}
              disabled={disabled}
              onChange={(event) => set({ dayLength: event.target.value })}
            >
              <option value="">7.6 hours, 5 days a week (the usual)</option>
              {DAY_LENGTH_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
              <option value={OTHER_DAY_LENGTH}>Another length</option>
            </select>
            <p className="fieldHint">How their 38 hours are arranged. Hours past this in a day cost as overtime.</p>
          </div>
          {draft.dayLength === OTHER_DAY_LENGTH && (
            <div>
              <label className="fieldLabel" htmlFor="staffDayHours">
                Hours in their normal day
              </label>
              <input
                id="staffDayHours"
                className="textField"
                type="number"
                inputMode="decimal"
                min={7.6}
                max={11.5}
                step={0.1}
                value={draft.dayLengthHours}
                disabled={disabled}
                onChange={(event) => set({ dayLengthHours: event.target.value })}
              />
              <p className="fieldHint">7.6 to 11.5 hours.</p>
            </div>
          )}
        </div>
      )}

      {shown.dayOff && (
        <div className="staffFormGrid">
          <div>
            <label className="fieldLabel" htmlFor="staffDayOffEvery">
              Rostered days off
            </label>
            <select
              id="staffDayOffEvery"
              className="textField pickerSelect"
              value={draft.dayOffEvery}
              disabled={disabled}
              onChange={(event) => set({ dayOffEvery: event.target.value })}
            >
              <option value="">None (the usual)</option>
              {DAY_OFF_CHOICES.map((weeks) => (
                <option key={weeks} value={weeks}>
                  {weeks === 1 ? "One every week" : `One every ${weeks} weeks`}
                </option>
              ))}
            </select>
            <p className="fieldHint">
              Only if their hours are arranged to build up a day off, like 8 hour days with every 4th Friday off.
            </p>
          </div>
          {draft.dayOffEvery !== "" && (
            <div>
              <label className="fieldLabel" htmlFor="staffDayOffDate">
                One of their days off
              </label>
              <input
                id="staffDayOffDate"
                className="textField"
                type="date"
                value={draft.dayOffDate}
                disabled={disabled}
                onChange={(event) => set({ dayOffDate: event.target.value })}
              />
              <p className="fieldHint">
                {draft.dayOffDate === ""
                  ? "The roster repeats it from this date."
                  : `Every ${draft.dayOffEvery === "1" ? "" : `${draft.dayOffEvery === "2" ? "second" : draft.dayOffEvery === "3" ? "third" : "fourth"} `}${WEEKDAY_NAMES[isoWeekday(draft.dayOffDate)]} from this date. A shift on one costs double time unless they agree to move it.`}
              </p>
            </div>
          )}
        </div>
      )}

      {shown.servesAlcohol && (
        <Check
          checked={draft.servesAlcohol}
          disabled={disabled}
          onToggle={() => set({ servesAlcohol: !draft.servesAlcohol })}
          label="Serves or delivers alcohol"
          hint="Juniors who serve alcohol, even waiters bringing drinks to tables, must be paid adult rates."
        />
      )}
      {shown.tradeQualified && (
        <Check
          checked={draft.tradeQualified}
          disabled={disabled}
          onToggle={() => set({ tradeQualified: !draft.tradeQualified })}
          label="Trade qualified (finished an apprenticeship)"
          hint="Paid at least the award's tradesperson rate, whatever their level or age."
        />
      )}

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
            {shown.payArrangement && (
              <div>
                <label className="fieldLabel" htmlFor="staffPayArrangement">
                  Pay arrangement
                </label>
                <select
                  id="staffPayArrangement"
                  className="textField pickerSelect"
                  value={draft.payArrangement}
                  disabled={disabled}
                  onChange={(event) => set({ payArrangement: event.target.value as PayArrangement | "" })}
                >
                  <option value="">Award hourly rates (the usual)</option>
                  {payArrangementsFor(awardCode).map((arrangement) => (
                    <option key={arrangement} value={arrangement}>
                      {PAY_ARRANGEMENT_LABELS[arrangement]}
                    </option>
                  ))}
                </select>
                <p className="fieldHint">
                  Eebra can't estimate these, so their shifts show as not costed.
                </p>
              </div>
            )}
            {shown.firstAid && (
              <Check
                checked={draft.hasFirstAid}
                disabled={disabled}
                onToggle={() => set({ hasFirstAid: !draft.hasFirstAid })}
                label="First aid officer (first aid allowance)"
              />
            )}
            {shown.liquorLicence && (
              <Check
                checked={draft.hasLiquorLicence}
                disabled={disabled}
                onToggle={() => set({ hasLiquorLicence: !draft.hasLiquorLicence })}
                label="Holds the store's liquor licence (liquor licence allowance)"
              />
            )}
            <Check
              checked={draft.launders}
              disabled={disabled}
              onToggle={() => set({ launders: !draft.launders })}
              label="Washes their own work uniform (laundry allowance)"
              hint={
                awardCode === "MA000119"
                  ? "Paid at an amount you agree with them, so it's not in the estimate."
                  : awardCode === "MA000009"
                    ? "Catering companies and motels have set amounts. Anywhere else it's an amount you agree, not in the estimate."
                    : undefined
              }
            />
            {shown.ownTools && (
              <Check
                checked={draft.providesOwnTools}
                disabled={disabled}
                onToggle={() => set({ providesOwnTools: !draft.providesOwnTools })}
                label="Cook who brings their own tools (tools allowance)"
              />
            )}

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
                        className="textField pickerSelect"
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
                    className="textField pickerSelect"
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

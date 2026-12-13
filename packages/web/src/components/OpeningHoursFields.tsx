import { WEEKDAY_KEYS, type DayOpeningHours, type OpeningHours } from "@eebra/core/types";
import { WEEKDAY_NAMES } from "@eebra/core/roster-week";
import { formatClockTime, minuteOfDay } from "@eebra/core/shift-math";
import "./opening-hours-fields.css";

// How the manager describes their week. All three save the same seven day shape.
export type HoursPattern = "same" | "split" | "each";

export interface DayDraft {
  closed: boolean;
  open: string;
  close: string;
  minStaff: number;
}

export interface HoursDraft {
  enabled: boolean;
  pattern: HoursPattern;
  same: DayDraft;
  // Monday first, used by the "same" pattern
  openDays: boolean[];
  weekdays: DayDraft;
  weekend: DayDraft;
  // Monday first, used by the "each" pattern
  each: DayDraft[];
}

// A group is one box of fields: every open day, Monday to Friday, or a single day
type GroupKey = "same" | "weekdays" | "weekend" | `day${number}`;

export interface HoursProblem {
  message: string;
  group: GroupKey;
}

const MIN_STAFF_FLOOR = 1;
const MIN_STAFF_CEILING = 20;
const WEEKDAY_COUNT = 5;
const SHORT_DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MIDNIGHT_CLOSE = "24:00";
// The time picker can't show 24:00, so a midnight close is entered as 00:00
const PICKER_MIDNIGHT = "00:00";

const PATTERN_CHOICES: { value: HoursPattern; label: string }[] = [
  { value: "same", label: "The same every open day" },
  { value: "split", label: "Different on weekends" },
  { value: "each", label: "Different each day" },
];

const STARTER_DAY: DayDraft = { closed: false, open: "09:00", close: "17:00", minStaff: 1 };

function dayFromSaved(saved: DayOpeningHours | null, fallback: DayDraft): DayDraft {
  if (saved === null) return { ...fallback, closed: true };
  return {
    closed: false,
    open: saved.open,
    close: saved.close === MIDNIGHT_CLOSE ? PICKER_MIDNIGHT : saved.close,
    minStaff: saved.minStaff,
  };
}

function sameTimes(left: DayDraft, right: DayDraft): boolean {
  return left.open === right.open && left.close === right.close && left.minStaff === right.minStaff;
}

// Every day in the list is closed, or every day is open with identical times
function allAlike(days: DayDraft[]): boolean {
  const first = days[0];
  if (!first) return true;
  return days.every((day) => day.closed === first.closed && (day.closed || sameTimes(day, first)));
}

export function draftFromSaved(saved: OpeningHours | null, enabled: boolean): HoursDraft {
  const days = WEEKDAY_KEYS.map((key) => dayFromSaved(saved ? saved[key] : null, STARTER_DAY));
  if (!saved) {
    return {
      enabled,
      pattern: "same",
      same: { ...STARTER_DAY },
      openDays: [true, true, true, true, true, true, false],
      weekdays: { ...STARTER_DAY },
      weekend: { ...STARTER_DAY },
      each: WEEKDAY_KEYS.map((_key, index) => ({ ...STARTER_DAY, closed: index === 6 })),
    };
  }

  const openDays = days.filter((day) => !day.closed);
  const firstOpen = openDays[0] ?? STARTER_DAY;
  const weekdayList = days.slice(0, WEEKDAY_COUNT);
  const weekendList = days.slice(WEEKDAY_COUNT);

  // Pick the simplest pattern that describes the saved week
  let pattern: HoursPattern = "each";
  if (allAlike(openDays)) {
    pattern = "same";
  } else if (allAlike(weekdayList) && allAlike(weekendList)) {
    pattern = "split";
  }

  return {
    enabled,
    pattern,
    same: { ...firstOpen, closed: false },
    openDays: days.map((day) => !day.closed),
    weekdays: weekdayList[0] ? { ...weekdayList[0] } : { ...STARTER_DAY },
    weekend: weekendList[0] ? { ...weekendList[0] } : { ...STARTER_DAY },
    each: days,
  };
}

function toSavedDay(day: DayDraft): DayOpeningHours | null {
  if (day.closed) return null;
  return {
    open: day.open,
    close: day.close === PICKER_MIDNIGHT ? MIDNIGHT_CLOSE : day.close,
    minStaff: day.minStaff,
  };
}

// The draft as each weekday sees it, Monday first
function expandDraft(draft: HoursDraft): DayDraft[] {
  return WEEKDAY_KEYS.map((_key, index) => {
    if (draft.pattern === "same") {
      return { ...draft.same, closed: !draft.openDays[index] };
    }
    if (draft.pattern === "split") {
      return index < WEEKDAY_COUNT ? draft.weekdays : draft.weekend;
    }
    return draft.each[index] ?? { ...STARTER_DAY, closed: true };
  });
}

export function savedFromDraft(draft: HoursDraft): OpeningHours | null {
  if (!draft.enabled) return null;
  const days = expandDraft(draft);
  const saved = {} as OpeningHours;
  WEEKDAY_KEYS.forEach((key, index) => {
    const day = days[index];
    saved[key] = day ? toSavedDay(day) : null;
  });
  return saved;
}

function groupsOf(draft: HoursDraft): { key: GroupKey; title: string; day: DayDraft; canClose: boolean }[] {
  if (draft.pattern === "same") {
    return [{ key: "same", title: "Every open day", day: draft.same, canClose: false }];
  }
  if (draft.pattern === "split") {
    return [
      { key: "weekdays", title: "Monday to Friday", day: draft.weekdays, canClose: true },
      { key: "weekend", title: "Saturday and Sunday", day: draft.weekend, canClose: true },
    ];
  }
  return draft.each.map((day, index) => ({
    key: `day${index}` as GroupKey,
    title: WEEKDAY_NAMES[index] ?? `Day ${index + 1}`,
    day,
    canClose: true,
  }));
}

function closeMinute(clockTime: string): number {
  return clockTime === PICKER_MIDNIGHT ? 24 * 60 : minuteOfDay(clockTime);
}

// Same rules as the server, checked first so the right box can be outlined
export function findHoursProblem(draft: HoursDraft): HoursProblem | null {
  if (!draft.enabled) return null;
  for (const group of groupsOf(draft)) {
    if (group.day.closed) continue;
    if (!group.day.open || !group.day.close) {
      return { message: `${group.title} needs an opening and a closing time`, group: group.key };
    }
    if (closeMinute(group.day.close) <= minuteOfDay(group.day.open)) {
      return { message: `${group.title} closing time must be after the opening time`, group: group.key };
    }
  }
  return null;
}

function readableClock(clockTime: string): string {
  return clockTime === MIDNIGHT_CLOSE ? "midnight" : formatClockTime(clockTime);
}

function readableSpan(day: DayOpeningHours): string {
  return `${readableClock(day.open)} to ${readableClock(day.close)}`;
}

// Joins neighbouring open days, so Mon, Tue, Wed and Sat reads "Mon to Wed, Sat"
function dayRuns(openFlags: boolean[]): string {
  const runs: [number, number][] = [];
  openFlags.forEach((isOpen, index) => {
    if (!isOpen) return;
    const last = runs.at(-1);
    if (last && last[1] === index - 1) {
      last[1] = index;
    } else {
      runs.push([index, index]);
    }
  });
  return runs
    .map(([from, to]) => (from === to ? SHORT_DAY_NAMES[from] : `${SHORT_DAY_NAMES[from]} to ${SHORT_DAY_NAMES[to]}`))
    .join(", ");
}

// One or two short lines for the stores table
export function describeHours(saved: OpeningHours): string[] {
  const draft = draftFromSaved(saved, true);
  const days = WEEKDAY_KEYS.map((key) => saved[key]);
  const openCount = days.filter((day) => day !== null).length;
  if (openCount === 0) return ["Closed every day"];

  if (draft.pattern === "same") {
    const firstOpen = days.find((day) => day !== null);
    return firstOpen ? [`${dayRuns(draft.openDays)}, ${readableSpan(firstOpen)}`] : [];
  }
  if (draft.pattern === "split") {
    const monday = saved["1"];
    const saturday = saved["6"];
    return [
      `Mon to Fri, ${monday ? readableSpan(monday) : "closed"}`,
      `Sat and Sun, ${saturday ? readableSpan(saturday) : "closed"}`,
    ];
  }
  return [`Varies by day, open ${openCount} ${openCount === 1 ? "day" : "days"}`];
}

interface OpeningHoursFieldsProps {
  draft: HoursDraft;
  problemGroup: GroupKey | null;
  disabled: boolean;
  onChange: (next: HoursDraft) => void;
}

export function OpeningHoursFields({ draft, problemGroup, disabled, onChange }: OpeningHoursFieldsProps) {
  function changeGroup(key: GroupKey, change: Partial<DayDraft>) {
    if (key === "same" || key === "weekdays" || key === "weekend") {
      onChange({ ...draft, [key]: { ...draft[key], ...change } });
      return;
    }
    const dayIndex = Number(key.slice(3));
    onChange({ ...draft, each: draft.each.map((day, index) => (index === dayIndex ? { ...day, ...change } : day)) });
  }

  function flipOpenDay(dayIndex: number) {
    onChange({ ...draft, openDays: draft.openDays.map((isOpen, index) => (index === dayIndex ? !isOpen : isOpen)) });
  }

  return (
    <div className="hoursSection">
      <div>
        <h3 className="hoursHeading">Opening hours</h3>
        <p className="hoursIntro">
          Used to warn you when nobody is rostered on. Minimum staff is the fewest people you want on at once.
        </p>
      </div>

      <label className="hoursCheckRow">
        <input
          type="checkbox"
          className="hoursCheck"
          checked={draft.enabled}
          disabled={disabled}
          onChange={() => onChange({ ...draft, enabled: !draft.enabled })}
        />
        Set opening hours for this store
      </label>

      {draft.enabled && (
        <>
          <fieldset className="hoursPatterns" disabled={disabled}>
            <legend className="fieldLabel">Your hours are</legend>
            {PATTERN_CHOICES.map((choice) => (
              <label
                key={choice.value}
                className={draft.pattern === choice.value ? "hoursPattern hoursPatternChosen" : "hoursPattern"}
              >
                <input
                  type="radio"
                  name="hoursPattern"
                  className="hoursCheck"
                  checked={draft.pattern === choice.value}
                  onChange={() => onChange({ ...draft, pattern: choice.value })}
                />
                {choice.label}
              </label>
            ))}
          </fieldset>

          {draft.pattern === "same" && (
            <div className="hoursDaysBlock">
              <span className="fieldLabel" id="hoursOpenOnLabel">
                Open on
              </span>
              <div className="hoursDayChips" role="group" aria-labelledby="hoursOpenOnLabel">
                {SHORT_DAY_NAMES.map((shortName, index) => (
                  <button
                    key={shortName}
                    type="button"
                    className={draft.openDays[index] ? "hoursDayChip hoursDayChipOn" : "hoursDayChip"}
                    aria-pressed={draft.openDays[index] ?? false}
                    aria-label={WEEKDAY_NAMES[index]}
                    disabled={disabled}
                    onClick={() => flipOpenDay(index)}
                  >
                    {shortName}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="hoursGroups">
            {groupsOf(draft).map((group) => (
              <div
                key={group.key}
                className={problemGroup === group.key ? "hoursGroup hoursGroupProblem" : "hoursGroup"}
              >
                <div className="hoursGroupHead">
                  <span className="hoursGroupTitle">{group.title}</span>
                  {group.canClose && (
                    <label className="hoursCheckRow hoursClosedToggle">
                      <input
                        type="checkbox"
                        className="hoursCheck"
                        checked={group.day.closed}
                        disabled={disabled}
                        onChange={() => changeGroup(group.key, { closed: !group.day.closed })}
                      />
                      Closed
                    </label>
                  )}
                </div>
                {!group.day.closed && (
                  <>
                    <div className="hoursTimes">
                      <div>
                        <label className="fieldLabel" htmlFor={`${group.key}Open`}>
                          Opens
                        </label>
                        <input
                          id={`${group.key}Open`}
                          type="time"
                          className="textField"
                          value={group.day.open}
                          disabled={disabled}
                          onChange={(event) => changeGroup(group.key, { open: event.target.value })}
                        />
                      </div>
                      <div>
                        <label className="fieldLabel" htmlFor={`${group.key}Close`}>
                          Closes
                        </label>
                        <input
                          id={`${group.key}Close`}
                          type="time"
                          className="textField"
                          value={group.day.close}
                          disabled={disabled}
                          onChange={(event) => changeGroup(group.key, { close: event.target.value })}
                        />
                      </div>
                    </div>
                    <div className="hoursStaffRow">
                      <span id={`${group.key}StaffLabel`}>Minimum staff</span>
                      <div className="hoursStepper" role="group" aria-labelledby={`${group.key}StaffLabel`}>
                        <button
                          type="button"
                          className="hoursStepButton"
                          aria-label="Fewer staff"
                          disabled={disabled || group.day.minStaff <= MIN_STAFF_FLOOR}
                          onClick={() => changeGroup(group.key, { minStaff: group.day.minStaff - 1 })}
                        >
                          −
                        </button>
                        <span className="hoursStepValue" aria-live="polite">
                          {group.day.minStaff}
                        </span>
                        <button
                          type="button"
                          className="hoursStepButton"
                          aria-label="More staff"
                          disabled={disabled || group.day.minStaff >= MIN_STAFF_CEILING}
                          onClick={() => changeGroup(group.key, { minStaff: group.day.minStaff + 1 })}
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
          <p className="fieldHint">To close at midnight, set the closing time to 12:00am.</p>
        </>
      )}
    </div>
  );
}

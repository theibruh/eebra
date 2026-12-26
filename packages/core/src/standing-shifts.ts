// Standing shifts: each person's usual week, and the plan for copying it into a roster week.
// Pure, so the fill route and the browser use the same rules, and it is unit tested.
import type { PlannedBreak } from "./shift-breaks.ts";
import { WEEKDAY_KEYS, type OpeningHours, type StandingShifts, type WeekdayKey } from "./types.ts";
import type { AwardCode } from "./awards/award-types.ts";
import { addDays, isoWeekday, weekDates } from "./roster-week.ts";
import {
  personRules,
  placementBlock,
  rulesAddedBy,
  type PersonRules,
  type PlacementPerson,
  type PlacementShift,
  type PlacementWeek,
} from "./roster-placement.ts";
import type { TimeOffItem } from "./staff-requests.ts";
import {
  availabilityIsMustFix,
  type AvailabilityPattern,
  type AvailabilityPerson,
  type WeekAvailability,
} from "./staff-availability.ts";
import { formatDuration, minuteOfDay } from "./shift-math.ts";

// Every weekday present and null, for people with no standing shifts yet
export function emptyStandingShifts(): StandingShifts {
  return { "1": null, "2": null, "3": null, "4": null, "5": null, "6": null, "7": null };
}

// Older records have no field, and a stored map may miss days, so always hand back all seven
export function normalizeStandingShifts(stored: Partial<StandingShifts> | null | undefined): StandingShifts {
  const full = emptyStandingShifts();
  if (!stored) return full;
  for (const key of WEEKDAY_KEYS) {
    const templateId = stored[key];
    full[key] = typeof templateId === "string" ? templateId : null;
  }
  return full;
}

export function weekdayKeyOf(calendarDate: string): WeekdayKey {
  return String(isoWeekday(calendarDate)) as WeekdayKey;
}

// Why a standing shift was not copied into the week.
// today: the day is already under way, so nothing on it is changed for you (the same as Suggest cheapest roster).
// timeOff: approved leave or can't work time covers it. timeOffWaiting: they asked and nobody has answered yet.
// outsideAvailability: outside the hours the person's approved availability allows that day.
// overlap: it would run into another of their own shifts, such as one past midnight.
// maxHours: it would take them past their max weekly hours.
// otherArea: in an area they don't work in. A fill never asks, since a manager gave them that usual shift.
// rosterRule: it would break a roster rule the award says must not be broken, or make a broken one worse.
// Only when copying last week: wasCover, a shift taken for someone who was away, and leftStaff, someone since removed.
export type FillSkipReason =
  | "past"
  | "closed"
  | "filled"
  | "today"
  | "templateRemoved"
  | "dayOff"
  | "timeOff"
  | "timeOffWaiting"
  | "outsideAvailability"
  | "overlap"
  | "maxHours"
  | "otherArea"
  | "rosterRule"
  | "wasCover"
  | "leftStaff";

interface PlannedCell {
  date: string;
  staffId: string;
  // Null for a shift made or changed by hand
  templateId: string | null;
}

// What goes into the box
export interface FillShift extends StandingTemplateTimes {
  unpaidBreakMinutes: number;
  breaks?: PlannedBreak[] | null;
}

export interface PlannedShift extends PlannedCell {
  shift: FillShift;
  // Only on a shift copied as it was. Otherwise the name is the saved shift's.
  templateName?: string;
}

export interface SkippedShift extends PlannedCell {
  reason: FillSkipReason;
  // More about it in plain words: the hours they would reach, or the roster rule
  detail?: string;
}

export interface StandingFillPerson extends PlacementPerson {
  standingShifts: StandingShifts | null | undefined;
}

export interface StandingFillInput {
  weekStart: string;
  // The browser's today. Only days after it are filled.
  today: string;
  awardCode: AwardCode | null;
  // Null means hours are not set, so every day counts as open
  openingHours: OpeningHours | null;
  people: readonly StandingFillPerson[];
  // Templates that still exist in the store
  templates: ReadonlyMap<string, FillShift>;
  // Every shift from three weeks before the week to the end of the week after it, sick calls included. The week's own
  // fill their cells; all of them count for the roster rules.
  shifts: readonly PlacementShift[];
  // Approved and waiting time off touching the week or the day after it
  timeOff: readonly TimeOffItem[];
  // Approved availability patterns only (pending, rejected and cancelled changes left out by the caller)
  availability: readonly AvailabilityPattern[];
}

export interface StandingTemplateTimes {
  startTime: string;
  endTime: string;
}

// Works out which empty cells the standing shifts fill, and why the rest are skipped. Shifts already on the roster are
// never replaced. Who may work what comes from roster-placement.ts, the same checks Suggest cheapest roster uses. Each
// person's days go in date order and every shift added counts for the next one, so someone whose usual week is too
// long gets the days that fit and the last ones are skipped.
export function planStandingFill(input: StandingFillInput): { add: PlannedShift[]; skipped: SkippedShift[] } {
  const patterns = new Map(input.people.map((person) => [person.staffId, normalizeStandingShifts(person.standingShifts)]));
  return planFill(input, (staffId, weekdayKey) => {
    const templateId = patterns.get(staffId)![weekdayKey];
    return templateId === null ? null : { templateId, shift: input.templates.get(templateId) };
  });
}

// What a fill wants in one box. No shift when its saved shift was deleted.
interface FillWish {
  templateId: string | null;
  shift: FillShift | undefined;
  templateName?: string;
}

function planFill(
  input: Omit<StandingFillInput, "people"> & { people: readonly PlacementPerson[] },
  wishFor: (staffId: string, weekdayKey: WeekdayKey) => FillWish | null,
): { add: PlannedShift[]; skipped: SkippedShift[] } {
  const add: PlannedShift[] = [];
  const skipped: SkippedShift[] = [];
  const days = weekDates(input.weekStart);
  const week: PlacementWeek = {
    awardCode: input.awardCode,
    weekStart: input.weekStart,
    timeOff: input.timeOff,
    availability: input.availability,
  };
  const shiftsByPerson = new Map<string, PlacementShift[]>();
  for (const shift of input.shifts) {
    const list = shiftsByPerson.get(shift.staffId) ?? [];
    list.push(shift);
    shiftsByPerson.set(shift.staffId, list);
  }

  for (const person of input.people) {
    let own = shiftsByPerson.get(person.staffId) ?? [];
    // Worked out only when a shift gets as far as the award rules
    let rules: PersonRules | null = null;
    for (const date of days) {
      const weekdayKey = weekdayKeyOf(date);
      const wish = wishFor(person.staffId, weekdayKey);
      if (wish === null) continue;
      const planned = { date, staffId: person.staffId, templateId: wish.templateId };
      const skip = (reason: FillSkipReason, detail?: string) => skipped.push(detail === undefined ? { ...planned, reason } : { ...planned, reason, detail });

      if (date < input.today) {
        skip("past");
        continue;
      }
      if (input.openingHours && input.openingHours[weekdayKey] === null) {
        skip("closed");
        continue;
      }
      // A cell already holding a shift is reported as filled first: the fill never touches it, whatever the reason
      if (own.some((shift) => shift.date === date)) {
        skip("filled");
        continue;
      }
      if (date === input.today) {
        skip("today");
        continue;
      }
      const template = wish.shift;
      if (!template) {
        skip("templateRemoved");
        continue;
      }
      const shift: PlacementShift = {
        staffId: person.staffId,
        date,
        startTime: template.startTime,
        endTime: template.endTime,
        unpaidBreakMinutes: template.unpaidBreakMinutes,
      };
      const block = placementBlock(week, person, shift, own);
      if (block) {
        skip(
          block.reason,
          block.reason === "maxHours" ? `would be ${formatDuration(block.wouldBeMinutes)} this week, over their ${formatDuration(block.limitMinutes)} limit` : undefined,
        );
        continue;
      }
      const withIt = [...own, shift];
      rules ??= personRules(week, person, own);
      const rulesAfter = personRules(week, person, withIt);
      const added = rulesAddedBy(week, person, rules, rulesAfter, withIt, date);
      if (added.mustFix !== null) {
        skip("rosterRule", added.mustFix);
        continue;
      }
      add.push({ ...planned, shift: template, ...(wish.templateName === undefined ? {} : { templateName: wish.templateName }) });
      own = withIt;
      rules = rulesAfter;
    }
  }
  return { add, skipped };
}

// Where a fill takes its shifts from
export const FILL_SOURCES = ["standing", "lastWeek"] as const;
export type FillSource = (typeof FILL_SOURCES)[number];

export interface LastWeekShift extends FillShift {
  staffId: string;
  date: string;
  templateId: string | null;
  templateName: string;
  // On a cover shift, the person it was for
  coversStaffId?: string | null;
}

// Copies the week before into this one, on the same weekdays and by the same rules as a fill from standing shifts.
// Someone who called in sick keeps their shift, and the person who covered for them doesn't get it again. A saved
// shift goes in as it is on the Shifts page today, so new times there are used. One made or changed by hand goes in
// exactly as it was, breaks and all. Notes for staff stay behind: "Bring the keys" was for that day.
export function planLastWeekCopy(
  input: Omit<StandingFillInput, "people"> & { people: readonly PlacementPerson[]; lastWeek: readonly LastWeekShift[] },
): { add: PlannedShift[]; skipped: SkippedShift[] } {
  const firstDay = addDays(input.weekStart, -7);
  const patterns = new Map(input.people.map((person) => [person.staffId, new Map<WeekdayKey, LastWeekShift>()]));
  const setAside: SkippedShift[] = [];
  const taken = new Set(input.shifts.map((shift) => `${shift.date}|${shift.staffId}`));
  for (const shift of input.lastWeek) {
    if (shift.date < firstDay || shift.date >= input.weekStart) continue;
    const pattern = patterns.get(shift.staffId);
    const date = addDays(shift.date, 7);
    if (pattern && !shift.coversStaffId) {
      pattern.set(weekdayKeyOf(shift.date), shift);
    } else if (date > input.today && !taken.has(`${date}|${shift.staffId}`)) {
      setAside.push({ date, staffId: shift.staffId, templateId: shift.templateId, reason: pattern ? "wasCover" : "leftStaff" });
    }
  }
  const plan = planFill(input, (staffId, weekdayKey) => {
    const was = patterns.get(staffId)?.get(weekdayKey);
    if (!was) return null;
    if (was.templateId !== null) return { templateId: was.templateId, shift: input.templates.get(was.templateId) };
    const { startTime, endTime, unpaidBreakMinutes, breaks } = was;
    return { templateId: null, templateName: was.templateName, shift: { startTime, endTime, unpaidBreakMinutes, breaks } };
  });
  return { add: plan.add, skipped: [...plan.skipped, ...setAside] };
}

// How each reason reads after a count, such as "2 on approved time off"
const FILL_SKIP_COUNT_WORDS: Record<FillSkipReason, string> = {
  past: "on a day already past",
  closed: "on a closed day",
  filled: "already filled",
  today: "today, already under way",
  templateRemoved: "with a deleted shift",
  dayOff: "on someone's rostered day off",
  timeOff: "on approved time off",
  timeOffWaiting: "on time off still waiting for an answer",
  outsideAvailability: "outside the hours the person said they can work",
  overlap: "overlapping another of the person's shifts",
  maxHours: "past the person's max weekly hours",
  otherArea: "in an area the person doesn't work in",
  rosterRule: "that would break a roster rule",
  wasCover: "that covered for someone away",
  leftStaff: "for someone no longer on the Staff list",
};

// Why one person's shift was skipped, to follow their name and day
const FILL_SKIP_WORDS: Record<FillSkipReason, string> = {
  past: "that day is over",
  closed: "the store is closed",
  filled: "already has a shift",
  today: "today is already under way, so add it by hand if you need it",
  templateRemoved: "that shift was deleted from the Shifts page",
  dayOff: "it's their rostered day off",
  timeOff: "on approved time off",
  timeOffWaiting: "asked for time off, not answered yet",
  outsideAvailability: "outside the hours they said they can work",
  overlap: "it would overlap another of their shifts",
  maxHours: "it would take them past their max weekly hours",
  otherArea: "in an area they don't work in",
  rosterRule: "it would break a roster rule",
  wasCover: "they were covering for someone who was away",
  leftStaff: "not on the Staff list any more",
};

// "1 already filled, 1 on a closed day", in the order the reasons first come up
export function fillSkipCounts(skipped: readonly SkippedShift[]): string {
  const counts = new Map<FillSkipReason, number>();
  for (const item of skipped) counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  return [...counts].map(([reason, count]) => `${count} ${FILL_SKIP_COUNT_WORDS[reason]}`).join(", ");
}

// "it would take them past their max weekly hours (would be 40h this week, over their 38h limit)"
export function fillSkipWords(skip: Pick<SkippedShift, "reason" | "detail">): string {
  return skip.detail === undefined ? FILL_SKIP_WORDS[skip.reason] : `${FILL_SKIP_WORDS[skip.reason]} (${skip.detail})`;
}

// Worth naming one by one. Past days, closed days and boxes already filled are what anyone expects.
const EXPECTED_SKIPS: ReadonlySet<FillSkipReason> = new Set(["past", "closed", "filled"]);

export function fillSkipsToName(skipped: readonly SkippedShift[]): SkippedShift[] {
  return skipped.filter((item) => !EXPECTED_SKIPS.has(item.reason));
}

// A note for a standing shift that falls outside the person's approved availability. fromDate is null when
// the pattern in force today already rules it out, or the date a later approved change starts to.
export interface StandingAvailabilityNote {
  staffId: string;
  dayKey: WeekdayKey;
  severity: "mustFix" | "check";
  fromDate: string | null;
}

const MINUTES_IN_DAY = 24 * 60;

function windowMinutes(days: WeekAvailability, dayKey: WeekdayKey): { from: number; to: number } | null {
  const window = days[dayKey];
  if (window === null) return null;
  return { from: minuteOfDay(window.from), to: window.to === "24:00" ? MINUTES_IN_DAY : minuteOfDay(window.to) };
}

function nextDayKey(dayKey: WeekdayKey): WeekdayKey {
  return String((Number(dayKey) % 7) + 1) as WeekdayKey;
}

// True when a usual shift on that weekday sits inside one weekly pattern. A shift past midnight has its
// second part checked against the next weekday of the same pattern.
export function standingShiftFitsPattern(days: WeekAvailability, dayKey: WeekdayKey, times: StandingTemplateTimes): boolean {
  const start = minuteOfDay(times.startTime);
  const end = minuteOfDay(times.endTime);
  const pastMidnight = end <= start;
  const first = windowMinutes(days, dayKey);
  if (first === null || start < first.from || (pastMidnight ? MINUTES_IN_DAY : end) > first.to) return false;
  if (pastMidnight && end > 0) {
    const second = windowMinutes(days, nextDayKey(dayKey));
    if (second === null || second.from > 0 || end > second.to) return false;
  }
  return true;
}

// For the Standing shifts tab: every usual shift that clashes with the availability in force today, or with
// an approved change that starts later. A weekly habit, so this looks at weekdays, not real dates.
// A deleted template or a person with nothing on record gets no note.
export function standingAvailabilityNotes(input: {
  today: string;
  staff: ReadonlyArray<AvailabilityPerson & { standingShifts: StandingShifts | null | undefined }>;
  templates: ReadonlyMap<string, StandingTemplateTimes>;
  availability: readonly AvailabilityPattern[];
  awardCode: string | null;
}): StandingAvailabilityNote[] {
  const notes: StandingAvailabilityNote[] = [];
  for (const member of input.staff) {
    const own = input.availability
      .filter((pattern) => pattern.staffId === member.staffId)
      .sort((left, right) => left.effectiveFrom.localeCompare(right.effectiveFrom));
    // The pattern in force today, then each approved change still to come, in date order
    const current = own.filter((pattern) => pattern.effectiveFrom <= input.today).at(-1);
    const relevant = [...(current ? [current] : []), ...own.filter((pattern) => pattern.effectiveFrom > input.today)];
    if (relevant.length === 0) continue;
    const pattern = normalizeStandingShifts(member.standingShifts);
    const severity = availabilityIsMustFix(member.employmentType, input.awardCode) ? "mustFix" : "check";
    for (const dayKey of WEEKDAY_KEYS) {
      const templateId = pattern[dayKey];
      const times = templateId === null ? undefined : input.templates.get(templateId);
      if (!times) continue;
      const clash = relevant.find((candidate) => !standingShiftFitsPattern(candidate.days, dayKey, times));
      if (!clash) continue;
      notes.push({
        staffId: member.staffId,
        dayKey,
        severity,
        fromDate: clash.effectiveFrom > input.today ? clash.effectiveFrom : null,
      });
    }
  }
  return notes;
}

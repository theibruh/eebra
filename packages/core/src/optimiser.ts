// The roster optimiser (Ticket 9): suggests the cheapest roster it can find for one store's week that
// meets the store's opening hours cover. A plain search, no AI. Pure and deterministic, so it runs in the
// browser (in a web worker on the roster page) and gives the same answer for the same week every time.
//
// How it works:
// 1. Part timers' standing shifts (their agreed hours) go into empty cells first, like Fill does.
// 2. Cover gaps are filled one shift at a time, always picking the person and shift with the lowest
//    extra wage cost per minute of gap it covers. Wage costs come from the real wage engine (costRosterWeek),
//    one person at a time, so every penalty, overtime and minimum shift rule is priced exactly.
// 3. Then it tries to drop shifts that aren't needed for cover and to swap a shift for a cheaper one,
//    keeping only changes that are strictly cheaper and leave cover no worse.
//
// What it never does: touch today or a past day, touch a locked week, change a sick call or a cover shift,
// put someone on approved or waiting time off, on their rostered day off, outside their approved
// availability, past their max weekly hours, over one of their own shifts, or add a roster rule the award
// says must not be broken. People Eebra can't cost are never added, and their shifts are never moved.
// By default every shift already on the roster is kept; with rearrange on it may also drop or swap draft
// shifts, but never a part timer's agreed shift or a shift with a tick the manager set.

import type { CalendarDate } from "./awards/award-types.ts";
import { checkDayCover, type DayCover } from "./cover-check.ts";
import { costRosterWeek, type RosterCostPerson, type RosterCostShift, type RosterCostStore } from "./roster-cost.ts";
import { checkRosterRules } from "./roster-rules.ts";
import { addDays, isWithinWeek, weekDates } from "./roster-week.ts";
import { isWorkedShift } from "./shift-absence.ts";
import { MINUTES_PER_DAY, measureShift, minuteOfDay } from "./shift-math.ts";
import { normalizeStandingShifts, weekdayKeyOf } from "./standing-shifts.ts";
import { shiftInsideAvailability, type AvailabilityPattern } from "./staff-availability.ts";
import { timeOffOn, type TimeOffItem } from "./staff-requests.ts";
import { dayOffPatternThatCounts, isDayOffOn } from "./staff-wage-settings.ts";

export interface OptimiserTemplate {
  templateId: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
}

export interface OptimiserPerson extends RosterCostPerson {
  // The manager's own limit on the person's weekly hours, null for none
  maxWeeklyHours: number | null;
}

// A shift in the week being optimised
export interface OptimiserShift extends RosterCostShift {
  // Null only for an odd record without one; such a shift is never moved
  templateId: string | null;
  // Set on a shift covering someone's sick call
  coversStaffId?: string | null;
}

export interface OptimiserInput {
  store: RosterCostStore;
  weekStart: CalendarDate;
  // The browser's today. Only days after it are changed.
  today: CalendarDate;
  locked: boolean;
  people: OptimiserPerson[];
  templates: OptimiserTemplate[];
  // This week's shifts, sick calls included
  shifts: OptimiserShift[];
  // Shifts from three weeks before to the end of the week after, outside this week
  nearbyShifts: RosterCostShift[];
  // Approved and waiting time off touching the week
  timeOff: readonly TimeOffItem[];
  // Approved availability patterns
  availability: readonly AvailabilityPattern[];
  // Let it drop or swap shifts already in the draft. Off by default.
  rearrange?: boolean;
  // Put part timers' standing shifts in first. On by default.
  useStandingShifts?: boolean;
  // How many wage engine runs it may make before stopping with what it has, so a big store never
  // freezes the page. Counted, not timed, so the answer is the same on a fast or slow device.
  maxCostChecks?: number;
}

export type OptimiserChangeKind = "add" | "remove" | "replace";

// Why a change was made, for the preview
// standing: a part timer's agreed shift; cover: fills a cover gap; notNeeded: dropped, cover holds without it;
// cheaper: swapped for a cheaper shift that covers as well
export type OptimiserChangeWhy = "standing" | "cover" | "notNeeded" | "cheaper";

export interface OptimiserChange {
  kind: OptimiserChangeKind;
  staffId: string;
  date: CalendarDate;
  // The new template, null for a remove
  templateId: string | null;
  // The template in the draft, null for an add
  previousTemplateId: string | null;
  // The times of the shift in the draft, as saved (its template may have changed since), null for an add
  previousTimes: { startTime: string; endTime: string } | null;
  why: OptimiserChangeWhy;
}

export type OptimiserStatus = "ok" | "locked" | "noAward" | "noOpeningHours" | "noTemplates" | "noStaff" | "noDaysLeft";

export interface OptimiserDayCover {
  date: CalendarDate;
  cover: DayCover;
}

export interface OptimiserTotals {
  weekCents: number;
  superCents: number;
}

export interface OptimiserResult {
  status: OptimiserStatus;
  // In date order, then by person
  changes: OptimiserChange[];
  before: OptimiserTotals;
  after: OptimiserTotals;
  // Open days at or after the first day it may change, still short or with nobody on after the changes
  gapsBefore: OptimiserDayCover[];
  gapsLeft: OptimiserDayCover[];
  // People it could not use because Eebra can't cost them
  notCostable: string[];
  // True when it ran out of wage engine runs before it finished looking
  stoppedEarly: boolean;
  costChecks: number;
}

export const OPTIMISER_DEFAULT_COST_CHECKS = 8000;

interface Evaluation {
  version: number;
  ok: boolean;
  // Change in the person's wages plus super, in cents
  deltaCents: number;
  // Adds a roster rule warning that only needs checking (never one that must be fixed)
  addsCheck: boolean;
}

interface CellOrigin {
  why: OptimiserChangeWhy;
}

function cellOf(date: CalendarDate, staffId: string): string {
  return `${date}|${staffId}`;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

class OutOfChecks extends Error {}

export function optimiseRoster(input: OptimiserInput): OptimiserResult {
  const { store, weekStart, today } = input;
  const rearrange = input.rearrange === true;
  const useStanding = input.useStandingShifts !== false;
  const maxChecks = input.maxCostChecks ?? OPTIMISER_DEFAULT_COST_CHECKS;
  const days = weekDates(weekStart);
  const editableDays = days.filter((date) => date > today);
  const templates = [...input.templates].sort((left, right) => compareText(left.templateId, right.templateId));
  const templateById = new Map(templates.map((template) => [template.templateId, template]));
  const templatePaidMinutes = new Map(
    templates.map((template) => [template.templateId, measureShift(template.startTime, template.endTime, template.unpaidBreakMinutes).paidMinutes]),
  );
  const people = [...input.people].sort((left, right) => compareText(left.staffId, right.staffId));
  const personById = new Map(people.map((person) => [person.staffId, person]));

  // Shifts outside this week, by person, for the wage engine and the roster rules
  const nearbyByPerson = new Map<string, RosterCostShift[]>();
  for (const shift of input.nearbyShifts) {
    if (isWithinWeek(shift.date, weekStart)) continue;
    const list = nearbyByPerson.get(shift.staffId) ?? [];
    list.push(shift);
    nearbyByPerson.set(shift.staffId, list);
  }
  // The night before the week, for cover on its first morning
  const dayBefore = addDays(weekStart, -1);
  // Shifts of people no longer on the team are left out, as on the roster page
  const overnightBefore = input.nearbyShifts.filter((shift) => shift.date === dayBefore && isWorkedShift(shift) && personById.has(shift.staffId));

  // The working state: this week's shifts by cell
  const original = new Map<string, OptimiserShift>();
  for (const shift of input.shifts) {
    if (isWithinWeek(shift.date, weekStart)) original.set(cellOf(shift.date, shift.staffId), shift);
  }
  const state = new Map(original);
  const origins = new Map<string, CellOrigin>();

  const allShifts = () => [...state.values(), ...[...nearbyByPerson.values()].flat()];
  const totalsOf = (shifts: RosterCostShift[]): OptimiserTotals => {
    if (store.awardCode === null || store.jurisdiction === null) return { weekCents: 0, superCents: 0 };
    const cost = costRosterWeek({ store, weekStart, people, shifts, templatePaidMinutes });
    return { weekCents: cost.weekCents, superCents: cost.superCents };
  };

  const openHours = (date: CalendarDate) => store.openingHours?.[weekdayKeyOf(date)] ?? null;
  const firstChangeDay = editableDays[0] ?? null;
  const coverList = (): OptimiserDayCover[] => {
    if (!store.openingHours || firstChangeDay === null) return [];
    return days.flatMap((date) => {
      if (date < firstChangeDay) return [];
      const cover = checkDayCover(openHours(date), workedOn(date), workedOn(addDays(date, -1)));
      return cover.status === "short" || cover.status === "uncovered" ? [{ date, cover }] : [];
    });
  };
  const workedOn = (date: CalendarDate): RosterCostShift[] => {
    if (date === dayBefore) return overnightBefore;
    const found: RosterCostShift[] = [];
    for (const shift of state.values()) if (shift.date === date && isWorkedShift(shift)) found.push(shift);
    return found;
  };

  const before = totalsOf(allShifts());
  const gapsBefore = coverList();
  const finish = (status: OptimiserStatus, notCostable: string[], stoppedEarly: boolean, costChecks: number): OptimiserResult => ({
    status,
    changes: status === "ok" ? changesBetween(original, state, origins) : [],
    before,
    after: status === "ok" ? totalsOf(allShifts()) : before,
    gapsBefore,
    gapsLeft: status === "ok" ? coverList() : gapsBefore,
    notCostable,
    stoppedEarly,
    costChecks,
  });

  if (input.locked) return finish("locked", [], false, 0);
  if (store.awardCode === null || store.jurisdiction === null) return finish("noAward", [], false, 0);
  if (!store.openingHours) return finish("noOpeningHours", [], false, 0);
  if (people.length === 0) return finish("noStaff", [], false, 0);
  if (templates.length === 0) return finish("noTemplates", [], false, 0);
  if (editableDays.length === 0) return finish("noDaysLeft", [], false, 0);
  const awardCode = store.awardCode;

  // Who can be costed at all
  const baseline = costRosterWeek({ store, weekStart, people, shifts: allShifts(), templatePaidMinutes });
  const costable = new Set(baseline.people.filter((entry) => entry.status === "costed").map((entry) => entry.staffId));
  const notCostable = people.filter((person) => !costable.has(person.staffId)).map((person) => person.staffId);
  const usable = people.filter((person) => costable.has(person.staffId) && person.employmentType !== null);

  let costChecks = 0;
  let stoppedEarly = false;
  let versionCounter = 0;
  const versions = new Map<string, number>();
  const bump = (staffId: string) => versions.set(staffId, ++versionCounter);
  for (const person of people) bump(person.staffId);

  const personShifts = (staffId: string): RosterCostShift[] => {
    const list: RosterCostShift[] = [];
    for (const shift of state.values()) if (shift.staffId === staffId) list.push(shift);
    return [...list, ...(nearbyByPerson.get(staffId) ?? [])];
  };

  // Wages plus super for one person as the state stands, cached until their shifts change
  const personCostCache = new Map<string, { version: number; cents: number }>();
  const personCost = (person: OptimiserPerson): number => {
    const version = versions.get(person.staffId)!;
    const cached = personCostCache.get(person.staffId);
    if (cached && cached.version === version) return cached.cents;
    const cents = costOne(person, personShifts(person.staffId));
    personCostCache.set(person.staffId, { version, cents });
    return cents;
  };
  const costOne = (person: OptimiserPerson, shifts: RosterCostShift[]): number => {
    if (costChecks >= maxChecks) throw new OutOfChecks();
    costChecks += 1;
    const cost = costRosterWeek({ store, weekStart, people: [person], shifts, templatePaidMinutes });
    const entry = cost.people[0];
    if (!entry || entry.status !== "costed") return Number.POSITIVE_INFINITY;
    return entry.totalCents + entry.superCents;
  };

  // Roster rule warnings for one person, as keys, cached until their shifts change
  const ruleCache = new Map<string, { version: number; mustFix: Set<string>; check: Set<string> }>();
  const ruleKeysOf = (person: OptimiserPerson, shifts: RosterCostShift[]) => {
    const worked = shifts.filter(isWorkedShift);
    const mustFix = new Set<string>();
    const check = new Set<string>();
    // This week, and next week too, since a late Sunday shift can break a rule on next Monday (rest, days in a row)
    for (const [label, start] of [["this", weekStart], ["next", addDays(weekStart, 7)]] as const) {
      const warnings = checkRosterRules({ awardCode, weekStart: start, people: [person], shifts: worked });
      for (const warning of warnings) {
        // The text carries the counts ("1 day off", "6 days in a row"), so a rule already broken that gets
        // worse reads as a new warning, even when it has no date or is flagged on a run's first day only
        const key = `${label}|${warning.date ?? "week"}|${warning.kind}|${warning.text}`;
        (warning.severity === "mustFix" ? mustFix : check).add(key);
      }
    }
    return { mustFix, check };
  };
  const currentRules = (person: OptimiserPerson) => {
    const version = versions.get(person.staffId)!;
    const cached = ruleCache.get(person.staffId);
    if (cached && cached.version === version) return cached;
    const found = { version, ...ruleKeysOf(person, personShifts(person.staffId)) };
    ruleCache.set(person.staffId, found);
    return found;
  };

  const weekPaidMinutes = (staffId: string): number => {
    let total = 0;
    for (const shift of state.values()) {
      if (shift.staffId === staffId && isWorkedShift(shift)) {
        total += measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes).paidMinutes;
      }
    }
    return total;
  };

  // Absolute minutes, so shifts on neighbouring days can be compared
  const spanOf = (shift: { date: CalendarDate; startTime: string; endTime: string }) => {
    const base = (Date.parse(`${shift.date}T00:00:00Z`) / 86_400_000) * MINUTES_PER_DAY;
    const start = minuteOfDay(shift.startTime);
    let end = minuteOfDay(shift.endTime);
    if (end <= start) end += MINUTES_PER_DAY;
    return { from: base + start, to: base + end };
  };
  const overlapsOwnShift = (staffId: string, date: CalendarDate, template: OptimiserTemplate): boolean => {
    const span = spanOf({ date, startTime: template.startTime, endTime: template.endTime });
    for (const near of [addDays(date, -1), addDays(date, 1)]) {
      const others = isWithinWeek(near, weekStart)
        ? [state.get(cellOf(near, staffId))].filter((shift): shift is OptimiserShift => !!shift)
        : (nearbyByPerson.get(staffId) ?? []).filter((shift) => shift.date === near);
      for (const other of others) {
        if (!isWorkedShift(other)) continue;
        const otherSpan = spanOf(other);
        if (otherSpan.from < span.to && span.from < otherSpan.to) return true;
      }
    }
    return false;
  };

  // The quick checks that need no wage engine run: may this person work this template on this day at all
  const allowed = (person: OptimiserPerson, date: CalendarDate, template: OptimiserTemplate): boolean => {
    if (date <= today || !isWithinWeek(date, weekStart) || openHours(date) === null) return false;
    if (state.has(cellOf(date, person.staffId))) return false;
    if (isDayOffOn(dayOffPatternThatCounts(awardCode, person.employmentType, person.dayOffPattern), date)) return false;
    if (timeOffOn(input.timeOff, person.staffId, date) !== null) return false;
    const span = measureShift(template.startTime, template.endTime, template.unpaidBreakMinutes);
    if (span.crossesMidnight && timeOffOn(input.timeOff, person.staffId, addDays(date, 1)) !== null) return false;
    if (
      !shiftInsideAvailability(
        { staffId: person.staffId, date, startTime: template.startTime, endTime: template.endTime },
        input.availability,
      )
    ) {
      return false;
    }
    if (person.maxWeeklyHours !== null && weekPaidMinutes(person.staffId) + span.paidMinutes > person.maxWeeklyHours * 60) return false;
    return !overlapsOwnShift(person.staffId, date, template);
  };

  const newShift = (person: OptimiserPerson, date: CalendarDate, template: OptimiserTemplate): OptimiserShift => ({
    staffId: person.staffId,
    date,
    templateId: template.templateId,
    startTime: template.startTime,
    endTime: template.endTime,
    unpaidBreakMinutes: template.unpaidBreakMinutes,
  });

  // What adding the shift does to the person's cost and roster rules, cached until their shifts change
  const evalCache = new Map<string, Evaluation>();
  const evaluateAdd = (person: OptimiserPerson, date: CalendarDate, template: OptimiserTemplate): Evaluation => {
    const version = versions.get(person.staffId)!;
    const key = `${person.staffId}|${date}|${template.templateId}`;
    const cached = evalCache.get(key);
    if (cached && cached.version === version) return cached;
    let evaluation: Evaluation = { version, ok: false, deltaCents: 0, addsCheck: false };
    if (allowed(person, date, template)) {
      const shifts = [...personShifts(person.staffId), newShift(person, date, template)];
      const rulesBefore = currentRules(person);
      const rulesAfter = ruleKeysOf(person, shifts);
      // A run of too many days in a row is flagged once, on its first day in the week, so a run that was already
      // too long reads the same when it grows. Asking from the new shift's day flags that day if it joins such a run.
      const joinsLongRun = checkRosterRules({ awardCode, weekStart, people: [person], shifts: shifts.filter(isWorkedShift), fromDate: date }).some(
        (warning) => warning.severity === "mustFix" && warning.kind === "tooManyDaysInARow" && warning.date === date,
      );
      const addsMustFix = joinsLongRun || [...rulesAfter.mustFix].some((rule) => !rulesBefore.mustFix.has(rule));
      if (!addsMustFix) {
        const deltaCents = costOne(person, shifts) - personCost(person);
        if (Number.isFinite(deltaCents)) {
          evaluation = {
            version,
            ok: true,
            deltaCents,
            addsCheck: [...rulesAfter.check].some((rule) => !rulesBefore.check.has(rule)),
          };
        }
      }
    }
    evalCache.set(key, evaluation);
    return evaluation;
  };

  // Cover shortfall of a day in person minutes: each minute open counts the people missing below minimum
  const dayShortfall = (date: CalendarDate, extra: RosterCostShift | null, without: string | null): number => {
    const hours = openHours(date);
    if (!hours || !isWithinWeek(date, weekStart)) return 0;
    const open = minuteOfDay(hours.open);
    const close = minuteOfDay(hours.close);
    const spans: Array<{ from: number; to: number }> = [];
    const keep = (from: number, to: number) => {
      const clippedFrom = Math.max(from, open);
      const clippedTo = Math.min(to, close);
      if (clippedTo > clippedFrom) spans.push({ from: clippedFrom, to: clippedTo });
    };
    const consider = (shift: RosterCostShift, previousDay: boolean) => {
      if (without !== null && shift.date !== dayBefore && cellOf(shift.date, shift.staffId) === without) return;
      const start = minuteOfDay(shift.startTime);
      let end = minuteOfDay(shift.endTime);
      if (end <= start) end += MINUTES_PER_DAY;
      if (previousDay) {
        if (end > MINUTES_PER_DAY) keep(0, end - MINUTES_PER_DAY);
      } else {
        keep(start, end);
      }
    };
    for (const shift of workedOn(date)) consider(shift, false);
    for (const shift of workedOn(addDays(date, -1))) consider(shift, true);
    if (extra) {
      if (extra.date === date) consider(extra, false);
      else if (extra.date === addDays(date, -1)) consider(extra, true);
    }
    const edges = new Set<number>([open, close]);
    for (const span of spans) {
      edges.add(span.from);
      edges.add(span.to);
    }
    const sorted = [...edges].sort((left, right) => left - right);
    let shortfall = 0;
    for (let index = 0; index + 1 < sorted.length; index++) {
      const from = sorted[index]!;
      const to = sorted[index + 1]!;
      if (from < open || to > close) continue;
      const on = spans.filter((span) => span.from <= from && span.to >= to).length;
      if (on < hours.minStaff) shortfall += (hours.minStaff - on) * (to - from);
    }
    return shortfall;
  };
  // True when some of the shift falls inside opening hours, on its day or past midnight into the next
  const touchesOpenHours = (shift: RosterCostShift): boolean => {
    const start = minuteOfDay(shift.startTime);
    let end = minuteOfDay(shift.endTime);
    if (end <= start) end += MINUTES_PER_DAY;
    const sameDay = openHours(shift.date);
    if (sameDay && Math.min(end, minuteOfDay(sameDay.close)) > Math.max(start, minuteOfDay(sameDay.open))) return true;
    const next = openHours(addDays(shift.date, 1));
    return !!next && end > MINUTES_PER_DAY && Math.min(end - MINUTES_PER_DAY, minuteOfDay(next.close)) > minuteOfDay(next.open);
  };
  // The shortfall on the shift's day and the next (a shift past midnight covers the next morning)
  const shortfallAround = (date: CalendarDate, extra: RosterCostShift | null, without: string | null) =>
    dayShortfall(date, extra, without) + dayShortfall(addDays(date, 1), extra, without);

  const place = (shift: OptimiserShift, why: OptimiserChangeWhy) => {
    const cell = cellOf(shift.date, shift.staffId);
    state.set(cell, shift);
    origins.set(cell, { why });
    bump(shift.staffId);
  };
  const lift = (cell: string, why: OptimiserChangeWhy) => {
    const shift = state.get(cell);
    if (!shift) return;
    state.delete(cell);
    origins.set(cell, { why });
    bump(shift.staffId);
  };

  try {
    // 1. Part timers' agreed shifts
    if (useStanding) {
      for (const person of usable) {
        if (person.employmentType !== "partTime") continue;
        const pattern = normalizeStandingShifts(person.standingShifts);
        for (const date of editableDays) {
          const templateId = pattern[weekdayKeyOf(date)];
          const template = templateId ? templateById.get(templateId) : undefined;
          if (!template) continue;
          const evaluation = evaluateAdd(person, date, template);
          if (evaluation.ok) place(newShift(person, date, template), "standing");
        }
      }
    }

    // 2. Fill cover gaps, cheapest per minute covered first
    const coverDays = editableDays.filter((date) => openHours(date) !== null || openHours(addDays(date, 1)) !== null);
    for (;;) {
      let best: { person: OptimiserPerson; date: CalendarDate; template: OptimiserTemplate; evaluation: Evaluation; gain: number } | null = null;
      const shortfallNow = new Map<CalendarDate, number>();
      for (const date of coverDays) shortfallNow.set(date, shortfallAround(date, null, null));
      for (const date of coverDays) {
        if (shortfallNow.get(date) === 0) continue;
        for (const template of templates) {
          // The gain is the same for anyone, so work it out once per template
          const probe = { staffId: "", date, startTime: template.startTime, endTime: template.endTime, unpaidBreakMinutes: 0 };
          const gain = shortfallNow.get(date)! - shortfallAround(date, probe, null);
          if (gain <= 0) continue;
          for (const person of usable) {
            if (state.has(cellOf(date, person.staffId))) continue;
            const evaluation = evaluateAdd(person, date, template);
            if (!evaluation.ok) continue;
            if (best === null || better({ evaluation, gain, person, date, template }, best)) {
              best = { person, date, template, evaluation, gain };
            }
          }
        }
      }
      if (best === null) break;
      place(newShift(best.person, best.date, best.template), "cover");
    }

    // 3. Drop shifts cover doesn't need, then swap shifts for cheaper ones, while it keeps saving
    const movable = (cell: string): boolean => {
      const shift = state.get(cell);
      if (!shift || shift.date <= today || !isWorkedShift(shift) || shift.coversStaffId) return false;
      const person = personById.get(shift.staffId);
      if (!person || !costable.has(person.staffId)) return false;
      const origin = origins.get(cell);
      if (origin) return origin.why === "cover" || origin.why === "cheaper";
      if (!rearrange || shift.templateId === null) return false;
      if (shift.extraHoursAgreed || shift.noSchoolToday || shift.dayOffMoved) return false;
      // A shift wholly outside opening hours (stocktake, setting up before open) is there for a reason cover can't see
      if (!touchesOpenHours(shift)) return false;
      // A part timer's agreed shift stays
      if (person.employmentType === "partTime" && normalizeStandingShifts(person.standingShifts)[weekdayKeyOf(shift.date)] === shift.templateId) {
        return false;
      }
      return true;
    };
    const savingWithout = (cell: string): number => {
      const shift = state.get(cell)!;
      const person = personById.get(shift.staffId)!;
      return personCost(person) - costOne(person, personShifts(person.staffId).filter((other) => other !== shift));
    };

    for (let round = 0; round < 50; round++) {
      let changed = false;

      // Drops, biggest saving first
      const drops = [...state.keys()]
        .filter(movable)
        .sort(compareText)
        .flatMap((cell) => {
          const shift = state.get(cell)!;
          if (shortfallAround(shift.date, null, cell) > shortfallAround(shift.date, null, null)) return [];
          const saving = savingWithout(cell);
          return saving > 0 ? [{ cell, saving }] : [];
        })
        .sort((left, right) => right.saving - left.saving || compareText(left.cell, right.cell));
      for (const drop of drops) {
        const shift = state.get(drop.cell);
        if (!shift || !movable(drop.cell)) continue;
        // Earlier drops may have changed things, so check again
        if (shortfallAround(shift.date, null, drop.cell) > shortfallAround(shift.date, null, null)) continue;
        if (savingWithout(drop.cell) <= 0) continue;
        lift(drop.cell, "notNeeded");
        changed = true;
      }

      // Swaps: take one shift out, put the cheapest shift in that covers at least as well, if that is cheaper
      for (const cell of [...state.keys()].filter(movable).sort(compareText)) {
        const shift = state.get(cell);
        if (!shift || !movable(cell)) continue;
        const nextDate = addDays(shift.date, 1);
        const coverDay = dayShortfall(shift.date, null, null);
        const coverNext = dayShortfall(nextDate, null, null);
        const owner = personById.get(shift.staffId)!;
        const saving = savingWithout(cell);
        const origin = origins.get(cell);
        // Take it out for now, so candidates are judged on the week without it
        state.delete(cell);
        bump(owner.staffId);
        let swap: { person: OptimiserPerson; template: OptimiserTemplate; net: number } | null = null;
        try {
          for (const template of templates) {
            const probe = { staffId: "", date: shift.date, startTime: template.startTime, endTime: template.endTime, unpaidBreakMinutes: 0 };
            // Neither day may end up worse covered, so a swap never moves a gap from one morning to another
            if (dayShortfall(shift.date, probe, null) > coverDay || dayShortfall(nextDate, probe, null) > coverNext) continue;
            for (const person of usable) {
              if (person.staffId === owner.staffId && template.templateId === shift.templateId) continue;
              const evaluation = evaluateAdd(person, shift.date, template);
              // A swap never brings in a new rule to check
              if (!evaluation.ok || evaluation.addsCheck) continue;
              const net = evaluation.deltaCents - saving;
              if (net >= 0) continue;
              if (
                swap === null ||
                net < swap.net ||
                (net === swap.net && compareText(`${person.staffId}|${template.templateId}`, `${swap.person.staffId}|${swap.template.templateId}`) < 0)
              ) {
                swap = { person, template, net };
              }
            }
          }
        } finally {
          state.set(cell, shift);
          if (origin) origins.set(cell, origin);
          else origins.delete(cell);
          bump(owner.staffId);
        }
        if (swap === null) continue;
        lift(cell, "cheaper");
        place(newShift(swap.person, shift.date, swap.template), "cheaper");
        changed = true;
      }
      if (!changed) break;
    }
  } catch (caught) {
    if (!(caught instanceof OutOfChecks)) throw caught;
    stoppedEarly = true;
  }

  return finish("ok", notCostable, stoppedEarly, costChecks);
}

// Which of two cover candidates to prefer: one that adds no "check" warning, then the lowest cost per
// minute of shortfall covered, then the bigger cover, then a fixed order so the answer never wobbles
function better(
  left: { evaluation: Evaluation; gain: number; person: { staffId: string }; date: string; template: { templateId: string } },
  right: { evaluation: Evaluation; gain: number; person: { staffId: string }; date: string; template: { templateId: string } },
): boolean {
  if (left.evaluation.addsCheck !== right.evaluation.addsCheck) return !left.evaluation.addsCheck;
  const leftRate = left.evaluation.deltaCents / left.gain;
  const rightRate = right.evaluation.deltaCents / right.gain;
  if (leftRate !== rightRate) return leftRate < rightRate;
  if (left.gain !== right.gain) return left.gain > right.gain;
  const leftKey = `${left.date}|${left.person.staffId}|${left.template.templateId}`;
  const rightKey = `${right.date}|${right.person.staffId}|${right.template.templateId}`;
  return compareText(leftKey, rightKey) < 0;
}

function changesBetween(
  original: ReadonlyMap<string, OptimiserShift>,
  final: ReadonlyMap<string, OptimiserShift>,
  origins: ReadonlyMap<string, CellOrigin>,
): OptimiserChange[] {
  const cells = new Set([...original.keys(), ...final.keys()]);
  const changes: OptimiserChange[] = [];
  for (const cell of cells) {
    const was = original.get(cell);
    const now = final.get(cell);
    if (was === now) continue;
    const origin = origins.get(cell);
    if (was && now) {
      // The same shift as saved (a saved copy that no longer matches its template counts as different)
      if (was.templateId === now.templateId && was.startTime === now.startTime && was.endTime === now.endTime && was.unpaidBreakMinutes === now.unpaidBreakMinutes) continue;
      changes.push({ kind: "replace", staffId: now.staffId, date: now.date, templateId: now.templateId, previousTemplateId: was.templateId, previousTimes: { startTime: was.startTime, endTime: was.endTime }, why: "cheaper" });
    } else if (now) {
      changes.push({ kind: "add", staffId: now.staffId, date: now.date, templateId: now.templateId, previousTemplateId: null, previousTimes: null, why: origin?.why === "standing" || origin?.why === "cheaper" ? origin.why : "cover" });
    } else if (was) {
      changes.push({ kind: "remove", staffId: was.staffId, date: was.date, templateId: null, previousTemplateId: was.templateId, previousTimes: { startTime: was.startTime, endTime: was.endTime }, why: origin?.why === "cheaper" ? "cheaper" : "notNeeded" });
    }
  }
  return changes.sort((left, right) => compareText(left.date, right.date) || compareText(left.staffId, right.staffId));
}

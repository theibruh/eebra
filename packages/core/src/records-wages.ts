import { localMomentIn } from "./kiosk.ts";
import type { RosterCostPerson } from "./roster-cost.ts";
import { addDays } from "./roster-week.ts";
import { rosteredSideOfWeek, type RosteredWeek } from "./rostered-side.ts";
import { formatClockTime, measureShift } from "./shift-math.ts";
import type { RecordsPeriod, StoreRecordsDays, StoreRecordsStart } from "./store-records.ts";
import { costReportWeeks, payrollExport, summarisePeriod, weeksCovering, type ExportRow, type PersonPeriodCost } from "./wage-report.ts";

// The wage estimates in a store's records file, worked out from the records already read for it, by the same code as the
// Reports page. One week at a time, so years of them never freeze the page. Kept apart from store-records.ts because it
// brings the award rates with it. Nothing here is what anyone was really paid.

export interface RecordsWageWeek {
  weekStart: string;
  people: PersonPeriodCost[];
  // Clocked hours by day and pay type, for a finished week
  rows: ExportRow[];
  // Its clocked side would lean on shifts nobody has worked yet, so it is left out
  unfinished: boolean;
  // Something to know about one person's week, by staff id
  notes: Record<string, string>;
}

// The engine looks 3 weeks back and 1 ahead, like the report's own read (rostered-weeks.ts)
const DAYS_BEFORE = 21;
const DAYS_AFTER = 7;

// Rounding leaves a cent or two over on many days. A payroll file needs it on a line of its own, but here it goes into the
// day's biggest line, so the sheet still adds up without a line about one cent under nearly every shift. Real adjustments stay.
const ROUNDING_CENTS = 2;

export function tidyRows(rows: readonly ExportRow[]): ExportRow[] {
  const kept = rows.map((row) => ({ ...row, note: row.note.replace(/\b([01]\d|2[0-4]):[0-5]\d\b/g, (time) => formatClockTime(time)) }));
  return kept.filter((row) => {
    if (row.kind !== "adjustment" || row.amountCents === null || Math.abs(row.amountCents) > ROUNDING_CENTS) return true;
    const biggest = kept
      .filter((other) => other.staffId === row.staffId && other.date === row.date && other.estimateCents !== null)
      .reduce<ExportRow | null>((most, other) => (most === null || other.estimateCents! > most.estimateCents! ? other : most), null);
    if (!biggest) return true;
    biggest.estimateCents! += row.amountCents;
    return false;
  });
}

export async function recordsWages(start: StoreRecordsStart, days: readonly StoreRecordsDays[], period: RecordsPeriod | null, afterWeek: (done: number, of: number) => Promise<void> | void = () => {}): Promise<RecordsWageWeek[] | null> {
  // Without a state and an award there is nothing to cost with
  if (!start.wages || !start.wages.store.awardCode || !start.wages.store.jurisdiction || !start.timeZone || !period) return null;
  const { store, people, formerPeople } = start.wages;
  const zone = start.timeZone;
  const nowMillis = Date.parse(start.serverTime);
  const today = localMomentIn(zone, nowMillis).date;

  const sides = new Map<string, RosteredWeek>();
  for (const week of days.flatMap((one) => one.weeks)) {
    sides.set(week.weekStart, rosteredSideOfWeek(week.weekStart, { status: week.status, ...(week.published ? { published: { at: "", shifts: week.published } } : {}) }, week.draft));
  }
  const clock = days.flatMap((one) => one.clock);
  const clockByDay = new Map<string, typeof clock>();
  for (const one of clock) clockByDay.set(one.record.date, [...(clockByDay.get(one.record.date) ?? []), one]);
  const templatePaidMinutes = new Map(start.shiftTemplates.map((one) => [one.templateId, measureShift(one.startTime, one.endTime, one.unpaidBreakMinutes).paidMinutes]));

  // Every week that touches the period and has begun. Weeks with nothing in them are left out below.
  const addedOn = new Map([...start.staff, ...start.formerStaff.flatMap(({ staffId, details }) => (details ? [{ staffId, createdAt: details.createdAt }] : []))].map((one) => [one.staffId, localMomentIn(zone, Date.parse(one.createdAt)).date]));
  const former = new Set(formerPeople.map((person) => person.staffId));
  const weekStarts = weeksCovering(period, store.weekStartDay).filter((weekStart) => weekStart <= today);

  const found: RecordsWageWeek[] = [];
  for (const [index, weekStart] of weekStarts.entries()) {
    const weekEnd = addDays(weekStart, 6);
    const near = [...sides].filter(([other]) => other >= addDays(weekStart, -DAYS_BEFORE) && other <= addDays(weekStart, DAYS_AFTER)).map(([, side]) => side);
    const entries = Array.from({ length: 9 }, (_unused, day) => clockByDay.get(addDays(weekStart, day - 1)) ?? []).flat();
    const here = new Set([...(sides.get(weekStart)?.shifts ?? []).map((shift) => shift.staffId), ...entries.filter((one) => one.record.date >= weekStart && one.record.date <= weekEnd).map((one) => one.record.staffId)]);
    if (here.size > 0) {
      // With no start date saved, they began when they were added, so guaranteed hours never reach back before that
      const beganOn = (person: RosterCostPerson) => person.startDate ?? addedOn.get(person.staffId) ?? null;
      const began = (person: RosterCostPerson) => here.has(person.staffId) || (beganOn(person) ?? "") <= weekEnd;
      // Weekly amounts sit on the week's last day, which can be after the last day anything was saved
      const toTheEnd = start.lastDay !== null && period.to >= start.lastDay;
      const range = { from: weekStart > period.from ? weekStart : period.from, to: weekEnd < period.to || toTheEnd ? weekEnd : period.to };
      const weeks = costReportWeeks({
        store,
        // Someone deleted counts only in weeks they were rostered or clocked, not in the ones after they left
        people: [...people.filter(began), ...formerPeople.filter((person) => here.has(person.staffId))],
        shifts: near.flatMap((side) => side.shifts),
        rosterTicks: near.flatMap((side) => [...side.shifts, ...side.notPublished]),
        rosterWeeks: near.map((side) => side.info),
        templatePaidMinutes,
        zone,
        records: entries.map((one) => one.record),
        decisions: entries.flatMap((one) => one.decisions),
        nowMillis,
        weekStarts: [weekStart],
      });
      const unfinished = !weeks[0]!.finished;
      // Which day someone left isn't known, so a first or last week paid up to the guaranteed hours says it may be too much
      const notes: Record<string, string> = {};
      for (const person of [...people, ...formerPeople]) {
        const cost = [weeks[0]!.rostered, weeks[0]!.clocked?.cost].flatMap((side) => side?.people.find((one) => one.staffId === person.staffId) ?? []);
        if (!cost.some((one) => one.status === "costed" && one.result.guaranteedHoursShortfall)) continue;
        const firstDay = beganOn(person);
        if (firstDay !== null && firstDay > weekStart && firstDay <= weekEnd) notes[person.staffId] = "They started part way through this week, so the guaranteed hours in it may be too much";
        else if (former.has(person.staffId)) notes[person.staffId] = "Includes guaranteed hours. If they left part way through this week, that is too much";
        else notes[person.staffId] = "Includes guaranteed hours they weren't rostered for or didn't work";
      }
      const costed = summarisePeriod(weeks, range).people;
      found.push({
        weekStart,
        people: unfinished ? costed.map((person) => ({ ...person, clocked: null })) : costed,
        rows: tidyRows(payrollExport(weeks, range).rows),
        unfinished,
        notes,
      });
    }
    await afterWeek(index + 1, weekStarts.length);
  }
  return found;
}

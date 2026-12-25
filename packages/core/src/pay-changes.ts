import { moreThanSixMonths } from "./awards/base-rate.ts";
import { addDays, ageOn, weekStartFor } from "./roster-week.ts";
import { plainHourlyCents, type RosterCostPerson, type RosterCostStore } from "./roster-cost.ts";
import { apprenticeStageOn } from "./staff-wage-settings.ts";

// Base rates that move by themselves: a junior's birthday, six months in the job at 18 to 20, or a new stage of an
// apprenticeship. Eebra's own costs follow without anyone doing anything, but the store's payroll software may not, so
// the Dashboard says so around the day. Worked out on the server, which already holds the award data.

export const PAY_CHANGE_DAYS_AHEAD = 7;
export const PAY_CHANGE_DAYS_AFTER = 7;

export type PayChangeReason = "birthday" | "sixMonths" | "apprentice";

export interface PayChange {
  staffId: string;
  fullName: string;
  // The first day at the new rate
  date: string;
  reason: PayChangeReason;
  // How old they are from that day
  age: number;
  // Per hour, before casual loading and penalties
  fromCents: number;
  toCents: number;
}

// Every change from a week ago to a week ahead, in date order. A new yearly award rate on the same days isn't one of
// these: everyone gets that, and it isn't about a person.
export function payChangesAround(
  store: Pick<RosterCostStore, "awardCode" | "weekStartDay">,
  people: readonly (RosterCostPerson & { fullName: string })[],
  today: string,
): PayChange[] {
  const changes: PayChange[] = [];
  for (const person of people) {
    // Nobody past 21 has a junior rate
    if (!person.apprentice && ageOn(person.dateOfBirth, today) > 21) continue;
    for (let offset = -PAY_CHANGE_DAYS_AFTER; offset <= PAY_CHANGE_DAYS_AHEAD; offset += 1) {
      const date = addDays(today, offset);
      const dayBefore = addDays(date, -1);
      // They hadn't started, so nothing changed for them
      if (person.startDate && person.startDate > dayBefore) continue;
      const age = ageOn(person.dateOfBirth, date);
      const reason = reasonFor(person, store.weekStartDay, date, dayBefore, age);
      if (reason === null) continue;
      const fromCents = plainHourlyCents(store, person, dayBefore);
      const toCents = plainHourlyCents(store, person, date);
      if (fromCents === null || toCents === null || fromCents === toCents) continue;
      changes.push({ staffId: person.staffId, fullName: person.fullName, date, reason, age, fromCents, toCents });
    }
  }
  return changes.sort((left, right) => left.date.localeCompare(right.date) || left.fullName.localeCompare(right.fullName));
}

function reasonFor(person: RosterCostPerson, weekStartDay: number, date: string, dayBefore: string, age: number): PayChangeReason | null {
  if (age !== ageOn(person.dateOfBirth, dayBefore)) return "birthday";
  // The engine moves an apprentice on from the first week that starts on or after the day
  if (person.apprentice && apprenticeStageOn(person.apprentice.startDate, weekStartFor(date, weekStartDay)) !== apprenticeStageOn(person.apprentice.startDate, weekStartFor(dayBefore, weekStartDay))) {
    return "apprentice";
  }
  if (person.startDate && age >= 18 && age <= 20 && moreThanSixMonths(person.startDate, date) && !moreThanSixMonths(person.startDate, dayBefore)) return "sixMonths";
  return null;
}

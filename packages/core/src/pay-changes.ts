import { moreThanSixMonths } from "./awards/base-rate.ts";
import { addDays, ageOn, weekStartFor } from "./roster-week.ts";
import { apprenticeFor, baseRateOn, type RosterCostPerson, type RosterCostStore } from "./roster-cost.ts";

// Base rates that move by themselves: a junior's birthday, six months in the job at 18 to 20, or an apprenticeship
// starting, moving on or finishing. Eebra's own costs follow without anyone doing anything, but the store's payroll
// software may not, so the Dashboard says so around the day. Worked out on the server, which already holds the award data.

export const PAY_CHANGE_DAYS_AHEAD = 7;
export const PAY_CHANGE_DAYS_AFTER = 7;

export type PayChangeReason = "birthday" | "sixMonths" | "apprenticeStart" | "apprentice" | "apprenticeEnd";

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
  // The new rate with casual loading in it, for a casual only. Payroll software usually wants this one.
  casualCents: number | null;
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
      const reason = reasonFor(store, person, date, dayBefore, age);
      if (reason === null) continue;
      const from = baseRateOn(store, person, dayBefore);
      const to = baseRateOn(store, person, date);
      if (from === null || to === null) continue;
      // Both days at the new week's tables: a difference that goes away was only the yearly rise. Finishing an
      // apprenticeship is worth saying either way, since their level decides their pay from then on.
      const sameTables = baseRateOn(store, person, dayBefore, weekStartFor(date, store.weekStartDay));
      if (reason !== "apprenticeEnd" && sameTables?.permanentHourlyCents === to.permanentHourlyCents) continue;
      changes.push({
        staffId: person.staffId,
        fullName: person.fullName,
        date,
        reason,
        age,
        fromCents: from.permanentHourlyCents,
        toCents: to.permanentHourlyCents,
        casualCents: person.employmentType === "casual" ? to.hourlyCents : null,
      });
    }
  }
  return changes.sort((left, right) => left.date.localeCompare(right.date) || left.fullName.localeCompare(right.fullName));
}

function reasonFor(store: Pick<RosterCostStore, "awardCode" | "weekStartDay">, person: RosterCostPerson, date: string, dayBefore: string, age: number): PayChangeReason | null {
  // The engine moves an apprentice from the first week that starts on or after the day. Checked before a birthday on
  // the same day, since the apprenticeship decides their pay.
  const stageIn = (day: string) => {
    const found = store.awardCode === null ? null : apprenticeFor(person, store.awardCode, weekStartFor(day, store.weekStartDay));
    return found && `${found.year}|${found.stage ?? ""}`;
  };
  const before = stageIn(dayBefore);
  const after = stageIn(date);
  if (before !== after) return before === null ? "apprenticeStart" : after === null ? "apprenticeEnd" : "apprentice";
  if (age !== ageOn(person.dateOfBirth, dayBefore)) return "birthday";
  if (person.startDate && age >= 18 && age <= 20 && moreThanSixMonths(person.startDate, date) && !moreThanSixMonths(person.startDate, dayBefore)) return "sixMonths";
  return null;
}

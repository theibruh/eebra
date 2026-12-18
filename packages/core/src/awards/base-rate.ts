// Resolves a staff member's base hourly rate in cents on a given shift date.
// This is the fundamental figure wages are built from. Penalty rates, overtime,
// shiftwork, allowances and public holidays are layered on top in later files.
//
// Pay period rule (agreed 16 Dec 2026): modern awards say a rate change takes
// effect at the first full pay period starting on or after the change date, not
// on the change date itself. The roster week is treated as the pay period, so
// the dated tables (base rates, junior phases, allowances) are picked by the
// roster week's start date, not by the individual shift date.

import type { EmploymentType } from "../types.ts";
import type {
  AwardCode,
  AwardData,
  CalendarDate,
  Cents,
  Classification,
  ClassificationRate,
  Dated,
  JuniorPercent,
  JuniorService,
} from "./award-types.ts";
import { FAST_FOOD_AWARD } from "./ma000003-fast-food.ts";
import { RETAIL_AWARD } from "./ma000004-retail.ts";
import { HOSPITALITY_AWARD } from "./ma000009-hospitality.ts";
import { RESTAURANT_AWARD } from "./ma000119-restaurant.ts";

export const AWARDS: readonly AwardData[] = [RETAIL_AWARD, FAST_FOOD_AWARD, RESTAURANT_AWARD, HOSPITALITY_AWARD];

export function awardByCode(code: AwardCode): AwardData {
  const award = AWARDS.find(a => a.code === code);
  if (!award) throw new Error(`Unknown award code: ${code}`);
  return award;
}

export interface BaseRateInput {
  awardCode: AwardCode;
  classificationId: string;
  // The roster week's start date. Rate tables are picked by this date.
  payPeriodStart: CalendarDate;
  // The day the shift is worked. Age is calculated on this date, and junior
  // service time is measured up to this date.
  shiftDate: CalendarDate;
  // ISO date of birth. Null means we have no record, treated as adult.
  dateOfBirth: CalendarDate | null;
  // When this person started with the employer. Needed to decide junior service
  // for ages 18, 19 and 20. Null means we assume short service (lower rate) and
  // flag the result so the UI can ask for a start date.
  startDate: CalendarDate | null;
  employmentType: EmploymentType;
  // Retail apprentices (clauses 17.3 and 17.4). Missing or null means not an
  // apprentice. Awards without apprentice rules reject it.
  apprentice?: ApprenticeInput | null;
  // Restaurant and Hospitality 13.5: a junior who sells, serves or delivers
  // alcohol is paid the adult rate. Ignored by awards without the rule.
  servesAlcohol?: boolean;
  // Restaurant and Hospitality: a junior who completed an apprenticeship is
  // paid the adult rate of their level. Ignored by awards without the rule.
  tradeQualified?: boolean;
}

export interface ApprenticeInput {
  // One of the award's apprentice schemes, for example "fourYearFrom2014"
  schemeId: string;
  // Year of the apprenticeship, 1 for the first year
  year: number;
  // For schemes paid in 6 month stages (Hospitality waiting): the stage, 1
  // for the first 6 months. Required for those schemes.
  stage?: number;
  // 21 or over at the start of the apprenticeship (Retail clause 2)
  adultApprentice: boolean;
  // Retail 17.4(c): employed by this employer before the apprenticeship for at
  // least 6 months full time, or 12 months part time or regular casual. Keeps
  // the rate of their own classification if that is higher. Adult only.
  keepsPriorRate: boolean;
}

export interface BaseRateResult {
  // The hourly rate including casual loading if casual
  hourlyCents: Cents;
  // What a permanent would earn at this rate, for comparison
  permanentHourlyCents: Cents;
  // Which schedule was used
  rateType: "adult" | "junior" | "apprentice";
  // The percentage applied if junior, otherwise null
  juniorPercent: number | null;
  // The age used, on the shift date
  age: number | null;
  // True when startDate was null and we had to assume short service
  assumedShortService: boolean;
  // The classification and base rate entry the figure came from, for display
  classification: Classification;
  effectiveFrom: CalendarDate;
}

// Round half to even is Fair Work's convention. Every figure is far from a half cent
// so Math.round matches, but we keep a dedicated helper so anyone reading the engine
// sees the rounding step clearly.
function roundCents(value: number): Cents {
  return Math.round(value);
}

function parseDate(date: CalendarDate): Date {
  return new Date(`${date}T00:00:00Z`);
}

// Age in whole years on a given date, counting a birthday today as reached
export function ageOn(dateOfBirth: CalendarDate, onDate: CalendarDate): number {
  const birth = parseDate(dateOfBirth);
  const on = parseDate(onDate);
  let age = on.getUTCFullYear() - birth.getUTCFullYear();
  const birthMonth = birth.getUTCMonth();
  const birthDay = birth.getUTCDate();
  const onMonth = on.getUTCMonth();
  const onDay = on.getUTCDate();
  if (onMonth < birthMonth || (onMonth === birthMonth && onDay < birthDay)) age--;
  return age;
}

// True if strictly more than 6 calendar months have passed between start and shift.
// Example: start 2026-01-15, shift 2026-07-15 is exactly 6 months, so false.
// Shift 2026-07-16 is more than 6 months, so true.
// A start day the target month lacks lands on that month's last day, so a
// 31 August start reaches 6 months on 28 February (29 in a leap year), not 3 March.
export function moreThanSixMonths(startDate: CalendarDate, shiftDate: CalendarDate): boolean {
  const start = parseDate(startDate);
  const shift = parseDate(shiftDate);
  const targetMonth = start.getUTCMonth() + 6;
  const lastDayOfTarget = new Date(Date.UTC(start.getUTCFullYear(), targetMonth + 1, 0)).getUTCDate();
  const sixMonthsLater = new Date(Date.UTC(
    start.getUTCFullYear(),
    targetMonth,
    Math.min(start.getUTCDate(), lastDayOfTarget),
  ));
  return shift.getTime() > sixMonthsLater.getTime();
}

// Pick the latest dated entry whose effectiveFrom is on or before the pay period start.
// Entries are not required to be sorted.
export function selectDated<T>(entries: Dated<T>[], payPeriodStart: CalendarDate): Dated<T> | null {
  let best: Dated<T> | null = null;
  for (const entry of entries) {
    if (entry.effectiveFrom > payPeriodStart) continue;
    if (!best || entry.effectiveFrom > best.effectiveFrom) best = entry;
  }
  return best;
}

function findClassification(award: AwardData, id: string): Classification {
  const found = award.classifications.find(c => c.id === id);
  if (!found) throw new Error(`Unknown classification: ${id} in ${award.code}`);
  return found;
}

function findClassificationRate(entry: Dated<{ classifications: ClassificationRate[] }>, id: string): ClassificationRate {
  const row = entry.value.classifications.find(c => c.classificationId === id);
  if (!row) throw new Error(`No rate for ${id} in base rates effective ${entry.effectiveFrom}`);
  return row;
}

function pickJuniorPercent(phase: JuniorPercent[], age: number, service: JuniorService): JuniorPercent {
  const key = age < 16 ? "under16" : age;
  const exact = phase.find(p => p.age === key && p.service === service);
  if (exact) return exact;
  // Ages that don't split by service fall back to "any"
  const anyService = phase.find(p => p.age === key && p.service === "any");
  if (anyService) return anyService;
  throw new Error(`No junior row for age ${age} service ${service}`);
}

// Retail 17.3: an apprentice earns a percent of the standard weekly rate (Level
// 4) by scheme and year, whatever their age (Schedule B.4.2). Retail 17.4: an
// adult apprentice who began on 1 January 2014 or later gets at least 80% of
// the standard weekly rate in the first year, and at least the lowest adult
// rate in Table 4 from the second year. Weekly first, then hourly, both
// rounded to the cent, which reproduces every Schedule B figure.
function apprenticeHourlyCents(
  award: AwardData,
  baseEntry: Dated<{ classifications: ClassificationRate[] }>,
  input: ApprenticeInput,
): Cents {
  const rules = award.apprentices;
  if (rules == null) throw new Error(`${award.code} has no apprentice rates`);
  const scheme = rules.schemes.find(s => s.id === input.schemeId);
  if (scheme == null) throw new Error(`Unknown apprentice scheme ${input.schemeId} in ${award.code}`);
  if (!Number.isInteger(input.year) || input.year < 1 || input.year > scheme.lengthYears) {
    throw new Error(`Apprentice year must be 1 to ${scheme.lengthYears} for ${scheme.id}, got ${input.year}`);
  }
  const standardWeekly = findClassificationRate(baseEntry, rules.standardClassificationId).weeklyCents;
  let weekly: Cents;
  if (scheme.sixMonthStages != null) {
    const stages = scheme.sixMonthStages;
    const stage = input.stage;
    if (stage == null || !Number.isInteger(stage) || stage < 1 || stage > stages.length) {
      throw new Error(`Apprentice stage must be 1 to ${stages.length} for ${scheme.id}, got ${stage}`);
    }
    if (Math.ceil(stage / 2) !== input.year) {
      throw new Error(`Apprentice stage ${stage} is not in year ${input.year}`);
    }
    // Hospitality Table 10, weekly figures checked against the pay guide
    let previous: Cents = 0;
    weekly = 0;
    for (let k = 0; k < stage; k++) {
      const step = stages[k]!;
      if (step.kind === "percent") {
        weekly = roundCents(standardWeekly * step.percent / 100);
      } else {
        const from = step.from === "previousStage"
          ? previous
          : findClassificationRate(baseEntry, step.from.classificationId).weeklyCents;
        weekly = roundCents((from + standardWeekly) / 2);
      }
      previous = weekly;
    }
  } else {
    weekly = roundCents(standardWeekly * scheme.percentByYear[input.year - 1]! / 100);
  }
  if (input.adultApprentice && scheme.started === "from2014") {
    if (input.year === 1) {
      weekly = Math.max(weekly, roundCents(standardWeekly * rules.adult.firstYearMinPercentOfStandard / 100));
    } else if (rules.adult.laterYearsMinIsLowestAdultRate) {
      const lowest = Math.min(...baseEntry.value.classifications.map(c => c.weeklyCents));
      weekly = Math.max(weekly, lowest);
    }
  }
  return roundCents(weekly / 38);
}

// Resolves the base hourly rate for one shift. Does not apply penalty rates, overtime,
// shiftwork or allowances: those sit on top of this figure.
export function resolveBaseRate(input: BaseRateInput): BaseRateResult {
  const award = awardByCode(input.awardCode);
  const classification = findClassification(award, input.classificationId);

  const baseEntry = selectDated(award.baseRates, input.payPeriodStart);
  if (!baseEntry) {
    throw new Error(`No base rates effective on or before ${input.payPeriodStart} for ${award.code}`);
  }
  const adultRate = findClassificationRate(baseEntry, input.classificationId);

  const age = input.dateOfBirth != null ? ageOn(input.dateOfBirth, input.shiftDate) : null;
  const adultRateWhen = award.junior.adultRateWhen;
  const isAdult =
    age == null ||
    age >= award.junior.adultAge ||
    !classification.juniorRatesApply ||
    (adultRateWhen.servesAlcohol && input.servesAlcohol === true) ||
    (adultRateWhen.tradeQualified && input.tradeQualified === true);

  let permanentHourlyCents: Cents;
  let rateType: "adult" | "junior" | "apprentice" = "adult";
  let juniorPercent: number | null = null;
  let assumedShortService = false;

  if (isAdult) {
    permanentHourlyCents = adultRate.hourlyCents;
  } else {
    const phases = classification.juniorTable === "office" ? award.junior.officePhases : award.junior.phases;
    if (phases == null) throw new Error(`${award.code} has no junior office table`);
    const phase = selectDated(phases, input.payPeriodStart);
    if (!phase) {
      throw new Error(`No junior phase effective on or before ${input.payPeriodStart} for ${award.code}`);
    }
    // Service only matters for ages 18, 19, 20
    let service: JuniorService = "any";
    if (age != null && age >= 18 && age <= 20) {
      if (input.startDate == null) {
        service = "sixMonthsOrLess";
        assumedShortService = true;
      } else {
        service = moreThanSixMonths(input.startDate, input.shiftDate) ? "moreThanSixMonths" : "sixMonthsOrLess";
      }
    }
    const row = pickJuniorPercent(phase.value, age!, service);
    if (award.junior.rounding === "hourly") {
      // Hospitality: adult hourly x percent, to the cent
      permanentHourlyCents = roundCents(adultRate.hourlyCents * row.percent / 100);
    } else {
      // Junior weekly rate first (Restaurant rounds it to 10 cents), then / 38
      const step = award.junior.weeklyRoundToCents;
      const juniorWeekly = roundCents(adultRate.weeklyCents * row.percent / 100 / step) * step;
      permanentHourlyCents = roundCents(juniorWeekly / 38);
    }
    rateType = "junior";
    juniorPercent = row.percent;
  }

  // Restaurant 18.3(a)(i), Hospitality 19.1(a) and 19.2(a): anyone who has
  // completed a full apprenticeship gets at least the standard rate, whatever
  // level they are on and whatever their age
  if (input.tradeQualified === true && adultRateWhen.tradeQualified && input.apprentice == null) {
    const standard = findClassificationRate(baseEntry, award.standardRateClassificationId).hourlyCents;
    if (standard > permanentHourlyCents) {
      permanentHourlyCents = standard;
      rateType = "adult";
      juniorPercent = null;
    }
  }

  if (input.apprentice != null) {
    const ownRate = permanentHourlyCents;
    permanentHourlyCents = apprenticeHourlyCents(award, baseEntry, input.apprentice);
    if (input.apprentice.adultApprentice && input.apprentice.keepsPriorRate) {
      permanentHourlyCents = Math.max(permanentHourlyCents, ownRate);
    }
    rateType = "apprentice";
    juniorPercent = null;
    assumedShortService = false;
  }

  const casualMultiplier = 1 + award.casualLoading.percent / 100;
  const hourlyCents =
    input.employmentType === "casual" ? roundCents(permanentHourlyCents * casualMultiplier) : permanentHourlyCents;

  return {
    hourlyCents,
    permanentHourlyCents,
    rateType,
    juniorPercent,
    age,
    assumedShortService,
    classification,
    effectiveFrom: baseEntry.effectiveFrom,
  };
}

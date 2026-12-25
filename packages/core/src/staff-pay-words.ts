import { AWARDS } from "./awards/base-rate.ts";
import { formatDuration } from "./shift-math.ts";
import { classificationForStore, classificationLevels, staffWageExtrasOf, PAY_ARRANGEMENT_LABELS } from "./staff-wage-settings.ts";
import type { StaffRecord, StoreRecord } from "./types.ts";

// What decides someone's pay, in words for a person to read: their level, and every pay detail that is switched on.
// Only what is saved. Worked out on the server, which already holds the award data.

export function staffLevelWords(member: Pick<StaffRecord, "classification" | "classificationLevel">, awardCode: StoreRecord["awardCode"]): string | null {
  const code = awardCode ?? null;
  const level = code === null ? null : classificationForStore(member.classification, code);
  if (level === null) return member.classificationLevel;
  return classificationLevels(level.awardCode).find((candidate) => candidate.id === level.levelId)?.label ?? null;
}

export function staffPayWords(member: Partial<StaffRecord>, awardCode: StoreRecord["awardCode"]): string {
  const extras = staffWageExtrasOf(member);
  const allowances = extras.personAllowances;
  const words: string[] = [];
  if (extras.payArrangement) words.push(`${PAY_ARRANGEMENT_LABELS[extras.payArrangement]}, not costed by Eebra`);
  if (extras.apprentice) {
    const { schemeId, startDate, keepsPriorRate } = extras.apprentice;
    const scheme = AWARDS.find((award) => award.code === awardCode)?.apprentices?.schemes.find((candidate) => candidate.id === schemeId);
    words.push(`${scheme?.label ?? "Apprentice"}, from ${startDate}${keepsPriorRate ? ", keeps their old rate if higher" : ""}`);
  }
  if (extras.tradeQualified) words.push("Trade qualified");
  if (extras.servesAlcohol) words.push("Serves or delivers alcohol");
  if (extras.isShiftworker) words.push("Shiftworker");
  if (extras.isBakingProduction) words.push("Bakes in store");
  if (extras.isFullTimeSchoolStudent) words.push("Full time secondary school student");
  if (extras.hasRestAgreement) words.push("Agreed to a 10 hour break between shifts");
  if (allowances.hasFirstAid) words.push("First aid allowance");
  if (allowances.hasLiquorLicence) words.push("Liquor licence allowance");
  if (allowances.launders) words.push("Laundry allowance");
  if (allowances.providesOwnTools) words.push("Tools allowance");
  if (extras.fullTimeDailyMinutes !== null) words.push(`Normal day of ${formatDuration(extras.fullTimeDailyMinutes)}`);
  if (extras.rosterCycle) words.push(`Hours average over ${extras.rosterCycle.weeks} weeks from ${extras.rosterCycle.firstWeekStart}`);
  if (extras.dayOffPattern) words.push(`Rostered day off every ${extras.dayOffPattern.everyWeeks === 1 ? "week" : `${extras.dayOffPattern.everyWeeks} weeks`} from ${extras.dayOffPattern.firstDate}`);
  return words.join(". ");
}

// Shifts that need someone: one a manager leaves open, or a published shift its own person offers because they can't
// work it. People who could work it ask for it, and a manager approves every one. Until then nothing on the roster
// moves. Pure, so the API and the browser follow the same rules.
import type { CalendarDate } from "./awards/award-types.ts";
import { sameArea, type JobArea } from "./job-areas.ts";
import type { PlannedBreak } from "./shift-breaks.ts";
import type { PublishedShift } from "./types.ts";
import { costRosterWeek, type RosterCostInput, type RosterCostPerson, type RosterCostShift } from "./roster-cost.ts";
import { placementBlock, type PlacementBlock, type PlacementPerson, type PlacementShift, type PlacementWeek } from "./roster-placement.ts";
import { checkRosterRules, type RosterRuleSeverity } from "./roster-rules.ts";
import { addDays, isWithinWeek } from "./roster-week.ts";
import { sameWork } from "./roster-lifecycle.ts";
import { isWorkedShift } from "./shift-absence.ts";
import { measureShift } from "./shift-math.ts";

export type ShiftOfferKind = "open" | "offered";
// open: waiting for people to ask, or for a manager to choose. withdrawn: its own person took it back.
export type ShiftOfferStatus = "open" | "filled" | "closed" | "withdrawn";

export interface OfferedShift {
  templateId: string | null;
  templateName: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  breaks?: PlannedBreak[];
  staffNote?: string;
  area?: JobArea;
}

// The login and email are kept because asking is the person's written agreement to those hours
export interface OfferAsk {
  staffId: string;
  userId: string;
  email: string;
  at: string;
}

// Stored as PK STORE#<storeId>, SK OFFER#<date>#<offerId>. offerId is the person's own staffId for a shift they offer, so
// one shift can't be offered twice, and a new id for a shift a manager leaves open.
export interface ShiftOfferRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  weekStart: CalendarDate;
  date: CalendarDate;
  offerId: string;
  kind: ShiftOfferKind;
  // Offered shifts only: who offers it
  owner: OfferAsk | null;
  // Offered to this one person only, null for everyone who could work it
  toStaffId: string | null;
  shift: OfferedShift;
  status: ShiftOfferStatus;
  asks: OfferAsk[];
  // The one person it was offered to said no
  saidNo: boolean;
  filledByStaffId: string | null;
  // Who approved or closed it
  answeredAt: string | null;
  answeredByEmail: string | null;
  // Goes up on every write, so two people at once can't undo each other
  version: number;
  createdAt: string;
  createdByEmail: string;
  updatedAt: string;
}

export function offerSortKey(date: string, offerId: string): string {
  return `OFFER#${date}#${offerId}`;
}

// How many shifts a store can have waiting at once
export const OPEN_OFFERS_CEILING = 200;

// Once a shift has started nobody can ask for it or be given it here. now is the store's own clock.
export function offerStarted(offer: { date: string; startTime: string }, now: { date: string; time: string }): boolean {
  return offer.date < now.date || (offer.date === now.date && offer.startTime <= now.time);
}

export type OfferBlock = PlacementBlock | { reason: "sameDay" };

// Why this person can't take the shift, or null when they can. Going past their own weekly limit doesn't stop them
// asking: that limit is the manager's to weigh, and the manager sees it before choosing.
export function offerBlock(week: PlacementWeek, person: PlacementPerson, shift: PlacementShift, ownShifts: readonly PlacementShift[]): OfferBlock | null {
  // The roster holds one shift a day for each person, one they called in sick for included
  if (ownShifts.some((own) => own.date === shift.date)) return { reason: "sameDay" };
  return placementBlock(week, { ...person, maxWeeklyHours: null }, shift, ownShifts);
}

// "Kim ..." for a manager, or "You ..." for the person themselves
export function offerBlockWords(block: OfferBlock, who: string | null): string {
  const has = who === null ? "You have" : `${who} has`;
  const are = who === null ? "You are" : `${who} is`;
  const their = who === null ? "your" : "their";
  switch (block.reason) {
    case "sameDay":
      return `${has} a shift that day already`;
    case "overlap":
      return `${has} a shift that runs into this one`;
    case "timeOff":
      return `${are} on approved time off`;
    case "timeOffWaiting":
      return `${has} asked for that time off`;
    case "dayOff":
      return `It's ${their} rostered day off`;
    case "outsideAvailability":
      return `It's outside ${their} availability`;
    case "otherArea":
      return `It's in an area ${who ?? "you"} ${who === null ? "don't" : "doesn't"} work in`;
    case "maxHours":
      return `It takes ${who ?? "you"} past ${their} weekly limit`;
  }
}

// Whether the roster still holds the shift as it was offered. roster is the draft, published what staff see.
export function offeredShiftStands(
  offer: { shift: OfferedShift },
  roster: (Omit<PublishedShift, "staffId"> & { absence?: object | null }) | undefined,
  published: PublishedShift | undefined,
): boolean {
  if (!roster || !published || !isWorkedShift(roster)) return false;
  const shift = { ...offer.shift, date: roster.date };
  // Moved to another area, it isn't what anyone asked for
  return sameWork(shift, roster) && sameWork(shift, published) && sameArea(shift, roster) && sameArea(shift, published);
}

type PreviewShift = RosterCostShift & { breaks?: PlannedBreak[] | null };

export interface OfferPreviewInput extends RosterCostInput {
  people: (RosterCostPerson & PlacementPerson)[];
  // The week's shifts and those of the weeks around it
  shifts: PreviewShift[];
}

export interface OfferPreview {
  // What the week's wages change by if this person gets the shift, null when someone in it can't be costed
  extraCents: number | null;
  // Who can't be costed and why, when extraCents is null
  notCosted: { staffId: string; why: string } | null;
  // Their paid minutes this week with the shift
  weekMinutes: number;
  // Their own weekly limit in minutes, when the shift takes them past it
  pastLimitMinutes: number | null;
  // Rules the shift newly breaks or makes worth checking
  rules: { severity: RosterRuleSeverity; text: string }[];
}

// What a manager sees before choosing someone
export function previewOffer(
  input: OfferPreviewInput,
  offer: { date: string; ownerStaffId: string | null; shift: OfferedShift },
  staffId: string,
): OfferPreview | null {
  const person = input.people.find((candidate) => candidate.staffId === staffId);
  if (!person) return null;
  const before = input.shifts;
  const taken: PreviewShift = { ...offer.shift, staffId, date: offer.date };
  const after: PreviewShift[] = [...before.filter((shift) => !(shift.date === offer.date && (shift.staffId === staffId || shift.staffId === offer.ownerStaffId))), taken];

  const costs = [before, after].map((shifts) => costRosterWeek({ ...input, shifts }));
  const involved = offer.ownerStaffId === null ? [staffId] : [staffId, offer.ownerStaffId];
  const notCosted = whyNotCosted(costs[1]!, staffId) ?? (offer.ownerStaffId === null ? null : whyNotCosted(costs[0]!, offer.ownerStaffId));
  const extraCents = notCosted === null ? centsOf(costs[1]!, involved) - centsOf(costs[0]!, involved) : null;

  const mine = after.filter((shift) => shift.staffId === staffId && isWorkedShift(shift));
  const weekMinutes = mine
    .filter((shift) => isWithinWeek(shift.date, input.weekStart))
    .reduce((sum, shift) => sum + measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes).paidMinutes, 0);
  const limit = person.maxWeeklyHours === null ? null : Math.round(person.maxWeeklyHours * 60);

  const minesBefore = before.filter((shift) => shift.staffId === staffId && isWorkedShift(shift));
  const rules: OfferPreview["rules"] = [];
  // Next week too, since a late shift on the last day can cut into the rest before the next one
  for (const weekStart of [input.weekStart, addDays(input.weekStart, 7)]) {
    const awardCode = input.store.awardCode;
    if (awardCode === null) break;
    const warningsFor = (shifts: PreviewShift[]) => checkRosterRules({ awardCode, weekStart, people: [person], shifts });
    const old = new Set(warningsFor(minesBefore).map((warning) => `${warning.date}|${warning.text}`));
    for (const warning of warningsFor(mine)) {
      // Which breaks a shift has is the same whoever works it, and the Roster says it
      if (warning.kind === "restBreak") continue;
      if (!old.has(`${warning.date}|${warning.text}`)) rules.push({ severity: warning.severity, text: warning.text });
    }
  }
  rules.sort((left, right) => Number(right.severity === "mustFix") - Number(left.severity === "mustFix"));
  return { extraCents, notCosted, weekMinutes, pastLimitMinutes: limit !== null && weekMinutes > limit ? limit : null, rules };
}

// "classification level isn't set", or null when they are costed
function whyNotCosted(cost: ReturnType<typeof costRosterWeek>, staffId: string): OfferPreview["notCosted"] {
  const entry = cost.people.find((one) => one.staffId === staffId);
  if (entry?.status === "costed") return null;
  if (entry?.status === "notCosted") return { staffId, why: entry.reason };
  if (entry?.status === "missing") return { staffId, why: `${entry.missing.join(" and ")} not set` };
  return { staffId, why: "something in their pay details doesn't add up" };
}

function centsOf(cost: ReturnType<typeof costRosterWeek>, staffIds: readonly string[]): number {
  return cost.people.reduce((sum, entry) => sum + (staffIds.includes(entry.staffId) && entry.status === "costed" ? entry.totalCents : 0), 0);
}

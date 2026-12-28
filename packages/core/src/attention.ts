// Turns one store's hours, staff and shifts into the Dashboard's "Needs attention" list.
// Pure, so it runs in the browser with the browser's own date and is easy to test. Nothing here is stored.
import type { EmploymentType, OpeningHours, RosterStatus, WeekdayKey } from "./types.ts";
import { FULL_TIME_WEEK_MINUTES } from "./constants.ts";
import { measureShift } from "./shift-math.ts";
import { addDays, ageOn, isWithinWeek, isoWeekday, weekDates, weekStartFor } from "./roster-week.ts";
import { checkDayCover, type CoverGap } from "./cover-check.ts";
import { groupSameGaps, type DayGaps } from "./cover-words.ts";
import type { AwardCode } from "./awards/award-types.ts";
import { partTimeAgreedHoursMatter } from "./store-wage-settings.ts";
import { availabilityConflicts, type AvailabilityPattern } from "./staff-availability.ts";
import { timeOffConflicts, withoutApprovedLeave, type TimeOffItem } from "./staff-requests.ts";
import { certificateState, type Certificate } from "./certificates.ts";
import type { OnNow } from "./on-now.ts";
import type { PayChange } from "./pay-changes.ts";
import type { PlannedBreak } from "./shift-breaks.ts";
import { checkRosterRules, type RosterRuleKind, type RosterRuleSeverity } from "./roster-rules.ts";

export interface AttentionStaff {
  staffId: string;
  fullName: string;
  maxWeeklyHours: number | null;
  // Null for people added before employment types existed
  employmentType: EmploymentType | null;
  // Pay setup checks. Missing means not known, and that check is skipped.
  // True when they have a level from the store's current award
  hasClassification?: boolean;
  dateOfBirth?: string;
  startDate?: string | null;
  // True when at least one weekday has a standing shift (a part timer's agreed shifts)
  hasStandingShifts?: boolean;
  // Retail shiftworkers have paid meal breaks. Missing reads as false.
  isShiftworker?: boolean;
  // The paid minutes of their standing shifts in a week. Missing means not known.
  standingMinutes?: number;
}

export interface AttentionShift {
  staffId: string;
  date: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  breaks?: PlannedBreak[] | null;
  // The person didn't work it (sick, caring, no show). Missing reads as worked.
  absent?: boolean;
}

// What the /attention route returns per store. Shifts run from three weeks before this week to the end of the
// week after next, the same history the roster page reads for its rule warnings.
export interface AttentionStoreInput {
  storeId: string;
  name: string;
  weekStartDay: number;
  openingHours: OpeningHours | null;
  // False for a store with no award or state yet. Missing means not known, and the check is skipped.
  hasAward?: boolean;
  // The store's award. It decides how a part timer with no standing shifts is worded: "no agreed shifts"
  // where agreed hours decide overtime (or not known), "no guaranteed hours" under Restaurant and Hospitality.
  awardCode?: AwardCode | null;
  staff: AttentionStaff[];
  shifts: AttentionShift[];
  // This week and next week's roster status. A week with no entry was never started (a draft).
  // Missing altogether means not known (older answers), and the publish lines are skipped.
  weeks?: AttentionWeekStatus[];
  // Time off requests nobody has answered. Missing means not known (older answers) and the line is skipped.
  pendingRequests?: AttentionPendingRequests;
  // Approved and waiting time off, and approved availability, so shifts that clash with them are listed.
  // Missing means not known (older answers) and those checks are skipped.
  timeOff?: TimeOffItem[];
  availability?: AvailabilityPattern[];
  // Availability changes nobody has answered. Same shape, same missing rule.
  pendingAvailability?: AttentionPendingRequests;
  // Kiosk clock times waiting for a manager's decision (early starts, late finishes, clock ins with no shift,
  // missing clock outs). Missing means not known (older answers) and the line is skipped.
  pendingClockDecisions?: number;
  // Open or offered shifts someone has asked for, waiting for a manager to choose
  pendingShiftAsks?: number;
  // True when a clock in tablet is switched on here. Missing means not known (older answers).
  hasKiosk?: boolean;
  // Base rates that move by themselves about now, worked out on the server. Missing means not known (older answers).
  payChanges?: PayChange[];
  // Certificates that ran out or are about to. Missing means not known (older answers).
  certificates?: AttentionCertificate[];
  // Who is clocked in and who is late. Only for a store with a clock in tablet.
  onNow?: OnNow | null;
  // For the owner's Get started checklist. Only sent to an owner who has not finished or hidden it.
  setup?: AttentionStoreSetup;
}

export interface AttentionCertificate extends Certificate {
  staffId: string;
  fullName: string;
}

export interface AttentionStoreSetup {
  hasShiftTemplates: boolean;
  // A roster was ever published at this store
  hasPublished: boolean;
}

export interface AttentionPendingRequests {
  count: number;
  // How many of them gave less notice than the store asks for, so approving needs a reason
  shortNoticeCount: number;
}

export interface AttentionWeekStatus {
  weekStart: string;
  status: RosterStatus;
  // Shifts added, changed or removed since it was last published
  unpublishedChanges: number;
}

export type AttentionItem =
  // One per problem, with every open day of the week that has exactly the same gaps, in date order.
  // level is "none" when nobody is on at some point, else "short".
  | { kind: "cover"; dates: string[]; weekStart: string; level: "none" | "short"; minStaff: number; gaps: CoverGap[] }
  | {
      kind: "overHours";
      weekStart: string;
      staffId: string;
      fullName: string;
      paidMinutes: number;
      maxWeeklyHours: number;
    }
  | { kind: "noOpeningHours" }
  // Nobody works here yet. Said once, instead of "Nobody on" for every open day.
  | { kind: "noStaff" }
  // The store has no award or state, so no wages can be worked out
  | { kind: "noAward" }
  // Staff with no classification level under the store's award, sorted by name
  | { kind: "noClassification"; fullNames: string[] }
  // Staff aged 18 to 20 with no start date, so their junior rate may be too low
  | { kind: "noStartDate"; fullNames: string[] }
  // Part timers with no agreed shifts, so every hour they work is costed as overtime
  | { kind: "noAgreedShifts"; fullNames: string[] }
  // Restaurant and Hospitality: part timers with no guaranteed hours, which the award needs agreed in writing
  | { kind: "noGuaranteedHours"; fullNames: string[] }
  // Staff with no employment type yet, sorted by name. Wages can't be worked out for them.
  | { kind: "noEmploymentType"; fullNames: string[] }
  // An award rule about how someone is rostered (meal break, rest, days off), as on the roster page.
  // date is null for a note about the whole week.
  | {
      kind: "rosterRule";
      weekStart: string;
      staffId: string;
      fullName: string;
      date: string | null;
      severity: RosterRuleSeverity;
      rule: RosterRuleKind;
      text: string;
    }
  // Time off requests waiting for an owner or manager to answer
  | { kind: "pendingRequests"; count: number; shortNoticeCount: number }
  // Weekly availability changes waiting for an owner or manager to answer
  | { kind: "pendingAvailability"; count: number; shortNoticeCount: number }
  // Kiosk clock times waiting for an owner or manager to decide how they're paid
  | { kind: "pendingClockDecisions"; count: number }
  | { kind: "pendingShiftAsks"; count: number }
  // The week's roster is still a draft, so staff can't see it
  | { kind: "notPublished"; weekStart: string }
  // The week is published but has changes staff can't see yet
  | { kind: "unpublishedChanges"; weekStart: string; count: number }
  // Shifts from today on whose staff member no longer exists. The roster grid hides them.
  | { kind: "removedStaffShifts"; weekStart: string; count: number }
  // A birthday, six months in the job or an apprenticeship stage moves someone's base rate
  | { kind: "payChange"; change: PayChange; past: boolean }
  // An RSA, a first aid certificate and so on that ran out or is about to
  | { kind: "certificate"; staffId: string; fullName: string; name: string; expiresOn: string; ranOut: boolean }
  // Part timers whose standing shifts add up to a full time week, sorted by name
  | { kind: "partTimeFullWeek"; fullNames: string[] };

export interface StoreAttention {
  storeId: string;
  name: string;
  thisWeekStart: string;
  nextWeekStart: string;
  thisWeek: AttentionItem[];
  nextWeek: AttentionItem[];
  setup: AttentionItem[];
  // Things waiting for the person to answer, such as time off requests
  requests: AttentionItem[];
  certificates: AttentionItem[];
  onNow: OnNow | null;
  // Changes to what people are paid, to pass on to payroll. Not in the total: nothing in Eebra makes them go away
  pay: AttentionItem[];
  total: number;
}

function weekItems(
  store: AttentionStoreInput,
  weekStart: string,
  today: string,
  knownShifts: AttentionShift[],
  workedShifts: AttentionShift[],
): AttentionItem[] {
  const items: AttentionItem[] = [];

  // Publishing comes first in the week's list. A locked week needs nothing.
  if (store.weeks && store.staff.length > 0) {
    const entry = store.weeks.find((week) => week.weekStart === weekStart);
    const status = entry?.status ?? "draft";
    // This week only matters while it still has shifts to come; next week always needs publishing
    const isThisWeek = weekStart === weekStartFor(today, store.weekStartDay);
    const shiftsToCome = knownShifts.some((shift) => isWithinWeek(shift.date, weekStart) && shift.date >= today);
    if (status === "draft" && (!isThisWeek || shiftsToCome)) {
      items.push({ kind: "notPublished", weekStart });
    } else if (status === "published" && entry && entry.unpublishedChanges > 0) {
      items.push({ kind: "unpublishedChanges", weekStart, count: entry.unpublishedChanges });
    }
  }

  // Days already past can't be fixed, so they are skipped
  if (store.openingHours && store.staff.length > 0) {
    const problemDays: DayGaps[] = [];
    const comingIn = withoutApprovedLeave(workedShifts, store.timeOff ?? []);
    for (const date of weekDates(weekStart)) {
      if (date < today) continue;
      const hours = store.openingHours[String(isoWeekday(date)) as WeekdayKey];
      const previousDate = addDays(date, -1);
      const cover = checkDayCover(
        hours,
        comingIn.filter((shift) => shift.date === date),
        comingIn.filter((shift) => shift.date === previousDate),
      );
      if (cover.status === "uncovered" || cover.status === "short") {
        problemDays.push({ date, minStaff: cover.minStaff, gaps: cover.gaps });
      }
    }
    for (const { dates, minStaff, gaps } of groupSameGaps(problemDays)) {
      const level = gaps.some((gap) => gap.level === "none") ? "none" : "short";
      items.push({ kind: "cover", dates, weekStart, level, minStaff, gaps });
    }
  }

  // Hours count the whole week, past days included, because the limit is weekly
  for (const member of store.staff) {
    if (member.maxWeeklyHours === null) continue;
    const paidMinutes = workedShifts
      .filter((shift) => shift.staffId === member.staffId && isWithinWeek(shift.date, weekStart))
      .reduce(
        (total, shift) => total + measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes).paidMinutes,
        0,
      );
    if (paidMinutes > member.maxWeeklyHours * 60) {
      items.push({
        kind: "overHours",
        weekStart,
        staffId: member.staffId,
        fullName: member.fullName,
        paidMinutes,
        maxWeeklyHours: member.maxWeeklyHours,
      });
    }
  }

  // The roster page's rule warnings. Past days are skipped like cover; week notes stay while any day is left.
  if (store.awardCode) {
    const names = new Map(store.staff.map((member) => [member.staffId, member.fullName]));
    const warnings = checkRosterRules({
      awardCode: store.awardCode,
      weekStart,
      people: store.staff.flatMap((member) =>
        member.dateOfBirth === undefined
          ? []
          : [{
              staffId: member.staffId,
              dateOfBirth: member.dateOfBirth,
              employmentType: member.employmentType,
              isShiftworker: member.isShiftworker ?? false,
            }],
      ),
      shifts: workedShifts,
      fromDate: today,
    });
    for (const warning of warnings) {
      if (warning.date !== null && warning.date < today) continue;
      // Missing rest breaks are often on every shift at once, so they stay on the Roster page where they are fixed
      if (warning.kind === "restBreak") continue;
      items.push({
        kind: "rosterRule",
        weekStart,
        staffId: warning.staffId,
        fullName: names.get(warning.staffId) ?? "",
        date: warning.date,
        severity: warning.severity,
        rule: warning.kind,
        text: warning.text,
      });
    }
  }
  // Shifts on someone's time off, or outside the hours they said they can work. These need no award.
  const clashes = [
    ...timeOffConflicts(workedShifts, store.timeOff ?? []),
    ...availabilityConflicts(workedShifts, store.availability ?? [], store.staff, store.awardCode ?? null),
  ];
  const clashNames = new Map(store.staff.map((member) => [member.staffId, member.fullName]));
  for (const warning of clashes) {
    if (warning.date === null || warning.date < today || !isWithinWeek(warning.date, weekStart)) continue;
    items.push({
      kind: "rosterRule",
      weekStart,
      staffId: warning.staffId,
      fullName: clashNames.get(warning.staffId) ?? "",
      date: warning.date,
      severity: warning.severity,
      rule: warning.kind,
      text: warning.text,
    });
  }
  return items;
}

// Stores ready for a clock in tablet but without one: they have staff, and no kiosk is switched on.
// The Dashboard offers to set one up. It is an offer, not a problem, so it never adds to a store's count.
export function storesWithoutKiosk(stores: readonly AttentionStoreInput[]): { storeId: string; name: string }[] {
  return stores.filter((store) => store.hasKiosk === false && store.staff.length > 0).map(({ storeId, name }) => ({ storeId, name }));
}

export function collectAttention(store: AttentionStoreInput, today: string): StoreAttention {
  const thisWeekStart = weekStartFor(today, store.weekStartDay);
  const nextWeekStart = addDays(thisWeekStart, 7);

  // Matches the roster page: shifts of removed staff never count toward cover or hours
  const staffIds = new Set(store.staff.map((member) => member.staffId));
  const knownShifts = store.shifts.filter((shift) => staffIds.has(shift.staffId));
  // Cover, hours and roster rules count only shifts someone works. An absent shift still counts as rostered
  // for the "not published yet" line, since it is on the roster staff were given.
  const workedShifts = knownShifts.filter((shift) => shift.absent !== true);

  const setup: AttentionItem[] = [];
  if (store.staff.length === 0) setup.push({ kind: "noStaff" });
  if (!store.openingHours) setup.push({ kind: "noOpeningHours" });
  const untyped = store.staff
    .filter((member) => member.employmentType === null)
    .map((member) => member.fullName)
    .sort((left, right) => left.localeCompare(right));
  if (untyped.length > 0) setup.push({ kind: "noEmploymentType", fullNames: untyped });
  if (store.hasAward === false) setup.push({ kind: "noAward" });
  const namesWhere = (test: (member: AttentionStaff) => boolean) =>
    store.staff
      .filter(test)
      .map((member) => member.fullName)
      .sort((left, right) => left.localeCompare(right));
  // Without an award there are no levels to pick, so the award line covers it
  const unlevelled = store.hasAward === true ? namesWhere((member) => member.hasClassification === false) : [];
  if (unlevelled.length > 0) setup.push({ kind: "noClassification", fullNames: unlevelled });
  const undated = namesWhere((member) => {
    if (member.startDate !== null || member.dateOfBirth === undefined) return false;
    const age = ageOn(member.dateOfBirth, today);
    return age >= 18 && age <= 20;
  });
  if (undated.length > 0) setup.push({ kind: "noStartDate", fullNames: undated });
  const agreedShiftsMatter = store.awardCode === undefined || store.awardCode === null || partTimeAgreedHoursMatter(store.awardCode);
  const unagreed = namesWhere((member) => member.employmentType === "partTime" && member.hasStandingShifts === false);
  if (unagreed.length > 0) setup.push({ kind: agreedShiftsMatter ? "noAgreedShifts" : "noGuaranteedHours", fullNames: unagreed });
  const fullWeek = namesWhere((member) => member.employmentType === "partTime" && (member.standingMinutes ?? 0) >= FULL_TIME_WEEK_MINUTES);
  if (fullWeek.length > 0) setup.push({ kind: "partTimeFullWeek", fullNames: fullWeek });
  for (const weekStart of [thisWeekStart, nextWeekStart]) {
    const count = store.shifts.filter(
      (shift) => !staffIds.has(shift.staffId) && shift.date >= today && isWithinWeek(shift.date, weekStart),
    ).length;
    if (count > 0) setup.push({ kind: "removedStaffShifts", weekStart, count });
  }

  const pay: AttentionItem[] = (store.payChanges ?? []).map((change) => ({ kind: "payChange", change, past: change.date <= today }));

  const certificates = (store.certificates ?? [])
    .flatMap(({ staffId, fullName, name, expiresOn }) => {
      const state = certificateState({ name, expiresOn }, today);
      return expiresOn === null || state === "fine" ? [] : [{ kind: "certificate" as const, staffId, fullName, name, expiresOn, ranOut: state === "ranOut" }];
    })
    .sort((left, right) => left.expiresOn.localeCompare(right.expiresOn) || left.fullName.localeCompare(right.fullName));

  const requests: AttentionItem[] = [];
  if (store.pendingRequests && store.pendingRequests.count > 0) {
    requests.push({ kind: "pendingRequests", count: store.pendingRequests.count, shortNoticeCount: store.pendingRequests.shortNoticeCount });
  }

  if (store.pendingAvailability && store.pendingAvailability.count > 0) {
    requests.push({ kind: "pendingAvailability", count: store.pendingAvailability.count, shortNoticeCount: store.pendingAvailability.shortNoticeCount });
  }

  if (store.pendingShiftAsks !== undefined && store.pendingShiftAsks > 0) {
    requests.push({ kind: "pendingShiftAsks", count: store.pendingShiftAsks });
  }
  if (store.pendingClockDecisions !== undefined && store.pendingClockDecisions > 0) {
    requests.push({ kind: "pendingClockDecisions", count: store.pendingClockDecisions });
  }

  const thisWeek = weekItems(store, thisWeekStart, today, knownShifts, workedShifts);
  const nextWeek = weekItems(store, nextWeekStart, today, knownShifts, workedShifts);
  return {
    storeId: store.storeId,
    name: store.name,
    thisWeekStart,
    nextWeekStart,
    thisWeek,
    nextWeek,
    setup,
    requests,
    certificates,
    onNow: store.onNow ?? null,
    pay,
    // Someone who should be there now counts too, so the store never reads as all clear above their name
    total: thisWeek.length + nextWeek.length + setup.length + requests.length + certificates.length + (store.onNow?.late.filter((person) => !person.finished).length ?? 0),
  };
}

// ---------------------------------------------------------------- the same thing over and over

type RuleItem = Extract<AttentionItem, { kind: "rosterRule" }>;
export type AttentionGrouping = { together: false; item: AttentionItem } | { together: true; rule: RosterRuleKind; mustFix: boolean; items: RuleItem[] };

// From this many of one kind they become a single line that opens
const TOGETHER_FROM = 3;

// Ten people without a meal break shouldn't push the day with nobody on off the screen. Everything keeps its place, and a
// group stands where the first of its kind was.
export function groupAttention(items: readonly AttentionItem[]): AttentionGrouping[] {
  const byRule = new Map<string, RuleItem[]>();
  for (const item of items) {
    if (item.kind === "rosterRule") byRule.set(item.rule, [...(byRule.get(item.rule) ?? []), item]);
  }
  return items.flatMap((item): AttentionGrouping[] => {
    const same = item.kind === "rosterRule" ? byRule.get(item.rule)! : [];
    if (item.kind !== "rosterRule" || same.length < TOGETHER_FROM) return [{ together: false, item }];
    return same[0] === item ? [{ together: true, rule: item.rule, mustFix: same.some((one) => one.severity === "mustFix"), items: same }] : [];
  });
}

const RULE_GROUP_WORDS: Record<RosterRuleKind, string> = {
  mealBreak: "Meal breaks missing or too short",
  mealBreakTime: "Meal breaks planned at the wrong time",
  restBreak: "Rest breaks missing",
  breakCover: "Breaks that leave nobody on",
  juniorLongShift: "Shifts too long for someone under 18",
  restBetweenShifts: "Not enough rest between shifts",
  partTimeTwoDaysOff: "Part timers without 2 days off",
  consecutiveDaysOff: "People without 2 days off in a row",
  moreThanFiveDays: "People working more than 5 days",
  tooManyDaysInARow: "Too many days in a row",
  sundayWorkerWeekendOff: "Sunday workers due a weekend off",
  eightDaysOffInFourWeeks: "Fewer than 8 days off in 4 weeks",
  breakAfterLongDays: "Less than 48 hours off after several long days",
  tooManyLongDays: "Too many days over 10 hours",
  fullTimeDaysOff: "Full timers short of days off",
  fullTimeDaysInARow: "Full timers with too many days in a row",
  timeOff: "Shifts on a day someone asked to have off",
  outsideAvailability: "Shifts outside someone's availability",
};

export const ruleGroupWords = (rule: RosterRuleKind): string => RULE_GROUP_WORDS[rule];

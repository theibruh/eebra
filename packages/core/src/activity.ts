import { breaksInWords, sameBreaks, type PlannedBreak, type ShiftWithBreaks } from "./shift-breaks.ts";
import { sameArea, type JobArea } from "./job-areas.ts";
import { clockTimesWords, type DecisionChoice } from "./clock-inbox.ts";
import type { EebraAccessTier } from "./constants.ts";
import { localMomentIn, type StoreTimeZone } from "./kiosk.ts";
import { WEEKDAY_NAMES, isoWeekday } from "./roster-week.ts";
import { formatClockTime } from "./shift-math.ts";
import type { RequestKind } from "./staff-requests.ts";
import type { ClockBreak, DecisionKind } from "./clock-times.ts";

// Activity history: one permanent record for each thing an owner or manager did that someone else cares about.
// Written in the same transaction as the change it describes, never edited and never deleted by any route.
// The words are saved as they read on the day, so a later rename or delete never changes what the history says.
// Never put in here: a PIN, a key, a date of birth, a pay amount, or a note or reason someone typed about time off,
// availability or a sick call. The one reason kept is why clock times were corrected or added, since that is the point
// of the paper trail (Fair Work Regulations r.3.44).

export const ACTIVITY_KINDS = [
  "timeOff",
  "availability",
  "clockTimes",
  "roster",
  "staff",
  "signIn",
  "kiosk",
  "shifts",
  "store",
  "managers",
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export const ACTIVITY_KIND_LABELS: Record<ActivityKind, string> = {
  timeOff: "Time off",
  availability: "Availability",
  clockTimes: "Clock times",
  roster: "Roster",
  staff: "Staff list",
  signIn: "Staff sign ins",
  kiosk: "Kiosks and PINs",
  shifts: "Shifts",
  store: "Stores",
  managers: "Managers",
};

export function isActivityKind(raw: unknown): raw is ActivityKind {
  return typeof raw === "string" && (ACTIVITY_KINDS as readonly string[]).includes(raw);
}

// Entries on one screen of the Activity page
export const ACTIVITY_PAGE_SIZE = 50;
export const ACTIVITY_TEXT_CEILING = 300;
export const ACTIVITY_SIDE_CEILING = 200;
const NAME_CEILING = 254;

// Who it was about: a person on a Staff list, or a manager's login
export interface ActivityAbout {
  staffId?: string;
  userId?: string;
  name: string;
}

// What happened. In `what`, {who} and {whose} stand for the person it was about, so the same event reads
// "approved Sam Lee's annual leave" or "approved their own annual leave".
export interface ActivityEvent {
  kind: ActivityKind;
  // A short fixed name for the action, for example "request.approve"
  action: string;
  what: string;
  about?: ActivityAbout;
  before?: string | null;
  after?: string | null;
}

export interface ActivityActor {
  orgId: string;
  userId: string;
  email: string;
  role: EebraAccessTier;
}

// PK ORG#<orgId>, SK ACTIVITY#<at>#<activityId>: the whole business in time order.
// GSI1PK ACT#<storeId>, GSI1SK <at>#<activityId>: one store in time order. Records about managers belong to no
// store and carry no index key, so no store view can ever show them.
export interface ActivityRecord {
  PK: string;
  SK: string;
  GSI1PK?: string;
  GSI1SK?: string;
  orgId: string;
  activityId: string;
  at: string;
  kind: ActivityKind;
  action: string;
  // Name as it was then, so a deleted store still reads right
  storeId: string | null;
  storeName: string | null;
  byUserId: string;
  byEmail: string;
  byRole: EebraAccessTier;
  what: string;
  aboutStaffId: string | null;
  aboutUserId: string | null;
  aboutName: string | null;
  before: string | null;
  after: string | null;
  // They did it to their own request, availability, clock times, shift or details
  ownItem: boolean;
  // A manager could only do it because the owner gave them admin access
  usedAdminAccess: boolean;
}

export const ACTIVITY_PREFIX = "ACTIVITY#";

export function activityStoreKey(storeId: string): string {
  return `ACT#${storeId}`;
}

export function clip(text: string, ceiling: number): string {
  // Line breaks and other control characters would only break the one line layout
  const clean = text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  const letters = [...clean];
  return letters.length <= ceiling ? clean : `${letters.slice(0, ceiling - 1).join("")}…`;
}

function possessive(name: string): string {
  return `${name}'s`;
}

export function buildActivityRecord(input: {
  actor: ActivityActor;
  store: { storeId: string; name: string } | null;
  event: ActivityEvent;
  at: string;
  activityId: string;
  ownItem: boolean;
  usedAdminAccess: boolean;
}): ActivityRecord {
  const { actor, store, event, at, activityId, ownItem } = input;
  const name = event.about ? clip(event.about.name, NAME_CEILING) || "Someone" : null;
  // One pass over the template only, so a name that happens to hold {who} is never read as one
  const words = event.what.replace(/\{(who|whose)\}/g, (_match, slot: string) => {
    if (ownItem) return slot === "who" ? "themselves" : "their own";
    const shown = clip(name ?? "someone", 80);
    return slot === "who" ? shown : possessive(shown);
  });
  const side = (text: string | null | undefined) => (text ? clip(text, ACTIVITY_SIDE_CEILING) || null : null);
  return {
    PK: `ORG#${actor.orgId}`,
    SK: `${ACTIVITY_PREFIX}${at}#${activityId}`,
    ...(store ? { GSI1PK: activityStoreKey(store.storeId), GSI1SK: `${at}#${activityId}` } : {}),
    orgId: actor.orgId,
    activityId,
    at,
    kind: event.kind,
    action: event.action,
    storeId: store?.storeId ?? null,
    storeName: store ? clip(store.name, 80) : null,
    byUserId: actor.userId,
    byEmail: clip(actor.email, NAME_CEILING),
    byRole: actor.role,
    what: clip(words, ACTIVITY_TEXT_CEILING),
    aboutStaffId: event.about?.staffId ?? null,
    aboutUserId: event.about?.userId ?? null,
    aboutName: name,
    before: side(event.before),
    after: side(event.after),
    ownItem,
    usedAdminAccess: input.usedAdminAccess,
  };
}

// ---------------------------------------------------------------- words

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dateParts(date: string): [number, number, number] {
  return date.split("-").map(Number) as [number, number, number];
}

// " 2027" when the date is in another year than the action, so old history never leaves the year to guess
function yearIfOther(date: string, at: string): string {
  return date.slice(0, 4) === at.slice(0, 4) ? "" : ` ${date.slice(0, 4)}`;
}

// "Tue 5 Jan"
export function activityDay(date: string, at: string): string {
  const [, month, day] = dateParts(date);
  return `${WEEKDAY_NAMES[isoWeekday(date) - 1]!.slice(0, 3)} ${day} ${MONTHS[month - 1]}${yearIfOther(date, at)}`;
}

// "4 Jan", "4 to 6 Jan" or "30 Dec to 2 Jan"
export function activityRange(start: string, end: string, at: string): string {
  const [startYear, startMonth, startDay] = dateParts(start);
  const [endYear, endMonth, endDay] = dateParts(end);
  const last = `${endDay} ${MONTHS[endMonth - 1]}${yearIfOther(end, at)}`;
  if (start === end) return last;
  if (startYear === endYear && startMonth === endMonth) return `${startDay} to ${last}`;
  return `${startDay} ${MONTHS[startMonth - 1]}${startYear === endYear ? "" : yearIfOther(start, at)} to ${last}`;
}

function weekWords(weekStart: string, at: string): string {
  return `the week of ${activityRange(weekStart, weekStart, at)}`;
}

// "A, B and 3 more"
export function listWords(names: readonly string[], shown = 4): string {
  if (names.length === 0) return "none";
  if (names.length > shown) return `${names.slice(0, shown).join(", ")} and ${names.length - shown} more`;
  if (names.length === 1) return names[0]!;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function countOf(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

// "Morning, 9:00am to 5:00pm"
export function shiftWords(shift: { name: string; startTime: string; endTime: string; unpaidBreakMinutes?: number; breaks?: PlannedBreak[]; area?: JobArea | null }): string {
  const times = `${shift.name}, ${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}${shift.area ? ` in ${shift.area.name}` : ""}`;
  if (shift.unpaidBreakMinutes === undefined) return times;
  if (shift.breaks) return `${times}, ${breaksInWords({ ...shift, unpaidBreakMinutes: shift.unpaidBreakMinutes })}`;
  return shift.unpaidBreakMinutes === 0 ? `${times}, no unpaid break` : `${times}, ${shift.unpaidBreakMinutes} min unpaid break`;
}

function momentOf(zone: StoreTimeZone, iso: string, at: string): { time: string; day: string } {
  const local = localMomentIn(zone, Date.parse(iso));
  return { time: formatClockTime(local.time), day: activityDay(local.date, at) };
}

// Sick or carer's leave reads as personal leave: enough to know what was decided, no more than that
const REQUEST_WORDS: Record<RequestKind, string> = {
  unavailable: "time off (can't work)",
  annualLeave: "annual leave",
  personalLeave: "personal leave",
  other: "other leave",
};

// A typed reason never reads as one of the {who} slots
function plainReason(reason: string): string {
  return reason.replace(/[{}]/g, "");
}

const CHANGED_TO: Partial<Record<DecisionChoice, string>> = {
  approve: "Approved",
  reject: "Not approved",
  notGiven: "The meal break wasn't given",
  declined: "It was offered and they chose not to take it",
};

type Decided = "approve" | "reject" | "cancel";
const DECIDED_VERBS: Record<Decided, string> = { approve: "approved", reject: "didn't approve", cancel: "cancelled" };

interface Person {
  staffId: string;
  name: string;
}

const TICK_LABELS: Record<string, string> = {
  extraHoursAgreed: "extra hours agreed in writing",
  noSchoolToday: "no school today",
  dayOffMoved: "day off moved",
};

// What a staff edit changed, by name. staffSide says which values are shown too.
const STAFF_FIELD_LABELS: Record<string, string> = {
  fullName: "name",
  dateOfBirth: "date of birth",
  positionTitle: "position",
  maxWeeklyHours: "max weekly hours",
  employmentType: "employment type",
  standingShifts: "usual shifts",
  areaIds: "areas",
  certificates: "certificates",
  classificationLevel: "level",
  classification: "level",
  startDate: "start date",
  contactEmail: "email",
  contactPhone: "phone",
};

const STORE_FIELD_LABELS: Record<string, string> = {
  name: "name",
  address: "address",
  weekStartDay: "week start day",
  openingHours: "opening hours",
  awardCode: "award",
  jurisdiction: "state",
  holidayRegion: "holiday region",
  spanException: "store type",
  inBrokenHill: "Broken Hill",
  hospitalityBusiness: "business type",
  policies: "notice rules",
  kioskSettings: "kiosk settings",
  areas: "areas",
  wageTarget: "weekly wage target",
};

function sameValue(left: unknown, right: unknown): boolean {
  const flat = (value: unknown): string =>
    JSON.stringify(value ?? null, (_key, inner: unknown) =>
      typeof inner === "object" && inner !== null && !Array.isArray(inner)
        ? Object.fromEntries(Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
        : inner,
    );
  return flat(left) === flat(right);
}

function awayWords(absence: { paidLeave: boolean } | null | undefined): string {
  return absence ? (absence.paidLeave ? "Away, paid leave" : "Away, no paid leave") : "Working";
}

function awaySides(before: { paidLeave: boolean } | null | undefined, after: { paidLeave: boolean } | null | undefined): { before?: string; after?: string } {
  if (after === undefined) return {};
  return { before: awayWords(before), after: awayWords(after) };
}

const EMPLOYMENT_WORDS: Record<string, string> = { casual: "Casual", partTime: "Part time", fullTime: "Full time" };

// Name, type, level, start date and usual shifts, only the ones that changed. Dates of birth, contact details and
// allowances stay named but not shown.
function staffSide(record: Record<string, unknown>, level: string | null, changed: (key: string) => boolean): string {
  const parts: string[] = [];
  if (changed("fullName")) parts.push(String(record.fullName));
  if (changed("employmentType")) parts.push(EMPLOYMENT_WORDS[String(record.employmentType)] ?? "Type not set");
  if (changed("classification")) {
    parts.push(level ?? "No level");
  }
  if (changed("startDate")) parts.push(typeof record.startDate === "string" ? `Started ${record.startDate}` : "No start date");
  if (changed("maxWeeklyHours")) parts.push(typeof record.maxWeeklyHours === "number" ? `Up to ${record.maxWeeklyHours}h a week` : "No hour limit");
  if (changed("standingShifts")) {
    const week = (record.standingShifts ?? {}) as Record<string, string | null>;
    const days = WEEKDAY_NAMES.filter((_, index) => week[String(index + 1)]).map((name) => name.slice(0, 3));
    parts.push(days.length === 0 ? "No usual shifts" : `Usual shifts ${days.join(", ")}`);
  }
  return parts.join(", ");
}

// The plain names of the fields that really changed. A field with no label of its own is a pay setting.
export function changedFieldLabels(before: object, sent: object, labels: Record<string, string>, otherLabel: string): string[] {
  const saved = before as Record<string, unknown>;
  const found: string[] = [];
  for (const [key, value] of Object.entries(sent)) {
    if (value === undefined || sameValue(saved[key], value)) continue;
    const label = labels[key] ?? otherLabel;
    if (!found.includes(label)) found.push(label);
  }
  return found;
}

interface PayrollMatchSides {
  payItems: Record<string, string>;
  people: Record<string, { lastName: string; firstName: string; employeeNumber: string }>;
}

// Each value that is not the same on both sides, old then new
function differing(before: Record<string, string>, after: Record<string, string>): [string | undefined, string | undefined][] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return keys.filter((key) => before[key] !== after[key]).map((key) => [before[key], after[key]]);
}

type ChangedShift = ShiftWithBreaks & { endTime: string; staffNote?: string | null; area?: JobArea | null };

export const activityOf = {
  // ---- time off and availability
  requestDecided(person: Person, action: Decided, request: { kind: RequestKind; startDate: string; endDate: string; shortNotice: boolean }, at: string): ActivityEvent {
    const late = action === "approve" && request.shortNotice ? ", as a short notice exception" : "";
    return {
      kind: "timeOff",
      action: `request.${action}`,
      what: `${DECIDED_VERBS[action]} {whose} ${REQUEST_WORDS[request.kind]}, ${activityRange(request.startDate, request.endDate, at)}${late}`,
      about: person,
    };
  },
  requestEntered(person: Person, request: { kind: RequestKind; startDate: string; endDate: string; shortNotice: boolean }, at: string): ActivityEvent {
    const late = request.shortNotice ? ", as a short notice exception" : "";
    return {
      kind: "timeOff",
      action: "request.enter",
      what: `entered and approved {whose} ${REQUEST_WORDS[request.kind]}, ${activityRange(request.startDate, request.endDate, at)}${late}`,
      about: person,
    };
  },
  availabilityDecided(person: Person, action: Decided, effectiveFrom: string, shortNotice: boolean, at: string): ActivityEvent {
    const late = action === "approve" && shortNotice ? ", as a short notice exception" : "";
    return {
      kind: "availability",
      action: `availability.${action}`,
      what: `${DECIDED_VERBS[action]} {whose} availability from ${activityRange(effectiveFrom, effectiveFrom, at)}${late}`,
      about: person,
    };
  },
  availabilitySet(person: Person, effectiveFrom: string, shortNotice: boolean, at: string): ActivityEvent {
    return {
      kind: "availability",
      action: "availability.set",
      what: `set {whose} availability from ${activityRange(effectiveFrom, effectiveFrom, at)}${shortNotice ? ", as a short notice exception" : ""}`,
      about: person,
    };
  },

  // ---- clock times, in the store's own time
  clockDecided(
    person: Person,
    record: { date: string; timeZone: StoreTimeZone; inAt: string; outAt: string | null; breaks: ClockBreak[]; rostered: { startAt: string; endAt: string } | null },
    kind: DecisionKind,
    choice: DecisionChoice,
    finishAt: string | null,
    at: string,
    // What the answer said before, when this one changes it
    was: string | null = null,
  ): ActivityEvent {
    if (was !== null) {
      const event = activityOf.clockDecided(person, record, kind, choice, finishAt, at);
      const now = event.after ?? CHANGED_TO[choice] ?? null;
      return { ...event, action: `${event.action}.changed`, what: `changed an answer: ${event.what}`, before: was, after: now };
    }
    const time = (iso: string | null | undefined) => (iso ? momentOf(record.timeZone, iso, at).time : "an unknown time");
    const day = activityDay(record.date, at);
    const base = { kind: "clockTimes" as const, action: `clock.${kind}.${choice}`, about: person };
    if (kind === "earlyStart") {
      return {
        ...base,
        what: `decided {whose} early start on ${day}`,
        before: `Clocked in ${time(record.inAt)}, rostered from ${time(record.rostered?.startAt)}`,
        after: `Paid from ${time(choice === "clockIn" ? record.inAt : record.rostered?.startAt)}`,
      };
    }
    if (kind === "lateFinish") {
      return {
        ...base,
        what: `decided {whose} late finish on ${day}`,
        before: `Clocked out ${time(record.outAt)}, rostered to ${time(record.rostered?.endAt)}`,
        after: `Paid to ${time(choice === "clockOut" ? record.outAt : record.rostered?.endAt)}`,
      };
    }
    if (kind === "unrostered") {
      return { ...base, what: `${choice === "approve" ? "approved" : "didn't approve"} {whose} clock in with no rostered shift on ${day}` };
    }
    if (kind === "noMealBreak") {
      return {
        ...base,
        what: `answered about {whose} missing meal break on ${day}`,
        after: CHANGED_TO[choice],
      };
    }
    if (kind === "tabletTime") {
      return { ...base, what: `confirmed {whose} times from the tablet on ${day}`, after: clockTimesWords(record.timeZone, { inAt: record.inAt, outAt: record.outAt, breaks: record.breaks }) };
    }
    const finish = finishAt ? momentOf(record.timeZone, finishAt, at) : null;
    return {
      ...base,
      what: `set {whose} finish time for ${day}`,
      before: `Clocked in ${time(record.inAt)}, no clock out`,
      after: finish ? `Finished ${finish.time} ${finish.day}` : null,
    };
  },

  // The words of the times come from clockTimesWords, so the history, the Clock times page and this always agree
  clockTimesCorrected(person: Person, date: string, before: string, after: string | null, reason: string, at: string): ActivityEvent {
    return {
      kind: "clockTimes",
      action: after === null ? "clock.notWorked" : "clock.corrected",
      what: `${after === null ? "marked {whose} clock time as not worked" : "corrected {whose} clock times"} on ${activityDay(date, at)}: ${plainReason(reason)}`,
      about: person,
      before,
      after: after ?? "Not worked, costs nothing",
    };
  },
  clockTimesAdded(person: Person, date: string, after: string, reason: string, at: string): ActivityEvent {
    return { kind: "clockTimes", action: "clock.added", what: `added clock times for {who} on ${activityDay(date, at)}: ${plainReason(reason)}`, about: person, before: "No clock times", after };
  },

  // ---- roster
  shiftAssigned(person: Person, date: string, before: string | null, after: string, covering: boolean, at: string): ActivityEvent {
    return {
      kind: "roster",
      action: "roster.assign",
      what: `${before ? "changed {whose} shift" : "rostered {who}"} on ${activityDay(date, at)}${covering ? ", covering for someone away" : ""}`,
      about: person,
      before,
      after,
    };
  },
  shiftCleared(person: Person, date: string, before: string | null, at: string): ActivityEvent {
    return { kind: "roster", action: "roster.clear", what: `took {who} off the roster on ${activityDay(date, at)}`, about: person, before };
  },
  // before: what was on the shift, so a changed or undone sick call still shows what it was
  shiftMarked(
    person: Person,
    date: string,
    // absence and covering: true when set, false when taken away, undefined when untouched. The reason stays on the shift.
    marks: { ticks: Partial<Record<string, boolean>>; absence?: { paidLeave: boolean } | null; covering?: boolean },
    at: string,
    before?: { absence?: { paidLeave: boolean } | null },
  ): ActivityEvent {
    const parts: string[] = [];
    if (marks.absence) parts.push(`marked {who} as away${marks.absence.paidLeave ? " on paid leave" : ""}`);
    if (marks.absence === null) parts.push("marked {who} as coming in after all");
    for (const [key, value] of Object.entries(marks.ticks)) {
      if (value === undefined) continue;
      parts.push(`${value ? "ticked" : "unticked"} "${TICK_LABELS[key] ?? key}" for {who}`);
    }
    if (marks.covering === true) parts.push("marked {whose} shift as covering for someone away");
    if (marks.covering === false) parts.push("took the cover label off {whose} shift");
    return { kind: "roster", action: "roster.mark", what: `${parts.join(", ")}, ${activityDay(date, at)}`, about: person, ...awaySides(before?.absence, marks.absence) };
  },
  // Times, breaks, area or the note for staff of one shift, changed by hand
  shiftChanged(person: Person, date: string, before: ChangedShift, after: ChangedShift, at: string): ActivityEvent {
    const sameTimes = before.startTime === after.startTime && before.endTime === after.endTime;
    const breaksMoved = !sameBreaks(before, after);
    const areaMoved = !sameArea(before, after);
    const noteChanged = (before.staffNote ?? null) !== (after.staffNote ?? null);
    const parts = [!sameTimes && "times", breaksMoved && "breaks", areaMoved && "area", noteChanged && "note"].filter((part) => part !== false);
    const words = (shift: ChangedShift) =>
      [
        !sameTimes && `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}`,
        breaksMoved && breaksInWords(shift),
        areaMoved && (shift.area?.name ?? "no area"),
        noteChanged && (shift.staffNote ? `note "${shift.staffNote}"` : "no note"),
      ]
        .filter((part) => part !== false)
        .join(", ");
    return { kind: "roster", action: "roster.change", what: `changed the ${listWords(parts)} on {whose} shift, ${activityDay(date, at)}`, about: person, before: words(before), after: words(after) };
  },
  // Open shifts and shifts staff offer. `words` is the shift, "Close, 2:00pm to 10:00pm".
  shiftLeftOpen(date: string, words: string, at: string): ActivityEvent {
    return { kind: "roster", action: "roster.open", what: `left a shift open for staff to ask for on ${activityDay(date, at)}`, after: words };
  },
  shiftOfferClosed(owner: Person | null, date: string, words: string, at: string): ActivityEvent {
    return {
      kind: "roster",
      action: "roster.openClose",
      what: owner ? `said no to {who} giving away their shift on ${activityDay(date, at)}` : `closed the open shift on ${activityDay(date, at)}`,
      ...(owner ? { about: owner } : {}),
      before: words,
    };
  },
  shiftOfferFilled(taker: Person, ownerName: string | null, date: string, words: string, at: string): ActivityEvent {
    return {
      kind: "roster",
      action: "roster.openFill",
      what: `gave {who} ${ownerName === null ? "the open shift" : "a shift someone else couldn't work"} on ${activityDay(date, at)}, as they asked`,
      about: taker,
      // Names stay out of the sentence, where only one can be filled in safely
      before: ownerName === null ? null : `${ownerName}: ${words}`,
      after: `${taker.name}: ${words}`,
    };
  },
  weekFilled(weekStart: string, planned: number, at: string, from: "standing" | "lastWeek"): ActivityEvent {
    return { kind: "roster", action: "roster.fill", what: `filled ${weekWords(weekStart, at)} from ${from === "standing" ? "usual shifts" : "the week before"}, ${countOf(planned, "shift", "shifts")}` };
  },
  weekFillShort(weekStart: string, added: number, planned: number, at: string): ActivityEvent {
    return {
      kind: "roster",
      action: "roster.fillShort",
      what: `only added ${added} of the ${countOf(planned, "shift", "shifts")} when filling ${weekWords(weekStart, at)}, the week changed meanwhile`,
    };
  },
  weekPublished(weekStart: string, publish: { firstPublish: boolean; shiftCount: number; changeCount: number }, at: string): ActivityEvent {
    const week = weekWords(weekStart, at);
    const what = publish.firstPublish
      ? `published ${week}, ${countOf(publish.shiftCount, "shift", "shifts")}`
      : publish.changeCount > 0
        ? `published ${countOf(publish.changeCount, "change", "changes")} to ${week}`
        : `published ${week} again, no changes`;
    return { kind: "roster", action: "roster.publish", what };
  },
  weekLocked(weekStart: string, at: string): ActivityEvent {
    return { kind: "roster", action: "roster.lock", what: `locked ${weekWords(weekStart, at)}` };
  },
  weekUnlocked(weekStart: string, at: string): ActivityEvent {
    return { kind: "roster", action: "roster.unlock", what: `unlocked ${weekWords(weekStart, at)}` };
  },

  // ---- staff and sign ins
  staffAdded(person: Person): ActivityEvent {
    return { kind: "staff", action: "staff.add", what: "added {who} to the Staff list", about: person };
  },
  // Null when nothing really changed. levels: the pay level in words, worked out where the award data is.
  staffEdited(
    before: { staffId: string; fullName: string; [field: string]: unknown },
    sent: { fullName?: string; [field: string]: unknown },
    levels: { before: string | null; after: string | null } = { before: null, after: null },
  ): ActivityEvent | null {
    const labels = changedFieldLabels(before, sent, STAFF_FIELD_LABELS, "pay settings");
    if (labels.length === 0) return null;
    const changed = (key: string) => sent[key] !== undefined && !sameValue(before[key], sent[key]);
    const sides = { before: staffSide(before, levels.before, changed), after: staffSide({ ...before, ...sent }, levels.after, changed) };
    return {
      kind: "staff",
      action: "staff.edit",
      what: `changed {whose} staff details: ${listWords(labels, 20)}`,
      about: { staffId: before.staffId, name: before.fullName },
      ...(sides.before ? sides : {}),
    };
  },
  staffDeleted(person: Person): ActivityEvent {
    return { kind: "staff", action: "staff.delete", what: "deleted {who} from the Staff list", about: person };
  },
  signInGiven(person: Person, outcome: "invited" | "linked" | "resent"): ActivityEvent {
    const what =
      outcome === "invited" ? "invited {who} to sign in" : outcome === "linked" ? "linked {who} to a sign in that already exists" : "sent {who} the invite email again";
    return { kind: "signIn", action: `signIn.${outcome}`, what, about: person };
  },
  signInRemoved(person: Person): ActivityEvent {
    return { kind: "signIn", action: "signIn.remove", what: "removed {whose} sign in at this store", about: person };
  },

  // ---- kiosk
  pinSet(person: Person): ActivityEvent {
    return { kind: "kiosk", action: "pin.set", what: "set {whose} kiosk PIN", about: person };
  },
  pinRemoved(person: Person): ActivityEvent {
    return { kind: "kiosk", action: "pin.remove", what: "removed {whose} kiosk PIN", about: person };
  },
  kioskOn(label: string): ActivityEvent {
    return { kind: "kiosk", action: "kiosk.on", what: `switched on the kiosk "${label}"` };
  },
  kioskOff(label: string): ActivityEvent {
    return { kind: "kiosk", action: "kiosk.off", what: `switched off the kiosk "${label}"` };
  },

  // ---- shifts to pick from
  templateAdded(template: Parameters<typeof shiftWords>[0]): ActivityEvent {
    return { kind: "shifts", action: "template.add", what: `added the shift ${template.name}`, after: shiftWords(template) };
  },
  templateEdited(before: Parameters<typeof shiftWords>[0], after: Parameters<typeof shiftWords>[0]): ActivityEvent | null {
    if (shiftWords(before) === shiftWords(after)) return null;
    return { kind: "shifts", action: "template.edit", what: `changed the shift ${before.name}`, before: shiftWords(before), after: shiftWords(after) };
  },
  templateDeleted(template: Parameters<typeof shiftWords>[0]): ActivityEvent {
    return { kind: "shifts", action: "template.delete", what: `deleted the shift ${template.name}`, before: shiftWords(template) };
  },

  // ---- stores
  storeAdded(name: string): ActivityEvent {
    return { kind: "store", action: "store.add", what: `added the store ${name}` };
  },
  storeEdited(before: { name: string; [field: string]: unknown }, sent: { name?: string; [field: string]: unknown }): ActivityEvent | null {
    const labels = changedFieldLabels(before, sent, STORE_FIELD_LABELS, "settings");
    if (labels.length === 0) return null;
    const renamed = sent.name !== undefined && sent.name !== before.name;
    return {
      kind: "store",
      action: "store.edit",
      what: `changed the store's settings: ${listWords(labels, 20)}`,
      ...(renamed ? { before: before.name, after: sent.name } : {}),
    };
  },
  payrollMatchSaved(before: PayrollMatchSides, after: PayrollMatchSides): ActivityEvent {
    // Employee numbers stay off the history, so for people it only says how many changed
    const words = (match: PayrollMatchSides) => Object.fromEntries(Object.entries(match.people).map(([id, person]) => [id, JSON.stringify([person.lastName, person.firstName, person.employeeNumber])]));
    const people = differing(words(before), words(after)).length;
    const items = differing(before.payItems, after.payItems);
    const side = (which: 0 | 1) => items.map((pair) => pair[which] ?? "none").join(", ");
    return {
      kind: "store",
      action: "store.payrollMatch",
      what: `changed the MYOB pay items or employee numbers used for the payroll file${people > 0 ? `, ${countOf(people, "person", "people")}` : ""}`,
      ...(items.length > 0 ? { before: side(0), after: side(1) } : {}),
    };
  },
  // ---- Xero. Names of people and hours, never an id, a sign in or an amount of money.
  xeroConnected(business: string): ActivityEvent {
    return { kind: "store", action: "xero.connect", what: `connected the Xero business ${business}` };
  },
  xeroDisconnected(business: string): ActivityEvent {
    return { kind: "store", action: "xero.disconnect", what: `disconnected the Xero business ${business}` };
  },
  xeroManagersMaySend(may: boolean): ActivityEvent {
    return { kind: "store", action: "xero.managers", what: may ? "let managers send timesheets to Xero" : "stopped managers sending timesheets to Xero" };
  },
  // before and after are already in words: pay type to Xero's name for it, person to their name in Xero
  xeroMatchSaved(before: Record<string, string>, after: Record<string, string>): ActivityEvent {
    const keys = Object.keys({ ...before, ...after }).filter((key) => before[key] !== after[key]);
    const words = (match: Record<string, string>) => (keys.length === 0 ? null : listWords(keys.map((key) => `${key}: ${match[key] ?? "not matched"}`), 6));
    return { kind: "store", action: "xero.match", what: "changed which pay types and people are which in Xero", before: words(before), after: words(after) };
  },
  xeroSending(period: { from: string; to: string }, people: number, hours: number, again: boolean, at: string): ActivityEvent {
    return { kind: "store", action: again ? "xero.sendAgain" : "xero.send", what: `${again ? "sent again" : "sent"} ${countOf(people, "timesheet", "timesheets")} to Xero for ${activityRange(period.from, period.to, at)}, ${hours}h` };
  },
  xeroNotSent(period: { from: string; to: string }, names: readonly string[], at: string): ActivityEvent {
    return { kind: "store", action: "xero.failed", what: `tried to send ${listWords(names)} to Xero for ${activityRange(period.from, period.to, at)}, and Xero hasn't confirmed ${names.length === 1 ? "it" : "them"}` };
  },
  storeRemoved(name: string): ActivityEvent {
    return { kind: "store", action: "store.remove", what: `removed the store ${name}` };
  },
  storeRestored(name: string): ActivityEvent {
    return { kind: "store", action: "store.restore", what: `restored the store ${name}` };
  },
  // Deleting takes a while on a big store, so both ends are kept: the moment there was no way back, and the end
  storeDeleteStarted(name: string): ActivityEvent {
    return { kind: "store", action: "store.deleteStart", what: `started deleting the store ${name} for good` };
  },
  storeDeleted(name: string): ActivityEvent {
    return { kind: "store", action: "store.delete", what: `deleted the store ${name} for good` };
  },
  accountClosed(): ActivityEvent {
    return { kind: "store", action: "account.close", what: "closed the Eebra account" };
  },
  accountReopened(): ActivityEvent {
    return { kind: "store", action: "account.reopen", what: "opened the Eebra account again" };
  },
  accountClosedByEebra(why: string): ActivityEvent {
    return { kind: "store", action: "account.closeUnpaid", what: `closed the Eebra account, because ${why}` };
  },
  planChosen(price: string): ActivityEvent {
    return { kind: "store", action: "plan.choose", what: `chose a plan of ${price}` };
  },
  planStopped(): ActivityEvent {
    return { kind: "store", action: "plan.stop", what: "stopped the plan" };
  },
  planKept(): ActivityEvent {
    return { kind: "store", action: "plan.keep", what: "kept the plan after all" };
  },

  // ---- managers, seen by the owner only
  managerInvited(manager: { userId: string; email: string }, storeNames: readonly string[], promoted: boolean): ActivityEvent {
    return {
      kind: "managers",
      action: promoted ? "manager.promote" : "manager.invite",
      what: promoted ? "made {who} a manager" : "invited {who} as a manager",
      about: { userId: manager.userId, name: manager.email },
      after: `Stores: ${listWords(storeNames)}`,
    };
  },
  managerInviteResent(manager: { userId: string; email: string }): ActivityEvent {
    return { kind: "managers", action: "manager.inviteResent", what: "sent {who} their manager invite again", about: { userId: manager.userId, name: manager.email } };
  },
  managerStoresChanged(manager: { userId: string; email: string }, before: readonly string[], after: readonly string[]): ActivityEvent {
    return {
      kind: "managers",
      action: "manager.stores",
      what: "changed which stores {who} manages",
      about: { userId: manager.userId, name: manager.email },
      before: listWords(before),
      after: listWords(after),
    };
  },
  managerRemoved(manager: { userId: string; email: string }): ActivityEvent {
    return { kind: "managers", action: "manager.remove", what: "removed {who} as a manager", about: { userId: manager.userId, name: manager.email } };
  },
  managerMadeStaff(manager: { userId: string; email: string }, storeNames: readonly string[]): ActivityEvent {
    return {
      kind: "managers",
      action: "manager.demote",
      what: "changed {who} from a manager to staff",
      about: { userId: manager.userId, name: manager.email },
      before: `Manager of: ${listWords(storeNames)}`,
      after: "Staff only",
    };
  },
  adminAccessChanged(manager: { userId: string; email: string }, given: boolean): ActivityEvent {
    return {
      kind: "managers",
      action: given ? "manager.adminOn" : "manager.adminOff",
      what: given ? "gave {who} admin access" : "took away {whose} admin access",
      about: { userId: manager.userId, name: manager.email },
    };
  },
};

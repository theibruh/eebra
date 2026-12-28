import { answerNumber, historyLines, type AddedBy, type ClockTimes, type TimeAnswer, type TimeCorrection } from "./clock-corrections.ts";
import { dayWords, decidedWords, timeWords } from "./clock-inbox.ts";
import { recordPay, type PayClockRecord, type RecordPay, type RecordPayStatus } from "./clock-pay.ts";
import { breakWords } from "./clock-times.ts";
import type { PayDecision } from "./clock-pay.ts";
import { localMomentIn, type StoreTimeZone } from "./kiosk.ts";
import { isAreaMove, isNoteOnly, publishHistorySummary, sameDetails, type PublishedChange } from "./roster-lifecycle.ts";
import { addDays, WEEKDAY_NAMES } from "./roster-week.ts";
import { formatClockTime, measureShift } from "./shift-math.ts";
import type { RosterCostPerson, RosterCostStore } from "./roster-cost.ts";
import type { RecordsWageWeek } from "./records-wages.ts";
import { breakLines, breaksInWords, type PlannedBreak } from "./shift-breaks.ts";
import type { SettingWords } from "./store-settings-words.ts";
import { ABSENCE_REASON_LABELS, type ShiftAbsence } from "./shift-absence.ts";
import { describeWindowTimes, type WeekAvailability } from "./staff-availability.ts";
import { REQUEST_KIND_LABELS, type RequestKind, type RequestOverride, type RequestStatus } from "./staff-requests.ts";
import { WEEKDAY_KEYS, type EmploymentType, type FormerStaffRecord, type PublishedShift, type RosterStatus, type StandingShifts } from "./types.ts";
import { CHECKLIST_WORDS, RECORDS_RULE, SEVEN_YEAR_CHECKLIST } from "./seven-year-records.ts";
import { writeSmallXlsx, type XlsxCell, type XlsxColumn, type XlsxSheet } from "./xlsx.ts";

// A store's records as one Excel file for its owner: for an accountant, a Fair Work inspector, or before a store is
// deleted for good. The browser asks the API a few weeks at a time and this puts the answers together, so the API never
// holds a whole store at once. Pure, so it is unit tested. The only money is Eebra's own estimate (records-wages.ts).

// The most days one answer covers. A week at least, so a roster week is never split.
export const RECORDS_MAX_DAYS = 31;

// What the store is now, whatever period is asked for
export interface StoreRecordsStart {
  store: { name: string; address: string | null; createdAt: string; weekStartDay: number; award: string | null; state: string | null };
  // Null when the store has no state
  timeZone: StoreTimeZone | null;
  serverTime: string;
  // The first and last day with a roster, a clock time or a request. Null when there are none.
  firstDay: string | null;
  lastDay: string | null;
  // The rest of the store's settings, in words
  settings: SettingWords[];
  staff: RecordsPerson[];
  // People no longer on the Staff list. Anyone deleted before Eebra kept their details has only a name.
  formerStaff: { staffId: string; fullName: string; details?: FormerStaffDetails }[];
  shiftTemplates: { templateId: string; name: string; startTime: string; endTime: string; unpaidBreakMinutes: number; breaks?: PlannedBreak[] }[];
  availability: RecordsAvailability[];
  // What the wage estimates are worked out from: the store and its people as they are now, and what was kept of anyone
  // deleted since Eebra began keeping it
  wages?: { store: RosterCostStore; people: RosterCostPerson[]; formerPeople: RosterCostPerson[] };
}

export type FormerStaffDetails = Pick<FormerStaffRecord, "dateOfBirth" | "positionTitle" | "employmentType" | "startDate" | "level" | "usualShifts" | "payDetails" | "createdAt" | "removedAt" | "removedByEmail">;

export interface RecordsPerson {
  staffId: string;
  fullName: string;
  dateOfBirth: string;
  contactEmail: string | null;
  contactPhone: string | null;
  positionTitle: string | null;
  // The areas they can work in, in words. Null for anywhere.
  areas: string | null;
  // What they hold and when it runs out, in words. Null for none.
  certificates: string | null;
  employmentType: EmploymentType | null;
  startDate: string | null;
  // Their award level in words
  level: string | null;
  payDetails: string;
  maxWeeklyHours: number | null;
  standingShifts: StandingShifts;
  canSignIn: boolean;
  createdAt: string;
}

interface RecordsDecided {
  status: RequestStatus;
  note: string | null;
  daysGiven: number;
  daysRequired: number;
  shortNotice: boolean;
  createdAt: string;
  createdByEmail: string;
  createdByManager: boolean;
  decidedAt: string | null;
  decidedByEmail: string | null;
  decisionNote: string | null;
  override: Pick<RequestOverride, "reason"> | null;
  cancelledAt: string | null;
  cancelledByEmail: string | null;
}

export interface RecordsRequest extends RecordsDecided {
  staffId: string;
  kind: RequestKind;
  startDate: string;
  endDate: string;
}

export interface RecordsAvailability extends RecordsDecided {
  staffId: string;
  effectiveFrom: string;
  days: WeekAvailability;
}

export interface RecordsDraftShift extends PublishedShift {
  extraHoursAgreed: boolean;
  noSchoolToday: boolean;
  dayOffMoved: boolean;
  absence: ShiftAbsence | null;
  coversStaffId: string | null;
}

export interface RecordsWeek {
  weekStart: string;
  status: RosterStatus;
  // The copy staff were shown, null when the week was never published
  published: PublishedShift[] | null;
  // Set while the week is locked
  locked: { at: string; byEmail: string | null } | null;
  draft: RecordsDraftShift[];
}

export interface RecordsClock {
  // As it stands now, with any correction in it
  record: PayClockRecord & { fullName: string; timeZone: StoreTimeZone; rostered: (PayClockRecord["rostered"] & { templateName: string }) | null };
  // The answers that count now
  decisions: PayDecision[];
  original: ClockTimes;
  addedBy: AddedBy | null;
  corrections: TimeCorrection[];
  // Every answer ever given
  answers: (TimeAnswer & { reason: string | null; decidedAt: string; decidedByEmail: string })[];
}

export interface RecordsPublish {
  weekStart: string;
  at: string;
  byEmail: string;
  firstPublish: boolean;
  shiftCount: number;
  changeCount: number;
  changes: PublishedChange[];
  names: Record<string, string>;
}

export interface RecordsAgreement {
  publishAt: string;
  date: string;
  staffId: string;
  agreedAt: string;
  email: string;
}

// The dated records from one day to another: roster weeks and publishes by the day the week starts, clock times by the
// day of the shift, requests by their first day. So days asked for in turn never miss or repeat one. Time off that
// began before the first span and runs into it is asked for on its own (RecordsEarlierRequests).
export interface StoreRecordsDays {
  from: string;
  to: string;
  weeks: RecordsWeek[];
  clock: RecordsClock[];
  requests: RecordsRequest[];
  publishes: RecordsPublish[];
  agreements: RecordsAgreement[];
}

// Time off that starts before a day and ends on or after it
export interface RecordsEarlierRequests {
  requests: RecordsRequest[];
}

export interface RecordsPeriod {
  from: string;
  to: string;
}

// The spans to ask for, in order. They start 27 days early, for the roster week the first day falls in and the 3 weeks
// before it that overtime can depend on, and end a week late for the same reason. Only the period itself is in the file.
export function recordsSpans(period: RecordsPeriod, days: number = RECORDS_MAX_DAYS): RecordsPeriod[] {
  const spans: RecordsPeriod[] = [];
  const end = addDays(period.to, 7);
  for (let from = addDays(period.from, -27); from <= end; from = addDays(from, days)) {
    const last = addDays(from, days - 1);
    spans.push({ from, to: last < end ? last : end });
  }
  return spans;
}

export interface RecordsPeriodChoice extends RecordsPeriod {
  id: string;
  label: string;
}

// What an owner can pick: everything, or one financial year (July to June) that has records in it, newest first
export function recordsPeriodChoices(start: Pick<StoreRecordsStart, "firstDay" | "lastDay">, today: string): RecordsPeriodChoice[] {
  const { firstDay, lastDay } = start;
  if (firstDay === null || lastDay === null) return [];
  const yearOf = (date: string) => Number(date.slice(0, 4)) - (date.slice(5) < "07-01" ? 1 : 0);
  const choices: RecordsPeriodChoice[] = [{ id: "all", label: "Everything", from: firstDay, to: lastDay }];
  for (let year = yearOf(lastDay); year >= yearOf(firstDay); year -= 1) {
    const now = yearOf(today);
    const which = year === now ? "This financial year" : year === now - 1 ? "Last financial year" : "Financial year";
    choices.push({ id: String(year), label: `${which}, July ${year} to June ${year + 1}`, from: `${year}-07-01`, to: `${year + 1}-06-30` });
  }
  return choices;
}

const EMPLOYMENT_WORDS: Record<EmploymentType, string> = { casual: "Casual", partTime: "Part time", fullTime: "Full time" };
const STATUS_WORDS: Record<RequestStatus, string> = { pending: "Waiting for an answer", approved: "Approved", rejected: "Not approved", cancelled: "Cancelled" };
const PAY_WORDS: Record<Exclude<RecordPayStatus, "paid">, string> = {
  stillIn: "Still clocked in",
  waitingApproval: "Waiting for approval, no shift was rostered",
  notApproved: "Not approved, no shift was rostered",
  waitingFinish: "No clock out, waiting for a manager to set the finish",
  notWorked: "Marked as not worked",
};

// What the counted hours come from: the clock, the roster or a manager, and any question still waiting
function countedWords(pay: RecordPay): string {
  if (pay.status !== "paid") return PAY_WORDS[pay.status];
  const start = pay.startFrom === "rostered" ? "the rostered start" : "the clock in";
  const finish = pay.endFrom === "setFinish" ? "the finish a manager set" : pay.endFrom === "rostered" ? "the rostered finish" : "the clock out";
  const answered = pay.startFrom === "rostered" || pay.endFrom === "rostered" ? ", as a manager answered" : "";
  const waiting = [pay.undecided.includes("earlyStart") && "the early start", pay.undecided.includes("lateFinish") && "the late finish", pay.undecided.includes("tabletTime") && "the times the tablet kept"].filter(Boolean).join(" or ");
  return `Counted from ${start} to ${finish}${answered}${waiting && `. A manager hasn't answered about ${waiting} yet`}`;
}

const text = (header: string, width: number): XlsxColumn => ({ header, kind: "text", width });
const note = (header: string, width: number): XlsxColumn => ({ header, kind: "note", width });
const date = (header: string): XlsxColumn => ({ header, kind: "date", width: 17 });
const hours = (header: string, width = 12): XlsxColumn => ({ header, kind: "hours", width });

const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
const inHours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;

function clean(words: readonly (string | false | null | undefined)[]): string {
  return words.filter((word) => !!word).join(". ");
}

export interface StoreRecordsSheets {
  sheets: XlsxSheet[];
  counts: { staff: number; shifts: number; clockTimes: number; requests: number; publishes: number };
}

export async function storeRecordsXlsx(start: StoreRecordsStart, days: readonly StoreRecordsDays[], period: RecordsPeriodChoice | null, earlier: readonly RecordsRequest[] = [], wages: readonly RecordsWageWeek[] | null = null): Promise<{ bytes: Uint8Array<ArrayBuffer>; counts: StoreRecordsSheets["counts"] }> {
  const { sheets, counts } = storeRecordsSheets(start, days, period, earlier, wages);
  return { bytes: await writeSmallXlsx(sheets), counts };
}

export function storeRecordsSheets(start: StoreRecordsStart, days: readonly StoreRecordsDays[], period: RecordsPeriodChoice | null, earlier: readonly RecordsRequest[] = [], wages: readonly RecordsWageWeek[] | null = null): StoreRecordsSheets {
  // A store with no state has no clock times. Only when something was saved is left, shown in Sydney time.
  const zone = start.timeZone ?? "Australia/Sydney";
  const moment = (iso: string, at: StoreTimeZone = zone) => {
    const local = localMomentIn(at, Date.parse(iso));
    return `${dayWords(local.date)} ${local.date.slice(0, 4)}, ${formatClockTime(local.time)}`;
  };
  const inPeriod = (day: string) => period !== null && day >= period.from && day <= period.to;
  const weekInPeriod = (weekStart: string) => period !== null && addDays(weekStart, 6) >= period.from && weekStart <= period.to;

  const weeks = days.flatMap((one) => one.weeks).sort((left, right) => left.weekStart.localeCompare(right.weekStart));
  const clock = days
    .flatMap((one) => one.clock)
    .filter((one) => inPeriod(one.record.date))
    .sort((left, right) => left.record.date.localeCompare(right.record.date) || left.record.inAt.localeCompare(right.record.inAt));
  // Any time off that touches the period, even when it began before it
  const requests = [...earlier, ...days.flatMap((one) => one.requests)]
    .filter((one) => period !== null && one.startDate <= period.to && one.endDate >= period.from)
    .sort((left, right) => left.startDate.localeCompare(right.startDate));
  const publishes = days
    .flatMap((one) => one.publishes)
    .filter((one) => weekInPeriod(one.weekStart))
    .sort((left, right) => left.weekStart.localeCompare(right.weekStart) || left.at.localeCompare(right.at));

  // Names. Two people with the same name are told apart by a number, the same one on every sheet. Someone deleted from
  // the Staff list keeps the name the activity history, their clock times or a publish saved, or gets a number of their own.
  const names = new Map<string, string>();
  const taken = new Map<string, number>();
  const give = (staffId: string, fullName: string, after = "") => {
    if (names.has(staffId)) return;
    const wanted = `${fullName}${after}`;
    const copy = (taken.get(wanted.toLowerCase()) ?? 0) + 1;
    taken.set(wanted.toLowerCase(), copy);
    names.set(staffId, copy === 1 ? wanted : `${fullName} (${copy})${after}`);
  };
  const staff = [...start.staff].sort((left, right) => left.fullName.localeCompare(right.fullName) || left.createdAt.localeCompare(right.createdAt));
  for (const person of staff) give(person.staffId, person.fullName);
  for (const one of clock) give(one.record.staffId, one.record.fullName, " (former)");
  for (const one of publishes) for (const [staffId, name] of Object.entries(one.names)) give(staffId, name, " (former)");
  for (const one of start.formerStaff) give(one.staffId, one.fullName, " (former)");
  let unnamed = 0;
  const nameOf = (staffId: string): string => {
    if (!names.has(staffId)) names.set(staffId, `Deleted person (${(unnamed += 1)})`);
    return names.get(staffId)!;
  };

  const templates = new Map(start.shiftTemplates.map((one) => [one.templateId, one]));
  const finishOf = (shift: Pick<PublishedShift, "startTime" | "endTime">) => `${formatClockTime(shift.endTime)}${measureShift(shift.startTime, shift.endTime, 0).crossesMidnight ? " (next day)" : ""}`;
  const timesOf = (shift: Pick<PublishedShift, "startTime" | "endTime">) => `${formatClockTime(shift.startTime)} to ${finishOf(shift)}`;
  const shiftWords = (shift: PublishedShift | undefined) => (shift ? `${shift.templateName}, ${timesOf(shift)}, ${shift.breaks ? breaksInWords(shift) : `${shift.unpaidBreakMinutes} min unpaid break`}` : null);
  const paidHours = (shift: Pick<PublishedShift, "startTime" | "endTime" | "unpaidBreakMinutes">) => inHours(measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes).paidMinutes);

  // Only for a store that uses areas
  const usesAreas = staff.some((person) => person.areas !== null);
  const usesCertificates = staff.some((person) => person.certificates !== null);
  const staffRows = staff.map((person): XlsxCell[] => {
    const standing = WEEKDAY_KEYS.flatMap((key) => {
      const template = templates.get(person.standingShifts[key] ?? "");
      return template ? [{ template, day: WEEKDAY_NAMES[Number(key) - 1]!.slice(0, 3) }] : [];
    });
    return [
      nameOf(person.staffId),
      person.dateOfBirth,
      person.employmentType ? EMPLOYMENT_WORDS[person.employmentType] : null,
      person.level,
      person.positionTitle,
      ...(usesAreas ? [person.areas] : []),
      ...(usesCertificates ? [person.certificates] : []),
      person.startDate,
      person.contactEmail,
      person.contactPhone,
      standing.map(({ template, day }) => `${day} ${template.name}`).join(", ") || null,
      standing.length > 0 ? inHours(standing.reduce((sum, { template }) => sum + measureShift(template.startTime, template.endTime, template.unpaidBreakMinutes).paidMinutes, 0)) : null,
      person.maxWeeklyHours,
      person.payDetails || null,
      person.canSignIn ? "Yes" : "No",
      localMomentIn(zone, Date.parse(person.createdAt)).date,
    ];
  });

  const formerRows = start.formerStaff
    .flatMap(({ staffId, details }) => (details ? [{ name: nameOf(staffId), details }] : []))
    .sort((left, right) => left.name.localeCompare(right.name))
    .map(({ name, details }): XlsxCell[] => [
      name,
      details.dateOfBirth,
      details.employmentType ? EMPLOYMENT_WORDS[details.employmentType] : null,
      details.level,
      details.positionTitle,
      details.startDate,
      details.usualShifts ?? null,
      details.payDetails || null,
      localMomentIn(zone, Date.parse(details.createdAt)).date,
      localMomentIn(zone, Date.parse(details.removedAt)).date,
      details.removedByEmail,
    ]);

  const rosterRows = weeks.flatMap((week) => {
    const draftByCell = new Map(week.draft.map((shift) => [`${shift.date}|${shift.staffId}`, shift]));
    const published = week.status !== "draft" ? week.published : null;
    const row = (shift: PublishedShift, now: RecordsDraftShift | undefined, status: string, change: string | false): XlsxCell[] => [
      shift.date,
      nameOf(shift.staffId),
      shift.templateName,
      formatClockTime(shift.startTime),
      finishOf(shift),
      paidHours(shift),
      shift.unpaidBreakMinutes,
      breakLines(shift).join("; ") || null,
      now?.absence ? ABSENCE_REASON_LABELS[now.absence.reason] : null,
      clean([
        change,
        shift.area && `Area: ${shift.area.name}`,
        shift.staffNote && `Note for them: ${shift.staffNote}`,
        now?.absence && now.absence.paidLeave && "Paid leave",
        now?.absence?.note,
        now?.absence && `Recorded by ${now.absence.recordedByEmail}, ${moment(now.absence.recordedAt)}`,
        now?.coversStaffId && `Covers for ${nameOf(now.coversStaffId)}`,
        now?.extraHoursAgreed && "Extra hours agreed in writing",
        now?.noSchoolToday && "No school that day",
        now?.dayOffMoved && "Agreed to move their day off",
      ]) || null,
      status,
      week.weekStart,
    ];
    const byDay = (left: PublishedShift, right: PublishedShift) => left.date.localeCompare(right.date) || left.startTime.localeCompare(right.startTime) || nameOf(left.staffId).localeCompare(nameOf(right.staffId));
    const status = week.status === "locked" ? "Published, week locked" : "Published";
    const rows = published
      ? [...published].map((shift) => {
          const now = draftByCell.get(`${shift.date}|${shift.staffId}`);
          draftByCell.delete(`${shift.date}|${shift.staffId}`);
          const same = now && now.startTime === shift.startTime && now.endTime === shift.endTime && now.templateName === shift.templateName && sameDetails(now, shift);
          const change = now && isNoteOnly(shift, now) ? "Note changed since, not published yet" : now && isAreaMove(shift, now) ? `Area changed since to ${now.area?.name ?? "none"}, not published yet` : `Changed since to ${now ? shiftWords(now) : ""}, not published yet`;
          return { shift, cells: row(shift, now, status, !now ? "Taken off since, not published yet" : !same && change) };
        })
      : [];
    for (const shift of draftByCell.values()) rows.push({ shift, cells: row(shift, shift, published ? "Added since, not published yet" : "Draft, never published", false) });
    return rows.filter((one) => inPeriod(one.shift.date)).sort((left, right) => byDay(left.shift, right.shift)).map((one) => one.cells);
  });

  const nowMillis = Date.parse(start.serverTime);
  const clockRows = clock.map((one): XlsxCell[] => {
    const { record } = one;
    const at = record.timeZone;
    const pay = recordPay(record, one.decisions, nowMillis);
    const time = (iso: string | null) => (iso === null ? null : localMomentIn(at, Date.parse(iso)).date === record.date ? timeWords(at, iso) : moment(iso, at));
    return [
      record.date,
      nameOf(record.staffId),
      time(record.inAt),
      time(record.outAt),
      record.breaks.map((piece) => `${sentence(breakWords(piece.kind))} ${time(piece.startAt)}${piece.endAt ? ` to ${time(piece.endAt)}` : ", not ended"}`).join(", ") || null,
      pay.status === "paid" ? inHours(pay.paidMinutes) : null,
      time(pay.paidStartAt),
      time(pay.paidEndAt),
      pay.status === "paid" ? pay.unpaidBreakMinutes : null,
      countedWords(pay),
      record.rostered ? record.rostered.templateName : "No shift rostered",
      record.rostered ? timesOf(record.rostered) : null,
      one.addedBy ? "Added by a manager" : one.corrections.length > 0 ? "Corrected by a manager" : "Clocked on the kiosk",
    ];
  });

  // Only records something happened to: what the kiosk saved first, then every change and answer in order
  const changeRows = clock
    .filter((one) => one.addedBy || one.corrections.length > 0 || one.answers.length > 0)
    .flatMap((one) => {
      const { record } = one;
      const lines = historyLines(
        record.timeZone,
        { original: one.original, addedBy: one.addedBy },
        one.corrections,
        [...one.answers]
          .sort((left, right) => answerNumber(left) - answerNumber(right))
          .map((answer) => ({
            ...answer,
            words: decidedWords(
              {
                kind: answer.kind,
                timeZone: record.timeZone,
                inAt: (answer.about ?? one.original).inAt,
                outAt: (answer.about ?? one.original).outAt,
                rosteredStartAt: record.rostered?.startAt ?? null,
                rosteredEndAt: record.rostered?.endAt ?? null,
              },
              answer.choice,
              answer.finishAt,
            ),
          })),
      );
      return lines.map((line): XlsxCell[] => [record.date, nameOf(record.staffId), moment(line.at, record.timeZone), line.byEmail ?? "Kiosk", line.what, line.reason]);
    });

  const answerCells = (one: RecordsDecided): XlsxCell[] => [
    STATUS_WORDS[one.status],
    one.note,
    moment(one.createdAt),
    one.createdByManager ? `${one.createdByEmail}, for them` : one.createdByEmail,
    one.daysGiven,
    one.daysRequired,
    one.decidedAt ? moment(one.decidedAt) : null,
    one.decidedByEmail,
    clean([one.override && `Short notice, approved because: ${one.override.reason}`, one.decisionNote !== one.override?.reason && one.decisionNote, one.cancelledAt && `Cancelled ${moment(one.cancelledAt)}${one.cancelledByEmail ? ` by ${one.cancelledByEmail}` : ""}`]) || null,
  ];
  const answerColumns = [
    text("Answer", 22),
    note("Their note", 34),
    text("Asked on", 27),
    text("Asked by", 30),
    { header: "Days of notice given", kind: "text", width: 14 } as const,
    { header: "Days the store asks for", kind: "text", width: 14 } as const,
    text("Answered on", 27),
    text("Answered by", 30),
    note("Reason and other details", 44),
  ];

  const agreed = new Map(days.flatMap((one) => one.agreements).map((one) => [`${one.publishAt}|${one.date}|${one.staffId}`, one]));
  const lockRows = weeks
    .filter((week) => week.status === "locked" && week.locked && weekInPeriod(week.weekStart))
    .map((week) => ({ weekStart: week.weekStart, at: week.locked!.at, rows: [[week.weekStart, moment(week.locked!.at), week.locked!.byEmail, "Week locked", null, null, null, null, null] as XlsxCell[]] }));
  const publishBlocks = publishes.map((one) => {
    const head = (what: string): XlsxCell[] => [one.weekStart, moment(one.at), one.byEmail, what];
    const left = one.changeCount - one.changes.length;
    const rows: XlsxCell[][] = [
      [...head(one.firstPublish ? `First publish. ${publishHistorySummary(one)}` : `Published again. ${one.changeCount === 0 ? "No changes" : publishHistorySummary(one)}`), null, null, null, null, null],
      ...one.changes.map((change): XlsxCell[] => {
        const agreement = agreed.get(`${one.at}|${change.date}|${change.staffId}`);
        return [
          ...head({ added: "Shift added", removed: "Shift taken off", changed: "Shift changed" }[change.kind]),
          nameOf(change.staffId),
          change.date,
          shiftWords(change.before),
          shiftWords(change.after),
          agreement ? `${agreement.email}, ${moment(agreement.agreedAt)}` : null,
        ];
      }),
      ...(left > 0 ? [[...head(`${left} more ${left === 1 ? "change" : "changes"} not listed`), null, null, null, null, null]] : []),
    ];
    return { weekStart: one.weekStart, at: one.at, rows };
  });
  const publishRows = [...publishBlocks, ...lockRows].sort((left, right) => left.weekStart.localeCompare(right.weekStart) || left.at.localeCompare(right.at)).flatMap((one) => one.rows);

  const availabilityRows = [...start.availability]
    .sort((left, right) => nameOf(left.staffId).localeCompare(nameOf(right.staffId)) || left.effectiveFrom.localeCompare(right.effectiveFrom))
    .map((one): XlsxCell[] => [nameOf(one.staffId), one.effectiveFrom, ...WEEKDAY_KEYS.map((key) => describeWindowTimes(one.days[key])), ...answerCells(one)]);

  // Eebra's own estimates, a week at a time. Nothing here is what anyone was really paid.
  const money = (cents: number) => Math.round(cents) / 100;
  const twoPlaces = (value: number) => Math.round(value * 100) / 100;
  const byName = <Row extends { staffId: string }>(rows: readonly Row[]) => [...rows].sort((left, right) => nameOf(left.staffId).localeCompare(nameOf(right.staffId)));
  const wageRows = (wages ?? []).flatMap((week) =>
    byName(week.people).map((one): XlsxCell[] => [
      week.weekStart,
      nameOf(one.staffId),
      twoPlaces(one.rostered.hours),
      one.costed ? money(one.rostered.cents) : null,
      one.clocked ? twoPlaces(one.clocked.hours) : null,
      one.clocked && one.costed ? money(one.clocked.cents) : null,
      one.clocked && one.costed ? money(one.clocked.superCents) : null,
      clean([!one.costed && `Not estimated: ${one.reason ?? "something is missing"}`, week.unfinished && "Week not finished, so clocked hours aren't added up yet", week.notes[one.staffId]]) || null,
    ]),
  );
  const sum = (column: number) => twoPlaces(wageRows.reduce((total, row) => total + (typeof row[column] === "number" ? row[column] : 0), 0));
  const payRows = (wages ?? []).flatMap((week) =>
    byName(week.rows)
      .sort((left, right) => left.date.localeCompare(right.date))
      .map((one): XlsxCell[] => {
        const cents = one.estimateCents ?? one.amountCents;
        return [one.date, nameOf(one.staffId), one.payType, one.hours === null ? null : twoPlaces(one.hours), one.percent, one.baseHourlyCents === null ? null : money(one.baseHourlyCents), cents === null ? null : money(cents), one.note || null];
      }),
  );
  const noWages = start.timeZone && start.store.award ? "No weeks to estimate in this period" : "Set this store's award and state on the Stores page to see estimates";

  const settingRows: XlsxCell[][] = [
    ["Store", start.store.name],
    ["Address", start.store.address],
    ["Award", start.store.award ?? "Not set"],
    ["State", start.store.state ?? "Not set"],
    ...start.settings.map((one): XlsxCell[] => [one.label, one.value]),
    ["Added to Eebra", moment(start.store.createdAt)],
  ];

  const periodWords = period ? `${dayWords(period.from)} ${period.from.slice(0, 4)} to ${dayWords(period.to)} ${period.to.slice(0, 4)}` : "No rosters, clock times or requests yet";
  const now = "As it is now, whatever the period";
  const HOME = "Start here";
  const PEOPLE = "FF0D6B6B";
  const TIME = "FFE08A1E";
  const MONEY = "FF2D7A4A";
  const OTHER = "FF8A8574";
  const many = (count: number, one: string, more: string) => `${count.toLocaleString("en-AU")} ${count === 1 ? one : more}`;
  const parts: { sheet: XlsxSheet; what: string; count: string }[] = [
    {
      what: "What the law says to keep for 7 years, what is here, and what to get from your payroll provider",
      count: "",
      sheet: {
        name: "7 year checklist",
        tab: PEOPLE,
        subtitle: CHECKLIST_WORDS,
        columns: [text("Record", 30), text("Regulation", 12), text("In this file", 15), note("Where to look", 48), note("Not in this file", 56), note("Who has it", 28)],
        rows: SEVEN_YEAR_CHECKLIST,
      },
    },
    {
      what: "Everyone on the Staff list: birthday, contact details, level, pay details and usual shifts",
      count: many(staffRows.length, "person", "people"),
      sheet: {
        name: "Staff",
        tab: PEOPLE,
        subtitle: now,
        emptyWords: "Nobody is on the Staff list",
        freeze: 1,
        columns: [
          text("Name", 28),
          date("Date of birth"),
          text("Type", 12),
          note("Level", 40),
          text("Position", 20),
          ...(usesAreas ? [text("Areas", 20)] : []),
          ...(usesCertificates ? [text("Certificates", 30)] : []),
          date("Started"),
          text("Contact email", 30),
          text("Phone", 16),
          note("Standing shifts", 34),
          hours("Standing hours a week", 14),
          hours("Most hours a week", 14),
          note("Pay details", 44),
          text("Can sign in", 12),
          date("Added to Eebra"),
        ],
        rows: staffRows,
      },
    },
    {
      what: "People deleted from the Staff list, with the details that were kept",
      count: many(formerRows.length, "person", "people"),
      sheet: {
        name: "Former staff",
        tab: PEOPLE,
        subtitle: "People deleted from the Staff list. Phone and email aren't kept",
        emptyWords: "Nobody has been deleted from the Staff list",
        freeze: 1,
        columns: [text("Name", 28), date("Date of birth"), text("Type", 12), note("Level", 40), text("Position", 20), date("Started"), note("Usual shifts", 40), note("Pay details", 44), date("Added to Eebra"), date("Deleted"), text("Deleted by", 30)],
        rows: formerRows,
      },
    },
    {
      what: "What each person clocked, and the hours that count",
      count: many(clockRows.length, "clock time", "clock times"),
      sheet: {
        name: "Clock times",
        tab: TIME,
        subtitle: periodWords,
        emptyWords: "No clock times in this period",
        freeze: 2,
        columns: [
          date("Date"),
          text("Name", 28),
          text("Clock in", 14),
          text("Clock out", 14),
          note("Breaks", 40),
          hours("Counted hours"),
          text("Counted from", 14),
          text("Counted to", 14),
          { header: "Unpaid break, minutes", kind: "text", width: 14 },
          note("Status", 44),
          text("Rostered shift", 20),
          text("Rostered times", 30),
          text("Where the times came from", 26),
        ],
        rows: clockRows,
      },
    },
    {
      what: "Every correction and answer, with who, when and why",
      count: many(changeRows.length, "line", "lines"),
      sheet: {
        name: "Clock time changes",
        tab: TIME,
        subtitle: periodWords,
        emptyWords: "No clock times were changed in this period",
        freeze: 2,
        columns: [date("Date"), text("Name", 28), text("When", 27), text("Who", 30), note("What happened", 70), note("Reason", 40)],
        rows: changeRows,
      },
    },
    {
      what: "Each person's hours and estimated wages, week by week",
      count: many(wageRows.length, "line", "lines"),
      sheet: {
        name: "Estimated wages",
        tab: MONEY,
        subtitle: "Eebra's estimate, not what was paid. Uses each person's level and details as they are now, and the award's rates for that week",
        emptyWords: noWages,
        freeze: 2,
        columns: [date("Week starting"), text("Name", 28), hours("Rostered hours", 14), { header: "Estimate, as rostered", kind: "money", width: 16 }, hours("Clocked hours", 14), { header: "Estimate, as clocked", kind: "money", width: 16 }, { header: "Estimated super, as clocked", kind: "money", width: 18 }, note("Note", 50)],
        rows: wageRows.length > 0 ? [...wageRows, [null, "Total of the lines above", sum(2), sum(3), sum(4), sum(5), sum(6), null]] : [],
        boldLastRow: wageRows.length > 0,
      },
    },
    {
      what: "The clocked estimate split by day and pay type, such as Saturday or overtime",
      count: many(payRows.length, "line", "lines"),
      sheet: {
        name: "Estimated pay by day",
        tab: MONEY,
        subtitle: "Eebra's estimate, not what was paid. Finished weeks with clock times only. A line starting with Check has no amount, so it can add up to less than Estimated wages",
        emptyWords: start.timeZone && start.store.award ? "No finished weeks with clock times in this period" : noWages,
        freeze: 2,
        columns: [date("Date"), text("Name", 28), note("Pay type", 34), hours("Hours", 10), { header: "Percent of base rate", kind: "percent", width: 13 }, { header: "Base rate an hour", kind: "money", width: 13 }, { header: "Estimate", kind: "money", width: 13 }, note("Note", 60)],
        rows: payRows,
      },
    },
    {
      what: "Every rostered shift, with sick days, cover and notes",
      count: many(rosterRows.length, "shift", "shifts"),
      sheet: {
        name: "Roster",
        tab: TIME,
        subtitle: periodWords,
        emptyWords: "Nothing was rostered in this period",
        freeze: 2,
        columns: [
          date("Date"),
          text("Name", 28),
          text("Shift", 20),
          text("Starts", 12),
          text("Finishes", 19),
          hours("Rostered hours"),
          { header: "Unpaid break, minutes", kind: "text", width: 14 },
          note("Planned breaks", 40),
          text("Away", 20),
          note("Notes", 56),
          text("Roster", 28),
          date("Week starting"),
        ],
        rows: rosterRows,
      },
    },
    {
      what: "Leave and other days people asked for, and how each was answered",
      count: many(requests.length, "request", "requests"),
      sheet: {
        name: "Time off requests",
        tab: PEOPLE,
        subtitle: period ? `Any that touch ${periodWords}` : periodWords,
        emptyWords: "Nobody asked for time off in this period",
        freeze: 1,
        columns: [text("Name", 28), text("Kind", 20), date("First day"), date("Last day"), ...answerColumns],
        rows: requests.map((one) => [nameOf(one.staffId), REQUEST_KIND_LABELS[one.kind], one.startDate, one.endDate, ...answerCells(one)]),
      },
    },
    {
      what: "The hours people said they can work",
      count: many(availabilityRows.length, "entry", "entries"),
      sheet: { name: "Availability", tab: PEOPLE, subtitle: now, emptyWords: "Nobody has set their availability", freeze: 1, columns: [text("Name", 28), date("From"), ...WEEKDAY_NAMES.map((day) => text(day, 18)), ...answerColumns], rows: availabilityRows },
    },
    {
      what: "Each time a roster went out, what changed and who agreed",
      count: many(publishRows.length, "line", "lines"),
      sheet: {
        name: "Publish history",
        tab: OTHER,
        subtitle: periodWords,
        emptyWords: "No roster was published in this period",
        columns: [date("Week starting"), text("Published on", 27), text("Published by", 30), text("What", 34), text("Name", 28), date("Shift date"), note("Before", 40), note("After", 40), text("Agreed by", 44)],
        rows: publishRows,
      },
    },
    {
      what: "The shifts you pick from on the roster",
      count: many(start.shiftTemplates.length, "shift", "shifts"),
      sheet: {
        name: "Shifts",
        tab: OTHER,
        subtitle: now,
        emptyWords: "This store has no shifts yet",
        columns: [text("Shift", 24), text("Starts", 12), text("Finishes", 19), { header: "Unpaid break, minutes", kind: "text", width: 14 }, note("Planned breaks", 50), hours("Paid hours")],
        rows: [...start.shiftTemplates]
          .sort((left, right) => left.startTime.localeCompare(right.startTime) || left.name.localeCompare(right.name))
          .map((one) => [one.name, formatClockTime(one.startTime), finishOf(one), one.unpaidBreakMinutes, breakLines(one).join("; ") || null, paidHours(one)]),
      },
    },
    { what: "Award, opening hours, notice rules and clock in settings", count: "", sheet: { name: "Store settings", tab: OTHER, subtitle: now, columns: [text("Setting", 34), note("Now", 90)], rows: settingRows } },
  ];

  const front: { cells: XlsxCell[]; heading?: true; link?: string }[] = [
    { cells: ["What's in this file"], heading: true },
    ...parts.map(({ sheet, what, count }) => ({ cells: [sheet.name, what, count], link: sheet.name })),
    { cells: ["Keep for 7 years"], heading: true },
    { cells: ["The rule", `"${RECORDS_RULE.quote}". ${RECORDS_RULE.act}`] },
    { cells: ["What to keep", `${RECORDS_RULE.regulations}. The 7 year checklist goes through each one`] },
    { cells: ["Your payroll provider", "Has what Eebra doesn't: what you really paid, leave balances and super. Download those from there too"] },
    { cells: ["Good to know"], heading: true },
    { cells: ["Wages are estimates", "Worked out by Eebra from the award. Not what anyone was paid, and not a payslip. Keep your payroll provider's records too"] },
    { cells: ["Times", start.timeZone ? "In the store's own time" : "This store has no state set, so when things were saved is in Sydney time"] },
    { cells: ["Not in this file", "Clock in PINs, which nobody can read back, and who changed settings, which is on the Activity page"] },
    { cells: ["Keep it safe", "This file has birthdays, contact details and sick days. Share it only with people who need it"] },
  ];
  const rowsWhere = (test: (one: (typeof front)[number]) => boolean) => front.flatMap((one, index) => (test(one) ? [index] : []));
  const sheets: XlsxSheet[] = [
    {
      name: HOME,
      tab: PEOPLE,
      title: `${start.store.name} records`,
      subtitle: `${periodWords}. Downloaded ${moment(start.serverTime)}. Press a name below to go to it, or use the tabs along the bottom`,
      columns: [text("", 26), note("", 92), text("", 20)],
      headings: rowsWhere((one) => one.heading === true),
      links: front.flatMap((one, row) => (one.link ? [{ row, sheet: one.link }] : [])),
      rows: front.map((one) => one.cells),
    },
    ...parts.map(({ sheet }) => ({ ...sheet, title: sheet.name, backTo: HOME })),
  ];
  return {
    sheets,
    counts: { staff: staffRows.length, shifts: rosterRows.length, clockTimes: clockRows.length, requests: requests.length, publishes: publishes.length },
  };
}

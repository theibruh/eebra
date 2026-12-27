import { answerNumber, historyLines, type AddedBy, type ClockTimes, type TimeAnswer, type TimeCorrection } from "./clock-corrections.ts";
import { dayWords, decidedWords, timeWords } from "./clock-inbox.ts";
import { recordPay, type PayClockRecord, type RecordPay, type RecordPayStatus } from "./clock-pay.ts";
import { breakWords } from "./clock-times.ts";
import type { PayDecision } from "./clock-pay.ts";
import { localMomentIn, type StoreTimeZone } from "./kiosk.ts";
import { isAreaMove, isNoteOnly, publishHistorySummary, sameDetails, type PublishedChange } from "./roster-lifecycle.ts";
import { addDays, WEEKDAY_NAMES } from "./roster-week.ts";
import { formatClockTime, measureShift } from "./shift-math.ts";
import { breakLines, breaksInWords, type PlannedBreak } from "./shift-breaks.ts";
import type { SettingWords } from "./store-settings-words.ts";
import { ABSENCE_REASON_LABELS, type ShiftAbsence } from "./shift-absence.ts";
import { describeWindowTimes, type WeekAvailability } from "./staff-availability.ts";
import { REQUEST_KIND_LABELS, type RequestKind, type RequestOverride, type RequestStatus } from "./staff-requests.ts";
import { WEEKDAY_KEYS, type EmploymentType, type PublishedShift, type RosterStatus, type StandingShifts } from "./types.ts";
import { writeXlsx, type XlsxCell, type XlsxColumn, type XlsxSheet } from "./xlsx.ts";

// A store's records as one Excel file for its owner: for an accountant, a Fair Work inspector, or before a store is
// deleted for good. The browser asks the API a few weeks at a time and this puts the answers together, so the API never
// holds a whole store at once. Pure, so it is unit tested. Nothing here is money: wage costs are on Reports.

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
  // People no longer on the Staff list whose name the activity history still has
  formerStaff: { staffId: string; fullName: string }[];
  shiftTemplates: { templateId: string; name: string; startTime: string; endTime: string; unpaidBreakMinutes: number; breaks?: PlannedBreak[] }[];
  availability: RecordsAvailability[];
}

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

// The spans to ask for, in order. They start 6 days early, for the roster week the first day falls in.
export function recordsSpans(period: RecordsPeriod, days: number = RECORDS_MAX_DAYS): RecordsPeriod[] {
  const spans: RecordsPeriod[] = [];
  for (let from = addDays(period.from, -6); from <= period.to; from = addDays(from, days)) {
    const last = addDays(from, days - 1);
    spans.push({ from, to: last < period.to ? last : period.to });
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

const inHours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;

function clean(words: readonly (string | false | null | undefined)[]): string {
  return words.filter((word) => !!word).join(". ");
}

export interface StoreRecordsSheets {
  sheets: XlsxSheet[];
  counts: { staff: number; shifts: number; clockTimes: number; requests: number; publishes: number };
}

export function storeRecordsXlsx(start: StoreRecordsStart, days: readonly StoreRecordsDays[], period: RecordsPeriodChoice | null, earlier: readonly RecordsRequest[] = []): { bytes: Uint8Array<ArrayBuffer>; counts: StoreRecordsSheets["counts"] } {
  const { sheets, counts } = storeRecordsSheets(start, days, period, earlier);
  return { bytes: writeXlsx(sheets), counts };
}

export function storeRecordsSheets(start: StoreRecordsStart, days: readonly StoreRecordsDays[], period: RecordsPeriodChoice | null, earlier: readonly RecordsRequest[] = []): StoreRecordsSheets {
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
  for (const one of clock) give(one.record.staffId, one.record.fullName, ", no longer on the Staff list");
  for (const one of publishes) for (const [staffId, name] of Object.entries(one.names)) give(staffId, name, ", no longer on the Staff list");
  for (const one of start.formerStaff) give(one.staffId, one.fullName, ", no longer on the Staff list");
  let unnamed = 0;
  const nameOf = (staffId: string): string => {
    if (!names.has(staffId)) names.set(staffId, `Someone deleted from the Staff list (${(unnamed += 1)})`);
    return names.get(staffId)!;
  };

  const templates = new Map(start.shiftTemplates.map((one) => [one.templateId, one]));
  const timesOf = (shift: Pick<PublishedShift, "startTime" | "endTime">) => `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}`;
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

  const rosterRows = weeks.flatMap((week) => {
    const draftByCell = new Map(week.draft.map((shift) => [`${shift.date}|${shift.staffId}`, shift]));
    const published = week.status !== "draft" ? week.published : null;
    const row = (shift: PublishedShift, now: RecordsDraftShift | undefined, status: string, change: string | false): XlsxCell[] => [
      week.weekStart,
      shift.date,
      nameOf(shift.staffId),
      shift.templateName,
      formatClockTime(shift.startTime),
      formatClockTime(shift.endTime),
      shift.unpaidBreakMinutes,
      breakLines(shift).join("; ") || null,
      paidHours(shift),
      status,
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
      record.rostered ? record.rostered.templateName : "No shift rostered",
      record.rostered ? timesOf(record.rostered) : null,
      time(record.inAt),
      time(record.outAt),
      record.breaks.map((piece) => `${breakWords(piece.kind)} ${time(piece.startAt)}${piece.endAt ? ` to ${time(piece.endAt)}` : ", not ended"}`).join(", ") || null,
      countedWords(pay),
      time(pay.paidStartAt),
      time(pay.paidEndAt),
      pay.status === "paid" ? pay.unpaidBreakMinutes : null,
      pay.status === "paid" ? inHours(pay.paidMinutes) : null,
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

  const about: XlsxCell[][] = [
    ["Store", start.store.name],
    ["Address", start.store.address],
    ["Award", start.store.award ?? "Not set"],
    ["State", start.store.state ?? "Not set"],
    ...start.settings.map((one): XlsxCell[] => [one.label, one.value]),
    ["Added to Eebra", moment(start.store.createdAt)],
    ["Downloaded", moment(start.serverTime)],
    ["Period", period ? `${dayWords(period.from)} ${period.from.slice(0, 4)} to ${dayWords(period.to)} ${period.to.slice(0, 4)}` : "No rosters, clock times or requests yet"],
    ["What the period covers", "Roster, Clock times, Clock time changes, Time off requests (any that touch it) and Publish history. The settings above, Staff, Shifts and Availability are as they are now, whatever the period."],
    ["Times", start.timeZone ? "In the store's own time" : "This store has no state set, so when things were saved is in Sydney time"],
    ["Keep it safe", "This file holds birthdays, contact details and sick calls. Share it only with people who need it."],
    ["Not in this file", "Wage costs, which are on the Reports page. Kiosk PINs, which nobody can read back. Who changed settings, which is on the Activity page. People deleted from the Staff list aren't on the Staff sheet, but their shifts and clock times are here."],
  ];

  const sheets: XlsxSheet[] = [
    { name: "About", columns: [text("", 24), note("", 90)], rows: about },
    {
      name: "Staff",
      columns: [
        text("Name", 26),
        date("Date of birth"),
        text("Type", 12),
        text("Level", 32),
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
    {
      name: "Shifts",
      columns: [text("Shift", 24), text("Starts", 12), text("Finishes", 12), { header: "Unpaid break, minutes", kind: "text", width: 14 }, text("Planned breaks", 40), hours("Paid hours")],
      rows: [...start.shiftTemplates]
        .sort((left, right) => left.startTime.localeCompare(right.startTime) || left.name.localeCompare(right.name))
        .map((one) => [one.name, formatClockTime(one.startTime), formatClockTime(one.endTime), one.unpaidBreakMinutes, breakLines(one).join("; ") || null, paidHours(one)]),
    },
    {
      name: "Roster",
      columns: [
        date("Week starting"),
        date("Date"),
        text("Name", 26),
        text("Shift", 20),
        text("Starts", 12),
        text("Finishes", 12),
        { header: "Unpaid break, minutes", kind: "text", width: 14 },
        text("Planned breaks", 40),
        hours("Rostered hours"),
        text("Roster", 28),
        text("Away", 20),
        note("Notes", 56),
      ],
      rows: rosterRows,
    },
    {
      name: "Clock times",
      columns: [
        date("Date"),
        text("Name", 26),
        text("Rostered shift", 20),
        text("Rostered times", 22),
        text("Clock in", 14),
        text("Clock out", 14),
        note("Breaks", 40),
        note("Status", 44),
        text("Counted from", 14),
        text("Counted to", 14),
        { header: "Unpaid break, minutes", kind: "text", width: 14 },
        hours("Counted hours"),
        text("Where the times came from", 26),
      ],
      rows: clockRows,
    },
    { name: "Clock time changes", columns: [date("Date"), text("Name", 26), text("When", 27), text("Who", 30), note("What happened", 70), note("Reason", 40)], rows: changeRows },
    {
      name: "Time off requests",
      columns: [text("Name", 26), text("Kind", 20), date("First day"), date("Last day"), ...answerColumns],
      rows: requests.map((one) => [nameOf(one.staffId), REQUEST_KIND_LABELS[one.kind], one.startDate, one.endDate, ...answerCells(one)]),
    },
    { name: "Availability", columns: [text("Name", 26), date("From"), ...WEEKDAY_NAMES.map((day) => text(day, 18)), ...answerColumns], rows: availabilityRows },
    {
      name: "Publish history",
      columns: [date("Week starting"), text("Published on", 27), text("Published by", 30), text("What", 34), text("Name", 26), date("Shift date"), note("Before", 40), note("After", 40), text("Agreed by", 44)],
      rows: publishRows,
    },
  ];
  return {
    sheets,
    counts: { staff: staffRows.length, shifts: rosterRows.length, clockTimes: clockRows.length, requests: requests.length, publishes: publishes.length },
  };
}

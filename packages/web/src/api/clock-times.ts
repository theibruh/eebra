import type { AddedBy, ClockTimes, TimeCorrection, TypedTimes } from "@eebra/core/clock-corrections";
import type { StoreTimeZone } from "@eebra/core/kiosk";
import type { RosteredShift, RosteredWeekInfo } from "@eebra/core/rostered-side";
import type { BreakKind } from "@eebra/core/clock-times";
import { callApi } from "./core";
import type { ClockDecisionKind, ClockDecisionView, ClockAnswerBody } from "./inbox";

// Which clock record of which store
export interface ClockRecordPlace {
  storeId: string;
  date: string;
  staffId: string;
  timeId: string;
}

function clockRecordPath(place: ClockRecordPlace): string {
  return `/stores/${encodeURIComponent(place.storeId)}/times/${encodeURIComponent(place.date)}/${encodeURIComponent(place.staffId)}/${encodeURIComponent(place.timeId)}`;
}

export function answerClockQuestion(place: ClockRecordPlace, body: ClockAnswerBody): Promise<unknown> {
  return callApi<unknown>(`${clockRecordPath(place)}/decision`, "POST", body);
}

// Corrects a record beside what the kiosk saved: new times, or that it wasn't worked at all
export function correctClockTime(place: ClockRecordPlace, version: number, reason: string, change: TypedTimes | { notWorked: true }): Promise<unknown> {
  return callApi<unknown>(`${clockRecordPath(place)}/corrections`, "POST", { version, reason, ...change });
}

// Adds the times of someone who forgot to clock in
export function addClockTimes(storeId: string, staffId: string, reason: string, times: TypedTimes): Promise<unknown> {
  return callApi<unknown>(`/stores/${encodeURIComponent(storeId)}/times`, "POST", { staffId, reason, ...times });
}

// Clock times for a store's week (owners and managers): the records and the decisions made on them
export interface ClockTimeRecordView {
  date: string;
  staffId: string;
  timeId: string;
  fullName: string;
  inAt: string;
  // kind is missing on breaks taken before the kiosk asked which one it was
  breaks: { startAt: string; endAt: string | null; kind?: BreakKind }[];
  outAt: string | null;
  status: "open" | "closed" | "noClockOut";
  // Open 16 hours or more: a forgotten clock out
  forgotten: boolean;
  rostered: {
    date: string;
    startTime: string;
    endTime: string;
    unpaidBreakMinutes: number;
    templateName: string;
    startAt: string;
    endAt: string;
  } | null;
  earlyStartMinutes: number | null;
  lateFinishMinutes: number | null;
  needsDecision: ClockDecisionKind[];
  overstayMinutesNow: number | null;
  // Null with no clock out
  workedMinutes: number | null;
  version: number;
  // A manager marked it as not worked: kept, never paid
  notWorked: boolean;
  // Added by a manager, never clocked on a kiosk
  added: boolean;
  addedBy: AddedBy | null;
  // What the kiosk saved (or was first added), never changed. The times above are the ones in force.
  original: ClockTimes;
  corrections: Omit<TimeCorrection, "timeId">[];
}

export interface ClockTimeDecisionView extends ClockDecisionView {
  date: string;
  staffId: string;
  timeId: string;
}

export interface ClockTimesWeekView {
  weekStart: string;
  timeZone: StoreTimeZone | null;
  serverTime: string;
  // The published copy once the week is published, the draft until then
  rosterWeek: RosteredWeekInfo;
  // 3 weeks before to the week after, for the wage estimate
  shifts: RosteredShift[];
  approvedLeave: { staffId: string; startDate: string; endDate: string }[];
  // Added since their week was published, not published yet
  notPublished: RosteredShift[];
  // The week's roster is locked. Clock times can still be corrected
  rosterLocked: boolean;
  records: ClockTimeRecordView[];
  decisions: ClockTimeDecisionView[];
  // Answers since changed, or about times since corrected
  pastDecisions: ClockTimeDecisionView[];
}

export function fetchClockTimes(storeId: string, weekStart: string): Promise<ClockTimesWeekView> {
  return callApi<ClockTimesWeekView>(`/stores/${encodeURIComponent(storeId)}/times?weekStart=${encodeURIComponent(weekStart)}`);
}

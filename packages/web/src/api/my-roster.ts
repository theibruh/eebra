import type { JobArea } from "@eebra/core/job-areas";
import type { PlannedBreak } from "@eebra/core/shift-breaks";
import type { AgreeRefusal } from "@eebra/core/my-roster";
import type { ClockTimes } from "@eebra/core/clock-corrections";
import type { RecordPayStatus } from "@eebra/core/clock-pay";
import type { StoreTimeZone } from "@eebra/core/kiosk";
import type { BreakKind } from "@eebra/core/clock-times";
import { callApi } from "./core";

export interface MyShiftView {
  date: string;
  // The manager has recorded them as not working it, such as a sick call
  away?: boolean;
  // Away because their own time off was approved
  dayOff?: boolean;
  templateName: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  breaks: PlannedBreak[] | null;
  // From the manager
  staffNote: string | null;
  // Where in the store they work, null when the shift has no area
  area: JobArea | null;
  paidMinutes: number;
  crossesMidnight: boolean;
  period: "AM" | "PM";
}

export interface MyRosterPlace {
  storeId: string;
  storeName: string;
  staffId: string;
  fullName: string;
  // Null when the store's state isn't set. Older API answers leave it out.
  timeZone?: StoreTimeZone | null;
  weekStartDay: number;
  // Oldest first: two weeks back, the week holding today, six ahead
  weekStarts: string[];
}

// A published week, with only this person's shifts
export interface MyRosterWeek {
  storeId: string;
  weekStart: string;
  status: "published" | "locked";
  publishedAt: string;
  shifts: MyShiftView[];
}

export interface MyRosterChange {
  storeId: string;
  weekStart: string;
  publishAt: string;
  kind: "added" | "removed" | "changed";
  date: string;
  before: MyShiftView | null;
  after: MyShiftView | null;
  // Still what the published roster says for that day
  current: boolean;
  agreedAt: string | null;
  // Null when they can still agree. noNeed: only the break times moved.
  cannotAgree: AgreeRefusal | null;
}

export interface MyRosterPayload {
  today: string;
  places: MyRosterPlace[];
  weeks: MyRosterWeek[];
  // Newest publish first
  changes: MyRosterChange[];
}

export function fetchMyRoster(today: string): Promise<MyRosterPayload> {
  return callApi<MyRosterPayload>(`/my/roster?today=${encodeURIComponent(today)}`);
}

export function agreeToChange(change: MyRosterChange, today: string): Promise<{ agreedAt: string }> {
  return callApi<{ agreedAt: string }>("/my/roster/agreements", "POST", {
    storeId: change.storeId,
    weekStart: change.weekStart,
    publishAt: change.publishAt,
    date: change.date,
    today,
  });
}

// A staff member's own clocked hours against the published roster, hours only
export interface MyClockedTime {
  date: string;
  timeId: string;
  inAt: string;
  // kind is missing on breaks taken before the kiosk asked which one it was
  breaks: { startAt: string; endAt: string | null; kind?: BreakKind }[];
  outAt: string | null;
  stillIn: boolean;
  // A manager added it: the person never clocked in
  added: boolean;
  // Each time a manager corrected it and the times before, oldest first. Not who or why.
  changes: { at: string; before: ClockTimes; beforeNotWorked: boolean; after: ClockTimes | null }[];
  // Null with no clock out
  workedMinutes: number | null;
  pay: {
    status: RecordPayStatus;
    paidMinutes: number;
    paidStartAt: string | null;
    paidEndAt: string | null;
    startFrom: "clockIn" | "rostered";
    endFrom: "clockOut" | "rostered" | "setFinish" | null;
    waitingOnManager: boolean;
  };
}

export interface MyTimesWeek {
  weekStart: string;
  published: boolean;
  shifts: { date: string; templateName: string; startTime: string; endTime: string; unpaidBreakMinutes: number; paidMinutes: number; away: boolean }[];
  times: MyClockedTime[];
}

export interface MyTimesPlace {
  storeId: string;
  storeName: string;
  staffId: string;
  timeZone: StoreTimeZone | null;
  weeks: MyTimesWeek[];
}

export function fetchMyTimes(today: string): Promise<{ today: string; places: MyTimesPlace[] }> {
  return callApi<{ today: string; places: MyTimesPlace[] }>(`/my/times?today=${encodeURIComponent(today)}`);
}

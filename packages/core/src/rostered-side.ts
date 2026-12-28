// What "rostered" means on Reports and Clock times (decided by Ibrahim, 24 Dec 2026). Once a week is published, the
// published copy is the roster: it is what staff were told, so an unpublished edit to the draft counts for nothing
// until it is published. A week never published has only its draft. Pure, so it is unit tested on its own.
//
// Some things are only ever written on the draft shift, and they are facts about the day rather than edits to the
// roster, so they always count:
// 1. A sick call or other absence, with whether it is paid leave. It sits on the published times.
// 2. The shift of someone covering for a person away that day, even before it is published, at the times they cover.
// 3. Someone added after publishing and then marked away: nothing was worked, but their leave may be paid.
// 4. The wage ticks. "No school today" and "day off moved" are about the day. "Extra hours agreed in writing" is about
//    the shift's own hours, so it only carries over while the published times are still the draft's times; otherwise the
//    hours past the usual ones are costed as overtime, which never understates.

import type { RosterCostShift } from "./roster-cost.ts";
import { isSmallChange, publishedChanges } from "./roster-lifecycle.ts";
import type { AbsenceReason } from "./shift-absence.ts";
import type { PublishedShift, RosterStatus } from "./types.ts";

export type RosterSource = "published" | "draft";

export interface RosteredWeekInfo {
  weekStart: string;
  source: RosterSource;
  // When it was last published, null for a draft
  publishedAt: string | null;
  // Edits made since publishing that the rostered side leaves out until they are published
  changesNotCounted: number;
}

// A roster shift as saved, or the parts of it this needs
export interface DraftShift extends PublishedShift {
  extraHoursAgreed?: boolean;
  noSchoolToday?: boolean;
  dayOffMoved?: boolean;
  absence?: { reason: AbsenceReason; paidLeave: boolean } | null;
  coversStaffId?: string | null;
}

// Only what costing and comparing need: never the sick call's note or who wrote it
export interface RosteredShift extends RosterCostShift {
  extraHoursAgreed: boolean;
  noSchoolToday: boolean;
  dayOffMoved: boolean;
  absence: { reason: AbsenceReason; paidLeave: boolean } | null;
}

export interface RosteredWeek {
  info: RosteredWeekInfo;
  shifts: RosteredShift[];
  // Shifts added since publishing and not published yet. Not rostered, but a clock in on one keeps its ticks.
  notPublished: RosteredShift[];
}

function toRosteredShift(times: PublishedShift, marks: DraftShift | undefined): RosteredShift {
  const sameTimes =
    marks !== undefined &&
    marks.startTime === times.startTime &&
    marks.endTime === times.endTime &&
    marks.unpaidBreakMinutes === times.unpaidBreakMinutes;
  return {
    staffId: times.staffId,
    date: times.date,
    startTime: times.startTime,
    endTime: times.endTime,
    unpaidBreakMinutes: times.unpaidBreakMinutes,
    extraHoursAgreed: sameTimes && marks.extraHoursAgreed === true,
    noSchoolToday: marks?.noSchoolToday === true,
    dayOffMoved: marks?.dayOffMoved === true,
    absence: marks?.absence ? { reason: marks.absence.reason, paidLeave: marks.absence.paidLeave === true } : null,
  };
}

function cellKey(shift: { date: string; staffId: string }): string {
  return `${shift.date}|${shift.staffId}`;
}

// The rostered side of one week, from its header and its draft shifts
export function rosteredSideOfWeek(
  weekStart: string,
  header: { status: RosterStatus; published?: { at: string; shifts: readonly PublishedShift[] } } | null,
  draft: readonly DraftShift[],
): RosteredWeek {
  const published = header && header.status !== "draft" ? header.published : undefined;
  if (!published) {
    return {
      info: { weekStart, source: "draft", publishedAt: null, changesNotCounted: 0 },
      shifts: draft.map((shift) => toRosteredShift(shift, shift)),
      notPublished: [],
    };
  }
  const draftByCell = new Map(draft.map((shift) => [cellKey(shift), shift]));
  const publishedCells = new Set(published.shifts.map(cellKey));
  const covering = (shift: DraftShift) =>
    !!shift.coversStaffId && !!draftByCell.get(cellKey({ date: shift.date, staffId: shift.coversStaffId }))?.absence;
  const countedAnyway = new Set<string>();
  const shifts = published.shifts.map((shift) => {
    const now = draftByCell.get(cellKey(shift));
    // Taken off their own shift that day to cover someone: the hours they cover are the ones they are asked to work
    if (now && covering(now)) {
      countedAnyway.add(cellKey(shift));
      return toRosteredShift(now, now);
    }
    return toRosteredShift(shift, now);
  });
  const notPublished: RosteredShift[] = [];
  for (const shift of draft) {
    if (publishedCells.has(cellKey(shift))) continue;
    if (covering(shift) || shift.absence) {
      shifts.push(toRosteredShift(shift, shift));
      countedAnyway.add(cellKey(shift));
    } else {
      notPublished.push(toRosteredShift(shift, shift));
    }
  }
  return {
    info: {
      weekStart,
      source: "published",
      publishedAt: published.at,
      changesNotCounted: publishedChanges(published.shifts, draft).filter((change) => !countedAnyway.has(cellKey(change)) && !isSmallChange(change)).length,
    },
    shifts,
    notPublished,
  };
}

// One or two plain sentences on which roster the rostered figures come from, for the pages and the downloads.
// `weeks` are the weeks shown; a week with nothing rostered says nothing, unless edits are waiting on it.
export function rosterUsedWords(weeks: readonly { source: RosterSource; changesNotCounted: number; hasShifts: boolean }[]): string {
  const withShifts = weeks.filter((week) => week.hasShifts);
  const drafts = withShifts.filter((week) => week.source === "draft").length;
  const sentences: string[] = [];
  if (withShifts.length > 0) {
    if (drafts === 0) sentences.push("Rostered is the published roster, the one staff were shown.");
    else if (drafts === withShifts.length) {
      sentences.push(
        withShifts.length === 1 ? "The roster isn't published yet, so rostered uses the draft." : "None of these rosters are published yet, so rostered uses the drafts.",
      );
    } else {
      sentences.push(`Rostered is the published roster, except ${drafts === 1 ? "1 week that isn't published yet, which uses its draft" : `${drafts} weeks that aren't published yet, which use their drafts`}.`);
    }
  }
  const waiting = weeks.reduce((sum, week) => sum + week.changesNotCounted, 0);
  if (waiting > 0) {
    // A month counts whole weeks, so a change can sit just outside its days
    const where = weeks.length > 1 ? " in the weeks this period touches" : "";
    sentences.push(`${waiting === 1 ? `1 roster change${where} isn't` : `${waiting} roster changes${where} aren't`} published yet, so ${waiting === 1 ? "it isn't" : "they aren't"} counted.`);
  }
  return sentences.join(" ");
}

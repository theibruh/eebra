import { Router } from "express";
import type { RosterShiftRecord } from "@eebra/core/types";
import { addDays, weekDates } from "@eebra/core/roster-week";
import { requireStoreAccess, readGatedStore } from "../middleware/store-gate";
import { DEFAULT_WEEK_START_DAY, toWeekStatusView, toShiftView, checkWeekStart, readWeekAndAround } from "./roster-store";
import { rosterShiftsRouter } from "./roster-shifts";
import { rosterFillRouter } from "./roster-fill";
import { rosterPublishRouter } from "./roster-publish";

// Only what the wage estimate and copying last week need from a shift outside the week being shown
function toNearbyShift(record: RosterShiftRecord) {
  return {
    // Which shift it was, and whether it covered for someone, to copy last week into this one
    templateId: record.templateId,
    templateName: record.templateName,
    coversStaffId: record.coversStaffId ?? null,
    staffId: record.staffId,
    date: record.date,
    startTime: record.startTime,
    endTime: record.endTime,
    unpaidBreakMinutes: record.unpaidBreakMinutes,
    // For cover across midnight
    breaks: record.breaks ?? null,
    extraHoursAgreed: record.extraHoursAgreed === true,
    noSchoolToday: record.noSchoolToday === true,
    dayOffMoved: record.dayOffMoved === true,
    // A shift they didn't work is left out of rest, days worked and cover; the note stays private to its week
    absence: record.absence ? { reason: record.absence.reason, paidLeave: record.absence.paidLeave === true } : null,
  };
}

export const rostersRouter = Router({ mergeParams: true });
rostersRouter.use(requireStoreAccess);

rostersRouter.get("/:weekStart", async (req, res) => {
  const weekStart = checkWeekStart(req.params.weekStart, res);
  if (!weekStart) return;

  const store = readGatedStore(res);
  const { header, shifts, otherShifts, timeOff, availability } = await readWeekAndAround(`STORE#${store.storeId}`, weekStart);
  const dayBefore = addDays(weekStart, -1);

  res.json({
    weekStart,
    weekStartDay: store.weekStartDay ?? DEFAULT_WEEK_START_DAY,
    days: weekDates(weekStart),
    // Status is null until the first shift is assigned in this week
    ...toWeekStatusView(header),
    shifts: shifts.map(toShiftView),
    // Shifts from the day before that run past midnight, for the first morning's cover.
    // Kept apart from shifts so they never count toward this week's hours.
    previousOvernight: otherShifts
      .filter((shift) => shift.date === dayBefore)
      .map(toShiftView)
      .filter((shift) => shift.crossesMidnight),
    // Every shift from three weeks before this week to the end of the week after, for the wage estimate
    nearbyShifts: otherShifts.map(toNearbyShift),
    // Approved and waiting time off that touches this week or the morning after it, for the blocked days on the grid
    timeOff,
    // Approved availability patterns in force this week (and from the morning after it), for the roster's
    // outside availability warnings and the fill banner
    availability,
  });
});

rostersRouter.use(rosterShiftsRouter);
rostersRouter.use(rosterFillRouter);
rostersRouter.use(rosterPublishRouter);

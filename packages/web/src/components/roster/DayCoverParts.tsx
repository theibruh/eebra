import { minuteOfDay } from "@eebra/core/shift-math";
import { addDays } from "@eebra/core/roster-week";
import type { DayOpeningHours } from "@eebra/core/types";
import type { DayCover } from "@eebra/core/cover-check";
import { minuteClock } from "@eebra/core/cover-words";
import type { RosterShiftView, StaffView } from "../../api-client";
import { coverLine, COVER_TONES, STRIP_TONES, stripPieces } from "./roster-words";

// A day's cover beside the hours it was checked against
export interface DayCoverEntry {
  cover: DayCover;
  hours: DayOpeningHours | null;
}

interface DayTimelineProps {
  date: string;
  entry: DayCoverEntry | undefined;
  staff: StaffView[];
  workedShifts: RosterShiftView[];
  // The day before is in these too, for shifts that run past midnight
  coverShifts: RosterShiftView[];
}

// Phone only: the chosen day's opening hours as a timeline, a bar per person on and a band per gap.
// It repeats what the list and status line say, so screen readers skip it.
export function DayTimeline({ date, entry, staff, workedShifts, coverShifts }: DayTimelineProps) {
  if (!entry) return null;
  if (!entry.hours || entry.cover.status === "closed") {
    return <p className="rosterCoverLine">The store is closed this day</p>;
  }
  const openMinute = minuteOfDay(entry.hours.open);
  const closeMinute = minuteOfDay(entry.hours.close);
  const length = closeMinute - openMinute;
  const place = (from: number, to: number) => {
    const start = Math.max(from, openMinute);
    const end = Math.min(to, closeMinute);
    return end > start
      ? { left: `${((start - openMinute) / length) * 100}%`, width: `${((end - start) / length) * 100}%` }
      : null;
  };
  const nameOf = new Map(staff.map((member) => [member.staffId, member.fullName]));
  const previousDate = addDays(date, -1);
  const lanes = [
    ...workedShifts
      .filter((shift) => shift.date === date)
      .map((shift) => {
        const from = minuteOfDay(shift.startTime);
        const to = minuteOfDay(shift.endTime) + (shift.crossesMidnight ? 24 * 60 : 0);
        return { shift, from, to };
      }),
    // Overnight shifts from the day before cover the early hours
    ...coverShifts
      .filter((shift) => shift.date === previousDate && shift.crossesMidnight)
      .map((shift) => ({ shift, from: 0, to: minuteOfDay(shift.endTime) })),
  ]
    .map((lane) => ({ ...lane, spot: place(lane.from, lane.to) }))
    .filter((lane) => lane.spot !== null)
    .sort((left, right) => left.from - right.from);

  return (
    <>
      <div className="rosterTimeline" aria-hidden="true">
        <div className="rosterTimelineAxis">
          <span>{minuteClock(openMinute)}</span>
          <span>{minuteClock(closeMinute)}</span>
        </div>
        {lanes.map((lane) => (
          <div key={`${lane.shift.date}|${lane.shift.staffId}`}>
            <span className="rosterLaneLabel">{nameOf.get(lane.shift.staffId)}</span>
            <div className="rosterLane">
              <span
                className={`rosterLaneBar ${lane.shift.period === "AM" ? "rosterLaneAm" : "rosterLanePm"}`}
                style={lane.spot ?? undefined}
              >
                {lane.shift.templateName}
              </span>
            </div>
          </div>
        ))}
        {entry.cover.gaps.map((gap) => (
          <div key={gap.startMinute}>
            <span className={`rosterLaneLabel ${gap.level === "none" ? "rosterCoverBad" : "rosterCoverShort"}`}>
              {gap.level === "none" ? "Nobody on" : `Only ${gap.fewestOn} on, need ${entry.cover.minStaff}`}
            </span>
            <div className="rosterLane">
              <span
                className={`rosterLaneGap ${gap.level === "none" ? "rosterLaneGapNone" : "rosterLaneGapShort"}`}
                style={place(gap.startMinute, gap.endMinute) ?? undefined}
              >
                {minuteClock(gap.startMinute)} to {minuteClock(gap.endMinute)}
              </span>
            </div>
          </div>
        ))}
      </div>
      <p className={`rosterCoverLine ${COVER_TONES[entry.cover.status]}`}>{coverLine(entry.cover)}</p>
    </>
  );
}

// The strip and line under a day header. Closed days and stores without hours show nothing here.
export function DayCoverStrip({ entry }: { entry: DayCoverEntry | undefined }) {
  if (!entry || !entry.hours || entry.cover.status === "closed") return null;
  const tone = COVER_TONES[entry.cover.status];
  return (
    <>
      <span className="rosterStrip" aria-hidden="true">
        {stripPieces(entry.cover, entry.hours).map((piece, index) => (
          <span key={index} className={STRIP_TONES[piece.kind]} style={{ width: `${piece.share * 100}%` }} />
        ))}
      </span>
      <span className={`rosterCoverLine ${tone}`}>{coverLine(entry.cover)}</span>
    </>
  );
}

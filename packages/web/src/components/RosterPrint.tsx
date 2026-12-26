import { createPortal } from "react-dom";
import { BREAK_KIND_LABELS, inShiftOrder, type PlannedBreak } from "@eebra/core/shift-breaks";
import { formatDuration } from "@eebra/core/shift-math";
import { formatDay, shortClockTime } from "../dates";
import "./roster-print.css";

// The week on paper for the staff room wall, one landscape A4 page for up to about 30 people. Never on screen: it only
// takes the page's place while printing. Names, days and times only: no costs, no leave, no sick calls, no hours limits.

export interface PrintedShift {
  staffId: string;
  date: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: number;
  breaks?: PlannedBreak[] | null;
  areaName: string | null;
  // Not in the one area this page is for
  elsewhere: boolean;
}

interface RosterPrintProps {
  storeName: string;
  // The one area this page is for, null for the whole roster. A shift somewhere else only says where, so a blank day is a day off.
  areaName: string | null;
  days: readonly string[];
  closedDays: ReadonlySet<string>;
  // In the order of the Staff list
  people: readonly { staffId: string; fullName: string }[];
  shifts: readonly PrintedShift[];
  // When this copy was published in words, or null for a draft staff haven't been sent
  publishedOn: string | null;
}

// How big the print can be and still fit one page. A long name takes more lines, and so does the list of people with no
// shifts under the table, so those count as well as the people. Measured on A4 with 10mm margins.
function printSize(names: readonly string[], offWords: string, breakLines: number): "roomy" | "snug" | "tight" {
  // Small lines under the times, about half as tall as a row
  const breakRoom = breakLines * 0.45;
  const extraLines = names.reduce((sum, name) => sum + (name.length > 20 ? Math.ceil(name.length / 16) - 1 : 0), 0);
  const offLines = Math.ceil(offWords.length / 110);
  if (names.length + breakRoom + extraLines * 0.5 + Math.max(0, offLines - 2) * 0.5 <= 14) return "roomy";
  return names.length + breakRoom + extraLines * 0.7 + offLines <= 24 ? "snug" : "tight";
}

export function RosterPrint({ storeName, areaName, days, closedDays, people, shifts, publishedOn }: RosterPrintProps) {
  const byCell = new Map(shifts.map((shift) => [`${shift.staffId}|${shift.date}`, shift]));
  const working = people.filter((person) => shifts.some((shift) => shift.staffId === person.staffId));
  const off = people.filter((person) => !working.includes(person));
  const offWords = off.length > 0 ? `No shifts this week: ${off.map((person) => person.fullName).join(", ")}` : "";
  // One line a kind, so a page still holds a big team: "Meal 12:30pm, 30m" and "Rest 10:30am & 3pm, 10m"
  const breaksOf = (shift: PrintedShift) => {
    const breaks = inShiftOrder(shift.startTime, shift.breaks ?? (shift.unpaidBreakMinutes > 0 ? [{ kind: "meal", minutes: shift.unpaidBreakMinutes, startTime: null }] : []));
    return (["meal", "rest"] as const).flatMap((kind) => {
      const mine = breaks.filter((one) => one.kind === kind);
      if (mine.length === 0) return [];
      const time = (one: PlannedBreak) => (one.startTime === null ? "any time" : shortClockTime(one.startTime));
      const words = mine.every((one) => one.minutes === mine[0]!.minutes)
        ? `${mine.map(time).join(" & ")}, ${formatDuration(mine[0]!.minutes)}`
        : mine.map((one) => `${time(one)} ${formatDuration(one.minutes)}`).join(", ");
      return [`${BREAK_KIND_LABELS[kind]} ${words}`];
    });
  };
  // Which area comes first, unless the whole page is one
  const linesOf = (shift: PrintedShift) => shift.elsewhere ? [] : [...(shift.areaName && areaName === null ? [shift.areaName] : []), ...breaksOf(shift)];
  // The most lines on any one day of each person, since that decides how tall their row is
  const breakLines = working.reduce((sum, person) => sum + Math.max(0, ...shifts.filter((shift) => shift.staffId === person.staffId).map((shift) => linesOf(shift).length)), 0);
  const size = printSize(working.map((person) => person.fullName), offWords, breakLines);
  const words = (shift: PrintedShift) => `${shortClockTime(shift.startTime)} to ${shortClockTime(shift.endTime)}`;
  // "10:30am to 6:30pm" needs smaller print to stay on one line
  const long = shifts.some((shift) => words(shift).length > 14);
  return createPortal(
    <div className={`rosterPrint rosterPrint-${size}${long ? " rosterPrint-longTimes" : ""}`} aria-hidden="true">
      {/* Here and not in the stylesheet, which stays loaded and would turn every other page's print sideways */}
      <style>{"@page { size: A4 landscape; margin: 10mm; }"}</style>
      <header>
        <h1>
          {storeName}
          {areaName === null ? "" : `, ${areaName}`}
        </h1>
        <p>
          {formatDay(days[0]!, { day: "numeric", month: "long" })} to {formatDay(days[days.length - 1]!, { day: "numeric", month: "long", year: "numeric" })}
        </p>
        <p className={publishedOn === null ? "rosterPrintDraft" : undefined}>{publishedOn === null ? "Draft, may still change" : `Published ${publishedOn}`}</p>
      </header>
      <table>
        <thead>
          <tr>
            <th scope="col">Name</th>
            {days.map((date) => (
              <th key={date} scope="col">
                {formatDay(date, { weekday: "short", day: "numeric", month: "short" })}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {working.map((person) => (
            <tr key={person.staffId}>
              <th scope="row">{person.fullName}</th>
              {days.map((date) => {
                const shift = byCell.get(`${person.staffId}|${date}`);
                return (
                  <td key={date}>
                    {shift?.elsewhere ? <span>{shift.areaName ? `In ${shift.areaName}` : "Working, no area"}</span> : shift ? words(shift) : closedDays.has(date) ? <span>Closed</span> : ""}
                    {shift &&
                      linesOf(shift).map((line) => <small key={line}>{line}</small>)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {offWords && <p className="rosterPrintOff">{offWords}</p>}
    </div>,
    document.body,
  );
}

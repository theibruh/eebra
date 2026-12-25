import { createPortal } from "react-dom";
import { formatClockTime } from "@eebra/core/shift-math";
import { formatDay } from "../format-day";
import "./roster-print.css";

// The week on paper for the staff room wall, one landscape A4 page for up to about 30 people. Never on screen: it only takes the page's place
// while printing. Names, days and times only: no costs, no leave, no sick calls, no hours limits.

export interface PrintedShift {
  staffId: string;
  date: string;
  startTime: string;
  endTime: string;
}

interface RosterPrintProps {
  storeName: string;
  days: readonly string[];
  closedDays: ReadonlySet<string>;
  // In the order of the Staff list
  people: readonly { staffId: string; fullName: string }[];
  shifts: readonly PrintedShift[];
  // When this copy was published in words, or null for a draft staff haven't been sent
  publishedOn: string | null;
}

// "9:00am" is "9am" on paper, where a column is narrow and read from a step away
function shortTime(clockTime: string): string {
  return formatClockTime(clockTime).replace(":00", "");
}

export function RosterPrint({ storeName, days, closedDays, people, shifts, publishedOn }: RosterPrintProps) {
  const byCell = new Map(shifts.map((shift) => [`${shift.staffId}|${shift.date}`, shift]));
  const working = people.filter((person) => shifts.some((shift) => shift.staffId === person.staffId));
  const off = people.filter((person) => !working.includes(person));
  const size = working.length > 24 ? "tight" : working.length > 14 ? "snug" : "roomy";
  return createPortal(
    <div className={`rosterPrint rosterPrint-${size}`} aria-hidden="true">
      <header>
        <h1>{storeName}</h1>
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
                return <td key={date}>{shift ? `${shortTime(shift.startTime)} to ${shortTime(shift.endTime)}` : closedDays.has(date) ? <span>Closed</span> : ""}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {off.length > 0 && <p className="rosterPrintOff">No shifts this week: {off.map((person) => person.fullName).join(", ")}</p>}
    </div>,
    document.body,
  );
}

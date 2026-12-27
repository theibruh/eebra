import { shiftMoments } from "./clock-times.ts";
import type { StoreTimeZone } from "./kiosk.ts";
import { addDays } from "./roster-week.ts";

// Published shifts as a calendar file (RFC 5545), which an iPhone, Android or computer calendar can open. Made in the
// browser from what the person already sees: no public link, and nothing about pay, other people or the business.

export interface CalendarShift {
  storeId: string;
  storeName: string;
  staffId: string;
  // Null when the store has no state set: the times are then read in the phone's own time zone
  zone: StoreTimeZone | null;
  date: string;
  startTime: string;
  endTime: string;
  name: string;
  area?: string | null;
  // Extra lines, such as planned breaks and the manager's note
  lines: readonly string[];
}

// Text in a calendar file marks these itself, so a name such as "Bar; late" can't end the line early
const escaped = (text: string) => text.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");

// A line may hold 75 bytes, and goes on after a line break and a space. Never cut inside one letter.
function folded(line: string): string {
  const encoder = new TextEncoder();
  let out = "";
  let used = 0;
  for (const letter of line) {
    const size = encoder.encode(letter).length;
    if (used + size > 74) {
      out += "\r\n ";
      used = 1;
    }
    out += letter;
    used += size;
  }
  return out;
}

const utcStamp = (millis: number) => new Date(millis).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const localStamp = (date: string, time: string) => `${date.replaceAll("-", "")}T${time.replace(":", "")}00`;

function timesOf(shift: CalendarShift): [string, string] {
  if (shift.zone === null) {
    const endDate = shift.endTime <= shift.startTime ? addDays(shift.date, 1) : shift.date;
    return [localStamp(shift.date, shift.startTime), localStamp(endDate, shift.endTime)];
  }
  const { startAt, endAt } = shiftMoments(shift.zone, shift);
  return [utcStamp(startAt), utcStamp(endAt)];
}

export function calendarFile(shifts: readonly CalendarShift[], nowMillis: number): string {
  const stamp = utcStamp(nowMillis);
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Eebra//Roster//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  for (const shift of shifts) {
    const [start, end] = timesOf(shift);
    lines.push(
      "BEGIN:VEVENT",
      // The same shift added again later updates the one already there, in calendars that support it
      `UID:${shift.date}-${shift.staffId}@${shift.storeId}.eebra`.toLowerCase(),
      `SEQUENCE:${Math.floor(nowMillis / 60_000)}`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${start}`,
      `DTEND:${end}`,
      `SUMMARY:${escaped(`Work: ${shift.name}`)}`,
      `LOCATION:${escaped(shift.area ? `${shift.storeName}, ${shift.area}` : shift.storeName)}`,
      ...(shift.lines.length > 0 ? [`DESCRIPTION:${escaped(shift.lines.join("\n"))}`] : []),
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(folded).join("\r\n")}\r\n`;
}

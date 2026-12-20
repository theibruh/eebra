import {
  ANY_TIME_WINDOW,
  DAY_NAMES,
  WEEKDAY_KEYS_AVAILABILITY,
  describeWindowTimes,
  type AvailabilityDayKey,
  type WeekAvailability,
} from "@eebra/core/staff-availability";
import type { AvailabilityView } from "../api-client";
import { dayLabel, stampLabel } from "../dates";
import { RequestStatusPill } from "./RequestParts";
import "./availability-parts.css";

type DayMode = "any" | "off" | "hours";
export interface DayDraft {
  mode: DayMode;
  from: string;
  to: string;
}
export type WeekDraft = Record<AvailabilityDayKey, DayDraft>;

const DEFAULT_FROM = "09:00";
const DEFAULT_TO = "17:00";

export function draftFromWeek(days: WeekAvailability | null): WeekDraft {
  const draft = {} as WeekDraft;
  for (const key of WEEKDAY_KEYS_AVAILABILITY) {
    const window = days === null ? ANY_TIME_WINDOW : days[key];
    if (window === null) draft[key] = { mode: "off", from: DEFAULT_FROM, to: DEFAULT_TO };
    else if (window.from === "00:00" && window.to === "24:00") draft[key] = { mode: "any", from: DEFAULT_FROM, to: DEFAULT_TO };
    else draft[key] = { mode: "hours", from: window.from, to: window.to === "24:00" ? "00:00" : window.to };
  }
  return draft;
}

// Null with a message when a day's hours can't work (nothing between start and end)
export function weekFromDraft(draft: WeekDraft): { days: WeekAvailability } | { problem: string } {
  const days = {} as WeekAvailability;
  for (const [index, key] of WEEKDAY_KEYS_AVAILABILITY.entries()) {
    const day = draft[key];
    if (day.mode === "any") days[key] = ANY_TIME_WINDOW;
    else if (day.mode === "off") days[key] = null;
    else {
      // A finish of 12:00am is midnight at the end of the day
      const to = day.to === "00:00" ? "24:00" : day.to;
      if (!day.from || !day.to) return { problem: `Set the start and finish for ${DAY_NAMES[index] ?? "that day"}.` };
      if (to <= day.from) return { problem: `${DAY_NAMES[index] ?? "That day"} must finish after it starts.` };
      days[key] = { from: day.from, to };
    }
  }
  return { days };
}

// One row per weekday: any time, not available, or set hours
export function AvailabilityEditor({ draft, onChange, disabled }: { draft: WeekDraft; onChange: (next: WeekDraft) => void; disabled: boolean }) {
  return (
    <div className="availEditor">
      {WEEKDAY_KEYS_AVAILABILITY.map((key, index) => {
        const day = draft[key];
        const name = DAY_NAMES[index] ?? key;
        const update = (changes: Partial<DayDraft>) => onChange({ ...draft, [key]: { ...day, ...changes } });
        return (
          <div key={key} className="availRow">
            <span className="availDayName">{name}</span>
            <select
              className="textField storePickerSelect availMode"
              aria-label={`${name} availability`}
              value={day.mode}
              disabled={disabled}
              onChange={(event) => update({ mode: event.target.value as DayMode })}
            >
              <option value="any">Any time</option>
              <option value="off">Not available</option>
              <option value="hours">Set hours</option>
            </select>
            {day.mode === "hours" && (
              <span className="availTimes">
                <input className="textField availTime" type="time" aria-label={`${name} from`} value={day.from} disabled={disabled} onChange={(event) => update({ from: event.target.value })} />
                <span aria-hidden="true">to</span>
                <input className="textField availTime" type="time" aria-label={`${name} until`} value={day.to} disabled={disabled} onChange={(event) => update({ to: event.target.value })} />
              </span>
            )}
          </div>
        );
      })}
      <p className="fieldHint">Finish at 12:00am to mean midnight.</p>
    </div>
  );
}

// The seven days as label and words, for a saved pattern
export function WeekSummary({ days }: { days: WeekAvailability }) {
  return (
    <dl className="availSummary">
      {WEEKDAY_KEYS_AVAILABILITY.map((key, index) => (
        <div key={key} className="availSummaryRow">
          <dt>{(DAY_NAMES[index] ?? key).slice(0, 3)}</dt>
          <dd className={days[key] === null ? "availOff" : undefined}>{describeWindowTimes(days[key])}</dd>
        </div>
      ))}
    </dl>
  );
}

function daysWord(days: number): string {
  return days === 1 ? "1 day" : `${days} days`;
}

// A saved change with its status and trail, shared by the staff page and the manager screen
export function AvailabilityDetails({ change, heading }: { change: AvailabilityView; heading?: string }) {
  return (
    <div className="requestDetails">
      <div className="requestTop">
        <div className="requestTitleBlock">
          {heading && <div className="requestWho">{heading}</div>}
          <div className="requestTitle">Starts {dayLabel(change.effectiveFrom)}</div>
        </div>
        <RequestStatusPill status={change.status} />
      </div>
      <WeekSummary days={change.days} />
      {change.note && <p className="requestNote">{change.note}</p>}
      <div className="requestFacts">
        {change.shortNotice && change.status === "pending" && (
          <span className="requestTag requestTagWarn">
            Short notice: {daysWord(change.daysGiven)} given, {daysWord(change.daysRequired)} needed
          </span>
        )}
        {change.createdByManager && <span className="requestTag">Entered by {change.createdByEmail}</span>}
      </div>
      {change.override && (
        <div className="requestOverride">
          <strong>Approved as an exception.</strong> {change.override.byEmail} approved it on {stampLabel(change.override.at)} with only{" "}
          {daysWord(change.override.daysGiven)} notice (the store needs {daysWord(change.override.daysRequired)}). Reason: {change.override.reason}
        </div>
      )}
      {change.status === "rejected" && (
        <p className="requestDecision">
          Not approved{change.decidedByEmail ? ` by ${change.decidedByEmail}` : ""}
          {change.decidedAt ? ` on ${stampLabel(change.decidedAt)}` : ""}.{change.decisionNote ? ` ${change.decisionNote}` : ""}
        </p>
      )}
      {change.status === "approved" && !change.override && change.decidedByEmail && (
        <p className="requestDecision">
          Approved by {change.decidedByEmail}
          {change.decidedAt ? ` on ${stampLabel(change.decidedAt)}` : ""}.
        </p>
      )}
      {change.status === "cancelled" && (
        <p className="requestDecision">
          Cancelled{change.cancelledByEmail ? ` by ${change.cancelledByEmail}` : ""}
          {change.cancelledAt ? ` on ${stampLabel(change.cancelledAt)}` : ""}.
        </p>
      )}
    </div>
  );
}

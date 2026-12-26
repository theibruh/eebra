import { formatDuration } from "@eebra/core/shift-math";
import { ABSENCE_REASON_LABELS } from "@eebra/core/shift-absence";
import { sameBreaks } from "@eebra/core/shift-breaks";
import type { RosterShiftView, ShiftTemplateView } from "../../api-client";
import { SAVED_COPY, ABSENCE_NEW, ABSENCE_SHOWN, ABSENCE_DETAILS, ABSENCE_UNDO, OTHER_TIMES, CHANGE_SHIFT, formatTimes } from "./roster-words";

interface ShiftSelectProps {
  className: string;
  label: string;
  // Shown on hover on a wide screen
  title?: string;
  shift: RosterShiftView | undefined;
  templates: ShiftTemplateView[];
  busy: boolean;
  // The store has its own areas, so the box behind this can change one
  hasAreas: boolean;
  onPick: (templateId: string) => void;
}

export function ShiftSelect({ className, label, title, shift, templates, busy, hasAreas, onPick }: ShiftSelectProps) {
  const current = shift && templates.find((option) => option.templateId === shift.templateId);
  const matchesTemplate =
    !!shift &&
    !!current &&
    current.name === shift.templateName &&
    current.startTime === shift.startTime &&
    current.endTime === shift.endTime &&
    sameBreaks(current, shift);
  const absence = shift?.absence ?? null;
  const value = !shift ? "" : absence ? ABSENCE_SHOWN : matchesTemplate ? shift.templateId! : SAVED_COPY;

  return (
    <select
      className={className}
      aria-label={label}
      title={title}
      value={value}
      disabled={busy}
      onChange={(event) => onPick(event.target.value)}
    >
      <option value="">Off</option>
      {absence && <option value={ABSENCE_SHOWN}>Away: {ABSENCE_REASON_LABELS[absence.reason]}</option>}
      {absence && <option value={ABSENCE_DETAILS}>Sick call and cover...</option>}
      {absence && <option value={ABSENCE_UNDO}>Coming in after all</option>}
      {shift && !absence && !matchesTemplate && <option value={SAVED_COPY}>{shift.templateName}, {formatTimes(shift)}</option>}
      {templates.map((option) => (
        <option key={option.templateId} value={option.templateId}>
          {option.name}
        </option>
      ))}
      {!shift && <option value={OTHER_TIMES}>Other times...</option>}
      {shift && !absence && <option value={CHANGE_SHIFT}>{hasAreas ? "Change times, breaks, area or note..." : "Change times, breaks or note..."}</option>}
      {shift && !absence && <option value={ABSENCE_NEW}>Called in sick...</option>}
    </select>
  );
}

export function HoursLine({ minutes, maxHours }: { minutes: number; maxHours: number | null }) {
  const over = maxHours !== null && minutes > maxHours * 60;
  return (
    <span className={`rosterHours${over ? " rosterHoursOver" : ""}`}>
      {formatDuration(minutes)}
      {maxHours !== null && ` of ${maxHours}h`}
      {over && " ⚑ over limit"}
    </span>
  );
}

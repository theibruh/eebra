import { useEffect, useRef, useState } from "react";
import type { AwardCode } from "@eebra/core/awards/award-types";
import type { PlannedBreak } from "@eebra/core/shift-breaks";
import { formatClockTime } from "@eebra/core/shift-math";
import type { RosterShiftView } from "../api-client";
import { formatDay } from "../dates";
import { BreaksFields, breakRowsOf, readBreakRows } from "./BreaksFields";

interface RosterShiftBoxProps {
  idPrefix: string;
  fullName: string;
  shift: RosterShiftView;
  awardCode: AwardCode | null;
  isShiftworker: boolean;
  // Saves the breaks. Null when saved, which closes the box, or why not.
  onSave: (breaks: PlannedBreak[]) => Promise<string | null>;
  onClose: () => void;
}

// Changes one person's breaks on one day, so not everyone is at lunch at once. Their usual shift stays as it is.
export function RosterShiftBox({ idPrefix, fullName, shift, awardCode, isShiftworker, onSave, onClose }: RosterShiftBoxProps) {
  const [rows, setRows] = useState(() => breakRowsOf(shift));
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  // A second tap can land before the button greys out, and would be refused as a clash with the first
  const sending = useRef(false);
  const boxRef = useRef<HTMLFormElement>(null);

  // It opens under the grid, often below the screen. Only the one on show moves: the wide and phone copies are both here.
  useEffect(() => {
    const box = boxRef.current;
    if (!box || box.offsetParent === null) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    box.querySelector<HTMLElement>("select, .breaksActions button")?.focus({ preventScroll: true });
  }, []);

  async function save() {
    if (sending.current) return;
    const reading = readBreakRows(rows, shift.startTime, shift.endTime);
    if (!reading.ok) {
      setProblem(reading.message);
      return;
    }
    setProblem("");
    sending.current = true;
    setSaving(true);
    const refusal = await onSave(reading.breaks);
    sending.current = false;
    setSaving(false);
    if (refusal === null) onClose();
    else setProblem(refusal);
  }

  return (
    <form
      ref={boxRef}
      className="rosterTickBox rosterShiftBox"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="rosterTickTitle">
        {fullName}, {formatDay(shift.date, { weekday: "short", day: "numeric", month: "short" })}
      </p>
      <p className="rosterTickIntro">
        {shift.templateName}, {formatClockTime(shift.startTime)} to {formatClockTime(shift.endTime)}. This changes their breaks on this day only.
      </p>
      <BreaksFields idPrefix={idPrefix} rows={rows} onRows={setRows} startTime={shift.startTime} endTime={shift.endTime} awardCode={awardCode} isShiftworker={isShiftworker} disabled={saving} />
      {awardCode === "MA000119" && (
        <p className="fieldHint">
          If you don't let someone take a meal break at its time, the Restaurant award gives them 50% extra from then until they get it. Eebra adds that from 6 hours into the shift, so add any earlier part
          yourself.
        </p>
      )}
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
      <div className="rosterAbsenceActions">
        <button type="submit" className="primaryButton" disabled={saving}>
          {saving ? "Saving" : "Save breaks"}
        </button>
        <button type="button" className="secondaryButton" disabled={saving} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

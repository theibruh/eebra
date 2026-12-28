import { useEffect, useRef, useState } from "react";
import type { AwardCode } from "@eebra/core/awards/award-types";
import { defaultArea, worksInArea, type JobArea } from "@eebra/core/job-areas";
import { STAFF_NOTE_CEILING, shiftTimesProblem } from "@eebra/core/one-off-shift";
import { sameBreaks, unpaidMinutesOf } from "@eebra/core/shift-breaks";
import { formatDuration, measureShift } from "@eebra/core/shift-math";
import type { RosterShiftView, ShiftDetailsChange } from "../api-client";
import { formatDay } from "../dates";
import { BreaksFields, breakRowsOf, readBreakRows, type BreakRow } from "./BreaksFields";
import { AreaSelect } from "./AreaFields";
import { FormField } from "./FormField";

interface RosterShiftBoxProps {
  idPrefix: string;
  fullName: string;
  date: string;
  // Undefined for a new shift with its own times
  shift: RosterShiftView | undefined;
  areas: readonly JobArea[];
  // The areas the person works in, empty for anywhere
  areaIds: readonly string[];
  // Where a new shift starts out, when the Roster shows one area
  startAreaId: string | null;
  awardCode: AwardCode | null;
  isShiftworker: boolean;
  // Null when saved, which closes the box, or why not
  onSave: (details: ShiftDetailsChange, shift: RosterShiftView | undefined) => Promise<string | null>;
  onClose: () => void;
}

// One person's shift on one day: its times, breaks and a note they see. For a shift that isn't on the Shifts page, or to
// change the one already there. Their usual shift stays as it is.
export function RosterShiftBox({ idPrefix, fullName, date, shift: latest, areas, areaIds, startAreaId, awardCode, isShiftworker, onSave, onClose }: RosterShiftBoxProps) {
  // The shift as these fields were filled from. A save is checked against it, so it can't undo a newer change unseen.
  const [shift, setShift] = useState(latest);
  const [startTime, setStartTime] = useState(shift?.startTime ?? "");
  const [endTime, setEndTime] = useState(shift?.endTime ?? "");
  const [rows, setRows] = useState<BreakRow[]>(() => (shift ? breakRowsOf(shift) : []));
  const [note, setNote] = useState(shift?.staffNote ?? "");
  const [areaId, setAreaId] = useState<string | null>(shift ? (shift.area?.areaId ?? null) : (defaultArea(areas, startAreaId, areaIds)?.areaId ?? null));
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
    box.querySelector<HTMLElement>("input")?.focus({ preventScroll: true });
  }, []);

  // Someone else changed it while the box was open: their times show here before anything is saved over them
  useEffect(() => {
    if (saving || !shift || !latest || latest.updatedAt === shift.updatedAt) return;
    setShift(latest);
    if (note === (shift.staffNote ?? "")) setNote(latest.staffNote ?? "");
    if (areaId === (shift.area?.areaId ?? null)) setAreaId(latest.area?.areaId ?? null);
    if (latest.startTime === shift.startTime && latest.endTime === shift.endTime && sameBreaks(latest, shift)) return;
    setStartTime(latest.startTime);
    setEndTime(latest.endTime);
    setRows(breakRowsOf(latest));
    setProblem("This shift was just changed somewhere else. Its new times are shown here, so check them before you save.");
  }, [latest, shift, saving, note, areaId]);

  // What was wrong may be fixed by the next change, so the old message goes. Save checks again.
  const editing =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      setProblem("");
      set(value);
    };

  const reading = readBreakRows(rows, startTime, endTime);
  const timesSet = startTime !== "" && endTime !== "" && startTime !== endTime;
  const span = timesSet && reading.ok ? measureShift(startTime, endTime, unpaidMinutesOf(reading.breaks)) : null;

  async function save() {
    if (sending.current) return;
    if (startTime === "" || endTime === "") {
      setProblem("Fill in when the shift starts and finishes.");
      return;
    }
    if (!reading.ok) {
      setProblem(reading.message);
      return;
    }
    const wrong = shiftTimesProblem(startTime, endTime, reading.breaks);
    if (wrong) {
      setProblem(`${wrong}.`);
      return;
    }
    const times = { startTime, endTime, breaks: reading.breaks };
    const sameTimes = !!shift && shift.startTime === startTime && shift.endTime === endTime && sameBreaks(shift, { ...times, unpaidBreakMinutes: unpaidMinutesOf(times.breaks) });
    const newNote = note.trim() === "" ? null : note;
    const details: ShiftDetailsChange = {
      ...(sameTimes ? {} : { times }),
      ...((shift ? areaId === (shift.area?.areaId ?? null) : areas.length === 0) ? {} : { areaId }),
      ...(newNote === (shift?.staffNote ?? null) ? {} : { staffNote: newNote }),
    };
    if (Object.keys(details).length === 0) {
      onClose();
      return;
    }
    setProblem("");
    sending.current = true;
    setSaving(true);
    const refusal = await onSave(details, shift);
    sending.current = false;
    setSaving(false);
    if (refusal === null) onClose();
    else setProblem(refusal);
  }

  const firstName = fullName.split(" ")[0];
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
        {fullName}, {formatDay(date, { weekday: "short", day: "numeric", month: "short" })}
      </p>
      <p className="rosterTickIntro">{shift ? `${shift.templateName} shift. Changes here are for this day only.` : "A shift just for this day. It won't be added to the Shifts page."}</p>
      <div className="rosterShiftTimes">
        <FormField fieldId={`${idPrefix}-start`} label="Starts" inputType="time" value={startTime} onChange={editing(setStartTime)} />
        <FormField fieldId={`${idPrefix}-end`} label="Finishes" inputType="time" value={endTime} onChange={editing(setEndTime)} />
      </div>
      {span && (
        <p className="fieldHint">
          {formatDuration(span.paidMinutes)} paid{span.crossesMidnight ? ", finishes the next morning" : ""}
        </p>
      )}
      <BreaksFields idPrefix={idPrefix} rows={rows} onRows={editing(setRows)} startTime={startTime} endTime={endTime} awardCode={awardCode} isShiftworker={isShiftworker} disabled={saving} />
      {awardCode === "MA000119" && rows.some((row) => row.kind === "meal" && row.startTime !== "") && (
        <p className="fieldHint">
          If you don't let someone take a meal break at its time, the Restaurant award gives them 50% extra from then until they get it. Eebra adds that from 6 hours into the shift, so add any earlier part
          yourself.
        </p>
      )}
      <AreaSelect
        fieldId={`${idPrefix}-area`}
        areas={areas}
        value={areaId}
        gone={shift?.area}
        disabled={saving}
        hint={areaId !== null && !worksInArea(areaIds, areaId) ? `${firstName} isn't set to work here. You can still put them here.` : undefined}
        onChange={editing(setAreaId)}
      />
      <FormField
        fieldId={`${idPrefix}-note`}
        label={`Note for ${firstName}`}
        value={note}
        maxLength={STAFF_NOTE_CEILING}
        hint={`${firstName} sees this on My shifts and on the tablet, once the roster is published. For example, bring the keys.`}
        onChange={editing(setNote)}
      />
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
      <div className="rosterAbsenceActions">
        <button type="submit" className="primaryButton" disabled={saving}>
          {saving ? "Saving" : shift ? "Save changes" : "Add shift"}
        </button>
        <button type="button" className="secondaryButton" disabled={saving} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

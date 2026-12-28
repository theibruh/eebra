import { useRef, useState } from "react";
import type { AwardCode } from "@eebra/core/awards/award-types";
import type { JobArea } from "@eebra/core/job-areas";
import { STAFF_NOTE_CEILING, shiftTimesProblem } from "@eebra/core/one-off-shift";
import { formatClockTime } from "@eebra/core/shift-math";
import { leaveShiftOpen, type ShiftTemplateView } from "../api-client";
import { localToday } from "../dates";
import { BreaksFields, readBreakRows, type BreakRow } from "./BreaksFields";
import { AreaSelect } from "./AreaFields";
import { FormField } from "./FormField";

const OTHER = "other";

interface LeaveShiftOpenProps {
  storeId: string;
  awardCode: AwardCode | null;
  templates: ShiftTemplateView[];
  areas: readonly JobArea[];
  // The day to start from, when the Roster sent them here
  startDate: string;
  onDone: () => void;
  onClose: () => void;
}

// The form for a shift nobody has yet, which staff can then ask for
export function LeaveShiftOpen({ storeId, awardCode, templates, areas, startDate, onDone, onClose }: LeaveShiftOpenProps) {
  const [date, setDate] = useState(startDate);
  const [choice, setChoice] = useState(templates[0]?.templateId ?? OTHER);
  // Follows the saved shift until someone picks another
  const [pickedArea, setPickedArea] = useState<string | null | undefined>(undefined);
  const areaId = pickedArea !== undefined ? pickedArea : (templates.find((template) => template.templateId === choice)?.areaId ?? null);
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [rows, setRows] = useState<BreakRow[]>([]);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);

  async function save() {
    if (sending.current) return;
    if (date === "") {
      setProblem("Pick the day.");
      return;
    }
    const staffNote = note.trim() === "" ? null : note;
    let body: Parameters<typeof leaveShiftOpen>[1];
    if (choice === OTHER) {
      if (startTime === "" || endTime === "") {
        setProblem("Fill in when the shift starts and finishes.");
        return;
      }
      const reading = readBreakRows(rows, startTime, endTime);
      if (!reading.ok) {
        setProblem(reading.message);
        return;
      }
      const wrong = shiftTimesProblem(startTime, endTime, reading.breaks);
      if (wrong) {
        setProblem(`${wrong}.`);
        return;
      }
      body = { date, staffNote, areaId, times: { startTime, endTime, breaks: reading.breaks } };
    } else body = { date, staffNote, areaId, templateId: choice };
    sending.current = true;
    setSaving(true);
    setProblem("");
    try {
      await leaveShiftOpen(storeId, body);
      onDone();
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : "Something went wrong.");
    } finally {
      sending.current = false;
      setSaving(false);
    }
  }

  return (
    <form
      className="requestForm"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 className="requestSectionTitle">Leave a shift open</h2>
      <p className="fieldHint">Staff who could work it see it straight away on My shifts and can ask for it. You pick who gets it.</p>
      <div className="requestDateRow">
        <div>
          <label className="fieldLabel" htmlFor="open-date">
            Day
          </label>
          <input id="open-date" className="textField" type="date" min={localToday()} value={date} disabled={saving} onChange={(event) => setDate(event.target.value)} />
        </div>
        <div>
          <label className="fieldLabel" htmlFor="open-shift">
            Shift
          </label>
          <select id="open-shift" className="textField pickerSelect" value={choice} disabled={saving} onChange={(event) => setChoice(event.target.value)}>
            {templates.map((template) => (
              <option key={template.templateId} value={template.templateId}>
                {template.name}, {formatClockTime(template.startTime)} to {formatClockTime(template.endTime)}
              </option>
            ))}
            <option value={OTHER}>Other times</option>
          </select>
        </div>
      </div>
      {choice === OTHER && (
        <>
          <div className="requestDateRow">
            <FormField fieldId="open-start" label="Starts" inputType="time" value={startTime} onChange={setStartTime} />
            <FormField fieldId="open-end" label="Finishes" inputType="time" value={endTime} onChange={setEndTime} />
          </div>
          <BreaksFields idPrefix="open" rows={rows} onRows={setRows} startTime={startTime} endTime={endTime} awardCode={awardCode} disabled={saving} />
        </>
      )}
      <AreaSelect fieldId="open-area" areas={areas} value={areaId} disabled={saving} hint={areaId === null ? "Anyone who is free can ask for it." : "Only people who work in this area can ask for it."} onChange={setPickedArea} />
      <FormField
        fieldId="open-note"
        label="Note for staff (optional)"
        value={note}
        maxLength={STAFF_NOTE_CEILING}
        hint="Everyone who can ask for the shift sees this."
        onChange={setNote}
      />
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
      <div className="requestActions">
        <button type="submit" className="primaryButton" disabled={saving}>
          {saving ? "Saving" : "Leave it open"}
        </button>
        <button type="button" className="secondaryButton" disabled={saving} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

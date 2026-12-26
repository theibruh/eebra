import { useRef } from "react";
import { AREA_NAME_CEILING, STORE_AREAS_CEILING, type JobArea } from "@eebra/core/job-areas";
import type { StoreAreaDraft } from "../api-client";
import "./area-fields.css";

// One line of the store's list while it is being edited. The key keeps each box in place as others come and go.
export interface AreaRow extends StoreAreaDraft {
  key: string;
}

export function areaRowsOf(saved: readonly JobArea[]): AreaRow[] {
  return saved.map((area) => ({ ...area, key: area.areaId }));
}

export function findAreaProblem(rows: readonly AreaRow[]): string | null {
  const names = rows.map((row) => row.name.trim().toLowerCase());
  if (names.some((name) => name === "")) return "Give each area a name, or remove it.";
  const double = rows.find((_, index) => names.indexOf(names[index]!) !== index);
  return double ? `There are two areas called ${double.name.trim()}.` : null;
}

// The list to save, or undefined when nothing on it changed
export function areaPayload(rows: readonly AreaRow[], saved: readonly JobArea[]): StoreAreaDraft[] | undefined {
  const same = rows.length === saved.length && rows.every((row, index) => row.areaId === saved[index]!.areaId && row.name.trim() === saved[index]!.name);
  if (same) return undefined;
  // One taken off and typed in again is the same area, so nobody's link to it is lost
  const back = (row: AreaRow) => saved.find((area) => area.name.toLowerCase() === row.name.trim().toLowerCase() && !rows.some((other) => other.areaId === area.areaId))?.areaId ?? null;
  return rows.map((row) => ({ areaId: row.areaId ?? back(row), name: row.name.trim() }));
}

// The store's own list of places people work, in the store form
export function StoreAreasFields({ rows, saved, disabled, onRows }: { rows: AreaRow[]; saved: readonly JobArea[]; disabled: boolean; onRows: (next: AreaRow[]) => void }) {
  const made = useRef(0);
  const list = useRef<HTMLUListElement>(null);
  const gone = saved.filter((area) => !rows.some((row) => row.areaId === area.areaId || row.name.trim().toLowerCase() === area.name.toLowerCase()));

  function add() {
    made.current += 1;
    onRows([...rows, { areaId: null, name: "", key: `new-${made.current}` }]);
    // Once the new box is on the page
    requestAnimationFrame(() => list.current?.querySelector<HTMLInputElement>("li:last-child input")?.focus());
  }

  return (
    <fieldset className="areaFields" disabled={disabled}>
      <legend className="fieldLabel">Areas (optional)</legend>
      <p className="fieldHint">For a store where people work in different places, such as Kitchen, Bar and Front counter. Each shift can then have one, and the Roster can show one area at a time.</p>
      {rows.length > 0 && (
        <ul ref={list} className="areaRows">
          {rows.map((row, index) => (
            <li key={row.key}>
              <input
                className="textField"
                aria-label={`Area ${index + 1}`}
                value={row.name}
                maxLength={AREA_NAME_CEILING}
                autoComplete="off"
                onChange={(event) => onRows(rows.map((other) => (other.key === row.key ? { ...other, name: event.target.value } : other)))}
              />
              <button type="button" className="linkButton" aria-label={`Remove ${row.name.trim() || `area ${index + 1}`}`} onClick={() => onRows(rows.filter((other) => other.key !== row.key))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {rows.length < STORE_AREAS_CEILING ? (
        <button type="button" className="secondaryButton" onClick={add}>
          {rows.length === 0 ? "Add an area" : "Add another area"}
        </button>
      ) : (
        <p className="fieldHint">That's the most a store can have.</p>
      )}
      {gone.length > 0 && (
        <p className="areaGone" role="status">
          Saving takes {gone.map((area) => area.name).join(" and ")} off the list. Anyone who only worked there will count as able to work anywhere, so check them on the Staff page. Shifts
          already there keep the name.
        </p>
      )}
    </fieldset>
  );
}

// The areas one person can work in, in the staff form
export function StaffAreasField({ areas, picked, disabled, onPicked }: { areas: readonly JobArea[]; picked: readonly string[]; disabled: boolean; onPicked: (next: string[]) => void }) {
  if (areas.length === 0) return null;
  return (
    <fieldset className="areaFields" disabled={disabled}>
      <legend className="fieldLabel">Areas they work in</legend>
      <div className="areaTicks">
        {areas.map((area) => (
          <label key={area.areaId} className="areaTick">
            <input
              type="checkbox"
              checked={picked.includes(area.areaId)}
              onChange={(event) => onPicked(event.target.checked ? [...picked, area.areaId] : picked.filter((id) => id !== area.areaId))}
            />
            {area.name}
          </label>
        ))}
      </div>
      <p className="fieldHint">{picked.length === 0 ? "None ticked means they can work anywhere."
          : picked.length === 1
            ? "New shifts go here unless you pick another area. Open shifts in other areas aren't offered to them."
            : "Pick which one on each shift. Open shifts in other areas aren't offered to them."}</p>
    </fieldset>
  );
}

interface AreaSelectProps {
  fieldId: string;
  areas: readonly JobArea[];
  // The area picked, null for none
  value: string | null;
  hint?: string;
  disabled?: boolean;
  // An area the shift has that was taken off the store's list since
  gone?: JobArea | null;
  onChange: (areaId: string | null) => void;
}

// Where one shift is. Nothing at all in a store that doesn't use areas.
export function AreaSelect({ fieldId, areas, value, hint, disabled, gone, onChange }: AreaSelectProps) {
  const old = gone && !areas.some((area) => area.areaId === gone.areaId) ? gone : null;
  if (areas.length === 0 && !old) return null;
  return (
    <div>
      <label className="fieldLabel" htmlFor={fieldId}>
        Area
      </label>
      <select id={fieldId} className="textField pickerSelect" value={value ?? ""} disabled={disabled} onChange={(event) => onChange(event.target.value === "" ? null : event.target.value)}>
        <option value="">No area</option>
        {old && <option value={old.areaId}>{old.name} (no longer on the list)</option>}
        {areas.map((area) => (
          <option key={area.areaId} value={area.areaId}>
            {area.name}
          </option>
        ))}
      </select>
      {hint && <p className="fieldHint">{hint}</p>}
    </div>
  );
}

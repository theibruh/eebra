import { useMemo } from "react";
import type { AwardCode } from "@eebra/core/awards/award-types";
import { measureShift } from "@eebra/core/shift-math";
import {
  BREAK_MINUTES_CEILING,
  BREAK_MINUTES_FLOOR,
  PLANNED_BREAK_CEILING,
  breaksProblem,
  inShiftOrder,
  unpaidMinutesOf,
  type BreakKind,
  type PlannedBreak,
} from "@eebra/core/shift-breaks";
import { plannedBreakWarnings, suggestBreaks } from "@eebra/core/break-rules";
import { mealBreakNeededFor } from "@eebra/core/roster-rules";
import "./breaks-fields.css";

// One break as it is being typed. A blank time means any time.
export interface BreakRow {
  id: number;
  kind: BreakKind;
  minutes: string;
  startTime: string;
}

let lastId = 0;
function rowOf(one: PlannedBreak): BreakRow {
  lastId += 1;
  return { id: lastId, kind: one.kind, minutes: String(one.minutes), startTime: one.startTime ?? "" };
}

// The rows for a saved shift. One from before breaks had times starts as a meal break of its total, with no time.
export function breakRowsOf(shift: { startTime: string; unpaidBreakMinutes: number; breaks: PlannedBreak[] | null }): BreakRow[] {
  if (shift.breaks) return inShiftOrder(shift.startTime, shift.breaks).map(rowOf);
  return shift.unpaidBreakMinutes > 0 ? [rowOf({ kind: "meal", minutes: shift.unpaidBreakMinutes, startTime: null })] : [];
}

export type RowsReading = { ok: true; breaks: PlannedBreak[] } | { ok: false; message: string };

// What the rows say, or what is wrong with them. Whether they fit the shift is checked once both its times are set.
export function readBreakRows(rows: readonly BreakRow[], startTime: string, endTime: string): RowsReading {
  const breaks: PlannedBreak[] = [];
  for (const row of rows) {
    const minutes = Number(row.minutes.trim());
    if (row.minutes.trim() === "" || !Number.isInteger(minutes) || minutes < BREAK_MINUTES_FLOOR || minutes > BREAK_MINUTES_CEILING) {
      return { ok: false, message: `Each break must be ${BREAK_MINUTES_FLOOR} to ${BREAK_MINUTES_CEILING} whole minutes.` };
    }
    breaks.push({ kind: row.kind, minutes, startTime: row.startTime === "" ? null : row.startTime });
  }
  if (startTime !== "" && endTime !== "" && startTime !== endTime) {
    const problem = breaksProblem(startTime, endTime, breaks);
    if (problem) return { ok: false, message: `${problem}.` };
  }
  return { ok: true, breaks };
}

interface BreaksFieldsProps {
  idPrefix: string;
  rows: BreakRow[];
  onRows: (next: BreakRow[]) => void;
  startTime: string;
  endTime: string;
  // Null when the store has no award yet, so nothing can be suggested or checked
  awardCode: AwardCode | null;
  // Retail pays a shiftworker's meal breaks, so theirs are planned as paid ones
  isShiftworker?: boolean;
  disabled?: boolean;
}

// The breaks on a shift: a row each, a button that fills in what the award asks for, and what to check about them
export function BreaksFields({ idPrefix, rows, onRows, startTime, endTime, awardCode, isShiftworker = false, disabled = false }: BreaksFieldsProps) {
  const timesSet = startTime !== "" && endTime !== "" && startTime !== endTime;
  const change = (id: number, next: Partial<BreakRow>) => onRows(rows.map((row) => (row.id === id ? { ...row, ...next } : row)));
  const mealsPaid = awardCode === "MA000004" && isShiftworker;
  const suggested = useMemo(() => {
    if (!awardCode || !timesSet) return null;
    const breaks = suggestBreaks(awardCode, startTime, endTime);
    return mealsPaid ? breaks.map((one): PlannedBreak => ({ ...one, kind: "rest" })) : breaks;
  }, [awardCode, timesSet, startTime, endTime, mealsPaid]);
  const reading = readBreakRows(rows, startTime, endTime);

  const checks: string[] = [];
  if (awardCode && timesSet && reading.ok) {
    const { breaks } = reading;
    const worked = measureShift(startTime, endTime, unpaidMinutesOf(breaks)).paidMinutes;
    const needed = mealBreakNeededFor(awardCode, isShiftworker, worked);
    const meals = breaks.filter((one) => one.kind === "meal" && one.minutes >= 30).length;
    if (needed && meals * 30 < needed.neededMinutes) {
      checks.push(needed.neededMinutes === 60 ? "A shift this long needs two unpaid meal breaks of 30 minutes or more" : "A shift this long needs an unpaid meal break of 30 minutes or more");
    }
    checks.push(...plannedBreakWarnings(awardCode, { startTime, endTime, breaks }, needed !== null).map((one) => one.text));
  }

  return (
    <fieldset className="breaksFields" disabled={disabled}>
      <legend className="fieldLabel">Breaks</legend>
      {rows.length === 0 && <p className="fieldHint">No breaks planned.{mealsPaid ? "" : " Meal breaks are unpaid, rest breaks are paid."}</p>}
      {mealsPaid && <p className="fieldHint">They're a shiftworker, so the Retail award pays their meal breaks too. Add a meal break as a paid break of 30 minutes.</p>}
      {rows.length > 0 && (
        <ul className="breaksRows">
          {rows.map((row, index) => (
            <li key={row.id}>
              <label>
                <span>Kind</span>
                <select className="textField pickerSelect" value={row.kind} onChange={(event) => change(row.id, { kind: event.target.value === "rest" ? "rest" : "meal" })}>
                  <option value="meal">Meal, unpaid</option>
                  <option value="rest">{mealsPaid ? "Paid break" : "Rest, paid"}</option>
                </select>
              </label>
              <label>
                <span>Minutes</span>
                <input
                  className="textField"
                  type="number"
                  inputMode="numeric"
                  min={BREAK_MINUTES_FLOOR}
                  max={BREAK_MINUTES_CEILING}
                  step={5}
                  value={row.minutes}
                  onChange={(event) => change(row.id, { minutes: event.target.value })}
                />
              </label>
              <label>
                <span>Starts at</span>
                <input id={`${idPrefix}-time-${index}`} className="textField" type="time" value={row.startTime} onChange={(event) => change(row.id, { startTime: event.target.value })} />
              </label>
              <button type="button" className="linkButton breaksRemove" aria-label={`Remove the ${row.kind} break`} onClick={() => onRows(rows.filter((other) => other.id !== row.id))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && <p className="fieldHint">Leave the time empty if they can take it any time.</p>}
      <div className="breaksActions">
        <button
          type="button"
          className="secondaryButton"
          disabled={disabled || rows.length >= PLANNED_BREAK_CEILING}
          onClick={() => onRows([...rows, rowOf(mealsPaid || rows.some((row) => row.kind === "meal") ? { kind: "rest", minutes: 10, startTime: null } : { kind: "meal", minutes: 30, startTime: null })])}
        >
          Add break
        </button>
        {suggested && (
          <button type="button" className="secondaryButton" disabled={disabled || suggested.length === 0} onClick={() => onRows(suggested.map(rowOf))}>
            {rows.length > 0 ? "Use suggested breaks" : "Suggest breaks"}
          </button>
        )}
      </div>
      {suggested?.length === 0 && rows.length === 0 && <p className="fieldHint">The award asks for no breaks on a shift this short.</p>}
      {checks.length > 0 && (
        <ul className="breaksChecks" role="status">
          {checks.map((text) => (
            <li key={text}>{text}.</li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

import { useRef } from "react";
import { CERTIFICATE_CEILING, CERTIFICATE_IDEAS, CERTIFICATE_NAME_CEILING, CERTIFICATE_WARN_DAYS, certificateState, type Certificate } from "@eebra/core/certificates";
import { formatDay, localToday } from "../dates";
import "./area-fields.css";
import "./certificate-fields.css";

// One line of a person's list while it is being edited. The key keeps each box in place as others come and go.
export interface CertificateRow {
  key: string;
  name: string;
  // Empty for one that never runs out
  expiresOn: string;
}

export function certificateRowsOf(saved: readonly Certificate[]): CertificateRow[] {
  return saved.map((one) => ({ key: one.name, name: one.name, expiresOn: one.expiresOn ?? "" }));
}

const isEmpty = (row: CertificateRow) => row.name.trim() === "" && row.expiresOn === "";

export function findCertificateProblem(rows: readonly CertificateRow[]): string | null {
  const names = rows.filter((row) => !isEmpty(row)).map((row) => row.name.trim().toLowerCase());
  if (names.some((name) => name === "")) return "Give each certificate a name, or remove it.";
  const double = rows.find((row, index) => !isEmpty(row) && rows.findIndex((other) => other.name.trim().toLowerCase() === row.name.trim().toLowerCase()) !== index);
  return double ? `${double.name.trim()} is there twice.` : null;
}

export function certificatePayload(rows: readonly CertificateRow[]): Certificate[] {
  return rows.filter((row) => !isEmpty(row)).map((row) => ({ name: row.name.trim(), expiresOn: row.expiresOn === "" ? null : row.expiresOn }));
}

// What one person holds, in the staff form
export function StaffCertificatesField({ rows, todayIso, disabled, onRows }: { rows: CertificateRow[]; todayIso: string; disabled: boolean; onRows: (next: CertificateRow[]) => void }) {
  const made = useRef(0);
  const list = useRef<HTMLUListElement>(null);
  const change = (key: string, part: Partial<CertificateRow>) => onRows(rows.map((row) => (row.key === key ? { ...row, ...part } : row)));

  function add() {
    made.current += 1;
    onRows([...rows, { key: `new-${made.current}`, name: "", expiresOn: "" }]);
    // Once the new box is on the page
    requestAnimationFrame(() => list.current?.querySelector<HTMLInputElement>("li:last-child input")?.focus());
  }

  return (
    <fieldset className="areaFields" disabled={disabled}>
      <legend className="fieldLabel">Certificates (optional)</legend>
      <p className="fieldHint">Such as an RSA or first aid. The Dashboard tells you {CERTIFICATE_WARN_DAYS} days before one runs out.</p>
      <datalist id="certificateIdeas">
        {CERTIFICATE_IDEAS.map((idea) => (
          <option key={idea} value={idea} />
        ))}
      </datalist>
      {rows.length > 0 && (
        <ul ref={list} className="certificateRows">
          {rows.map((row, index) => {
            const state = certificateState({ name: row.name, expiresOn: /^\d{4}-\d{2}-\d{2}$/.test(row.expiresOn) ? row.expiresOn : null }, todayIso);
            return (
              <li key={row.key}>
                <div className="certificateName">
                  <label className="fieldLabel" htmlFor={`certificateName${index}`}>
                    Certificate
                  </label>
                  <input
                    id={`certificateName${index}`}
                    className="textField"
                    list="certificateIdeas"
                    value={row.name}
                    maxLength={CERTIFICATE_NAME_CEILING}
                    autoComplete="off"
                    onChange={(event) => change(row.key, { name: event.target.value })}
                  />
                </div>
                <div className="certificateDate">
                  <label className="fieldLabel" htmlFor={`certificateDate${index}`}>
                    Last day it's valid
                  </label>
                  <input
                    id={`certificateDate${index}`}
                    className="textField"
                    type="date"
                    min="2000-01-01"
                    max="2099-12-31"
                    value={row.expiresOn}
                    onChange={(event) => change(row.key, { expiresOn: event.target.value })}
                  />
                </div>
                <button type="button" className="linkButton" aria-label={`Remove ${row.name.trim() || `certificate ${index + 1}`}`} onClick={() => onRows(rows.filter((other) => other.key !== row.key))}>
                  Remove
                </button>
                {state === "ranOut" && <p className="certificateNote">This one has run out</p>}
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > 0 && <p className="fieldHint">Leave the day empty for one that never runs out.</p>}
      {rows.length < CERTIFICATE_CEILING && (
        <button type="button" className="secondaryButton" onClick={add}>
          {rows.length === 0 ? "Add a certificate" : "Add another"}
        </button>
      )}
    </fieldset>
  );
}

// The same list on the person's page
export function CertificateLines({ certificates }: { certificates: readonly Certificate[] }) {
  const today = localToday();
  return (
    <>
      {certificates.map((one) => {
        const state = certificateState(one, today);
        return (
          <span key={one.name} className={`certificateLine${state === "fine" ? "" : ` certificateLine-${state}`}`}>
            {one.name}
            {one.expiresOn && `, ${state === "ranOut" ? "ran out" : "valid to"} ${formatDay(one.expiresOn, { day: "numeric", month: "short", year: "numeric" })}`}
          </span>
        );
      })}
    </>
  );
}

import type { ReactNode } from "react";
import "./tap-list.css";

// The phone pattern shared by Staff, Stores and Shifts: a list of rows to tap, and the pieces of the page a row
// opens (a way back, then label and value lines).

export interface TapRow {
  key: string;
  // Before the name, such as an AM or PM chip
  lead?: ReactNode;
  title: string;
  summary: ReactNode;
  // Before the arrow, such as a status pill
  aside?: ReactNode;
  onOpen: () => void;
}

export function TapList({ rows }: { rows: TapRow[] }) {
  return (
    <ul className="tapRows">
      {rows.map((row) => (
        <li key={row.key}>
          <button type="button" className="tapRow" onClick={row.onOpen}>
            {row.lead}
            <span className="tapRowText">
              <span className="tapRowTitle">{row.title}</span>
              <span className="tapRowSummary">{row.summary}</span>
            </span>
            {row.aside}
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
              <polyline points="9 6 15 12 9 18" />
            </svg>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function BackLink({ words, onBack }: { words: string; onBack: () => void }) {
  return (
    <button type="button" className="linkButton backLink" onClick={onBack}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
        <polyline points="15 6 9 12 15 18" />
      </svg>
      {words}
    </button>
  );
}

export function DetailLine({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="detailLine">
      <span className="detailLineLabel">{label}</span>
      <div className="detailLineValue">{children}</div>
    </div>
  );
}

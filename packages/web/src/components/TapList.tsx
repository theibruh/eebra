import { useEffect, useRef, type ReactNode } from "react";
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
          <button type="button" className="tapRow" data-open={row.key} onClick={row.onOpen}>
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

// The name at the top of an opened row's page. The list it came from is gone, so the keyboard and a screen reader
// start here
export function OpenedHeading({ className, children }: { className: string; children: ReactNode }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), []);
  return (
    <h2 ref={headingRef} tabIndex={-1} className={`openedHeading ${className}`}>
      {children}
    </h2>
  );
}

// Going back to the list, by the link or the browser's back button: onLeave closes whatever was open on that page,
// then the keyboard carries on from the row that was open (marked with data-open)
export function useBackToRow(openId: string | null, onLeave: (leftId: string) => void) {
  const lastId = useRef<string | null>(null);
  useEffect(() => {
    const left = lastId.current;
    lastId.current = openId;
    if (!left || openId) return;
    onLeave(left);
    // After the next paint, since an open form was hiding the list. The Staff page has a table and a phone list,
    // so take the one on show
    requestAnimationFrame(() => {
      const rows = [...document.querySelectorAll<HTMLElement>(`[data-open="${left}"]`)];
      rows.find((row) => row.offsetParent !== null)?.focus({ preventScroll: true });
    });
  }, [openId]);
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

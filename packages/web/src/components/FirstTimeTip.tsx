import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

// How long a reminder stays when nobody touches it
const REMINDER_MS = 4_000;

interface FirstTimeTipProps {
  children: ReactNode;
  // Seen before: a small reminder in the corner that goes away by itself
  again: boolean;
  onDismiss: () => void;
}

// The teal one line tip with "Got it". Never blocks the page; the page decides which single tip shows.
export function FirstTimeTip({ children, again, onDismiss }: FirstTimeTipProps) {
  if (again) return <TipReminder onDone={onDismiss}>{children}</TipReminder>;
  return (
    <div className="firstTip" role="note">
      <p>{children}</p>
      <button type="button" className="firstTipDismiss" onClick={onDismiss}>
        Got it
      </button>
    </div>
  );
}

// Resting the mouse on it, tapping it or tabbing into it keeps it open until it is closed or left alone again
function TipReminder({ children, onDone }: { children: ReactNode; onDone: () => void }) {
  const [held, setHeld] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(() => done.current(), REMINDER_MS);
    return () => window.clearTimeout(timer);
  }, [held]);
  return createPortal(
    <div
      className="tipReminder"
      role="status"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={(event) => {
        // A finger lifting also "leaves": a tap means keep it, so only a mouse lets go
        if (event.pointerType === "mouse") setHeld(false);
      }}
      onFocus={() => setHeld(true)}
    >
      <p>{children}</p>
      <button type="button" className="tipReminderClose" aria-label="Close tip" onClick={() => done.current()}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M3 3l10 10M13 3L3 13" />
        </svg>
      </button>
    </div>,
    document.body,
  );
}

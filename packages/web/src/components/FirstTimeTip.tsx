import type { ReactNode } from "react";

interface FirstTimeTipProps {
  children: ReactNode;
  onDismiss: () => void;
}

// The teal one line tip with "Got it". Never blocks the page; the page decides which single tip shows.
export function FirstTimeTip({ children, onDismiss }: FirstTimeTipProps) {
  return (
    <div className="firstTip" role="note">
      <p>{children}</p>
      <button type="button" className="firstTipDismiss" onClick={onDismiss}>
        Got it
      </button>
    </div>
  );
}

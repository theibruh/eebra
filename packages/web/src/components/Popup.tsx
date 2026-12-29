import { useEffect, useRef, type ReactNode } from "react";

// A pop-up over the page. Its styles are the "firstVisit" ones in legal.css, after the first pop-ups that used it.
// small is for a short question.
export function Popup({ title, intro, small = false, onEscape, children }: { title: string; intro?: string; small?: boolean; onEscape?: () => void; children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null);
  const openedAt = useRef(0);
  useEffect(() => {
    openedAt.current = Date.now();
    const dialog = box.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={box}
      className={small ? "firstVisit firstVisitSmall" : "firstVisit"}
      aria-labelledby="firstVisitTitle"
      // The second half of a double click on what opened this must not press whatever is now under the mouse
      onClickCapture={(event) => {
        if (event.detail > 1 && Date.now() - openedAt.current < 600) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        onEscape?.();
      }}
      // Chrome closes a dialog on a second Escape whatever it is told, so it is simply opened again
      onClose={(event) => {
        if (event.currentTarget.isConnected && !event.currentTarget.open) event.currentTarget.showModal();
      }}
    >
      <div className="firstVisitHead">
        <h2 id="firstVisitTitle">{title}</h2>
        {intro && <p>{intro}</p>}
      </div>
      {children}
    </dialog>
  );
}

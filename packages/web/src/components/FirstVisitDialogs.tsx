import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { dollars, STORE_PRICE_CENTS, TRIAL_MONTHS } from "@eebra/core/billing";
import { readLegal, type LegalDocument } from "@eebra/core/legal/reading";
import { agreeToTerms, markNoticeSeen } from "../api-client";
import { useSession } from "../session-keeper";
import { LegalWords } from "./LegalWords";

// The two pop-ups of a first visit. An owner reads the terms to the end, ticks and agrees. Staff and managers are only
// told what Eebra keeps about them, since nobody can freely say no to their boss.

function wordsOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong. Try again";
}

// The words are only fetched by the few people who still need to see them
function useWords(load: () => Promise<string>): { legal: LegalDocument | null; failed: boolean; retry: () => void } {
  const [legal, setLegal] = useState<LegalDocument | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const loader = useRef(load);
  useEffect(() => {
    let abandoned = false;
    setFailed(false);
    loader
      .current()
      .then((source) => {
        if (!abandoned) setLegal(readLegal(source));
      })
      .catch(() => {
        if (!abandoned) setFailed(true);
      });
    return () => {
      abandoned = true;
    };
  }, [attempt]);
  return { legal, failed, retry: () => setAttempt((count) => count + 1) };
}

export function Popup({ title, intro, onEscape, children }: { title: string; intro?: string; onEscape?: () => void; children: ReactNode }) {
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
      className="firstVisit"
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

function LoadingOrRetry({ failed, retry }: { failed: boolean; retry: () => void }) {
  if (!failed) return <p>Loading the words</p>;
  return (
    <div role="alert">
      <p>The words didn't load. Check your connection.</p>
      <button type="button" className="secondaryButton" onClick={retry}>
        Try again
      </button>
    </div>
  );
}

const MAIN_POINTS = [
  `The first ${TRIAL_MONTHS} months are free. After that it's ${dollars(STORE_PRICE_CENTS.monthly)} a month per store, or ${dollars(STORE_PRICE_CENTS.yearly)} a year, and only if you choose a plan.`,
  "Wages are estimates, worked out from Australian award rates and rules. Check them before you pay anyone.",
  "Fair Work law says employers must keep time and wage records for 7 years. Eebra keeps them while your account is open.",
  "Tell your staff you use Eebra, and only add details you're allowed to.",
];

export function TermsDialog({ version, onDone }: { version: string; onDone: () => void }) {
  const { leave } = useSession();
  const { legal, failed, retry } = useWords(() => import("@eebra/core/legal/terms").then((file) => file.TERMS));
  const scroller = useRef<HTMLDivElement>(null);
  const [readToEnd, setReadToEnd] = useState(false);
  const [ticked, setTicked] = useState(false);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");

  function look() {
    const box = scroller.current;
    if (box && legal && box.scrollTop + box.clientHeight >= box.scrollHeight - 8) setReadToEnd(true);
  }
  // On a very tall screen, or once turned sideways, it may all fit with nothing to scroll
  useEffect(() => {
    look();
    window.addEventListener("resize", look);
    return () => window.removeEventListener("resize", look);
  });

  async function run(action: () => Promise<void>) {
    setWorking(true);
    setProblem("");
    try {
      await action();
    } catch (caught) {
      setProblem(wordsOf(caught));
      setWorking(false);
    }
  }

  return (
    <Popup title="Before you start" intro="The main points, then the full terms.">
      <div className="firstVisitBox" ref={scroller} onScroll={look} tabIndex={0} role="region" aria-label="Terms of use">
        <p>
          <strong>The main points</strong>
        </p>
        <ul className="firstVisitPoints">
          {MAIN_POINTS.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
        <p>
          <strong>The full terms</strong>
        </p>
        {legal ? <LegalWords blocks={legal.blocks} inPopup /> : <LoadingOrRetry failed={failed} retry={retry} />}
      </div>
      <div className="firstVisitFoot">
        {!readToEnd && <p className="firstVisitHint">Scroll to the end to continue</p>}
        <label className="firstVisitTick">
          <input type="checkbox" checked={ticked} disabled={!readToEnd || working} onChange={(event) => setTicked(event.target.checked)} />
          <span>I agree to the terms for my business, and I can agree for it</span>
        </label>
        <p className="firstVisitHint">
          The{" "}
          <a href="/privacy" target="_blank" rel="noopener">
            privacy policy
          </a>{" "}
          explains how we look after details. Don't agree? You can still <Link to="/records">download your records</Link> or <Link to="/settings#close-account">close your account</Link>.
        </p>
        {problem && (
          <p className="bannerProblem" role="alert">
            {problem}
          </p>
        )}
        <div className="settingsButtons">
          <button type="button" className="primaryButton" disabled={!ticked || working} onClick={() => void run(() => agreeToTerms(version).then(onDone))}>
            Agree and continue
          </button>
          <button type="button" className="secondaryButton" disabled={working} onClick={() => void run(() => leave())}>
            Not now, sign out
          </button>
        </div>
      </div>
    </Popup>
  );
}

export function NoticeDialog({ version, onDone }: { version: string; onDone: () => void }) {
  const { legal, failed, retry } = useWords(() => import("@eebra/core/legal/staff-notice").then((file) => file.STAFF_NOTICE));
  // Closing before the words arrive would save nothing, and the pop-up would come back over whatever they do next
  const loading = !legal && !failed;
  // Closes at once: they have read it. If saving fails it simply shows again on another visit.
  function done() {
    if (loading) return;
    if (legal) markNoticeSeen(version).catch(() => undefined);
    onDone();
  }
  return (
    <Popup title="What Eebra keeps about you" onEscape={done}>
      <div className="firstVisitBox firstVisitPlain" tabIndex={0} role="region" aria-label="Privacy notice">
        {legal ? <LegalWords blocks={legal.blocks} inPopup /> : <LoadingOrRetry failed={failed} retry={retry} />}
      </div>
      <div className="firstVisitFoot">
        <div className="settingsButtons">
          <button type="button" className="primaryButton" disabled={loading} onClick={done}>
            OK, got it
          </button>
          <a className="secondaryButton" href="/privacy" target="_blank" rel="noopener">
            Read the full policy
          </a>
        </div>
      </div>
    </Popup>
  );
}

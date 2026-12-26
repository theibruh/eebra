import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { DayCover } from "@eebra/core/cover-check";
import type { OptimiserChange, OptimiserInput, OptimiserResult } from "@eebra/core/optimiser";
import { formatClockTime } from "@eebra/core/shift-math";
import type { ShiftTemplateView } from "../api-client";
import type { OptimiserReply } from "../optimiser-worker";

// "Suggest cheapest roster" on the Roster page (Ticket 9, option A of the mockup): runs the optimiser in a
// web worker, shows the changes with the cost before and after and any gaps it couldn't fill, and saves
// them only when Apply is pressed. Nothing is saved before that.

interface RosterSuggestProps {
  storeId: string;
  // Changes whenever the week's shifts change, so a suggestion made on an older roster is never applied
  shiftsSignature: string;
  buildInput: (rearrange: boolean) => OptimiserInput;
  published: boolean;
  // Why it can't run at all (no award, no opening hours), with a link to fix it, or null
  blocked: { text: string; linkTo: string | null; linkText: string } | null;
  staffNames: ReadonlyMap<string, string>;
  templates: readonly ShiftTemplateView[];
  describeCover: (cover: DayCover) => string;
  // Something else is saving on the page (Fill), so wait
  busy: boolean;
  // Saves the changes; the answer is the line to show afterwards
  onApply: (changes: OptimiserChange[], signature: string, progress: (done: number, total: number) => void) => Promise<string>;
}

type Phase =
  | { kind: "idle" }
  | { kind: "working" }
  | { kind: "preview"; result: OptimiserResult; signature: string; rearrange: boolean }
  | { kind: "applying"; done: number; total: number };

const DAY = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const MONEY = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });

function dayWords(date: string): string {
  return DAY.format(new Date(`${date}T00:00:00Z`));
}

function money(cents: number): string {
  return MONEY.format(cents / 100);
}

function signedMoney(cents: number): string {
  if (cents === 0) return "no change";
  return cents > 0 ? `${money(cents)} more` : `${money(-cents)} less`;
}

const WHY_WORDS: Record<OptimiserChange["why"], string> = {
  cover: "Fills a cover gap",
  standing: "Their agreed part time shift",
  notNeeded: "Not needed for cover",
  cheaper: "Cheaper, and covers as well",
};

const STATUS_WORDS: Partial<Record<OptimiserResult["status"], string>> = {
  locked: "This week is locked, so nothing can change.",
  noAward: "This store has no award and state yet, so Eebra can't price a roster.",
  noOpeningHours: "This store has no opening hours yet, so Eebra can't tell what cover it needs.",
  noStaff: "Add staff first.",
  noTemplates: "Add shifts first.",
  noDaysLeft: "Every day this week has started or passed, so there is nothing left to suggest.",
};

// Runs the optimiser in a worker; falls back to running it on the page if workers aren't available
function runOptimiser(input: OptimiserInput, workerRef: { current: Worker | null }): Promise<OptimiserReply> {
  return new Promise((resolve) => {
    // On the page itself, for a browser that can't start the worker. The pause lets "Working it out" show first.
    const runHere = () => {
      window.setTimeout(() => {
        import("@eebra/core/optimiser")
          .then(({ optimiseRoster }) => resolve({ ok: true, result: optimiseRoster(input) }))
          .catch((caught: unknown) =>
            resolve({ ok: false, message: caught instanceof Error ? caught.message : "The suggestion failed. Reload the page and try again." }),
          );
      }, 30);
    };
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL("../optimiser-worker.ts", import.meta.url), { type: "module" });
    } catch {
      worker = null;
    }
    if (!worker) {
      runHere();
      return;
    }
    workerRef.current = worker;
    let settled = false;
    const finish = (next: () => void) => {
      if (settled) return;
      settled = true;
      worker?.terminate();
      if (workerRef.current === worker) workerRef.current = null;
      next();
    };
    worker.addEventListener("message", (event: MessageEvent<OptimiserReply>) => finish(() => resolve(event.data)));
    // A worker that fails to load (an older browser) or can't read the week: work it out on the page instead
    worker.addEventListener("error", () => finish(runHere));
    worker.addEventListener("messageerror", () => finish(runHere));
    worker.postMessage(input);
  });
}

export function RosterSuggest(props: RosterSuggestProps) {
  const { storeId, shiftsSignature, buildInput, published, blocked, staffNames, templates, describeCover, busy, onApply } = props;
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [message, setMessage] = useState("");
  const [rearrange, setRearrange] = useState(false);
  const [whyOpen, setWhyOpen] = useState(false);
  const workerRef = useRef<Worker | null>(null);
  // A run that finishes after the page moved on is ignored
  const runCount = useRef(0);

  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(
    () => () => {
      runCount.current += 1;
      workerRef.current?.terminate();
    },
    [],
  );

  // The card replaces the button, so move focus to its heading for keyboard and screen reader users
  const previewShown = phase.kind === "preview";
  useEffect(() => {
    if (previewShown) titleRef.current?.focus({ preventScroll: true });
  }, [previewShown]);

  async function suggest(withRearrange: boolean) {
    const runId = ++runCount.current;
    workerRef.current?.terminate();
    const signature = shiftsSignature;
    setMessage("");
    setPhase({ kind: "working" });
    const reply = await runOptimiser(buildInput(withRearrange), workerRef);
    if (runId !== runCount.current) return;
    if (!reply.ok) {
      setPhase({ kind: "idle" });
      setMessage(reply.message);
      return;
    }
    setPhase({ kind: "preview", result: reply.result, signature, rearrange: withRearrange });
  }

  async function apply(changes: OptimiserChange[], signature: string) {
    runCount.current += 1;
    setPhase({ kind: "applying", done: 0, total: changes.length });
    const text = await onApply(changes, signature, (done, total) => setPhase({ kind: "applying", done, total }));
    setPhase({ kind: "idle" });
    setMessage(text);
  }

  const templateById = new Map(templates.map((template) => [template.templateId, template]));
  const shiftWords = (templateId: string | null) => {
    const template = templateId ? templateById.get(templateId) : undefined;
    return template ? `${template.name} ${formatClockTime(template.startTime)} to ${formatClockTime(template.endTime)}` : "a shift";
  };
  const nameOf = (staffId: string) => staffNames.get(staffId) ?? "Someone";
  // The shift in the draft, with the times it was saved with (its template may have changed since)
  const previousWords = (change: OptimiserChange) => {
    const template = change.previousTemplateId ? templateById.get(change.previousTemplateId) : undefined;
    const times = change.previousTimes;
    if (!times) return shiftWords(change.previousTemplateId);
    return `${template?.name ?? "their shift"} ${formatClockTime(times.startTime)} to ${formatClockTime(times.endTime)}`;
  };
  const changeWords = (change: OptimiserChange) => {
    const name = nameOf(change.staffId);
    if (change.kind === "add") return `Add ${name}, ${shiftWords(change.templateId)}`;
    if (change.kind === "remove") return `Take ${name} off ${previousWords(change)}`;
    return `Change ${name} from ${previousWords(change)} to ${shiftWords(change.templateId)}`;
  };

  if (blocked) {
    return (
      <>
        <button type="button" className="secondaryButton" aria-expanded={whyOpen} onClick={() => setWhyOpen((open) => !open)}>
          Suggest cheapest roster
        </button>
        {whyOpen && (
          <div className="weekPanel">
            <p>
              {blocked.text}
              {blocked.linkTo && (
                <>
                  {" "}
                  <Link to={blocked.linkTo}>{blocked.linkText}</Link>
                </>
              )}
            </p>
          </div>
        )}
      </>
    );
  }

  if (phase.kind !== "preview") {
    return (
      <>
        <button type="button" className="secondaryButton" disabled={busy || phase.kind !== "idle"} onClick={() => void suggest(rearrange)}>
          {phase.kind === "working" ? "Working it out" : phase.kind === "applying" ? "Saving" : "Suggest cheapest roster"}
        </button>
        <p className={message || phase.kind === "applying" ? "weekPanel" : "visuallyHidden"} role="status">
          {phase.kind === "applying"
            ? `Saving ${Math.min(phase.done + 1, phase.total)} of ${phase.total} changes`
            : phase.kind === "working"
              ? "Working out the cheapest roster"
              : message}
        </p>
      </>
    );
  }

  const { result, signature } = phase;
  const stale = signature !== shiftsSignature;
  const statusWords = STATUS_WORDS[result.status];
  const difference = result.after.weekCents - result.before.weekCents;
  const superDifference = result.after.superCents - result.before.superCents;
  const notCostedNames = result.notCostable.map(nameOf);

  return (
    <section className="rosterSuggestCard" aria-labelledby="rosterSuggestTitle">
      <h2 id="rosterSuggestTitle" className="rosterSuggestTitle" tabIndex={-1} ref={titleRef}>
        Suggested changes
      </h2>
      {statusWords ? (
        <p>{statusWords}</p>
      ) : (
        <>
          <p>The cheapest people who are free, for this week's cover gaps. Nothing is saved until you press Apply.</p>
          <dl className="rosterSuggestMoney">
            <div>
              <dt>Now</dt>
              <dd>{money(result.before.weekCents)}</dd>
            </div>
            <div>
              <dt>With changes</dt>
              <dd>{money(result.after.weekCents)}</dd>
            </div>
            <div>
              <dt>Difference</dt>
              <dd className={difference < 0 ? "rosterSuggestSaving" : undefined}>
                {signedMoney(difference)}
                <span className="rosterSuggestSuper">Super {signedMoney(superDifference)}</span>
              </dd>
            </div>
          </dl>

          <label className="rosterSuggestOption">
            <input
              type="checkbox"
              checked={phase.rearrange}
              onChange={(event) => {
                setRearrange(event.target.checked);
                void suggest(event.target.checked);
              }}
            />
            <span>
              Also rearrange shifts already on the roster
              <small>
                Off: only empty boxes are filled. On: it may also take off or swap draft shifts when that is cheaper and cover
                stays the same. Today, past days, sick calls, cover shifts, ticked shifts and part timers' agreed shifts
                never change.
              </small>
            </span>
          </label>

          {result.changes.length === 0 ? (
            <p className="rosterSuggestNone">
              {result.gapsBefore.length === 0
                ? "Nothing to change. Every open hour from tomorrow has enough staff, and nothing cheaper was found."
                : "Nothing could be added. Nobody is free to cover the gaps below."}
            </p>
          ) : (
            <ul className="rosterSuggestList">
              {result.changes.map((change) => (
                <li key={`${change.date}|${change.staffId}`}>
                  <span className="rosterSuggestDay">{dayWords(change.date)}</span>
                  <span className="rosterSuggestWhat">
                    {changeWords(change)}
                    <small>{WHY_WORDS[change.why]}</small>
                  </span>
                </li>
              ))}
            </ul>
          )}

          {result.gapsLeft.length > 0 && (
            <div className="rosterSuggestGaps" role="status">
              <p className="rosterSuggestGapsTitle">
                {result.gapsLeft.length === 1 ? "1 day still needs cover" : `${result.gapsLeft.length} days still need cover`}
              </p>
              <ul>
                {result.gapsLeft.map((day) => (
                  <li key={day.date}>
                    <strong>{dayWords(day.date)}</strong> {describeCover(day.cover)}
                  </li>
                ))}
              </ul>
              <p>
                Nobody else is free then: they're on time off, outside their availability, at their max hours, on their
                day off, or another shift would break a roster rule.
              </p>
            </div>
          )}

          {notCostedNames.length > 0 && (
            <p className="rosterSuggestNote">
              Not used, because Eebra can't price their shifts: {notCostedNames.join(", ")}. <Link to={`/staff?store=${encodeURIComponent(storeId)}`}>Open staff</Link>
            </p>
          )}
          {result.stoppedEarly && (
            <p className="rosterSuggestNote">
              This store is big, so Eebra stopped looking after a while. This is the cheapest it found, not
              necessarily the cheapest there is.
            </p>
          )}
        </>
      )}

      {stale && (
        <p className="bannerProblem" role="alert">
          The roster changed since this suggestion. Suggest again to see changes for the roster as it is now.
        </p>
      )}

      <div className="rosterSuggestButtons">
        {stale ? (
          <button type="button" className="primaryButton" disabled={busy} onClick={() => void suggest(phase.rearrange)}>
            Suggest again
          </button>
        ) : (
          result.changes.length > 0 && (
            <button type="button" className="primaryButton" disabled={busy} onClick={() => void apply(result.changes, signature)}>
              {result.changes.length === 1 ? "Apply 1 change" : `Apply ${result.changes.length} changes`}
            </button>
          )
        )}
        <button type="button" className="secondaryButton" onClick={() => setPhase({ kind: "idle" })}>
          {result.changes.length > 0 && !stale ? "Discard" : "Close"}
        </button>
      </div>
      {result.changes.length > 0 && !stale && (
        <p className="rosterSuggestNote">
          Apply saves the changes one at a time, just like picking them yourself.
          {published ? " This week is published, so staff see them once you press Publish changes." : ""}
        </p>
      )}
    </section>
  );
}

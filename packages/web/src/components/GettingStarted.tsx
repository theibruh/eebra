import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import type { AttentionStoreInput } from "@eebra/core/attention";
import { gettingStartedSteps, type GettingStartedStep, type GettingStartedStepId } from "@eebra/core/first-time-help";
import { markTipSeen } from "../api-client";
import "../pages/stores-page.css";
import "../pages/dashboard-page.css";

// The owner's Get started checklist on the Dashboard (option A of the Ticket 10C mockups): a card like the
// Needs attention cards, a step per row that ticks itself off from the store data, a link to the right page,
// and "Hide this list". Finishing it, or hiding it, is remembered on the owner's login.

const STEP_WORDS: Record<GettingStartedStepId, { title: string; hint: string; go: string }> = {
  addStore: { title: "Add your first store", hint: "Its name, address and the day the roster week starts", go: "Stores" },
  award: { title: "Pick the award and state", hint: "Eebra works out wage costs from it", go: "Stores" },
  openingHours: { title: "Set opening hours", hint: "So the roster can warn you about times with nobody on", go: "Stores" },
  shifts: { title: "Make your shifts", hint: "Such as Open and Close, to pick on the roster", go: "Shifts" },
  staff: { title: "Add your staff", hint: "Name, date of birth and whether they're casual, part time or full time", go: "Staff" },
  standingShifts: { title: "Set standing shifts (optional)", hint: "Each person's usual week, so you can fill a roster from it", go: "Staff" },
  publish: { title: "Publish your first roster", hint: "Staff see their shifts once it's published", go: "Roster" },
};

function linkFor(step: GettingStartedStep): string {
  const store = step.storeId ? `?store=${encodeURIComponent(step.storeId)}` : "";
  switch (step.id) {
    case "addStore":
      return step.done ? "/stores" : "/stores?add=1";
    case "award":
    case "openingHours":
      return `/stores${store}`;
    case "shifts":
      return `/shifts${store}`;
    case "staff":
      return `/staff${store}`;
    case "standingShifts":
      return step.storeId ? `/staff${store}&tab=standing` : "/staff";
    case "publish":
      return `/roster${store}`;
  }
}

// What the checklist reads from the Dashboard's /attention answer
export function gettingStartedFrom(stores: readonly AttentionStoreInput[]) {
  return gettingStartedSteps(
    stores.map((store) => ({
      storeId: store.storeId,
      name: store.name,
      hasAward: store.hasAward === true,
      hasOpeningHours: store.openingHours !== null,
      staffCount: store.staff.length,
      hasStandingShifts: store.staff.some((member) => member.hasStandingShifts === true),
      hasShiftTemplates: store.setup?.hasShiftTemplates === true,
      hasPublished: store.setup?.hasPublished === true,
    })),
  );
}

interface GettingStartedCardProps {
  stores: readonly AttentionStoreInput[];
  onHide: () => void;
}

export function GettingStartedCard({ stores, onHide }: GettingStartedCardProps) {
  const progress = gettingStartedFrom(stores);
  // Once everything is done it is remembered, so the list stays gone even if a store is deleted later.
  // The all set line still shows for the rest of this visit.
  const savedDone = useRef(false);
  useEffect(() => {
    if (!progress.allDone || savedDone.current) return;
    savedDone.current = true;
    markTipSeen("gettingStarted").catch(() => {
      // Tried again on the next visit, since the list is still done then
      savedDone.current = false;
    });
  }, [progress.allDone]);

  if (progress.allDone) {
    return (
      <section className="attentionCard getStartedCard" aria-label="Get started">
        <p className="getStartedAllSet">You're all set up. From now on this page lists anything that needs fixing.</p>
      </section>
    );
  }

  const percent = Math.round((progress.doneCount / progress.requiredCount) * 100);
  return (
    <section className="attentionCard getStartedCard" aria-label="Get started">
      <div className="attentionCardHead">
        <h2>Get started</h2>
        <span className="attentionPill getStartedPill">
          {progress.doneCount} of {progress.requiredCount} done
        </span>
      </div>
      <div
        className="getStartedBar"
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={0}
        aria-valuemax={progress.requiredCount}
        aria-valuenow={progress.doneCount}
      >
        <span style={{ width: `${percent}%` }} />
      </div>
      <ol className="getStartedSteps">
        {progress.steps.map((step) => {
          const words = STEP_WORDS[step.id];
          const text = (
            <>
              <span className={`getStartedTick${step.done ? " getStartedTickDone" : ""}`} aria-hidden="true">
                {step.done ? "✓" : ""}
              </span>
              <span className="attentionText">
                {words.title}
                <span className="visuallyHidden">{step.done ? ", done" : ", to do"}</span>
                <small>{words.hint}</small>
              </span>
            </>
          );
          return (
            <li key={step.id} className={step.done ? "getStartedDone" : undefined}>
              {step.done ? (
                <div className="attentionRow">{text}</div>
              ) : (
                <Link className="attentionRow" to={linkFor(step)}>
                  {text}
                  <span className="attentionGo">
                    <span className="attentionGoWords">{words.go} </span>›
                  </span>
                </Link>
              )}
            </li>
          );
        })}
      </ol>
      <div className="getStartedFoot">
        <button type="button" className="getStartedHide" onClick={onHide}>
          Hide this list
        </button>
      </div>
    </section>
  );
}

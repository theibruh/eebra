import { useState } from "react";
import { Link } from "react-router-dom";
import { daysUntilDeleted } from "@eebra/core/account-closing";
import type { EndedWhy } from "@eebra/core/billing";
import { SUPPORT_EMAIL } from "@eebra/core/constants";
import { reopenAccount, type WhoAmIPayload } from "../api-client";
import { AppFrame } from "../components/AppFrame";
import { CopyrightLine } from "../components/CopyrightLine";
import { RecordsToKeep } from "../components/RecordsToKeep";
import { dateWords } from "../dates";
import { useSession } from "../session-keeper";

const ENDED_TITLES: Record<EndedWhy | "used", string> = {
  used: "Choose a plan to open your account",
  trial: "Your free trial has ended. You weren't charged",
  plan: "Your plan has ended",
  payment: "Your payment didn't go through",
};

// What the owner of a closed account sees in place of every page but Records, Reports and Help
export function ClosedAccountPage({ profile }: { profile: WhoAmIPayload }) {
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  // The trial or plan ran out, so a plan is what opens it again
  const ended = profile.billing?.ended ?? (profile.billing?.state === "trialUsed" ? "used" : null);
  const stopsOn = profile.billing?.plan?.stopping ? dateWords(profile.billing.plan.paidUntil) : null;
  const days = daysUntilDeleted(profile.closedAt!, Date.now());

  async function reopen() {
    setWorking(true);
    setProblem("");
    try {
      await reopenAccount();
      // Everything on screen and in memory was read while it was closed
      window.location.assign("/");
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : "Something went wrong. Try again");
      setWorking(false);
    }
  }

  return (
    <AppFrame activeLabel="Account" title="Your account is closed" subtitle={`Closed on ${dateWords(profile.closedAt!)}`} profile={profile}>
      <div className="settingsStack">
        {ended && (
          <section className="settingsCard">
            <h2 className="cardTitle">{ENDED_TITLES[ended]}</h2>
            <p>Rosters, clock ins and the tablet have stopped. Everything is still here, and choosing a plan opens Eebra again straight away.</p>
            <div className="settingsButtons closedAccountButtons">
              <Link className="primaryButton" to="/billing">
                Choose a plan
              </Link>
            </div>
          </section>
        )}
        <section className="settingsCard">
          <h2 className="cardTitle">{days === 0 ? "Your records are about to be deleted" : `Your records are deleted on ${dateWords(profile.deletesAt!)}`}</h2>
          <p>
            {days === 0 ? "Download them now if you still need them. " : `That's in ${days === 1 ? "1 day" : `${days} days`}. `}
            Nothing can be changed while the account is closed.
          </p>
          <div className="settingsButtons closedAccountButtons">
            <Link className={ended ? "secondaryButton" : "primaryButton"} to="/records">
              Download records
            </Link>
            <Link className="secondaryButton" to="/reports">
              Download wage reports
            </Link>
          </div>
          <h3 className="closedAccountKeep">What to keep for 7 years</h3>
          <RecordsToKeep />
        </section>
        {!ended && <section className="settingsCard">
          <h2 className="cardTitle">Changed your mind?</h2>
          <p>Everything comes back as it was, for you and your team. You will need to turn kiosk mode on again on each tablet, and connect Xero again if you used it.</p>
          {stopsOn && (
            <p>
              Your plan stays stopped, so Eebra works until {stopsOn} and then closes again. To carry on after that, open your account, then press Keep my plan on the Billing page.
            </p>
          )}
          {problem && (
            <p className="bannerProblem" role="alert">
              {problem}
            </p>
          )}
          <div className="settingsButtons closedAccountButtons">
            <button type="button" className="secondaryButton" disabled={working} onClick={() => void reopen()}>
              {working ? "Opening" : "Open my account again"}
            </button>
          </div>
        </section>}
      </div>
    </AppFrame>
  );
}

// Everyone else in the business, and the owner once the delete has begun. The words come from the API.
export function ClosedForStaff({ words }: { words: string }) {
  const { leave } = useSession();
  const [working, setWorking] = useState(false);
  return (
    <main className="pageStopped">
      <section className="readCard">
        <h1 className="cardTitle">This account is closed</h1>
        <p>{words}</p>
        <p>
          For anything about your own details, email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
        </p>
        <button
          type="button"
          className="primaryButton"
          disabled={working}
          onClick={() => {
            setWorking(true);
            leave().catch(() => setWorking(false));
          }}
        >
          {working ? "Signing out" : "Sign out"}
        </button>
      </section>
      <CopyrightLine />
    </main>
  );
}

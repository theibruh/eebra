import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { CLOSED_ACCOUNT_DAYS, emailMatches } from "@eebra/core/account-closing";
import { closeAccount, type WhoAmIPayload } from "../api-client";
import { dateWords } from "../dates";
import { Popup } from "./FirstVisitDialogs";
import { RecordsToKeep } from "./RecordsToKeep";

// The owner's Eebra account as a whole, in Settings: the free trial, and closing the account. Closing is
// a pop-up in two steps, the 7 year records and then a tick and their email typed out. It can be undone for 90 days.
export function AccountCard({ profile }: { profile: WhoAmIPayload }) {
  const navigate = useNavigate();
  const { hash } = useLocation();
  const card = useRef<HTMLElement>(null);
  // The terms pop-up links straight to closing, which is at the bottom of Settings
  useEffect(() => {
    if (hash === "#close-account") card.current?.scrollIntoView({ block: "center" });
  }, [hash]);
  const [step, setStep] = useState<"shut" | "records" | "confirm">("shut");
  const [ticked, setTicked] = useState(false);
  const [email, setEmail] = useState("");
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  const plan = profile.billing?.plan ?? null;
  const trialOver = profile.trialEndsAt ? Date.parse(profile.trialEndsAt) <= Date.now() : false;

  function show(next: typeof step) {
    setStep(next);
    setTicked(false);
    setEmail("");
    setProblem("");
  }

  async function handleClose(event: FormEvent) {
    event.preventDefault();
    if (!emailMatches(email, profile.email)) {
      setProblem(`Type the email you sign in with: ${profile.email}`);
      return;
    }
    setWorking(true);
    setProblem("");
    try {
      await closeAccount(email);
      navigate("/");
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : "Something went wrong. Try again");
      setWorking(false);
    }
  }

  return (
    <section className="settingsCard" id="close-account" ref={card}>
      <h2 className="cardTitle">Your Eebra account</h2>
      <p>For your whole business, with every store in it.</p>
      {profile.billing && (
        <div className="settingsRow">
          <div className="settingsRowWords">
            <span>Trial, plan and card</span>
            <small>See what you pay, change your card or stop your plan</small>
          </div>
          <Link className="secondaryButton" to="/billing">
            Open Billing
          </Link>
        </div>
      )}
      {!profile.billing && profile.trialEndsAt && (
        <div className="settingsRow">
          <div className="settingsRowWords">
            <span>{trialOver ? `Your free trial ended on ${dateWords(profile.trialEndsAt)}` : `Free trial until ${dateWords(profile.trialEndsAt)}`}</span>
            <small>You won't be charged unless you choose a plan</small>
          </div>
        </div>
      )}
      <div className="settingsRow">
        <div className="settingsRowWords">
          <span>Close account</span>
          <small>Stops Eebra for everyone. You can open it again for {CLOSED_ACCOUNT_DAYS} days, then everything is deleted</small>
        </div>
        <button type="button" className="dangerButton" onClick={() => show("records")}>
          Close account
        </button>
      </div>
      {step === "records" && (
        <Popup key="records" title="Do you have your 7 year records?" intro="Before you close your account, make sure you have a copy." onEscape={() => show("shut")}>
          <div className="firstVisitBox firstVisitPlain">
            <RecordsToKeep />
          </div>
          <div className="firstVisitFoot closeAccountFoot">
            <Link className="primaryButton" to="/records">
              Download my records
            </Link>
            <button type="button" className="secondaryButton" onClick={() => show("confirm")}>
              I have them, continue
            </button>
            <button type="button" className="secondaryButton" onClick={() => show("shut")}>
              Keep my account open
            </button>
          </div>
        </Popup>
      )}
      {step === "confirm" && (
        <Popup key="confirm" title="Close your account?" onEscape={() => !working && show("shut")}>
          <form className="closeAccountForm" onSubmit={(event) => void handleClose(event)} noValidate>
            <div className="firstVisitBox firstVisitPlain">
              <ul>
                <li>Straight away, managers and staff can't use Eebra, and the clock in tablets stop. Anyone clocked in now can't clock out.</li>
                {plan && (
                  <li>
                    {profile.billing?.state === "chosen"
                      ? "The plan you chose won't start, and your card isn't charged."
                      : "Your plan stops and no more payments are taken. Time you've already paid for isn't refunded, but it's yours to use if you open the account again before it runs out."}
                  </li>
                )}
                <li>For {CLOSED_ACCOUNT_DAYS} days, you can still sign in, download your records, or open the account again.</li>
                <li>After {CLOSED_ACCOUNT_DAYS} days, every store, roster, clock time and sign in is deleted for good.</li>
              </ul>
              <label className="firstVisitTick">
                <input type="checkbox" checked={ticked} disabled={working} onChange={(event) => setTicked(event.target.checked)} />
                <span>I know my records are deleted after {CLOSED_ACCOUNT_DAYS} days, and that I need my own copy</span>
              </label>
              <label className="fieldLabel" htmlFor="closeAccountEmail">
                Type {profile.email} to confirm
              </label>
              <input
                id="closeAccountEmail"
                className="textField"
                type="email"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                value={email}
                disabled={working}
                onChange={(event) => setEmail(event.target.value)}
              />
              {problem && (
                <p className="bannerProblem" role="alert">
                  {problem}
                </p>
              )}
            </div>
            <div className="firstVisitFoot closeAccountFoot">
              <button type="submit" className="dangerButtonFilled" disabled={working || !ticked || email.trim() === ""}>
                {working ? "Closing" : "Close my account"}
              </button>
              <button type="button" className="secondaryButton" disabled={working} onClick={() => show("records")}>
                Back
              </button>
              <button type="button" className="secondaryButton" disabled={working} onClick={() => show("shut")}>
                Keep my account open
              </button>
            </div>
          </form>
        </Popup>
      )}
    </section>
  );
}

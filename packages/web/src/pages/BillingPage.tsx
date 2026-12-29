import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { CLOSED_ACCOUNT_DAYS } from "@eebra/core/account-closing";
import {
  abnWords,
  cardExpired,
  cardExpiry,
  cardWords,
  dollars,
  inGoodStanding,
  periodWord,
  planCents,
  PLAN_KINDS,
  PRICE_WORDS,
  pricePhrase,
  priceWorking,
  readAbn,
  storesToPayFor,
  TRIAL_MONTHS,
  YEARLY_SAVING_CENTS,
  type BillingView,
  type PlanKind,
} from "@eebra/core/billing";
import { SUPPORT_EMAIL } from "@eebra/core/constants";
import { cardPageFor, choosePlan, fetchBilling, fetchWhoAmI, finishCard, keepPlan, ownerPageFor, payNow, refreshBilling, stopPlan, type WhoAmIPayload } from "../api-client";
import { AppFrame } from "../components/AppFrame";
import { Popup } from "../components/Popup";
import { dateWords } from "../dates";
import "./settings-page.css";
import "./billing-page.css";

// The owner's trial, plan, card and receipts. Card numbers are only typed on Stripe's own page, which this one sends them
// to and gets them back from. Every number says where it comes from, and nothing is charged without a pop-up saying so.

const wordsOf = (caught: unknown) => (caught instanceof Error ? caught.message : "Something went wrong. Try again");

// Coming back from Stripe, the address says what happened. It is taken out at once, so a reload or a kept link does
// nothing, and the answer is asked for a single time.
type Arrival = "card" | "back";
let arriving: { kind: Arrival; answer: Promise<BillingView> } | null = null;
function takeArrival(): typeof arriving {
  const query = new URLSearchParams(window.location.search);
  const sessionId = query.get("card");
  if (sessionId || query.has("back")) {
    window.history.replaceState(window.history.state, "", window.location.pathname);
    arriving = sessionId ? { kind: "card", answer: finishCard(sessionId) } : { kind: "back", answer: refreshBilling() };
  }
  return arriving;
}

type Ask = { kind: "plan"; plan: PlanKind } | { kind: "stop" };

export function BillingPage() {
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [view, setView] = useState<BillingView | null>(null);
  const [failure, setFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [came] = useState(takeArrival);
  const [working, setWorking] = useState("");
  const [problem, setProblem] = useState("");
  const [note, setNote] = useState("");
  const [started, setStarted] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);

  useEffect(() => {
    let abandoned = false;
    async function load() {
      setFailure("");
      let trouble = "";
      let answer: BillingView | null = null;
      const arrival = arriving;
      if (arrival) {
        try {
          answer = await arrival.answer;
        } catch (caught) {
          trouble = wordsOf(caught);
        }
        if (arriving === arrival) arriving = null;
      }
      // After the card, so it already knows the trial started
      const who = await fetchWhoAmI();
      if (abandoned) return;
      setProfile(who);
      if (who.role !== "owner" || !who.billing) return;
      const now = answer ?? (await fetchBilling());
      if (abandoned) return;
      setView(now);
      setProblem(trouble);
      if (arrival?.kind === "card" && now.state === "trial") setStarted(true);
    }
    load().catch((caught: unknown) => {
      if (!abandoned) setFailure(wordsOf(caught));
    });
    return () => {
      abandoned = true;
    };
  }, [attempt]);

  // Pressing Back on Stripe's page can bring this one back exactly as it was left: buttons still off, and old details
  useEffect(() => {
    const wake = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setWorking("");
      setAttempt((count) => count + 1);
    };
    window.addEventListener("pageshow", wake);
    return () => window.removeEventListener("pageshow", wake);
  }, []);

  async function run(name: string, action: () => Promise<BillingView>, done: (next: BillingView) => string) {
    setWorking(name);
    setProblem("");
    setNote("");
    try {
      const next = await action();
      setView(next);
      setAsk(null);
      setStarted(false);
      setNote(done(next));
      window.scrollTo(0, 0);
      // The menus change once the trial starts or the account opens. If this fails, the next page asks again.
      fetchWhoAmI().then(setProfile, () => undefined);
    } catch (caught) {
      setProblem(wordsOf(caught));
    } finally {
      setWorking("");
    }
  }

  // The buttons stay off until the browser has really left
  async function goTo(name: string, address: () => Promise<{ url: string }>) {
    setWorking(name);
    setProblem("");
    try {
      window.location.assign((await address()).url);
    } catch (caught) {
      setProblem(wordsOf(caught));
      setWorking("");
    }
  }

  const loading = !failure && (!profile || (profile.role === "owner" && !!profile.billing && !view));
  const subtitle = view ? "Only you, the owner, can see this page" : "";
  const parts: PartProps | null = view && { view, working, changeCard: () => void goTo("card", () => ownerPageFor("card")), openReceipts: () => void goTo("receipts", () => ownerPageFor(null)), ask: setAsk };

  return (
    <AppFrame activeLabel="Billing" title="Billing" subtitle={subtitle} profile={profile}>
      {loading && <p className="billingColumn">{came?.kind === "card" ? "Saving your card" : "Loading your billing"}</p>}
      {failure && (
        <section className="readCard problemCard billingColumn" role="alert">
          <h2 className="cardTitle">Could not load your billing</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={() => setAttempt((count) => count + 1)}>
            Try again
          </button>
        </section>
      )}
      {profile && !failure && (profile.role !== "owner" || !profile.billing) && (
        <section className="readCard billingColumn">
          <h2 className="cardTitle">{profile.role === "owner" ? "Nothing to pay yet" : "Owners only"}</h2>
          <p>{profile.role === "owner" ? "Billing isn't switched on, so there is no plan to choose and no card to add." : "Only the owner can see or change billing."}</p>
        </section>
      )}
      {parts && view && (
        <div className="settingsStack billingStack billingColumn">
          {note && (
            <p className="bannerNotice" role="status">
              {note}
            </p>
          )}
          {problem && !ask && (
            <p className="bannerProblem" role="alert">
              {problem}
            </p>
          )}
          {started && (
            <TrialStarted
              view={view}
              onPlans={() => {
                setStarted(false);
                window.scrollTo(0, 0);
              }}
            />
          )}
          <Standing
            parts={parts}
            started={started}
            onAddCard={(abn) => void goTo("addCard", () => cardPageFor(abn))}
            onStay={() => void run("stay", () => choosePlan(view.plan!.kind, planCents(view.plan!.kind, view.stores)), () => `You're staying on ${view.plan!.kind}.`)}
            onKeep={() => void run("keep", keepPlan, () => "Your plan carries on.")}
            onPay={() => void run("pay", payNow, (next) => (next.state === "failed" ? "The payment is still on its way. Reload the page in a minute." : "Paid. Thank you."))}
          />
        </div>
      )}
      {view && ask?.kind === "plan" && (
        <PlanPopup
          view={view}
          plan={ask.plan}
          working={working !== ""}
          problem={problem}
          onShut={() => {
            setAsk(null);
            setProblem("");
          }}
          onYes={() =>
            void run("plan", () => choosePlan(ask.plan, planCents(ask.plan, view.stores)), (next) =>
              view.closed ? "Your plan has started and Eebra is open again. Turn kiosk mode on again on each tablet." : view.plan ? `Changed. You pay ${pricePhrase(ask.plan, view.stores)} from ${dateWords(next.plan?.paidUntil ?? view.plan.paidUntil)}.` : next.state === "chosen" ? "Your plan is set. You haven't been charged." : "Your plan has started. Thank you.",
            )
          }
        />
      )}
      {view?.plan && ask?.kind === "stop" && (
        <StopPopup
          view={view}
          working={working !== ""}
          problem={problem}
          onShut={() => {
            setAsk(null);
            setProblem("");
          }}
          onYes={() => void run("stop", stopPlan, (next) => (next.state === "trial" ? "The plan won't start. Your free trial carries on." : next.plan ? "Your plan is stopped. No more payments are taken." : "Your plan is stopped, and the payment due today won't be taken."))}
        />
      )}
    </AppFrame>
  );
}

// ---------------------------------------------------------------- the page, by where the business stands

interface PartProps {
  view: BillingView;
  // Which button is busy, or "" for none
  working: string;
  changeCard: () => void;
  openReceipts: () => void;
  ask: (ask: Ask) => void;
}

function Standing({ parts, started, onAddCard, onStay, onKeep, onPay }: { parts: PartProps; started: boolean; onAddCard: (abn: string) => void; onStay: () => void; onKeep: () => void; onPay: () => void }) {
  const { view, working } = parts;
  const { state, plan } = view;
  const trialEnd = view.trialEndsAt ? dateWords(view.trialEndsAt) : "";

  if (view.closed && inGoodStanding(state)) {
    return (
      <section className="settingsCard">
        <h2 className="cardTitle">Your account is closed</h2>
        <p>{plan ? `Your plan is paid until ${dateWords(plan.paidUntil)}, and no more payments are taken.` : `Your free trial still runs until ${trialEnd}.`} Open your account to use it again.</p>
        <div className="settingsButtons billingButtons">
          <Link className="primaryButton" to="/">
            Go to my account
          </Link>
        </div>
      </section>
    );
  }
  switch (state) {
    case "needsCard":
      return <StartTrial key={view.abn} abn={view.abn} working={working !== ""} onAddCard={onAddCard} />;
    case "trialUsed":
      return (
        <>
          <section className="settingsCard">
            <h2 className="cardTitle">This business has had a free trial</h2>
            <p>
              This card, ABN or email was used for a free trial before. You can still use Eebra by choosing a plan. Think this is wrong? Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> and we'll sort it out.
            </p>
            <CardRow {...parts} />
          </section>
          <Chooser {...parts} title="Choose a plan" words="The first payment is today, and you can start setting up straight away." />
        </>
      );
    case "trial":
      return (
        <>
          {!started && (
            <section className="settingsCard">
              <h2 className="cardTitle">Free until {trialEnd}</h2>
              <p>
                You won't be charged unless you choose a plan. If you don't, your account closes when the trial ends and you have {CLOSED_ACCOUNT_DAYS} days to download your records.
              </p>
              <CardRow {...parts} />
            </section>
          )}
          {!started && <Chooser {...parts} title="Keep Eebra after your trial" words={`Choose now and you still keep your free time. The first payment is on ${trialEnd}.`} />}
        </>
      );
    case "chosen":
      return (
        <PlanCard view={view} title="Your plan starts when your trial ends">
          <Row title={`First payment on ${dateWords(plan!.paidUntil)}`} hint="You haven't been charged yet">
            <button type="button" className="secondaryButton" disabled={working !== ""} onClick={() => parts.ask({ kind: "stop" })}>
              Don't start it
            </button>
          </Row>
          <CardRow {...parts} />
          <SwitchRow {...parts} onStay={onStay} />
        </PlanCard>
      );
    case "paying":
      return (
        <>
          <PlanCard view={view} title="Your plan">
            <Row title={`Next payment on ${dateWords(plan!.paidUntil)}`} hint="It renews by itself, from the card below" />
            <CardRow {...parts} />
            <SwitchRow {...parts} onStay={onStay} />
            <Row title="Stop your plan" hint={`You keep Eebra until ${dateWords(plan!.paidUntil)}, the end of the time you've paid for`}>
              <button type="button" className="dangerButton" disabled={working !== ""} onClick={() => parts.ask({ kind: "stop" })}>
                Stop my plan
              </button>
            </Row>
          </PlanCard>
          <Receipts {...parts} />
          <section className="settingsCard">
            <h2 className="cardTitle">When your stores change</h2>
            <p>Add a store and you pay only for the days left until {dateWords(plan!.paidUntil)}. Remove one and the days left come off your next bill.</p>
          </section>
        </>
      );
    case "failed":
      return (
        <>
          <p className="bannerProblem">
            Your payment didn't go through. Everything still works for now. Pay by {dateWords(view.payBy!)}, or your account closes.
          </p>
          <PlanCard view={view} title="Your plan">
            <Row title="Pay what is owing" hint={view.card ? `We'll charge your ${cardWords(view.card)}. To use another card, change it first` : "Add a card first"}>
              <button type="button" className="primaryButton" disabled={working !== ""} onClick={onPay}>
                {working === "pay" ? "Paying" : "Pay now"}
              </button>
            </Row>
            <CardRow {...parts} />
          </PlanCard>
          <Receipts {...parts} />
          <p className="billingFoot">
            Don't want to keep Eebra? <Link to="/settings#close-account">Close your account</Link> and no more payments are tried.
          </p>
        </>
      );
    case "stopping":
      return (
        <>
          <PlanCard view={view} title={`Your plan stops on ${dateWords(plan!.paidUntil)}`}>
            <Row title="Eebra works as normal until then" hint={`After that your account closes, and you have ${CLOSED_ACCOUNT_DAYS} days to download your records`}>
              <button type="button" className="primaryButton" disabled={working !== ""} onClick={onKeep}>
                {working === "keep" ? "Saving" : "Keep my plan"}
              </button>
            </Row>
            <CardRow {...parts} />
          </PlanCard>
          <Receipts {...parts} />
        </>
      );
    case "over":
      return (
        <>
          <p className="bannerProblem">
            {view.ended === "trial" ? `Your free trial ended on ${trialEnd}. You weren't charged.` : view.ended === "payment" ? "Your payment didn't go through, so your plan ended." : "Your plan has ended. No more payments are taken."}
            {view.closed && " Rosters, clock ins and the tablet have stopped."}
          </p>
          <Chooser {...parts} title={view.closed ? "Pick up where you left off" : "Keep using Eebra"} words={`Your stores, staff and rosters are all still here. The first payment is today${view.closed ? ", and Eebra opens again straight away" : ""}.`} />
          <section className="settingsCard">
            <h2 className="cardTitle">Your card</h2>
            <CardRow {...parts} />
          </section>
          {view.ended !== "trial" && <Receipts {...parts} />}
          <section className="settingsCard">
            <h2 className="cardTitle">Not staying?</h2>
            <p>Download your records{view.closed ? ` in the ${CLOSED_ACCOUNT_DAYS} days after your account closed. They're deleted after that` : " first, then close your account in Settings"}.</p>
            <div className="settingsButtons billingButtons">
              <Link className="secondaryButton" to="/records">
                Download my records
              </Link>
            </div>
          </section>
        </>
      );
  }
}

function StartTrial({ abn: saved, working, onAddCard }: { abn: string | null; working: boolean; onAddCard: (abn: string) => void }) {
  const [abn, setAbn] = useState(saved ? abnWords(saved) : "");
  const [wrong, setWrong] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    const digits = readAbn(abn);
    if (!digits) {
      setWrong(abn.trim() === "" ? "Type your business's ABN" : "That isn't a real ABN. Check the 11 digits");
      document.getElementById("billingAbn")?.focus();
      return;
    }
    setWrong("");
    onAddCard(digits);
  }
  return (
    <section className="settingsCard">
      <h2 className="cardTitle billingHeadline">Start your {TRIAL_MONTHS} free months</h2>
      <p>Everything is free for {TRIAL_MONTHS} months, for all your stores and staff. You won't be charged unless you choose a plan.</p>
      <form className="billingStart" onSubmit={submit} noValidate>
        <div>
          <label className="fieldLabel" htmlFor="billingAbn">
            Your business's ABN
          </label>
          <input
            id="billingAbn"
            className="textField"
            inputMode="numeric"
            autoComplete="off"
            placeholder="11 digits"
            maxLength={20}
            value={abn}
            disabled={working}
            aria-invalid={wrong !== ""}
            aria-describedby={wrong ? "billingAbnWrong" : undefined}
            onChange={(event) => {
              setAbn(event.target.value);
              setWrong("");
            }}
          />
          {wrong && (
            <p className="billingWrong" id="billingAbnWrong" role="alert">
              {wrong}
            </p>
          )}
        </div>
        <p className="bannerNotice">We ask for a card so each business gets one trial. When the trial ends, nothing is taken. Your account closes unless you've chosen a plan.</p>
        <button type="submit" className="primaryButton" disabled={working}>
          {working ? "Opening the card page" : "Add a card"}
        </button>
        <p className="billingSmall">Next is Stripe, the company that looks after our card payments. Your card number goes to them, never to Eebra. After the free months, a plan is {PRICE_WORDS}.</p>
      </form>
    </section>
  );
}

function TrialStarted({ view, onPlans }: { view: BillingView; onPlans: () => void }) {
  return (
    <section className="settingsCard" role="status">
      <h2 className="cardTitle billingHeadline">Your free trial has started</h2>
      <p className="billingPrice">Free until {dateWords(view.trialEndsAt!)}</p>
      <ul className="billingPoints">
        <li>Your {view.card ? cardWords(view.card) : "card"} is saved. It hasn't been charged.</li>
        <li>You're only charged if you choose a plan. Do that now or later, on the Billing page in the menu.</li>
        <li>Your Dashboard reminds you in the last 14 days.</li>
      </ul>
      <div className="settingsButtons billingButtons">
        <Link className="primaryButton" to={view.stores === 0 ? "/stores?add=1" : "/"}>
          {view.stores === 0 ? "Add my first store" : "Go to my Dashboard"}
        </Link>
        <button type="button" className="secondaryButton" onClick={onPlans}>
          Choose a plan
        </button>
      </div>
    </section>
  );
}

function Row({ title, hint, children }: { title: string; hint: ReactNode; children?: ReactNode }) {
  return (
    <div className="settingsRow">
      <div className="settingsRowWords">
        <span>{title}</span>
        <small>{hint}</small>
      </div>
      {children}
    </div>
  );
}

function CardRow({ view: { card, plan }, working, changeCard }: PartProps) {
  if (!card) return null;
  const hint = cardExpired(card, Date.now()) ? "This card has expired" : plan && !plan.stopping && cardExpired(card, Date.parse(plan.paidUntil)) ? `Expires ${cardExpiry(card)}, before your next payment` : `Expires ${cardExpiry(card)}`;
  return (
    <Row title={cardWords(card)} hint={hint}>
      <button type="button" className="secondaryButton" disabled={working !== ""} onClick={changeCard}>
        {working === "card" ? "Opening" : "Change card"}
      </button>
    </Row>
  );
}

function SwitchRow({ view: { plan, stores }, working, ask, onStay }: PartProps & { onStay: () => void }) {
  if (plan!.nextKind)
    return (
      <Row title={`Changes to ${plan!.nextKind} on ${dateWords(plan!.paidUntil)}`} hint={`${pricePhrase(plan!.nextKind, stores)} from then. Nothing to pay now`}>
        <button type="button" className="secondaryButton" disabled={working !== ""} onClick={onStay}>
          {working === "stay" ? "Saving" : `Stay on ${plan!.kind}`}
        </button>
      </Row>
    );
  const other: PlanKind = plan!.kind === "monthly" ? "yearly" : "monthly";
  const saving = other === "yearly" ? `, ${dollars(YEARLY_SAVING_CENTS * storesToPayFor(stores))} less than 12 months` : "";
  return (
    <Row title={`Pay each ${periodWord(other)} instead`} hint={`${pricePhrase(other, stores)}${saving}. Nothing to pay now`}>
      <button type="button" className="secondaryButton" disabled={working !== ""} onClick={() => ask({ kind: "plan", plan: other })}>
        Change to {other}
      </button>
    </Row>
  );
}

function PlanCard({ view, title, children }: { view: BillingView; title: string; children: ReactNode }) {
  const plan = view.plan!;
  const behind = plan.stores !== storesToPayFor(view.stores) && !plan.stopping && view.state !== "failed";
  return (
    <section className="settingsCard">
      <h2 className="cardTitle">{title}</h2>
      <p className="billingPrice">{pricePhrase(plan.kind, plan.stores)}</p>
      <p className="billingSmall">
        {priceWorking(plan.kind, plan.stores)}. Any number of staff. No GST is added.
        {behind && ` You now have ${view.stores} ${view.stores === 1 ? "store" : "stores"}, and your plan catches up tonight.`}
      </p>
      {children}
    </section>
  );
}

function Receipts({ working, openReceipts }: PartProps) {
  return (
    <section className="settingsCard">
      <h2 className="cardTitle">Receipts</h2>
      <Row title="Every payment you've made" hint="On Stripe's page, to download as a PDF">
        <button type="button" className="secondaryButton" disabled={working !== ""} onClick={openReceipts}>
          {working === "receipts" ? "Opening" : "Open receipts"}
        </button>
      </Row>
    </section>
  );
}

function Chooser({ view: { stores }, working, ask, title, words }: PartProps & { title: string; words: string }) {
  const [picked, setPicked] = useState<PlanKind>("monthly");
  return (
    <section className="settingsCard">
      <h2 className="cardTitle">{title}</h2>
      <p>{words}</p>
      <div className="billingPick" role="radiogroup" aria-label="How to pay">
        {PLAN_KINDS.map((kind) => (
          <label key={kind}>
            <span>
              <input type="radio" name="billingPlan" value={kind} checked={picked === kind} disabled={working !== ""} onChange={() => setPicked(kind)} />
              {kind === "monthly" ? "Monthly" : "Yearly"}
            </span>
            <strong>{pricePhrase(kind, stores)}</strong>
            <small>
              {priceWorking(kind, stores)}. {kind === "monthly" ? "Stop any time." : `Saves ${dollars(YEARLY_SAVING_CENTS * storesToPayFor(stores))} compared with 12 months.`}
            </small>
          </label>
        ))}
      </div>
      <div className="settingsButtons billingButtons">
        <button type="button" className="primaryButton" disabled={working !== ""} onClick={() => ask({ kind: "plan", plan: picked })}>
          Choose {picked}
        </button>
      </div>
      <p className="billingSmall">Every feature and any number of staff. The same price for every award. No GST is added.</p>
    </section>
  );
}

// ---------------------------------------------------------------- before anything is agreed to

interface PopupProps {
  view: BillingView;
  working: boolean;
  problem: string;
  onShut: () => void;
  onYes: () => void;
}

function PlanPopup({ view, plan, working, problem, onShut, onYes }: PopupProps & { plan: PlanKind }) {
  const price = pricePhrase(plan, view.stores);
  const amount = dollars(planCents(plan, view.stores));
  const card = view.card ? cardWords(view.card) : "card";
  // Changing a plan, or choosing one in the trial, takes nothing today
  const later = view.plan ? dateWords(view.plan.paidUntil) : view.state === "trial" ? dateWords(view.trialEndsAt!) : null;
  return (
    <Popup title={view.plan ? `Change to ${plan}?` : "Start this plan?"} onEscape={() => !working && onShut()}>
      <div className="firstVisitBox firstVisitPlain">
        <p className="billingPrice">{price}</p>
        <p className="billingSmall">{priceWorking(plan, view.stores)}. No GST is added.</p>
        <ul className="billingPoints">
          <li>{later ? `Nothing to pay now. The first payment is ${amount} on ${later}, from your ${card}.` : `You pay ${amount} today, from your ${card}.`}</li>
          <li>It renews by itself every {periodWord(plan)} until you stop it.</li>
          <li>Stop any time on this page. You keep Eebra until the time you've paid for runs out.</li>
          <li>If you add or remove stores, the price changes with them.</li>
        </ul>
        {problem && (
          <p className="bannerProblem" role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="firstVisitFoot closeAccountFoot">
        <button type="button" className="primaryButton" disabled={working} onClick={onYes}>
          {working ? "Saving" : view.plan ? `Yes, change to ${plan}` : later ? `Yes, start it on ${later}` : `Pay ${amount} and start`}
        </button>
        <button type="button" className="secondaryButton" disabled={working} onClick={onShut}>
          Not now
        </button>
      </div>
    </Popup>
  );
}

function StopPopup({ view, working, problem, onShut, onYes }: PopupProps) {
  const inTrial = view.state === "chosen";
  const until = dateWords(view.plan!.paidUntil);
  return (
    <Popup title={inTrial ? "Don't start the plan?" : "Stop your plan?"} onEscape={() => !working && onShut()}>
      <div className="firstVisitBox firstVisitPlain">
        {inTrial ? (
          <p>You won't be charged. Your free trial still runs until {until}.</p>
        ) : (
          <ul className="billingPoints">
            <li>Eebra keeps working until {until}, the end of the time you've paid for.</li>
            <li>No more payments are taken.</li>
            <li>Then your account closes, and you have {CLOSED_ACCOUNT_DAYS} days to download your records.</li>
          </ul>
        )}
        {problem && (
          <p className="bannerProblem" role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="firstVisitFoot closeAccountFoot">
        <button type="button" className="dangerButtonFilled" disabled={working} onClick={onYes}>
          {working ? "Stopping" : inTrial ? "Yes, don't start it" : "Yes, stop my plan"}
        </button>
        <button type="button" className="secondaryButton" disabled={working} onClick={onShut}>
          Keep my plan
        </button>
      </div>
    </Popup>
  );
}

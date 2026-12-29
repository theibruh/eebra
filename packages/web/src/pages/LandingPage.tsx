import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { CLOSED_ACCOUNT_DAYS } from "@eebra/core/account-closing";
import { dollars, STORE_PRICE_CENTS, TRIAL_EMAIL_DAYS, TRIAL_MONTHS } from "@eebra/core/billing";
import { SUPPORT_EMAIL } from "@eebra/core/constants";
import boxSunday from "../pictures/box-sun.webp";
import boxTuesday from "../pictures/box-tue.webp";
import boxWednesday from "../pictures/box-wed.webp";
import issues from "../pictures/issues.webp";
import kiosk from "../pictures/kiosk.webp";
import phoneReport from "../pictures/m-report.webp";
import phoneRoster from "../pictures/m-roster.webp";
import phoneSunday from "../pictures/m-sunday.webp";
import myShifts from "../pictures/my.webp";
import offerSam from "../pictures/offer-1.webp";
import offerPriya from "../pictures/offer-2.webp";
import offerChoose from "../pictures/offer-3.webp";
import report from "../pictures/report.webp";
import roster from "../pictures/roster.webp";
// Loaded with this page only, unlike the app's styles: every rule in it starts at .landing, so the order can't matter
import "./landing-page.css";

// What someone who isn't signed in sees first. Every picture is a real screenshot of a made up cafe, and "Open the real
// roster" runs the app's own Roster page on that cafe (src/try), inside a frame so nothing here can reach it.

const FREE = `Start ${TRIAL_MONTHS} months free`;
const TRAINING = `mailto:${SUPPORT_EMAIL}?subject=Book%20free%20training`;

function Logo() {
  return (
    <span className="logo" role="img" aria-label="eebra">
      eebra<i>.</i>
    </span>
  );
}

export function LandingPage() {
  const { hash, key } = useLocation();
  const navigate = useNavigate();
  // The working roster has an address of its own (/#try), so Back on a phone shuts it and never leaves the page
  const trying = hash === "#try";
  const shutting = useRef(false);
  const openTry = () => void navigate({ hash: "try" });
  // Shutting goes back to where it was opened from. A second tap, or the roster's own closing, must not go back twice.
  function shutTry() {
    if (!trying || shutting.current) return;
    shutting.current = true;
    // "default" is a page nobody came to from here, as from a link to /#try
    if (key === "default") void navigate("/", { replace: true });
    else void navigate(-1);
  }
  useEffect(() => {
    if (trying) shutting.current = false;
  }, [trying]);

  // An address with a section in it, such as /#price. The browser looked for it before this page was drawn.
  useEffect(() => {
    const named = window.location.hash.slice(1);
    if (named) document.getElementById(named)?.scrollIntoView();
  }, []);

  return (
    <div className="landing">
      <div className="dark">
        <div className="w">
          <header className="top">
            <Logo />
            <a className="nav" href="#cost">Wage costs</a>
            <a className="nav" href="#fairwork">Fair Work awards</a>
            <a className="nav" href="#people">Our help</a>
            <a className="nav" href="#price">Price</a>
            <Link to="/login">Sign in</Link>
            <a className="b" href="#price">Start free trial</a>
          </header>
          <div className="hero">
            <div className="lead">
              <h1>Know what the week costs before you publish it</h1>
              <div className="stack">
                <p>Eebra builds your roster and works out the wages as you go, using Fair Work's award rates. For Australian shops, cafes, restaurants and pubs.</p>
                <a className="b" href="#price">{FREE}</a>
              </div>
            </div>
            <button type="button" className="shot" onClick={openTry}>
              <span className="frame cut">
                <picture>
                  <source media="(max-width: 760px)" srcSet={phoneRoster} width={780} height={1688} />
                  <img src={roster} width={2560} height={2020} fetchPriority="high" alt="The Eebra roster for a cafe, with the wage cost of every shift and of the whole week" />
                </picture>
              </span>
              <span className="dare">
                <b>Three things are wrong with this week. Can you fix them?</b>
                <span className="b">Open the real roster</span>
              </span>
            </button>
          </div>
        </div>
      </div>

      <main>
        <section className="band" id="cost">
          <div className="w">
            <div className="stack">
              <h2>Same person. Same hours. Three very different prices.</h2>
              <p className="soft">These are Leo's shifts at Corner Café, a casual on the Restaurant award. Every shift on your roster shows its own price, so you see the dear ones while you can still change them.</p>
            </div>
            <ul className="days">
              <li>
                <img src={boxWednesday} width={415} height={330} loading="lazy" alt="Close, 2pm to 10pm, $253.87" />
                <h3>
                  Wednesday
                  <strong>$253.87</strong>
                  <em>A normal day</em>
                </h3>
                <p className="soft">His casual rate for 7 and a half paid hours.</p>
              </li>
              <li>
                <img src={boxTuesday} width={415} height={330} loading="lazy" alt="Close, 2pm to 10pm, $507.75" />
                <h3>
                  Australia Day
                  <strong>$507.75</strong>
                  <em className="more">$253.88 more</em>
                </h3>
                <p className="soft">Double his Wednesday pay, because it's a public holiday.</p>
              </li>
              <li>
                <img src={boxSunday} width={418} height={343} loading="lazy" alt="Close, 2pm to 10pm, $399.43, 7 hours of overtime" />
                <h3>
                  Sunday
                  <strong>$399.43</strong>
                  <em className="more">$145.56 more</em>
                </h3>
                <p className="soft">Sundays are time and a half for him. 7 of these hours are overtime at double time, because he passes 38 hours for the week.</p>
              </li>
            </ul>
            <p className="small soft daysNote">Estimates before super, at January 2027 rates.</p>
          </div>
        </section>

        <section className="band cream">
          <div className="w over">
            <div className="stack">
              <h2>See the problem while it's still easy to fix</h2>
              <p>Red means nobody is on. Eebra also warns you when someone is rostered on their day off, when breaks are missing, and when a shift runs into overtime.</p>
              <p>Stuck? "Suggest cheapest roster" finds who is free and costs you the least. You check it before anything changes.</p>
              <button type="button" className="b line" onClick={openTry}>
                Try it on this roster
              </button>
            </div>
            <div>
              <div className="pic d">
                <img src={issues} width={2506} height={1286} loading="lazy" alt="Warnings above the roster: two days need cover, and Jack has a shift on his day off" />
              </div>
              <div className="phone m">
                <img src={phoneSunday} width={780} height={1688} loading="lazy" alt="Sunday on a phone, with nobody on from 7am to 10am marked in red" />
              </div>
            </div>
          </div>
        </section>

        <section className="band deep" id="fairwork">
          <div className="w two">
            <div className="stack">
              <h2>Built on Fair Work's awards, not guesswork</h2>
              <p>The rates and rules in Eebra come straight from the awards and pay guides Fair Work publishes. You pick your award once. Eebra does the rest on every shift.</p>
              <ul className="aw">
                <li>General Retail</li>
                <li>Fast Food</li>
                <li>Restaurant</li>
                <li>Hospitality</li>
              </ul>
              <p className="small soft">
                Not sure which is yours?{" "}
                <a href="https://www.fairwork.gov.au/employment-conditions/awards" target="_blank" rel="noopener">
                  Fair Work helps you find it
                </a>
                . Eebra is independent. Fair Work doesn't run or endorse it.
              </p>
            </div>
            <ul className="why">
              <li>
                <b>Every rate has a source</b>
                <span className="soft">Each figure is kept with the award it came from and the date it starts.</span>
              </li>
              <li>
                <b>Checked against the pay guides</b>
                <span className="soft">Our tests compare Eebra's rates with Fair Work's own published figures.</span>
              </li>
              <li>
                <b>The hard parts are in</b>
                <span className="soft">Junior ages, casual loading, evenings, weekends, overtime, breaks, allowances, and every state's public holidays.</span>
              </li>
              <li>
                <b>Ready for 1 July</b>
                <span className="soft">When Fair Work changes the rates each year, we update them. You don't touch a thing.</span>
              </li>
            </ul>
          </div>
        </section>

        <section className="band">
          <div className="w over">
            <div className="stack">
              <h2>What you planned, next to what really happened</h2>
              <p>See who ran over, by how long and what it cost.</p>
              <p>Then download the real hours for your payroll provider, already split into ordinary, weekend and overtime.</p>
            </div>
            <div>
              <div className="pic d">
                <img src={report} width={2506} height={1128} loading="lazy" alt="A report comparing rostered and clocked hours and cost for each person" />
              </div>
              <div className="phone m">
                <img src={phoneReport} width={780} height={1688} loading="lazy" alt="The wage report on a phone, comparing rostered and clocked cost" />
              </div>
            </div>
          </div>
        </section>

        <section className="band cream">
          <div className="w two a">
            <div className="stack">
              <h2>Any tablet is your time clock</h2>
              <p>Staff tap their name and type a PIN. It shows who is on, who is late and when breaks are due.</p>
              <p>If the internet drops, it keeps the taps and sends them when it's back.</p>
            </div>
            <div className="tablet">
              <img src={kiosk} width={1800} height={1251} loading="lazy" alt="The clock in tablet, showing who is on shift and when they finish" />
            </div>
          </div>
        </section>

        <section className="band">
          <div className="w two z">
            <div className="stand">
              <div className="phone">
                <img src={myShifts} width={780} height={1688} loading="lazy" alt="Sam's shifts for the week on a phone" />
              </div>
            </div>
            <div className="stack">
              <h2>Publish once. Nobody asks when they're on.</h2>
              <p>Your team see their own shifts on their phone. They can ask for time off and say when they can work.</p>
              <p>There's nothing to install.</p>
            </div>
          </div>
        </section>

        <section className="band cream" id="cover">
          <div className="w cover">
            <div className="stack">
              <h2>Someone can't make it? You pick who covers.</h2>
              <p>See what each person would cost before you choose. Nothing changes on the roster until you say yes.</p>
              <ol className="steps">
                <li>
                  <b>Sam can't work Sunday</b> Sam offers the shift to the team
                </li>
                <li>
                  <b>Priya and Ann ask for it</b> Only people who are free that day see it
                </li>
                <li>
                  <b>You choose</b> Ann would be on overtime, so Ann costs more
                </li>
              </ol>
            </div>
            <div className="stage">
              <div className="card">
                <img src={offerSam} width={760} height={276} loading="lazy" alt="Sam's Sunday shift, 7am to 3pm, with a link that says Can't work it? Offer it" />
              </div>
              <div className="card">
                <img src={offerPriya} width={760} height={691} loading="lazy" alt="Priya's phone, showing Sam's Sunday shift and a button that says Ask for this shift" />
              </div>
              <div className="card">
                <img src={offerChoose} width={760} height={1176} loading="lazy" alt="Priya adds $62.46 to the week's wages and Ann adds $94.78, each with a button that says Give them the shift" />
              </div>
            </div>
          </div>
        </section>

        <section className="band deep" id="people">
          <div className="w two">
            <div className="stack">
              <h2>Made in Wollongong, by someone you can talk to</h2>
              <p>Eebra is small on purpose. When you ask for help, you get the person who built it, not a call centre.</p>
              <a className="b line" href={`mailto:${SUPPORT_EMAIL}`}>
                Ask us anything
              </a>
            </div>
            <ul className="why">
              <li>
                <b>Free live training for your staff</b>
                <span className="soft">
                  <a href={TRAINING}>Email us to book a time</a>. We run it online, with your own roster on the screen, so bring every question.
                </span>
              </li>
              <li>
                <b>We come to you</b>
                <span className="soft">In Wollongong and the Illawarra, we'll visit your store for free and help you set up.</span>
              </li>
              <li>
                <b>Urgent problems go first</b>
                <span className="soft">Write any time, even at 4am. If your team can't clock in or you can't publish, you go to the front of the line.</span>
              </li>
            </ul>
          </div>
        </section>

        <section className="band cream" id="price">
          <div className="w two">
            <div className="stack">
              <h2>One price per store. Any number of staff.</h2>
              <p>Hire five more people and your bill stays the same. Use everything for {TRIAL_MONTHS} months, with your real team and real rosters, before you pay anything.</p>
            </div>
            <div className="plan stack">
              <span className="first">Your first {TRIAL_MONTHS} months are free</span>
              <span className="big">{dollars(STORE_PRICE_CENTS.monthly)} a month</span>
              <p className="soft">Per store. Or {dollars(STORE_PRICE_CENTS.yearly)} for a year.</p>
              <ul>
                <li>Every feature, and as many staff as you like</li>
                <li>The same price for every award</li>
                <li>A card is needed to start, so each business gets one trial</li>
                <li>You aren't charged unless you choose a plan</li>
                <li>We email you {TRIAL_EMAIL_DAYS} days before the trial ends</li>
              </ul>
              <Link className="b" to="/signup">
                {FREE}
              </Link>
            </div>
          </div>
        </section>

        <section className="band">
          <div className="w two a answers">
            <h2>Straight answers</h2>
            <div>
              <details className="q">
                <summary>Does Eebra do my payroll?</summary>
                <p>
                  No, but it gets your hours there. Connect Xero and send them straight in as draft timesheets, with no retyping. On MYOB Business, download our file and import it. For anything else, there's an Excel file to work from. You check
                  the hours, then your payroll provider does the pay, tax, super and payslips.
                </p>
              </details>
              <details className="q">
                <summary>Is the wage cost exact?</summary>
                <p>It's an estimate from the award's rates and rules. It doesn't know about pay above the award or your own workplace agreement. Check it before you pay anyone.</p>
              </details>
              <details className="q">
                <summary>Why do you need a card for a free trial?</summary>
                <p>So each business gets one trial. You aren't charged unless you choose a plan.</p>
              </details>
              <details className="q">
                <summary>Can I take my records with me?</summary>
                <p>Yes. Download your rosters, hours and staff details whenever you like, and for {CLOSED_ACCOUNT_DAYS} days after you close your account.</p>
              </details>
              <details className="q">
                <summary>Where is our information kept?</summary>
                <p>Your rosters, hours and staff details are kept in Sydney. Stripe looks after card payments. Your details aren't sold, and they aren't used to train AI.</p>
              </details>
            </div>
          </div>
        </section>

        <section className="band dark">
          <div className="w stack last">
            <h2>Start with next week's roster</h2>
            <div className="row">
              <a className="b" href="#price">{FREE}</a>
              <button type="button" className="b line" onClick={openTry}>
                Try the roster first
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="deep">
        <div className="w stack">
          <Logo />
          <div className="row">
            <Link to="/privacy">Privacy</Link>
            <Link to="/terms">Terms</Link>
            <Link to="/help">Help</Link>
            <a href="/licences.txt">Open source licences</a>
            <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          </div>
          <p className="soft small">Corner Café and its people are made up. Wage costs are estimates to help you plan, not payroll or legal advice.</p>
          <p className="soft small">© 2026 Eebra. All rights reserved.</p>
        </div>
      </footer>

      <TryRoster open={trying} onShut={shutTry} />
    </div>
  );
}

const TO_FIX = ["Nobody is on Sunday morning", "Jack has Saturday off. Find someone else", "Leo is over 38 hours"] as const;
const NOTHING_FIXED: TryNews = { fixed: TO_FIX.map(() => false), published: false };
// From here up the list sits open along the bar. Below it, it folds away behind "3 things to fix".
const WIDE = "(min-width: 1301px)";

// What the working roster says after every change (src/try/cafe.tsx)
interface TryNews {
  fixed: boolean[];
  published: boolean;
}

function newsFrom(data: unknown): TryNews | null {
  const { eebraTry, published } = (data ?? {}) as { eebraTry?: unknown; published?: unknown };
  return Array.isArray(eebraTry) && eebraTry.length === TO_FIX.length ? { fixed: eebraTry.map(Boolean), published: published === true } : null;
}

function leftWords({ fixed, published }: TryNews): string {
  const left = fixed.filter((one) => !one).length;
  if (left > 0) return `${left} ${left === 1 ? "thing" : "things"} to fix`;
  return published ? "All fixed and published. Nice work" : "All fixed. Now press Publish week";
}

function TryRoster({ open, onShut }: { open: boolean; onShut: () => void }) {
  const navigate = useNavigate();
  const box = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  // Nothing of it is fetched until someone opens it. Each new round is a new frame, so it starts fresh.
  const [round, setRound] = useState(0);
  const [news, setNews] = useState(NOTHING_FIXED);
  const [listOpen, setListOpen] = useState(() => window.matchMedia(WIDE).matches);
  const won = news.fixed.every(Boolean);

  useEffect(() => {
    const dialog = box.current;
    if (!open || !dialog) return;
    setRound((count) => count || 1);
    if (!dialog.open) dialog.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
      dialog.close();
    };
  }, [open]);

  useEffect(() => {
    const wide = window.matchMedia(WIDE);
    const fit = () => setListOpen(wide.matches);
    const listen = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
      const heard = newsFrom(event.data);
      if (heard) setNews(heard);
    };
    wide.addEventListener("change", fit);
    window.addEventListener("message", listen);
    return () => {
      wide.removeEventListener("change", fit);
      window.removeEventListener("message", listen);
    };
  }, []);

  const again = useCallback(() => {
    setNews(NOTHING_FIXED);
    setRound((count) => count + 1);
    setListOpen(window.matchMedia(WIDE).matches);
  }, []);

  // The page behind can't scroll while this is open, so it is shut first and then taken to the price
  function toPrice(event: MouseEvent) {
    event.preventDefault();
    void navigate({ hash: "price" }, { replace: true });
    window.setTimeout(() => document.getElementById("price")?.scrollIntoView(), 0);
  }

  return (
    <dialog ref={box} className={won ? "won" : undefined} aria-label="Try the Eebra roster" onClose={onShut}>
      <div className="bar deep">
        <details className="fix" open={listOpen} onToggle={(event) => setListOpen(event.currentTarget.open)}>
          {/* Always open along a wide bar, for a keyboard too */}
          <summary onClick={(event) => window.matchMedia(WIDE).matches && event.preventDefault()}>
            <span role="status">{leftWords(news)}</span>
          </summary>
          <ol>
            {TO_FIX.map((words, index) => (
              <li key={words} className={news.fixed[index] ? "done" : undefined}>
                {words}
              </li>
            ))}
          </ol>
          <button type="button" className="again" onClick={again}>
            Start again
          </button>
        </details>
        <div className="end">
          <button type="button" className="again far" onClick={again}>
            Start again
          </button>
          <a className="b go" href="#price" onClick={toPrice}>
            {FREE}
          </a>
          <button type="button" className="b line" onClick={onShut}>
            Close
          </button>
        </div>
      </div>
      {round > 0 && <iframe key={round} ref={frame} src="/try.html" title="A working Eebra roster" />}
    </dialog>
  );
}

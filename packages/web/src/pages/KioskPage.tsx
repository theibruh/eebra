import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { signIn, signOut } from "aws-amplify/auth";
import { localMomentIn, type StoreTimeZone } from "@eebra/core/kiosk";
import { formatClockTime, formatDuration } from "@eebra/core/shift-math";
import {
  ApiRejection,
  KioskRejection,
  fetchKioskMe,
  fetchKioskStatus,
  fetchWhoAmI,
  forgetWhoAmI,
  sendKioskClock,
  type KioskClockAction,
  type KioskClockDone,
  type KioskMe,
  type KioskStatus,
} from "../api-client";
import { clearKioskKey, readKioskKey } from "../kiosk-key";
import "./kiosk-page.css";

type LoadState =
  | { phase: "loading" }
  | { phase: "none" }
  | { phase: "ready"; me: KioskMe; key: string }
  | { phase: "refused" }
  | { phase: "offline" };

// What the ready kiosk is showing. The PIN only lives in memory until the screen goes back to the names.
type Screen =
  | { kind: "names" }
  | { kind: "pin"; staffId: string; displayName: string }
  | { kind: "actions"; pin: string; status: KioskStatus }
  | { kind: "done"; done: KioskClockDone }
  | { kind: "info"; displayName: string; message: string }
  | { kind: "help" }
  | { kind: "leave" };

// Back to the names after this long without a tap, so nobody walks off leaving their screen open
const IDLE_MS = 20_000;
// The thank you screen goes back on its own after this long
const DONE_MS = 5_000;
// The name list is read again at most this often, which also notices a kiosk switched off
const REFRESH_MS = 5 * 60_000;

const ACTION_WORDS: Record<KioskClockAction, { button: string; done: string }> = {
  clockIn: { button: "Clock in", done: "Clocked in" },
  breakStart: { button: "Start break", done: "Break started" },
  breakEnd: { button: "End break", done: "Break ended" },
  clockOut: { button: "Clock out", done: "Clocked out" },
};

const NO_CONNECTION: Record<KioskClockAction, string> = {
  clockIn: "No connection. Your clock in wasn't saved, try again",
  breakStart: "No connection. Your break wasn't saved, try again",
  breakEnd: "No connection. Your break wasn't saved, try again",
  clockOut: "No connection. Your clock out wasn't saved, try again",
};

function zoneOf(me: KioskMe): StoreTimeZone | null {
  return (me.timeZone as StoreTimeZone | null) ?? null;
}

// "8:51am" in the store's own time
function storeTime(zone: StoreTimeZone | null, iso: string): string {
  if (!zone) return "";
  return formatClockTime(localMomentIn(zone, Date.parse(iso)).time);
}

// Keeps the tablet's screen on while the kiosk is showing. Browsers drop the lock when the page is hidden,
// so it is asked for again whenever the page comes back. Without the Screen Wake Lock API the help panel
// says to set the tablet's own auto lock to never.
function useWakeLock(active: boolean): boolean {
  const supported = typeof navigator !== "undefined" && "wakeLock" in navigator;
  useEffect(() => {
    if (!active || !supported) return;
    let lock: WakeLockSentinel | null = null;
    let abandoned = false;
    const ask = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (abandoned) void next.release();
        else lock = next;
      } catch {
        // Refused (low battery or power saving): the help panel covers the fallback
      }
    };
    void ask();
    const onVisible = () => {
      if (document.visibilityState === "visible") void ask();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      abandoned = true;
      document.removeEventListener("visibilitychange", onVisible);
      if (lock) void lock.release();
    };
  }, [active, supported]);
  return supported;
}

// The kiosk's own manifest and home screen tags, only while this page shows, so adding it to the home screen
// opens the kiosk full screen and the rest of Eebra installs as normal
function useKioskHeadTags() {
  useEffect(() => {
    const added: HTMLElement[] = [];
    const add = (tag: "link" | "meta", attributes: Record<string, string>) => {
      const element = document.createElement(tag);
      for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
      document.head.appendChild(element);
      added.push(element);
    };
    add("link", { rel: "manifest", href: "/kiosk.webmanifest" });
    add("link", { rel: "apple-touch-icon", href: "/kiosk-icon-192.png" });
    add("meta", { name: "apple-mobile-web-app-capable", content: "yes" });
    add("meta", { name: "mobile-web-app-capable", content: "yes" });
    add("meta", { name: "apple-mobile-web-app-title", content: "Eebra kiosk" });
    add("meta", { name: "apple-mobile-web-app-status-bar-style", content: "default" });
    add("meta", { name: "theme-color", content: "#0d6b6b" });
    return () => {
      for (const element of added) element.remove();
    };
  }, []);
}

// The wall tablet screen. Public route: it has no sign in, only the kiosk's own key.
export function KioskPage() {
  const [load, setLoad] = useState<LoadState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [screen, setScreen] = useState<Screen>({ kind: "names" });
  const loadedAt = useRef(0);
  useKioskHeadTags();
  const wakeLockSupported = useWakeLock(load.phase === "ready");

  useEffect(() => {
    const key = readKioskKey();
    if (!key) {
      setLoad({ phase: "none" });
      return;
    }
    let abandoned = false;
    fetchKioskMe(key)
      .then((me) => {
        if (abandoned) return;
        loadedAt.current = Date.now();
        setLoad({ phase: "ready", me, key });
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        const refused = caught instanceof ApiRejection && (caught.statusCode === 401 || caught.statusCode === 403);
        // A kiosk already showing names keeps showing them through a short Wi-Fi drop
        setLoad((current) => (refused ? { phase: "refused" } : current.phase === "ready" ? current : { phase: "offline" }));
      });
    return () => {
      abandoned = true;
    };
  }, [attempt]);

  const backToNames = useCallback(() => {
    setScreen({ kind: "names" });
    // Read the names again now and then, so new PINs appear and a switched off kiosk stops
    if (Date.now() - loadedAt.current > REFRESH_MS) setAttempt((n) => n + 1);
  }, []);

  // Idle: any screen but the names goes back after a short while with no taps. The leave screen is a
  // manager typing a password, so it gets longer.
  useEffect(() => {
    if (screen.kind === "names") return;
    const wait = screen.kind === "done" ? DONE_MS : screen.kind === "leave" || screen.kind === "help" ? IDLE_MS * 6 : IDLE_MS;
    let timer = window.setTimeout(backToNames, wait);
    const restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(backToNames, wait);
    };
    const events = ["pointerdown", "keydown"] as const;
    for (const name of events) window.addEventListener(name, restart);
    return () => {
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, restart);
    };
  }, [screen, backToNames]);

  const forget = useCallback(() => {
    clearKioskKey();
    window.location.assign("/login");
  }, []);

  function onRefused() {
    setLoad({ phase: "refused" });
    setScreen({ kind: "names" });
  }

  return (
    <main className="kioskScreen">
      {load.phase === "loading" && <p className="kioskNote">Loading the kiosk</p>}

      {load.phase === "none" && (
        <div className="kioskCentre">
          <h1 className="kioskHeading">This tablet isn't a kiosk</h1>
          <p className="kioskNote">A manager turns kiosk mode on from the Stores page</p>
          <Link className="primaryButton kioskButton" to="/login">
            Sign in
          </Link>
        </div>
      )}

      {load.phase === "refused" && (
        <div className="kioskCentre">
          <h1 className="kioskHeading">This kiosk was switched off or its key is wrong</h1>
          <p className="kioskNote">A manager can turn kiosk mode on again from the Stores page</p>
          <button type="button" className="primaryButton kioskButton" onClick={forget}>
            Forget this kiosk
          </button>
        </div>
      )}

      {load.phase === "offline" && (
        <div className="kioskCentre">
          <h1 className="kioskHeading">No connection</h1>
          <p className="kioskNote">Check the Wi-Fi and try again</p>
          <button type="button" className="primaryButton kioskButton" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </div>
      )}

      {load.phase === "ready" && (
        <ReadyKiosk
          me={load.me}
          kioskKey={load.key}
          screen={screen}
          setScreen={setScreen}
          backToNames={backToNames}
          onRefused={onRefused}
          wakeLockSupported={wakeLockSupported}
        />
      )}
    </main>
  );
}

interface ReadyProps {
  me: KioskMe;
  kioskKey: string;
  screen: Screen;
  setScreen: (screen: Screen) => void;
  backToNames: () => void;
  onRefused: () => void;
  wakeLockSupported: boolean;
}

function ReadyKiosk({ me, kioskKey, screen, setScreen, backToNames, onRefused, wakeLockSupported }: ReadyProps) {
  const zone = zoneOf(me);
  if (!zone) {
    return (
      <div className="kioskCentre">
        <h1 className="kioskHeading">{me.storeName}</h1>
        <p className="kioskNote">This store has no state set, so the kiosk can't tell the local time. Ask the owner to set it on the Stores page</p>
        <button type="button" className="kioskTextButton" onClick={() => setScreen({ kind: "help" })}>
          Help and leave kiosk mode
        </button>
        {screen.kind === "help" && <HelpPanel me={me} wakeLockSupported={wakeLockSupported} onClose={backToNames} onLeave={() => setScreen({ kind: "leave" })} />}
        {screen.kind === "leave" && <LeavePanel me={me} onClose={backToNames} />}
      </div>
    );
  }

  switch (screen.kind) {
    case "names":
    case "help":
    case "leave":
      return (
        <>
          <NamesScreen me={me} zone={zone} onPick={(staffId, displayName) => setScreen({ kind: "pin", staffId, displayName })} onHelp={() => setScreen({ kind: "help" })} />
          {screen.kind === "help" && <HelpPanel me={me} wakeLockSupported={wakeLockSupported} onClose={backToNames} onLeave={() => setScreen({ kind: "leave" })} />}
          {screen.kind === "leave" && <LeavePanel me={me} onClose={backToNames} />}
        </>
      );
    case "pin":
      return (
        <PinScreen
          kioskKey={kioskKey}
          staffId={screen.staffId}
          displayName={screen.displayName}
          onCancel={backToNames}
          onRefused={onRefused}
          onStatus={(pin, status) => setScreen({ kind: "actions", pin, status })}
        />
      );
    case "actions":
      return (
        <ActionsScreen
          kioskKey={kioskKey}
          zone={zone}
          pin={screen.pin}
          status={screen.status}
          onCancel={backToNames}
          onRefused={onRefused}
          onDone={(done) => setScreen({ kind: "done", done })}
          onInfo={(message) => setScreen({ kind: "info", displayName: screen.status.displayName, message })}
        />
      );
    case "done":
      return <DoneScreen zone={zone} done={screen.done} onClose={backToNames} />;
    case "info":
      return (
        <div className="kioskCentre" role="status">
          <h1 className="kioskHeading">{screen.displayName}</h1>
          <p className="kioskMessage">{screen.message}</p>
          <button type="button" className="primaryButton kioskButton" onClick={backToNames}>
            Done
          </button>
        </div>
      );
  }
}

// Shows the store's own time, ticking each half minute
function StoreClock({ zone }: { zone: StoreTimeZone }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return <p className="kioskClock">{formatClockTime(localMomentIn(zone, now).time)}</p>;
}

function NamesScreen({
  me,
  zone,
  onPick,
  onHelp,
}: {
  me: KioskMe;
  zone: StoreTimeZone;
  onPick: (staffId: string, displayName: string) => void;
  onHelp: () => void;
}) {
  const [search, setSearch] = useState("");
  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return term ? me.staff.filter((person) => person.displayName.toLowerCase().includes(term)) : me.staff;
  }, [me.staff, search]);

  return (
    <div className="kioskNames">
      <header className="kioskTop">
        <div>
          <p className="kioskStoreName">{me.storeName}</p>
          <StoreClock zone={zone} />
        </div>
        <button type="button" className="kioskTextButton" onClick={onHelp}>
          Help
        </button>
      </header>
      <h1 className="kioskPrompt">Tap your name</h1>
      {me.staff.length > 12 && (
        <input
          className="textField kioskSearch"
          type="search"
          inputMode="text"
          autoComplete="off"
          placeholder="Find your name"
          aria-label="Find your name"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      )}
      {me.staff.length === 0 ? (
        <p className="kioskNote">Nobody has a kiosk PIN yet. A manager sets PINs on the Staff page</p>
      ) : shown.length === 0 ? (
        <p className="kioskNote">No name matches that</p>
      ) : (
        <ul className="kioskNameGrid">
          {shown.map((person) => (
            <li key={person.staffId}>
              <button type="button" className="kioskNameTile" onClick={() => onPick(person.staffId, person.displayName)}>
                <span className="kioskInitial" aria-hidden="true">
                  {person.displayName.slice(0, 1).toUpperCase()}
                </span>
                <span>{person.displayName}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const PAD_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

function PinScreen({
  kioskKey,
  staffId,
  displayName,
  onCancel,
  onRefused,
  onStatus,
}: {
  kioskKey: string;
  staffId: string;
  displayName: string;
  onCancel: () => void;
  onRefused: () => void;
  onStatus: (pin: string, status: KioskStatus) => void;
}) {
  const [pin, setPin] = useState("");
  const [problem, setProblem] = useState("");
  const [sending, setSending] = useState(false);

  const press = (digit: string) => {
    setProblem("");
    setPin((current) => (current.length >= 6 ? current : current + digit));
  };

  async function submit() {
    if (pin.length < 4 || sending) return;
    setSending(true);
    setProblem("");
    try {
      const status = await fetchKioskStatus(kioskKey, staffId, pin);
      onStatus(pin, status);
    } catch (caught) {
      setPin("");
      setSending(false);
      if (caught instanceof KioskRejection && caught.statusCode === 401) {
        onRefused();
        return;
      }
      if (caught instanceof KioskRejection && caught.statusCode === 0) {
        setProblem("No connection. Check the Wi-Fi and try again");
        return;
      }
      setProblem(caught instanceof Error ? caught.message : "That didn't work. Try again");
    }
  }

  // A keyboard works too, for tablets with one attached
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (/^[0-9]$/.test(event.key)) press(event.key);
      else if (event.key === "Backspace") setPin((current) => current.slice(0, -1));
      else if (event.key === "Enter") void submit();
      else if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="kioskPinLayout">
      <div className="kioskPinSide">
        <button type="button" className="kioskTextButton" onClick={onCancel}>
          Not you? Back to names
        </button>
        <h1 className="kioskPrompt">Hi {displayName}</h1>
        <p className="kioskNote">Type your PIN</p>
        <div className="kioskDots" aria-label={`${pin.length} digits typed`}>
          {Array.from({ length: Math.max(4, pin.length) }, (_, index) => (
            <span key={index} className={index < pin.length ? "kioskDot kioskDotFilled" : "kioskDot"} />
          ))}
        </div>
        {problem && (
          <p className="bannerProblem kioskProblem" role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="kioskPad" role="group" aria-label="PIN pad">
        {PAD_KEYS.map((digit) => (
          <button key={digit} type="button" className="kioskKey" onClick={() => press(digit)} disabled={sending}>
            {digit}
          </button>
        ))}
        <button type="button" className="kioskKey kioskKeySmall" onClick={() => setPin((current) => current.slice(0, -1))} disabled={sending || pin.length === 0}>
          Delete
        </button>
        <button type="button" className="kioskKey" onClick={() => press("0")} disabled={sending}>
          0
        </button>
        <button type="button" className="kioskKey kioskKeyGo" onClick={() => void submit()} disabled={sending || pin.length < 4}>
          {sending ? "Checking" : "Go"}
        </button>
      </div>
    </div>
  );
}

function ActionsScreen({
  kioskKey,
  zone,
  pin,
  status,
  onCancel,
  onRefused,
  onDone,
  onInfo,
}: {
  kioskKey: string;
  zone: StoreTimeZone;
  pin: string;
  status: KioskStatus;
  onCancel: () => void;
  onRefused: () => void;
  onDone: (done: KioskClockDone) => void;
  onInfo: (message: string) => void;
}) {
  const [sending, setSending] = useState<KioskClockAction | null>(null);
  const [problem, setProblem] = useState("");

  async function act(action: KioskClockAction) {
    if (sending) return;
    setSending(action);
    setProblem("");
    try {
      onDone(await sendKioskClock(kioskKey, status.staffId, pin, action));
    } catch (caught) {
      setSending(null);
      if (caught instanceof KioskRejection) {
        if (caught.statusCode === 401) {
          onRefused();
          return;
        }
        if (caught.statusCode === 0) {
          setProblem(NO_CONNECTION[action]);
          return;
        }
        // Already done (a second tap, or a reply lost on the way back): say what is saved
        if (caught.statusCode === 409 && caught.reason !== "busy" && caught.reason !== "noTimeZone") {
          onInfo(caught.message);
          return;
        }
      }
      setProblem(caught instanceof Error ? caught.message : "That didn't work. Try again");
    }
  }

  const open = status.open;
  const onBreak = status.state === "onBreak";
  const lastBreak = open?.breaks[open.breaks.length - 1];
  let stateWords = "You're not clocked in";
  if (open && onBreak && lastBreak) stateWords = `On a break since ${storeTime(zone, lastBreak.startAt)}`;
  else if (open) stateWords = `Clocked in since ${storeTime(zone, open.inAt)}, ${formatDuration(open.workedMinutes)} so far`;
  const shift = status.shift;

  return (
    <div className="kioskActions">
      <button type="button" className="kioskTextButton" onClick={onCancel}>
        Not you? Back to names
      </button>
      <h1 className="kioskPrompt">Hi {status.displayName}</h1>
      <p className="kioskStateLine">{stateWords}</p>
      {shift ? (
        <p className="kioskNote">
          Your shift: {shift.templateName}, {formatClockTime(shift.startTime)} to {formatClockTime(shift.endTime)}
        </p>
      ) : (
        status.state === "out" && <p className="kioskNote">You're not on the roster right now. A manager will check this clock in</p>
      )}
      {status.missedClockOut && <p className="kioskWarning">{status.missedClockOut}</p>}
      {problem && (
        <p className="bannerProblem kioskProblem" role="alert">
          {problem}
        </p>
      )}
      <div className="kioskActionButtons">
        {status.allowedActions.map((action) => (
          <button
            key={action}
            type="button"
            className={action === "clockIn" || action === "clockOut" ? "primaryButton kioskActionButton" : "kioskActionButton kioskActionSecondary"}
            onClick={() => void act(action)}
            disabled={sending !== null}
          >
            {sending === action ? "Saving" : ACTION_WORDS[action].button}
          </button>
        ))}
      </div>
    </div>
  );
}

function DoneScreen({ zone, done, onClose }: { zone: StoreTimeZone; done: KioskClockDone; onClose: () => void }) {
  const record = done.record;
  const notes: string[] = [];
  if (done.missedClockOut) notes.push(done.missedClockOut);
  if (done.action === "clockIn") {
    if (record.needsDecision.includes("unrostered")) notes.push("You're not on the roster now. Your manager will check this clock in");
    if (record.needsDecision.includes("earlyStart") && record.earlyStartMinutes !== null) {
      notes.push(`You're ${formatDuration(record.earlyStartMinutes)} early. Your manager will confirm when your pay starts`);
    }
  }
  if (done.action === "clockOut") {
    notes.push(`You worked ${formatDuration(record.workedMinutes)} this shift`);
    if (record.needsDecision.includes("lateFinish") && record.lateFinishMinutes !== null) {
      notes.push(`You finished ${formatDuration(record.lateFinishMinutes)} after your shift. Your manager will confirm your finish time`);
    }
  }
  const farewell = done.action === "clockIn" ? `Have a good shift, ${done.displayName}` : done.action === "clockOut" ? `See you next time, ${done.displayName}` : done.displayName;

  return (
    <div className="kioskCentre" role="status">
      <span className="kioskTick" aria-hidden="true">
        ✓
      </span>
      <h1 className="kioskHeading">
        {ACTION_WORDS[done.action].done} at {storeTime(zone, done.at)}
      </h1>
      <p className="kioskMessage">{farewell}</p>
      {notes.map((note) => (
        <p key={note} className="kioskNote">
          {note}
        </p>
      ))}
      <button type="button" className="primaryButton kioskButton" onClick={onClose}>
        Done
      </button>
    </div>
  );
}

function HelpPanel({ me, wakeLockSupported, onClose, onLeave }: { me: KioskMe; wakeLockSupported: boolean; onClose: () => void; onLeave: () => void }) {
  return (
    <div className="kioskOverlay" role="dialog" aria-modal="true" aria-label="Kiosk help">
      <div className="kioskPanel">
        <h2 className="kioskPanelHeading">Setting up this kiosk</h2>
        <p>
          This tablet is the kiosk "{me.label}" for {me.storeName}. Staff tap their name, type their PIN and clock in. The time saved is
          always Eebra's own clock, never the tablet's.
        </p>
        <h3>Keep people on this screen</h3>
        <ul>
          <li>
            iPad: Settings, Accessibility, Guided Access, turn it on and set a passcode. Open the kiosk, triple click the side or home
            button and tap Start.
          </li>
          <li>Android: Settings, Security, App pinning (or Screen pinning), turn it on. Open the kiosk, open recent apps, tap the app icon and Pin.</li>
          <li>Or use a kiosk browser app that locks the tablet to one web page.</li>
        </ul>
        <h3>Make it a wall kiosk</h3>
        <ul>
          <li>Add it to the home screen (Share, Add to Home Screen on iPad; the menu, Add to home screen on Android) so it opens full screen.</li>
          <li>Use a lockable wall or bench mount with the charger plugged in all the time.</li>
          <li>
            {wakeLockSupported
              ? "Eebra keeps the screen on while this page is open."
              : "This browser can't keep the screen on by itself. Set the tablet's Auto-Lock or Screen timeout to Never."}
          </li>
        </ul>
        <h3>Lost or stolen tablet</h3>
        <p>A manager switches it off under Kiosk devices on the Stores page. It stops working at once.</p>
        <div className="kioskPanelButtons">
          <button type="button" className="primaryButton kioskButton" onClick={onClose}>
            Back to the kiosk
          </button>
          <button type="button" className="kioskTextButton" onClick={onLeave}>
            Leave kiosk mode
          </button>
        </div>
      </div>
    </div>
  );
}

// Leaving needs a manager of this store or the owner to sign in. The kiosk stays switched on in the list
// until someone switches it off on the Stores page, which this screen says.
function LeavePanel({ me, onClose }: { me: KioskMe; onClose: () => void }) {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      // A sign in left behind on the tablet would get in the way
      await signOut().catch(() => undefined);
      forgetWhoAmI();
      const outcome = await signIn({ username: email.trim().toLowerCase(), password: password.trim() });
      if (outcome.nextStep.signInStep !== "DONE") {
        await signOut().catch(() => undefined);
        setProblem("Finish setting up this sign in on the normal sign in page first");
        setBusy(false);
        return;
      }
      const who = await fetchWhoAmI();
      const allowed = who.role === "owner" || (who.role === "manager" && who.storeIds.includes(me.storeId));
      if (!allowed) {
        await signOut().catch(() => undefined);
        forgetWhoAmI();
        setProblem("Only the owner or a manager of this store can leave kiosk mode");
        setBusy(false);
        return;
      }
      clearKioskKey();
      navigate(`/stores?store=${encodeURIComponent(me.storeId)}`, { replace: true });
    } catch (caught) {
      setPassword("");
      setBusy(false);
      const name = caught instanceof Error ? caught.name : "";
      if (name === "NotAuthorizedException" || name === "UserNotFoundException") setProblem("That email or password isn't right");
      else if (caught instanceof TypeError || (caught instanceof ApiRejection && caught.statusCode === 0)) setProblem("No connection. Check the Wi-Fi and try again");
      else setProblem("That didn't work. Try again");
    }
  }

  return (
    <div className="kioskOverlay" role="dialog" aria-modal="true" aria-label="Leave kiosk mode">
      <form className="kioskPanel" onSubmit={handleSubmit}>
        <h2 className="kioskPanelHeading">Leave kiosk mode</h2>
        <p>The owner or a manager of {me.storeName} signs in to turn this tablet back into a normal Eebra screen.</p>
        <p className="kioskSmall">Leaving doesn't switch the kiosk off. To stop it for good, switch it off under Kiosk devices on the Stores page.</p>
        <label className="kioskField">
          Email
          <input className="textField" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required />
        </label>
        <label className="kioskField">
          Password
          <input
            className="textField"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
        </label>
        {problem && (
          <p className="bannerProblem" role="alert">
            {problem}
          </p>
        )}
        <div className="kioskPanelButtons">
          <button type="submit" className="primaryButton kioskButton" disabled={busy}>
            {busy ? "Checking" : "Sign in and leave"}
          </button>
          <button type="button" className="kioskTextButton" onClick={onClose} disabled={busy}>
            Stay in kiosk mode
          </button>
        </div>
      </form>
    </div>
  );
}

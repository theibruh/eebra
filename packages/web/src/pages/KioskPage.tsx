import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { signOut } from "aws-amplify/auth";
import type { ClockAction } from "@eebra/core/clock-times";
import { parseKioskKey, type StoreTimeZone } from "@eebra/core/kiosk";
import { ApiRejection, fetchKioskMe, forgetWhoAmI, sendHeldTap, type KioskClockDone, type KioskMe, type KioskStatus } from "../api-client";
import { clearKioskKey, readKioskKey } from "../kiosk-key";
import { useKioskHeadTags, useKioskShell, useSelfUpdate, useStayOnKiosk, useWakeLock } from "../kiosk/kiosk-hooks";
import { canKeep, forgetTablet, keepTap, readKept, readWall, saveWall, sendKept, type KeptTap } from "../kiosk/held-queue";
import { WallDay, WallDone, doneTone } from "../kiosk/WallDay";
import { KeptList, WallKeep, WallKept, tapSlot } from "../kiosk/WallKeep";
import { WallHelp, WallLeave } from "../kiosk/WallManager";
import { WallNames } from "../kiosk/WallNames";
import { WallPanel } from "../kiosk/WallPanel";
import { WallPin } from "../kiosk/WallPin";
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
  | { kind: "pin"; staffId: string; displayName: string; problem?: string }
  | { kind: "day"; pin: string; status: KioskStatus }
  // No connection: what they're doing is asked and kept
  | { kind: "keep"; pin: string; staffId: string; displayName: string }
  | { kind: "kept"; tap: KeptTap }
  | { kind: "done"; done: KioskClockDone }
  | { kind: "info"; displayName: string; message: string }
  | { kind: "help" }
  | { kind: "leave" };

// Back to the names after this long without a tap, so nobody walks off leaving their screen open
const IDLE_MS = 20_000;
// The saved screen goes back on its own after this long (the bar beside Done runs for the same time)
const DONE_MS = 8_000;
// The name list is read again at most this often, which also notices a kiosk switched off
const REFRESH_MS = 5 * 60_000;
// With no connection it tries again this often, and at once when the tablet says the Wi-Fi is back
const RETRY_MS = 15_000;

// The wall tablet screen. Public route: it has no sign in, only the kiosk's own key.
export function KioskPage() {
  return (
    <WallCatch>
      <Wall />
    </WallCatch>
  );
}

function Wall() {
  const [load, setLoad] = useState<LoadState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [offline, setOffline] = useState(false);
  const [screen, setScreen] = useState<Screen>({ kind: "names" });
  const loadedAt = useRef(0);
  // Eebra's clock minus the tablet's, so the wall clock matches the time punches are saved with
  const [clockOffset, setClockOffset] = useState(0);
  const deviceId = parseKioskKey(readKioskKey())?.deviceId ?? "";
  // Taps kept on this tablet. The tablet's storage is the real list; this only shows it.
  const [kept, setKept] = useState<KeptTap[]>(() => (deviceId ? readKept(deviceId) : []));
  const showKept = useCallback(() => setKept(deviceId ? readKept(deviceId) : []), [deviceId]);
  const waitingCount = kept.filter((tap) => !tap.stuck).length;
  // People whose kept tap has gone, until Eebra says how their day looks now
  const [justSent, setJustSent] = useState<readonly string[]>([]);
  const waitingStaff = useMemo(() => new Set([...kept.map((tap) => tap.staffId), ...justSent]), [kept, justSent]);
  const ready = load.phase === "ready";
  const sendingKept = useRef(false);
  useKioskHeadTags();
  useKioskShell();
  useStayOnKiosk(ready);
  useSelfUpdate(ready && screen.kind === "names");
  const wakeLockHeld = useWakeLock(ready);

  // A kiosk never has anyone signed in behind it, even if a sign out was cut off by a power cut
  useEffect(() => {
    if (!readKioskKey()) return;
    forgetWhoAmI();
    signOut().catch(() => undefined);
  }, []);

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
        const offset = me.serverTime ? Date.parse(me.serverTime) - Date.now() : 0;
        setClockOffset(offset);
        saveWall(deviceId, { me, offset });
        if (!sendingKept.current) setJustSent([]);
        setOffline(false);
        setLoad({ phase: "ready", me, key });
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        const refused = caught instanceof ApiRejection && (caught.statusCode === 401 || caught.statusCode === 403);
        // A kiosk already showing names keeps showing them through a short Wi-Fi drop
        setOffline(!refused);
        // One that starts again with no connection opens with the names from last time
        const last = refused ? null : readWall(deviceId);
        const usable = last && canKeep(last.me) ? last : null;
        setLoad((current) => {
          if (refused) return { phase: "refused" };
          if (current.phase === "ready") return current;
          return usable ? { phase: "ready", me: usable.me, key } : { phase: "offline" };
        });
        // Only on opening: a tablet that has been running has a newer one
        if (usable && loadedAt.current === 0) setClockOffset(usable.offset);
      });
    return () => {
      abandoned = true;
    };
  }, [attempt, deviceId]);

  // Keeps trying by itself after a drop, so nobody has to touch the tablet when the Wi-Fi comes back
  useEffect(() => {
    if (!offline) return;
    const again = () => setAttempt((n) => n + 1);
    const timer = window.setInterval(again, RETRY_MS);
    window.addEventListener("online", again);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", again);
    };
  }, [offline]);

  // Checked one at a time: a kept tap never goes while someone types a PIN or picks what to do
  const someoneAtPad = screen.kind === "pin" || screen.kind === "day";
  const padBusy = useRef(false);
  padBusy.current = someoneAtPad;
  // What is kept goes as soon as Eebra answers again, one at a time, and what has to wait is tried again
  const [sendAgain, setSendAgain] = useState(0);
  useEffect(() => {
    const key = readKioskKey();
    if (!ready || offline || waitingCount === 0 || someoneAtPad || !key || sendingKept.current) return;
    let timer = 0;
    const before = readKept(deviceId);
    sendingKept.current = true;
    void sendKept(deviceId, (tap) => sendHeldTap(key, tap), () => {
      setJustSent(before.map((tap) => tap.staffId));
      showKept();
    }, () => !padBusy.current).then((outcome) => {
      sendingKept.current = false;
      if (outcome !== "refused" && readKept(deviceId).length < before.length) setAttempt((n) => n + 1);
      if (outcome === "offline") setOffline(true);
      else if (outcome === "refused") setLoad({ phase: "refused" });
      else timer = window.setTimeout(() => setSendAgain((n) => n + 1), outcome === "later" ? RETRY_MS : 0);
    });
    return () => window.clearTimeout(timer);
    // waitingCount only as whether there is anything: the run under way looks at the list itself
  }, [ready, offline, waitingCount > 0, someoneAtPad, sendAgain, deviceId, showKept]);

  // The tablet notices its own Wi-Fi dropping, and the names are read again when it wakes from sleep
  useEffect(() => {
    if (!ready) return;
    const onDrop = () => setOffline(true);
    const onWake = () => {
      if (document.visibilityState === "visible") setAttempt((n) => n + 1);
      // Timers can stop while a tablet sleeps, so nobody's screen or PIN is left waiting for it to wake
      else setScreen((current) => (current.kind === "help" || current.kind === "leave" ? current : { kind: "names" }));
    };
    window.addEventListener("offline", onDrop);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      window.removeEventListener("offline", onDrop);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [ready]);

  const backToNames = useCallback(() => {
    setScreen({ kind: "names" });
    // Read the names again now and then, so new PINs appear and a switched off kiosk stops
    if (Date.now() - loadedAt.current > REFRESH_MS) setAttempt((n) => n + 1);
  }, []);

  // A kiosk resting on the names still reads them again every few minutes, so new PINs show and a kiosk
  // switched off stops
  useEffect(() => {
    if (!ready || screen.kind !== "names") return;
    const timer = window.setInterval(() => setAttempt((n) => n + 1), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [ready, screen.kind]);

  // Idle: any screen but the names goes back after a short while with no taps. The leave screen is a
  // manager typing a password, so it gets longer.
  useEffect(() => {
    if (screen.kind === "names") return;
    const wait = screen.kind === "done" || screen.kind === "kept" ? DONE_MS : screen.kind === "leave" || screen.kind === "help" ? IDLE_MS * 6 : IDLE_MS;
    let timer = window.setTimeout(backToNames, wait);
    const restart = () => {
      // The bar on the saved screen runs once, so its timer does too
      if (screen.kind === "done" || screen.kind === "kept") return;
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

  // Screen readers and keyboards start at the top of each new screen
  const task = useRef<HTMLElement>(null);
  useEffect(() => {
    const heading = task.current?.querySelector("h1");
    heading?.setAttribute("tabindex", "-1");
    heading?.focus({ preventScroll: true });
  }, [screen.kind]);

  const [sureForget, setSureForget] = useState(false);
  const forget = useCallback(() => {
    if (deviceId) forgetTablet(deviceId);
    clearKioskKey();
    window.location.replace("/login?next=/kiosks");
  }, [deviceId]);

  const onRefused = useCallback(() => {
    setLoad({ phase: "refused" });
    setScreen({ kind: "names" });
  }, []);

  if (load.phase !== "ready") {
    return (
      <main className="wall">
        <WallPanel />
        <section className="wallTask">
          <div className="wallBody">
            <div className="wallCentre">
              {load.phase === "loading" && <p className="wallSub">Loading the kiosk</p>}
              {load.phase === "none" && (
                <>
                  <h1 className="wallTitle">This tablet isn't a kiosk yet</h1>
                  <p className="wallSub">An owner or manager signs in here, then turns it into one on the Kiosk page</p>
                  <Link className="wallButton" to="/login?next=/kiosks">
                    Sign in to set it up
                  </Link>
                </>
              )}
              {load.phase === "refused" && (
                <>
                  <h1 className="wallTitle">This kiosk was switched off</h1>
                  <p className="wallSub">It can't clock anyone in. A manager can set it up again on the Kiosk page</p>
                  {kept.length > 0 && (
                    <div className="wallPaper">
                      <p className="wallNotice wallNotice-amber">These were never sent. Write them down, then a manager adds them on the Clock times page</p>
                      <KeptList zone={(readWall(deviceId)?.me.timeZone ?? null) as StoreTimeZone | null} taps={kept} />
                    </div>
                  )}
                  {sureForget && kept.length > 0 && <p className="wallProblem">Have you written them all down? They go for good</p>}
                  <button type="button" className="wallButton" onClick={() => (kept.length > 0 && !sureForget ? setSureForget(true) : forget())}>
                    {sureForget && kept.length > 0 ? "Yes, set it up again" : "Set it up again"}
                  </button>
                </>
              )}
              {load.phase === "offline" && (
                <>
                  <h1 className="wallTitle">No connection</h1>
                  <p className="wallSub">Check the Wi-Fi. This tablet keeps trying and opens by itself when it's back</p>
                  <button type="button" className="wallButton" onClick={() => setAttempt((n) => n + 1)}>
                    Try now
                  </button>
                </>
              )}
            </div>
          </div>
        </section>
      </main>
    );
  }

  const { me, key } = load;
  const zone = (me.timeZone as StoreTimeZone | null) ?? null;
  const showHelp = () => setScreen({ kind: "help" });
  const noConnection = () => setOffline(true);
  const keeps = canKeep(me);
  const lastKept = (staffId: string) => kept.filter((tap) => tap.staffId === staffId && !tap.stuck).at(-1) ?? null;
  async function keep(person: { staffId: string; displayName: string }, action: ClockAction, pin: string, atMillis: number, show = true): Promise<boolean> {
    const tap = await keepTap(deviceId, me, person, action, pin, atMillis);
    showKept();
    // One lost answer isn't an outage, so it's worth asking again straight away
    if (tap) setAttempt((n) => n + 1);
    if (tap && show) setScreen({ kind: "kept", tap });
    return tap !== null;
  }

  function body(): ReactNode {
    if (screen.kind === "help") return <WallHelp me={me} zone={zone} offset={clockOffset} wakeLockHeld={wakeLockHeld} kept={kept} onClose={backToNames} onLeave={() => setScreen({ kind: "leave" })} />;
    if (screen.kind === "leave") return <WallLeave me={me} waiting={kept.length} onClose={backToNames} />;
    if (!zone) {
      return (
        <div className="wallCentre">
          <h1 className="wallTitle">This store needs its state first</h1>
          <p className="wallSub">Without it the kiosk can't tell the local time, so nobody can clock in. The owner sets it on the Stores page</p>
          <button type="button" className="wallButton" onClick={() => setAttempt((n) => n + 1)}>
            Check again
          </button>
        </div>
      );
    }
    switch (screen.kind) {
      case "names":
        return <WallNames staff={me.staff} zone={zone} offset={clockOffset} readAt={me.serverTime ? Date.parse(me.serverTime) : 0} waitingStaff={waitingStaff} offline={offline} keeps={keeps} waiting={waitingCount} onPick={({ staffId, displayName }) => setScreen({ kind: "pin", staffId, displayName })} />;
      case "pin":
        return (
          <WallPin
            kioskKey={key}
            staffId={screen.staffId}
            displayName={screen.displayName}
            firstProblem={screen.problem ?? ""}
            onCancel={backToNames}
            onRefused={onRefused}
            onNoConnection={noConnection}
            onStatus={(pin, status) => setScreen({ kind: "day", pin, status })}
            keepNow={offline || lastKept(screen.staffId) !== null}
            onKeep={keeps ? (pin) => setScreen({ kind: "keep", pin, staffId: screen.staffId, displayName: screen.displayName }) : undefined}
          />
        );
      case "keep":
        return <WallKeep offline={offline} displayName={screen.displayName} waiting={lastKept(screen.staffId) !== null} onCancel={backToNames} onKeep={(action) => keep(screen, action, screen.pin, Date.now() + clockOffset)} />;
      case "kept":
        return <WallKept zone={zone} tap={screen.tap} onClose={backToNames} />;
      case "day":
        return (
          <WallDay
            kioskKey={key}
            zone={zone}
            offset={clockOffset}
            pin={screen.pin}
            status={screen.status}
            onCancel={backToNames}
            onRefused={onRefused}
            onNoConnection={noConnection}
            onDone={(done) => {
              setScreen({ kind: "done", done });
              // So the names are right again by the time this screen closes
              setAttempt((n) => n + 1);
            }}
            onInfo={(message) => {
              setScreen({ kind: "info", displayName: screen.status.displayName, message });
              setAttempt((n) => n + 1);
            }}
            onSavedLate={() => setAttempt((n) => n + 1)}
            onPinAgain={(problem) => setScreen({ kind: "pin", staffId: screen.status.staffId, displayName: screen.status.displayName, problem })}
            onKeep={keeps ? (action, atMillis, show) => keep(screen.status, action, screen.pin, atMillis, show) : undefined}
          />
        );
      case "done":
        return <WallDone zone={zone} done={screen.done} onClose={backToNames} />;
      case "info":
        return (
          <div className="wallCentre" role="status">
            <h1 className="wallTitle">{screen.displayName}</h1>
            <p className="wallInfo">{screen.message}</p>
            <button type="button" className="wallButton" onClick={backToNames}>
              Done
            </button>
          </div>
        );
    }
  }

  return (
    <main className="wall">
      <WallPanel storeName={me.storeName} zone={zone} offset={clockOffset} onHelp={screen.kind === "names" ? showHelp : undefined} />
      {/* A new key per screen, so each one starts scrolled to the top */}
      <section key={screen.kind} ref={task} className="wallTask" data-tone={screen.kind === "done" ? doneTone(screen.done) : screen.kind === "kept" ? tapSlot(screen.tap.action) : undefined}>
        <div className="wallBody">{body()}</div>
      </section>
    </main>
  );
}

const RESTART_MS = 10_000;

// A crash on a wall tablet would leave a blank screen until someone found a keyboard, so it says so and starts again
class WallCatch extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  private timer = 0;

  static getDerivedStateFromError() {
    return { broken: true };
  }

  override componentDidCatch(caught: unknown) {
    // Name only: nothing about the person at the tablet goes in the log
    console.error(`[kiosk] stopped: ${caught instanceof Error ? caught.name : "unknown"}`);
    this.timer = window.setTimeout(() => window.location.reload(), RESTART_MS);
  }

  override componentWillUnmount() {
    window.clearTimeout(this.timer);
  }

  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <main className="wall">
        <section className="wallTask">
          <div className="wallCentre">
            <h1 className="wallTitle">Something went wrong</h1>
            <p className="wallSub">The kiosk starts again by itself in a few seconds</p>
            <button type="button" className="wallButton" onClick={() => window.location.reload()}>
              Start again now
            </button>
          </div>
        </section>
      </main>
    );
  }
}

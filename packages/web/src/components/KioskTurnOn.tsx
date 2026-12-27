import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { signOut } from "aws-amplify/auth";
import { localMomentIn, parseKioskKey, storeTimeZone, tabletTimeWarning, zoneTimeWords } from "@eebra/core/kiosk";
import { formatClockTime } from "@eebra/core/shift-math";
import { createKiosk, forgetWhoAmI, revokeKiosk, type StoreView } from "../api-client";
import { forgetTablet } from "../kiosk/held-queue";
import { clearKioskKey, readKioskKey, saveKioskKey } from "../kiosk-key";
import { OwnerContact } from "./OwnerContact";
import "./kiosk-devices.css";

const LABEL_CEILING = 40;

// Opened from the home screen rather than inside a browser tab
function openedFullScreen(): boolean {
  const onIos = "standalone" in navigator && (navigator as { standalone?: boolean }).standalone === true;
  return onIos || window.matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches;
}

interface KioskTurnOnProps {
  store: StoreView;
  isOwner: boolean;
  ownerEmail: string | null;
}

// Turns the tablet this page is open on into the store's kiosk, after saying what time it will show
export function KioskTurnOn({ store, isOwner, ownerEmail }: KioskTurnOnProps) {
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  // Set at once, so two taps in the same instant still send one request
  const inFlight = useRef(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  const zone = storeTimeZone(store);
  if (!zone) {
    return (
      <p className="kioskWarning">
        {store.name} has no state set, so a kiosk couldn't tell the time there and nobody could clock in.{" "}
        {isOwner ? <Link to={`/stores?store=${store.storeId}`}>Set the state on the Stores page first</Link> : <OwnerContact ownerEmail={ownerEmail} task="to set the store's state first" />}
      </p>
    );
  }

  const timeWarning = tabletTimeWarning(store, -new Date(now).getTimezoneOffset(), now);
  const looksLikeComputer = !window.matchMedia("(any-pointer: coarse)").matches;

  async function handleTurnOn(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const cleanLabel = label.trim();
    if (!cleanLabel) {
      setProblem("Give this tablet a name, like Front counter iPad.");
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setProblem("");
    let made: Awaited<ReturnType<typeof createKiosk>>;
    try {
      made = await createKiosk(store.storeId, cleanLabel);
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : "Something went wrong.");
      inFlight.current = false;
      setSaving(false);
      return;
    }
    // A kiosk this tablet was before can never be used again once its key is replaced, so it is switched off
    const earlier = parseKioskKey(readKioskKey());
    if (earlier) {
      await revokeKiosk(earlier.storeId, earlier.deviceId).catch(() => undefined);
      forgetTablet(earlier.deviceId);
    }
    saveKioskKey(made.key);
    if (readKioskKey() !== made.key) {
      await revokeKiosk(store.storeId, made.kiosk.deviceId).catch(() => undefined);
      setProblem("This browser won't let Eebra remember the kiosk. Turn off private browsing, or allow storage for this site, and try again.");
      inFlight.current = false;
      setSaving(false);
      return;
    }
    try {
      await signOut();
    } catch {
      // Never leave a manager signed in behind a kiosk: undo it and say so
      clearKioskKey();
      await revokeKiosk(store.storeId, made.kiosk.deviceId).catch(() => undefined);
      setProblem("Couldn't sign you out, so kiosk mode wasn't turned on. Check the Wi-Fi and try again.");
      inFlight.current = false;
      setSaving(false);
      return;
    }
    forgetWhoAmI();
    // A full load so the sign in state starts clean, replacing this page so Back can't return to it
    window.location.replace("/kiosk");
  }

  return (
    <form className="kioskTurnOn" onSubmit={(event) => void handleTurnOn(event)} noValidate>
      {looksLikeComputer ? (
        <p className="kioskWarning">
          This looks like a computer. To set up the tablet, open <strong>{window.location.host}/kiosks</strong> on it and sign in there.
        </p>
      ) : (
        !openedFullScreen() && (
          <p className="fieldHint kioskPlain">
            For a full screen, add this page to the home screen first (Share, then Add to Home Screen on an iPad; the browser menu on Android). Open it from there and sign in again.
          </p>
        )
      )}
      <p className={timeWarning ? "kioskWarning" : "kioskPlain"} role={timeWarning ? "alert" : undefined}>
        {timeWarning ?? `The kiosk will show ${zoneTimeWords(zone)}, ${formatClockTime(localMomentIn(zone, now).time)} right now.`}
      </p>
      <div>
        <label className="fieldLabel" htmlFor="kioskLabel">
          Name for this tablet
        </label>
        <input
          id="kioskLabel"
          className="textField"
          type="text"
          placeholder="Front counter iPad"
          autoComplete="off"
          value={label}
          maxLength={LABEL_CEILING}
          onChange={(event) => setLabel(event.target.value)}
        />
        <p className="fieldHint">You'll be signed out here, and this device will only show the clock in screen for {store.name}</p>
      </div>
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
      <div>
        <button type="submit" className="primaryButton" disabled={saving}>
          {saving ? "Turning on" : timeWarning ? "Turn on kiosk mode anyway" : "Turn on kiosk mode"}
        </button>
      </div>
    </form>
  );
}

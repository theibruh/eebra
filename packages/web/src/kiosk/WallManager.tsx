import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { signIn, signOut } from "aws-amplify/auth";
import { localMomentIn, parseKioskKey, zoneTimeWords, type StoreTimeZone } from "@eebra/core/kiosk";
import { formatClockTime } from "@eebra/core/shift-math";
import { ApiRejection, fetchWhoAmI, forgetWhoAmI, revokeKiosk, type KioskMe } from "../api-client";
import { clearKioskKey, readKioskKey } from "../kiosk-key";
import { useSession } from "../session-keeper";
import { forgetTablet, type KeptTap } from "./held-queue";
import { KeptList } from "./WallKeep";
import { BackArrow } from "./WallPin";

interface WallHelpProps {
  me: KioskMe;
  zone: StoreTimeZone | null;
  offset: number;
  wakeLockHeld: boolean;
  kept: readonly KeptTap[];
  onClose: () => void;
  onLeave: () => void;
}

export function WallHelp({ me, zone, offset, wakeLockHeld, kept, onClose, onLeave }: WallHelpProps) {
  const now = Date.now();
  const tabletDiffers = zone !== null && localMomentIn(zone, now).offsetMinutes !== -new Date(now).getTimezoneOffset();
  return (
    <div className="wallPaper">
      <div className="wallHead">
        <h1 className="wallTitle">Kiosk help</h1>
        <button type="button" className="wallBack" onClick={onClose}>
          <BackArrow />
          Back
        </button>
      </div>
      <p>
        This tablet is "{me.label}" at {me.storeName}. Tap your name, type your PIN, then tap what you're doing. Forgot your PIN? Ask your manager for a new one. If you sign in to Eebra on your phone, you can choose one there under Settings.
      </p>
      {zone && tabletDiffers && (
        <p className="wallNotice wallNotice-amber">
          The kiosk shows {zoneTimeWords(zone)}, {formatClockTime(localMomentIn(zone, now + offset).time)}, because of the state this store is set to. The tablet itself is on a
          different time zone. If the store isn't there, tell the owner.
        </p>
      )}
      {kept.length > 0 && (
        <>
          <h2>Waiting to send</h2>
          <p>
            {kept.length === 1 ? "1 tap" : `${kept.length} taps`}, from {[...new Set(kept.map((tap) => tap.displayName))].join(", ")}. The times show in the Inbox once they're sent.
          </p>
          {kept.some((tap) => tap.stuck) && (
            <>
              <p>These can't be sent. Write them down, then a manager adds them on the Clock times page:</p>
              <KeptList zone={zone} taps={kept.filter((tap) => tap.stuck)} />
            </>
          )}
        </>
      )}
      <h2>The time</h2>
      <p>Times are saved from Eebra's own clock, so changing the tablet's clock does nothing. With no connection the tablet keeps the time itself, sends it later, and a manager checks it in the Inbox.</p>
      <h2>Lock the tablet to this screen</h2>
      <ul>
        <li>iPad: Settings, Accessibility, Guided Access. Turn it on and set a passcode. Open the kiosk, triple click the top or home button and tap Start.</li>
        <li>Android: search Settings for App pinning, turn it on, and turn on asking for the PIN to unpin. Open the kiosk, open recent apps, tap its icon and choose Pin.</li>
        <li>After a power cut, check that the lock is back on.</li>
      </ul>
      <h2>Full screen and always on</h2>
      <ul>
        <li>
          Add Eebra to the home screen from the Kiosk page, open it from there, and turn kiosk mode on inside it. On an iPad the home screen app doesn't share a kiosk turned on in
          Safari.
        </li>
        <li>
          {wakeLockHeld ? "Eebra is keeping the screen on right now. " : "This browser isn't keeping the screen on by itself. "}
          Set the tablet's Auto-Lock or screen timeout to Never as well, and keep it on its charger.
        </li>
      </ul>
      <h2>Lost or stolen tablet</h2>
      <p>A manager switches it off on the Kiosk page. It stops working at once.</p>
      <div className="wallAskButtons">
        <button type="button" className="wallButton" onClick={onClose}>
          Back to the kiosk
        </button>
        <button type="button" className="wallButton wallButton-plain" onClick={onLeave}>
          Leave kiosk mode
        </button>
      </div>
    </div>
  );
}

// Leaving needs a manager of this store or the owner of this business to sign in. The key is then
// forgotten on the tablet and the kiosk switched off, since nothing could use it again.
// waiting: taps that would be lost, since a kiosk that is switched off can't send them
export function WallLeave({ me, waiting, onClose }: { me: KioskMe; waiting: number; onClose: () => void }) {
  const navigate = useNavigate();
  const { recheck } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (waiting > 0) {
      setProblem(`${waiting === 1 ? "1 tap is" : `${waiting} taps are`} waiting to send and would be lost. Get the tablet back on the Wi-Fi and they go by themselves`);
      return;
    }
    setBusy(true);
    setProblem("");
    // Every way out of here but leaving for good signs the person out again, so nobody's session is left on the wall
    const signBackOut = async () => {
      await signOut().catch(() => undefined);
      forgetWhoAmI();
    };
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
      const sameBusiness = me.orgId === undefined || who.orgId === me.orgId;
      const allowed = sameBusiness && (who.role === "owner" || (who.role === "manager" && who.storeIds.includes(me.storeId)));
      if (!allowed) {
        await signOut().catch(() => undefined);
        forgetWhoAmI();
        setProblem("Only the owner or a manager of this store can leave kiosk mode");
        setBusy(false);
        return;
      }
      const deviceId = parseKioskKey(readKioskKey())?.deviceId;
      if (deviceId) {
        try {
          await revokeKiosk(me.storeId, deviceId);
        } catch {
          await signBackOut();
          setPassword("");
          setProblem("Couldn't switch the kiosk off. Check the Wi-Fi and try again");
          setBusy(false);
          return;
        }
      }
      if (deviceId) forgetTablet(deviceId);
      clearKioskKey();
      // The app still thinks nobody is signed in (kiosk mode began signed out), so without this the next page
      // would bounce to the sign in page while the manager's session sits there for anyone to walk into
      await recheck();
      navigate("/kiosks", { replace: true });
    } catch (caught) {
      await signBackOut();
      setPassword("");
      setBusy(false);
      const name = caught instanceof Error ? caught.name : "";
      if (name === "NotAuthorizedException" || name === "UserNotFoundException") setProblem("That email or password isn't right");
      else if (caught instanceof TypeError || (caught instanceof ApiRejection && caught.statusCode === 0)) setProblem("No connection. Check the Wi-Fi and try again");
      else setProblem("That didn't work. Try again");
    }
  }

  return (
    <form className="wallPaper" onSubmit={(event) => void handleSubmit(event)} autoComplete="off">
      <div className="wallHead">
        <h1 className="wallTitle">Leave kiosk mode</h1>
        <button type="button" className="wallBack" onClick={onClose} disabled={busy}>
          <BackArrow />
          Stay
        </button>
      </div>
      <p>The owner or a manager of {me.storeName} signs in to turn this tablet back into a normal Eebra screen. It also switches the kiosk off.</p>
      <label className="wallField">
        Email
        <input className="wallSearch" type="email" autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} required />
      </label>
      <label className="wallField">
        Password
        <input className="wallSearch" type="password" autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} required />
      </label>
      {problem && (
        <p className="wallProblem" role="alert">
          {problem}
        </p>
      )}
      <div className="wallAskButtons">
        <button type="submit" className="wallButton" disabled={busy}>
          {busy ? "Checking" : "Sign in and leave"}
        </button>
      </div>
      <p className="wallSub">Don't let the tablet save your password.</p>
    </form>
  );
}

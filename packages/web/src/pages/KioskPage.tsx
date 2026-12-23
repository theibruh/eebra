import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ApiRejection, fetchKioskMe, type KioskMe } from "../api-client";
import { clearKioskKey, readKioskKey } from "../kiosk-key";
import "./kiosk-page.css";

type KioskState =
  | { phase: "loading" }
  | { phase: "none" }
  | { phase: "ready"; me: KioskMe }
  | { phase: "refused" }
  | { phase: "offline" };

// The wall tablet screen. Public route: it has no sign in, only the kiosk's own key.
export function KioskPage() {
  const [state, setState] = useState<KioskState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const key = readKioskKey();
    if (!key) {
      setState({ phase: "none" });
      return;
    }
    let abandoned = false;
    setState({ phase: "loading" });
    fetchKioskMe(key)
      .then((me) => {
        if (!abandoned) setState({ phase: "ready", me });
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        const refused = caught instanceof ApiRejection && (caught.statusCode === 401 || caught.statusCode === 403);
        setState({ phase: refused ? "refused" : "offline" });
      });
    return () => {
      abandoned = true;
    };
  }, [attempt]);

  const forget = useCallback(() => {
    clearKioskKey();
    window.location.assign("/login");
  }, []);

  return (
    <main className="kioskScreen">
      {state.phase === "loading" && <p className="kioskNote">Loading</p>}

      {state.phase === "none" && (
        <>
          <h1 className="kioskHeading">This tablet isn't a kiosk</h1>
          <Link className="primaryButton kioskButton" to="/login">
            Sign in
          </Link>
        </>
      )}

      {state.phase === "ready" && (
        <>
          <h1 className="kioskHeading">{state.me.storeName}</h1>
          <p className="kioskReady">Kiosk ready</p>
          <p className="kioskNote">
            {state.me.staff.length === 1 ? "1 person can" : `${state.me.staff.length} people can`} clock in here
          </p>
          <p className="kioskNote">The clock in screen is being built</p>
        </>
      )}

      {state.phase === "refused" && (
        <>
          <h1 className="kioskHeading">This kiosk was switched off or its key is wrong</h1>
          <button type="button" className="primaryButton kioskButton" onClick={forget}>
            Forget this kiosk
          </button>
        </>
      )}

      {state.phase === "offline" && (
        <>
          <h1 className="kioskHeading">No connection</h1>
          <p className="kioskNote">Check the Wi-Fi and try again</p>
          <button type="button" className="primaryButton kioskButton" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </>
      )}
    </main>
  );
}

import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { finishXeroConnect, type XeroConnectionView } from "../api-client";
import { AppFrame } from "../components/AppFrame";
import { useOwnerStores } from "../hooks/use-owner-stores";
import "./stores-page.css";

// Where Xero sends the owner back to after signing in there. The code in the address is good for one use, so it is taken out
// of the address (and the browser's history) at once and sent to Eebra a single time.

let arrival: { code: string | null; state: string | null; error: string | null } | null = null;
let finishing: Promise<XeroConnectionView> | null = null;

function takeArrival() {
  const query = new URLSearchParams(window.location.search);
  if (query.has("code") || query.has("error")) {
    arrival = { code: query.get("code"), state: query.get("state"), error: query.get("error") };
    finishing = null;
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }
  return arrival;
}

export function XeroReturnPage() {
  const { profile, pickStore, phase } = useOwnerStores();
  const navigate = useNavigate();
  const [problem, setProblem] = useState("");
  const [came] = useState(takeArrival);
  const storeId = came?.state?.split(".")[0] ?? "";

  useEffect(() => {
    // The store is remembered for the person, so the profile has to be there first
    if (phase === "loading") return;
    if (!came || !came.code || !came.state) {
      setProblem(came?.error === "access_denied" ? "You didn't let Eebra in, so nothing was connected." : "Nothing came back from Xero, so nothing was connected.");
      return;
    }
    let abandoned = false;
    finishing ??= finishXeroConnect(storeId, came.code, came.state);
    finishing
      .then(() => {
        if (abandoned) return;
        arrival = null;
        pickStore(storeId);
        navigate("/xero", { replace: true });
      })
      .catch((caught: unknown) => {
        if (!abandoned) setProblem(caught instanceof Error ? caught.message : "Something went wrong.");
      });
    return () => {
      abandoned = true;
    };
  }, [came, storeId, phase, pickStore, navigate]);

  return (
    <AppFrame activeLabel="Xero" title="Xero" subtitle="" profile={profile}>
      {problem ? (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Xero isn't connected</h2>
          <p>{problem}</p>
          <Link to="/xero">Back to Xero</Link>
        </section>
      ) : (
        <p>Connecting to Xero</p>
      )}
    </AppFrame>
  );
}

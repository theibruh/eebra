import { useEffect, useState } from "react";
import { AppFrame } from "../components/AppFrame";
import { fetchWhoAmI, type WhoAmIPayload } from "../api-client";

type LoadPhase = "loading" | "ready" | "failed";

function capitalise(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export function DashboardPage() {
  const [loadPhase, setLoadPhase] = useState<LoadPhase>("loading");
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [failureText, setFailureText] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);

  useEffect(() => {
    let abandoned = false;
    setLoadPhase("loading");
    fetchWhoAmI()
      .then((payload) => {
        if (abandoned) return;
        setProfile(payload);
        setLoadPhase("ready");
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setFailureText(caught instanceof Error ? caught.message : "Something went wrong.");
        setLoadPhase("failed");
      });
    return () => {
      abandoned = true;
    };
  }, [attemptCount]);

  const initials = profile ? profile.email.slice(0, 2).toUpperCase() : "";

  // The header line stays quiet until the account loads, so the page only says "Loading" once, in the body
  const subtitle = profile ? `Signed in as ${profile.email}` : "";

  return (
    <AppFrame activeLabel="Dashboard" title="Dashboard" subtitle={subtitle} initials={initials}>
      {loadPhase === "loading" && <p>Loading your account</p>}

      {loadPhase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not reach your account</h2>
          <p>{failureText}</p>
          <p>If you just signed up, wait a few seconds for your organisation to be created, then try again.</p>
          <button type="button" className="secondaryButton" onClick={() => setAttemptCount((n) => n + 1)}>
            Try again
          </button>
        </section>
      )}

      {loadPhase === "ready" && profile && (
        <section className="readCard">
          <h2 className="cardTitle">Your account</h2>
          <dl className="detailList">
            <div><dt>Email</dt><dd>{profile.email}</dd></div>
            <div><dt>Role</dt><dd>{capitalise(profile.role)}</dd></div>
            <div><dt>Organisation ID</dt><dd>{profile.orgId}</dd></div>
            <div><dt>User ID</dt><dd>{profile.userId}</dd></div>
            <div>
              <dt>Stores</dt>
              <dd>{profile.storeIds.length === 0 ? "All stores" : profile.storeIds.join(", ")}</dd>
            </div>
          </dl>
          <p className="okLine">Connected to the Eebra API.</p>
        </section>
      )}
    </AppFrame>
  );
}
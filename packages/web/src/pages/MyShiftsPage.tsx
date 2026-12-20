import { useEffect, useState } from "react";
import { AppFrame } from "../components/AppFrame";
import { OwnerContact } from "../components/OwnerContact";
import { fetchWhoAmI, type WhoAmIPayload } from "../api-client";
import "./stores-page.css";

type LoadPhase = "loading" | "ready" | "failed";

// A staff member's own page. Today it says where they work; their published shifts come next
// (Ticket 7B push 3), then leave requests and availability.
export function MyShiftsPage() {
  const [loadPhase, setLoadPhase] = useState<LoadPhase>("loading");
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [failureText, setFailureText] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);

  useEffect(() => {
    let abandoned = false;
    setLoadPhase("loading");
    fetchWhoAmI()
      .then((who) => {
        if (abandoned) return;
        setProfile(who);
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

  const places = profile?.staffPlaces ?? [];

  // The header line stays quiet while loading, so the page only says "Loading" once, in the body
  let subtitle = "";
  if (loadPhase === "ready" && places.length > 0) {
    subtitle = places.length === 1 ? `At ${places[0]?.storeName ?? ""}` : `At ${places.length} stores`;
  }

  return (
    <AppFrame activeLabel="My shifts" title="My shifts" subtitle={subtitle} profile={profile}>
      {loadPhase === "loading" && <p>Loading your shifts</p>}

      {loadPhase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your shifts</h2>
          <p>{failureText}</p>
          <button type="button" className="secondaryButton" onClick={() => setAttemptCount((count) => count + 1)}>
            Try again
          </button>
        </section>
      )}

      {loadPhase === "ready" && places.length === 0 && (
        <section className="readCard">
          <h2 className="cardTitle">Not on a Staff list</h2>
          <p>
            You're not on any store's Staff list right now.{" "}
            <OwnerContact ownerEmail={profile?.ownerEmail} task="to add you" />.
          </p>
        </section>
      )}

      {loadPhase === "ready" &&
        places.map((place) => (
          <section key={`${place.storeId}|${place.staffId}`} className="readCard">
            <h2 className="cardTitle">{place.storeName}</h2>
            <p>You're on the Staff list as {place.fullName}.</p>
            <p>Your published shifts will show here soon.</p>
          </section>
        ))}
    </AppFrame>
  );
}

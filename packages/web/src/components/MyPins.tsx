import { useEffect, useState, type FormEvent } from "react";
import { fetchMyPins, saveMyPin, type MyPinPlace } from "../api-client";

// Choose your own kiosk PIN, on the Settings page. Shown to anyone on a Staff list, one row per store they work at.
// The PIN is on screen while it is typed, so a slip is seen, and never again once saved.

interface PinLoad {
  phase: "loading" | "ready" | "failed";
  places: MyPinPlace[];
}

function wordsOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong. Try again";
}

function setWords({ pin }: MyPinPlace): string {
  if (!pin) return "No PIN yet. You need one if this store uses the clock in tablet";
  const day = new Date(pin.setAt).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
  return `Last changed ${day} by ${pin.setByYou ? "you" : pin.setByEmail}`;
}

export function MyPins() {
  const [load, setLoad] = useState<PinLoad>({ phase: "loading", places: [] });
  const [attempt, setAttempt] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  // The store just saved for, and whether it was the first PIN there
  const [savedFor, setSavedFor] = useState<{ storeId: string; first: boolean } | null>(null);

  useEffect(() => {
    let abandoned = false;
    setLoad({ phase: "loading", places: [] });
    fetchMyPins()
      .then((places) => {
        if (!abandoned) setLoad({ phase: "ready", places });
      })
      .catch(() => {
        if (!abandoned) setLoad({ phase: "failed", places: [] });
      });
    return () => {
      abandoned = true;
    };
  }, [attempt]);

  function show(storeId: string | null) {
    // The form goes away with the keyboard's place in it, so go back to the button that opened it
    const from = openId;
    if (storeId === null && from) requestAnimationFrame(() => document.getElementById(`myPinButton-${from}`)?.focus());
    setOpenId(storeId);
    setDraft("");
    setProblem("");
    setSavedFor(null);
  }

  async function save(event: FormEvent, { storeId, pin: had }: MyPinPlace) {
    event.preventDefault();
    if (!/^\d{4,6}$/.test(draft)) {
      setProblem("A PIN is 4 to 6 digits");
      return;
    }
    setSaving(true);
    setProblem("");
    try {
      const changed = await saveMyPin(storeId, draft);
      setLoad((current) => ({ ...current, places: current.places.map((place) => (place.storeId === storeId ? changed : place)) }));
      // Before the focus goes back: a button still switched off can't take it
      setSaving(false);
      show(null);
      setSavedFor({ storeId, first: had === null });
    } catch (caught) {
      setProblem(wordsOf(caught));
    } finally {
      setSaving(false);
    }
  }

  // Not on any Staff list any more: there is no PIN to choose
  if (load.phase === "ready" && load.places.length === 0) return null;

  return (
    <section className="settingsCard" aria-labelledby="myPinsHeading">
      <h2 className="cardTitle" id="myPinsHeading">
        Your clock in PIN
      </h2>
      <p>You type it on the clock in tablet, if your work has one. Keep it to yourself.</p>
      {load.phase === "loading" && <p>Loading your PIN</p>}
      {load.phase === "failed" && (
        <p className="bannerProblem" role="alert">
          Could not load your PIN.{" "}
          <button type="button" className="linkButton" onClick={() => setAttempt((current) => current + 1)}>
            Try again
          </button>
        </p>
      )}
      {load.places.map((place) => (
        <div key={place.storeId}>
          <div className="settingsRow">
            <div className="settingsRowWords">
              <span>{place.storeName}</span>
              <small>{setWords(place)}</small>
            </div>
            {openId !== place.storeId && (
              <button id={`myPinButton-${place.storeId}`} type="button" className="secondaryButton" disabled={saving} onClick={() => show(place.storeId)}>
                {place.pin ? "Change PIN" : "Choose a PIN"}
                {load.places.length > 1 && <span className="visuallyHidden"> for {place.storeName}</span>}
              </button>
            )}
          </div>
          {savedFor?.storeId === place.storeId && (
            <p className="bannerNotice" role="status">
              Saved. {savedFor.first ? "Your name shows on the tablet within about 5 minutes." : "Use your new PIN from now on."} It won't be shown again, so if you forget it,
              choose another one here
            </p>
          )}
          {openId === place.storeId && (
            <form className="settingsForm" onSubmit={(event) => void save(event, place)} noValidate>
              <div>
                <label className="fieldLabel" htmlFor={`myPin-${place.storeId}`}>
                  New PIN
                </label>
                <input
                  id={`myPin-${place.storeId}`}
                  className="textField"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={6}
                  autoComplete="off"
                  aria-describedby={`myPinHint-${place.storeId}`}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value.replace(/\D/g, ""))}
                  autoFocus
                />
                <p className="fieldHint" id={`myPinHint-${place.storeId}`}>
                  4 to 6 digits. Not 1234, 1111 or a birth year
                </p>
              </div>
              {problem && (
                <p className="bannerProblem" role="alert">
                  {problem}
                </p>
              )}
              <div className="settingsButtons">
                <button type="submit" className="primaryButton" disabled={saving}>
                  {saving ? "Saving" : "Save PIN"}
                </button>
                <button type="button" className="secondaryButton" disabled={saving} onClick={() => show(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      ))}
    </section>
  );
}

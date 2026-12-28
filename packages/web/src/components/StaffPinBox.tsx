import { useState, type FormEvent } from "react";
import { clearPin, savePin, type PinInfo } from "../api-client";
import "./staff-pin-box.css";

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

interface StaffPinCellProps {
  // In the desktop table: only Set PIN for someone without one. Reset and Clear are on the person's own page.
  brief?: boolean;
  storeId: string;
  staffId: string;
  fullName: string;
  // Null when this person has no PIN yet
  info: PinInfo | null;
  // Called after a save (the new info) or a clear (null)
  onChange: (staffId: string, info: PinInfo | null) => void;
}

type Mode = "idle" | "editing" | "madeFor" | "confirmingClear";

// Kiosk PIN status and actions for one person, with the inline cream box for setting it.
// Used in the desktop table and on the person's own page.
export function StaffPinCell({ brief = false, storeId, staffId, fullName, info, onChange }: StaffPinCellProps) {
  const [mode, setMode] = useState<Mode>("idle");
  const [pinDraft, setPinDraft] = useState("");
  const [madePin, setMadePin] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const firstName = fullName.split(" ")[0] || fullName;

  function close() {
    setMode("idle");
    setPinDraft("");
    setMadePin("");
    setProblem("");
  }

  async function save(choice: { pin: string } | { generate: true }) {
    setBusy(true);
    setProblem("");
    try {
      const saved = await savePin(storeId, staffId, choice);
      const { pin, ...stored } = saved;
      onChange(staffId, stored);
      if (pin) {
        setMadePin(pin);
        setPinDraft("");
        setMode("madeFor");
      } else {
        close();
      }
    } catch (caught) {
      setProblem(describeFailure(caught));
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const typed = pinDraft.trim();
    if (!/^\d{4,6}$/.test(typed)) {
      setProblem("A PIN is 4 to 6 digits.");
      return;
    }
    void save({ pin: typed });
  }

  async function clear() {
    setBusy(true);
    setProblem("");
    try {
      await clearPin(storeId, staffId);
      onChange(staffId, null);
      close();
    } catch (caught) {
      setProblem(describeFailure(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="staffPinCell">
      {mode === "idle" && (
        <>
          {info ? (
            <span className="statusPill statusPill-active">Set</span>
          ) : (
            <span className="storeMutedCell">Not set</span>
          )}
          {brief && !info && (
            <button type="button" className="linkButton staffSignInAction" onClick={() => setMode("editing")}>
              Set PIN<span className="visuallyHidden"> for {fullName}</span>
            </button>
          )}
          {!brief && (
            <div className="staffPinActions">
              <button type="button" className="secondaryButton" onClick={() => setMode("editing")}>
                {info ? "Reset PIN" : "Set PIN"}
              </button>
              {info && (
                <button type="button" className="dangerButton" onClick={() => setMode("confirmingClear")}>
                  Clear
                </button>
              )}
            </div>
          )}
        </>
      )}

      {mode === "confirmingClear" && (
        <div className="staffPinActions">
          <span>Clear {firstName}'s PIN? They can't clock in until they have a new one. If they sign in to Eebra, they can choose one themselves.</span>
          <button type="button" className="dangerButtonFilled" disabled={busy} onClick={() => void clear()}>
            {busy ? "Clearing" : "Yes, clear"}
          </button>
          <button type="button" className="secondaryButton" disabled={busy} onClick={close}>
            Keep
          </button>
        </div>
      )}

      {mode === "editing" && (
        <form className="staffPinBox" onSubmit={handleSubmit} noValidate>
          <label className="fieldLabel" htmlFor={`pin-${staffId}`}>
            PIN for {firstName}
          </label>
          <input
            id={`pin-${staffId}`}
            className="textField"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={6}
            autoComplete="off"
            value={pinDraft}
            onChange={(event) => setPinDraft(event.target.value.replace(/\D/g, ""))}
            autoFocus
          />
          <p className="fieldHint">4 to 6 digits. Not 1234 or 1111.</p>
          <div className="staffPinActions">
            <button type="submit" className="primaryButton" disabled={busy}>
              {busy ? "Saving" : "Save PIN"}
            </button>
            <button type="button" className="secondaryButton" disabled={busy} onClick={() => void save({ generate: true })}>
              Make one for me
            </button>
            <button type="button" className="secondaryButton" disabled={busy} onClick={close}>
              Cancel
            </button>
          </div>
          {problem && (
            <p className="bannerProblem" role="alert">
              {problem}
            </p>
          )}
        </form>
      )}

      {mode === "madeFor" && (
        <div className="staffPinBox">
          <p className="staffPinMade">
            Tell {firstName} their PIN: <strong>{madePin}</strong>. It won't be shown again
          </p>
          <div className="staffPinActions">
            <button type="button" className="primaryButton" onClick={close}>
              Done
            </button>
          </div>
        </div>
      )}

      {mode !== "editing" && problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

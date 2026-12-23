import { useEffect, useState, type FormEvent } from "react";
import { signOut } from "aws-amplify/auth";
import { createKiosk, fetchKiosks, forgetWhoAmI, revokeKiosk, type KioskView } from "../api-client";
import { saveKioskKey } from "../kiosk-key";
import "./kiosk-devices.css";

const LABEL_CEILING = 40;

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function shortDate(isoStamp: string): string {
  return new Date(isoStamp).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}

function lastUsedWords(isoStamp: string | null): string {
  if (!isoStamp) return "Not used yet";
  const minutes = Math.max(0, Math.round((Date.now() - new Date(isoStamp).getTime()) / 60000));
  if (minutes < 1) return "Last used just now";
  if (minutes < 60) return `Last used ${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Last used ${hours} hour${hours === 1 ? "" : "s"} ago`;
  return `Last used ${shortDate(isoStamp)}`;
}

interface KioskDevicesProps {
  storeId: string;
  storeName: string;
}

// The kiosk devices of one store: list, switch off, and turn this tablet into a kiosk
export function KioskDevices({ storeId, storeName }: KioskDevicesProps) {
  const [kiosks, setKiosks] = useState<KioskView[] | null>(null);
  const [problem, setProblem] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [labelDraft, setLabelDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingOffId, setPendingOffId] = useState<string | null>(null);
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  useEffect(() => {
    let abandoned = false;
    fetchKiosks(storeId)
      .then((rows) => {
        if (!abandoned) setKiosks(rows);
      })
      .catch((caught: unknown) => {
        if (!abandoned) {
          setKiosks([]);
          setProblem(describeFailure(caught));
        }
      });
    return () => {
      abandoned = true;
    };
  }, [storeId]);

  async function handleTurnOn(event: FormEvent) {
    event.preventDefault();
    const label = labelDraft.trim();
    if (!label) {
      setProblem("Give this tablet a name, like Front counter iPad.");
      return;
    }
    setSaving(true);
    setProblem("");
    try {
      const made = await createKiosk(storeId, label);
      saveKioskKey(made.key);
      await signOut();
      forgetWhoAmI();
      // A full reload so the sign in state starts clean on the kiosk screen
      window.location.assign("/kiosk");
    } catch (caught) {
      setProblem(describeFailure(caught));
      setSaving(false);
    }
  }

  async function handleSwitchOff(deviceId: string) {
    setSwitchingId(deviceId);
    setProblem("");
    try {
      const updated = await revokeKiosk(storeId, deviceId);
      setKiosks((current) => (current ?? []).map((row) => (row.deviceId === deviceId ? updated : row)));
      setPendingOffId(null);
    } catch (caught) {
      setProblem(describeFailure(caught));
    } finally {
      setSwitchingId(null);
    }
  }

  return (
    <div className="kioskDevices">
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}

      {kiosks === null && <p className="fieldHint">Loading your kiosks</p>}

      {kiosks !== null && kiosks.length === 0 && !formOpen && (
        <p className="fieldHint">No kiosks yet. A kiosk is a tablet on the wall where staff clock in with a PIN.</p>
      )}

      {kiosks !== null && kiosks.length > 0 && (
        <div className="kioskList">
          {kiosks.map((row) => {
            const off = row.revokedAt !== null;
            return (
              <article key={row.deviceId} className="kioskCard" aria-label={row.label}>
                <div className="kioskCardTop">
                  <div>
                    <p className="kioskLabel">{row.label}</p>
                    <p className="fieldHint">
                      Added {shortDate(row.createdAt)} by {row.createdByEmail}
                    </p>
                    <p className="fieldHint">
                      {off
                        ? `Switched off ${shortDate(row.revokedAt as string)}${row.revokedByEmail ? ` by ${row.revokedByEmail}` : ""}`
                        : lastUsedWords(row.lastSeenAt)}
                    </p>
                  </div>
                  <span className={off ? "statusPill kioskPillOff" : "statusPill statusPill-active"}>
                    {off ? "Switched off" : "Active"}
                  </span>
                </div>
                {!off && (
                  <div className="kioskCardActions">
                    {pendingOffId === row.deviceId ? (
                      <>
                        <span>Switch off this kiosk?</span>
                        <button
                          type="button"
                          className="dangerButtonFilled"
                          disabled={switchingId === row.deviceId}
                          onClick={() => void handleSwitchOff(row.deviceId)}
                        >
                          {switchingId === row.deviceId ? "Switching off" : "Yes, switch off"}
                        </button>
                        <button
                          type="button"
                          className="secondaryButton"
                          disabled={switchingId === row.deviceId}
                          onClick={() => setPendingOffId(null)}
                        >
                          Keep
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="dangerButton"
                        onClick={() => {
                          setProblem("");
                          setPendingOffId(row.deviceId);
                        }}
                      >
                        Switch off
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {formOpen ? (
        <form className="storeFormCard inviteCard" onSubmit={(event) => void handleTurnOn(event)} noValidate>
          <h3 className="cardTitle">Turn this tablet into a kiosk</h3>
          <div>
            <label className="fieldLabel" htmlFor={`kioskLabel-${storeId}`}>
              Name for this tablet
            </label>
            <input
              id={`kioskLabel-${storeId}`}
              className="textField"
              type="text"
              placeholder="Front counter iPad"
              value={labelDraft}
              maxLength={LABEL_CEILING}
              onChange={(event) => setLabelDraft(event.target.value)}
              autoFocus
            />
            <p className="fieldHint">
              You'll be signed out on this tablet, and it will only show the clock in screen for {storeName}
            </p>
          </div>
          <div className="storeFormActions">
            <button type="submit" className="primaryButton" disabled={saving}>
              {saving ? "Turning on" : "Turn on kiosk mode"}
            </button>
            <button
              type="button"
              className="secondaryButton"
              disabled={saving}
              onClick={() => {
                setFormOpen(false);
                setProblem("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div>
          <button
            type="button"
            className="secondaryButton"
            onClick={() => {
              setProblem("");
              setFormOpen(true);
            }}
          >
            Turn this tablet into a kiosk
          </button>
        </div>
      )}
    </div>
  );
}

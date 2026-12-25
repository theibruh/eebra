import { useEffect, useState } from "react";
import { fetchKiosks, revokeKiosk, type KioskView } from "../api-client";
import "./kiosk-devices.css";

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
}

// The kiosk devices of one store: when each was last used, and switching one off
export function KioskDevices({ storeId }: KioskDevicesProps) {
  const [kiosks, setKiosks] = useState<KioskView[] | null>(null);
  const [problem, setProblem] = useState("");
  const [pendingOffId, setPendingOffId] = useState<string | null>(null);
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  // The list itself didn't load, so nothing can be said about which kiosks there are
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let abandoned = false;
    fetchKiosks(storeId)
      .then((rows) => {
        if (!abandoned) setKiosks(rows);
      })
      .catch((caught: unknown) => {
        if (!abandoned) {
          setLoadFailed(true);
          setProblem(describeFailure(caught));
        }
      });
    return () => {
      abandoned = true;
    };
  }, [storeId, attempt]);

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

      {kiosks === null && !loadFailed && <p className="fieldHint">Loading your kiosks</p>}
      {loadFailed && (
        <button
          type="button"
          className="secondaryButton"
          onClick={() => {
            setLoadFailed(false);
            setProblem("");
            setAttempt((count) => count + 1);
          }}
        >
          Try again
        </button>
      )}

      {kiosks !== null && kiosks.length === 0 && !problem && (
        <p className="kioskPlain">None yet. Once a tablet is turned into a kiosk it shows here, and you can switch it off from anywhere.</p>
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
    </div>
  );
}

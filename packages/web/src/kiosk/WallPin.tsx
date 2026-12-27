import { useEffect, useRef, useState } from "react";
import { KioskRejection, fetchKioskStatus, isNoAnswer, type KioskStatus } from "../api-client";
import { useStillShowing } from "./kiosk-hooks";

const PAD_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

interface WallPinProps {
  kioskKey: string;
  staffId: string;
  displayName: string;
  firstProblem: string;
  onCancel: () => void;
  onRefused: () => void;
  onNoConnection: () => void;
  onStatus: (pin: string, status: KioskStatus) => void;
  // Known to have no connection, or this person has taps waiting that must go first: nothing is asked of Eebra
  keepNow: boolean;
  // Missing when this tablet can't keep a tap
  onKeep?: (pin: string) => void;
}

export function WallPin({ kioskKey, staffId, displayName, firstProblem, onCancel, onRefused, onNoConnection, onStatus, keepNow, onKeep }: WallPinProps) {
  const [pin, setPin] = useState("");
  const [problem, setProblem] = useState(firstProblem);
  const [sending, setSending] = useState(false);
  const showing = useStillShowing();
  // Set at once, so two taps in the same instant still send one request
  const inFlight = useRef(false);

  const press = (digit: string) => {
    setProblem("");
    setPin((current) => (current.length >= 6 ? current : current + digit));
  };

  async function submit() {
    if (pin.length < 4 || inFlight.current) return;
    if (keepNow && onKeep) {
      onKeep(pin);
      return;
    }
    inFlight.current = true;
    setSending(true);
    setProblem("");
    try {
      const status = await fetchKioskStatus(kioskKey, staffId, pin);
      if (showing.current) onStatus(pin, status);
    } catch (caught) {
      if (!showing.current) return;
      if (isNoAnswer(caught) && onKeep) {
        onNoConnection();
        onKeep(pin);
        return;
      }
      inFlight.current = false;
      setPin("");
      setSending(false);
      if (caught instanceof KioskRejection && caught.statusCode === 401) {
        onRefused();
        return;
      }
      if (caught instanceof KioskRejection && caught.statusCode === 0) {
        onNoConnection();
        setProblem("No connection. Check the Wi-Fi and try again");
        return;
      }
      setProblem(caught instanceof Error ? caught.message : "That didn't work. Try again");
    }
  }

  // A keyboard works too, for tablets with one attached
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (!/^[0-9]$/.test(event.key) && !["Backspace", "Enter", "Escape"].includes(event.key)) return;
      event.preventDefault();
      if (sending) return;
      if (/^[0-9]$/.test(event.key)) press(event.key);
      else if (event.key === "Backspace") setPin((current) => current.slice(0, -1));
      else if (event.key === "Enter") void submit();
      else onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <>
      <div className="wallHead">
        <button type="button" className="wallBack" onClick={onCancel} disabled={sending}>
          <BackArrow />
          Not you?
        </button>
      </div>
      <div className="wallPin">
        <div className="wallPinTop">
          <h1 className="wallTitle">Hi {displayName}</h1>
          <p className="wallSub">Type your PIN</p>
          <div className="wallDots" role="status" aria-label={`${pin.length} digits typed`}>
            {Array.from({ length: Math.max(4, pin.length) }, (_, index) => (
              <span key={index} className={index < pin.length ? "wallDot wallDot-on" : "wallDot"} />
            ))}
          </div>
        </div>
        {problem && (
          <p className="wallProblem" role="alert">
            {problem}
          </p>
        )}
        <div className="wallPad" role="group" aria-label="PIN pad">
          {PAD_KEYS.map((digit) => (
            <button key={digit} type="button" className="wallKey" onClick={() => press(digit)} disabled={sending}>
              {digit}
            </button>
          ))}
          <button type="button" className="wallKey wallKey-quiet" onClick={() => setPin((current) => current.slice(0, -1))} disabled={sending || pin.length === 0}>
            Delete
          </button>
          <button type="button" className="wallKey" onClick={() => press("0")} disabled={sending}>
            0
          </button>
          <button type="button" className="wallKey wallKey-go" onClick={() => void submit()} disabled={sending || pin.length < 4}>
            {sending ? "Checking" : "Go"}
          </button>
        </div>
      </div>
    </>
  );
}

export function BackArrow() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 5l-7 7 7 7" />
    </svg>
  );
}

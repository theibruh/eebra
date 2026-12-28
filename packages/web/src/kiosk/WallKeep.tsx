import { useRef, useState } from "react";
import type { ClockAction } from "@eebra/core/clock-times";
import { TAP_NAMES } from "@eebra/core/held-taps";
import type { StoreTimeZone } from "@eebra/core/kiosk";
import type { KeptTap } from "./held-queue";
import { SlotIcon, storeTime, type SlotName } from "./WallPanel";
import { WallAsk, askWords } from "./WallDay";
import { BackArrow } from "./WallPin";

const CHOICES: { action: ClockAction; slot: SlotName; note: string }[] = [
  { action: "clockIn", slot: "start", note: "You're starting now" },
  { action: "mealStart", slot: "meal", note: "Unpaid" },
  { action: "restStart", slot: "rest", note: "Paid" },
  { action: "breakEnd", slot: "start", note: "Back to work" },
  { action: "clockOut", slot: "end", note: "You're finishing now" },
];

export const tapSlot = (action: ClockAction): SlotName => CHOICES.find((choice) => choice.action === action)!.slot;

interface WallKeepProps {
  displayName: string;
  offline: boolean;
  // Something tapped under this name is still waiting here. Never says what: any PIN opens this screen with no connection.
  waiting: boolean;
  onCancel: () => void;
  // False when the tablet couldn't keep it
  onKeep: (action: ClockAction) => Promise<boolean>;
}

// With no connection the tablet can't know whether they're clocked in, so it asks what they're doing and keeps that
export function WallKeep({ displayName, offline, waiting, onCancel, onKeep }: WallKeepProps) {
  const [problem, setProblem] = useState("");
  const [keeping, setKeeping] = useState(false);
  // Asks once, the same as with a connection
  const [asking, setAsking] = useState<ClockAction | null>(null);
  const inFlight = useRef(false);

  async function keep(action: ClockAction) {
    if (inFlight.current) return;
    inFlight.current = true;
    setKeeping(true);
    if (await onKeep(action)) return;
    inFlight.current = false;
    setKeeping(false);
    setAsking(null);
    setProblem("This tablet couldn't keep that. Write your time down and tell your manager");
  }

  return (
    <>
      <div className="wallHead">
        <div>
          <h1 className="wallTitle">Hi {displayName}</h1>
          <p className="wallSub">{offline ? "No connection right now" : "Your last tap is still being sent"}. This tablet keeps your time and sends it later</p>
        </div>
        <button type="button" className="wallBack" onClick={onCancel} disabled={keeping}>
          <BackArrow />
          Not you?
        </button>
      </div>
      {waiting && <p className="wallNotice">A tap under this name is already kept. If that was you, don't tap it again</p>}
      {problem && (
        <p className="wallProblem" role="alert">
          {problem}
        </p>
      )}
      {asking ? (
        <WallAsk {...askWords(asking)} saving={keeping} onYes={() => void keep(asking)} onNo={() => setAsking(null)} />
      ) : (
        <div className="wallSlots wallSlots-keep">
          {CHOICES.map(({ action, slot, note }) => (
              <button key={action} type="button" className={`wallSlot wallSlot-${slot}${action === "breakEnd" ? " wallSlot-back" : ""}`} disabled={keeping} onClick={() => setAsking(action)}>
                <SlotIcon name={slot} />
                <span className="wallSlotWords">
                  <span className="wallSlotName">{TAP_NAMES[action]}</span>
                  <span className="wallSlotNote">{note}</span>
                </span>
              </button>
          ))}
        </div>
      )}
    </>
  );
}

export function WallKept({ zone, tap, onClose }: { zone: StoreTimeZone; tap: KeptTap; onClose: () => void }) {
  return (
    <div className="wallDone" role="status">
      <svg className="wallTick" viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="50" />
        <path d="M50 26v26l16 10" />
      </svg>
      <div>
        <h1 className="wallSub wallDoneTitle">{TAP_NAMES[tap.action]}, kept on this tablet at</h1>
        <p className="wallDoneTime">{storeTime(zone, tap.at)}</p>
      </div>
      <p className="wallTitle wallFarewell">Waiting to send, {tap.displayName}</p>
      <p className="wallSub">It goes by itself when the connection is back. You don't need to tap again. Your manager checks the time</p>
      <div className="wallDoneFoot">
        <button type="button" className="wallButton" onClick={onClose}>
          Done
        </button>
        <div className="wallFuse" aria-hidden="true">
          <span />
        </div>
      </div>
    </div>
  );
}

// Who tapped what, for a manager standing at the tablet
export function KeptList({ zone, taps }: { zone: StoreTimeZone | null; taps: readonly KeptTap[] }) {
  // With no store zone to hand, the tablet's own
  const words = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", ...(zone ? { timeZone: zone } : {}) });
  return (
    <ul>
      {taps.map((tap) => (
        <li key={tap.tapId}>
          {tap.displayName}: {TAP_NAMES[tap.action]}, {words.format(new Date(tap.at))}
          {tap.stuck ? ". This one can't be sent, so a manager adds it on the Clock times page" : ""}
        </li>
      ))}
    </ul>
  );
}

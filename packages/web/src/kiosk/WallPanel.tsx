import { useEffect, useState, type CSSProperties } from "react";
import { localMomentIn, zoneTimeWords, type StoreTimeZone } from "@eebra/core/kiosk";
import { formatClockTime } from "@eebra/core/shift-math";
import { Wordmark } from "../components/Wordmark";

// "8:51am" in the store's own time
export function storeTime(zone: StoreTimeZone, iso: string): string {
  return formatClockTime(localMomentIn(zone, Date.parse(iso)).time);
}

// Eebra's time once a second, right on the tick
export function useEebraNow(offset: number): number {
  const [now, setNow] = useState(() => Date.now() + offset);
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      const next = Date.now() + offset;
      setNow(next);
      timer = window.setTimeout(tick, 1000 - (next % 1000) + 5);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [offset]);
  return now;
}

function dateWords(date: string, long: boolean): string {
  const options: Intl.DateTimeFormatOptions = long
    ? { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }
    : { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" };
  return new Intl.DateTimeFormat("en-AU", options).format(new Date(`${date}T00:00:00Z`)).replace(",", "");
}

// The store's time on Eebra's clock, with the seconds and the city it belongs to
function WallClock({ zone, offset }: { zone: StoreTimeZone; offset: number }) {
  const now = useEebraNow(offset);
  const local = localMomentIn(zone, now);
  const words = formatClockTime(local.time);
  const seconds = Math.floor(now / 1000) % 60;
  return (
    <div className="wallTimeBlock">
      <p className="wallClock" role="timer" aria-live="off" aria-label={`${words}, ${zoneTimeWords(zone)}`}>
        <span>{words.slice(0, -2)}</span>
        <span className="wallClockSide">
          <span className="wallSeconds">{String(seconds).padStart(2, "0")}</span>
          <span>{words.slice(-2)}</span>
        </span>
      </p>
      <div className="wallTicks" style={{ "--wall-sec": seconds + 1 } as CSSProperties} aria-hidden="true" />
      <div className="wallWhen">
        <p className="wallDate">
          <span className="wallDateLong">{dateWords(local.date, true)}</span>
          <span className="wallDateShort" aria-hidden="true">
            {dateWords(local.date, false)}
          </span>
        </p>
        <p className="wallCity">{zoneTimeWords(zone)}</p>
      </div>
    </div>
  );
}

interface WallPanelProps {
  // Both missing until the tablet knows its store
  storeName?: string;
  zone?: StoreTimeZone | null;
  offset?: number;
  onHelp?: () => void;
}

// The teal side: logo, clock and store. It stays put while the other side changes.
export function WallPanel({ storeName, zone, offset = 0, onHelp }: WallPanelProps) {
  return (
    <header className="wallPanel">
      <svg className="wallStripes" viewBox="0 0 600 600" fill="none" stroke="currentColor" aria-hidden="true">
        <circle cx="330" cy="330" r="60" strokeWidth="44" />
        <path d="M330 188a142 142 0 1 1-120 66" strokeWidth="30" />
        <path d="M118 226a236 236 0 1 1-20 60" strokeWidth="42" />
        <path d="M330 22a308 308 0 0 1 270 160" strokeWidth="26" />
        <path d="M34 420a308 308 0 0 1 220-390" strokeWidth="34" />
      </svg>
      <div className="wallPanelTop">
        <div className="wallLogo">
          <Wordmark sizePx={64} tone="onTeal" />
        </div>
      </div>
      {zone ? <WallClock zone={zone} offset={offset} /> : <div className="wallTimeBlock" />}
      <div className="wallPanelFoot">
        <p className="wallStore">{storeName ?? ""}</p>
        {onHelp && (
          <button type="button" className="wallHelp" onClick={onHelp}>
            Help
          </button>
        )}
      </div>
    </header>
  );
}

export type SlotName = "start" | "meal" | "rest" | "end";

// A door in, a knife and fork, a cup and a door out, drawn for the four slots
export function SlotIcon({ name }: { name: SlotName }) {
  return (
    <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {name === "start" && (
        <>
          <path d="M14 6h20v36H14" />
          <path d="M4 24h22M18 16l8 8-8 8" />
        </>
      )}
      {name === "meal" && (
        <>
          <path d="M12 6v13a5 5 0 0 0 10 0V6M17 24v18M17 6v10" />
          <path d="M36 6c-5 2-7 9-7 15 0 3 2 5 7 5M36 6v36" />
        </>
      )}
      {name === "rest" && (
        <>
          <path d="M8 18h26v12a10 10 0 0 1-10 10h-6A10 10 0 0 1 8 30z" />
          <path d="M34 21h3a5 5 0 0 1 0 11h-3" />
          <path d="M16 6c-2 3 2 4 0 7M25 6c-2 3 2 4 0 7" />
        </>
      )}
      {name === "end" && (
        <>
          <path d="M26 6H10v36h16" />
          <path d="M20 24h22M34 16l8 8-8 8" />
        </>
      )}
    </svg>
  );
}

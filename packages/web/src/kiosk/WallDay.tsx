import { useEffect, useRef, useState } from "react";
import { BREAK_CEILINGS, longRestBreakMinutes, oddMealBreaks } from "@eebra/core/clock-times";
import type { StoreTimeZone } from "@eebra/core/kiosk";
import { breakCountdown, breakEndsAt, plannedBreakReminder, shiftEndCountdown, shiftStartCountdown, type Countdown } from "@eebra/core/kiosk-countdown";
import { breaksInWords } from "@eebra/core/shift-breaks";
import { formatClockTime, formatDuration } from "@eebra/core/shift-math";
import { KioskRejection, isNoAnswer, sendKioskClock, type KioskClockAction, type KioskClockDone, type KioskClockSummary, type KioskStatus } from "../api-client";
import { useStillShowing } from "./kiosk-hooks";
import { SlotIcon, storeTime, useEebraNow, type SlotName } from "./WallPanel";
import { BackArrow } from "./WallPin";

// The tap may have reached Eebra before the Wi-Fi dropped, so these never say it wasn't saved. Tapping again is
// safe: a move already saved comes back as "You're already clocked in, since 8:51am".
const NO_CONNECTION: Record<KioskClockAction, string> = {
  clockIn: "No connection. Your start might not have saved. Tap again to check",
  mealStart: "No connection. Your break might not have saved. Tap again to check",
  restStart: "No connection. Your break might not have saved. Tap again to check",
  breakEnd: "No connection. Your break might not have saved. Tap again to check",
  clockOut: "No connection. Your finish might not have saved. Tap again to check",
};

type SavedBreak = KioskClockSummary["breaks"][number];

function openBreakOf(open: KioskClockSummary | null): SavedBreak | null {
  const last = open?.breaks[open.breaks.length - 1];
  return last && last.endAt === null ? last : null;
}

function breakMinutes(piece: SavedBreak, now: number): number {
  return Math.max(0, Math.floor(((piece.endAt ? Date.parse(piece.endAt) : now) - Date.parse(piece.startAt)) / 60000));
}

// "Meal 31m, rest 10m"
function breaksSoFar(breaks: SavedBreak[], now: number): string {
  const finished = breaks.filter((piece) => piece.endAt !== null);
  const parts: string[] = [];
  for (const [kind, word] of [["meal", "Meal"], ["rest", "Rest"], [undefined, "Break"]] as const) {
    const mine = finished.filter((piece) => piece.kind === kind);
    if (mine.length > 0) parts.push(`${word} ${formatDuration(mine.reduce((sum, piece) => sum + breakMinutes(piece, now), 0))}`);
  }
  if (parts.length > 0) return parts.join(", ");
  return breaks.some((pause) => pause.endAt === null) ? "On your first now" : "None yet";
}

// "12:34", or "1:02:34" past an hour
function timerWords(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const two = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  return hours > 0 ? `${hours}:${two(minutes)}:${two(total % 60)}` : `${minutes}:${two(total % 60)}`;
}

// How long the break they're on is, or null when the kiosk can't say (a break from before it asked which kind it was)
function breakLengthOf(open: KioskClockSummary | null, piece: SavedBreak | null): number | null {
  return (piece?.kind && open?.breakMinutes?.[piece.kind]) || null;
}

// What time is left, the most pressing first: the break they're on, then the shift
function countdownsFor(status: KioskStatus, now: number): Countdown[] {
  const { open, shift } = status;
  const lines: Countdown[] = [];
  const running = openBreakOf(open);
  const length = breakLengthOf(open, running);
  if (running?.kind && length !== null) lines.push(breakCountdown(running.kind, running.startAt, length, now));
  // The breaks planned for the shift matched at clock in, once one is close. Not while they're on a break already
  if (open && !running && shift) {
    const had = (kind: "meal" | "rest") => open.breaks.filter((piece) => piece.kind === kind).length;
    const planned = plannedBreakReminder({ ...shift, breaks: open.rostered?.breaks ?? shift.breaks }, { meal: had("meal"), rest: had("rest") }, now);
    if (planned) lines.push(planned);
  }
  if (shift) lines.push(open ? shiftEndCountdown(shift.endAt, now) : shiftStartCountdown(shift.startAt, now));
  return lines;
}

// The shift, the time worked and the breaks, with one bar of the whole shift
function DaySoFar({ zone, status, now }: { zone: StoreTimeZone; status: KioskStatus; now: number }) {
  const { open, shift } = status;
  // The shift matched at clock in is the one being worked, whatever the roster says since
  const words = open ? open.rostered : (shift ?? status.laterToday);
  const planned = open ? open.rostered : shift;
  const plannedWords = planned?.breaks && planned.breaks.length > 0 ? breaksInWords({ ...planned, unpaidBreakMinutes: 0 }) : "";
  const inAt = open ? Date.parse(open.inAt) : null;
  const from = Math.min(shift ? Date.parse(shift.startAt) : (inAt ?? now), inAt ?? Infinity);
  const to = Math.max(shift ? Date.parse(shift.endAt) : now, open ? now : 0);
  const span = Math.max(to - from, 60000);
  const spot = (startMillis: number, endMillis: number) => ({ left: `${((startMillis - from) / span) * 100}%`, width: `${((endMillis - startMillis) / span) * 100}%` });
  return (
    <div className="wallDay">
      <dl className="wallFacts">
        <div>
          <dt>Your shift</dt>
          <dd>{words ? `${formatClockTime(words.startTime)} to ${formatClockTime(words.endTime)}` : "Not on the roster"}</dd>
        </div>
        <div>
          <dt>Worked so far</dt>
          <dd>{open ? formatDuration(open.workedMinutes) : "Not started"}</dd>
        </div>
        <div>
          <dt>Breaks</dt>
          <dd>
            {open ? breaksSoFar(open.breaks, now) : shift && shift.unpaidBreakMinutes > 0 ? `${formatDuration(shift.unpaidBreakMinutes)} meal planned` : "None yet"}
          </dd>
        </div>
      </dl>
      {plannedWords !== "" && <p className="wallPlanned">Planned breaks: {plannedWords}</p>}
      {(shift || open) && (
        <div>
          <div className="wallBar" aria-hidden="true">
            {open && inAt !== null && <span className="wallBar-worked" style={spot(inAt, now)} />}
            {open?.breaks.map((piece) => (
              <span key={piece.startAt} className={piece.kind === "rest" ? "wallBar-rest" : "wallBar-meal"} style={spot(Date.parse(piece.startAt), piece.endAt ? Date.parse(piece.endAt) : now)} />
            ))}
          </div>
          <p className="wallBarEnds">
            <span>{storeTime(zone, new Date(from).toISOString())}</span>
            <span>{shift || !open ? storeTime(zone, new Date(to).toISOString()) : "Now"}</span>
          </p>
        </div>
      )}
    </div>
  );
}

interface SlotLook {
  title: string;
  note: string;
  // Null means it can't be tapped right now, and the note says why
  action: KioskClockAction | null;
  // When the break it is timing began, and when it should end if the kiosk knows
  since?: string;
  until?: string;
}

function slotLooks(zone: StoreTimeZone, status: KioskStatus): Record<SlotName, SlotLook> {
  const { open, shift, allowedActions } = status;
  const can = (action: KioskClockAction) => allowedActions.includes(action);
  const running = openBreakOf(open);
  // A break from before the kiosk asked which one it was shows in the meal slot
  const length = breakLengthOf(open, running);
  const runningSlot: "meal" | "rest" | null = running ? (running.kind === "rest" ? "rest" : "meal") : null;

  const breakSlot = (kind: "meal" | "rest"): SlotLook => {
    const title = kind === "meal" ? "Meal break" : "Rest break";
    const pay = kind === "meal" ? "unpaid" : "paid";
    if (running && runningSlot === kind) {
      return {
        title: running.kind ? `End ${title.toLowerCase()}` : "End break",
        note: running.kind ? `Started ${storeTime(zone, running.startAt)}, ${pay}` : `Started ${storeTime(zone, running.startAt)}`,
        action: can("breakEnd") ? "breakEnd" : null,
        since: running.startAt,
        until: length === null ? undefined : breakEndsAt(running.startAt, length),
      };
    }
    if (!open) return { title, note: "Start your shift first", action: null };
    if (running) return { title, note: running.kind ? `End your ${running.kind} break first` : "End your break first", action: null };
    const action = kind === "meal" ? "mealStart" : "restStart";
    if (!can(action)) return { title, note: `You've had ${BREAK_CEILINGS[kind]}, the most in a shift`, action: null };
    return { title, note: kind === "meal" ? "Unpaid" : "Paid", action };
  };

  const finish = open?.rostered ? formatClockTime(open.rostered.endTime) : null;
  return {
    start: open
      ? { title: "Start shift", note: `Started ${storeTime(zone, open.inAt)}`, action: null }
      : { title: "Start shift", note: shift ? `Rostered for ${formatClockTime(shift.startTime)}` : "Your manager will check it", action: can("clockIn") ? "clockIn" : null },
    meal: breakSlot("meal"),
    rest: breakSlot("rest"),
    end: open
      ? { title: "End shift", note: finish ? `Rostered until ${finish}` : "Clocks you out", action: can("clockOut") ? "clockOut" : null }
      : { title: "End shift", note: "You haven't started", action: null },
  };
}

const SLOTS: SlotName[] = ["start", "meal", "rest", "end"];

interface WallDayProps {
  kioskKey: string;
  zone: StoreTimeZone;
  offset: number;
  pin: string;
  status: KioskStatus;
  onCancel: () => void;
  onRefused: () => void;
  onNoConnection: () => void;
  onDone: (done: KioskClockDone) => void;
  onInfo: (message: string) => void;
  // Saved after the screen had already gone back to the names
  onSavedLate: () => void;
  onPinAgain: (problem: string) => void;
  // Keeps the tap on the tablet. False when it couldn't. Missing when this tablet can't.
  onKeep?: (action: KioskClockAction, atMillis: number, show: boolean) => Promise<boolean>;
}

// One person's day after their PIN: what they've done so far and the four slots, always in the same places
export function WallDay({ kioskKey, zone, offset, pin, status: initialStatus, onCancel, onRefused, onNoConnection, onDone, onInfo, onSavedLate, onPinAgain, onKeep }: WallDayProps) {
  const [sending, setSending] = useState<KioskClockAction | null>(null);
  const [problem, setProblem] = useState("");
  // Every button asks once before anything is saved, since people tap the wrong one
  const [asking, setAsking] = useState<KioskClockAction | null>(null);
  // Fresh standing after a clash, so the slots always match what is saved
  const [status, setStatus] = useState(initialStatus);
  const showing = useStillShowing();
  // Set at once, so two taps in the same instant still send one request
  const inFlight = useRef(false);
  const now = useEebraNow(offset);

  async function act(action: KioskClockAction) {
    if (inFlight.current) return;
    inFlight.current = true;
    // The moment of the tap, not of giving up on an answer
    const tappedAt = Date.now() + offset;
    setSending(action);
    setProblem("");
    try {
      const done = await sendKioskClock(kioskKey, status.staffId, pin, action);
      if (showing.current) onDone(done);
      else onSavedLate();
    } catch (caught) {
      // Kept even when the screen has gone back to the names meanwhile: they tapped it. One that did arrive isn't counted twice.
      if (isNoAnswer(caught) && onKeep) {
        onNoConnection();
        if (await onKeep(action, tappedAt, showing.current)) return;
      }
      if (!showing.current) return;
      inFlight.current = false;
      setSending(null);
      if (caught instanceof KioskRejection) {
        if (caught.statusCode === 401) {
          onRefused();
          return;
        }
        if (caught.statusCode === 0) {
          onNoConnection();
          setProblem(NO_CONNECTION[action]);
          return;
        }
        // The PIN no longer works (changed, locked or the person removed): drop it and ask again
        if (caught.statusCode === 403 || caught.statusCode === 404 || caught.statusCode === 423) {
          onPinAgain(caught.message);
          return;
        }
        if (caught.standing) {
          const standing = caught.standing;
          setStatus((current) => ({ ...current, ...standing }));
          setAsking(null);
        }
        // Already done (a second tap, or a reply lost on the way back): say what is saved
        if (caught.statusCode === 409 && caught.reason !== "busy" && caught.reason !== "noTimeZone") {
          onInfo(caught.message);
          return;
        }
      }
      setProblem(caught instanceof Error ? caught.message : "That didn't work. Try again");
    }
  }

  const running = openBreakOf(status.open);
  const breakName = running?.kind ? `${running.kind} break` : "break";
  const looks = slotLooks(zone, status);
  const countdowns = countdownsFor(status, now);
  const longRest = running?.kind === "rest" && longRestBreakMinutes([running], now).length > 0;
  // A meal break someone forgot to end: it is all unpaid, so they hear about it before anything is saved
  const longMeal = running && oddMealBreaks([running], now).some((odd) => odd.kind === "long") ? running : null;
  let standingWords = "You're clocked in";
  if (!status.open) standingWords = "You're not clocked in";
  else if (running) standingWords = running.kind ? `You're on a ${breakName}` : "You're on a break";

  // Ending a shift while on a break ends both
  const endsBoth = asking === "clockOut" && running;

  return (
    <>
      <div className="wallHead">
        <div>
          <h1 className="wallTitle">Hi {status.displayName}</h1>
          <p className="wallSub">{standingWords}</p>
        </div>
        <button type="button" className="wallBack" onClick={onCancel} disabled={sending !== null}>
          <BackArrow />
          Not you?
        </button>
      </div>
      {countdowns.length > 0 && (
        <div className="wallLeft">
          {countdowns.map((line) => (
            <p key={line.words} className={`wallLeftLine wallLeftLine-${line.tone}`}>
              {line.words}
            </p>
          ))}
        </div>
      )}
      {status.shift?.areaName && <p className="wallNotice">You're in {status.shift.areaName} today</p>}
      {status.shift?.staffNote && <p className="wallNotice">Note from your manager: {status.shift.staffNote}</p>}
      <DaySoFar zone={zone} status={status} now={now} />
      {status.missedClockOut && <p className="wallNotice wallNotice-amber">{status.missedClockOut}</p>}
      {!status.open && !status.shift && (
        <p className="wallNotice">
          {status.laterToday ? `Your shift is at ${formatClockTime(status.laterToday.startTime)} today. If you start now, your manager will check it` : "You're not on the roster right now. You can still start, and your manager will check it"}
        </p>
      )}
      {longRest && <p className="wallNotice">This has been a long rest break. If it was your meal break, tell your manager</p>}
      {longMeal && (
        <p className="wallNotice wallNotice-amber">
          Your meal break has run since {storeTime(zone, longMeal.startAt)}, {formatDuration(breakMinutes(longMeal, now))} unpaid. If you went back to work, tell your manager
        </p>
      )}
      {problem && (
        <p className="wallProblem" role="alert">
          {problem}
        </p>
      )}
      {asking ? (
        <WallAsk
          title={endsBoth ? `You're still on your ${breakName}` : askWords(asking, breakName).title}
          note={`${asking === "clockOut" ? leavingEarlyWords(status, now) : ""}${endsBoth ? "Ending your shift now ends the break at the same time" : askWords(asking, breakName).note}`}
          yes={endsBoth ? "Yes, end break and shift" : askWords(asking, breakName).yes}
          saving={sending !== null}
          onYes={() => void act(asking)}
          onNo={() => setAsking(null)}
        />
      ) : (
        <div className="wallSlots">
          {SLOTS.map((name) => {
            const look = looks[name];
            const saving = sending !== null && sending === look.action;
            const classes = ["wallSlot", `wallSlot-${name}`];
            if (!look.action) classes.push("wallSlot-off");
            if (look.since) classes.push("wallSlot-on");
            if (saving) classes.push("wallSlot-saving");
            return (
              <button key={name} type="button" className={classes.join(" ")} disabled={!look.action || sending !== null} onClick={() => {
                setProblem("");
                setAsking(look.action);
              }}>
                {look.since ? <SlotTimer since={look.since} until={look.until} now={now} /> : <SlotIcon name={name} />}
                <span className="wallSlotWords">
                  <span className="wallSlotName">{saving ? "Saving" : look.title}</span>
                  <span className="wallSlotNote">{look.note}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

// Said before an early finish, since End shift sits beside the breaks: "You're rostered until 5:00pm. "
const EARLY_FINISH_MINUTES = 5;
function leavingEarlyWords(status: KioskStatus, now: number): string {
  const { shift } = status;
  return shift && Date.parse(shift.endAt) - now >= EARLY_FINISH_MINUTES * 60_000 ? `You're rostered until ${formatClockTime(shift.endTime)}. ` : "";
}

// What each button asks before it saves. breakName: the break they are ending, "meal break", or "break" when it has no kind.
export function askWords(action: KioskClockAction, breakName = "break"): { title: string; note: string; yes: string } {
  switch (action) {
    case "clockIn":
      return { title: "Start your shift now?", note: "Your time starts when you press yes", yes: "Yes, start shift" };
    case "mealStart":
      return { title: "Start your meal break now?", note: "Meal breaks are unpaid. Your break starts when you press yes", yes: "Yes, start meal break" };
    case "restStart":
      return { title: "Start your rest break now?", note: "Rest breaks are paid. Your break starts when you press yes", yes: "Yes, start rest break" };
    case "breakEnd":
      return { title: `End your ${breakName} now?`, note: "You go back to work when you press yes", yes: `Yes, end ${breakName}` };
    case "clockOut":
      return { title: "End your shift now?", note: "This clocks you out when you press yes", yes: "Yes, end shift" };
  }
}

// Stands where the buttons were, so it wakes up a moment later: a quick double tap on a button never lands on yes.
const YES_WAKES_MS = 400;
export function WallAsk({ title, note, yes, saving, onYes, onNo }: { title: string; note: string; yes: string; saving: boolean; onYes: () => void; onNo: () => void }) {
  const [awake, setAwake] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setAwake(true), YES_WAKES_MS);
    box.current?.scrollIntoView({ block: "nearest" });
    box.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div className="wallAsk" role="group" aria-label={title} ref={box}>
      <h2 className="wallTitle" tabIndex={-1}>
        {title}
      </h2>
      <p className="wallSub">{note}</p>
      <div className="wallAskButtons">
        <button type="button" className="wallButton" onClick={onYes} disabled={saving || !awake}>
          {saving ? "Saving" : yes}
        </button>
        <button type="button" className="wallButton wallButton-plain" onClick={onNo} disabled={saving || !awake}>
          No, go back
        </button>
      </div>
    </div>
  );
}

// Counts the break down to zero, then up again as time over. With no known length it counts up from the start.
function SlotTimer({ since, until, now }: { since: string; until?: string; now: number }) {
  if (!until) return <span className="wallSlotTimer">{timerWords((now - Date.parse(since)) / 1000)}</span>;
  const left = Math.ceil((Date.parse(until) - now) / 1000);
  return (
    <span className="wallSlotTimer">
      {timerWords(Math.abs(left))} <small>{left > 0 ? "left" : "over"}</small>
    </span>
  );
}

function doneTitle(done: KioskClockDone): string {
  const last = done.record.breaks[done.record.breaks.length - 1];
  const breakName = last?.kind === "meal" ? "Meal break" : last?.kind === "rest" ? "Rest break" : "Break";
  if (done.action === "clockIn") return "Shift started";
  if (done.action === "clockOut") return "Shift ended";
  return done.action === "breakEnd" ? `${breakName} ended` : `${breakName} started`;
}

// Which colour the saved screen washes in
export function doneTone(done: KioskClockDone): SlotName {
  if (done.action === "clockIn") return "start";
  if (done.action === "clockOut") return "end";
  return done.record.breaks[done.record.breaks.length - 1]?.kind === "rest" ? "rest" : "meal";
}

export function WallDone({ zone, done, onClose }: { zone: StoreTimeZone; done: KioskClockDone; onClose: () => void }) {
  const record = done.record;
  const last = record.breaks[record.breaks.length - 1];
  const name = done.displayName;
  const notes: string[] = [];
  let farewell: string;
  if (done.missedClockOut) notes.push(done.missedClockOut);
  if (done.action === "clockIn") {
    farewell = `Have a good shift, ${name}`;
    if (record.needsDecision.includes("unrostered")) notes.push("You're not on the roster now. Your manager will check this start");
    if (record.needsDecision.includes("earlyStart") && record.earlyStartMinutes !== null) {
      notes.push(`You're ${formatDuration(record.earlyStartMinutes)} early. Your manager will confirm when your pay starts`);
    }
  } else if (done.action === "clockOut") {
    farewell = `Thanks, ${name}. You worked ${formatDuration(record.workedMinutes)}`;
    if (record.needsDecision.includes("lateFinish") && record.lateFinishMinutes !== null) {
      notes.push(`You finished ${formatDuration(record.lateFinishMinutes)} after your shift. Your manager will confirm your finish time`);
    }
  } else if (done.action === "breakEnd") {
    const minutes = last ? breakMinutes(last, Date.parse(done.at)) : 0;
    farewell = `Welcome back, ${name}. That was ${minutes < 1 ? "under a minute" : formatDuration(minutes)}`;
    if (last?.kind === "rest" && longRestBreakMinutes([last], Date.parse(done.at)).length > 0) notes.push("If that was your meal break, tell your manager");
  } else {
    const length = breakLengthOf(record, last ?? null);
    farewell = last && length !== null ? `Enjoy your break, ${name}. Be back by ${storeTime(zone, breakEndsAt(last.startAt, length))}` : `Enjoy your break, ${name}`;
    notes.push("Come back here to end it");
  }

  return (
    <div className="wallDone" role="status">
      <svg className="wallTick" viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="50" />
        <path d="M30 52l14 14 27-31" />
      </svg>
      <div>
        <h1 className="wallSub wallDoneTitle">{doneTitle(done)} at</h1>
        <p className="wallDoneTime">{storeTime(zone, done.at)}</p>
      </div>
      <p className="wallTitle wallFarewell">{farewell}</p>
      {notes.map((note) => (
        <p key={note} className="wallSub">
          {note}
        </p>
      ))}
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

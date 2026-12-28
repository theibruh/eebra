import { breakWords, shiftMoments, type BreakKind } from "@eebra/core/clock-times";
import { useEffect, useState } from "react";
import { clockTimesWords, timeWords } from "@eebra/core/clock-inbox";
import { addDays } from "@eebra/core/roster-week";
import { formatClockTime, formatDuration } from "@eebra/core/shift-math";
import { fetchMyTimes, type MyClockedTime, type MyTimesPlace, type MyTimesWeek } from "../api-client";
import { dayLabel, formatDay, localToday, stampLabel } from "../dates";
import "./my-clocked-hours.css";

// A staff member's own clocked hours against their published shifts, this week and the two before. Hours only,
// never money. The paid hours follow the manager's decisions (paid from the roster, approved, finish set).

// ", 1 meal break, 2 rest breaks"
function breakCounts(breaks: { kind?: BreakKind }[]): string {
  return ([undefined, "meal", "rest"] as const)
    .map((kind) => ({ words: breakWords(kind), count: breaks.filter((piece) => piece.kind === kind).length }))
    .filter((entry) => entry.count > 0)
    .map((entry) => `, ${entry.count} ${entry.words}${entry.count === 1 ? "" : "s"}`)
    .join("");
}

type LoadState = { phase: "loading" } | { phase: "failed"; message: string } | { phase: "ready"; places: MyTimesPlace[] };

const WAITING_WORDS: Record<Exclude<MyClockedTime["pay"]["status"], "paid">, string> = {
  stillIn: "Clocked in now",
  waitingApproval: "No shift that day: waiting for your manager to approve",
  notApproved: "Not approved by your manager",
  waitingFinish: "No clock out: waiting for your manager to set the finish",
  notWorked: "Your manager marked this as not worked",
};

function weekTitle(weekStart: string, index: number, count: number): string {
  if (index === count - 1) return "This week";
  if (index === count - 2) return "Last week";
  return `Week of ${formatDay(weekStart, { day: "numeric", month: "short" })}`;
}

function paidWords(time: MyClockedTime): string {
  const pay = time.pay;
  if (pay.status !== "paid") return WAITING_WORDS[pay.status];
  const from = pay.startFrom === "rostered" ? " (from your rostered start)" : "";
  const to = pay.endFrom === "rostered" ? " (to your rostered finish)" : pay.endFrom === "setFinish" ? " (finish set by your manager)" : "";
  const waiting = pay.waitingOnManager ? ", your manager may still check the times" : "";
  return `${formatDuration(pay.paidMinutes)}${from}${to}${waiting}`;
}

type MyShift = MyTimesWeek["shifts"][number];

// By the store's own clock. A store with no state has none, so then a whole day at a time.
function hasBegun(zone: MyTimesPlace["timeZone"], shift: MyShift, today: string): boolean {
  return zone ? shiftMoments(zone, shift).startAt <= Date.now() : shift.date < today;
}

function noClockWords(zone: MyTimesPlace["timeZone"], shift: MyShift | undefined, today: string): string {
  if (shift?.away) return "Away";
  if (!shift) return "No clock in";
  return hasBegun(zone, shift, today) ? "No clock in" : "Not yet";
}

function WeekHours({ place, week, title, today }: { place: MyTimesPlace; week: MyTimesWeek; title: string; today: string }) {
  const zone = place.timeZone;
  const dates = new Set<string>([...week.times.map((time) => time.date), ...week.shifts.filter((shift) => shift.date <= today).map((shift) => shift.date)]);
  const sorted = [...dates].sort();
  const rosteredMinutes = week.shifts.filter((shift) => !shift.away && hasBegun(zone, shift, today)).reduce((sum, shift) => sum + shift.paidMinutes, 0);
  const paidMinutes = week.times.reduce((sum, time) => sum + (time.pay.status === "paid" ? time.pay.paidMinutes : 0), 0);
  return (
    <div className="myHoursWeek">
      <h3 className="myHoursTitle">
        {title} <span className="myHoursRange">from {formatDay(week.weekStart, { day: "numeric", month: "short" })} to {formatDay(addDays(week.weekStart, 6), { day: "numeric", month: "short" })}</span>
      </h3>
      {sorted.length === 0 && <p className="myHoursQuiet">No shifts or clock times so far</p>}
      {sorted.length > 0 && (
        <>
          <p className="myHoursTotals">
            {week.published ? `Rostered ${formatDuration(rosteredMinutes)} so far` : "Roster not published"}, paid {formatDuration(paidMinutes)}
          </p>
          <ul className="myHoursList">
            {sorted.map((date) => {
              const shift = week.shifts.find((candidate) => candidate.date === date);
              const times = week.times.filter((time) => time.date === date);
              return (
                <li key={date} className="myHoursDay">
                  <p className="myHoursDate">{dayLabel(date)}</p>
                  <div className="myHoursRow">
                    <span className="myHoursLabel">Rostered</span>
                    <span>{shift ? `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)} (${formatDuration(shift.paidMinutes)})` : "No shift"}</span>
                  </div>
                  {times.length === 0 && (
                    <div className="myHoursRow">
                      <span className="myHoursLabel">Clocked</span>
                      <span>{noClockWords(zone, shift, today)}</span>
                    </div>
                  )}
                  {!zone && times.length > 0 && (
                    <div className="myHoursRow">
                      <span className="myHoursLabel">Clocked</span>
                      <span>Ask your manager to set the store's state to see these times</span>
                    </div>
                  )}
                  {zone &&
                    times.map((time) => (
                      <div key={time.timeId}>
                        <div className="myHoursRow">
                          <span className="myHoursLabel">Clocked</span>
                          <span>
                            {timeWords(zone, time.inAt)} to {time.outAt ? timeWords(zone, time.outAt) : time.stillIn ? "now" : "no clock out"}
                            {breakCounts(time.breaks)}
                          </span>
                        </div>
                        <div className="myHoursRow">
                          <span className="myHoursLabel">Paid</span>
                          <span className={time.pay.status === "paid" ? "myHoursPaid" : "myHoursQuiet"}>{paidWords(time)}</span>
                        </div>
                        {time.added && <p className="myHoursChange">Added by your manager because you hadn't clocked in</p>}
                        {time.changes.map((change) => (
                          <p key={change.at} className="myHoursChange">
                            {change.after === null ? "Marked as not worked" : "Times changed"} by your manager on {stampLabel(change.at)}. Before: {change.beforeNotWorked ? "not worked" : clockTimesWords(zone, change.before)}
                          </p>
                        ))}
                      </div>
                    ))}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

export function MyClockedHours() {
  const [state, setState] = useState<LoadState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const today = localToday();

  useEffect(() => {
    let abandoned = false;
    fetchMyTimes(localToday())
      .then((payload) => {
        if (!abandoned) setState({ phase: "ready", places: payload.places });
      })
      .catch((caught: unknown) => {
        if (!abandoned) setState({ phase: "failed", message: caught instanceof Error ? caught.message : "Something went wrong." });
      });
    return () => {
      abandoned = true;
    };
  }, [attempt]);

  if (state.phase === "ready" && state.places.length === 0) return null;
  const manyStores = state.phase === "ready" && state.places.length > 1;
  return (
    <section className="readCard myHours">
      <h2 className="cardTitle">Your clocked hours</h2>
      {state.phase === "loading" && <p className="myHoursQuiet">Loading your clocked hours</p>}
      {state.phase === "failed" && (
        <div role="alert">
          <p className="bannerProblem">{state.message}</p>
          <button type="button" className="secondaryButton" onClick={() => setAttempt((count) => count + 1)}>
            Try again
          </button>
        </div>
      )}
      {state.phase === "ready" && (
        <>
          <p className="myHoursQuiet">The times you clocked on the store's kiosk, against your published shifts. Paid hours follow your manager's checks, and part minutes are rounded your way, so they can be a minute or two over the times shown. If a time looks wrong, tell your manager.</p>
          {state.places.map((place) => (
            <div key={`${place.storeId}|${place.staffId}`} className="myHoursPlace">
              {manyStores && <h3 className="myHoursStore">{place.storeName}</h3>}
              {[...place.weeks].reverse().map((week, reversedIndex) => {
                const index = place.weeks.length - 1 - reversedIndex;
                return <WeekHours key={week.weekStart} place={place} week={week} title={weekTitle(week.weekStart, index, place.weeks.length)} today={today} />;
              })}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

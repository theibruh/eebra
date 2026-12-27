import { isAreaMove, isNoteOnly } from "@eebra/core/roster-lifecycle";
import { sameArea } from "@eebra/core/job-areas";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { formatClockTime, formatDuration } from "@eebra/core/shift-math";
import { breakLines, breaksInWords } from "@eebra/core/shift-breaks";
import { calendarFile } from "@eebra/core/calendar-file";
import { addDays } from "@eebra/core/roster-week";
import { MY_ROSTER_WEEKS_BACK } from "@eebra/core/my-roster";
import { AppFrame } from "../components/AppFrame";
import { OwnerContact } from "../components/OwnerContact";
import { FirstTimeTip } from "../components/FirstTimeTip";
import { MyShiftOffers, OfferOwnShift } from "../components/MyShiftOffers";
import { MyClockedHours } from "../components/MyClockedHours";
import { usePageTip } from "../hooks/use-first-tip";
import {
  ApiRejection,
  agreeToChange,
  fetchMyOffers,
  fetchMyRoster,
  fetchWhoAmI,
  type MyOffersPayload,
  type MyRosterChange,
  type MyRosterPayload,
  type MyRosterPlace,
  type MyRosterWeek,
  type MyShiftView,
  type WhoAmIPayload,
} from "../api-client";
import { dayLabel, formatDay, localToday, stampLabel } from "../dates";
import { saveFile } from "../save-file";
import "./stores-page.css";
import "./my-shifts-page.css";

type LoadPhase = "loading" | "ready" | "failed";

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function changeKey(change: MyRosterChange): string {
  return `${change.storeId}|${change.publishAt}|${change.date}`;
}

// "7:00am to 3:00pm", or "10:00pm to 6:00am next day"
function shiftTimes(shift: MyShiftView): string {
  return `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}${shift.crossesMidnight ? " next day" : ""}`;
}

function shiftDetail(shift: MyShiftView): string {
  // The hours never split over two lines on a small phone
  return `${shiftTimes(shift)} · ${formatDuration(shift.paidMinutes).replace(" ", "\u00a0")}`;
}

// "21 to 27 Dec", or "28 Dec to 3 Jan" across a month
function weekRange(weekStart: string): string {
  return dayRange(weekStart, addDays(weekStart, 6));
}

function dayRange(from: string, last: string): string {
  const sameMonth = from.slice(0, 7) === last.slice(0, 7);
  const first = formatDay(from, sameMonth ? { day: "numeric" } : { day: "numeric", month: "short" });
  return `${first} to ${formatDay(last, { day: "numeric", month: "short" })}`;
}

// The weeks ahead, with later ones nobody has published yet joined into one line. This week and the next always have
// their own place, so "is next week out yet?" is answered where people look for it.
function foldUnpublished(weekStarts: string[], isPublished: (weekStart: string) => boolean): { from: string; to: string; folded: boolean }[] {
  const rows: { from: string; to: string; folded: boolean }[] = [];
  weekStarts.forEach((weekStart, index) => {
    const folded = index > 1 && !isPublished(weekStart);
    const last = rows[rows.length - 1];
    if (folded && last?.folded) last.to = weekStart;
    else rows.push({ from: weekStart, to: weekStart, folded });
  });
  return rows;
}

function weekHeading(weekStart: string, currentWeek: string): string {
  if (weekStart === currentWeek) return "This week";
  if (weekStart === addDays(currentWeek, 7)) return "Next week";
  if (weekStart === addDays(currentWeek, -7)) return "Last week";
  return `Week of ${formatDay(weekStart, { day: "numeric", month: "short" })}`;
}

// What changed, in a line: "Now 12:00pm to 8:00pm" with the old times under it
function changeWords(change: MyRosterChange): { now: string; was: string | null } {
  const { before, after } = change;
  const words = withArea(change, shiftChangeWords(change));
  if (!after || (before && isNoteOnly(before, after)) || (before?.staffNote ?? null) === (after.staffNote ?? null)) return words;
  return { ...words, now: `${words.now}. ${after.staffNote ? `Note: ${after.staffNote}` : "Note taken off"}` };
}

// The area is named when it changed along with something else, and for a new shift that has one
function withArea({ before, after }: MyRosterChange, words: { now: string; was: string | null }): { now: string; was: string | null } {
  if (!after || (before && isAreaMove(before, after)) || sameArea(before ?? {}, after)) return words;
  return { ...words, now: `${words.now}, ${after.area ? `in ${after.area.name}` : "no set area"}` };
}

function shiftChangeWords(change: MyRosterChange): { now: string; was: string | null } {
  if (change.kind === "added") return { now: `New shift ${shiftTimes(change.after!)}`, was: null };
  if (change.kind === "removed") return { now: "Shift removed", was: `Was ${shiftTimes(change.before!)}` };
  const before = change.before!;
  const after = change.after!;
  if (shiftTimes(before) === shiftTimes(after)) {
    if (before.unpaidBreakMinutes !== after.unpaidBreakMinutes) {
      return { now: `Break now ${after.unpaidBreakMinutes} minutes`, was: `Was ${before.unpaidBreakMinutes} minutes` };
    }
    if (isAreaMove(before, after)) return { now: after.area ? `Now in ${after.area.name}` : "No set area now", was: before.area ? `Was in ${before.area.name}` : null };
    if (isNoteOnly(before, after)) return { now: after.staffNote ? `Note: ${after.staffNote}` : "Note taken off", was: before.staffNote ? `Was: ${before.staffNote}` : null };
    if (before.templateName === after.templateName) return { now: `Breaks now ${breaksInWords(after)}`, was: `Were ${breaksInWords(before)}` };
    return { now: `Now ${after.templateName}`, was: `Was ${before.templateName}` };
  }
  return { now: `Now ${shiftTimes(after)}`, was: `Was ${shiftTimes(before)}` };
}

function isWaiting(change: MyRosterChange): boolean {
  return change.agreedAt === null && change.cannotAgree === null;
}

// Offering a shift, for the cards of shifts still to come
interface Offering {
  offers: MyOffersPayload;
  onChanged: () => Promise<void>;
}

function hasStarted(shift: MyShiftView, today: string): boolean {
  const now = new Date();
  const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  return shift.date < today || (shift.date === today && shift.startTime <= clock);
}

function ShiftCard({ shift, today, storeId, offering }: { shift: MyShiftView; today: string; storeId: string; offering: Offering | null }) {
  const tone = shift.period === "AM" ? "myShiftAm" : "myShiftPm";
  return (
    <li className={`myShiftCard ${shift.away ? "myShiftAway" : tone}${shift.date < today ? " myShiftPast" : ""}`}>
      <p className="myShiftDay">
        {dayLabel(shift.date)} · {shift.templateName}
        {shift.date === today && <span className="myShiftToday">Today</span>}
      </p>
      <p className="myShiftTimes">{shiftDetail(shift)}</p>
      {!shift.away && shift.area && <p className="myShiftArea">{shift.area.name}</p>}
      {!shift.away && breakLines(shift).map((line, index) => <p key={index} className="myShiftBreak">{line}</p>)}
      {!shift.away && shift.staffNote && <p className="myShiftNote">{shift.staffNote}</p>}
      {offering && !shift.away && !hasStarted(shift, today) && (
        <OfferOwnShift storeId={storeId} date={shift.date} offer={offering.offers.mine.find((mine) => mine.storeId === storeId && mine.date === shift.date)} onChanged={offering.onChanged} />
      )}
      {shift.away && <p className="myShiftAwayWords">{shift.date < today ? "You were marked as not working" : "You're marked as not working this shift. If that's wrong, tell your manager"}</p>}
    </li>
  );
}

// Every published shift still to come, as one file the phone's own calendar opens
function AddToCalendar({ places, weeks, today }: { places: MyRosterPlace[]; weeks: MyRosterWeek[]; today: string }) {
  const coming = weeks.flatMap((week) => {
    const place = places.find((one) => one.storeId === week.storeId);
    return place ? week.shifts.filter((shift) => !shift.away && !hasStarted(shift, today)).map((shift) => ({ place, shift })) : [];
  });
  if (coming.length === 0) return null;
  function save() {
    const file = calendarFile(
      coming.map(({ place, shift }) => ({
        storeId: place.storeId,
        storeName: place.storeName,
        staffId: place.staffId,
        zone: place.timeZone ?? null,
        date: shift.date,
        startTime: shift.startTime,
        endTime: shift.endTime,
        name: shift.templateName,
        area: shift.area?.name ?? null,
        lines: [...breakLines(shift), ...(shift.staffNote ? [shift.staffNote] : [])],
      })),
      Date.now(),
    );
    saveFile("my-shifts", "ics", file);
  }
  return (
    <div className="myCalendar">
      <button type="button" className="secondaryButton" onClick={save}>
        Add {coming.length === 1 ? "my shift" : `my ${coming.length} shifts`} to my calendar
      </button>
      <p className="fieldHint">Saves a file. Open it to put the shifts in your calendar. They won't change there by themselves, so check here for the latest</p>
    </div>
  );
}

function WeekBlock({
  place,
  weekStart,
  week,
  currentWeek,
  today,
  offering,
}: {
  place: MyRosterPlace;
  weekStart: string;
  week: MyRosterWeek | undefined;
  currentWeek: string;
  today: string;
  offering: Offering | null;
}) {
  const minutes = week ? week.shifts.reduce((total, shift) => total + (shift.away ? 0 : shift.paidMinutes), 0) : 0;
  let summary = "Not published yet";
  if (week) summary = week.shifts.length === 0 ? `${weekRange(weekStart)} · no shifts` : `${weekRange(weekStart)} · ${formatDuration(minutes)}`;
  const isCurrent = weekStart === currentWeek;
  // Late in the week, earlier days would push today off a phone's first screen. Last night's overnight shift stays
  const [doneShown, setDoneShown] = useState(false);
  const isDone = (shift: MyShiftView) => shift.date < (shift.crossesMidnight ? addDays(today, -1) : today);
  const done = isCurrent && week ? week.shifts.filter(isDone) : [];
  const shown = !week || doneShown || done.length === 0 ? (week?.shifts ?? []) : week.shifts.filter((shift) => !isDone(shift));
  return (
    <section className="myWeek" aria-label={`${weekHeading(weekStart, currentWeek)} at ${place.storeName}`}>
      <div className={`myWeekHead${isCurrent ? " myWeekHeadCurrent" : ""}`}>
        <h3>{weekHeading(weekStart, currentWeek)}</h3>
        <span>{summary}</span>
      </div>
      {done.length > 0 && (
        <button type="button" className="linkButton myToggle" aria-expanded={doneShown} onClick={() => setDoneShown((was) => !was)}>
          {doneShown ? "Hide earlier days" : `Show ${done.length === 1 ? "1 earlier day" : `${done.length} earlier days`}`}
        </button>
      )}
      {done.length > 0 && shown.length === 0 && <p className="myWeekQuiet">No more shifts this week.</p>}
      {week && shown.length > 0 && (
        <ul className="myShiftList">
          {shown.map((shift) => (
            <ShiftCard key={shift.date} shift={shift} today={today} storeId={place.storeId} offering={week.status === "locked" ? null : offering} />
          ))}
        </ul>
      )}
      {week && week.shifts.length === 0 && <p className="myWeekQuiet">You're not rostered on this week.</p>}
      {!week && (
        <p className="myWeekQuiet">
          {weekStart < currentWeek ? "This week wasn't published." : "Your manager hasn't published this week yet."}
        </p>
      )}
    </section>
  );
}

function ChangeItem({
  change,
  storeName,
  saving,
  busy,
  onAgree,
}: {
  change: MyRosterChange;
  // Only given when the person works at more than one store
  storeName: string | null;
  // This change is being saved
  saving: boolean;
  // Any change is being saved, so no second tap goes out meanwhile
  busy: boolean;
  onAgree: () => void;
}) {
  const words = changeWords(change);
  return (
    <li className="myChange">
      <p className="myChangeDay">
        {dayLabel(change.date)}
        {storeName ? ` · ${storeName}` : ""}
      </p>
      <p className="myChangeNow">{words.now}</p>
      <p className="myChangeWas">
        {words.was ? `${words.was} · ` : ""}changed {stampLabel(change.publishAt)}
      </p>
      {change.agreedAt !== null && <p className="myChangeAgreed">You agreed on {stampLabel(change.agreedAt)}</p>}
      {change.agreedAt === null && change.cannotAgree === "replaced" && (
        <p className="myChangeQuiet">Changed again later, see the newer change</p>
      )}
      {change.agreedAt === null && change.cannotAgree === "dayPassed" && <p className="myChangeQuiet">This day has passed</p>}
      {isWaiting(change) && (
        <>
          <button type="button" className="primaryButton myAgreeButton" disabled={busy} onClick={onAgree}>
            {saving ? "Saving" : "I agree to this change"}
          </button>
          <p className="myChangeQuiet">Can't do it? Talk to your manager instead.</p>
        </>
      )}
    </li>
  );
}

// A staff member's own page: their published shifts at every store they work at, the changes made to them
// after publishing with an "I agree" tap each, then links to time off and availability.
export function MyShiftsPage() {
  const [loadPhase, setLoadPhase] = useState<LoadPhase>("loading");
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [roster, setRoster] = useState<MyRosterPayload | null>(null);
  // Null while they load or if they fail: the shifts themselves still show
  const [offers, setOffers] = useState<MyOffersPayload | null>(null);
  const [failureText, setFailureText] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);
  // Stores whose earlier weeks are open
  const [earlierOpen, setEarlierOpen] = useState<Set<string>>(new Set());
  const [showEarlierChanges, setShowEarlierChanges] = useState(false);
  // The change being saved, so a second tap can't send it twice
  const [agreeing, setAgreeing] = useState<string | null>(null);
  const [agreeProblem, setAgreeProblem] = useState("");

  useEffect(() => {
    let abandoned = false;
    setLoadPhase("loading");
    Promise.all([fetchWhoAmI(), fetchMyRoster(localToday())])
      .then(([who, mine]) => {
        if (abandoned) return;
        setProfile(who);
        setRoster(mine);
        setLoadPhase("ready");
        // Someone on no Staff list has none
        if (mine.places.length > 0) void loadOffers(() => abandoned);
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setFailureText(describeFailure(caught));
        setLoadPhase("failed");
      });
    return () => {
      abandoned = true;
    };
  }, [attemptCount]);

  async function loadOffers(isAbandoned: () => boolean = () => false) {
    try {
      const found = await fetchMyOffers();
      if (!isAbandoned()) setOffers(found);
    } catch {
      // The shifts above are what people came for
    }
  }

  // After asking for a shift or offering one. The roster is read again too, since a manager may have answered meanwhile.
  async function refreshAfterOffer() {
    const [, fresh] = await Promise.all([loadOffers(), fetchMyRoster(localToday()).catch(() => null)]);
    if (fresh) setRoster(fresh);
  }
  const offering: Offering | null = offers && { offers, onChanged: refreshAfterOffer };

  async function agree(change: MyRosterChange) {
    if (agreeing !== null) return;
    const key = changeKey(change);
    setAgreeing(key);
    setAgreeProblem("");
    try {
      const saved = await agreeToChange(change, localToday());
      setRoster((current) =>
        current === null
          ? null
          : {
              ...current,
              changes: current.changes.map((item) => (changeKey(item) === key ? { ...item, agreedAt: saved.agreedAt } : item)),
            },
      );
    } catch (caught) {
      setAgreeProblem(describeFailure(caught));
      // The change was replaced, the day passed or access changed: load the page again to show how things are now
      if (caught instanceof ApiRejection && (caught.statusCode === 409 || caught.statusCode === 404)) {
        try {
          const fresh = await fetchMyRoster(localToday());
          setRoster(fresh);
        } catch {
          // The problem line already says what went wrong
        }
      }
    } finally {
      setAgreeing(null);
    }
  }

  const places = roster?.places ?? [];
  const today = roster?.today ?? localToday();
  const changes = roster?.changes ?? [];
  const waiting = changes.filter(isWaiting);
  const earlier = changes.filter((change) => !isWaiting(change));
  const storeNames = new Map(places.map((place) => [place.storeId, place.storeName]));
  const manyStores = places.length > 1;
  const tip = usePageTip(loadPhase === "ready" ? profile : null, [
    { id: "myAgreeChange", when: waiting.length > 0 },
    { id: "myTimeOff", when: places.length > 0 },
  ]);

  // The header line stays quiet while loading, so the page only says "Loading" once, in the body
  let subtitle = "";
  if (loadPhase === "ready" && places.length > 0) {
    if (waiting.length > 0) subtitle = waiting.length === 1 ? "1 change to agree to" : `${waiting.length} changes to agree to`;
    else subtitle = places.length === 1 ? `At ${places[0]!.storeName}` : `At ${places.length} stores`;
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
          {profile?.role === "owner" || profile?.role === "manager" ? (
            <>
              <p>You're not on any store's Staff list, so you have no shifts of your own.</p>
              <p>If you work shifts too, do this and your shifts will show here:</p>
              <ol>
                <li>Open the Staff page and add yourself at one of your stores.</li>
                <li>Open yourself in the list, press Invite to Eebra and use your own sign in email.</li>
              </ol>
              <Link className="primaryButton" to="/staff">
                Go to the Staff page
              </Link>
            </>
          ) : (
            <p>
              You're not on any store's Staff list right now.{" "}
              <OwnerContact ownerEmail={profile?.ownerEmail} task="to add you" />.
            </p>
          )}
        </section>
      )}

      {loadPhase === "ready" && places.length > 0 && (
        <div className="myShiftsPage">
          <div className="myShiftsColumn">
          {tip.tipId === "myAgreeChange" && (
            <FirstTimeTip again={tip.again} onDismiss={tip.dismiss}>Your manager changed a shift? Tap I agree so they know you're fine with it</FirstTimeTip>
          )}
          {tip.tipId === "myTimeOff" && (
            <FirstTimeTip again={tip.again} onDismiss={tip.dismiss}>
              Can't work a day or need leave? Use the Time off and Availability boxes on this page
            </FirstTimeTip>
          )}

          {offers && <MyShiftOffers offers={offers.offers} manyStores={manyStores} onChanged={refreshAfterOffer} />}

          {changes.length > 0 && (
            <section className="readCard myChanges">
              <h2 className="cardTitle">Changes to your shifts</h2>
              {waiting.length === 0 && <p className="myChangeQuiet">Nothing waiting for you to agree to.</p>}
              {waiting.length > 0 && (
                <ul className="myChangeList">
                  {waiting.map((change) => (
                    <ChangeItem
                      key={changeKey(change)}
                      change={change}
                      storeName={manyStores ? (storeNames.get(change.storeId) ?? null) : null}
                      saving={agreeing === changeKey(change)}
                      busy={agreeing !== null}
                      onAgree={() => void agree(change)}
                    />
                  ))}
                </ul>
              )}
              {agreeProblem && (
                <p className="bannerProblem" role="alert">
                  {agreeProblem}
                </p>
              )}
              {earlier.length > 0 && (
                <>
                  <button
                    type="button"
                    className="linkButton myToggle"
                    aria-expanded={showEarlierChanges}
                    onClick={() => setShowEarlierChanges((shown) => !shown)}
                  >
                    {showEarlierChanges ? "Hide earlier changes" : `Show earlier changes (${earlier.length})`}
                  </button>
                  {showEarlierChanges && (
                    <ul className="myChangeList">
                      {earlier.map((change) => (
                        <ChangeItem
                          key={changeKey(change)}
                          change={change}
                          storeName={manyStores ? (storeNames.get(change.storeId) ?? null) : null}
                          saving={false}
                          busy={false}
                          onAgree={() => undefined}
                        />
                      ))}
                    </ul>
                  )}
                </>
              )}
            </section>
          )}

          {places.map((place) => {
            const currentWeek = place.weekStarts[MY_ROSTER_WEEKS_BACK] ?? place.weekStarts[0]!;
            const ahead = place.weekStarts.filter((weekStart) => weekStart >= currentWeek);
            const behind = place.weekStarts.filter((weekStart) => weekStart < currentWeek).reverse();
            const earlierShown = earlierOpen.has(place.storeId);
            const weekOf = (weekStart: string) =>
              roster?.weeks.find((week) => week.storeId === place.storeId && week.weekStart === weekStart);
            return (
              <section key={`${place.storeId}|${place.staffId}`} className="myPlace" aria-label={`Shifts at ${place.storeName}`}>
                <h2 className={manyStores ? "myPlaceName" : "visuallyHidden"}>{place.storeName}</h2>
                {foldUnpublished(ahead, (weekStart) => weekOf(weekStart) !== undefined).map(({ from, to, folded }) =>
                  folded ? (
                    <p key={from} className="myWeeksLater">
                      {dayRange(from, addDays(to, 6))} isn't published yet
                    </p>
                  ) : (
                    <WeekBlock key={from} place={place} weekStart={from} week={weekOf(from)} currentWeek={currentWeek} today={today} offering={offering} />
                  ),
                )}
                <button
                  type="button"
                  className="secondaryButton myToggleButton"
                  aria-expanded={earlierShown}
                  onClick={() =>
                    setEarlierOpen((current) => {
                      const next = new Set(current);
                      if (next.has(place.storeId)) next.delete(place.storeId);
                      else next.add(place.storeId);
                      return next;
                    })
                  }
                >
                  {earlierShown ? "Hide earlier weeks" : "Show earlier weeks"}
                </button>
                {earlierShown &&
                  behind.map((weekStart) => (
                    <WeekBlock key={weekStart} place={place} weekStart={weekStart} week={weekOf(weekStart)} currentWeek={currentWeek} today={today} offering={null} />
                  ))}
              </section>
            );
          })}

          <AddToCalendar places={places} weeks={roster?.weeks ?? []} today={today} />

          </div>
          <div className="myShiftsColumn">
          <MyClockedHours />

          <section className="readCard">
            <h2 className="cardTitle">Time off</h2>
            <p>Ask for leave or tell your manager the days you can't work.</p>
            <Link className="primaryButton" to="/my/requests">
              Ask for time off
            </Link>
          </section>

          <section className="readCard">
            <h2 className="cardTitle">Availability</h2>
            <p>Tell your manager which days and hours you can work.</p>
            <Link className="primaryButton" to="/my/availability">
              Set your availability
            </Link>
          </section>
          </div>
        </div>
      )}
    </AppFrame>
  );
}

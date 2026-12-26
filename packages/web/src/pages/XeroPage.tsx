import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { localMomentIn, storeTimeZone } from "@eebra/core/kiosk";
import { addDays } from "@eebra/core/roster-week";
import { xeroPeriodOf, type XeroCalendar, type XeroLists } from "@eebra/core/xero-timesheets";
import { fetchXero, fetchXeroPeriod, readXeroLists, type StoreView, type XeroConnectionView, type XeroPeriodView } from "../api-client";
import { AppFrame } from "../components/AppFrame";
import { NoStoresYet } from "../components/NoStoresYet";
import { StorePicker } from "../components/StorePicker";
import { XeroConnect, XeroSettings } from "../components/xero/XeroConnect";
import { XeroMatchForm } from "../components/xero/XeroMatchForm";
import { XeroSend } from "../components/xero/XeroSend";
import { dayRangeLabel, localToday } from "../dates";
import { useOwnerStores } from "../hooks/use-owner-stores";
import "./stores-page.css";
import "./roster-page.css";
import "./xero-page.css";

// Sends a store's worked hours to Xero as draft timesheets, one pay period at a time (option B from the mockup). Hidden until
// Eebra has its Xero keys.

const words = (caught: unknown) => (caught instanceof Error ? caught.message : "Something went wrong.");

export function XeroPage() {
  const { phase, failure, profile, isOwner, canManage, stores, selectedStoreId, pickStore, retry } = useOwnerStores();
  const store = stores.find((one) => one.storeId === selectedStoreId);
  // While hours are being sent, so an answer never lands on another store
  const [sending, setSending] = useState(false);

  if (phase === "ready" && !profile?.xero) return <Navigate to="/reports" replace />;
  return (
    <AppFrame activeLabel="Xero" title="Xero" subtitle={phase === "ready" ? "Send worked hours to Xero" : ""} profile={profile}>
      {phase === "loading" && <p>Loading Xero</p>}
      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load Xero</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}
      {phase === "ready" && canManage && stores.length === 0 && <NoStoresYet isOwner={isOwner} ownerEmail={profile?.ownerEmail} why="Hours are sent to Xero one store at a time." />}
      {phase === "ready" && canManage && store && (
        <>
          <div className="pageToolbar">
            <StorePicker fieldId="xeroStoreSelect" stores={stores} value={selectedStoreId} onChange={pickStore} disabled={sending} />
          </div>
          <StoreXero key={selectedStoreId} store={store} sending={sending} setSending={setSending} />
        </>
      )}
    </AppFrame>
  );
}

function StoreXero({ store, sending, setSending }: { store: StoreView; sending: boolean; setSending: (sending: boolean) => void }) {
  const { storeId } = store;
  const [view, setView] = useState<XeroConnectionView | null>(null);
  const [problem, setProblem] = useState("");
  const [reading, setReading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const askedForLists = useRef(false);

  useEffect(() => {
    let abandoned = false;
    setProblem("");
    fetchXero(storeId)
      .then((reply) => {
        if (!abandoned && reply.available) setView(reply);
      })
      .catch((caught: unknown) => {
        if (!abandoned) setProblem(words(caught));
      });
    return () => {
      abandoned = true;
    };
  }, [storeId, attempt]);

  const reload = useCallback(() => setAttempt((count) => count + 1), []);
  const readLists = useCallback(async () => {
    setReading(true);
    setProblem("");
    try {
      const { lists } = await readXeroLists(storeId);
      setView((current) => current && { ...current, lists });
    } catch (caught) {
      setProblem(words(caught));
      // The sign in may have ended, which the page then says
      await fetchXero(storeId).then((reply) => reply.available && setView(reply)).catch(() => undefined);
    }
    setReading(false);
  }, [storeId]);

  // Straight after connecting there is nothing to match with yet
  const needsLists = view?.status === "connected" && view.maySend && !view.lists;
  useEffect(() => {
    if (!needsLists || askedForLists.current) return;
    askedForLists.current = true;
    void readLists();
  }, [needsLists, readLists]);

  function change(next: XeroConnectionView) {
    askedForLists.current = false;
    setView(next);
  }

  const problemLine = problem && (
    <p className="bannerProblem" role="alert">
      {problem}{" "}
      <button type="button" className="linkButton" onClick={() => (needsLists ? void readLists() : reload())}>
        Try again
      </button>
    </p>
  );
  if (!view) return problemLine || <p>Loading Xero</p>;
  if (view.status !== "connected") return <XeroConnect storeId={storeId} storeName={store.name} view={view} onChange={change} />;
  if (!view.maySend) {
    return (
      <section className="readCard">
        <h2 className="cardTitle">The owner sends these hours</h2>
        <p>{store.name} is connected to Xero. If you should send its hours, ask the owner to tick Managers may send on this page.</p>
      </section>
    );
  }
  return (
    <>
      {problemLine}
      {!view.lists && reading && <p>Reading names and pay items from Xero</p>}
      {view.lists && <PeriodPicker key={view.lists.readAt} store={store} view={view} lists={view.lists} onMatch={(match, matchUpdatedAt) => setView({ ...view, match, matchUpdatedAt })} sending={sending} setSending={setSending} onReconnect={reload} />}
      <XeroSettings storeId={storeId} view={view} onChange={change} onReadAgain={() => void readLists()} reading={reading || sending} />
    </>
  );
}

interface PeriodPickerProps {
  store: StoreView;
  view: XeroConnectionView;
  lists: XeroLists;
  onMatch: (match: NonNullable<XeroConnectionView["match"]>, updatedAt: string) => void;
  sending: boolean;
  setSending: (sending: boolean) => void;
  onReconnect: () => void;
}

// The calendar most people are on comes first
function usableCalendars(lists: XeroLists): XeroCalendar[] {
  const people = (id: string) => lists.people.filter((person) => person.calendarId === id).length;
  return lists.calendars.filter((calendar) => calendar.type !== null).sort((left, right) => people(right.id) - people(left.id) || left.name.localeCompare(right.name));
}

function PeriodPicker({ store, view, lists, onMatch, sending, setSending, onReconnect }: PeriodPickerProps) {
  const { storeId } = store;
  const zone = storeTimeZone(store);
  const today = zone ? localMomentIn(zone, Date.now()).date : localToday();
  const calendars = usableCalendars(lists);
  const [calendarId, setCalendarId] = useState(calendars[0]?.id ?? "");
  const calendar = calendars.find((one) => one.id === calendarId);
  // The last pay period that is over
  const lastDone = calendar ? addDays(xeroPeriodOf(calendar, today)!.from, -1) : today;
  const [day, setDay] = useState(lastDone);
  const [period, setPeriod] = useState<XeroPeriodView | null>(null);
  const [problem, setProblem] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [matching, setMatching] = useState(false);

  useEffect(() => {
    if (!calendarId) return;
    let abandoned = false;
    setPeriod(null);
    setProblem("");
    fetchXeroPeriod(storeId, calendarId, day)
      .then((reply) => {
        if (!abandoned) setPeriod(reply);
      })
      .catch((caught: unknown) => {
        if (!abandoned) setProblem(words(caught));
      });
    return () => {
      abandoned = true;
    };
  }, [storeId, calendarId, day, attempt]);
  const reload = useCallback(() => setAttempt((count) => count + 1), []);

  if (!calendar) {
    return <p className="bannerNotice">There is no weekly, fortnightly, four weekly or monthly pay calendar in this Xero. Add one in Xero under Payroll settings, then read the names again below.</p>;
  }
  const shown = xeroPeriodOf(calendar, day)!;
  const isLast = shown.to >= lastDone;
  const stuck = sending || matching;
  return (
    <>
      <div className="xeroPeriodBar">
        {calendars.length > 1 && (
          <div>
            <label className="fieldLabel" htmlFor="xeroCalendar">
              Pay calendar
            </label>
            <select
              id="xeroCalendar"
              className="textField pickerSelect"
              value={calendarId}
              disabled={stuck}
              onChange={(event) => {
                const next = calendars.find((one) => one.id === event.target.value)!;
                setCalendarId(next.id);
                setDay(addDays(xeroPeriodOf(next, today)!.from, -1));
              }}
            >
              {calendars.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="rosterWeekBar">
          <button type="button" className="secondaryButton" aria-label="Previous pay period" disabled={stuck} onClick={() => setDay(addDays(shown.from, -1))}>
            {"\u2039"}
          </button>
          <p className="rosterWeekLabel" aria-live="polite">
            {dayRangeLabel(shown.from, shown.to)}
          </p>
          <button type="button" className="secondaryButton" aria-label="Next pay period" disabled={stuck || isLast} onClick={() => setDay(addDays(shown.to, 1))}>
            {"\u203a"}
          </button>
        </div>
      </div>
      {isLast && !matching && <p className="xeroQuiet">The last pay period that is over.</p>}
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}{" "}
          <button type="button" className="linkButton" onClick={reload}>
            Try again
          </button>
        </p>
      )}
      {!period && !problem && <p>Loading hours</p>}
      {period && matching && (
        <XeroMatchForm
          storeId={storeId}
          lists={lists}
          match={view.match!}
          updatedAt={view.matchUpdatedAt ?? null}
          view={period}
          onClose={() => setMatching(false)}
          onSaved={(match, updatedAt) => {
            setMatching(false);
            onMatch(match, updatedAt);
            reload();
          }}
        />
      )}
      {period && !matching && (
        <XeroSend storeId={storeId} calendarId={calendarId} view={period} onView={setPeriod} sending={sending} setSending={setSending} onMatch={() => setMatching(true)} onReload={reload} onReconnect={onReconnect} businessName={view.businessName ?? "Xero"} />
      )}
      {period && !matching && period.staffIds.length === 0 && (
        <p>
          <Link to="/times">Open Clock times</Link>
        </p>
      )}
    </>
  );
}

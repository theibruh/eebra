import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { OWNER_DECIDES_WORDS } from "@eebra/core/manager-access";
import { areaNameOf } from "@eebra/core/job-areas";
import { breakLines } from "@eebra/core/shift-breaks";
import { previewOffer, type OfferPreview } from "@eebra/core/shift-offers";
import { formatClockTime, formatDuration, measureShift } from "@eebra/core/shift-math";
import { AppFrame } from "../components/AppFrame";
import { LeaveShiftOpen } from "../components/LeaveShiftOpen";
import { NoStoresYet } from "../components/NoStoresYet";
import { StorePicker } from "../components/StorePicker";
import { useOwnerStores } from "../hooks/use-owner-stores";
import {
  approveShiftOffer,
  closeShiftOffer,
  fetchRosterWeek,
  fetchShiftOffers,
  fetchShiftTemplates,
  fetchStaff,
  type RosterWeekView,
  type ShiftOfferView,
  type ShiftTemplateView,
  type StaffView,
  type StoreView,
} from "../api-client";
import { dayLabel, stampLabel } from "../dates";
import { formatCents } from "../components/roster/roster-words";
import { ownerDecidesFor } from "../own-items";
import "./stores-page.css";
import "../components/request-parts.css";
import "./open-shifts-page.css";

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

interface Loaded {
  storeId: string;
  offers: ShiftOfferView[];
  staff: StaffView[];
  templates: ShiftTemplateView[];
  // The weeks someone asked for a shift in, for the cost and the roster rules
  weeks: Map<string, RosterWeekView>;
}

async function loadStore(storeId: string): Promise<Loaded> {
  const [offers, staff, templates] = await Promise.all([fetchShiftOffers(storeId), fetchStaff(storeId), fetchShiftTemplates(storeId)]);
  const starts = [...new Set(offers.filter((offer) => offer.status === "open" && offer.asks.length > 0).map((offer) => offer.weekStart))];
  const weeks = await Promise.all(starts.map((weekStart) => fetchRosterWeek(storeId, weekStart)));
  return {
    storeId,
    offers,
    staff,
    templates: [...templates].sort((left, right) => left.startTime.localeCompare(right.startTime)),
    weeks: new Map(starts.map((weekStart, index) => [weekStart, weeks[index]!])),
  };
}

function costWords(preview: OfferPreview, isSwap: boolean, staff: StaffView[]): string {
  const cents = preview.extraCents;
  if (cents === null) {
    const who = staff.find((person) => person.staffId === preview.notCosted?.staffId)?.fullName ?? "One of them";
    return `Can't cost it. ${who}: ${preview.notCosted?.why ?? "pay details not set"}`;
  }
  if (cents === 0) return isSwap ? "Costs the same as now" : "Adds nothing to the week's wages";
  return cents > 0 ? `Adds ${formatCents(cents)} to the week's wages` : `Takes ${formatCents(-cents)} off the week's wages`;
}

// Shifts that need someone: left open by a manager, or offered by the person who has them. A manager picks who gets each one.
export function OpenShiftsPage() {
  const { phase, failure, profile, canManage, stores, selectedStoreId, pickStore, retry } = useOwnerStores();
  const store = stores.find((option) => option.storeId === selectedStoreId);
  const [searchParams, setSearchParams] = useSearchParams();
  const [formDate, setFormDate] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadFailure, setLoadFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [doneWords, setDoneWords] = useState("");
  // Kept here, since a refused shift often leaves the list when it loads again
  const [refusal, setRefusal] = useState("");
  const [showAnswered, setShowAnswered] = useState(false);

  // A link from the Dashboard or Roster opens on its store, and on the form when it names a day
  useEffect(() => {
    if (phase !== "ready") return;
    const linkStoreId = searchParams.get("store");
    const day = searchParams.get("open");
    if (!linkStoreId && !day) return;
    if (linkStoreId && stores.some((option) => option.storeId === linkStoreId)) pickStore(linkStoreId);
    if (day !== null) setFormDate(/^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "");
    setSearchParams({}, { replace: true });
  }, [phase, stores, searchParams, pickStore, setSearchParams]);

  useEffect(() => {
    if (phase !== "ready" || !selectedStoreId) return;
    let abandoned = false;
    setLoadFailure("");
    loadStore(selectedStoreId)
      .then((next) => !abandoned && setLoaded(next))
      .catch((caught: unknown) => {
        if (!abandoned) setLoadFailure(describeFailure(caught));
      });
    return () => {
      abandoned = true;
    };
  }, [phase, selectedStoreId, attempt]);

  // Keeps what is on screen while it loads again after an answer
  const reload = () => setAttempt((count) => count + 1);
  const ready = loaded !== null && loaded.storeId === selectedStoreId;
  const waiting = ready ? loaded.offers.filter((offer) => offer.status === "open") : [];
  const answered = ready ? loaded.offers.filter((offer) => offer.status !== "open") : [];
  const toAnswer = waiting.filter((offer) => offer.asks.length > 0).length;
  const subtitle = !ready ? "" : toAnswer > 0 ? `${toAnswer === 1 ? "1 shift" : `${toAnswer} shifts`} someone asked for` : waiting.length > 0 ? "Nobody has asked yet" : "Nothing open";

  function choose(nextStoreId: string) {
    pickStore(nextStoreId);
    setFormDate(null);
    setDoneWords("");
    setRefusal("");
  }

  return (
    <AppFrame activeLabel="Open shifts" title="Open shifts" subtitle={subtitle} profile={profile}>
      {phase === "loading" && <p>Loading open shifts</p>}
      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your stores</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}
      {phase === "ready" && canManage && stores.length === 0 && (
        <NoStoresYet isOwner={profile?.role === "owner"} ownerEmail={profile?.ownerEmail} why="Shifts that need someone show here." />
      )}
      {phase === "ready" && canManage && store && (
        <>
          <div className="pageToolbar">
            <StorePicker fieldId="openShiftsStoreSelect" stores={stores} value={selectedStoreId} onChange={choose} />
            {ready && formDate === null && (
              <button type="button" className="primaryButton pageToolbarEnd" onClick={() => setFormDate("")}>
                Leave a shift open
              </button>
            )}
          </div>

          {doneWords && (
            <p className="bannerNotice" role="status">
              {doneWords}
            </p>
          )}
          {refusal && (
            <p className="bannerProblem" role="alert">
              {refusal}
            </p>
          )}
          {loadFailure && (
            <section className="readCard problemCard" role="alert">
              <h2 className="cardTitle">Could not load open shifts</h2>
              <p>{loadFailure}</p>
              <button type="button" className="secondaryButton" onClick={reload}>
                Try again
              </button>
            </section>
          )}
          {!ready && !loadFailure && <p>Loading open shifts</p>}

          {ready && formDate !== null && (
            <LeaveShiftOpen
              key={`${selectedStoreId}|${formDate}`}
              storeId={selectedStoreId}
              awardCode={store.awardCode}
              templates={loaded.templates}
              areas={store.areas}
              startDate={formDate}
              onDone={() => {
                setFormDate(null);
                setDoneWords("The shift is open. Staff who could work it can see it now.");
                reload();
              }}
              onClose={() => setFormDate(null)}
            />
          )}

          {ready && waiting.length === 0 && formDate === null && (
            <section className="readCard">
              <h2 className="cardTitle">No shifts need someone</h2>
              <p>Leave a shift open here and staff who could work it can ask for it.</p>
              <p>Staff can also offer a shift they can't work, from My shifts. Those wait here too, and nothing on the roster moves until you say so.</p>
            </section>
          )}

          {ready && waiting.length > 0 && (
            <ul className="requestList">
              {waiting.map((offer) => (
                <OfferCard
                  key={`${offer.date}|${offer.offerId}`}
                  offer={offer}
                  store={store}
                  loaded={loaded}
                  isOwnersCall={(staffId) => ownerDecidesFor(profile, selectedStoreId, staffId)}
                  onDone={(words) => {
                    setDoneWords(words);
                    setRefusal("");
                    reload();
                  }}
                  onRefused={(words) => {
                    setDoneWords("");
                    setRefusal(words);
                    reload();
                  }}
                />
              ))}
            </ul>
          )}

          {answered.length > 0 && (
            <section className="openAnswered">
              <button type="button" className="linkButton" aria-expanded={showAnswered} onClick={() => setShowAnswered((shown) => !shown)}>
                {showAnswered ? "Hide answered shifts" : `Show answered shifts (${answered.length})`}
              </button>
              {showAnswered && (
                <ul className="openAnsweredList">
                  {answered.map((offer) => (
                    <li key={`${offer.date}|${offer.offerId}`}>
                      <strong>
                        {dayLabel(offer.date)}, {timesOf(offer)}
                      </strong>
                      <span>
                        {offer.status === "filled"
                          ? `Given to ${offer.filledByName}${offer.ownerName ? `, it was ${offer.ownerName}'s` : ""}`
                          : offer.ownerName
                            ? `${offer.ownerName} keeps it`
                            : "Closed, nobody got it"}
                        {offer.answeredAt ? `. ${offer.answeredByEmail}, ${stampLabel(offer.answeredAt)}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
    </AppFrame>
  );
}

function timesOf(offer: ShiftOfferView): string {
  const span = measureShift(offer.shift.startTime, offer.shift.endTime, offer.shift.unpaidBreakMinutes);
  return `${formatClockTime(offer.shift.startTime)} to ${formatClockTime(offer.shift.endTime)}${span.crossesMidnight ? " next day" : ""}`;
}

interface OfferCardProps {
  offer: ShiftOfferView;
  store: StoreView;
  loaded: Loaded;
  isOwnersCall: (staffId: string) => boolean;
  onDone: (words: string) => void;
  onRefused: (words: string) => void;
}

function OfferCard({ offer, store, loaded, isOwnersCall, onDone, onRefused }: OfferCardProps) {
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const sending = useRef(false);
  const day = dayLabel(offer.date);
  const week = loaded.weeks.get(offer.weekStart);
  const previews = useMemo(() => {
    const found = new Map<string, OfferPreview>();
    if (!week) return found;
    const input = {
      store,
      weekStart: offer.weekStart,
      people: loaded.staff,
      shifts: [...week.shifts, ...week.nearbyShifts],
      templatePaidMinutes: new Map(loaded.templates.map((template) => [template.templateId, template.paidMinutes])),
    };
    for (const ask of offer.asks) {
      const preview = ask.block === null ? previewOffer(input, offer, ask.staffId) : null;
      if (preview) found.set(ask.staffId, preview);
    }
    return found;
  }, [offer, store, loaded, week]);

  async function run(work: () => Promise<string>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      onDone(await work());
    } catch (caught) {
      onRefused(`${day}, ${timesOf(offer)}: ${describeFailure(caught)}`);
    } finally {
      sending.current = false;
      setBusy(false);
      setClosing(false);
    }
  }

  const ownersCall = offer.ownerStaffId !== null && isOwnersCall(offer.ownerStaffId);
  const stuck = offer.changed || offer.locked;
  const paid = measureShift(offer.shift.startTime, offer.shift.endTime, offer.shift.unpaidBreakMinutes).paidMinutes;
  return (
    <li className="requestCard">
      <div className="requestTop">
        <div className="requestTitleBlock">
          <div className="requestTitle">
            {day}, {timesOf(offer)}
          </div>
          <div className="requestDays">
            {offer.shift.templateName}
            {offer.shift.area ? ` · ${areaNameOf(offer.shift.area, store.areas)}` : ""} · {formatDuration(paid)} paid
          </div>
        </div>
        <Link className="linkButton" to={`/roster?store=${encodeURIComponent(store.storeId)}&day=${offer.date}`}>
          Open roster
        </Link>
      </div>
      {offer.shift.breaks && offer.shift.breaks.length > 0 && <p className="openBreak">{breakLines(offer.shift).join(" · ")}</p>}
      {offer.shift.staffNote && <p className="requestNote">Note: {offer.shift.staffNote}</p>}
      {offer.ownerName && !stuck && (
        <p className="requestNote">
          {offer.ownerName} can't work it, and offered it to {offer.toName ?? "everyone who could"}. It stays {offer.ownerName}'s until you give it to someone.
        </p>
      )}
      {offer.saidNo && <p className="requestNote">{offer.toName} said no.</p>}
      {offer.changed && <p className="requestOverride">The roster changed after {offer.ownerName ?? "someone"} offered this, so it can't be given away from here.</p>}
      {offer.locked && <p className="requestOverride">This week is locked, so nobody can be given this shift.</p>}

      {!stuck && offer.asks.length === 0 && !offer.saidNo && <p className="requestDecision">Nobody has asked for it yet.</p>}
      {!stuck && offer.asks.length > 0 && (
        <ul className="openAsks">
          {offer.asks.map((ask) => {
            const preview = previews.get(ask.staffId);
            const ownerDecides = ownersCall || isOwnersCall(ask.staffId);
            return (
              <li key={ask.staffId}>
                <div className="openAskWords">
                  <strong>{ask.fullName}</strong>
                  <span>Asked {stampLabel(ask.at)}</span>
                  {ask.block && <span className="openWarn">{ask.block}</span>}
                  {preview && (
                    <>
                      <span>{costWords(preview, offer.ownerStaffId !== null, loaded.staff)}</span>
                      <span>
                        {formatDuration(preview.weekMinutes)} that week with this shift
                        {preview.pastLimitMinutes !== null && <b className="openWarn">, past their limit of {formatDuration(preview.pastLimitMinutes)}</b>}
                      </span>
                      {preview.rules.map((rule) => (
                        <span key={rule.text} className={rule.severity === "mustFix" ? "openMust" : "openWarn"}>
                          {rule.severity === "mustFix" ? "Breaks a rule: " : "Check: "}
                          {rule.text}
                        </span>
                      ))}
                    </>
                  )}
                </div>
                {!ask.block &&
                  (ownerDecides ? (
                    <span className="requestDecision">{OWNER_DECIDES_WORDS}</span>
                  ) : (
                    <button
                      type="button"
                      className="primaryButton"
                      disabled={busy}
                      aria-label={`Give ${ask.fullName} the shift on ${day}`}
                      onClick={() =>
                        void run(async () => {
                          const done = await approveShiftOffer(store.storeId, offer, ask.staffId);
                          return done.published
                            ? `${done.fullName} has the shift on ${day}, and staff can see it now.`
                            : `${done.fullName} has the shift on ${day}. They see it once you publish that week.`;
                        })
                      }
                    >
                      Give them the shift
                    </button>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
      <div className="requestActions">
        {closing ? (
          <>
            <span className="requestConfirmText">{offer.ownerName ? `Say no? ${offer.ownerName} keeps the shift.` : "Close it? Staff won't see it any more."}</span>
            <button
              type="button"
              className="dangerButtonFilled"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await closeShiftOffer(store.storeId, offer);
                  return offer.ownerName ? `${offer.ownerName} keeps the shift on ${day}.` : `The shift on ${day} is closed.`;
                })
              }
            >
              {offer.ownerName ? "Yes, say no" : "Yes, close it"}
            </button>
            <button type="button" className="secondaryButton" disabled={busy} onClick={() => setClosing(false)}>
              Go back
            </button>
          </>
        ) : (
          <button type="button" className="secondaryButton" disabled={busy} onClick={() => setClosing(true)}>
            {offer.ownerName ? `Say no, ${offer.ownerName.split(" ")[0]} keeps it` : "Close this shift"}
          </button>
        )}
      </div>
    </li>
  );
}

import { useEffect, useState, type FormEvent } from "react";
import { AppFrame } from "../components/AppFrame";
import {
  AvailabilityDetails,
  AvailabilityEditor,
  WeekSummary,
  draftFromWeek,
  weekFromDraft,
  type WeekDraft,
} from "../components/AvailabilityParts";
import {
  cancelMyAvailability,
  fetchMyAvailability,
  fetchWhoAmI,
  submitMyAvailability,
  type AvailabilityView,
  type MyRequestPlace,
  type WhoAmIPayload,
} from "../api-client";
import { AVAILABILITY_HORIZON_DAYS, availabilityFor, planAvailabilityNotice, readAvailabilityDraft, sameAvailability } from "@eebra/core/staff-availability";
import { planStaffCancel } from "@eebra/core/staff-requests";
import { addDays } from "@eebra/core/roster-week";
import { dayLabel, localToday } from "../dates";
import "./stores-page.css";
import "../components/request-parts.css";

type LoadPhase = "loading" | "ready" | "failed";

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function daysWord(days: number): string {
  return days === 1 ? "1 day" : `${days} days`;
}

// The pattern in force on a day for one store's changes, or null when nothing is on record (any time)
function patternInForce(changes: AvailabilityView[], staffId: string, date: string) {
  return availabilityFor(
    changes.filter((change) => change.status === "approved").map((change) => ({ staffId: change.staffId, effectiveFrom: change.effectiveFrom, days: change.days })),
    staffId,
    date,
  );
}

// A staff member's weekly availability: see what is on record, propose a change from a later date, cancel it.
export function MyAvailabilityPage() {
  const [loadPhase, setLoadPhase] = useState<LoadPhase>("loading");
  const [loadFailure, setLoadFailure] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [places, setPlaces] = useState<MyRequestPlace[]>([]);
  const [changes, setChanges] = useState<AvailabilityView[]>([]);

  const [storeId, setStoreId] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [draft, setDraft] = useState<WeekDraft>(() => draftFromWeek(null));
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [formProblem, setFormProblem] = useState("");
  const [sentNote, setSentNote] = useState("");

  const [pendingCancelId, setPendingCancelId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [listProblem, setListProblem] = useState("");

  const today = localToday();

  useEffect(() => {
    let abandoned = false;
    setLoadPhase("loading");
    Promise.all([fetchWhoAmI(), fetchMyAvailability()])
      .then(([who, mine]) => {
        if (abandoned) return;
        setProfile(who);
        setPlaces(mine.places);
        setChanges(mine.changes);
        const first = mine.places[0];
        setStoreId((current) => (mine.places.some((place) => place.storeId === current) ? current : (first?.storeId ?? "")));
        if (first) {
          const inForce = patternInForce(mine.changes.filter((change) => change.storeId === first.storeId), first.staffId, localToday());
          setDraft(draftFromWeek(inForce));
          setEffectiveFrom(addDays(localToday(), first.policies.availabilityNoticeDays));
        }
        setLoadPhase("ready");
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setLoadFailure(describeFailure(caught));
        setLoadPhase("failed");
      });
    return () => {
      abandoned = true;
    };
  }, [attemptCount]);

  const place = places.find((candidate) => candidate.storeId === storeId);
  const placeChanges = changes.filter((change) => change.storeId === storeId);
  const current = place ? patternInForce(placeChanges, place.staffId, today) : null;
  const waiting = placeChanges.find((change) => change.status === "pending");

  function chooseStore(nextStoreId: string) {
    setStoreId(nextStoreId);
    const next = places.find((candidate) => candidate.storeId === nextStoreId);
    if (!next) return;
    setDraft(draftFromWeek(patternInForce(changes.filter((change) => change.storeId === nextStoreId), next.staffId, today)));
    setEffectiveFrom(addDays(today, next.policies.availabilityNoticeDays));
  }

  let noticeHint: { text: string; warn: boolean } | null = null;
  if (place && effectiveFrom > addDays(today, AVAILABILITY_HORIZON_DAYS)) {
    noticeHint = { text: "That's more than a year away. Pick a start date within a year.", warn: true };
  } else if (place && effectiveFrom && effectiveFrom >= today) {
    const plan = planAvailabilityNotice(effectiveFrom, today, place.policies);
    noticeHint = plan.shortNotice
      ? {
          text: `This is short notice: ${daysWord(plan.daysGiven)} and ${place.storeName} asks for ${daysWord(plan.daysRequired)}. You can still send it. A manager has to approve it and give a reason.`,
          warn: true,
        }
      : { text: `You're giving ${daysWord(plan.daysGiven)}${plan.daysGiven === 1 ? "'s" : "'"} notice. ${place.storeName} asks for ${daysWord(plan.daysRequired)}.`, warn: false };
  }

  async function handleSend(event: FormEvent) {
    event.preventDefault();
    setSentNote("");
    if (!place) {
      setFormProblem("Pick a store.");
      return;
    }
    const week = weekFromDraft(draft);
    if ("problem" in week) {
      setFormProblem(week.problem);
      return;
    }
    const reading = readAvailabilityDraft({ days: week.days, effectiveFrom, note }, today);
    if (!reading.ok) {
      setFormProblem(reading.message);
      return;
    }
    if (sameAvailability(reading.draft.days, patternInForce(placeChanges, place.staffId, reading.draft.effectiveFrom))) {
      setFormProblem("That's what your manager already has for you. Change a day first.");
      return;
    }
    setSending(true);
    setFormProblem("");
    try {
      const made = await submitMyAvailability(place.storeId, reading.draft, today);
      setChanges((existing) => [made, ...existing]);
      setNote("");
      setSentNote(made.shortNotice ? "Sent. It was short notice, so a manager has to approve it with a reason." : "Sent. Your manager will answer it.");
    } catch (caught) {
      setFormProblem(describeFailure(caught));
    } finally {
      setSending(false);
    }
  }

  async function confirmCancel(change: AvailabilityView) {
    setCancellingId(change.availabilityId);
    setListProblem("");
    try {
      const changed = await cancelMyAvailability(change, today);
      setChanges((existing) => existing.map((item) => (item.availabilityId === changed.availabilityId ? changed : item)));
      setPendingCancelId(null);
    } catch (caught) {
      setListProblem(describeFailure(caught));
    } finally {
      setCancellingId(null);
    }
  }

  const subtitle = loadPhase === "ready" && places.length > 0 ? (places.length === 1 ? `At ${places[0]?.storeName ?? ""}` : `At ${places.length} stores`) : "";

  return (
    <AppFrame activeLabel="Availability" title="Availability" subtitle={subtitle} profile={profile}>
      {loadPhase === "loading" && <p>Loading your availability</p>}

      {loadPhase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your availability</h2>
          <p>{loadFailure}</p>
          <button type="button" className="secondaryButton" onClick={() => setAttemptCount((count) => count + 1)}>
            Try again
          </button>
        </section>
      )}

      {loadPhase === "ready" && places.length === 0 && (
        <section className="readCard">
          <h2 className="cardTitle">Not on a Staff list</h2>
          <p>You're not on any store's Staff list, so there is nobody to tell your availability to. Ask your manager to add you.</p>
        </section>
      )}

      {loadPhase === "ready" && place && (
        <>
          {places.length > 1 && (
            <div>
              <label className="fieldLabel" htmlFor="avail-store">
                Store
              </label>
              <select id="avail-store" className="textField pickerSelect" value={storeId} disabled={sending} onChange={(event) => chooseStore(event.target.value)}>
                {places.map((choice) => (
                  <option key={choice.storeId} value={choice.storeId}>
                    {choice.storeName}
                  </option>
                ))}
              </select>
            </div>
          )}

          <section className="requestCard">
            <h2 className="requestSectionTitle">Your availability now</h2>
            {current ? <WeekSummary days={current} /> : <p>Nothing on record, so your manager treats you as free any time.</p>}
          </section>

          {waiting ? (
            <p className="requestHint">You have a change waiting for an answer, shown below. Cancel it first if you want to send a different one.</p>
          ) : (
            <form className="requestForm" onSubmit={(event) => void handleSend(event)} noValidate>
              <h2 className="requestSectionTitle">Change your availability</h2>
              <div>
                <label className="fieldLabel" htmlFor="avail-from">
                  Starts on
                </label>
                <input id="avail-from" className="textField" type="date" min={today} value={effectiveFrom} disabled={sending} onChange={(event) => setEffectiveFrom(event.target.value)} />
                <p className="fieldHint">Your current availability stays until this day.</p>
              </div>
              <AvailabilityEditor draft={draft} onChange={setDraft} disabled={sending} />
              <div>
                <label className="fieldLabel" htmlFor="avail-note">
                  Note for your manager (optional)
                </label>
                <textarea id="avail-note" className="textField" rows={2} maxLength={200} value={note} disabled={sending} onChange={(event) => setNote(event.target.value)} />
              </div>
              {noticeHint && <p className={`requestHint${noticeHint.warn ? " requestHintWarn" : ""}`}>{noticeHint.text}</p>}
              {formProblem && (
                <p className="bannerProblem" role="alert">
                  {formProblem}
                </p>
              )}
              {sentNote && <p className="requestHint">{sentNote}</p>}
              <div className="storeFormActions">
                <button type="submit" className="primaryButton" disabled={sending}>
                  {sending ? "Sending" : "Send change"}
                </button>
              </div>
            </form>
          )}

          <h2 className="requestSectionTitle">Your changes</h2>
          {listProblem && (
            <p className="bannerProblem" role="alert">
              {listProblem}
            </p>
          )}
          {placeChanges.length === 0 && (
            <section className="readCard">
              <p>No changes yet.</p>
            </section>
          )}
          <ul className="requestList">
            {placeChanges.map((change) => {
              const canCancel = planStaffCancel({ status: change.status, startDate: change.effectiveFrom }, today).ok;
              return (
                <li key={change.availabilityId} className="requestCard">
                  <AvailabilityDetails change={change} />
                  {canCancel && (
                    <div className="requestActions">
                      {pendingCancelId === change.availabilityId ? (
                        <>
                          <span className="requestConfirmText">Cancel this change?</span>
                          <button type="button" className="dangerButtonFilled" disabled={cancellingId === change.availabilityId} onClick={() => void confirmCancel(change)}>
                            {cancellingId === change.availabilityId ? "Cancelling" : "Yes, cancel"}
                          </button>
                          <button type="button" className="secondaryButton" disabled={cancellingId === change.availabilityId} onClick={() => setPendingCancelId(null)}>
                            Keep
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="secondaryButton"
                          onClick={() => {
                            setListProblem("");
                            setPendingCancelId(change.availabilityId);
                          }}
                        >
                          Cancel change
                        </button>
                      )}
                    </div>
                  )}
                  {change.status === "approved" && change.effectiveFrom > today && <p className="fieldHint">Starts {dayLabel(change.effectiveFrom)}</p>}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </AppFrame>
  );
}

import { useEffect, useState, type FormEvent } from "react";
import { AppFrame } from "../components/AppFrame";
import { RequestDetails } from "../components/RequestParts";
import {
  ApiRejection,
  cancelMyRequest,
  fetchMyRequests,
  fetchWhoAmI,
  submitMyRequest,
  type MyRequestPlace,
  type RequestView,
  type WhoAmIPayload,
} from "../api-client";
import { REQUEST_KINDS, REQUEST_KIND_LABELS, isActiveStatus, isFarAhead, planNotice, planStaffCancel, readRequestDraft, type RequestKind } from "@eebra/core/staff-requests";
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

// A staff member's time off: ask for days off, see the answers, cancel. Owners and managers who also work
// shifts use it for their own requests; the manager's inbox is a separate page.
export function MyRequestsPage() {
  const [loadPhase, setLoadPhase] = useState<LoadPhase>("loading");
  const [loadFailure, setLoadFailure] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [places, setPlaces] = useState<MyRequestPlace[]>([]);
  const [requests, setRequests] = useState<RequestView[]>([]);

  const [storeId, setStoreId] = useState("");
  const [kind, setKind] = useState<RequestKind>("unavailable");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [formProblem, setFormProblem] = useState("");
  const [sentNote, setSentNote] = useState("");

  const [pendingCancelId, setPendingCancelId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [listProblem, setListProblem] = useState("");

  useEffect(() => {
    let abandoned = false;
    setLoadPhase("loading");
    Promise.all([fetchWhoAmI(), fetchMyRequests()])
      .then(([who, mine]) => {
        if (abandoned) return;
        setProfile(who);
        setPlaces(mine.places);
        setRequests(mine.requests);
        setStoreId((current) => (mine.places.some((place) => place.storeId === current) ? current : (mine.places[0]?.storeId ?? "")));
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

  const today = localToday();
  const place = places.find((candidate) => candidate.storeId === storeId);
  const earliestDay = kind === "personalLeave" ? addDays(today, -14) : today;

  // What the notice rule says about the days picked so far, shown before they press send
  let noticeHint: { text: string; warn: boolean } | null = null;
  if (place && startDate) {
    const reading = readRequestDraft({ kind, startDate, endDate: endDate || startDate, note: null }, today);
    if (reading.ok) {
      if (isFarAhead(startDate, today)) {
        noticeHint = { text: `${dayLabel(startDate)} is more than a year away. Check the year before you send it.`, warn: true };
      } else if (kind === "personalLeave") {
        noticeHint = { text: "Sick and carer's leave doesn't need notice. Tell your manager as soon as you can.", warn: false };
      } else {
        const plan = planNotice(reading.draft, today, place.policies);
        noticeHint = plan.shortNotice
          ? {
              text: `This is short notice: ${daysWord(plan.daysGiven)} and ${place.storeName} asks for ${daysWord(plan.daysRequired)}. You can still send it. A manager has to approve it and give a reason.`,
              warn: true,
            }
          : { text: `You're giving ${daysWord(plan.daysGiven)}${plan.daysGiven === 1 ? "'s" : "'"} notice. ${place.storeName} asks for ${daysWord(plan.daysRequired)}.`, warn: false };
      }
    }
  }

  async function handleSend(event: FormEvent) {
    event.preventDefault();
    setSentNote("");
    if (!place) {
      setFormProblem("Pick a store.");
      return;
    }
    if (!startDate) {
      setFormProblem("Pick the first day.");
      return;
    }
    const lastDay = endDate || startDate;
    const reading = readRequestDraft({ kind, startDate, endDate: lastDay, note }, today);
    if (!reading.ok) {
      setFormProblem(reading.message);
      return;
    }
    setSending(true);
    setFormProblem("");
    try {
      const made = await submitMyRequest(place.storeId, reading.draft, today);
      setRequests((current) => [made, ...current].sort((left, right) => right.startDate.localeCompare(left.startDate)));
      setStartDate("");
      setEndDate("");
      setNote("");
      setSentNote(made.shortNotice ? "Request sent. It was short notice, so a manager has to approve it with a reason." : "Request sent. Your manager will answer it.");
    } catch (caught) {
      setFormProblem(describeFailure(caught));
      // Often their own request, sent a moment ago on a connection that dropped before the answer. Show the list as it is now.
      if (caught instanceof ApiRejection && caught.statusCode === 409) {
        const fresh = await fetchMyRequests().catch(() => null);
        if (fresh) {
          setRequests(fresh.requests);
          const { draft } = reading;
          const same = fresh.requests.some(
            (item) => item.storeId === place.storeId && isActiveStatus(item.status) && item.kind === draft.kind && item.startDate === draft.startDate && item.endDate === draft.endDate,
          );
          if (same) setFormProblem("This one is already in. It's in your list below.");
        }
      }
    } finally {
      setSending(false);
    }
  }

  async function confirmCancel(request: RequestView) {
    setCancellingId(request.requestId);
    setListProblem("");
    try {
      const changed = await cancelMyRequest(request, today);
      setRequests((current) => current.map((item) => (item.requestId === changed.requestId ? changed : item)));
      setPendingCancelId(null);
    } catch (caught) {
      setListProblem(describeFailure(caught));
    } finally {
      setCancellingId(null);
    }
  }

  const subtitle = loadPhase === "ready" && places.length > 0 ? (places.length === 1 ? `At ${places[0]?.storeName ?? ""}` : `At ${places.length} stores`) : "";

  return (
    <AppFrame activeLabel="Time off" title="Time off" subtitle={subtitle} profile={profile}>
      {loadPhase === "loading" && <p>Loading your requests</p>}

      {loadPhase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your requests</h2>
          <p>{loadFailure}</p>
          <button type="button" className="secondaryButton" onClick={() => setAttemptCount((count) => count + 1)}>
            Try again
          </button>
        </section>
      )}

      {loadPhase === "ready" && places.length === 0 && (
        <section className="readCard">
          <h2 className="cardTitle">Not on a Staff list</h2>
          <p>You're not on any store's Staff list, so there is nobody to ask for time off. Ask your manager to add you.</p>
        </section>
      )}

      {loadPhase === "ready" && places.length > 0 && (
        <>
          <form className="requestForm" onSubmit={(event) => void handleSend(event)} noValidate>
            <h2 className="requestSectionTitle">Ask for time off</h2>
            {places.length > 1 && (
              <div>
                <label className="fieldLabel" htmlFor="request-store">
                  Store
                </label>
                <select id="request-store" className="textField pickerSelect" value={storeId} disabled={sending} onChange={(event) => setStoreId(event.target.value)}>
                  {places.map((choice) => (
                    <option key={choice.storeId} value={choice.storeId}>
                      {choice.storeName}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="fieldLabel" htmlFor="request-kind">
                What is it
              </label>
              <select
                id="request-kind"
                className="textField pickerSelect"
                value={kind}
                disabled={sending}
                onChange={(event) => setKind(event.target.value as RequestKind)}
              >
                {REQUEST_KINDS.map((choice) => (
                  <option key={choice} value={choice}>
                    {REQUEST_KIND_LABELS[choice]}
                  </option>
                ))}
              </select>
            </div>
            <div className="requestDateRow">
              <div>
                <label className="fieldLabel" htmlFor="request-start">
                  First day
                </label>
                <input
                  id="request-start"
                  className="textField"
                  type="date"
                  min={earliestDay}
                  value={startDate}
                  disabled={sending}
                  onChange={(event) => {
                    setStartDate(event.target.value);
                    if (endDate && event.target.value && endDate < event.target.value) setEndDate(event.target.value);
                  }}
                />
              </div>
              <div>
                <label className="fieldLabel" htmlFor="request-end">
                  Last day
                </label>
                <input
                  id="request-end"
                  className="textField"
                  type="date"
                  min={startDate || earliestDay}
                  value={endDate}
                  disabled={sending}
                  onChange={(event) => setEndDate(event.target.value)}
                />
                <p className="fieldHint">Leave blank for one day.</p>
              </div>
            </div>
            <div>
              <label className="fieldLabel" htmlFor="request-note">
                Note for your manager (optional)
              </label>
              <textarea
                id="request-note"
                className="textField"
                rows={2}
                maxLength={200}
                value={note}
                disabled={sending}
                onChange={(event) => setNote(event.target.value)}
              />
              <p className="fieldHint">No medical details needed.</p>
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
                {sending ? "Sending" : "Send request"}
              </button>
            </div>
          </form>

          <h2 className="requestSectionTitle">Your requests</h2>
          {listProblem && (
            <p className="bannerProblem" role="alert">
              {listProblem}
            </p>
          )}
          {requests.length === 0 && (
            <section className="readCard">
              <p>No requests yet.</p>
            </section>
          )}
          <ul className="requestList">
            {requests.map((request) => {
              const canCancel = planStaffCancel(request, today).ok;
              const storeName = places.length > 1 ? places.find((candidate) => candidate.storeId === request.storeId)?.storeName : undefined;
              return (
                <li key={request.requestId} className="requestCard">
                  <RequestDetails request={request} heading={storeName} />
                  {canCancel && (
                    <div className="requestActions">
                      {pendingCancelId === request.requestId ? (
                        <>
                          <span className="requestConfirmText">Cancel this request?</span>
                          <button type="button" className="dangerButtonFilled" disabled={cancellingId === request.requestId} onClick={() => void confirmCancel(request)}>
                            {cancellingId === request.requestId ? "Cancelling" : "Yes, cancel"}
                          </button>
                          <button type="button" className="secondaryButton" disabled={cancellingId === request.requestId} onClick={() => setPendingCancelId(null)}>
                            Keep
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="secondaryButton"
                          onClick={() => {
                            setListProblem("");
                            setPendingCancelId(request.requestId);
                          }}
                        >
                          Cancel request
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </AppFrame>
  );
}

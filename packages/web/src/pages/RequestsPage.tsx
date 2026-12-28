import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AppFrame } from "../components/AppFrame";
import { NoStoresYet } from "../components/NoStoresYet";
import { OwnerContact } from "../components/OwnerContact";
import { RequestDetails } from "../components/RequestParts";
import { StorePicker } from "../components/StorePicker";
import { useOwnerStores } from "../hooks/use-owner-stores";
import {
  createStoreRequest,
  decideStoreRequest,
  fetchStaff,
  fetchStoreRequests,
  type RequestView,
  type StaffView,
} from "../api-client";
import { REQUEST_KINDS, REQUEST_KIND_LABELS, planNotice, readRequestDraft, type RequestKind } from "@eebra/core/staff-requests";
import { addDays, weekStartFor } from "@eebra/core/roster-week";
import { OWNER_DECIDES_WORDS } from "@eebra/core/manager-access";
import { dayLabel, localToday } from "../dates";
import { ownerDecidesFor } from "../own-items";
import "./stores-page.css";
import "../components/request-parts.css";

type Filter = "waiting" | "approved" | "all";
type ListPhase = "idle" | "loading" | "ready" | "failed";
type PendingAction = { requestId: string; action: "approve" | "reject" | "cancel" } | null;

const FILTER_LABELS: Record<Filter, string> = { waiting: "Waiting", approved: "Approved", all: "All" };

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function daysWord(days: number): string {
  return days === 1 ? "1 day" : `${days} days`;
}

// "On the roster Fri 1 Jan and Sat 2 Jan. Approving doesn't take the shifts off, so find cover."
function rosteredWords(request: RequestView): string {
  const days = (request.rosteredOn ?? []).map(dayLabel);
  const shown = days.length > 4 ? [...days.slice(0, 3), `${days.length - 3} more days`] : days;
  const list = shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]!}`;
  const shifts = days.length === 1 ? "shift" : "shifts";
  return request.status === "pending"
    ? `On the roster ${list}. Approving won't take the ${shifts} off, so you'll need to find cover.`
    : `Still on the roster ${list}. Take the ${shifts} off or find cover.`;
}

// The owner's and managers' inbox for time off: answer what staff asked, and enter a request for someone
export function RequestsPage() {
  const { phase, failure, profile, canManage, stores, selectedStoreId, pickStore, retry } = useOwnerStores();
  const store = stores.find((option) => option.storeId === selectedStoreId);

  // Links such as /requests?store=ID open on that store, then the address is cleared so the picker works as normal
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    if (phase !== "ready") return;
    const linkStoreId = searchParams.get("store");
    if (!linkStoreId) return;
    if (stores.some((option) => option.storeId === linkStoreId)) pickStore(linkStoreId);
    setSearchParams({}, { replace: true });
  }, [phase, stores, searchParams, pickStore, setSearchParams]);

  const [listPhase, setListPhase] = useState<ListPhase>("idle");
  const [listFailure, setListFailure] = useState("");
  const [listAttempt, setListAttempt] = useState(0);
  const [requests, setRequests] = useState<RequestView[]>([]);
  const [staffRows, setStaffRows] = useState<StaffView[]>([]);
  const [filter, setFilter] = useState<Filter>("waiting");

  const [pending, setPending] = useState<PendingAction>(null);
  const [reasonText, setReasonText] = useState("");
  const [working, setWorking] = useState(false);
  const [rowProblem, setRowProblem] = useState("");

  const [formOpen, setFormOpen] = useState(false);
  const [formStaffId, setFormStaffId] = useState("");
  const [formKind, setFormKind] = useState<RequestKind>("annualLeave");
  const [formStart, setFormStart] = useState("");
  const [formEnd, setFormEnd] = useState("");
  const [formNote, setFormNote] = useState("");
  const [formReason, setFormReason] = useState("");
  const [formProblem, setFormProblem] = useState("");
  const [saving, setSaving] = useState(false);

  const today = localToday();

  useEffect(() => {
    if (phase !== "ready" || !selectedStoreId) return;
    let abandoned = false;
    setListPhase("loading");
    setPending(null);
    setRowProblem("");
    setFormOpen(false);
    Promise.all([fetchStoreRequests(selectedStoreId, localToday()), fetchStaff(selectedStoreId)])
      .then(([loadedRequests, loadedStaff]) => {
        if (abandoned) return;
        setRequests(loadedRequests);
        setStaffRows([...loadedStaff].sort((left, right) => left.fullName.localeCompare(right.fullName)));
        setListPhase("ready");
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setListFailure(describeFailure(caught));
        setListPhase("failed");
      });
    return () => {
      abandoned = true;
    };
  }, [phase, selectedStoreId, listAttempt]);

  const isOwnersCall = (staffId: string) => ownerDecidesFor(profile, selectedStoreId, staffId);
  const waiting = requests.filter((request) => request.status === "pending" && !isOwnersCall(request.staffId));
  // Entering one for yourself is approving it yourself
  const pickable = staffRows.filter((person) => !isOwnersCall(person.staffId));
  const shown = requests.filter((request) => (filter === "waiting" ? request.status === "pending" : filter === "approved" ? request.status === "approved" : true));

  function replaceRequest(changed: RequestView) {
    setRequests((current) => current.map((item) => (item.requestId === changed.requestId ? { ...changed, staffName: item.staffName, rosteredOn: item.rosteredOn } : item)));
  }

  async function runAction(request: RequestView, action: "approve" | "reject" | "cancel", reason: string | null) {
    setWorking(true);
    setRowProblem("");
    try {
      replaceRequest(await decideStoreRequest(request, action, reason));
      setPending(null);
      setReasonText("");
    } catch (caught) {
      setRowProblem(describeFailure(caught));
    } finally {
      setWorking(false);
    }
  }

  function startAction(request: RequestView, action: "approve" | "reject" | "cancel") {
    setRowProblem("");
    setReasonText("");
    // Approving one with enough notice needs no questions
    if (action === "approve" && !request.shortNotice) {
      void runAction(request, "approve", null);
      return;
    }
    setPending({ requestId: request.requestId, action });
  }

  function confirmAction(request: RequestView, action: "approve" | "reject" | "cancel") {
    const reason = reasonText.trim();
    if (action === "approve" && reason.length === 0) {
      setRowProblem("Write why you are approving it. It is kept on record.");
      return;
    }
    void runAction(request, action, reason.length > 0 ? reason : null);
  }

  // Notice hint for the "enter a request" form
  const formDraft = formStart ? readRequestDraft({ kind: formKind, startDate: formStart, endDate: formEnd || formStart, note: formNote }, today) : null;
  const formNotice = store && formDraft?.ok ? planNotice(formDraft.draft, today, store.policies) : null;

  function openForm() {
    setFormOpen(true);
    setFormProblem("");
    setFormStaffId((current) => (pickable.some((person) => person.staffId === current) ? current : (pickable[0]?.staffId ?? "")));
  }

  async function handleEnter(event: FormEvent) {
    event.preventDefault();
    if (!store) return;
    if (!formStaffId) {
      setFormProblem("Pick the person.");
      return;
    }
    if (!formStart) {
      setFormProblem("Pick the first day.");
      return;
    }
    const reading = readRequestDraft({ kind: formKind, startDate: formStart, endDate: formEnd || formStart, note: formNote }, today);
    if (!reading.ok) {
      setFormProblem(reading.message);
      return;
    }
    const notice = planNotice(reading.draft, today, store.policies);
    const reason = formReason.trim();
    if (notice.shortNotice && reason.length === 0) {
      setFormProblem("This is short notice. Write why you are approving it. It is kept on record.");
      return;
    }
    setSaving(true);
    setFormProblem("");
    try {
      const made = await createStoreRequest(store.storeId, formStaffId, reading.draft, today, reason.length > 0 ? reason : null);
      const name = staffRows.find((person) => person.staffId === made.staffId)?.fullName ?? "Removed person";
      setRequests((current) => [...current, { ...made, staffName: name }].sort((left, right) => left.startDate.localeCompare(right.startDate)));
      setFormOpen(false);
      setFormStart("");
      setFormEnd("");
      setFormNote("");
      setFormReason("");
      setFilter("approved");
    } catch (caught) {
      setFormProblem(describeFailure(caught));
    } finally {
      setSaving(false);
    }
  }

  const subtitle = phase === "ready" && listPhase === "ready" ? (waiting.length === 0 ? "Nothing waiting" : `${waiting.length} waiting`) : "";

  return (
    <AppFrame activeLabel="Requests" title="Requests" subtitle={subtitle} profile={profile}>
      {phase === "loading" && <p>Loading your requests</p>}

      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your stores</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}

      {phase === "ready" && !canManage && (
        <section className="readCard">
          <h2 className="cardTitle">Managers only</h2>
          <p>
            <OwnerContact ownerEmail={profile?.ownerEmail} task="to answer time off requests" />.
          </p>
        </section>
      )}

      {phase === "ready" && canManage && stores.length === 0 && <NoStoresYet isOwner={profile?.role === "owner"} ownerEmail={profile?.ownerEmail} why="Time off that a store's staff ask for shows here." />}

      {phase === "ready" && canManage && stores.length > 0 && (
        <>
          <div className="pageToolbar">
            <StorePicker fieldId="requestsStoreSelect" stores={stores} value={selectedStoreId} onChange={pickStore} disabled={saving} />
            {listPhase === "ready" && !formOpen && (
              <button type="button" className="secondaryButton pageToolbarEnd" onClick={openForm} disabled={pickable.length === 0}>
                Enter a request for someone
              </button>
            )}
          </div>

          {listPhase === "loading" && <p>Loading requests</p>}

          {listPhase === "failed" && (
            <section className="readCard problemCard" role="alert">
              <h2 className="cardTitle">Could not load requests for this store</h2>
              <p>{listFailure}</p>
              <button type="button" className="secondaryButton" onClick={() => setListAttempt((count) => count + 1)}>
                Try again
              </button>
            </section>
          )}

          {listPhase === "ready" && store && (
            <>
              <div className="storeToolbar">
                {(Object.keys(FILTER_LABELS) as Filter[]).map((choice) => (
                  <button
                    key={choice}
                    type="button"
                    className={filter === choice ? "primaryButton" : "secondaryButton"}
                    aria-pressed={filter === choice}
                    onClick={() => setFilter(choice)}
                  >
                    {FILTER_LABELS[choice]}
                    {choice === "waiting" && waiting.length > 0 ? ` (${waiting.length})` : ""}
                  </button>
                ))}
              </div>

              {formOpen && (
                <form className="requestForm" onSubmit={(event) => void handleEnter(event)} noValidate>
                  <h2 className="requestSectionTitle">Enter a request for someone</h2>
                  <p className="fieldHint">For a phone call or a note. It is approved straight away.</p>
                  <div>
                    <label className="fieldLabel" htmlFor="enter-person">
                      Person
                    </label>
                    <select id="enter-person" className="textField pickerSelect" value={formStaffId} disabled={saving} onChange={(event) => setFormStaffId(event.target.value)}>
                      {pickable.map((person) => (
                        <option key={person.staffId} value={person.staffId}>
                          {person.fullName}
                        </option>
                      ))}
                    </select>
                    {pickable.length < staffRows.length && <p className="fieldHint">You aren't in this list. {OWNER_DECIDES_WORDS}. Ask for yours from My shifts.</p>}
                  </div>
                  <div>
                    <label className="fieldLabel" htmlFor="enter-kind">
                      What is it
                    </label>
                    <select id="enter-kind" className="textField pickerSelect" value={formKind} disabled={saving} onChange={(event) => setFormKind(event.target.value as RequestKind)}>
                      {REQUEST_KINDS.map((choice) => (
                        <option key={choice} value={choice}>
                          {REQUEST_KIND_LABELS[choice]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="requestDateRow">
                    <div>
                      <label className="fieldLabel" htmlFor="enter-start">
                        First day
                      </label>
                      <input
                        id="enter-start"
                        className="textField"
                        type="date"
                        min={formKind === "personalLeave" ? addDays(today, -14) : today}
                        value={formStart}
                        disabled={saving}
                        onChange={(event) => {
                          setFormStart(event.target.value);
                          if (formEnd && event.target.value && formEnd < event.target.value) setFormEnd(event.target.value);
                        }}
                      />
                    </div>
                    <div>
                      <label className="fieldLabel" htmlFor="enter-end">
                        Last day
                      </label>
                      <input id="enter-end" className="textField" type="date" min={formStart || today} value={formEnd} disabled={saving} onChange={(event) => setFormEnd(event.target.value)} />
                      <p className="fieldHint">Leave blank for one day.</p>
                    </div>
                  </div>
                  <div>
                    <label className="fieldLabel" htmlFor="enter-note">
                      Note (optional)
                    </label>
                    <textarea id="enter-note" className="textField" rows={2} maxLength={200} value={formNote} disabled={saving} onChange={(event) => setFormNote(event.target.value)} />
                  </div>
                  {formNotice && (
                    <p className={`requestHint${formNotice.shortNotice ? " requestHintWarn" : ""}`}>
                      {formNotice.shortNotice
                        ? `This is short notice: ${daysWord(formNotice.daysGiven)} and ${store.name} asks for ${daysWord(formNotice.daysRequired)}. Approving it needs a reason, which is kept on record.`
                        : `${daysWord(formNotice.daysGiven)} notice. ${store.name} asks for ${daysWord(formNotice.daysRequired)}.`}
                    </p>
                  )}
                  {formNotice?.shortNotice && (
                    <div>
                      <label className="fieldLabel" htmlFor="enter-reason">
                        Why are you approving it
                      </label>
                      <textarea id="enter-reason" className="textField" rows={2} maxLength={200} value={formReason} disabled={saving} onChange={(event) => setFormReason(event.target.value)} />
                    </div>
                  )}
                  {formProblem && (
                    <p className="bannerProblem" role="alert">
                      {formProblem}
                    </p>
                  )}
                  <div className="storeFormActions">
                    <button type="submit" className="primaryButton" disabled={saving}>
                      {saving ? "Saving" : "Save and approve"}
                    </button>
                    <button type="button" className="secondaryButton" disabled={saving} onClick={() => setFormOpen(false)}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {rowProblem && (
                <p className="bannerProblem" role="alert">
                  {rowProblem}
                </p>
              )}

              {shown.length === 0 && (
                <section className="readCard">
                  <h2 className="cardTitle">{filter === "waiting" ? "Nothing waiting" : "No requests here"}</h2>
                  <p>
                    {filter === "waiting"
                      ? "When staff ask for time off, it shows here for you to answer."
                      : "Requests from the last 30 days and everything still to come show here."}
                  </p>
                </section>
              )}

              <ul className="requestList">
                {shown.map((request) => {
                  const active = pending?.requestId === request.requestId ? pending.action : null;
                  const open = request.status === "pending" || request.status === "approved";
                  return (
                    <li key={request.requestId} className="requestCard">
                      <RequestDetails request={request} heading={request.staffName} />
                      {open && (request.rosteredOn ?? []).length > 0 && (
                        <p className="requestHint requestHintWarn">
                          {rosteredWords(request)}{" "}
                          <Link to={`/roster?store=${encodeURIComponent(request.storeId)}&week=${weekStartFor(request.rosteredOn![0]!, store.weekStartDay)}`}>Open that roster</Link>
                        </p>
                      )}
                      {open && isOwnersCall(request.staffId) && <p className="requestHint">{OWNER_DECIDES_WORDS}</p>}
                      {request.status === "pending" && active === null && !isOwnersCall(request.staffId) && (
                        <div className="requestActions">
                          <button type="button" className="primaryButton" disabled={working} onClick={() => startAction(request, "approve")}>
                            {request.shortNotice ? "Approve with a reason" : "Approve"}
                          </button>
                          <button type="button" className="secondaryButton" disabled={working} onClick={() => startAction(request, "reject")}>
                            Don't approve
                          </button>
                        </div>
                      )}
                      {request.status === "approved" && active === null && !isOwnersCall(request.staffId) && (
                        <div className="requestActions">
                          <button type="button" className="secondaryButton" disabled={working} onClick={() => startAction(request, "cancel")}>
                            Cancel request
                          </button>
                        </div>
                      )}
                      {open && active !== null && (
                        <div className="requestForm requestInlineForm">
                          <label className="fieldLabel" htmlFor={`reason-${request.requestId}`}>
                            {active === "approve"
                              ? `This gave ${daysWord(request.daysGiven)} notice and the store needs ${daysWord(request.daysRequired)}. Why are you approving it? Kept on record, and staff will see it.`
                              : active === "reject"
                                ? "Reason (optional, staff will see it)"
                                : "Note (optional)"}
                          </label>
                          <textarea
                            id={`reason-${request.requestId}`}
                            className="textField"
                            rows={2}
                            maxLength={200}
                            value={reasonText}
                            disabled={working}
                            onChange={(event) => setReasonText(event.target.value)}
                          />
                          <div className="requestActions">
                            <button
                              type="button"
                              className={active === "approve" ? "primaryButton" : "dangerButtonFilled"}
                              disabled={working}
                              onClick={() => confirmAction(request, active)}
                            >
                              {working ? "Saving" : active === "approve" ? "Approve as an exception" : active === "reject" ? "Yes, don't approve" : "Yes, cancel it"}
                            </button>
                            <button type="button" className="secondaryButton" disabled={working} onClick={() => setPending(null)}>
                              Keep as it is
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      )}
    </AppFrame>
  );
}

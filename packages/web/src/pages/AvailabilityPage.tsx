import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { AppFrame } from "../components/AppFrame";
import { NoStoresYet } from "../components/NoStoresYet";
import {
  AvailabilityDetails,
  AvailabilityEditor,
  WeekSummary,
  draftFromWeek,
  weekFromDraft,
  type WeekDraft,
} from "../components/AvailabilityParts";
import { OwnerContact } from "../components/OwnerContact";
import { StorePicker } from "../components/StorePicker";
import { useOwnerStores } from "../hooks/use-owner-stores";
import {
  createStoreAvailability,
  decideStoreAvailability,
  fetchStaff,
  fetchStoreAvailability,
  type AvailabilityView,
  type StaffView,
} from "../api-client";
import { availabilityFor, planAvailabilityNotice, readAvailabilityDraft } from "@eebra/core/staff-availability";
import { OWNER_DECIDES_WORDS } from "@eebra/core/manager-access";
import { dayLabel, localToday } from "../dates";
import { ownerDecidesFor } from "../own-items";
import "./stores-page.css";
import "../components/request-parts.css";

type ListPhase = "idle" | "loading" | "ready" | "failed";
type PendingAction = { availabilityId: string; action: "approve" | "reject" | "cancel" } | null;

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function daysWord(days: number): string {
  return days === 1 ? "1 day" : `${days} days`;
}

// Everyone's weekly availability in one place: answer changes staff sent, and set it for someone
export function AvailabilityPage() {
  const { phase, failure, profile, canManage, stores, selectedStoreId, pickStore, retry } = useOwnerStores();
  const store = stores.find((option) => option.storeId === selectedStoreId);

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
  const [changes, setChanges] = useState<AvailabilityView[]>([]);
  const [staffRows, setStaffRows] = useState<StaffView[]>([]);

  const [pending, setPending] = useState<PendingAction>(null);
  const [reasonText, setReasonText] = useState("");
  const [working, setWorking] = useState(false);
  const [rowProblem, setRowProblem] = useState("");

  const [formOpen, setFormOpen] = useState(false);
  const [formStaffId, setFormStaffId] = useState("");
  const [formStart, setFormStart] = useState("");
  const [formDraft, setFormDraft] = useState<WeekDraft>(() => draftFromWeek(null));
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
    Promise.all([fetchStoreAvailability(selectedStoreId, localToday()), fetchStaff(selectedStoreId)])
      .then(([loadedChanges, loadedStaff]) => {
        if (abandoned) return;
        setChanges(loadedChanges);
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

  const approved = changes.filter((change) => change.status === "approved").map((change) => ({ staffId: change.staffId, effectiveFrom: change.effectiveFrom, days: change.days }));
  const waiting = changes.filter((change) => change.status === "pending");
  const isOwnersCall = (staffId: string) => ownerDecidesFor(profile, selectedStoreId, staffId);
  const waitingForMe = waiting.filter((change) => !isOwnersCall(change.staffId));
  // Setting your own is approving it yourself
  const pickable = staffRows.filter((person) => !isOwnersCall(person.staffId));

  function replaceChange(changed: AvailabilityView) {
    setChanges((current) => current.map((item) => (item.availabilityId === changed.availabilityId ? { ...changed, staffName: item.staffName } : item)));
  }

  async function runAction(change: AvailabilityView, action: "approve" | "reject" | "cancel", reason: string | null) {
    setWorking(true);
    setRowProblem("");
    try {
      replaceChange(await decideStoreAvailability(change, action, reason));
      setPending(null);
      setReasonText("");
    } catch (caught) {
      setRowProblem(describeFailure(caught));
    } finally {
      setWorking(false);
    }
  }

  function startAction(change: AvailabilityView, action: "approve" | "reject" | "cancel") {
    setRowProblem("");
    setReasonText("");
    if (action === "approve" && !change.shortNotice) {
      void runAction(change, "approve", null);
      return;
    }
    setPending({ availabilityId: change.availabilityId, action });
  }

  function confirmAction(change: AvailabilityView, action: "approve" | "reject" | "cancel") {
    const reason = reasonText.trim();
    if (action === "approve" && reason.length === 0) {
      setRowProblem("Write why you are approving it. It is kept on record.");
      return;
    }
    void runAction(change, action, reason.length > 0 ? reason : null);
  }

  function pickPerson(staffId: string) {
    setFormStaffId(staffId);
    setFormDraft(draftFromWeek(availabilityFor(approved, staffId, today)));
  }

  function openForm() {
    setFormOpen(true);
    setFormProblem("");
    const first = pickable.find((person) => !waiting.some((change) => change.staffId === person.staffId));
    const chosen = pickable.some((person) => person.staffId === formStaffId) ? formStaffId : (first?.staffId ?? pickable[0]?.staffId ?? "");
    pickPerson(chosen);
  }

  const formNotice = store && formStart && formStart >= today ? planAvailabilityNotice(formStart, today, store.policies) : null;

  async function handleSet(event: FormEvent) {
    event.preventDefault();
    if (!store) return;
    if (!formStaffId) {
      setFormProblem("Pick the person.");
      return;
    }
    const week = weekFromDraft(formDraft);
    if ("problem" in week) {
      setFormProblem(week.problem);
      return;
    }
    const reading = readAvailabilityDraft({ days: week.days, effectiveFrom: formStart, note: formNote }, today);
    if (!reading.ok) {
      setFormProblem(reading.message);
      return;
    }
    const notice = planAvailabilityNotice(reading.draft.effectiveFrom, today, store.policies);
    const reason = formReason.trim();
    if (notice.shortNotice && reason.length === 0) {
      setFormProblem("This is short notice. Write why you are approving it. It is kept on record.");
      return;
    }
    setSaving(true);
    setFormProblem("");
    try {
      const made = await createStoreAvailability(store.storeId, formStaffId, reading.draft, today, reason.length > 0 ? reason : null);
      const name = staffRows.find((person) => person.staffId === made.staffId)?.fullName ?? "Removed person";
      setChanges((current) => [...current, { ...made, staffName: name }]);
      setFormOpen(false);
      setFormStart("");
      setFormNote("");
      setFormReason("");
    } catch (caught) {
      setFormProblem(describeFailure(caught));
    } finally {
      setSaving(false);
    }
  }

  const subtitle = phase === "ready" && listPhase === "ready" ? (waitingForMe.length === 0 ? "Nothing waiting" : `${waitingForMe.length} waiting`) : "";

  return (
    <AppFrame activeLabel="Availability" title="Availability" subtitle={subtitle} profile={profile}>
      {phase === "loading" && <p>Loading your stores</p>}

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
            <OwnerContact ownerEmail={profile?.ownerEmail} task="to answer availability changes" />.
          </p>
        </section>
      )}

      {phase === "ready" && canManage && stores.length === 0 && <NoStoresYet isOwner={profile?.role === "owner"} ownerEmail={profile?.ownerEmail} why="When a store's staff can work shows here." />}

      {phase === "ready" && canManage && stores.length > 0 && (
        <>
          <div className="pageToolbar">
            <StorePicker fieldId="availabilityStoreSelect" stores={stores} value={selectedStoreId} onChange={pickStore} disabled={saving} />
            {listPhase === "ready" && !formOpen && (
              <button type="button" className="secondaryButton pageToolbarEnd" onClick={openForm} disabled={pickable.length === 0}>
                Set availability for someone
              </button>
            )}
          </div>

          {listPhase === "loading" && <p>Loading availability</p>}

          {listPhase === "failed" && (
            <section className="readCard problemCard" role="alert">
              <h2 className="cardTitle">Could not load availability for this store</h2>
              <p>{listFailure}</p>
              <button type="button" className="secondaryButton" onClick={() => setListAttempt((count) => count + 1)}>
                Try again
              </button>
            </section>
          )}

          {listPhase === "ready" && store && (
            <>
              {formOpen && (
                <form className="requestForm" onSubmit={(event) => void handleSet(event)} noValidate>
                  <h2 className="requestSectionTitle">Set availability for someone</h2>
                  <p className="fieldHint">For a chat at the counter. It is approved straight away.</p>
                  <div>
                    <label className="fieldLabel" htmlFor="set-person">
                      Person
                    </label>
                    <select id="set-person" className="textField pickerSelect" value={formStaffId} disabled={saving} onChange={(event) => pickPerson(event.target.value)}>
                      {pickable.map((person) => (
                        <option key={person.staffId} value={person.staffId}>
                          {person.fullName}
                        </option>
                      ))}
                    </select>
                    {pickable.length < staffRows.length && <p className="fieldHint">You aren't in this list. {OWNER_DECIDES_WORDS}. Ask for a change from My shifts.</p>}
                  </div>
                  <div>
                    <label className="fieldLabel" htmlFor="set-start">
                      Starts on
                    </label>
                    <input id="set-start" className="textField" type="date" min={today} value={formStart} disabled={saving} onChange={(event) => setFormStart(event.target.value)} />
                  </div>
                  <AvailabilityEditor draft={formDraft} onChange={setFormDraft} disabled={saving} />
                  <div>
                    <label className="fieldLabel" htmlFor="set-note">
                      Note (optional)
                    </label>
                    <textarea id="set-note" className="textField" rows={2} maxLength={200} value={formNote} disabled={saving} onChange={(event) => setFormNote(event.target.value)} />
                  </div>
                  {formNotice && (
                    <p className={`requestHint${formNotice.shortNotice ? " requestHintWarn" : ""}`}>
                      {formNotice.shortNotice
                        ? `This is short notice: ${daysWord(formNotice.daysGiven)} and ${store.name} asks for ${daysWord(formNotice.daysRequired)}. It needs a reason, which is kept on record.`
                        : `${daysWord(formNotice.daysGiven)} notice. ${store.name} asks for ${daysWord(formNotice.daysRequired)}.`}
                    </p>
                  )}
                  {formNotice?.shortNotice && (
                    <div>
                      <label className="fieldLabel" htmlFor="set-reason">
                        Why are you approving it
                      </label>
                      <textarea id="set-reason" className="textField" rows={2} maxLength={200} value={formReason} disabled={saving} onChange={(event) => setFormReason(event.target.value)} />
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

              <h2 className="requestSectionTitle">Waiting for you</h2>
              {waiting.length === 0 && (
                <section className="readCard">
                  <p>No availability changes are waiting.</p>
                </section>
              )}
              <ul className="requestList">
                {waiting.map((change) => {
                  const active = pending?.availabilityId === change.availabilityId ? pending.action : null;
                  return (
                    <li key={change.availabilityId} className="requestCard">
                      <AvailabilityDetails change={change} heading={change.staffName} />
                      {isOwnersCall(change.staffId) && <p className="requestHint">{OWNER_DECIDES_WORDS}</p>}
                      {active === null && !isOwnersCall(change.staffId) && (
                        <div className="requestActions">
                          <button type="button" className="primaryButton" disabled={working} onClick={() => startAction(change, "approve")}>
                            {change.shortNotice ? "Approve with a reason" : "Approve"}
                          </button>
                          <button type="button" className="secondaryButton" disabled={working} onClick={() => startAction(change, "reject")}>
                            Don't approve
                          </button>
                        </div>
                      )}
                      {active !== null && (
                        <div className="requestForm requestInlineForm">
                          <label className="fieldLabel" htmlFor={`reason-${change.availabilityId}`}>
                            {active === "approve"
                              ? `This gave ${daysWord(change.daysGiven)} notice and the store needs ${daysWord(change.daysRequired)}. Why are you approving it? Kept on record, and staff will see it.`
                              : "Reason (optional, staff will see it)"}
                          </label>
                          <textarea
                            id={`reason-${change.availabilityId}`}
                            className="textField"
                            rows={2}
                            maxLength={200}
                            value={reasonText}
                            disabled={working}
                            onChange={(event) => setReasonText(event.target.value)}
                          />
                          <div className="requestActions">
                            <button type="button" className={active === "approve" ? "primaryButton" : "dangerButtonFilled"} disabled={working} onClick={() => confirmAction(change, active)}>
                              {working ? "Saving" : active === "approve" ? "Approve as an exception" : "Yes, don't approve"}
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

              <h2 className="requestSectionTitle">Everyone's availability</h2>
              {staffRows.length === 0 && (
                <section className="readCard">
                  <p>No staff yet. Add people on the Staff page.</p>
                </section>
              )}
              <ul className="requestList">
                {staffRows.map((person) => {
                  const inForce = availabilityFor(approved, person.staffId, today);
                  const upcoming = changes.filter((change) => change.staffId === person.staffId && change.status === "approved" && change.effectiveFrom > today);
                  return (
                    <li key={person.staffId} className="requestCard">
                      <div className="requestTitle">{person.fullName}</div>
                      {inForce ? <WeekSummary days={inForce} /> : <p className="fieldHint">Nothing on record, free any time.</p>}
                      {upcoming.map((change) => (
                        <div key={change.availabilityId}>
                          <p className="fieldHint">Changes on {dayLabel(change.effectiveFrom)} to:</p>
                          <WeekSummary days={change.days} />
                        </div>
                      ))}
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

import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AppFrame } from "../components/AppFrame";
import { FirstTimeTip } from "../components/FirstTimeTip";
import { useFirstTip } from "../hooks/use-first-tip";
import { useOwnerStores } from "../hooks/use-owner-stores";
import {
  announceInboxChange,
  decideClockTime,
  fetchInbox,
  markNotesRead,
  type ClockDecisionChoice,
  type ClockDecisionKind,
  type InboxNote,
  type InboxPayload,
} from "../api-client";
import "./stores-page.css";
import "../components/request-parts.css";
import "./inbox-page.css";

type Filter = "waiting" | "all";
type LoadPhase = "loading" | "ready" | "failed";

// A choice waiting for "Yes, save": which note and which choice
type Pending = { noteId: string; choice: ClockDecisionChoice; label: string } | null;

// Choices that pay less than the clock shows, or set a time it never saved, need a reason (the API refuses otherwise)
const REASON_CHOICES: ReadonlySet<ClockDecisionChoice> = new Set(["rostered", "reject", "setFinish"]);

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

// "Tue 22 Dec, 8:51am" in the store's own time
function whenWords(iso: string, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone })
      .formatToParts(new Date(iso))
      .reduce<Record<string, string>>((all, part) => ({ ...all, [part.type]: part.value }), {});
    return `${parts.weekday} ${parts.day} ${parts.month}, ${parts.hour}:${parts.minute}${(parts.dayPeriod ?? "").toLowerCase()}`;
  } catch {
    return new Date(iso).toLocaleString();
  }
}

// The store's own date and time of a moment, for the finish time fields
function localParts(iso: string, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone })
    .formatToParts(new Date(iso))
    .reduce<Record<string, string>>((all, part) => ({ ...all, [part.type]: part.value }), {});
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

// Clock time questions from the kiosk: early starts, late finishes, clock ins with no shift, forgotten clock outs,
// kiosk lockouts, and who is still clocked in past their finish. Each answer is saved with the person's name.
export function InboxPage() {
  const { phase, failure, profile, stores, retry } = useOwnerStores();
  const [searchParams, setSearchParams] = useSearchParams();
  const [storeFilter, setStoreFilter] = useState<string>("");
  const [filter, setFilter] = useState<Filter>("waiting");
  const [loadPhase, setLoadPhase] = useState<LoadPhase>("loading");
  const [loadFailure, setLoadFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [inbox, setInbox] = useState<InboxPayload | null>(null);
  // Notes that were new when this visit opened them, so they stay marked new until the next visit
  const [newIds, setNewIds] = useState<ReadonlySet<string>>(new Set());
  const markedRef = useRef<Set<string>>(new Set());

  const [pending, setPending] = useState<Pending>(null);
  const [reasonText, setReasonText] = useState("");
  const [finishDate, setFinishDate] = useState("");
  const [finishTime, setFinishTime] = useState("");
  const [working, setWorking] = useState(false);
  const [rowProblem, setRowProblem] = useState("");

  // Links such as /inbox?store=ID open on that store, then the address is cleared
  useEffect(() => {
    if (phase !== "ready") return;
    const linked = searchParams.get("store");
    if (!linked) return;
    if (stores.some((store) => store.storeId === linked)) setStoreFilter(linked);
    setSearchParams({}, { replace: true });
  }, [phase, stores, searchParams, setSearchParams]);

  useEffect(() => {
    if (phase !== "ready") return;
    let abandoned = false;
    fetchInbox(true)
      .then((loaded) => {
        if (abandoned) return;
        setInbox(loaded);
        setLoadPhase("ready");
        const unread = loaded.notes.filter((note) => note.unread && !markedRef.current.has(note.noteId));
        if (unread.length === 0) return;
        setNewIds((current) => new Set([...current, ...unread.map((note) => note.noteId)]));
        for (const note of unread) markedRef.current.add(note.noteId);
        // Opening the inbox reads what it shows. A failure only leaves them unread for next time.
        const batches: InboxNote[][] = [];
        for (let start = 0; start < unread.length; start += 100) batches.push(unread.slice(start, start + 100));
        Promise.all(batches.map((batch) => markNotesRead(batch)))
          .then(() => announceInboxChange())
          .catch(() => {
            for (const note of unread) markedRef.current.delete(note.noteId);
          });
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setLoadFailure(describeFailure(caught));
        setLoadPhase("failed");
      });
    return () => {
      abandoned = true;
    };
  }, [phase, attempt]);

  // Coming back to the tab asks again, so an answer from another manager shows up
  useEffect(() => {
    function handleVisible() {
      if (document.visibilityState === "visible" && !working && pending === null) setAttempt((count) => count + 1);
    }
    window.addEventListener("focus", handleVisible);
    return () => window.removeEventListener("focus", handleVisible);
  }, [working, pending]);

  const notes = (inbox?.notes ?? []).filter((note) => !storeFilter || note.storeId === storeFilter);
  const live = (inbox?.live ?? []).filter((item) => !storeFilter || item.storeId === storeFilter);
  const waiting = notes.filter((note) => note.waiting);
  const shown = filter === "waiting" ? waiting : notes;
  const manyStores = stores.length > 1;

  const tip = useFirstTip(loadPhase === "ready" ? profile : null, [{ id: "inboxDecide", when: waiting.length > 0 }]);

  function openChoice(note: InboxNote, choice: ClockDecisionChoice, label: string) {
    setRowProblem("");
    setReasonText("");
    if (choice === "setFinish" && note.inAt) {
      const start = localParts(note.inAt, note.timeZone);
      setFinishDate(start.date);
      setFinishTime("");
    }
    setPending({ noteId: note.noteId, choice, label });
  }

  async function saveChoice(note: InboxNote) {
    if (!pending || !note.time) return;
    const reason = reasonText.trim();
    if (REASON_CHOICES.has(pending.choice) && reason.length === 0) {
      setRowProblem("Write a reason. It is kept on record with your name.");
      return;
    }
    if (pending.choice === "setFinish" && (!finishDate || !finishTime)) {
      setRowProblem("Pick the day and time they finished.");
      return;
    }
    setWorking(true);
    setRowProblem("");
    try {
      await decideClockTime(note, {
        kind: note.kind as ClockDecisionKind,
        choice: pending.choice,
        ...(reason ? { reason } : {}),
        ...(pending.choice === "setFinish" ? { finishDate, finishTime } : {}),
      });
      setPending(null);
      announceInboxChange();
      setAttempt((count) => count + 1);
    } catch (caught) {
      setRowProblem(describeFailure(caught));
      // Someone else may have decided it: show what is saved now, with the message above the list
      if (caught instanceof Error && /already decided|changed/i.test(caught.message)) {
        setPending(null);
        announceInboxChange();
        setAttempt((count) => count + 1);
      }
    } finally {
      setWorking(false);
    }
  }

  const subtitle = loadPhase === "ready" && inbox ? (waiting.length === 0 ? "Nothing waiting for you" : `${waiting.length} waiting for a decision`) : "";

  return (
    <AppFrame activeLabel="Inbox" title="Inbox" subtitle={subtitle} profile={profile}>
      {phase === "loading" && <p>Loading your inbox</p>}
      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your stores</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}

      {phase === "ready" && loadPhase === "loading" && !inbox && <p>Loading your inbox</p>}
      {phase === "ready" && loadPhase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your inbox</h2>
          <p>{loadFailure}</p>
          <button type="button" className="secondaryButton" onClick={() => setAttempt((count) => count + 1)}>
            Try again
          </button>
        </section>
      )}

      {phase === "ready" && inbox && (
        <div className="inboxPage">
          {tip.tipId === "inboxDecide" && (
            <FirstTimeTip onDismiss={tip.dismiss}>Clock in questions land here. Your answer is saved with your name and can't be changed</FirstTimeTip>
          )}

          <div className="storeToolbar">
            {(["waiting", "all"] as Filter[]).map((choice) => (
              <button
                key={choice}
                type="button"
                className={filter === choice ? "primaryButton" : "secondaryButton"}
                aria-pressed={filter === choice}
                onClick={() => setFilter(choice)}
              >
                {choice === "waiting" ? `Waiting${waiting.length > 0 ? ` (${waiting.length})` : ""}` : "All"}
              </button>
            ))}
            {manyStores && (
              <label className="inboxStoreFilter">
                <span className="visuallyHidden">Store</span>
                <select className="textField" value={storeFilter} onChange={(event) => setStoreFilter(event.target.value)}>
                  <option value="">All stores</option>
                  {stores.map((store) => (
                    <option key={store.storeId} value={store.storeId}>
                      {store.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {rowProblem && pending === null && (
            <p className="bannerProblem" role="alert">
              {rowProblem}
            </p>
          )}

          {live.length > 0 && (
            <section className="inboxLive" aria-label="Still clocked in">
              <h2 className="cardTitle">Still clocked in past their finish</h2>
              <ul>
                {live.map((item) => (
                  <li key={`${item.storeId}|${item.staffId}`}>
                    {item.words}
                    {manyStores && <span className="inboxStore"> · {item.storeName}</span>}
                  </li>
                ))}
              </ul>
              <p className="fieldHint">Ask them to clock out, or check with them. If they keep working, those hours are paid.</p>
            </section>
          )}

          {shown.length === 0 && (
            <section className="readCard">
              <h2 className="cardTitle">{filter === "waiting" ? "Nothing waiting" : "Nothing here yet"}</h2>
              <p>Early clock ins, late finishes, clock ins with no shift and forgotten clock outs show here for you to decide.</p>
            </section>
          )}

          <ul className="requestList">
            {shown.map((note) => {
              const active = pending?.noteId === note.noteId ? pending : null;
              const isNew = newIds.has(note.noteId);
              return (
                <li key={note.noteId} className={`requestCard inboxNote${note.waiting ? " inboxNoteWaiting" : ""}`}>
                  <div className="inboxNoteHead">
                    {isNew && <span className="inboxNewDot" aria-label="New" />}
                    <div className="inboxNoteText">
                      <span className="requestTitle">{note.words.title}</span>
                      <span className="requestWho">
                        {whenWords(note.createdAt, note.timeZone)}
                        {manyStores ? ` · ${note.storeName}` : ""}
                      </span>
                    </div>
                  </div>
                  {note.words.detail && <p className="requestNote">{note.words.detail}</p>}

                  {note.resolved && (
                    <p className="inboxResolved">
                      {note.resolved.words}
                      {note.resolved.byEmail ? `, by ${note.resolved.byEmail}` : ""} on {whenWords(note.resolved.at, note.timeZone)}. Saved and can't be changed
                    </p>
                  )}

                  {note.kind === "personHeld" && (
                    <div className="requestActions">
                      <Link className="secondaryButton" to={`/staff?store=${encodeURIComponent(note.storeId)}`}>
                        Open staff
                      </Link>
                    </div>
                  )}

                  {note.waiting && note.time && active === null && (
                    <>
                      {note.words.question && <p className="inboxQuestion">{note.words.question}</p>}
                      {note.words.hint && <p className="fieldHint">{note.words.hint}</p>}
                      <div className="requestActions">
                        {note.words.choices.map((option, index) => (
                          <button
                            key={option.choice}
                            type="button"
                            className={index === 0 ? "primaryButton" : "secondaryButton"}
                            disabled={working}
                            onClick={() => openChoice(note, option.choice, option.label)}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  {note.waiting && note.time && active !== null && (
                    <div className="requestForm requestInlineForm">
                      <p className="inboxQuestion">
                        {active.choice === "setFinish" ? `When did ${note.fullName.split(" ")[0]} finish?` : `${active.label}?`} This is saved with your name and can't be changed.
                      </p>
                      {active.choice === "setFinish" && (
                        <div className="inboxFinishFields">
                          <label>
                            <span className="fieldLabel">Day</span>
                            <input type="date" className="textField" value={finishDate} disabled={working} onChange={(event) => setFinishDate(event.target.value)} />
                          </label>
                          <label>
                            <span className="fieldLabel">Finish time</span>
                            <input type="time" className="textField" value={finishTime} disabled={working} onChange={(event) => setFinishTime(event.target.value)} />
                          </label>
                        </div>
                      )}
                      <label className="fieldLabel" htmlFor={`reason-${note.noteId}`}>
                        {REASON_CHOICES.has(active.choice) ? "Reason (needed, kept on record)" : "Note (optional, kept on record)"}
                      </label>
                      <textarea
                        id={`reason-${note.noteId}`}
                        className="textField"
                        rows={2}
                        maxLength={200}
                        value={reasonText}
                        disabled={working}
                        onChange={(event) => setReasonText(event.target.value)}
                      />
                      {rowProblem && (
                        <p className="bannerProblem" role="alert">
                          {rowProblem}
                        </p>
                      )}
                      <div className="requestActions">
                        <button type="button" className="primaryButton" disabled={working} onClick={() => void saveChoice(note)}>
                          {working ? "Saving" : "Yes, save"}
                        </button>
                        <button type="button" className="secondaryButton" disabled={working} onClick={() => setPending(null)}>
                          Back
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </AppFrame>
  );
}

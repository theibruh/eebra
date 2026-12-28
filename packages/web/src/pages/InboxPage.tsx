import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AppFrame } from "../components/AppFrame";
import { ClockAnswerForm } from "../components/ClockForms";
import { InboxApproveAll, unrosteredGroups } from "../components/InboxApproveAll";
import { FirstTimeTip } from "../components/FirstTimeTip";
import { usePageTip } from "../hooks/use-first-tip";
import { useOwnerStores } from "../hooks/use-owner-stores";
import { AboutYouLink } from "../components/AboutYouLink";
import {
  announceInboxChange,
  fetchInbox,
  markNotesRead,
  type ClockAnswerChoice,
  type ClockDecisionKind,
  type InboxNote,
  type InboxPayload,
} from "../api-client";
import { asksNothing } from "@eebra/core/clock-inbox";
import { OWNER_DECIDES_WORDS } from "@eebra/core/manager-access";
import "./stores-page.css";
import "../components/request-parts.css";
import "./inbox-page.css";

type Filter = "waiting" | "all";
type LoadPhase = "loading" | "ready" | "failed";

// A choice waiting for "Yes, save": which note and which choice
type Pending = { noteId: string; choice: ClockAnswerChoice; label: string } | null;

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

// Clock time questions from the kiosk: early starts, late finishes, clock ins with no shift, forgotten clock outs,
// missing and late meal breaks, times a tablet kept without a connection, kiosk lockouts, and who is still clocked in past their finish. Each answer is saved with the person's name.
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
  // Notes decided on this visit, hidden from the waiting list at once so a second tap can't send a second answer
  const [decidedIds, setDecidedIds] = useState<ReadonlySet<string>>(new Set());
  // Only the newest reload's answer is used, so a slow older one never puts back an old list
  const loadSeq = useRef(0);

  const [pending, setPending] = useState<Pending>(null);
  const [rowProblem, setRowProblem] = useState("");
  // Approving several together: the list isn't reloaded under it, and no single question opens meanwhile
  const [approvingAll, setApprovingAll] = useState(false);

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
    loadSeq.current += 1;
    const seq = loadSeq.current;
    fetchInbox(true)
      .then((loaded) => {
        if (abandoned || seq !== loadSeq.current) return;
        setInbox(loaded);
        setLoadPhase("ready");
        setLoadFailure("");
        // Notes unread when this visit first saw them keep their new dot until the next visit
        setNewIds((current) => new Set([...current, ...loaded.notes.filter((note) => note.unread).map((note) => note.noteId)]));
      })
      .catch((caught: unknown) => {
        if (abandoned || seq !== loadSeq.current) return;
        setLoadFailure(describeFailure(caught));
        // A failed background reload keeps the list on screen with a quiet line instead
        setLoadPhase((current) => (current === "ready" ? "ready" : "failed"));
      });
    return () => {
      abandoned = true;
    };
  }, [phase, attempt]);

  // Coming back to the tab asks again, so an answer from another manager shows up (iPhones often send only
  // visibilitychange). Never while a choice is open.
  useEffect(() => {
    function handleVisible() {
      if (document.visibilityState === "visible" && pending === null && !approvingAll) setAttempt((count) => count + 1);
    }
    window.addEventListener("focus", handleVisible);
    document.addEventListener("visibilitychange", handleVisible);
    return () => {
      window.removeEventListener("focus", handleVisible);
      document.removeEventListener("visibilitychange", handleVisible);
    };
  }, [pending, approvingAll]);

  const notes = (inbox?.notes ?? [])
    .filter((note) => !storeFilter || note.storeId === storeFilter)
    .map((note) => (decidedIds.has(note.noteId) && note.waiting ? { ...note, waiting: false } : note));
  const live = (inbox?.live ?? []).filter((item) => !storeFilter || item.storeId === storeFilter);
  // Their own clock times stay on the list, but only the owner can answer them
  const waiting = notes.filter((note) => note.waiting && !note.ownerDecides);
  // The Waiting list also shows a new note that needs no decision (a kiosk lockout, a late meal break), so it is never missed
  const toLookAt = notes.filter((note) => note.waiting || (asksNothing(note.kind) && !note.resolved && newIds.has(note.noteId)));
  const shown = filter === "waiting" ? toLookAt : notes;
  const manyStores = stores.length > 1;
  // Waiting notes beyond what the page shows (it lists at most 200 a store)
  const waitingTotal = storeFilter ? waiting.length : Math.max(inbox?.waitingCount ?? 0, waiting.length);

  // Only notes actually on screen are marked read, so a filtered out one stays new for later
  const shownUnreadKey = shown
    .filter((note) => note.unread && !markedRef.current.has(note.noteId))
    .map((note) => note.noteId)
    .join(",");
  useEffect(() => {
    if (!shownUnreadKey) return;
    const unread = shown.filter((note) => note.unread && !markedRef.current.has(note.noteId));
    for (const note of unread) markedRef.current.add(note.noteId);
    const batches: InboxNote[][] = [];
    for (let start = 0; start < unread.length; start += 100) batches.push(unread.slice(start, start + 100));
    Promise.all(batches.map((batch) => markNotesRead(batch)))
      .then(() => announceInboxChange())
      .catch(() => {
        // Left unread for next time
        for (const note of unread) markedRef.current.delete(note.noteId);
      });
    // shown is rebuilt every render; the key says when its unread notes changed
  }, [shownUnreadKey]);

  const tip = usePageTip(loadPhase === "ready" ? profile : null, [{ id: "inboxDecide", when: waiting.length > 0 }]);

  function openChoice(note: InboxNote, choice: ClockAnswerChoice, label: string) {
    setRowProblem("");
    setPending({ noteId: note.noteId, choice, label });
  }

  function reload() {
    // Never a choice opened on another note while this one was being saved
    setPending((current) => (current === pending ? null : current));
    announceInboxChange();
    setAttempt((count) => count + 1);
  }

  const subtitle = loadPhase === "ready" && inbox ? (waitingTotal === 0 ? "Nothing waiting for you" : `${waitingTotal} waiting for a decision`) : "";

  return (
    <AppFrame activeLabel="Inbox" title="Inbox" subtitle={subtitle} profile={profile}>
      {(profile?.staffPlaces?.length ?? 0) > 0 && <AboutYouLink />}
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
            <FirstTimeTip again={tip.again} onDismiss={tip.dismiss}>Clock in questions land here. Your answer is saved with your name. Change it later on the Clock times page</FirstTimeTip>
          )}

          <div className="storeToolbar">
            {(["waiting", "all"] as Filter[]).map((choice) => (
              <button
                key={choice}
                type="button"
                className={filter === choice ? "primaryButton" : "secondaryButton"}
                aria-pressed={filter === choice}
                disabled={approvingAll}
                onClick={() => setFilter(choice)}
              >
                {choice === "waiting" ? `Waiting${waitingTotal > 0 ? ` (${waitingTotal})` : ""}` : "All"}
              </button>
            ))}
            {manyStores && (
              <label className="inboxStoreFilter">
                <span className="visuallyHidden">Store</span>
                <select className="textField pickerSelect" disabled={approvingAll} value={storeFilter} onChange={(event) => setStoreFilter(event.target.value)}>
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
          {loadFailure && <p className="fieldHint">Couldn't check for anything newer. {loadFailure}</p>}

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
              <p>Early clock ins, late finishes, clock ins with no shift, forgotten clock outs, missing meal breaks and times a tablet kept without a connection show here for you to decide. You are also told here when a meal break came late or someone is locked out of the kiosk.</p>
            </section>
          )}

          {filter === "waiting" &&
            unrosteredGroups(waiting).map((group) => (
              <InboxApproveAll
                key={group.key}
                group={group}
                showStore={manyStores}
                held={pending !== null || approvingAll}
                onBusy={setApprovingAll}
                onDone={(answeredIds, problem) => {
                  setDecidedIds((current) => new Set([...current, ...answeredIds]));
                  setRowProblem(problem);
                  reload();
                }}
              />
            ))}

          <ul className="requestList">
            {shown.map((note) => {
              const active = pending?.noteId === note.noteId ? pending : null;
              const isNew = newIds.has(note.noteId);
              return (
                <li key={note.noteId} className={`requestCard inboxNote${note.waiting ? " inboxNoteWaiting" : ""}`}>
                  <div className="inboxNoteHead">
                    {isNew && (
                      <>
                        <span className="inboxNewDot" aria-hidden="true" />
                        <span className="visuallyHidden">New</span>
                      </>
                    )}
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
                      {note.resolved.words}. {note.resolved.byEmail ? `${note.resolved.answered ? "Answered" : "Changed"} by ${note.resolved.byEmail}` : "Closed"} on {whenWords(note.resolved.at, note.timeZone)}
                    </p>
                  )}

                  {note.kind === "personHeld" && (
                    <div className="requestActions">
                      <Link className="secondaryButton" to={`/staff?store=${encodeURIComponent(note.storeId)}`}>
                        Open staff
                      </Link>
                    </div>
                  )}

                  {(note.kind === "lateMealBreak" || note.kind === "heldTap") && !note.resolved && note.words.hint && <p className="fieldHint">{note.words.hint}</p>}

                  {note.waiting && note.ownerDecides && <p className="requestHint">{OWNER_DECIDES_WORDS}</p>}
                  {note.waiting && note.time && active === null && !note.ownerDecides && (
                    <>
                      {note.words.question && <p className="inboxQuestion">{note.words.question}</p>}
                      {note.words.hint && <p className="fieldHint">{note.words.hint}</p>}
                      <div className="requestActions">
                        {/* All alike: a stronger button would push one answer, and an answer decides someone's pay */}
                        {note.words.choices.map((option) => (
                          <button
                            key={option.choice}
                            type="button"
                            className="secondaryButton"
                            disabled={approvingAll}
                            onClick={() => openChoice(note, option.choice, option.label)}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  {note.waiting && note.time && active !== null && (
                    <ClockAnswerForm
                      key={active.choice}
                      place={{ storeId: note.storeId, ...note.time }}
                      kind={note.kind as ClockDecisionKind}
                      choice={active.choice}
                      label={active.label}
                      name={note.fullName.trim().split(/\s+/)[0] || "them"}
                      timeZone={note.timeZone}
                      inAt={note.inAt}
                      replaces={null}
                      seenAt={note.seenAt}
                      onSaved={() => {
                        setDecidedIds((current) => new Set([...current, note.noteId]));
                        reload();
                      }}
                      onCancel={() => setPending(null)}
                      onStale={(message) => {
                        // Someone else answered it, or it no longer needs this: show what is saved now
                        setRowProblem(message);
                        reload();
                      }}
                    />
                  )}

                  {note.day && (
                    <Link className="inboxTimesLink" to={`/times?store=${encodeURIComponent(note.storeId)}&week=${note.day}`}>
                      Open clock times
                    </Link>
                  )}
                  {note.time && active === null && (
                    <Link className="inboxTimesLink" to={`/times?store=${encodeURIComponent(note.storeId)}&week=${note.time.date}`}>
                      {note.waiting || asksNothing(note.kind) ? "Open clock times" : "Open clock times to change this"}
                    </Link>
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

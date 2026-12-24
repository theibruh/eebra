import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ACTIVITY_KINDS, ACTIVITY_KIND_LABELS, isActivityKind } from "@eebra/core/activity";
import { AppFrame } from "../components/AppFrame";
import { useOwnerStores } from "../hooks/use-owner-stores";
import { fetchActivity, type ActivityEntry, type ActivityFilters, type ActivityPagePayload, type ActivityPerson } from "../api-client";
import "./stores-page.css";
import "../components/request-parts.css";
import "../components/store-picker.css";
import "./activity-page.css";

type ListPhase = "loading" | "ready" | "failed";

// The kinds where deciding your own matters, so those stand out
const DECISION_KINDS: ReadonlySet<string> = new Set(["timeOff", "availability", "clockTimes"]);
// A page can come back empty when a filter skips a lot of records. Look a little further before stopping.
const LOOKS_PER_PRESS = 5;

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

// The day and time on the viewer's own clock
function dayWords(iso: string): string {
  const moment = new Date(iso);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const words = moment.toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  if (moment.toDateString() === new Date().toDateString()) return `Today, ${words}`;
  if (moment.toDateString() === yesterday.toDateString()) return `Yesterday, ${words}`;
  return words;
}

function timeWords(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", hour12: true }).replace(/\s/g, "").toLowerCase();
}

function groupByDay(entries: ActivityEntry[]): { day: string; entries: ActivityEntry[] }[] {
  const groups: { day: string; entries: ActivityEntry[] }[] = [];
  for (const entry of entries) {
    const day = dayWords(entry.at);
    const last = groups[groups.length - 1];
    if (last?.day === day) last.entries.push(entry);
    else groups.push({ day, entries: [entry] });
  }
  return groups;
}

async function readOn(filters: ActivityFilters, start: string | null): Promise<ActivityPagePayload> {
  let page = await fetchActivity(filters, start);
  const { people } = page;
  for (let look = 1; look < LOOKS_PER_PRESS && page.entries.length === 0 && page.nextBefore; look += 1) {
    page = await fetchActivity(filters, page.nextBefore);
  }
  return { ...page, people };
}

export function ActivityPage() {
  const { phase, failure, profile, isOwner, stores, retry } = useOwnerStores();
  // Kept in the address, so a link can open on one manager and the back button works
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedKind = searchParams.get("kind") ?? "";
  const store = searchParams.get("store") ?? "";
  const by = searchParams.get("by") ?? "";
  const kind = isActivityKind(linkedKind) ? linkedKind : "";

  const [listPhase, setListPhase] = useState<ListPhase>("loading");
  const [listFailure, setListFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [people, setPeople] = useState<ActivityPerson[]>([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderProblem, setOlderProblem] = useState("");
  // Only the newest list's answers are used, so a slow one never lands under other filters
  const listSeq = useRef(0);

  useEffect(() => {
    if (phase !== "ready") return;
    listSeq.current += 1;
    const seq = listSeq.current;
    setListPhase("loading");
    setLoadingOlder(false);
    setOlderProblem("");
    readOn({ store, by, kind }, null)
      .then((page) => {
        if (seq !== listSeq.current) return;
        setEntries(page.entries);
        setNextBefore(page.nextBefore);
        rememberPeople(page);
        setListPhase("ready");
      })
      .catch((caught: unknown) => {
        if (seq !== listSeq.current) return;
        setListFailure(describeFailure(caught));
        setListPhase("failed");
      });
    return () => {
      listSeq.current += 1;
    };
  }, [phase, store, by, kind, attempt]);

  // Someone who is no longer a manager still has their history, so anyone seen on the list can be picked too
  function rememberPeople(page: ActivityPagePayload) {
    setPeople((current) => {
      const known = new Map([...(page.people ?? []), ...current].reverse().map((person) => [person.userId, person]));
      for (const entry of page.entries) {
        if (!known.has(entry.byUserId)) known.set(entry.byUserId, { userId: entry.byUserId, email: entry.byEmail, role: entry.byRole, name: null });
      }
      return [...known.values()].sort((left, right) => (left.name ?? left.email).localeCompare(right.name ?? right.email));
    });
  }

  async function showOlder() {
    if (!nextBefore) return;
    const seq = listSeq.current;
    setLoadingOlder(true);
    setOlderProblem("");
    try {
      const page = await readOn({ store, by, kind }, nextBefore);
      if (seq !== listSeq.current) return;
      setEntries((current) => [...current, ...page.entries]);
      setNextBefore(page.nextBefore);
      rememberPeople(page);
    } catch (caught) {
      if (seq === listSeq.current) setOlderProblem(describeFailure(caught));
    } finally {
      if (seq === listSeq.current) setLoadingOlder(false);
    }
  }

  function pick(name: "store" | "by" | "kind", value: string) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(name, value);
    else next.delete(name);
    setSearchParams(next, { replace: true });
  }

  const nameOf = (entry: ActivityEntry) => people.find((person) => person.userId === entry.byUserId)?.name ?? entry.byEmail;
  const filtered = store !== "" || by !== "" || kind !== "";
  const kinds = ACTIVITY_KINDS.filter((choice) => isOwner || choice !== "managers");
  const subtitle = phase === "ready" ? (isOwner ? "What you and your managers changed, newest first" : "What was changed at your stores, newest first") : "";
  // Nothing on this line can be a guess: only say the list ends when it does
  const lookedBackTo = nextBefore ? dayWords(nextBefore.split("|")[0]!) : null;

  return (
    <AppFrame activeLabel="Activity" title="Activity" subtitle={subtitle} profile={profile}>
      {phase === "loading" && <p>Loading the activity history</p>}
      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your stores</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}

      {phase === "ready" && (
        <div className="activityPage">
          <div className="activityFilters">
            <label>
              <span className="fieldLabel">Store</span>
              <select className="textField pickerSelect" value={store} onChange={(event) => pick("store", event.target.value)}>
                <option value="">All stores</option>
                {store && !stores.some((option) => option.storeId === store) && <option value={store}>Another store</option>}
                {stores.map((option) => (
                  <option key={option.storeId} value={option.storeId}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="fieldLabel">Who did it</span>
              <select className="textField pickerSelect" value={by} onChange={(event) => pick("by", event.target.value)}>
                <option value="">Everyone</option>
                {by && !people.some((person) => person.userId === by) && <option value={by}>One person</option>}
                {people.map((person) => (
                  <option key={person.userId} value={person.userId}>
                    {person.name ?? person.email} ({person.role})
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="fieldLabel">What about</span>
              <select className="textField pickerSelect" value={kind} onChange={(event) => pick("kind", event.target.value)}>
                <option value="">Everything</option>
                {kinds.map((choice) => (
                  <option key={choice} value={choice}>
                    {ACTIVITY_KIND_LABELS[choice]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {listPhase === "loading" && <p>Loading the activity history</p>}
          {listPhase === "failed" && (
            <section className="readCard problemCard" role="alert">
              <h2 className="cardTitle">Could not load the activity history</h2>
              <p>{listFailure}</p>
              <button type="button" className="secondaryButton" onClick={() => setAttempt((count) => count + 1)}>
                Try again
              </button>
            </section>
          )}

          {listPhase === "ready" && (
            <>
              {entries.length === 0 && (
                <section className="readCard">
                  <h2 className="cardTitle">{filtered ? "Nothing matches" : "Nothing here yet"}</h2>
                  <p>
                    {lookedBackTo
                      ? `Nothing found back to ${lookedBackTo}. There is more history before that.`
                      : filtered
                        ? "Try another store, person or kind."
                        : "Every change an owner or manager makes from now on is kept here. Nobody can edit or delete it."}
                  </p>
                </section>
              )}

              {groupByDay(entries).map((group) => (
                <section key={group.day} className="activityDay" aria-label={group.day}>
                  <h2 className="activityDayTitle">{group.day}</h2>
                  <ul>
                    {group.entries.map((entry) => {
                      const decidedOwn = entry.ownItem && DECISION_KINDS.has(entry.kind);
                      return (
                        <li key={entry.id} className={`activityRow${decidedOwn ? " activityRowOwn" : ""}`}>
                          <time className="activityTime" dateTime={entry.at}>
                            {timeWords(entry.at)}
                          </time>
                          <div className="activityText">
                            <p>
                              <strong>{nameOf(entry)}</strong> ({entry.byRole}) {entry.what}
                            </p>
                            {entry.before && entry.after && (
                              <>
                                <p className="activityDetail">Before: {entry.before}</p>
                                <p className="activityDetail">After: {entry.after}</p>
                              </>
                            )}
                            {entry.before && !entry.after && <p className="activityDetail">Before: {entry.before}</p>}
                            {!entry.before && entry.after && <p className="activityDetail">{entry.after}</p>}
                            <p className="activityMeta">
                              {entry.storeName && <span>{entry.storeName}</span>}
                              <span>{ACTIVITY_KIND_LABELS[entry.kind] ?? "Other"}</span>
                              {decidedOwn && <span className="requestTag requestTagWarn">Decided their own</span>}
                              {entry.usedAdminAccess && <span className="requestTag">Used admin access</span>}
                            </p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}

              {olderProblem && (
                <p className="bannerProblem" role="alert">
                  {olderProblem}
                </p>
              )}
              {nextBefore ? (
                <button type="button" className="secondaryButton activityOlder" disabled={loadingOlder} onClick={() => void showOlder()}>
                  {loadingOlder ? "Loading" : "Show older"}
                </button>
              ) : (
                entries.length > 0 && <p className="fieldHint">That's everything. Times on the left are in your time zone.</p>
              )}
            </>
          )}
        </div>
      )}
    </AppFrame>
  );
}

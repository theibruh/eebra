import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { RECORDS_RULE } from "@eebra/core/seven-year-records";
import { CLOCK_RECORD_WAIT_DAYS, PAY_RECORD_YEARS, storeNameMatches } from "@eebra/core/store-removal";
import {
  ApiRejection,
  deleteRemovedStore,
  fetchRemovedStores,
  restoreStore,
  type RemovedStoreView,
  type StoreView,
} from "../api-client";
import { stampTime } from "../dates";
import "./removed-stores.css";

const RETRY_CEILING = 3;
const RETRY_PAUSE_SECONDS = 3;
// Answers in a row that deleted nothing before the page gives up and offers to continue later
const STUCK_CEILING = 8;

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function dayWords(isoStamp: string): string {
  return new Date(isoStamp).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

function momentWords(isoStamp: string): string {
  return `${dayWords(isoStamp)} at ${stampTime(isoStamp)}`;
}

function pause(seconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}

// No connection, too busy or a server hiccup. The delete picks up where it stopped, so asking again is safe.
function worthRetrying(caught: unknown): boolean {
  return caught instanceof ApiRejection && (caught.statusCode === 0 || caught.statusCode === 429 || caught.statusCode >= 500);
}

interface RemovedStoresProps {
  // Goes up by one after a store is removed, so the list loads again
  reloadCount: number;
  // What restoring one does to the bill
  priceWords: string | null;
  onRestored: (store: StoreView) => void;
  onDeleted: () => void;
}

// Removed stores (owner only): restore one, or delete it for good
export function RemovedStores({ reloadCount, priceWords, onRestored, onDeleted }: RemovedStoresProps) {
  const [rows, setRows] = useState<RemovedStoreView[]>([]);
  const [loadProblem, setLoadProblem] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [deleting, setDeleting] = useState<{ storeId: string; words: string } | null>(null);
  const onPage = useRef(true);

  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);

  useEffect(() => {
    let abandoned = false;
    fetchRemovedStores()
      .then((found) => {
        if (abandoned) return;
        setRows(found);
        setLoadProblem("");
      })
      .catch((caught: unknown) => {
        if (!abandoned) setLoadProblem(describeFailure(caught));
      });
    return () => {
      abandoned = true;
    };
  }, [reloadCount, retryCount]);

  const busy = restoringId !== null || deleting !== null;

  async function handleRestore(row: RemovedStoreView) {
    setRestoringId(row.storeId);
    setConfirmId(null);
    setProblem("");
    setNotice("");
    try {
      const store = await restoreStore(row.storeId);
      onRestored(store);
      if (!onPage.current) return;
      setRows((current) => current.filter((kept) => kept.storeId !== row.storeId));
      setNotice(`${row.name} is back. Its kiosks are still switched off, so turn on kiosk mode again on each tablet.`);
    } catch (caught) {
      if (!onPage.current) return;
      setProblem(describeFailure(caught));
      setRetryCount((count) => count + 1);
    } finally {
      if (onPage.current) setRestoringId(null);
    }
  }

  // Eebra deletes a part at a time. This keeps asking until nothing is left. Leaving the page stops it safely.
  async function runDelete(row: RemovedStoreView, confirmName: string | null) {
    setProblem("");
    setNotice("");
    setDeleting({ storeId: row.storeId, words: "Starting" });
    let total = 0;
    let retries = 0;
    let stuck = 0;
    try {
      for (;;) {
        try {
          const step = await deleteRemovedStore(row.storeId, confirmName);
          if (!onPage.current) return;
          retries = 0;
          total += step.removedCount;
          if (step.done) break;
          stuck = step.removedCount > 0 ? 0 : stuck + 1;
          if (stuck >= STUCK_CEILING) {
            throw new Error("The delete is taking longer than it should. Wait a few minutes, then carry on with it.");
          }
          setDeleting({
            storeId: row.storeId,
            words: total === 0 ? "Getting ready, which takes up to a minute" : `${total} record${total === 1 ? "" : "s"} deleted so far`,
          });
          if (step.waitSeconds > 0) await pause(step.waitSeconds);
        } catch (caught) {
          if (!onPage.current) return;
          // Gone already: finished in another tab, or by a call whose answer got lost
          if (caught instanceof ApiRejection && caught.statusCode === 404) break;
          if (!worthRetrying(caught) || retries >= RETRY_CEILING) throw caught;
          retries += 1;
          await pause(RETRY_PAUSE_SECONDS);
        }
        if (!onPage.current) return;
      }
      setRows((current) => current.filter((kept) => kept.storeId !== row.storeId));
      setConfirmId(null);
      setNotice(`${row.name} was deleted for good.`);
      onDeleted();
    } catch (caught) {
      setProblem(describeFailure(caught));
      // Shows whether the delete had started, so it can be carried on
      setRetryCount((count) => count + 1);
    } finally {
      if (onPage.current) setDeleting(null);
    }
  }

  function handleConfirm(event: FormEvent, row: RemovedStoreView) {
    event.preventDefault();
    if (!storeNameMatches(nameDraft, row.name)) {
      setProblem(`Type the store's name exactly as it is shown: ${row.name}`);
      return;
    }
    void runDelete(row, nameDraft);
  }

  if (rows.length === 0 && !loadProblem && !notice && !problem) return null;

  return (
    <section className="readCard removedStores">
      <h2 className="cardTitle">Removed stores</h2>
      <p className="fieldHint">Hidden from every page, but nothing is deleted. Restore one to bring everything back.{priceWords && ` ${priceWords}`}</p>

      {loadProblem && (
        <div className="removedStoreActions">
          <p className="bannerProblem">Removed stores didn't load. {loadProblem}</p>
          <button type="button" className="secondaryButton" onClick={() => setRetryCount((count) => count + 1)}>
            Try again
          </button>
        </div>
      )}
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
      {notice && (
        <p className="bannerNotice" role="status">
          {notice}
        </p>
      )}

      {rows.map((row) => {
        const started = row.deletingSince !== null;
        const running = deleting?.storeId === row.storeId ? deleting : null;
        return (
          <article key={row.storeId} className="removedStoreRow" aria-label={row.name}>
            <div>
              <p className="removedStoreName">{row.name}</p>
              <p className="fieldHint">
                {row.address ? `${row.address}. ` : ""}Added {dayWords(row.createdAt)}
              </p>
              <p className="fieldHint">
                Removed {momentWords(row.removedAt)}
                {row.removedByEmail ? ` by ${row.removedByEmail}` : ""}
              </p>
              {started && !running && (
                <p className="fieldHint">
                  Deleting started {momentWords(row.deletingSince as string)}
                  {row.deletingByEmail ? ` by ${row.deletingByEmail}` : ""} and hasn't finished. It can't be restored any more.
                </p>
              )}
              {!started && !row.canDeleteNow && row.deletableFrom && (
                <p className="fieldHint">
                  It has clock in records, so it can be deleted for good from {momentWords(row.deletableFrom)},{" "}
                  {CLOCK_RECORD_WAIT_DAYS} days after it was removed
                </p>
              )}
            </div>

            {running ? (
              <p className="removedStoreProgress" role="status">
                Deleting. {running.words}. Keep this page open.
              </p>
            ) : confirmId === row.storeId && !started ? (
              <form className="removedStoreConfirm" onSubmit={(event) => handleConfirm(event, row)} noValidate>
                <p>
                  This deletes the store's rosters, shifts, staff list, requests, clock times and publish history for good.
                  Staff whose sign in is only for this store lose it. It can't be undone.
                </p>
                {row.hasClockRecords && (
                  <p>
                    Employers must make and keep employee records for {PAY_RECORD_YEARS} years ({RECORDS_RULE.act}). The Records
                    file has everyone's hours and estimated wages. What you really paid, leave balances and super come from
                    your payroll provider.
                  </p>
                )}
                <p>
                  <Link to={`/records?store=${encodeURIComponent(row.storeId)}`}>Download its records first</Link>
                </p>
                <div>
                  <label className="fieldLabel" htmlFor={`deleteStoreName-${row.storeId}`}>
                    Type {row.name} to confirm
                  </label>
                  <input
                    id={`deleteStoreName-${row.storeId}`}
                    className="textField"
                    type="text"
                    autoComplete="off"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    value={nameDraft}
                    onChange={(event) => setNameDraft(event.target.value)}
                    autoFocus
                  />
                </div>
                <div className="removedStoreActions">
                  <button type="submit" className="dangerButtonFilled" disabled={busy || nameDraft.trim() === ""}>
                    Delete for good
                  </button>
                  <button type="button" className="secondaryButton" disabled={busy} onClick={() => setConfirmId(null)}>
                    Keep
                  </button>
                </div>
              </form>
            ) : (
              <div className="removedStoreActions">
                {started ? (
                  <button type="button" className="dangerButton" disabled={busy} onClick={() => void runDelete(row, null)}>
                    Continue deleting
                  </button>
                ) : (
                  <>
                    <button type="button" className="secondaryButton" disabled={busy} onClick={() => void handleRestore(row)}>
                      {restoringId === row.storeId ? "Restoring" : "Restore"}
                    </button>
                    {row.canDeleteNow && (
                      <button
                        type="button"
                        className="dangerButton"
                        disabled={busy}
                        onClick={() => {
                          setProblem("");
                          setNotice("");
                          setNameDraft("");
                          setConfirmId(row.storeId);
                        }}
                      >
                        Delete for good
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}

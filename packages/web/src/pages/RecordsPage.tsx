import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { readRecordsSpans } from "@eebra/core/records-reading";
import { PAY_RECORD_YEARS } from "@eebra/core/store-removal";
import { recordsPeriodChoices, recordsSpans, storeRecordsXlsx, type StoreRecordsStart } from "@eebra/core/store-records";
import { AppFrame } from "../components/AppFrame";
import { useOwnerStores } from "../hooks/use-owner-stores";
import { formatDay, localToday } from "../dates";
import { fileSafe, saveFile } from "../save-file";
import { fetchEarlierRequests, fetchRemovedStores, fetchStoreRecords, fetchStoreRecordsDays } from "../api-client";
import "./stores-page.css";
import "../components/store-picker.css";
import "./records-page.css";

// The owner downloads everything Eebra keeps about one store as an Excel file. The browser asks for the records a
// month at a time and puts the file together itself, so nothing is stored anywhere and a big store never times out.

const SHEETS: readonly (readonly [string, string])[] = [
  ["About", "The store and its settings, such as opening hours and notice rules"],
  ["Staff", "Contact details, birthdays, level, pay details and standing shifts"],
  ["Shifts", "The shifts you pick from on the roster"],
  ["Roster", "Every rostered shift, with sick calls, cover and notes"],
  ["Clock times", "What was clocked, and the hours that count"],
  ["Clock time changes", "Every correction and answer, with who, when and why"],
  ["Time off requests", "Each request and how it was answered"],
  ["Availability", "The hours people said they can work"],
  ["Publish history", "Each time a roster went out, what changed, who agreed and when a week was locked"],
];

interface StoreOption {
  storeId: string;
  name: string;
  removed: boolean;
}

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

const fullDay = (date: string) => formatDay(date, { day: "numeric", month: "short", year: "numeric" });

function countWords(count: number, one: string, many: string): string {
  return `${count.toLocaleString("en-AU")} ${count === 1 ? one : many}`;
}

export function RecordsPage() {
  const { phase, failure, profile, isOwner, stores, selectedStoreId, pickStore, retry } = useOwnerStores();
  const [searchParams] = useSearchParams();
  const [removed, setRemoved] = useState<StoreOption[] | null>(null);
  const [removedProblem, setRemovedProblem] = useState("");
  const [chosenId, setChosenId] = useState(searchParams.get("store") ?? "");
  const [loaded, setLoaded] = useState<{ storeId: string; start: StoreRecordsStart | null; problem: string }>({ storeId: "", start: null, problem: "" });
  const [attempt, setAttempt] = useState(0);
  const [periodId, setPeriodId] = useState("all");
  const [progress, setProgress] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");
  // Goes up when a download is stopped or the page is left, so its late answers are dropped
  const run = useRef(0);

  useEffect(
    () => () => {
      run.current += 1;
    },
    [],
  );

  useEffect(() => {
    if (!isOwner) return;
    let abandoned = false;
    fetchRemovedStores()
      .then((found) => {
        if (!abandoned) setRemoved(found.filter((store) => store.deletingSince === null).map(({ storeId, name }) => ({ storeId, name, removed: true })));
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setRemoved([]);
        setRemovedProblem(describeFailure(caught));
      });
    return () => {
      abandoned = true;
    };
  }, [isOwner, attempt]);

  const options: StoreOption[] = [...stores.map(({ storeId, name }) => ({ storeId, name, removed: false })), ...(removed ?? [])];
  // A link named a store that isn't here. Never quietly offer another one's records in its place.
  const missing = phase === "ready" && isOwner && removed !== null && chosenId !== "" && !options.some((option) => option.storeId === chosenId);
  const store = missing ? undefined : options.find((option) => option.storeId === chosenId) ?? options.find((option) => option.storeId === selectedStoreId) ?? options[0];
  const storeId = phase === "ready" && isOwner && removed !== null ? (store?.storeId ?? "") : "";

  useEffect(() => {
    if (!storeId) return;
    let abandoned = false;
    fetchStoreRecords(storeId)
      .then((start) => {
        if (!abandoned) setLoaded({ storeId, start, problem: "" });
      })
      .catch((caught: unknown) => {
        if (!abandoned) setLoaded({ storeId, start: null, problem: describeFailure(caught) });
      });
    return () => {
      abandoned = true;
    };
  }, [storeId, attempt]);

  const current = loaded.storeId === storeId ? loaded : null;
  const choices = current?.start ? recordsPeriodChoices(current.start, localToday()) : [];
  const period = choices.find((choice) => choice.id === periodId) ?? choices[0] ?? null;

  async function handleDownload() {
    if (!store || progress !== null) return;
    const mine = (run.current += 1);
    const stopped = () => run.current !== mine;
    setNotice("");
    setProblem("");
    setProgress("Starting");
    try {
      // Read again, so the Staff sheet is as fresh as the rest and "Everything" ends where the records do now
      const start = await fetchStoreRecords(store.storeId);
      if (stopped()) return;
      const fresh = recordsPeriodChoices(start, localToday());
      const wanted = fresh.find((choice) => choice.id === periodId) ?? fresh[0] ?? null;
      const spans = wanted ? recordsSpans(wanted) : [];
      const days = await readRecordsSpans(spans, {
        read: ({ from, to }) => fetchStoreRecordsDays(store.storeId, from, to),
        onSpan: (span, index) => setProgress(`Getting ${formatDay(span.to, { month: "long", year: "numeric" })}, ${index + 1} of ${spans.length}`),
        stopped,
        offline: () => !navigator.onLine,
      });
      if (stopped()) return;
      const earlier = spans[0] && wanted?.id !== "all" ? await fetchEarlierRequests(store.storeId, spans[0].from) : [];
      if (stopped()) return;
      setProgress("Making the file");
      // Lets the words show before the browser gets busy
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (stopped()) return;
      const file = storeRecordsXlsx(start, days, wanted, earlier);
      const span = wanted ? (wanted.id === "all" ? `everything-to-${localToday()}` : `${wanted.from}-to-${wanted.to}`) : localToday();
      saveFile(`eebra-records-${fileSafe(start.store.name)}-${span}`, "xlsx", file.bytes);
      const { counts } = file;
      setNotice(
        `Downloaded ${start.store.name}. It holds ${countWords(counts.staff, "person", "people")}, ${countWords(counts.shifts, "rostered shift", "rostered shifts")}, ${countWords(counts.clockTimes, "clock time", "clock times")} and ${countWords(counts.requests, "time off request", "time off requests")}.`,
      );
    } catch (caught) {
      if (!stopped()) setProblem(`Nothing was downloaded. ${describeFailure(caught)}`);
    } finally {
      if (!stopped()) setProgress(null);
    }
  }

  function stop() {
    run.current += 1;
    setProgress(null);
    setNotice("Stopped. Nothing was downloaded.");
  }

  function change(apply: () => void) {
    apply();
    setNotice("");
    setProblem("");
  }

  const ready = phase === "ready" && isOwner && removed !== null;
  return (
    <AppFrame activeLabel="Records" title="Records" subtitle={ready ? "Download a store's records as an Excel file" : ""} profile={profile}>
      {(phase === "loading" || (phase === "ready" && isOwner && removed === null)) && <p>Loading your stores</p>}

      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your stores</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}

      {phase === "ready" && !isOwner && (
        <section className="readCard">
          <h2 className="cardTitle">Not available</h2>
          <p>
            Only the owner can download a store's records. Wage costs and worked hours are on <Link to="/reports">Reports</Link>.
          </p>
        </section>
      )}

      {ready && missing && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">That store couldn't be found</h2>
          <p>{removedProblem ? `Your removed stores didn't load, and it may be one of them. ${removedProblem}` : "It may have been deleted for good."}</p>
          <div className="recordsGo">
            <button
              type="button"
              className="secondaryButton"
              onClick={() => {
                setRemoved(null);
                setRemovedProblem("");
                setAttempt((count) => count + 1);
                retry();
              }}
            >
              Try again
            </button>
            {options.length > 0 && (
              <button type="button" className="secondaryButton" onClick={() => setChosenId("")}>
                Choose another store
              </button>
            )}
          </div>
        </section>
      )}

      {ready && !store && !missing && (
        <section className="readCard">
          <h2 className="cardTitle">No stores yet</h2>
          <p>
            Add a store first. <Link to="/stores">Go to stores</Link>
          </p>
        </section>
      )}

      {ready && store && (
        <div className="recordsLayout">
          <section className="readCard recordsAsk">
            <div>
              <label className="fieldLabel" htmlFor="recordsStore">
                Store
              </label>
              <select
                id="recordsStore"
                className="textField pickerSelect"
                value={store.storeId}
                disabled={progress !== null}
                onChange={(event) =>
                  change(() => {
                    setChosenId(event.target.value);
                    setPeriodId("all");
                    if (stores.some((option) => option.storeId === event.target.value)) pickStore(event.target.value);
                  })
                }
              >
                {options.map((option) => (
                  <option key={option.storeId} value={option.storeId}>
                    {option.removed ? `${option.name} (removed)` : option.name}
                  </option>
                ))}
              </select>
              {removedProblem && <p className="fieldHint">Removed stores didn't load, so they aren't listed. {removedProblem}</p>}
            </div>

            {current?.problem ? (
              <div role="alert">
                <p className="bannerProblem">{current.problem}</p>
                <button
                  type="button"
                  className="secondaryButton"
                  onClick={() => {
                    setLoaded({ storeId: "", start: null, problem: "" });
                    setAttempt((count) => count + 1);
                  }}
                >
                  Try again
                </button>
              </div>
            ) : !current ? (
              <p>Loading this store's records</p>
            ) : (
              <>
                {period ? (
                  <div>
                    <label className="fieldLabel" htmlFor="recordsPeriod">
                      Period
                    </label>
                    <select
                      id="recordsPeriod"
                      className="textField pickerSelect"
                      value={period.id}
                      disabled={progress !== null}
                      onChange={(event) => change(() => setPeriodId(event.target.value))}
                    >
                      {choices.map((choice) => (
                        <option key={choice.id} value={choice.id}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                    <p className="fieldHint">{period.id === "all" ? `This store has records from ${fullDay(period.from)} to ${fullDay(period.to)}` : "Staff, shifts and availability are as they are now, whatever the period"}</p>
                  </div>
                ) : (
                  <p className="fieldHint">No rosters, clock times or requests here yet. The file will hold the staff list, shifts and availability.</p>
                )}
                {problem && (
                  <p className="bannerProblem" role="alert">
                    {problem}
                  </p>
                )}
                <div className="recordsGo">
                  {progress === null ? (
                    <button type="button" className="primaryButton" onClick={() => void handleDownload()}>
                      Download Excel file
                    </button>
                  ) : (
                    <button type="button" className="secondaryButton" onClick={stop}>
                      Stop
                    </button>
                  )}
                  <p className="recordsProgress" role="status">
                    {progress === null ? "" : `${progress}. Keep this page open.`}
                  </p>
                </div>
                {notice && (
                  <p className="bannerNotice" role="status">
                    {notice}
                  </p>
                )}
              </>
            )}
          </section>

          <section className="readCard">
            <h2 className="cardTitle">What's in the file</h2>
            <dl className="recordsSheets">
              {SHEETS.map(([name, words]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{words}</dd>
                </div>
              ))}
            </dl>
            <p className="fieldHint">
              Wage costs aren't in it. Download those from <Link to="/reports">Reports</Link>. Employers must keep time and wages records for {PAY_RECORD_YEARS} years.
            </p>
            <p className="fieldHint">The file holds birthdays, contact details and sick calls, so keep it somewhere safe.</p>
          </section>
        </div>
      )}
    </AppFrame>
  );
}

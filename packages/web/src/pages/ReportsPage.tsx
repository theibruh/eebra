import { Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { localMomentIn } from "@eebra/core/kiosk";
import { addDays, weekStartFor } from "@eebra/core/roster-week";
import {
  costCsv,
  costReportWeeks,
  costXlsx,
  LEFT_OUT_WORDS,
  monthRange,
  payrollCsv,
  payrollExport,
  payrollXlsx,
  personLines,
  summarisePeriod,
  weeksCovering,
  type PersonLine,
  type ReportRange,
} from "@eebra/core/wage-report";
import { formatDuration } from "@eebra/core/shift-math";
import { AppFrame } from "../components/AppFrame";
import { FirstTimeTip } from "../components/FirstTimeTip";
import { OwnerContact } from "../components/OwnerContact";
import { StorePicker } from "../components/StorePicker";
import { usePageTip } from "../hooks/use-first-tip";
import { useOwnerStores } from "../hooks/use-owner-stores";
import { dayLabel, formatDay, localToday } from "../dates";
import { fetchCostReport, fetchShiftTemplates, fetchStaff, type CostReportView, type ShiftTemplateView, type StaffView } from "../api-client";
import "./stores-page.css";
import "./roster-page.css";
import "./reports-page.css";

// Wage cost reports (Ticket 10, option A from the mockup): pick a store and a week or a month, see each person's
// estimated wage cost as rostered and as clocked side by side, and download the wage cost or the worked
// hours for a payroll provider, each as an Excel file to read or a CSV to load into other software. Everything is worked out in the browser from one report read; nothing about money
// is stored.

type Mode = "week" | "month";
type LoadPhase = "loading" | "ready" | "failed";

interface ReportLoad {
  key: string;
  phase: LoadPhase;
  failure: string;
  staff: StaffView[];
  templates: ShiftTemplateView[];
  report: CostReportView | null;
}

const NO_LOAD: ReportLoad = { key: "", phase: "loading", failure: "", staff: [], templates: [], report: null };

const MONEY = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
function formatCents(cents: number): string {
  return MONEY.format(cents / 100);
}

function formatHours(hours: number): string {
  return `${Math.round(hours * 100) / 100}h`;
}

const LINE_SOURCE_WORDS: Record<PersonLine["source"], string> = { clocked: "", roster: "From the roster", notPaid: "", other: "" };

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

// The month `offset` months from the one holding today, as YYYY-MM
function monthFrom(today: string, offset: number): string {
  const [year, month] = today.split("-").map(Number) as [number, number];
  const index = year * 12 + (month - 1) + offset;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

function fileSafe(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "store";
}

type FileKind = "xlsx" | "csv";
const FILE_TYPES: Record<FileKind, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv;charset=utf-8",
};

// Saves a file through the browser. Nothing leaves the device.
function download(name: string, kind: FileKind, content: string | Uint8Array<ArrayBuffer>): void {
  const url = URL.createObjectURL(new Blob([content], { type: FILE_TYPES[kind] }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}.${kind}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ReportsPage() {
  const { phase, failure, profile, isOwner, canManage, stores, selectedStoreId, pickStore, retry } = useOwnerStores();
  const chosenStore = stores.find((option) => option.storeId === selectedStoreId);
  const [mode, setMode] = useState<Mode>("week");
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  // People whose shifts are open under their name
  const [openPeople, setOpenPeople] = useState<ReadonlySet<string>>(new Set());
  const [load, setLoad] = useState<ReportLoad>(NO_LOAD);

  const today = localToday();
  const weekStartDay = chosenStore?.weekStartDay ?? 1;
  let range: ReportRange;
  let periodLabel: string;
  if (mode === "week") {
    const weekStart = addDays(weekStartFor(today, weekStartDay), offset * 7);
    range = { from: weekStart, to: addDays(weekStart, 6) };
    periodLabel = `${formatDay(range.from, { day: "numeric", month: "short" })} to ${formatDay(range.to, { day: "numeric", month: "short", year: "numeric" })}`;
  } else {
    range = monthRange(monthFrom(today, offset))!;
    periodLabel = formatDay(range.from, { month: "long", year: "numeric" });
  }
  const weekStarts = weeksCovering(range, weekStartDay);
  const key = `${selectedStoreId}|${weekStarts[0]}|${weekStarts.length}`;

  useEffect(() => {
    if (!selectedStoreId) return;
    let abandoned = false;
    setLoad((current) => (current.key === key && current.phase === "ready" ? current : { ...NO_LOAD, key }));
    Promise.all([fetchStaff(selectedStoreId), fetchShiftTemplates(selectedStoreId), fetchCostReport(selectedStoreId, weekStarts[0]!, weekStarts.length)])
      .then(([staff, templates, report]) => {
        if (abandoned) return;
        setLoad({ key, phase: "ready", failure: "", staff, templates, report });
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setLoad((current) => (current.key === key && current.phase === "ready" ? current : { ...NO_LOAD, key, phase: "failed", failure: describeFailure(caught) }));
      });
    return () => {
      abandoned = true;
    };
    // weekStarts is fixed by key
  }, [selectedStoreId, key, attempt]);

  const ready = load.key === key && load.phase === "ready" && load.report !== null;

  const computed = useMemo(() => {
    if (!ready || !chosenStore || !load.report) return null;
    const report = load.report;
    const weeks = costReportWeeks({
      store: chosenStore,
      people: load.staff,
      shifts: report.shifts,
      rosterTicks: [...report.shifts, ...report.notPublished],
      rosterWeeks: report.rosterWeeks,
      templatePaidMinutes: new Map(load.templates.map((template) => [template.templateId, template.paidMinutes])),
      zone: report.timeZone,
      records: report.records,
      decisions: report.decisions,
      nowMillis: Date.parse(report.serverTime),
      weekStarts: report.weekStarts,
    });
    return { weeks, period: summarisePeriod(weeks, range), exported: payrollExport(weeks, range) };
    // range is fixed by key, which load carries
  }, [ready, chosenStore, load, range.from, range.to]);

  const tip = usePageTip(phase === "ready" && canManage ? profile : null, [{ id: "reportsPeriod", when: ready }]);

  const nameOf = (staffId: string): string =>
    load.staff.find((member) => member.staffId === staffId)?.fullName ??
    load.report?.records.find((record) => record.staffId === staffId)?.fullName ??
    "Someone removed from the Staff list";

  const reportInput =
    ready && load.report ? { zone: load.report.timeZone, records: load.report.records, decisions: load.report.decisions, nowMillis: Date.parse(load.report.serverTime) } : null;
  const storeCostable = !!chosenStore && chosenStore.awardCode !== null && chosenStore.jurisdiction !== null;
  const period = computed?.period ?? null;
  const exported = computed?.exported ?? null;
  const storeToday = load.report?.timeZone ? localMomentIn(load.report.timeZone, Date.parse(load.report.serverTime)).date : today;

  function downloadCosts(kind: FileKind) {
    if (!period || !chosenStore) return;
    download(`eebra-wage-cost-${fileSafe(chosenStore.name)}-${range.from}-to-${range.to}`, kind, (kind === "xlsx" ? costXlsx : costCsv)(period, chosenStore.name, nameOf));
  }

  function downloadHours(kind: FileKind) {
    if (!exported || !chosenStore) return;
    download(`eebra-worked-hours-${fileSafe(chosenStore.name)}-${range.from}-to-${range.to}`, kind, (kind === "xlsx" ? payrollXlsx : payrollCsv)(exported, chosenStore.name, nameOf));
  }

  const people = period ? [...period.people].sort((left, right) => nameOf(left.staffId).localeCompare(nameOf(right.staffId))) : [];
  // The headline is clocked only when every week has clock times; otherwise it would leave out the weeks without
  const allClocked = !!period?.clocked && period.weeksWithClockTimes === period.weekCount;
  const shown = period ? (allClocked ? period.clocked : period.rostered) : null;
  const bandAside =
    ready && period && storeCostable && shown ? (
      <div className="readCard reportsCostCard">
        <p className="reportsCostLabel">{allClocked ? "Estimated wage cost, clocked" : "Estimated wage cost, rostered"}</p>
        <p className="reportsCostValue">{formatCents(shown.cents)}</p>
        <p className="reportsCostLine">Plus super {formatCents(shown.superCents)}</p>
        {allClocked && <p className="reportsCostLine">Rostered {formatCents(period.rostered.cents)}</p>}
      </div>
    ) : undefined;

  let subtitle = "";
  if (phase === "ready" && stores.length === 0) subtitle = "No stores yet";
  else if (phase === "ready" && chosenStore && ready) subtitle = `Estimated wage cost at ${chosenStore.name}, not payroll`;

  const clockedShown = !!period?.clocked;
  const hoursRows = exported?.rows.length ?? 0;

  return (
    <AppFrame activeLabel="Reports" title="Reports" subtitle={subtitle} profile={profile} bandAside={bandAside}>
      {phase === "loading" && <p>Loading your reports</p>}

      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load reports</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}

      {phase === "ready" && !canManage && (
        <section className="readCard">
          <h2 className="cardTitle">Not available</h2>
          <p>Only owners and managers can see reports.</p>
        </section>
      )}

      {phase === "ready" && canManage && stores.length === 0 && (
        <section className="readCard">
          <h2 className="cardTitle">No stores yet</h2>
          <p>
            {isOwner ? (
              <>
                Add a store first. <Link to="/stores">Go to stores</Link>
              </>
            ) : (
              <>
                The owner hasn't given you any stores to manage. <OwnerContact ownerEmail={profile?.ownerEmail} task="to add you to a store" />.
              </>
            )}
          </p>
        </section>
      )}

      {phase === "ready" && canManage && stores.length > 0 && (
        <>
          {tip.tipId === "reportsPeriod" && (
            <FirstTimeTip again={tip.again} onDismiss={tip.dismiss}>
              Pick a week or a month. Rostered is what the roster costs, clocked is what people actually worked. The worked hours file is for your payroll provider
            </FirstTimeTip>
          )}
          <StorePicker fieldId="reportsStoreSelect" stores={stores} value={selectedStoreId} onChange={pickStore} />

          <div className="rosterWeekBar">
            <div className="reportsMode" role="group" aria-label="Report period">
              {(["week", "month"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={mode === option ? "primaryButton" : "secondaryButton"}
                  aria-pressed={mode === option}
                  onClick={() => {
                    setMode(option);
                    setOffset(0);
                  }}
                >
                  {option === "week" ? "Week" : "Month"}
                </button>
              ))}
            </div>
            <button type="button" className="secondaryButton" aria-label={`Previous ${mode}`} onClick={() => setOffset((current) => current - 1)}>
              {"\u2039"}
            </button>
            <p className="rosterWeekLabel" aria-live="polite">
              {periodLabel}
            </p>
            <button type="button" className="secondaryButton" aria-label={`Next ${mode}`} onClick={() => setOffset((current) => current + 1)}>
              {"\u203a"}
            </button>
            {offset !== 0 && (
              <button type="button" className="secondaryButton" onClick={() => setOffset(0)}>
                {mode === "week" ? "This week" : "This month"}
              </button>
            )}
          </div>

          {load.key === key && load.phase === "failed" && (
            <section className="readCard problemCard" role="alert">
              <h2 className="cardTitle">Could not load this report</h2>
              <p>{load.failure}</p>
              <button type="button" className="secondaryButton" onClick={() => setAttempt((count) => count + 1)}>
                Try again
              </button>
            </section>
          )}
          {!ready && !(load.key === key && load.phase === "failed") && <p>Loading your reports</p>}

          {ready && period && (
            <>
              {!storeCostable && <p className="bannerNotice">Set this store's award and state on the Stores page to see wage estimates. Hours still show.</p>}
              <div className="reportsNotes">
                <p className="reportsQuiet">
                  Estimated wage cost, not payroll. {period.rosterUsed}{" "}
                  {clockedShown
                    ? `Clocked: ${period.weeksWithClockTimes} of ${period.weekCount} ${period.weekCount === 1 ? "week has" : "weeks have"} clock times.`
                    : "No clock times in this period yet."}
                  {clockedShown && period.weeksWithClockTimes < period.weekCount && " Clocked figures and the difference cover only the weeks with clock times."}
                  {mode === "month" && " A week that runs into the next month is costed as a whole week, then cut to this month's days."}
                </p>
                {period.clocked && period.clocked.mealBreakCents > 0 && (
                  <p className="reportsQuiet">Clocked cost includes {formatCents(period.clocked.mealBreakCents)} extra for meal breaks that were missed or came late.</p>
                )}
                {period.clockedUsesRoster && <p className="reportsQuiet">Days not clocked yet use the roster in the clocked estimate.</p>}
              </div>
              {period.waitingRecords > 0 && (
                <p className="bannerNotice">
                  {period.waitingRecords === 1 ? "1 clock time waits" : `${period.waitingRecords} clock times wait`} for a decision and {period.waitingRecords === 1 ? "costs" : "cost"} nothing until then.{" "}
                  <Link to="/inbox">Open the inbox</Link>
                </p>
              )}

              {people.length === 0 ? (
                <section className="readCard">
                  <h2 className="cardTitle">Nothing to cost</h2>
                  <p>Nobody is rostered or clocked in for {mode === "week" ? "this week" : "this month"}.</p>
                </section>
              ) : (
                <div className="storeTableScroller">
                  <table className="storeTable reportsTable">
                    <thead>
                      <tr>
                        <th scope="col">Person</th>
                        <th scope="col">Rostered hours</th>
                        <th scope="col">Rostered cost</th>
                        {clockedShown && (
                          <>
                            <th scope="col">Clocked hours</th>
                            <th scope="col">Clocked cost</th>
                            <th scope="col">Difference</th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {people.map((person) => {
                        // Against the same weeks as rostered, so weeks with no clock times don't count as savings
                        const difference = person.clocked ? person.clocked.cents - person.rosteredClockedWeeks.cents : null;
                        const isOpen = openPeople.has(person.staffId);
                        return (
                          <Fragment key={person.staffId}>
                          <tr>
                            <td className="storeNameCell">
                              <button
                                type="button"
                                className="reportsPerson"
                                aria-expanded={isOpen}
                                onClick={() =>
                                  setOpenPeople((current) => {
                                    const next = new Set(current);
                                    if (!next.delete(person.staffId)) next.add(person.staffId);
                                    return next;
                                  })
                                }
                              >
                                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <path d="M3.5 2l3 3-3 3" />
                                </svg>
                                {nameOf(person.staffId)}
                              </button>
                              {!person.costed && <span className="reportsReason">Not costed: {person.reason}</span>}
                            </td>
                            <td>{formatHours(person.rostered.hours)}</td>
                            <td>{person.costed ? formatCents(person.rostered.cents) : "Hours only"}</td>
                            {clockedShown && (
                              <>
                                <td>{person.clocked ? formatHours(person.clocked.hours) : "None"}</td>
                                <td>{!person.clocked ? "" : person.costed ? formatCents(person.clocked.cents) : "Hours only"}</td>
                                <td className={difference !== null && difference > 0 ? "reportsOver" : undefined}>
                                  {person.costed && difference !== null ? `${difference === 0 ? "" : difference > 0 ? "+" : "\u2212"}${formatCents(Math.abs(difference))}` : ""}
                                </td>
                              </>
                            )}
                          </tr>
                          {isOpen && (
                            <tr className="reportsLinesRow">
                              <td colSpan={clockedShown ? 6 : 3}>
                                <PersonLines lines={personLines(computed!.weeks, reportInput!, range, person)} label={`What ${nameOf(person.staffId)}'s cost is made of, shift by shift`} />
                              </td>
                            </tr>
                          )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td>Store total</td>
                        <td>{formatHours(period.rostered.hours)}</td>
                        <td>{formatCents(period.rostered.cents)}</td>
                        {clockedShown && period.clocked && (
                          <>
                            <td>{formatHours(period.clocked.hours)}</td>
                            <td>{formatCents(period.clocked.cents)}</td>
                            <td>
                              {period.clocked.cents === period.rosteredClockedWeeks.cents ? "" : period.clocked.cents > period.rosteredClockedWeeks.cents ? "+" : "\u2212"}
                              {formatCents(Math.abs(period.clocked.cents - period.rosteredClockedWeeks.cents))}
                            </td>
                          </>
                        )}
                      </tr>
                      <tr>
                        <td>Plus super</td>
                        <td />
                        <td>{formatCents(period.rostered.superCents)}</td>
                        {clockedShown && period.clocked && (
                          <>
                            <td />
                            <td>{formatCents(period.clocked.superCents)}</td>
                            <td />
                          </>
                        )}
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
              {people.length > 0 && <p className="reportsQuiet">Press a name to see each shift and why it costs what it does.</p>}
              <p className="reportsQuiet">Hours are hours worked. Pay for minimum shift top ups is in the cost and in the worked hours file.</p>
              {people.some((person) => !person.costed) && (
                <p className="reportsQuiet">Totals are for people Eebra can cost. Others show their hours only; fix their pay details on the Staff page.</p>
              )}

              <section className="readCard reportsExport">
                <h2 className="cardTitle">Downloads</h2>
                <p className="reportsQuiet">Excel to read, check or print. CSV to load into payroll or other software.</p>
                {(
                  [
                    { title: "Wage cost", save: downloadCosts, empty: people.length === 0 },
                    { title: "Worked hours for payroll", save: downloadHours, empty: hoursRows === 0 },
                  ] as const
                ).map((file) => (
                  <div key={file.title} className="reportsFile" role="group" aria-label={file.title}>
                    <h3 className="reportsFileTitle">{file.title}</h3>
                    <div className="storeFormActions">
                      <button type="button" className="primaryButton" onClick={() => file.save("xlsx")} disabled={file.empty}>
                        Excel
                      </button>
                      <button type="button" className="secondaryButton" onClick={() => file.save("csv")} disabled={file.empty}>
                        CSV
                      </button>
                    </div>
                  </div>
                ))}
                <p className="reportsQuiet">
                  Worked hours are for your payroll provider, not a payslip: clock times after your decisions, never roster hours, split by day and pay type
                  with allowances as amounts.
                </p>
                {exported && exported.weeksIncluded.length > 0 && (
                  <p className="reportsQuiet">
                    {exported.weeksIncluded.length} of {exported.weeksIncluded.length + exported.weeksLeftOut.length}{" "}
                    {exported.weeksIncluded.length + exported.weeksLeftOut.length === 1 ? "week is" : "weeks are"} in the file ({hoursRows}{" "}
                    {hoursRows === 1 ? "line" : "lines"}).
                  </p>
                )}
                {exported?.weeksLeftOut.map((week) => (
                  <p key={week.weekStart} className="bannerNotice">
                    Not in the worked hours file: the week of {formatDay(week.weekStart, { day: "numeric", month: "short" })} {LEFT_OUT_WORDS[week.reason]}
                    {week.reason === "noClockTimes" && week.weekStart <= storeToday ? ". Roster hours are never sent as worked hours" : ""}.
                  </p>
                ))}
                {exported && exported.waitingRecords > 0 && (
                  <p className="bannerNotice">
                    {exported.waitingRecords === 1 ? "1 clock time waits" : `${exported.waitingRecords} clock times wait`} for a decision and {exported.waitingRecords === 1 ? "isn't" : "aren't"} in
                    the file. <Link to="/inbox">Open the inbox</Link>
                  </p>
                )}
                {exported && exported.undecidedRecords > 0 && (
                  <p className="reportsQuiet">
                    {exported.undecidedRecords === 1 ? "1 early start or late finish is" : `${exported.undecidedRecords} early starts or late finishes are`} in the file
                    at the real clock times, since no decision was made.
                  </p>
                )}
              </section>
            </>
          )}
        </>
      )}
    </AppFrame>
  );
}

function PersonLines({ lines, label }: { lines: PersonLine[]; label: string }) {
  if (lines.length === 0) return <p className="reportsLines reportsQuiet">Nothing in this period.</p>;
  return (
    <ul className="reportsLines" aria-label={label}>
      {lines.map((line) => {
        const notes = [LINE_SOURCE_WORDS[line.source], ...line.why].filter((words) => words !== "");
        return (
          <li key={line.key}>
            <div className="reportsLineWords">
              <span>
                {line.date && `${dayLabel(line.date)}, `}
                {line.title}
                {line.hours !== null && ` (${formatDuration(Math.round(line.hours * 60))})`}
              </span>
              {notes.map((words) => (
                <small key={words}>{words}</small>
              ))}
            </div>
            <span className="reportsLineCents">{line.source === "notPaid" ? "Not counted" : line.cents === null ? "Hours only" : formatCents(line.cents)}</span>
          </li>
        );
      })}
    </ul>
  );
}

import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import {
  EMPTY_PAYROLL_MATCH,
  MYOB_LIMITS,
  myobByHand,
  myobLeftOut,
  myobMissing,
  myobNeeds,
  myobSharedLastNames,
  myobTimesheets,
  numberClash,
  splitName,
  type MyobPerson,
  type PayrollMatch,
} from "@eebra/core/myob-timesheets";
import type { PayrollExport } from "@eebra/core/wage-report";
import { ApiRejection, fetchPayrollMatch, savePayrollMatch } from "../api-client";
import "./myob-export.css";

// The "Timesheets for MYOB" download on the Reports page: match Eebra's pay types and people to MYOB's own names
// once, then download the file each week. Also says what the file can't carry, and how to import it.

// Names typed and not saved yet, by store. The Reports page holds them, since this section goes away while another
// week loads.
export type MyobDrafts = Record<string, { payItems: Record<string, string>; people: Record<string, MyobPerson> }>;

interface MyobExportProps {
  storeId: string;
  exported: PayrollExport;
  nameOf: (staffId: string) => string;
  isOnStaffList: (staffId: string) => boolean;
  drafts: RefObject<MyobDrafts>;
  formatCents: (cents: number) => string;
  onDownload: (text: string) => void;
  // A closed account can't save names
  readOnly: boolean;
}

interface MatchLoad {
  phase: "loading" | "ready" | "failed";
  failure: string;
  match: PayrollMatch;
  updatedAt: string | null;
}

const LOADING: MatchLoad = { phase: "loading", failure: "", match: EMPTY_PAYROLL_MATCH, updatedAt: null };

function hoursWords(hours: number): string {
  return `${Math.round(hours * 100) / 100}h`;
}

function count(howMany: number, one: string, many: string): string {
  return `${howMany} ${howMany === 1 ? one : many}`;
}

function namesWords(names: string[]): string {
  if (names.length > 3) return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function MyobExport({ storeId, exported, nameOf, isOnStaffList, drafts, formatCents, onDownload, readOnly }: MyobExportProps) {
  const [load, setLoad] = useState<MatchLoad>(LOADING);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const [payItems, setPayItems] = useState<Record<string, string>>({});
  const [people, setPeople] = useState<Record<string, MyobPerson>>({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const formHeading = useRef<HTMLHeadingElement>(null);
  const matchButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let abandoned = false;
    setLoad(LOADING);
    setOpen(false);
    setNotice("");
    fetchPayrollMatch(storeId)
      .then(({ match, updatedAt }) => {
        if (abandoned) return;
        setLoad({ phase: "ready", failure: "", match, updatedAt });
        // Typing left behind by a change of week comes back
        if (drafts.current[storeId]) showForm(match);
      })
      .catch((caught: unknown) => {
        if (!abandoned) setLoad({ ...LOADING, phase: "failed", failure: caught instanceof Error ? caught.message : "Something went wrong." });
      });
    return () => {
      abandoned = true;
    };
    // showForm reads what this section was made with; it is made again for each week
  }, [storeId, attempt]);

  const needs = myobNeeds(exported);
  const missing = myobMissing(exported, load.match);
  const missingCount = missing.payKeys.length + missing.staffIds.length;
  const file = load.phase === "ready" ? myobTimesheets(exported, load.match) : null;
  const nothingToSend = needs.payTypes.length === 0;
  const sortedStaff = [...needs.staffIds].sort((left, right) => nameOf(left).localeCompare(nameOf(right)));
  const leftOut = myobLeftOut(exported).sort((left, right) => nameOf(left.staffId).localeCompare(nameOf(right.staffId)));
  const coversMonth = Date.parse(exported.range.to) - Date.parse(exported.range.from) > 7 * 86_400_000;
  const sharedNames = myobSharedLastNames(exported, load.match);

  // Dollar amounts add up per person and kind, so a week of the same allowance is one line to type
  const byHand = new Map<string, { staffId: string; words: string; cents: number | null; hours: number | null }>();
  for (const item of myobByHand(exported)) {
    const key = `${item.staffId}|${item.words}`;
    const line = byHand.get(key) ?? { staffId: item.staffId, words: item.words, cents: null, hours: null };
    if (item.amountCents !== null) line.cents = (line.cents ?? 0) + item.amountCents;
    if (item.hours !== null) line.hours = (line.hours ?? 0) + item.hours;
    byHand.set(key, line);
  }
  const byHandLines = [...byHand.values()].sort((left, right) => nameOf(left.staffId).localeCompare(nameOf(right.staffId)));

  // The boxes for this period: what was typed and not saved, else what is saved, else a guess
  function showForm(saved: PayrollMatch) {
    const draft = drafts.current[storeId];
    setPayItems(Object.fromEntries(needs.payTypes.map((entry) => [entry.key, draft?.payItems[entry.key] ?? saved.payItems[entry.key] ?? ""])));
    setPeople(Object.fromEntries(needs.staffIds.map((staffId) => [staffId, draft?.people[staffId] ?? saved.people[staffId] ?? { ...splitName(nameOf(staffId)), employeeNumber: "" }])));
    setProblem("");
    setNotice("");
    setOpen(true);
  }

  function openMatch() {
    showForm(load.match);
    requestAnimationFrame(() => formHeading.current?.focus());
  }

  function closeForm() {
    delete drafts.current[storeId];
    setOpen(false);
    requestAnimationFrame(() => matchButton.current?.focus());
  }

  function draftNow() {
    return (drafts.current[storeId] ??= { payItems: {}, people: {} });
  }

  function setPayItem(key: string, value: string) {
    draftNow().payItems[key] = value;
    setPayItems((current) => ({ ...current, [key]: value }));
  }

  function setPerson(staffId: string, field: keyof MyobPerson, value: string) {
    const person = { ...people[staffId]!, [field]: value };
    draftNow().people[staffId] = person;
    setPeople((current) => ({ ...current, [staffId]: person }));
  }

  // Someone else saved first: take in what they saved and keep what is typed here, so nobody types it twice
  async function takeInTheirs() {
    try {
      const theirs = await fetchPayrollMatch(storeId);
      setLoad({ phase: "ready", failure: "", ...theirs });
      setPayItems((current) => Object.fromEntries(Object.entries(current).map(([key, value]) => [key, value.trim() ? value : (theirs.match.payItems[key] ?? "")])));
      setPeople((current) => Object.fromEntries(Object.entries(current).map(([staffId, person]) => [staffId, person.employeeNumber.trim() ? person : (theirs.match.people[staffId] ?? person)])));
      setProblem("Someone else saved names a moment ago. What you typed is still here. Look it over, then press Save names again.");
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : "Something went wrong.");
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    // Blank ones are left out, so half can be done now and the rest once the numbers turn up
    const next: PayrollMatch = { payItems: { ...load.match.payItems }, people: { ...load.match.people } };
    for (const [key, value] of Object.entries(payItems)) {
      if (value.trim()) next.payItems[key] = value.trim();
      else delete next.payItems[key];
    }
    for (const [staffId, person] of Object.entries(people)) {
      if (person.employeeNumber.trim()) next.people[staffId] = person;
      else delete next.people[staffId];
    }
    for (const [staffId, person] of Object.entries(people)) {
      if (!next.people[staffId]) continue;
      const other = Object.keys(next.people).find((id) => id !== staffId && numberClash(next.people[id]!, person));
      if (other === undefined) continue;
      // An old entry nobody can see any more gives its number up
      if (!people[other] && !isOnStaffList(other)) {
        delete next.people[other];
        continue;
      }
      setProblem(`${nameOf(other)} and ${nameOf(staffId)} have the same employee number, ${person.employeeNumber.trim()}. Each person has their own in MYOB.`);
      return;
    }
    setSaving(true);
    setProblem("");
    try {
      const saved = await savePayrollMatch(storeId, next, load.updatedAt);
      setLoad({ phase: "ready", failure: "", ...saved });
      const left = myobMissing(exported, saved.match);
      const leftWords = [
        left.payKeys.length > 0 ? count(left.payKeys.length, "pay item", "pay items") : "",
        left.staffIds.length > 0 ? count(left.staffIds.length, "employee number", "employee numbers") : "",
      ].filter((words) => words !== "");
      setNotice(leftWords.length === 0 ? "Saved. The MYOB file is ready to download." : `Saved what you filled in. Still needed before the file can be made: ${leftWords.join(" and ")}.`);
      closeForm();
    } catch (caught) {
      if (caught instanceof ApiRejection && caught.statusCode === 409) await takeInTheirs();
      else setProblem(caught instanceof Error ? caught.message : "Something went wrong.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="myobExport" role="group" aria-label="Timesheets for MYOB">
      <div className="reportsFile">
        <h3 className="reportsFileTitle">Timesheets for MYOB</h3>
        {load.phase === "ready" && !open && (
          <div className="storeFormActions">
            {file && file.lineCount > 0 ? (
              <>
                <button type="button" className="primaryButton" onClick={() => onDownload(file.text)}>
                  MYOB file
                </button>
                {!readOnly && (
                  <button type="button" className="secondaryButton" ref={matchButton} onClick={openMatch}>
                    Change names
                  </button>
                )}
              </>
            ) : readOnly ? (
              <p className="reportsQuiet">Names have to be matched to MYOB first. Open your account again to do that, or use the Excel file.</p>
            ) : (
              <button type="button" className="secondaryButton" ref={matchButton} onClick={openMatch} disabled={nothingToSend}>
                Match names to MYOB
              </button>
            )}
          </div>
        )}
      </div>

      {load.phase === "loading" && <p className="reportsQuiet">Loading your MYOB names</p>}
      {load.phase === "failed" && (
        <p className="bannerProblem" role="alert">
          Could not load your MYOB names. {load.failure}{" "}
          <button type="button" className="linkButton" onClick={() => setAttempt((current) => current + 1)}>
            Try again
          </button>
        </p>
      )}
      {notice && (
        <p className="bannerNotice" role="status">
          {notice}
        </p>
      )}

      {load.phase === "ready" && !open && (
        <>
          {nothingToSend ? (
            <p className="reportsQuiet">No hours here can go in a MYOB file.</p>
          ) : missingCount > 0 ? (
            <p className="reportsQuiet">
              Load worked hours into MYOB Business without typing them. First tell Eebra what MYOB calls{" "}
              {[
                missing.payKeys.length > 0 ? count(missing.payKeys.length, "pay type", "pay types") : "",
                missing.staffIds.length > 0 ? count(missing.staffIds.length, "person", "people") : "",
              ]
                .filter((words) => words !== "")
                .join(" and ")}
              . You do this once, and Eebra remembers.
            </p>
          ) : (
            file && (
              <p className="reportsQuiet">
                {count(file.lineCount, "line", "lines")}, {hoursWords(file.hours)} in total
                {file.notWorkedHours > 0 &&
                  `: ${hoursWords(file.hours - file.notWorkedHours)} worked, and ${hoursWords(file.notWorkedHours)} paid but not worked (leave, guaranteed hours or short shift top ups)`}
                . MYOB should show the same total after you import it.
              </p>
            )
          )}
          {coversMonth && !nothingToSend && (
            <p className="bannerNotice">
              This file covers the whole month. If you already imported a week of it, download the other weeks one at a time instead, so nobody is paid twice.
            </p>
          )}
          {byHandLines.length > 0 && (
            <div className="bannerNotice myobByHand">
              <p>Not in the MYOB file, because a timesheet only holds hours. Add these in MYOB's pay run yourself:</p>
              <ul>
                {byHandLines.map((line) => (
                  <li key={`${line.staffId}|${line.words}`}>
                    {nameOf(line.staffId)}: {line.words}, {line.cents !== null ? formatCents(line.cents) : hoursWords(line.hours ?? 0)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {leftOut.length > 0 && (
            <div className="bannerNotice myobByHand">
              <p>Also not in the MYOB file, because Eebra can't work out their pay. Skip anyone on a salary, and type the others' hours into MYOB:</p>
              <ul>
                {leftOut.map((person) => (
                  <li key={person.staffId}>
                    {nameOf(person.staffId)}: {hoursWords(person.hours)} worked{person.reason && ` (${person.reason})`}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {missingCount === 0 && sharedNames.length > 0 && (
            <p className="bannerNotice">
              More than one person at this store has the last name {namesWords(sharedNames)}. MYOB finds people by last name, so check their timesheets after importing.
            </p>
          )}
          {missingCount === 0 && !nothingToSend && (
            <details className="howBlock">
              <summary>How to import it into MYOB</summary>
              <ol>
                <li>The first time, switch timesheets on in MYOB's payroll settings. MYOB adds timesheet hours on top of standard pay hours, so set those to zero for people paid from timesheets.</li>
                <li>In MYOB Business, click the settings menu and choose Import and export data.</li>
                <li>On the Import tab, choose Timesheets as the data type, then Browse and pick the file.</li>
                <li>At Match employees using, choose Company name or last name, then click Import.</li>
                <li>Check the hours on MYOB's Timesheets page before you pay anyone. MYOB finds people by last name, and Eebra can't see people who are only in MYOB.</li>
              </ol>
              <p>
                Import each day once. If you change clock times after importing, delete that week's timesheets in MYOB before you import the new file, or people could be paid
                twice.
              </p>
              <p>
                The file follows the layout on MYOB's help page in December 2026. We haven't tried it in a live MYOB account yet, so start with one week and check every line.
              </p>
            </details>
          )}
        </>
      )}

      {open && (
        <form className="myobForm" onSubmit={(event) => void save(event)} noValidate>
          <h4 className="myobHeading" ref={formHeading} tabIndex={-1}>
            Pay items
          </h4>
          <p className="reportsQuiet">
            Type each pay item's name exactly as it is in MYOB. The percent is of the base rate before casual loading, so pick the pay item that pays that much.
          </p>
          {needs.payTypes.map((entry) => (
            <div key={entry.key} className="myobRow">
              <label className="myobRowWords" htmlFor={`myob-${entry.key}`}>
                <span className="myobRowTitle">
                  {entry.payType}
                  {entry.percent !== null && `, ${entry.percent}%`}
                </span>
                <small>
                  {hoursWords(entry.hours)}, {namesWords(entry.staffIds.map(nameOf))}
                </small>
              </label>
              <input
                id={`myob-${entry.key}`}
                className="textField"
                type="text"
                placeholder="Pay item in MYOB"
                autoComplete="off"
                maxLength={MYOB_LIMITS.payItem}
                value={payItems[entry.key] ?? ""}
                onChange={(event) => setPayItem(entry.key, event.target.value)}
              />
            </div>
          ))}
          <h4 className="myobHeading">People</h4>
          <p className="reportsQuiet">
            In MYOB, the employee number is under Payroll, Employees, then the person's Contact details. The names are Eebra's guess, so check them too. Someone without a number isn't saved yet.
          </p>
          {sortedStaff.map((staffId) => (
            <fieldset key={staffId} className="myobPerson">
              <legend className="myobRowTitle">{nameOf(staffId)}</legend>
              {(
                [
                  ["lastName", "Last name", MYOB_LIMITS.lastName],
                  ["firstName", "First name", MYOB_LIMITS.firstName],
                  ["employeeNumber", "Employee number", MYOB_LIMITS.employeeNumber],
                ] as const
              ).map(([field, label, ceiling]) => (
                <div key={field}>
                  <label className="fieldLabel" htmlFor={`myob-${staffId}-${field}`}>
                    {label}
                  </label>
                  <input
                    id={`myob-${staffId}-${field}`}
                    className="textField"
                    type="text"
                    autoComplete="off"
                    maxLength={ceiling}
                    value={people[staffId]?.[field] ?? ""}
                    onChange={(event) => setPerson(staffId, field, event.target.value)}
                  />
                </div>
              ))}
            </fieldset>
          ))}
          {problem && (
            <p className="bannerProblem" role="alert">
              {problem}
            </p>
          )}
          <div className="storeFormActions">
            <button type="submit" className="primaryButton" disabled={saving}>
              {saving ? "Saving" : "Save names"}
            </button>
            <button type="button" className="secondaryButton" onClick={closeForm} disabled={saving}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

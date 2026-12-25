import { useEffect, useState, type FormEvent } from "react";
import {
  EMPTY_PAYROLL_MATCH,
  MYOB_LIMITS,
  myobByHand,
  myobMissing,
  myobNeeds,
  myobSharedLastNames,
  myobTimesheets,
  splitName,
  type MyobPerson,
  type PayrollMatch,
} from "@eebra/core/myob-timesheets";
import type { PayrollExport } from "@eebra/core/wage-report";
import { fetchPayrollMatch, savePayrollMatch } from "../api-client";
import "./myob-export.css";

// The "Timesheets for MYOB" download on the Reports page: match Eebra's pay types and people to MYOB's own names
// once, then download the file each week. Also says what the file can't carry, and how to import it.

interface MyobExportProps {
  storeId: string;
  exported: PayrollExport;
  nameOf: (staffId: string) => string;
  formatCents: (cents: number) => string;
  onDownload: (text: string) => void;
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

export function MyobExport({ storeId, exported, nameOf, formatCents, onDownload }: MyobExportProps) {
  const [load, setLoad] = useState<MatchLoad>(LOADING);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const [payItems, setPayItems] = useState<Record<string, string>>({});
  const [people, setPeople] = useState<Record<string, MyobPerson>>({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let abandoned = false;
    setLoad(LOADING);
    setOpen(false);
    setNotice("");
    fetchPayrollMatch(storeId)
      .then(({ match, updatedAt }) => {
        if (!abandoned) setLoad({ phase: "ready", failure: "", match, updatedAt });
      })
      .catch((caught: unknown) => {
        if (!abandoned) setLoad({ ...LOADING, phase: "failed", failure: caught instanceof Error ? caught.message : "Something went wrong." });
      });
    return () => {
      abandoned = true;
    };
  }, [storeId, attempt]);

  const needs = myobNeeds(exported);
  const missing = myobMissing(exported, load.match);
  const missingCount = missing.payKeys.length + missing.staffIds.length;
  const file = load.phase === "ready" ? myobTimesheets(exported, load.match) : null;
  const nothingToSend = needs.payTypes.length === 0;
  const sortedStaff = [...needs.staffIds].sort((left, right) => nameOf(left).localeCompare(nameOf(right)));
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

  function openMatch() {
    setPayItems(Object.fromEntries(needs.payTypes.map((entry) => [entry.key, load.match.payItems[entry.key] ?? ""])));
    setPeople(Object.fromEntries(needs.staffIds.map((staffId) => [staffId, load.match.people[staffId] ?? { ...splitName(nameOf(staffId)), employeeNumber: "" }])));
    setProblem("");
    setNotice("");
    setOpen(true);
  }

  function setPerson(staffId: string, field: keyof MyobPerson, value: string) {
    setPeople((current) => ({ ...current, [staffId]: { ...current[staffId]!, [field]: value } }));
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
    const namesByNumber = new Map<string, string>();
    for (const [staffId, person] of Object.entries(next.people)) {
      const number = person.employeeNumber.trim();
      const taken = namesByNumber.get(number);
      if (taken !== undefined) {
        setProblem(`${taken} and ${nameOf(staffId)} have the same employee number, ${number}. Each person has their own in MYOB.`);
        return;
      }
      namesByNumber.set(number, nameOf(staffId));
    }
    setSaving(true);
    setProblem("");
    try {
      const saved = await savePayrollMatch(storeId, next, load.updatedAt);
      setLoad({ phase: "ready", failure: "", ...saved });
      const left = myobMissing(exported, saved.match);
      const leftCount = left.payKeys.length + left.staffIds.length;
      setNotice(leftCount === 0 ? "Saved. The MYOB file is ready to download." : `Saved. ${leftCount} still to fill in before the file can be made.`);
      setOpen(false);
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : "Something went wrong.");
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
                <button type="button" className="secondaryButton" onClick={openMatch}>
                  Change names
                </button>
              </>
            ) : (
              <button type="button" className="secondaryButton" onClick={openMatch} disabled={nothingToSend}>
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

      {load.phase === "ready" && !open && !nothingToSend && (
        <>
          {missingCount > 0 ? (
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
                  `: ${hoursWords(file.hours - file.notWorkedHours)} worked, and ${hoursWords(file.notWorkedHours)} paid but not worked (leave or guaranteed hours)`}
                . MYOB should show the same total after you import it.
              </p>
            )
          )}
          {missingCount === 0 && byHandLines.length > 0 && (
            <div className="bannerNotice myobByHand">
              <p>A timesheet only holds hours. Add these in MYOB's pay run yourself:</p>
              <ul>
                {byHandLines.map((line) => (
                  <li key={`${line.staffId}|${line.words}`}>
                    {nameOf(line.staffId)}: {line.words}, {line.cents !== null ? formatCents(line.cents) : hoursWords(line.hours ?? 0)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {missingCount === 0 && sharedNames.length > 0 && (
            <p className="bannerNotice">
              More than one person has the last name {namesWords(sharedNames)}. MYOB finds people by last name, so check their timesheets after importing.
            </p>
          )}
          {missingCount === 0 && (
            <details className="howBlock">
              <summary>How to import it into MYOB</summary>
              <ol>
                <li>In MYOB Business, click the settings menu and choose Import and export data.</li>
                <li>On the Import tab, choose Timesheets as the data type, then Browse and pick the file.</li>
                <li>At Match employees using, choose Company name or last name, then click Import.</li>
                <li>Check the hours on MYOB's Timesheets page before you pay anyone, above all the first time.</li>
              </ol>
              <p>
                MYOB adds timesheet hours on top of someone's standard pay hours, so set those to zero for people paid from timesheets. The file follows the layout on
                MYOB's help page in December 2026.
              </p>
            </details>
          )}
        </>
      )}

      {open && (
        <form className="myobForm" onSubmit={(event) => void save(event)} noValidate>
          <h4 className="myobHeading">Pay items</h4>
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
                onChange={(event) => setPayItems((current) => ({ ...current, [entry.key]: event.target.value }))}
              />
            </div>
          ))}
          <h4 className="myobHeading">People</h4>
          <p className="reportsQuiet">
            In MYOB, the employee number is under Payroll, Employees, then the person's Contact details. The names are Eebra's guess, so check them too.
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
            <button type="button" className="secondaryButton" onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

import { useEffect, useRef, useState, type FormEvent } from "react";
import { guessPeople, NOT_IN_XERO, type XeroLists, type XeroMatch } from "@eebra/core/xero-timesheets";
import { ApiRejection, fetchXero, saveXeroMatch, type XeroPeriodView } from "../../api-client";

// Which Xero person and pay item each of Eebra's is. Done once; new people and pay types turn up here later.

interface XeroMatchFormProps {
  storeId: string;
  lists: XeroLists;
  match: XeroMatch;
  updatedAt: string | null;
  view: XeroPeriodView;
  onSaved: (match: XeroMatch, updatedAt: string) => void;
  onClose: () => void;
}

const times = (multiplier: number | null) => (multiplier === null ? "" : ` (${multiplier} times)`);

export function XeroMatchForm({ storeId, lists, match, updatedAt, view, onSaved, onClose }: XeroMatchFormProps) {
  const nameOf = (staffId: string) => view.names[staffId] ?? "Someone";
  const staffIds = [...view.staffIds].sort((left, right) => nameOf(left).localeCompare(nameOf(right)));
  const inLists = (id: string | undefined) => id !== undefined && (id === NOT_IN_XERO || lists.people.some((person) => person.id === id));
  const [guesses] = useState(() => guessPeople(staffIds.map((staffId) => ({ staffId, fullName: nameOf(staffId) })), lists.people, match));
  // Only what was changed here, or guessed, so a save by someone else in between is kept
  const [people, setPeople] = useState<Record<string, string>>(guesses);
  const [payItems, setPayItems] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState({ match, updatedAt });
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  const personOf = (staffId: string) => people[staffId] ?? (inLists(saved.match.people[staffId]) ? saved.match.people[staffId]! : "");
  const itemOf = (key: string) => payItems[key] ?? (lists.payItems.some((item) => item.id === saved.match.payItems[key]) ? saved.match.payItems[key]! : "");
  const employees = [...lists.people].sort((left, right) => left.name.localeCompare(right.name));
  const items = [...lists.payItems].sort((left, right) => left.name.localeCompare(right.name));
  // Two employees with one name can only be told apart by their pay calendar
  const employeeWords = (person: XeroLists["people"][number]) =>
    employees.filter((other) => other.name === person.name).length > 1 ? `${person.name} (${lists.calendars.find((calendar) => calendar.id === person.calendarId)?.name ?? "no pay calendar"})` : person.name;

  async function save(event: FormEvent) {
    event.preventDefault();
    const next: XeroMatch = { payItems: { ...saved.match.payItems }, people: { ...saved.match.people } };
    const put = (into: Record<string, string>, from: Record<string, string>) => {
      for (const [key, id] of Object.entries(from)) {
        if (id) into[key] = id;
        else delete into[key];
      }
    };
    put(next.payItems, payItems);
    put(next.people, people);
    for (const [staffId, id] of Object.entries(next.people)) {
      if (id === NOT_IN_XERO) continue;
      const other = Object.keys(next.people).find((one) => one !== staffId && next.people[one] === id);
      if (other === undefined) continue;
      // Someone from another pay period, who isn't on this form, gives way to the choice made here
      if (!view.staffIds.includes(other)) delete next.people[other];
      else if (view.staffIds.includes(staffId)) {
        setProblem(`${nameOf(staffId)} and ${nameOf(other)} are matched to the same person in Xero, ${lists.people.find((person) => person.id === id)?.name ?? "someone"}. Pick one each.`);
        return;
      }
    }
    setSaving(true);
    setProblem("");
    try {
      const reply = await saveXeroMatch(storeId, next, saved.updatedAt);
      onSaved(reply.match, reply.matchUpdatedAt);
    } catch (caught) {
      setSaving(false);
      if (caught instanceof ApiRejection && caught.statusCode === 409) {
        try {
          const theirs = await fetchXero(storeId);
          if (theirs.available && theirs.match) {
            setSaved({ match: theirs.match, updatedAt: theirs.matchUpdatedAt ?? null });
            setProblem("Someone else saved a moment ago. What you picked is still here. Look it over, then press Save again.");
            return;
          }
        } catch {
          // Said below
        }
      }
      setProblem(caught instanceof Error ? caught.message : "Something went wrong.");
    }
  }

  return (
    <form className="xeroForm" onSubmit={(event) => void save(event)} noValidate>
      <h2 className="cardTitle" ref={heading} tabIndex={-1}>
        Match names
      </h2>
      <p className="xeroQuiet">Eebra remembers these. You only come back for someone new or a new kind of pay.</p>
      <h3 className="xeroFormHeading">People</h3>
      {staffIds.map((staffId) => (
        <div key={staffId} className="xeroRow">
          <label htmlFor={`xero-${staffId}`}>
            {nameOf(staffId)}
            {guesses[staffId] && people[staffId] === guesses[staffId] && <small>Same name in Xero. Check it is the same person</small>}
          </label>
          <select id={`xero-${staffId}`} className="textField" value={personOf(staffId)} onChange={(event) => setPeople((current) => ({ ...current, [staffId]: event.target.value }))}>
            <option value="">Pick a person in Xero</option>
            <option value={NOT_IN_XERO}>Not paid through Xero</option>
            {employees.map((person) => (
              <option key={person.id} value={person.id}>
                {employeeWords(person)}
              </option>
            ))}
          </select>
        </div>
      ))}
      <h3 className="xeroFormHeading">Kinds of pay</h3>
      <p className="xeroQuiet">Pick the Xero pay item that pays that much. The percent is of the base rate before casual loading.</p>
      {view.payTypes.map((entry) => {
        const item = lists.payItems.find((one) => one.id === itemOf(entry.key));
        const differs = item && item.multiplier !== null && entry.percent !== null && Math.abs(item.multiplier * 100 - entry.percent) > 0.01;
        return (
          <div key={entry.key} className="xeroRow">
            <label htmlFor={`xero-${entry.key}`}>
              {entry.payType}
              {entry.percent !== null && `, ${entry.percent}%`}
              <small>{Math.round(entry.hours * 100) / 100}h in this pay period</small>
              {differs && (
                <small className="xeroAmber">
                  {item.name} pays {item.multiplier} times the rate in Xero, not {entry.percent! / 100} times. That can be right if the rate in Xero already has a loading in it
                </small>
              )}
            </label>
            <select id={`xero-${entry.key}`} className="textField" value={itemOf(entry.key)} onChange={(event) => setPayItems((current) => ({ ...current, [entry.key]: event.target.value }))}>
              <option value="">Pick a pay item in Xero</option>
              {items.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                  {times(one.multiplier)}
                </option>
              ))}
            </select>
          </div>
        );
      })}
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
      <div className="storeFormActions">
        <button type="submit" className="primaryButton" disabled={saving}>
          {saving ? "Saving" : "Save"}
        </button>
        <button type="button" className="secondaryButton" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      </div>
    </form>
  );
}

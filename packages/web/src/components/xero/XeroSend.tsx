import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { XeroBlock } from "@eebra/core/xero-timesheets";
import { ApiRejection, checkXero, fetchXeroPeriod, sendToXero, type XeroPeriodView, type XeroPersonSend } from "../../api-client";
import { formatDay, stampLabel } from "../../dates";

// One pay period: who goes, what is in the way, the sending with its progress, and how it went for each person

interface XeroSendProps {
  storeId: string;
  calendarId: string;
  businessName: string;
  view: XeroPeriodView;
  onView: (view: XeroPeriodView) => void;
  sending: boolean;
  setSending: (sending: boolean) => void;
  onMatch: () => void;
  onReload: () => void;
  onReconnect: () => void;
}

const MONEY = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const hours = (value: number) => `${Math.round(value * 100) / 100}h`;
const count = (howMany: number, one: string, many: string) => `${howMany} ${howMany === 1 ? one : many}`;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function XeroSend({ storeId, calendarId, businessName, view, onView, sending, setSending, onMatch, onReload, onReconnect }: XeroSendProps) {
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [checking, setChecking] = useState(false);
  // Seconds left of a pause Xero asked for
  const [quietFor, setQuietFor] = useState(0);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      setSending(false);
    };
  }, [setSending]);

  const nameOf = (staffId: string) => view.names[staffId] ?? "Someone";
  const byName = (left: { staffId: string }, right: { staffId: string }) => nameOf(left.staffId).localeCompare(nameOf(right.staffId));
  const people = [...view.people].sort(byName);
  const having = (...states: XeroPersonSend["state"][]) => people.filter((person) => states.includes(person.state));
  const sent = having("sent").length;
  const failed = having("failed").length;
  const unsure = having("unsure").length;
  // Someone taken out of the matching since has nothing left to try
  const again = having("failed", "unsure").filter((person) => !person.nothingToSend).length;
  const waiting = having("waiting", "sending").length;
  const ready = view.blocks.length === 0;
  const started = sent + failed + unsure > 0;
  const date = view.period.from;

  // Asks for the next few people until nobody is left. Closing the page only pauses it: what went is saved for each person.
  async function send(tryAgain: boolean) {
    setSending(true);
    setProblem("");
    setNotice("");
    const tryAgainBefore = tryAgain ? view.serverTime : null;
    let last = view;
    let still = 0;
    try {
      while (!gone.current) {
        const reply = await sendToXero(storeId, calendarId, date, view.seen, tryAgainBefore);
        if (gone.current) return;
        onView(reply);
        if (reply.trouble === "busy") {
          if (reply.busyDay || reply.busySeconds > 600) {
            setProblem(`Xero has taken all the requests it allows for ${businessName} today. Everyone who went is saved. Come back tomorrow and press Send to Xero for the rest.`);
            break;
          }
          for (let left = reply.busySeconds; left > 0 && !gone.current; left -= 1) {
            setQuietFor(left);
            await pause(1000);
          }
          setQuietFor(0);
          continue;
        }
        if (reply.trouble === "access") {
          onReconnect();
          return;
        }
        if (reply.troubleWords) {
          setProblem(reply.troubleWords);
          break;
        }
        if (reply.waiting === 0 && !reply.someoneElse) break;
        // Someone else is sending too, or nothing is moving
        still = reply.waiting >= last.waiting && reply !== last ? still + 1 : 0;
        last = reply;
        if (still >= 6) {
          setProblem("Sending stopped before everyone was done. Everyone who went is saved. Press the button to carry on.");
          break;
        }
        if (reply.someoneElse) await pause(2500);
      }
    } catch (caught) {
      if (gone.current) return;
      if (caught instanceof ApiRejection && caught.xero === "reconnect") {
        onReconnect();
        return;
      }
      setProblem(caught instanceof Error ? caught.message : "Something went wrong.");
      // What happened to each person, read back from Eebra: the last answer may have been lost
      if (caught instanceof ApiRejection) {
        await fetchXeroPeriod(storeId, calendarId, date)
          .then((fresh) => {
            if (!gone.current) onView(fresh);
          })
          .catch(() => undefined);
      }
    } finally {
      if (!gone.current) {
        setSending(false);
        setQuietFor(0);
      }
    }
  }

  async function check() {
    setChecking(true);
    setProblem("");
    setNotice("");
    try {
      const reply = await checkXero(storeId, calendarId, date);
      if (gone.current) return;
      onView(reply);
      const differs = reply.people.filter((person) => person.state === "sent" && person.xeroHours !== null && person.xeroHours !== person.sentHours).length;
      const missing = reply.people.filter((person) => person.state === "failed").length;
      setNotice(differs + missing === 0 ? "Xero has the same hours for everyone who was sent." : "Some hours in Xero are different. They are marked below.");
    } catch (caught) {
      if (!gone.current && caught instanceof ApiRejection && caught.xero === "reconnect") onReconnect();
      else if (!gone.current) setProblem(caught instanceof Error ? caught.message : "Something went wrong.");
    }
    if (!gone.current) setChecking(false);
  }

  const total = people.reduce((sum, person) => sum + person.hours, 0);
  const summary = !started
    ? `${count(people.length, "person", "people")}, ${hours(total)} to send`
    : [`${sent} of ${people.length} sent`, failed > 0 ? `${failed} failed` : "", unsure > 0 ? `${unsure} not sure` : "", waiting > 0 && !sending ? `${waiting} still to go` : ""].filter(Boolean).join(", ");
  const nobody = view.blocks.some((block) => block.kind === "nothing") && people.length === 0;

  return (
    <>
      {!ready && !nobody && (
        <section className="readCard">
          <h2 className="cardTitle">Before you can send</h2>
          <ul className="xeroBlocks">
            {view.blocks.map((block) => (
              <li key={block.kind + ("weekStart" in block ? block.weekStart : "")}>
                <BlockLine block={block} storeId={storeId} nameOf={nameOf} />
              </li>
            ))}
          </ul>
          {view.blocks.some((block) => block.kind === "people" || block.kind === "payTypes") && (
            <button type="button" className="primaryButton" onClick={onMatch}>
              Match names
            </button>
          )}
        </section>
      )}
      {nobody && <p>Nobody has approved hours to send for these days.</p>}

      {people.length > 0 && (
        <section className="readCard xeroCard" aria-busy={sending}>
          <div className="xeroHead">
            <div>
              <h2 className="cardTitle" role="status">
                {summary}
              </h2>
              {ready && waiting > 0 && !sending && <p className="xeroQuiet">They go in as drafts. Nobody is paid until you approve them in Xero.</p>}
              {sending && <p className="xeroQuiet">{quietFor > 0 ? `Xero asked Eebra to slow down. Carrying on in ${quietFor} seconds` : "Sending. You can leave this page and come back to carry on"}</p>}
              {sent > 0 && !sending && waiting + failed + unsure === 0 && <p className="xeroQuiet">Next: in Xero, open Payroll, then Timesheets. Check them and approve them.</p>}
            </div>
            <div className="storeFormActions">
              {ready && (waiting > 0 || sending) && (
                <button type="button" className="primaryButton" disabled={sending || checking} onClick={() => void send(false)}>
                  {sending ? "Sending" : started ? `Send the other ${waiting}` : "Send to Xero"}
                </button>
              )}
              {ready && !sending && waiting === 0 && again > 0 && (
                <button type="button" className="primaryButton" disabled={checking} onClick={() => void send(true)}>
                  Try {again} again
                </button>
              )}
              {!sending && sent + unsure > 0 && (
                <button type="button" className="secondaryButton" disabled={checking} onClick={() => void check()}>
                  {checking ? "Checking" : "Check against Xero"}
                </button>
              )}
              {ready && !sending && (
                <button type="button" className="secondaryButton" disabled={checking} onClick={onMatch}>
                  Match names
                </button>
              )}
            </div>
          </div>
          {started && <progress className="xeroProgress" max={people.length} value={sent} aria-label={`${sent} of ${people.length} sent`} />}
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
          {unsure > 0 && !sending && <p className="bannerNotice">Not sure means the connection dropped before Xero answered. Trying again looks in Xero first, so nobody is sent twice.</p>}
          <ul className="xeroPeople">
            {people.map((person) => (
              <PersonLine key={person.staffId} person={person} name={nameOf(person.staffId)} />
            ))}
          </ul>
        </section>
      )}
      {people.length === 0 && problem && (
        <p className="bannerProblem" role="alert">
          {problem}{" "}
          <button type="button" className="linkButton" onClick={onReload}>
            Try again
          </button>
        </p>
      )}
      <NotSent view={view} nameOf={nameOf} />
    </>
  );
}

const STATE_WORDS: Record<XeroPersonSend["state"], string> = { waiting: "Not sent yet", sending: "Sending", sent: "Sent", failed: "Not sent", unsure: "Not sure" };

function PersonLine({ person, name }: { person: XeroPersonSend; name: string }) {
  const { state } = person;
  const notes = [
    person.reason,
    state === "sent" && person.xeroHours !== null && person.xeroHours !== person.sentHours ? `Xero has ${hours(person.xeroHours)}, Eebra sent ${hours(person.sentHours!)}` : null,
    person.sentToOther ? `Sent to ${person.sentToOther} in Xero, but matched to someone else now. Delete ${person.sentToOther}'s timesheet in Xero, press Check against Xero, then send again` : null,
    state === "unsure" && person.nothingToSend ? "There is nothing to send for them now. Press Check against Xero to see if the earlier one arrived" : null,
    person.changedSince ? `Hours changed in Eebra after sending: ${hours(person.sentHours!)} was sent, now it is ${hours(person.hours)}${person.hours === person.sentHours ? " on other days or kinds of pay" : ""}. Change it in Xero too` : null,
  ].filter((note): note is string => !!note);
  return (
    <li>
      <div className="xeroPersonWords">
        <span className="xeroName">{name}</span>
        <small className={`xeroState xeroState-${state}`}>
          {STATE_WORDS[state]}
          {state === "sent" && person.at && ` ${stampLabel(person.at)}`}
        </small>
        {notes.map((note) => (
          <small key={note} className={state === "failed" ? "xeroRed" : "xeroAmber"}>
            {note}
          </small>
        ))}
      </div>
      <span className="xeroHours">{hours(state === "sent" ? person.sentHours! : person.hours)}</span>
    </li>
  );
}

function BlockLine({ block, storeId, nameOf }: { block: XeroBlock; storeId: string; nameOf: (staffId: string) => string }) {
  const inbox = `/inbox?store=${encodeURIComponent(storeId)}`;
  if (block.kind === "noState") return <>Set this store's state. <Link to="/stores">Open Stores</Link></>;
  if (block.kind === "notFinished") return <>The week of {formatDay(block.weekStart, { day: "numeric", month: "short" })} isn't over yet, or someone is still clocked in.</>;
  if (block.kind === "waiting") return <>{count(block.count, "clock time waits", "clock times wait")} for a decision. <Link to={inbox}>Open the inbox</Link></>;
  if (block.kind === "undecided") return <>{count(block.count, "early start or late finish needs", "early starts or late finishes need")} a yes or no. <Link to={inbox}>Open the inbox</Link></>;
  if (block.kind === "nothing") return <>There are no hours Eebra can send in this pay period.</>;
  if (block.kind === "payTypes") return <>Tell Eebra which Xero pay item to use for {count(block.payKeys.length, "kind of pay", "kinds of pay")}.</>;
  const names = block.staffIds.map(nameOf);
  return <>Tell Eebra who {names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} others are` : `${names.join(" and ")} ${names.length === 1 ? "is" : "are"}`} in Xero.</>;
}

// Everything a timesheet can't carry or was left out on purpose, so nothing goes missing quietly
function NotSent({ view, nameOf }: { view: XeroPeriodView; nameOf: (staffId: string) => string }) {
  const byHand = new Map<string, { staffId: string; words: string; cents: number | null; hours: number | null }>();
  for (const item of view.byHand) {
    const key = `${item.staffId}|${item.words}`;
    const line = byHand.get(key) ?? { staffId: item.staffId, words: item.words, cents: null, hours: null };
    if (item.amountCents !== null) line.cents = (line.cents ?? 0) + item.amountCents;
    if (item.hours !== null) line.hours = (line.hours ?? 0) + item.hours;
    byHand.set(key, line);
  }
  const names = (staffIds: string[]) => staffIds.map(nameOf).sort((left, right) => left.localeCompare(right)).join(", ");
  const lines = [...byHand.values()].sort((left, right) => nameOf(left.staffId).localeCompare(nameOf(right.staffId)));
  if (lines.length + view.notCosted.length + view.notInXero.length + view.otherCalendar.length + view.emptyWeeks.length === 0) return null;
  return (
    <section className="readCard xeroNotSent">
      <h2 className="cardTitle">Not sent by Eebra</h2>
      {lines.length > 0 && (
        <>
          <p>Add these to the pay run in Xero yourself. A timesheet only holds hours worked:</p>
          <ul>
            {lines.map((line) => (
              <li key={`${line.staffId}|${line.words}`}>
                {nameOf(line.staffId)}: {line.words}, {line.cents !== null ? MONEY.format(line.cents / 100) : hours(line.hours ?? 0)}
              </li>
            ))}
          </ul>
        </>
      )}
      {view.notCosted.length > 0 && (
        <>
          <p>Eebra can't work out their pay. Skip anyone on a salary, and type the others' hours into Xero:</p>
          <ul>
            {view.notCosted.map((person) => (
              <li key={person.staffId}>
                {nameOf(person.staffId)}: {hours(person.hours)} worked{person.reason && ` (${person.reason})`}
              </li>
            ))}
          </ul>
        </>
      )}
      {view.otherCalendar.length > 0 && <p>On another pay calendar in Xero, or none: {names(view.otherCalendar)}.</p>}
      {view.notInXero.length > 0 && <p>Marked as not paid through Xero: {names(view.notInXero)}.</p>}
      {view.emptyWeeks.length > 0 && <p>No clock times at all in the week of {view.emptyWeeks.map((week) => formatDay(week, { day: "numeric", month: "short" })).join(", ")}. Roster hours are never sent.</p>}
    </section>
  );
}

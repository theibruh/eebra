import { useRef, useState } from "react";
import { breakLines } from "@eebra/core/shift-breaks";
import { formatClockTime, formatDuration, measureShift } from "@eebra/core/shift-math";
import { answerOffer, fetchWhoCouldTake, keepMyShift, offerMyShift, type MyOfferView, type MyOwnOffer } from "../api-client";
import { dayLabel } from "../dates";

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function timesOf(shift: MyOfferView["shift"]): string {
  const span = measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes);
  return `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}${span.crossesMidnight ? " next day" : ""} · ${formatDuration(span.paidMinutes).replace(" ", "\u00a0")}`;
}

const STATE_WORDS: Record<Exclude<MyOfferView["state"], "open">, string> = {
  yours: "Your manager gave you this shift. If it isn't in your shifts yet, it will be once that week is published.",
  gone: "Someone else got this shift.",
  closed: "This shift isn't open any more.",
};

// Shifts someone else can't work, or a manager left open, that this person could take. A manager decides who gets each one.
export function MyShiftOffers({ offers, manyStores, onChanged }: { offers: MyOfferView[]; manyStores: boolean; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const sending = useRef(false);
  // What went wrong stays up even when that shift was the only one and is gone now
  if (offers.length === 0 && problem === "") return null;

  async function send(offer: MyOfferView, answer: "ask" | "takeBack" | "no") {
    if (sending.current) return;
    sending.current = true;
    setBusy(`${offer.storeId}|${offer.date}|${offer.offerId}`);
    setProblem("");
    try {
      await answerOffer(offer, answer);
    } catch (caught) {
      setProblem(describeFailure(caught));
    }
    // After a refusal too: the shift may have gone meanwhile
    await onChanged();
    sending.current = false;
    setBusy(null);
  }

  return (
    <section className="readCard myChanges">
      <h2 className="cardTitle">Shifts you can ask for</h2>
      <p className="myChangeQuiet">Asking doesn't make it yours yet. A manager picks who gets it.</p>
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
      <ul className="myChangeList">
        {offers.map((offer) => {
          const key = `${offer.storeId}|${offer.date}|${offer.offerId}`;
          return (
            <li key={key} className="myChange">
              <p className="myChangeDay">
                {dayLabel(offer.date)}
                {manyStores ? ` · ${offer.storeName}` : ""}
              </p>
              <p className="myChangeNow">{timesOf(offer.shift)}</p>
              {offer.shift.area && <p className="myShiftArea">{offer.shift.area.name}</p>}
              {breakLines(offer.shift).map((line, index) => (
                <p key={index} className="myShiftBreak">
                  {line}
                </p>
              ))}
              {offer.shift.staffNote && <p className="myShiftNote">{offer.shift.staffNote}</p>}
              {offer.fromName && <p className="myChangeQuiet">{offer.toMe ? `${offer.fromName} asks if you can work this for them` : `${offer.fromName} offered this to everyone who could work it`}</p>}
              {offer.state !== "open" && <p className={offer.state === "yours" ? "myChangeAgreed" : "myChangeQuiet"}>{STATE_WORDS[offer.state]}</p>}
              {offer.state === "open" && !offer.asked && (
                <div className="myOfferButtons">
                  <button type="button" className="primaryButton" disabled={busy !== null} onClick={() => void send(offer, "ask")}>
                    {busy === key ? "Sending" : offer.toMe ? "Yes, I can work it" : "Ask for this shift"}
                  </button>
                  {offer.toMe && (
                    <button type="button" className="secondaryButton" disabled={busy !== null} onClick={() => void send(offer, "no")}>
                      No, I can't
                    </button>
                  )}
                </div>
              )}
              {offer.state === "open" && offer.asked && (
                <>
                  <p className="myChangeAgreed">{offer.toMe ? "You said yes. It isn't your shift until a manager approves it." : "You asked for this. It isn't your shift until a manager approves it."}</p>
                  {offer.block && <p className="myChangeQuiet">{offer.block}, so it can't be given to you now.</p>}
                  <button type="button" className="linkButton myToggle" disabled={busy !== null} onClick={() => void send(offer, "takeBack")}>
                    {busy === key ? "Saving" : "I don't want it any more"}
                  </button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// How an offer is going, then what to do next. Eebra messages nobody, and only a manager can move the shift.
function offerWords(offer: MyOwnOffer): [standing: string, next: string] {
  if (offer.changed) return ["This shift can't be given away now.", "It's still yours, so call your store and talk to your manager."];
  if (offer.saidNo) return [`${offer.toName} said no.`, "It's still your shift. To offer it to someone else, press Keep my shift first. Or call your store and talk to your manager."];
  if (offer.askedCount > 0) {
    if (offer.toName) return [`${offer.toName} said yes.`, "Now call your store, tell your manager they agreed, and ask for it to be approved. It's up to your manager, and it's still your shift until then."];
    return [
      offer.askedCount === 1 ? "1 person wants this shift." : `${offer.askedCount} people want this shift.`,
      "Now call your store and ask your manager to choose who gets it. It's up to them, and it's still your shift until they do.",
    ];
  }
  return [
    `You offered this to ${offer.toName ?? "everyone who could work it"}.`,
    "Eebra doesn't message them, so talk to them yourself too. If the shift is soon, call your store. It's still your shift until your manager gives it to someone.",
  ];
}

// Under one of the person's own shifts still to come: offer it to others, or see how an offer is going
export function OfferOwnShift({ storeId, date, offer, onChanged }: { storeId: string; date: string; offer: MyOwnOffer | undefined; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [people, setPeople] = useState<{ staffId: string; fullName: string }[] | null>(null);
  const [who, setWho] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const sending = useRef(false);
  const fieldId = `offer-${storeId}-${date}`;

  async function run(work: () => Promise<unknown>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem("");
    try {
      await work();
      setOpen(false);
    } catch (caught) {
      setProblem(describeFailure(caught));
    }
    await onChanged();
    sending.current = false;
    setBusy(false);
  }

  async function show() {
    setOpen(true);
    setWho("");
    setProblem("");
    setPeople(null);
    try {
      setPeople(await fetchWhoCouldTake(storeId, date));
    } catch (caught) {
      setProblem(describeFailure(caught));
      setOpen(false);
    }
  }

  const waiting = offer?.status === "open";
  const [standing, next] = waiting ? offerWords(offer) : ["", ""];
  return (
    <div className="myOffer">
      {waiting && (
        <>
          <p className="myOfferWords">
            <strong>{standing}</strong> {next}
          </p>
          <button type="button" className="linkButton myOfferLink" disabled={busy} onClick={() => void run(() => keepMyShift(storeId, date))}>
            {busy ? "Saving" : "Keep my shift"}
          </button>
        </>
      )}
      {!waiting && offer?.status === "closed" && <p className="myOfferWords">Your manager said no to giving this shift away.</p>}
      {!waiting && !open && (
        <button type="button" className="linkButton myOfferLink" onClick={() => void show()}>
          Can't work it? Offer it
        </button>
      )}
      {!waiting && open && (
        <form
          className="myOfferForm"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => offerMyShift(storeId, date, who === "" ? null : who));
          }}
        >
          <p>
            <strong>Sick?</strong> Call your store now. Don't wait for someone to take it.
          </p>
          {people === null && <p>Checking who could work it</p>}
          {people !== null && people.length === 0 && <p>Nobody else can take this shift right now. They may be working, away, or not set up to sign in. It's still your shift, so call your store and talk to your manager.</p>}
          {people !== null && people.length > 0 && (
            <>
              <label className="fieldLabel" htmlFor={fieldId}>
                Who to offer it to
              </label>
              <select id={fieldId} className="textField pickerSelect" value={who} disabled={busy} onChange={(event) => setWho(event.target.value)}>
                <option value="">{people.length === 1 ? "Anyone who could work it (1 person)" : `Everyone who could work it (${people.length} people)`}</option>
                {people.map((person) => (
                  <option key={person.staffId} value={person.staffId}>
                    Only {person.fullName}
                  </option>
                ))}
              </select>
              <p>They'll see it on My shifts, but Eebra doesn't message them, so talk to them yourself too. If the shift is soon, call your store. It stays your shift until your manager gives it to someone.</p>
            </>
          )}
          <div className="myOfferButtons">
            {people !== null && people.length > 0 && (
              <button type="submit" className="primaryButton" disabled={busy}>
                {busy ? "Sending" : "Offer this shift"}
              </button>
            )}
            <button type="button" className="secondaryButton" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

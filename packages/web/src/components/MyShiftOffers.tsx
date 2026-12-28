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
              {offer.fromName && <p className="myChangeQuiet">{offer.toMe ? `${offer.fromName} asks if you can work this for them` : `${offer.fromName} can't work it`}</p>}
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
                  <p className="myChangeAgreed">{offer.toMe ? "You said yes. Waiting for a manager." : "You asked for this. Waiting for a manager."}</p>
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
  let standing = "";
  if (waiting && offer.changed) standing = "This shift can't be given away now, so talk to your manager. It's still yours.";
  else if (waiting) {
    const asked = offer.askedCount === 0 ? "" : offer.askedCount === 1 ? " 1 person wants it." : ` ${offer.askedCount} people want it.`;
    standing = offer.saidNo
      ? `${offer.toName} said no.`
      : `You offered this to ${offer.toName ?? "everyone who could work it"}.${asked}`;
  }
  return (
    <div className="myOffer">
      {waiting && (
        <>
          <p className="myOfferWords">{standing}
            {!offer.changed && " It's still your shift until a manager gives it to someone."}</p>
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
          {people === null && <p>Checking who could work it</p>}
          {people !== null && people.length === 0 && <p>Nobody with a sign in is free to work it. Talk to your manager.</p>}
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
              <p>It stays your shift until a manager gives it to someone. Eebra doesn't message them, they see it on My shifts, so let them know.</p>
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

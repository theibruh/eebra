import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { timeWords } from "@eebra/core/clock-inbox";
import { answerClockQuestion, ApiRejection, type InboxNote } from "../api-client";
import { dayLabel } from "../dates";

// A morning with no internet asks about everyone's times, and a store that hasn't made its roster yet gets the same question for everyone who clocks in. From three clock ins
// on the same day, one card can approve them together. Each answer is still saved on its own, with its own record.
const TOGETHER_FROM = 3;

export interface UnrosteredGroup {
  key: string;
  kind: "unrostered" | "tabletTime";
  storeId: string;
  storeName: string;
  date: string;
  notes: InboxNote[];
}

// waiting is the questions this person can answer themselves
export function unrosteredGroups(waiting: readonly InboxNote[]): UnrosteredGroup[] {
  const groups = new Map<string, UnrosteredGroup>();
  for (const note of waiting) {
    if ((note.kind !== "unrostered" && note.kind !== "tabletTime") || !note.time) continue;
    const key = `${note.kind}|${note.storeId}|${note.time.date}`;
    const group = groups.get(key) ?? { key, kind: note.kind, storeId: note.storeId, storeName: note.storeName, date: note.time.date, notes: [] };
    group.notes.push(note);
    groups.set(key, group);
  }
  return [...groups.values()].filter((group) => group.notes.length >= TOGETHER_FROM);
}

interface InboxApproveAllProps {
  group: UnrosteredGroup;
  showStore: boolean;
  // A single question is open below: finish that first, so nothing typed is lost
  held: boolean;
  onBusy: (busy: boolean) => void;
  // The answered notes, and what to tell them if some weren't saved
  onDone: (answeredIds: string[], problem: string) => void;
}

export function InboxApproveAll({ group, showStore, held, onBusy, onDone }: InboxApproveAllProps) {
  const [asking, setAsking] = useState(false);
  // How many are saved so far, or null when not saving
  const [saved, setSaved] = useState<number | null>(null);
  const running = useRef(false);
  // With the times beside each name, so someone who clocked in twice, or stayed far too long, stands out
  const names = group.notes
    .map((note) => note.timesWords ? `${note.fullName} ${note.timesWords}` : `${note.fullName}${note.inAt ? ` ${timeWords(note.timeZone, note.inAt)}${note.outAt ? ` to ${timeWords(note.timeZone, note.outAt)}` : ""}` : ""}`)
    .sort((left, right) => left.localeCompare(right));
  const total = group.notes.length;
  const fromTablet = group.kind === "tabletTime";
  const done = fromTablet ? "Confirmed" : "Approved";

  async function approveAll() {
    // A second tap before the button greys out must not start a second run
    if (running.current) return;
    running.current = true;
    onBusy(true);
    setSaved(0);
    const answered: string[] = [];
    let problem = "";
    let skipped = 0;
    // One at a time, so a big store never floods the API
    for (const note of group.notes) {
      try {
        await answerClockQuestion({ storeId: note.storeId, ...note.time! }, { kind: group.kind, choice: "approve", ...(note.seenAt ? { seenAt: note.seenAt } : {}) });
        answered.push(note.noteId);
        setSaved(answered.length);
      } catch (caught) {
        // Another manager answered this one, or its times changed: leave it for the reload and carry on
        if (caught instanceof ApiRejection && (caught.statusCode === 409 || caught.statusCode === 404)) {
          skipped += 1;
          continue;
        }
        problem = `${done} ${answered.length} of ${total}, then stopped. ${caught instanceof Error ? caught.message : "Something went wrong."}`;
        break;
      }
    }
    if (!problem && skipped > 0) {
      problem = `${done} ${answered.length} of ${total}. ${skipped === 1 ? "One was" : `${skipped} were`} answered or changed by someone else meanwhile. Anything still waiting is listed below.`;
    }
    running.current = false;
    onBusy(false);
    setSaved(null);
    setAsking(false);
    onDone(answered, problem);
  }

  return (
    <section className="requestCard inboxNoteWaiting inboxTogether" aria-label="Approve together">
      <span className="requestTitle">
        {fromTablet ? `${total} people's times were kept by the tablet` : `${total} clock ins with no rostered shift`}
      </span>
      <span className="requestWho">
        {dayLabel(group.date)}
        {showStore ? ` · ${group.storeName}` : ""}
      </span>
      {asking ? (
        <>
          <p className="inboxQuestion">{fromTablet ? `Are all ${total} right?` : `Approve all ${total}?`}</p>
          <p className="requestNote">{names.join(fromTablet ? "; " : ", ")}</p>
          <p className="fieldHint">Each one is saved with your name. You can change any of them later on the Clock times page.</p>
          <div className="requestActions">
            <button type="button" className="primaryButton" disabled={saved !== null || held} onClick={() => void approveAll()}>
              {saved === null ? (fromTablet ? "Yes, all right" : "Yes, approve all") : `${fromTablet ? "Confirming" : "Approving"} ${Math.min(saved + 1, total)} of ${total}`}
            </button>
            <button type="button" className="secondaryButton" disabled={saved !== null} onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="fieldHint">
            {fromTablet
              ? "The tablet had no connection that day. Check them together here, or one at a time below. "
              : "Answer them together here, or one at a time below. People who are on the roster that day clock in without this question. "}
            <Link to={`/${fromTablet ? "times" : "roster"}?store=${encodeURIComponent(group.storeId)}&week=${group.date}`}>{fromTablet ? "Open clock times" : "Open roster"}</Link>
          </p>
          <div className="requestActions">
            <button type="button" className="secondaryButton" disabled={held} onClick={() => setAsking(true)}>
              {fromTablet ? `Check all ${total}` : `Approve all ${total}`}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

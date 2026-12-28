import { sameArea } from "@eebra/core/job-areas";
import { breaksInWords } from "@eebra/core/shift-breaks";
import { useRef, useState } from "react";
import { formatClockTime } from "@eebra/core/shift-math";
import {
  isAreaMove,
  isNoteOnly,
  canLockWeek,
  changesNeedingNotice,
  publishHistorySummary,
  weekLastDay,
  publishedChanges,
  type ChangeNoticeRule,
  type NoticeNeeded,
  type PublishedChange,
} from "@eebra/core/roster-lifecycle";
import type { PublishedShift } from "@eebra/core/types";
import {
  ApiRejection,
  fetchPublishHistory,
  fetchRosterWeek,
  lockRosterWeek,
  publishRosterWeek,
  unlockRosterWeek,
  type PublishHistoryEntryView,
  type RosterShiftView,
  type RosterWeekStatusView,
  type RosterWeekView,
} from "../api-client";
import { stampLabel } from "../dates";
import "./roster-status-bar.css";

interface RosterStatusBarProps {
  storeId: string;
  weekStart: string;
  // YYYY-MM-DD on this device, for the 7 days' notice check
  today: string;
  lifecycle: RosterWeekStatusView;
  // Every shift in the week as the page holds it, the same set the server publishes
  shifts: RosterShiftView[];
  staffNames: Map<string, string>;
  // Shifts still to come on a day their person has approved time off
  onLeave: { staffId: string; date: string }[];
  // The award's notice rule for a person, from the store's award and their employment type
  noticeRuleFor: (staffId: string) => ChangeNoticeRule | null;
  // "full time", "part time" or "casual", or null when not set, so the notice box can say why someone is listed
  typeLabelFor: (staffId: string) => string | null;
  // Owners, and managers with admin access
  canUnlock: boolean;
  onLifecycle: (next: RosterWeekStatusView) => void;
  // The week was loaded again before publishing, so the grid shows exactly what goes out
  onReloaded: (week: RosterWeekView) => void;
}

// Shown in full up to this many, then "and N more"
const CHANGES_SHOWN = 8;

// What the confirm box was opened with: the week as just loaded, so publish sends its updatedAt
interface PublishCheck {
  seen: string | null;
  firstPublish: boolean;
  shiftCount: number;
  changes: PublishedChange[];
  needsNotice: NoticeNeeded[];
  // People changed less than 7 days ahead whose award sets no notice, named so nobody wonders why they're missing
  noNoticeNeeded: string[];
}

// What each award rule asks, in plain words, shown above the changes it covers
const NOTICE_WORDS: Record<ChangeNoticeRule, string> = {
  retailPartTime:
    "Part timers need 7 days' written notice of a change to their shifts, or 48 hours in an emergency. Their guaranteed hours can only change if they agree in writing.",
  retailOther:
    "Needs 7 days' written notice, or 14 days if they disagree with a permanent change. With less notice, only if they agree before starting work because of an unexpected need.",
  fastFoodPartTime:
    "A part timer's agreed shifts can only change if they agree in writing. Without that, extra hours cost overtime.",
  sevenDaysOrAgreement: "Needs 7 days' notice, unless they agree to the change.",
  noAward: "This store has no award set, so Eebra can't check the notice rules. Most awards need 7 days' notice.",
};

const NOTICE_ORDER: ChangeNoticeRule[] = ["retailPartTime", "retailOther", "fastFoodPartTime", "sevenDaysOrAgreement", "noAward"];

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function formatShortDay(calendarDate: string): string {
  return new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(`${calendarDate}T00:00:00Z`),
  );
}

function times(shift: PublishedShift): string {
  return `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}`;
}

// The note is named too when it changed along with the shift
function describeChange(change: PublishedChange, staffNames: Map<string, string>): string {
  const { before, after } = change;
  const areaMoved = after && !sameArea(before ?? {}, after) && !(before && isAreaMove(before, after));
  const words = `${describeShiftChange(change, staffNames)}${areaMoved ? `, ${after.area?.name ?? "no area"}` : ""}`;
  if (!after || (before && isNoteOnly(before, after)) || (before?.staffNote ?? null) === (after.staffNote ?? null)) return words;
  return `${words}, ${after.staffNote ? `note "${after.staffNote}"` : "note taken off"}`;
}

function describeShiftChange(change: PublishedChange, staffNames: Map<string, string>): string {
  const name = staffNames.get(change.staffId) ?? "Removed staff member";
  const day = formatShortDay(change.date);
  if (change.kind === "added") return `${name}: new shift ${day}, ${times(change.after!)}`;
  if (change.kind === "removed") return `${name}: shift removed ${day} (was ${times(change.before!)})`;
  const before = change.before!;
  const after = change.after!;
  const sameTimes = times(before) === times(after);
  if (sameTimes && before.unpaidBreakMinutes !== after.unpaidBreakMinutes) {
    return `${name}: ${day} break now ${after.unpaidBreakMinutes} minutes (was ${before.unpaidBreakMinutes})`;
  }
  if (isAreaMove(before, after)) return `${name}: ${day} now ${after.area ? `in ${after.area.name}` : "in no area"} (was ${before.area?.name ?? "no area"})`;
  if (isNoteOnly(before, after)) return `${name}: ${day} ${after.staffNote ? `note now "${after.staffNote}"` : "note taken off"}`;
  if (sameTimes && before.templateName === after.templateName) return `${name}: ${day} breaks now ${breaksInWords(after)} (was ${breaksInWords(before)})`;
  if (sameTimes) return `${name}: ${day} now ${after.templateName} (was ${before.templateName})`;
  return `${name}: ${day} now ${times(after)} (was ${times(before)})`;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
}

function ChangeList({
  changes,
  staffNames,
  limit = CHANGES_SHOWN,
  agreements = {},
}: {
  changes: PublishedChange[];
  staffNames: Map<string, string>;
  limit?: number;
  // "date|staffId" to when that person agreed to the change, from the publish history
  agreements?: Record<string, string>;
}) {
  const hidden = changes.length - limit;
  return (
    <ul className="rosterStatusChanges">
      {changes.slice(0, limit).map((change) => {
        const agreedAt = agreements[`${change.date}|${change.staffId}`];
        return (
          <li key={`${change.date}|${change.staffId}`}>
            {describeChange(change, staffNames)}
            {agreedAt && (
              <span className="rosterHistoryAgreed">
                {" "}
                Agreed by {staffNames.get(change.staffId) ?? "them"} on {stampLabel(agreedAt)}
              </span>
            )}
          </li>
        );
      })}
      {hidden > 0 && <li>and {hidden} more</li>}
    </ul>
  );
}

interface HistoryState {
  // Null while the first page loads
  entries: PublishHistoryEntryView[] | null;
  nextBefore: string | null;
  loadingOlder: boolean;
  problem: string;
}

// Every past publish of the week, newest first, each one opening to its changes
function PublishHistory({
  history,
  staffNames,
  onShowOlder,
  onClose,
}: {
  history: HistoryState;
  staffNames: Map<string, string>;
  onShowOlder: () => void;
  onClose: () => void;
}) {
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const { entries } = history;
  const oldest = entries && entries.length > 0 ? entries[entries.length - 1]! : null;

  function toggle(at: string) {
    setOpened((current) => {
      const next = new Set(current);
      if (next.has(at)) next.delete(at);
      else next.add(at);
      return next;
    });
  }

  return (
    <div className="rosterStatusConfirm">
      <p className="rosterStatusNoticeTitle">Publish history</p>

      {entries === null && !history.problem && <p>Loading the history</p>}

      {entries !== null && entries.length === 0 && (
        <p className="rosterStatusQuiet">This week was published before Eebra kept a history of publishes.</p>
      )}

      {entries !== null && entries.length > 0 && (
        <ul className="rosterHistoryList">
          {entries.map((entry) => {
            const heading = `${stampLabel(entry.at)} by ${entry.byEmail}: ${publishHistorySummary(entry)}`;
            if (entry.changes.length === 0) {
              return (
                <li key={entry.at}>
                  <p className="rosterHistoryHeading">{heading}</p>
                </li>
              );
            }
            const isOpen = opened.has(entry.at);
            // Today's name first, then the name kept when it was published, for people since removed
            const names = new Map([...Object.entries(entry.names), ...staffNames]);
            const notKept = entry.changeCount - entry.changes.length;
            return (
              <li key={entry.at}>
                <button
                  type="button"
                  className="rosterHistoryToggle"
                  aria-expanded={isOpen}
                  onClick={() => toggle(entry.at)}
                >
                  <span>{heading}</span>
                  <span className="rosterHistoryChevron" aria-hidden="true">
                    {isOpen ? "▲" : "▼"}
                  </span>
                </button>
                {isOpen && (
                  <>
                    <ChangeList changes={entry.changes} staffNames={names} limit={entry.changes.length} agreements={entry.agreements ?? {}} />
                    {notKept > 0 && (
                      <p className="rosterStatusQuiet">
                        {plural(notKept, "more change wasn't", "more changes weren't")} kept, only the first{" "}
                        {entry.changes.length} are.
                      </p>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {oldest && !history.nextBefore && !oldest.firstPublish && (
        <p className="rosterStatusQuiet">
          Publishes before {stampLabel(oldest.at)} weren't recorded. They happened before Eebra kept a history.
        </p>
      )}

      {history.problem && (
        <p className="bannerProblem" role="alert">
          {history.problem}
        </p>
      )}

      <div className="rosterStatusButtons">
        {history.nextBefore && (
          <button type="button" className="secondaryButton" disabled={history.loadingOlder} onClick={onShowOlder}>
            {history.loadingOlder ? "Loading" : "Show older"}
          </button>
        )}
        <button type="button" className="secondaryButton" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

// The week's status above the roster grid, with Publish, Publish changes, Lock and Unlock
export function RosterStatusBar({
  storeId,
  weekStart,
  today,
  lifecycle,
  shifts,
  staffNames,
  onLeave,
  noticeRuleFor,
  typeLabelFor,
  canUnlock,
  onLifecycle,
  onReloaded,
}: RosterStatusBarProps) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [check, setCheck] = useState<PublishCheck | null>(null);
  const [confirmLock, setConfirmLock] = useState(false);
  // Null while the history is closed
  const [history, setHistory] = useState<HistoryState | null>(null);
  // Counts history loads, so a slow reply from an older load never overwrites a newer one
  const historyLoad = useRef(0);

  const status = lifecycle.status ?? "draft";
  const published = lifecycle.published;
  const pending = published ? publishedChanges(published.shifts, shifts) : [];

  // "Sam (full time)", so the notice box shows why each person is listed
  const typedNames = new Map(
    [...staffNames].map(([staffId, name]) => {
      const type = typeLabelFor(staffId);
      return [staffId, type ? `${name} (${type})` : name];
    }),
  );

  // Changes under 7 days away that the award sets no notice for, one entry per person
  function peopleWithoutNotice(changes: PublishedChange[]): string[] {
    const listed = new Set(changesNeedingNotice(changes, today, () => "sevenDaysOrAgreement").map((item) => item.change.staffId));
    const exempt = [...listed].filter((staffId) => noticeRuleFor(staffId) === null);
    return exempt.map((staffId) => typedNames.get(staffId) ?? "Removed staff member").sort((left, right) => left.localeCompare(right));
  }

  // Loads the week again, so the confirm box lists what will really go out, then opens it
  async function openPublishCheck(note = "") {
    setBusy(true);
    setProblem("");
    try {
      const fresh = await fetchRosterWeek(storeId, weekStart);
      onReloaded(fresh);
      const changes = fresh.published ? publishedChanges(fresh.published.shifts, fresh.shifts) : [];
      setCheck({
        seen: fresh.updatedAt,
        firstPublish: !fresh.published,
        shiftCount: fresh.shifts.length,
        changes,
        // Notice matters for changes to a roster staff were already given, and only where the award asks for it
        needsNotice: fresh.published ? changesNeedingNotice(changes, today, noticeRuleFor) : [],
        noNoticeNeeded: fresh.published ? peopleWithoutNotice(changes) : [],
      });
      if (fresh.status === "locked") {
        setCheck(null);
        onLifecycle(fresh);
      }
      setProblem(note);
    } catch (caught) {
      setProblem(describeFailure(caught));
    } finally {
      setBusy(false);
    }
  }

  // Loads the newest page, or the page older than `before`, which is added to the end of the list
  async function loadHistory(before: string | null) {
    const ticket = ++historyLoad.current;
    setHistory((current) =>
      before === null
        ? { entries: null, nextBefore: null, loadingOlder: false, problem: "" }
        : { ...(current ?? { entries: [], nextBefore: null }), loadingOlder: true, problem: "" },
    );
    try {
      const page = await fetchPublishHistory(storeId, weekStart, before);
      if (ticket !== historyLoad.current) return;
      setHistory((current) => {
        if (current === null) return null;
        const shown = before === null ? [] : (current.entries ?? []);
        const seen = new Set(shown.map((entry) => entry.at));
        return {
          entries: [...shown, ...page.entries.filter((entry) => !seen.has(entry.at))],
          nextBefore: page.nextBefore,
          loadingOlder: false,
          problem: "",
        };
      });
    } catch (caught) {
      if (ticket !== historyLoad.current) return;
      setHistory((current) => (current === null ? null : { ...current, loadingOlder: false, problem: describeFailure(caught) }));
    }
  }

  function closeHistory() {
    // Any reply still on its way is ignored
    historyLoad.current++;
    setHistory(null);
  }

  async function publish() {
    if (!check) return;
    setBusy(true);
    setProblem("");
    try {
      const next = await publishRosterWeek(storeId, weekStart, check.seen);
      setCheck(null);
      onLifecycle(next);
      // The open history gains this publish at the top
      if (history !== null) void loadHistory(null);
    } catch (caught) {
      setBusy(false);
      // Someone changed the week meanwhile: load it again and show the new list
      if (caught instanceof ApiRejection && caught.statusCode === 409) {
        await openPublishCheck("The week changed while you were looking, so it was loaded again. Check the list and publish again.");
        return;
      }
      setProblem(describeFailure(caught));
      return;
    }
    setBusy(false);
  }

  async function runLockChange(action: "lock" | "unlock") {
    setBusy(true);
    setProblem("");
    try {
      const next = action === "lock" ? await lockRosterWeek(storeId, weekStart, today) : await unlockRosterWeek(storeId, weekStart);
      setConfirmLock(false);
      onLifecycle(next);
    } catch (caught) {
      setProblem(describeFailure(caught));
    } finally {
      setBusy(false);
    }
  }

  let pill = "Draft";
  let tone = "rosterStatusDraft";
  let line = "Staff can't see this week yet.";
  let action: { label: string; run: () => void } | null = { label: "Publish week", run: () => void openPublishCheck() };
  if (status === "published" && published) {
    pill = "Published";
    tone = "rosterStatusPublished";
    if (pending.length > 0) {
      tone = "rosterStatusPending";
      line = `${plural(pending.length, "unpublished change", "unpublished changes")}. Staff still see the version published ${stampLabel(published.at)}.`;
      action = { label: "Publish changes", run: () => void openPublishCheck() };
    } else if (canLockWeek(weekStart, today)) {
      line = `Published ${stampLabel(published.at)} by ${published.byEmail}.`;
      action = { label: "Lock week", run: () => setConfirmLock(true) };
    } else {
      // Locking is for a finished week, so sick calls and replacements can still be recorded while it runs
      line = `Published ${stampLabel(published.at)} by ${published.byEmail}. You can lock this week once it ends on ${formatShortDay(weekLastDay(weekStart))}.`;
      action = null;
    }
  } else if (status === "locked") {
    pill = "Locked";
    tone = "rosterStatusLocked";
    line = `Locked${lifecycle.lockedAt ? ` ${stampLabel(lifecycle.lockedAt)}` : ""}${
      lifecycle.lockedByEmail ? ` by ${lifecycle.lockedByEmail}` : ""
    }. Nothing in this week can change${canUnlock ? " until you unlock it" : ". Ask the owner to unlock it"}.`;
    action = canUnlock ? { label: "Unlock week", run: () => void runLockChange("unlock") } : null;
  }

  return (
    <div className={`rosterStatusBar ${tone}`}>
      <div className="rosterStatusRow">
        <span className="rosterStatusPill">{pill}</span>
        <p className="rosterStatusLine">{line}</p>
        {published && history === null && (
          <button type="button" className="linkButton" onClick={() => void loadHistory(null)}>
            History
          </button>
        )}
        {action && !check && !confirmLock && (
          <button
            type="button"
            className={action.label === "Lock week" || action.label === "Unlock week" ? "secondaryButton" : "primaryButton"}
            disabled={busy}
            onClick={action.run}
          >
            {busy ? "Working" : action.label}
          </button>
        )}
      </div>

      {confirmLock && (
        <div className="rosterStatusConfirm">
          <p>Lock this week? Nothing in it can change until {canUnlock ? "you unlock it" : "the owner unlocks it"}.</p>
          <div className="rosterStatusButtons">
            <button type="button" className="primaryButton" disabled={busy} onClick={() => void runLockChange("lock")}>
              {busy ? "Locking" : "Yes, lock"}
            </button>
            <button type="button" className="secondaryButton" disabled={busy} onClick={() => setConfirmLock(false)}>
              Keep editing
            </button>
          </div>
        </div>
      )}

      {check && (
        <div className="rosterStatusConfirm">
          {check.firstPublish ? (
            <p>
              Publish {plural(check.shiftCount, "shift", "shifts")}? This is the version staff will see. You can still
              change it afterwards and publish the changes.
            </p>
          ) : check.changes.length === 0 ? (
            <p>Nothing has changed since this week was published.</p>
          ) : (
            <>
              <p>Publish {plural(check.changes.length, "change", "changes")}? Staff will see the new version.</p>
              <ChangeList changes={check.changes} staffNames={staffNames} />
            </>
          )}

          {onLeave.length > 0 && (
            <div className="rosterStatusNotice" role="status">
              <p className="rosterStatusNoticeTitle">
                {onLeave.length === 1 ? "1 shift is" : `${onLeave.length} shifts are`} on a day off you already approved. Take {onLeave.length === 1 ? "it" : "them"} off or find someone else first.
              </p>
              <ul className="rosterStatusLeaveList">
                {onLeave.map((shift) => (
                  <li key={`${shift.date}|${shift.staffId}`}>
                    {staffNames.get(shift.staffId)}, {formatShortDay(shift.date)}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {check.needsNotice.length > 0 && (
            <div className="rosterStatusNotice" role="status">
              <p className="rosterStatusNoticeTitle">
                {plural(check.needsNotice.length, "change needs", "changes need")} notice or the person's agreement.
                Check with them first.
              </p>
              {NOTICE_ORDER.map((rule) => {
                const covered = check.needsNotice.filter((item) => item.rule === rule).map((item) => item.change);
                if (covered.length === 0) return null;
                return (
                  <div key={rule} className="rosterStatusNoticeGroup">
                    <p>{NOTICE_WORDS[rule]}</p>
                    <ChangeList changes={covered} staffNames={typedNames} />
                  </div>
                );
              })}
            </div>
          )}

          {check.noNoticeNeeded.length > 0 && (
            <p className="rosterStatusQuiet">
              No notice needed for {check.noNoticeNeeded.join(", ")}. Under this store's award their shifts can change
              without it.
            </p>
          )}

          <div className="rosterStatusButtons">
            {(check.firstPublish || check.changes.length > 0) && (
              <button type="button" className="primaryButton" disabled={busy} onClick={() => void publish()}>
                {busy ? "Publishing" : check.firstPublish ? "Publish week" : "Publish changes"}
              </button>
            )}
            <button type="button" className="secondaryButton" disabled={busy} onClick={() => setCheck(null)}>
              {check.firstPublish || check.changes.length > 0 ? "Keep editing" : "Close"}
            </button>
          </div>
        </div>
      )}

      {history && (
        <PublishHistory
          history={history}
          staffNames={staffNames}
          onShowOlder={() => {
            if (history.nextBefore) void loadHistory(history.nextBefore);
          }}
          onClose={closeHistory}
        />
      )}

      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

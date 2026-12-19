import { useState } from "react";
import { formatClockTime } from "@eebra/core/shift-math";
import { publishedChanges, shortNoticeChanges, ROSTER_CHANGE_NOTICE_DAYS, type PublishedChange } from "@eebra/core/roster-lifecycle";
import type { PublishedShift } from "@eebra/core/types";
import {
  ApiRejection,
  fetchRosterWeek,
  lockRosterWeek,
  publishRosterWeek,
  unlockRosterWeek,
  type RosterShiftView,
  type RosterWeekStatusView,
  type RosterWeekView,
} from "../api-client";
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
  isOwner: boolean;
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
  shortNotice: PublishedChange[];
}

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function formatShortDay(calendarDate: string): string {
  return new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(`${calendarDate}T00:00:00Z`),
  );
}

// "18 Dec, 3:04 pm" in this device's time zone
function formatMoment(stamp: string): string {
  return new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(
    new Date(stamp),
  );
}

function times(shift: PublishedShift): string {
  return `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}`;
}

function describeChange(change: PublishedChange, staffNames: Map<string, string>): string {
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
  if (sameTimes) return `${name}: ${day} now ${after.templateName} (was ${before.templateName})`;
  return `${name}: ${day} now ${times(after)} (was ${times(before)})`;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
}

function ChangeList({ changes, staffNames }: { changes: PublishedChange[]; staffNames: Map<string, string> }) {
  const hidden = changes.length - CHANGES_SHOWN;
  return (
    <ul className="rosterStatusChanges">
      {changes.slice(0, CHANGES_SHOWN).map((change) => (
        <li key={`${change.date}|${change.staffId}`}>{describeChange(change, staffNames)}</li>
      ))}
      {hidden > 0 && <li>and {hidden} more</li>}
    </ul>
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
  isOwner,
  onLifecycle,
  onReloaded,
}: RosterStatusBarProps) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [check, setCheck] = useState<PublishCheck | null>(null);
  const [confirmLock, setConfirmLock] = useState(false);

  const status = lifecycle.status ?? "draft";
  const published = lifecycle.published;
  const pending = published ? publishedChanges(published.shifts, shifts) : [];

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
        // Notice matters for changes to a roster staff were already given
        shortNotice: fresh.published ? shortNoticeChanges(changes, today) : [],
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

  async function publish() {
    if (!check) return;
    setBusy(true);
    setProblem("");
    try {
      const next = await publishRosterWeek(storeId, weekStart, check.seen);
      setCheck(null);
      onLifecycle(next);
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
      const next = action === "lock" ? await lockRosterWeek(storeId, weekStart) : await unlockRosterWeek(storeId, weekStart);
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
      line = `${plural(pending.length, "unpublished change", "unpublished changes")}. Staff still see the version published ${formatMoment(published.at)}.`;
      action = { label: "Publish changes", run: () => void openPublishCheck() };
    } else {
      line = `Published ${formatMoment(published.at)} by ${published.byEmail}.`;
      action = { label: "Lock week", run: () => setConfirmLock(true) };
    }
  } else if (status === "locked") {
    pill = "Locked";
    tone = "rosterStatusLocked";
    line = `Locked${lifecycle.lockedAt ? ` ${formatMoment(lifecycle.lockedAt)}` : ""}${
      lifecycle.lockedByEmail ? ` by ${lifecycle.lockedByEmail}` : ""
    }. Nothing in this week can change${isOwner ? " until you unlock it" : ". Ask the owner to unlock it"}.`;
    action = isOwner ? { label: "Unlock week", run: () => void runLockChange("unlock") } : null;
  }

  return (
    <div className={`rosterStatusBar ${tone}`}>
      <div className="rosterStatusRow">
        <span className="rosterStatusPill">{pill}</span>
        <p className="rosterStatusLine">{line}</p>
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
          <p>Lock this week? Nothing in it can change until the owner unlocks it.</p>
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

          {check.shortNotice.length > 0 && (
            <div className="rosterStatusNotice" role="status">
              <p>
                {plural(check.shortNotice.length, "change is", "changes are")} less than {ROSTER_CHANGE_NOTICE_DAYS} days
                away. The award needs {ROSTER_CHANGE_NOTICE_DAYS} days' notice of a roster change, unless the person
                agrees. Check with them first.
              </p>
              <ChangeList changes={check.shortNotice} staffNames={staffNames} />
            </div>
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

      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

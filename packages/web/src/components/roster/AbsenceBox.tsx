import { stampLabel } from "../../dates";
import { CallLink } from "../CallLink";
import { formatDuration } from "@eebra/core/shift-math";
import type { DayCover } from "@eebra/core/cover-check";
import { formatDay } from "../../dates";
import { ABSENCE_NOTE_CEILING, ABSENCE_REASONS, ABSENCE_REASON_LABELS, defaultPaidLeave, type AbsenceReason } from "@eebra/core/shift-absence";
import type { AbsenceCost } from "@eebra/core/roster-cost";
import type { RosterShiftView, StaffView } from "../../api-client";
import { absenceCostText, formatTimes, coverLine, type AbsenceBoxState } from "./roster-words";

// Someone free to cover, with what a manager wants to know before asking them
export interface CoverPerson {
  row: StaffView;
  weekMinutes: number;
  overLimit: boolean;
  dayOff: boolean;
}

interface AbsenceBoxProps {
  // Keeps ids unique between the wide and phone views, which are both on the page
  idPrefix: string;
  box: AbsenceBoxState;
  onBox: (next: AbsenceBoxState) => void;
  member: StaffView;
  // Their own shift, so the owner decides whether it is paid
  ownerDecides: boolean;
  shift: RosterShiftView;
  busy: boolean;
  weekLocked: boolean;
  cost: AbsenceCost | undefined;
  dayCover: DayCover | undefined;
  // Who covers the shift now, and whether they can see it yet
  coverName: string | null;
  coverStanding: { words: string; toPublish: boolean } | null;
  free: CoverPerson[];
  isCoverBusy: (staffId: string) => boolean;
  onSave: () => void;
  onAskUndo: () => void;
  onUndo: (removeCover: boolean) => void;
  onAssignCover: (staffId: string) => void;
  onGoToPublish: () => void;
  onClose: () => void;
}

// Only permanent staff can be paid leave; a casual's sick call is never paid. A manager's own is for the owner to decide.
export function canBePaidLeave(member: StaffView, reason: AbsenceReason, ownerDecides: boolean): boolean {
  return member.employmentType !== "casual" && reason !== "noShow" && !ownerDecides;
}

// The sick call box: the form for a new one, or the saved sick call and who can cover
export function AbsenceBox({
  idPrefix,
  box,
  onBox,
  member,
  ownerDecides,
  shift,
  busy,
  weekLocked,
  cost,
  dayCover,
  coverName,
  coverStanding,
  free,
  isCoverBusy,
  onSave,
  onAskUndo,
  onUndo,
  onAssignCover,
  onGoToPublish,
  onClose,
}: AbsenceBoxProps) {
  const dayShort = formatDay(shift.date, { weekday: "short", day: "numeric", month: "short" });
  const dayName = formatDay(shift.date, { weekday: "long" });
  const title = `${member.fullName} can't work ${dayShort}, ${formatTimes(shift)}`;

  if (box.editing) {
    const noteId = `${idPrefix}-absenceNote`;
    const paidId = `${idPrefix}-absencePaid`;
    const showPaid = canBePaidLeave(member, box.reason, ownerDecides);
    return (
      <div className="rosterTickBox rosterAbsenceBox">
        <div className="rosterTickHead">
          <p className="rosterTickTitle">{title}</p>
        </div>
        <fieldset className="rosterAbsenceReasons" disabled={busy || weekLocked}>
          <legend className="rosterTickIntro">Reason</legend>
          {ABSENCE_REASONS.map((reason) => (
            <label key={reason} className="rosterAbsenceReason">
              <input
                type="radio"
                name={`${idPrefix}-absenceReason`}
                value={reason}
                checked={box.reason === reason}
                onChange={() =>
                  onBox({ ...box, reason, paidLeave: canBePaidLeave(member, reason, ownerDecides) && defaultPaidLeave(reason) })
                }
              />
              {ABSENCE_REASON_LABELS[reason]}
            </label>
          ))}
        </fieldset>
        <label className="rosterAbsenceNoteLabel" htmlFor={noteId}>
          Note (optional)
        </label>
        <input
          id={noteId}
          className="textField rosterAbsenceNote"
          type="text"
          maxLength={ABSENCE_NOTE_CEILING}
          value={box.note}
          disabled={busy || weekLocked}
          aria-describedby={`${noteId}-hint`}
          onChange={(event) => onBox({ ...box, note: event.target.value.replace(/[\u0000-\u001f\u007f]/g, "") })}
        />
        <p className="rosterAbsenceHint" id={`${noteId}-hint`}>
          No medical details needed. {box.note.length} of {ABSENCE_NOTE_CEILING} characters
        </p>
        {showPaid ? (
          <label className="rosterTickLabel" htmlFor={paidId}>
            <input
              id={paidId}
              type="checkbox"
              checked={box.paidLeave}
              disabled={busy || weekLocked}
              onChange={() => onBox({ ...box, paidLeave: !box.paidLeave })}
            />
            {box.reason === "other"
              ? "Paid leave, for example compassionate leave"
              : "Paid personal leave (untick if they have none left)"}
          </label>
        ) : (
          <p className="rosterAbsenceHint">
            {member.employmentType === "casual"
              ? "Casuals aren't paid for shifts they don't work."
              : ownerDecides && box.reason !== "noShow"
                ? shift.absence?.paidLeave
                  ? "The owner made this paid leave. It stays paid."
                  : "Saved without paid leave for now. The owner decides whether yours is paid."
                : "A shift they didn't turn up for isn't paid."}
          </p>
        )}
        <div className="rosterAbsenceActions">
          <button
            type="button"
            className="primaryButton"
            disabled={busy || weekLocked}
            onClick={() => onSave()}
          >
            {busy ? "Saving" : "Save"}
          </button>
          <button
            type="button"
            className="secondaryButton"
            onClick={() => (shift.absence ? onBox({ ...box, editing: false }) : onClose())}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  const absence = shift.absence!;
  const gapLine = dayCover && dayCover.gaps.length > 0 ? `${dayName}: ${coverLine(dayCover)}.` : null;
  return (
    <div className="rosterTickBox rosterAbsenceBox">
      <div className="rosterTickHead">
        <p className="rosterTickTitle">{title}</p>
        <button type="button" className="secondaryButton rosterTickClose" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="rosterAbsenceSummary">
        <span className="rosterAbsenceTag">{ABSENCE_REASON_LABELS[absence.reason]}</span>
        {absence.note ? ` ${absence.note}` : ""}
      </p>
      {cost && <p className="rosterTickResult">{absenceCostText(cost)}</p>}
      {cost?.publicHoliday && !absence.paidLeave && (
        <p className="rosterAbsenceHint">It's a public holiday, so they're paid for it even without leave.</p>
      )}
      <p className="rosterAbsenceHint">
        Recorded by {absence.recordedByEmail}, {stampLabel(absence.recordedAt)}
      </p>
      {!weekLocked && box.confirmUndo && coverName ? (
        <div className="rosterAbsenceConfirm" role="group" aria-label="Undo sick call">
          <p>
            {coverName} is covering this shift. Remove {coverName}'s shift too?
          </p>
          <div className="rosterAbsenceActions">
            <button type="button" className="primaryButton" disabled={busy} onClick={() => onUndo(true)}>
              Yes, remove it
            </button>
            <button type="button" className="secondaryButton" disabled={busy} onClick={() => onUndo(false)}>
              Keep {coverName}'s shift
            </button>
            <button type="button" className="linkButton" disabled={busy} onClick={() => onBox({ ...box, confirmUndo: false })}>
              Don't undo
            </button>
          </div>
        </div>
      ) : (
        !weekLocked && (
          <div className="rosterAbsenceActions">
            <button type="button" className="secondaryButton" disabled={busy} onClick={() => onBox({ ...box, editing: true })}>
              Change
            </button>
            <button
              type="button"
              className="secondaryButton"
              disabled={busy}
              onClick={() => onAskUndo()}
            >
              Undo sick call
            </button>
          </div>
        )
      )}

      <div className="rosterAbsenceCover">
        {coverName ? (
          <p>
            {coverName} is covering {member.fullName}'s shift.
            {coverStanding && ` ${coverStanding.words}`}{" "}
            {coverStanding?.toPublish && (
              <button type="button" className="linkButton" onClick={onGoToPublish}>
                Go to publish
              </button>
            )}
          </p>
        ) : weekLocked ? (
          <p className="rosterAbsenceHint">Nobody was linked as covering this shift.</p>
        ) : (
          <>
            <p className="rosterTickTitle">Who's covering?</p>
            {gapLine && <p className="rosterAbsenceGap">{gapLine}</p>}
            {free.length === 0 ? (
              <p className="rosterAbsenceHint">Everyone else already has a shift on {dayName}.</p>
            ) : (
              <>
                <p className="rosterAbsenceHint">
                  Tap a name to give them the same shift, {formatTimes(shift)}.
                </p>
                <ul className="rosterCoverPeople">
                  {free.map(({ row, weekMinutes, overLimit, dayOff }) => {
                    const coverBusy = isCoverBusy(row.staffId);
                    return (
                      <li key={row.staffId}>
                        <button
                          type="button"
                          className="secondaryButton rosterCoverPerson"
                          disabled={coverBusy}
                          onClick={() => onAssignCover(row.staffId)}
                        >
                          <span className="rosterCoverPersonName">{row.fullName}</span>
                          <span>
                            free, {formatDuration(weekMinutes)} this week
                            {dayOff ? ", their rostered day off" : ""}
                          </span>
                          {overLimit && <span className="rosterCoverPersonOver">Goes over their {row.maxWeeklyHours}h limit</span>}
                        </button>
                        {row.contactPhone && <CallLink phone={row.contactPhone} name={row.fullName} className="callLink rosterCoverCall" />}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

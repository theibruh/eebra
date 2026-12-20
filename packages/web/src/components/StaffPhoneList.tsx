import { useState } from "react";
import { StaffSignInCell } from "./StaffSignIn";
import { EMPLOYMENT_TYPE_LABELS } from "../employment-labels";
import type { StaffView } from "../api-client";

// The Staff page on phones (option B, agreed 20 Dec 2026): a short list of people, and tapping one
// opens their own page with Sign in and Details boxes. Desktop keeps the table.

const PILL_LABELS = { none: "No sign in", invited: "Invited", active: "Active" } as const;

// Remembered on this device once "Got it" is tapped (Ticket 10C moves tips onto a shared system)
const TAP_TIP_KEY = "eebra.tip.staffTap";

function readTipSeen(): boolean {
  try {
    return window.localStorage.getItem(TAP_TIP_KEY) === "seen";
  } catch {
    // Storage can be switched off (private browsing on some phones); the tip then shows each visit
    return false;
  }
}

function rememberTipSeen() {
  try {
    window.localStorage.setItem(TAP_TIP_KEY, "seen");
  } catch {
    // Nothing to do: the tip is hidden for this visit anyway
  }
}

// "Casual · Crew member", or just the type
function summaryLine(row: StaffView): string {
  const typeLabel = row.employmentType ? EMPLOYMENT_TYPE_LABELS[row.employmentType] : "Type not set";
  return row.positionTitle ? `${typeLabel} · ${row.positionTitle}` : typeLabel;
}

interface StaffPhoneListProps {
  rows: StaffView[];
  onOpen: (row: StaffView) => void;
}

export function StaffPhoneList({ rows, onOpen }: StaffPhoneListProps) {
  const [tipSeen, setTipSeen] = useState(readTipSeen);
  return (
    <div className="staffPhoneOnly staffPhoneList">
      {!tipSeen && (
        <div className="staffTip" role="note">
          <p>Tap a person to edit them, invite them to Eebra or delete them</p>
          <button
            type="button"
            className="staffTipDismiss"
            onClick={() => {
              rememberTipSeen();
              setTipSeen(true);
            }}
          >
            Got it
          </button>
        </div>
      )}
      <ul className="staffPhoneRows">
        {rows.map((row) => (
          <li key={row.staffId}>
            <button type="button" className="staffPhoneRow" onClick={() => onOpen(row)}>
              <span className="staffPhoneRowText">
                <span className="staffPhoneName">{row.fullName}</span>
                <span className="staffPhoneSummary">{summaryLine(row)}</span>
              </span>
              <span className={`statusPill statusPill-${row.access.status}`}>{PILL_LABELS[row.access.status]}</span>
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
                focusable="false"
              >
                <polyline points="9 6 15 12 9 18" />
              </svg>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface StaffPhonePersonProps {
  storeId: string;
  row: StaffView;
  age: number;
  levelText: string | null;
  // The part timer's agreed (or guaranteed) shifts line, null for anyone else
  agreedText: string | null;
  deleting: boolean;
  onBack: () => void;
  onEdit: (row: StaffView) => void;
  onOpenStanding: () => void;
  onDelete: (row: StaffView) => void;
  onInvite: (row: StaffView) => void;
  onResent: (saved: StaffView) => void;
  onRemoved: (row: StaffView) => void;
  onProblem: (message: string) => void;
}

function DetailRow({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="staffDetailRow">
      <span className="staffDetailLabel">{label}</span>
      <span className={muted ? "storeMutedCell" : undefined}>{value}</span>
    </div>
  );
}

export function StaffPhonePerson(props: StaffPhonePersonProps) {
  const { storeId, row, age, levelText, agreedText, deleting } = props;
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const typeLabel = row.employmentType ? EMPLOYMENT_TYPE_LABELS[row.employmentType] : "Not set";

  return (
    <div className="staffPhoneOnly staffPhonePerson">
      <button type="button" className="linkButton staffBackLink" onClick={props.onBack}>
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
          focusable="false"
        >
          <polyline points="15 6 9 12 15 18" />
        </svg>
        All staff
      </button>
      <h2 className="staffPersonName">{row.fullName}</h2>

      <section className="readCard staffPersonCard">
        <h3 className="cardTitle">Sign in</h3>
        <StaffSignInCell
          storeId={storeId}
          row={row}
          onInvite={props.onInvite}
          onResent={props.onResent}
          onRemoved={props.onRemoved}
          onProblem={props.onProblem}
        />
      </section>

      <section className="readCard staffPersonCard">
        <h3 className="cardTitle">Details</h3>
        <div className="staffDetailRow">
          <span className="staffDetailLabel">Type</span>
          <span className={row.employmentType ? undefined : "storeMutedCell"}>{typeLabel}</span>
        </div>
        {agreedText && (
          <div className="staffDetailRow">
            <span className="staffDetailLabel">Agreed shifts</span>
            <button type="button" className="linkButton staffAgreedLink" onClick={props.onOpenStanding}>
              {agreedText}
            </button>
          </div>
        )}
        <DetailRow label="Position" value={row.positionTitle ?? "Not set"} muted={!row.positionTitle} />
        <DetailRow label="Level" value={levelText ?? "Not set"} muted={!levelText} />
        <DetailRow label="Age" value={String(age)} />
        <DetailRow
          label="Max hours"
          value={row.maxWeeklyHours === null ? "No cap" : String(row.maxWeeklyHours)}
          muted={row.maxWeeklyHours === null}
        />
        <DetailRow label="Email" value={row.contactEmail ?? "Not set"} muted={!row.contactEmail} />
        <DetailRow label="Phone" value={row.contactPhone ?? "Not set"} muted={!row.contactPhone} />
      </section>

      {confirmingDelete ? (
        <div className="storeRowActions staffPersonActions">
          <span className="staffSignInConfirm">Delete {row.fullName}?</span>
          <button type="button" className="dangerButtonFilled" disabled={deleting} onClick={() => props.onDelete(row)}>
            {deleting ? "Deleting" : "Yes, delete"}
          </button>
          <button type="button" className="secondaryButton" disabled={deleting} onClick={() => setConfirmingDelete(false)}>
            Keep
          </button>
        </div>
      ) : (
        <div className="storeRowActions staffPersonActions">
          <button type="button" className="primaryButton" onClick={() => props.onEdit(row)}>
            Edit details
          </button>
          <button type="button" className="dangerButton" onClick={() => setConfirmingDelete(true)}>
            Delete
          </button>
        </div>
      )}
    </div>
  );
}

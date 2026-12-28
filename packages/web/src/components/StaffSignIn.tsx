import { useState, type FormEvent } from "react";
import { inviteStaffAccess, removeStaffAccess, type StaffInviteOutcome, type StaffView } from "../api-client";

// The Staff page's sign in pieces: a status cell per person, and the invite card above the table.

const STATUS_LABELS = {
  invited: "Invited, not signed in yet",
  active: "Active",
} as const;

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

// The line shown above the table after an invite works
export function inviteNotice(outcome: StaffInviteOutcome, row: StaffView): string {
  const email = row.access.email ?? "their email";
  if (outcome === "linked") {
    return `${row.fullName} already had an Eebra sign in (${email}), so it now covers this store too. No email was sent.`;
  }
  if (outcome === "resent") return `Invite sent again to ${email}. The new temporary password lasts 7 days.`;
  return `Invite sent to ${email}. They get a temporary password that lasts 7 days.`;
}

interface StaffSignInCellProps {
  // In the desktop table: only what is still to do. Removing access is on the person's own page.
  brief?: boolean;
  storeId: string;
  row: StaffView;
  onInvite: (row: StaffView) => void;
  onResent: (saved: StaffView) => void;
  onRemoved: (row: StaffView) => void;
  onProblem: (message: string) => void;
}

// Status pill plus Invite, Resend invite or Remove access. Removing asks first, inside the cell.
export function StaffSignInCell({ brief = false, storeId, row, onInvite, onResent, onRemoved, onProblem }: StaffSignInCellProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const { status, email } = row.access;

  async function resend() {
    if (!email) return;
    setBusy(true);
    onProblem("");
    try {
      const reply = await inviteStaffAccess(storeId, row.staffId, email);
      onResent(reply.staff);
    } catch (caught) {
      onProblem(describeFailure(caught));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    onProblem("");
    try {
      await removeStaffAccess(storeId, row.staffId);
      setConfirming(false);
      onRemoved(row);
    } catch (caught) {
      setConfirming(false);
      onProblem(describeFailure(caught));
    } finally {
      setBusy(false);
    }
  }

  if (status === "none") {
    return (
      <div className="staffSignInCell">
        <span className="storeMutedCell">No sign in</span>
        <button type="button" className="linkButton staffSignInAction" onClick={() => onInvite(row)}>
          Invite to Eebra
        </button>
      </div>
    );
  }

  if (brief) {
    return (
      <div className="staffSignInCell">
        <span className={`statusPill statusPill-${status}`}>{STATUS_LABELS[status]}</span>
        {status === "invited" && (
          <button type="button" className="linkButton staffSignInAction" disabled={busy} onClick={() => void resend()}>
            {busy ? "Sending" : "Resend invite"}
          </button>
        )}
      </div>
    );
  }

  if (confirming) {
    return (
      <div className="staffSignInCell">
        <span className="staffSignInConfirm">Remove {row.fullName}'s sign in?</span>
        <div className="staffSignInButtons">
          <button type="button" className="dangerButtonFilled" disabled={busy} onClick={() => void remove()}>
            {busy ? "Removing" : "Yes, remove"}
          </button>
          <button type="button" className="secondaryButton" disabled={busy} onClick={() => setConfirming(false)}>
            Keep
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="staffSignInCell">
      <span className={`statusPill statusPill-${status}`}>{STATUS_LABELS[status]}</span>
      {email && <span className="staffSignInEmail">{email}</span>}
      <div className="staffSignInButtons">
        {status === "invited" && (
          <button type="button" className="linkButton staffSignInAction" disabled={busy} onClick={() => void resend()}>
            {busy ? "Sending" : "Resend invite"}
          </button>
        )}
        <button
          type="button"
          className="linkButton staffSignInAction staffSignInRemove"
          disabled={busy}
          onClick={() => {
            onProblem("");
            setConfirming(true);
          }}
        >
          Remove access
        </button>
      </div>
    </div>
  );
}

interface StaffInviteCardProps {
  storeId: string;
  row: StaffView;
  onInvited: (outcome: StaffInviteOutcome, saved: StaffView) => void;
  onCancel: () => void;
}

// Cream card above the table, like the Managers page invite. Starts with their contact email.
export function StaffInviteCard({ storeId, row, onInvited, onCancel }: StaffInviteCardProps) {
  const [email, setEmail] = useState(row.contactEmail ?? "");
  const [problem, setProblem] = useState("");
  const [sending, setSending] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      setProblem("Enter the email they'll sign in with");
      return;
    }
    setSending(true);
    setProblem("");
    try {
      const reply = await inviteStaffAccess(storeId, row.staffId, trimmed);
      onInvited(reply.outcome, reply.staff);
    } catch (caught) {
      setProblem(describeFailure(caught));
      setSending(false);
    }
  }

  return (
    <form className="storeFormCard inviteCard staffInviteCard" onSubmit={(event) => void handleSubmit(event)} noValidate>
      <h2 className="cardTitle">Invite {row.fullName} to Eebra</h2>
      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
      <div>
        <label className="fieldLabel" htmlFor="staffInviteEmail">
          Their email
        </label>
        <input
          id="staffInviteEmail"
          className="textField"
          type="email"
          autoComplete="off"
          inputMode="email"
          maxLength={120}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          autoFocus
        />
        <p className="fieldHint">
          They get an email with a temporary password. It lasts 7 days. If they already sign in to Eebra at another of
          your stores, that sign in is used and no email is sent. This becomes their contact email.
        </p>
      </div>
      <div className="storeFormActions">
        <button type="submit" className="primaryButton" disabled={sending}>
          {sending ? "Sending" : "Send invite"}
        </button>
        <button type="button" className="secondaryButton" onClick={onCancel} disabled={sending}>
          Cancel
        </button>
      </div>
    </form>
  );
}

import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { MANAGER_CEILING } from "@eebra/core/constants";
import { AppFrame } from "../components/AppFrame";
import { NoStoresYet } from "../components/NoStoresYet";
import {
  ApiRejection,
  fetchManagers,
  fetchStores,
  fetchWhoAmI,
  inviteManager,
  makeManagerStaff,
  removeManager,
  resendManagerInvite,
  setManagerAdminAccess,
  updateManagerStores,
  type ManagerStatus,
  type ManagerView,
  type StoreView,
  type WhoAmIPayload,
} from "../api-client";
import "./stores-page.css";
import "../components/request-parts.css";
import "./managers-page.css";

type LoadPhase = "loading" | "ready" | "failed";

// Matches the backend email ceiling in routes/managers.ts
const EMAIL_CEILING = 254;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const STATUS_LABELS: Record<ManagerStatus, string> = {
  active: "Active",
  invited: "Invited, not signed in yet",
  missing: "Account missing",
};

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function sortByEmail(rows: ManagerView[]): ManagerView[] {
  return [...rows].sort((left, right) => left.email.localeCompare(right.email));
}

function formatInviteDate(isoStamp: string): string {
  return new Date(isoStamp).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

// Adds or drops one store, keeping the list in store order
function toggleStore(current: string[], storeId: string, stores: StoreView[]): string[] {
  const next = current.includes(storeId) ? current.filter((id) => id !== storeId) : [...current, storeId];
  return stores.map((store) => store.storeId).filter((id) => next.includes(id));
}

interface StoreChecksProps {
  idPrefix: string;
  stores: StoreView[];
  picked: string[];
  disabled: boolean;
  onToggle: (storeId: string) => void;
}

function StoreChecks({ idPrefix, stores, picked, disabled, onToggle }: StoreChecksProps) {
  return (
    <fieldset className="storeChecks">
      <legend className="fieldLabel">Stores they can manage</legend>
      <div className="storeChecksGrid">
        {stores.map((store) => {
          const isPicked = picked.includes(store.storeId);
          const inputId = `${idPrefix}${store.storeId}`;
          return (
            <label key={store.storeId} htmlFor={inputId} className={`storeCheck${isPicked ? " storeCheckOn" : ""}`}>
              <input
                id={inputId}
                type="checkbox"
                checked={isPicked}
                disabled={disabled}
                onChange={() => onToggle(store.storeId)}
              />
              <span>{store.name}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function ManagersPage() {
  const [loadPhase, setLoadPhase] = useState<LoadPhase>("loading");
  const [loadFailure, setLoadFailure] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [stores, setStores] = useState<StoreView[]>([]);
  const [managers, setManagers] = useState<ManagerView[]>([]);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [emailDraft, setEmailDraft] = useState("");
  const [inviteStores, setInviteStores] = useState<string[]>([]);
  const [inviteProblem, setInviteProblem] = useState("");
  const [inviting, setInviting] = useState(false);
  const [notice, setNotice] = useState("");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editStores, setEditStores] = useState<string[]>([]);
  const [savingEdit, setSavingEdit] = useState(false);

  const [pendingStaffId, setPendingStaffId] = useState<string | null>(null);
  const [pendingRemovalId, setPendingRemovalId] = useState<string | null>(null);
  const [pendingAccessId, setPendingAccessId] = useState<string | null>(null);
  const [savingAccess, setSavingAccess] = useState(false);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [cardProblem, setCardProblem] = useState<{ userId: string; message: string } | null>(null);

  useEffect(() => {
    let abandoned = false;
    setLoadPhase("loading");

    async function loadEverything() {
      const who = await fetchWhoAmI();
      if (abandoned) return;
      setProfile(who);
      if (who.role === "owner") {
        const [fetchedStores, fetchedManagers] = await Promise.all([fetchStores(), fetchManagers()]);
        if (abandoned) return;
        setStores([...fetchedStores].sort((left, right) => left.name.localeCompare(right.name)));
        setManagers(sortByEmail(fetchedManagers));
      }
      setLoadPhase("ready");
    }

    loadEverything().catch((caught: unknown) => {
      if (abandoned) return;
      setLoadFailure(describeFailure(caught));
      setLoadPhase("failed");
    });

    return () => {
      abandoned = true;
    };
  }, [attemptCount]);

  function clearCardState() {
    setEditingId(null);
    setPendingRemovalId(null);
    setPendingAccessId(null);
    setPendingStaffId(null);
    setCardProblem(null);
  }

  function openInvite() {
    clearCardState();
    setNotice("");
    setEmailDraft("");
    setInviteStores([]);
    setInviteProblem("");
    setInviteOpen(true);
  }

  function closeInvite() {
    setInviteOpen(false);
    setInviteProblem("");
  }

  async function handleInvite(event: FormEvent) {
    event.preventDefault();
    const cleanEmail = emailDraft.trim().toLowerCase();
    if (!cleanEmail || cleanEmail.length > EMAIL_CEILING || !EMAIL_SHAPE.test(cleanEmail)) {
      setInviteProblem("Enter an email address like name@example.com.");
      return;
    }
    if (inviteStores.length === 0) {
      setInviteProblem("Pick at least one store.");
      return;
    }

    setInviting(true);
    setInviteProblem("");
    try {
      const { manager: made, promoted } = await inviteManager(cleanEmail, inviteStores);
      setManagers((current) => sortByEmail([...current, made]));
      setInviteOpen(false);
      setNotice(
        promoted
          ? `${made.email} already signed in to Eebra as staff, so that sign in now manages these stores too. No email was sent.`
          : `Invite sent to ${made.email}. The temporary password in it lasts 7 days.`,
      );
    } catch (caught) {
      setInviteProblem(describeFailure(caught));
    } finally {
      setInviting(false);
    }
  }

  function startEdit(row: ManagerView) {
    setInviteOpen(false);
    setNotice("");
    clearCardState();
    // Drops any store that no longer exists, so a save can't send a stale id
    setEditStores(row.storeIds.filter((id) => stores.some((store) => store.storeId === id)));
    setEditingId(row.userId);
  }

  async function saveEdit(userId: string) {
    if (editStores.length === 0) {
      setCardProblem({ userId, message: "Pick at least one store. To take away all access, remove the manager." });
      return;
    }
    setSavingEdit(true);
    setCardProblem(null);
    try {
      const changed = await updateManagerStores(userId, editStores);
      setManagers((current) => sortByEmail(current.map((row) => (row.userId === userId ? changed : row))));
      setEditingId(null);
      setNotice(`Stores saved for ${changed.email}.`);
    } catch (caught) {
      setCardProblem({ userId, message: describeFailure(caught) });
    } finally {
      setSavingEdit(false);
    }
  }

  function askRemoval(userId: string) {
    setInviteOpen(false);
    setNotice("");
    clearCardState();
    setPendingRemovalId(userId);
  }

  function askStaff(userId: string) {
    setInviteOpen(false);
    setNotice("");
    clearCardState();
    setPendingStaffId(userId);
  }

  function askAccess(userId: string) {
    setInviteOpen(false);
    setNotice("");
    clearCardState();
    setPendingAccessId(userId);
  }

  async function confirmAccess(row: ManagerView) {
    const giving = !row.adminAccess;
    setSavingAccess(true);
    setCardProblem(null);
    try {
      const changed = await setManagerAdminAccess(row.userId, giving);
      setManagers((current) => sortByEmail(current.map((entry) => (entry.userId === row.userId ? changed : entry))));
      setPendingAccessId(null);
      setNotice(giving ? `${changed.email} now has admin access. Everything they do is on the Activity page.` : `${changed.email} no longer has admin access.`);
    } catch (caught) {
      setCardProblem({ userId: row.userId, message: describeFailure(caught) });
    } finally {
      setSavingAccess(false);
    }
  }

  async function resend(row: ManagerView) {
    setInviteOpen(false);
    setNotice("");
    clearCardState();
    setResendingId(row.userId);
    try {
      await resendManagerInvite(row.userId);
      setNotice(`Invite sent again to ${row.email}. The new temporary password lasts 7 days, and the old one no longer works.`);
    } catch (caught) {
      setCardProblem({ userId: row.userId, message: describeFailure(caught) });
      // They may have signed in since the page loaded: show it
      if (caught instanceof ApiRejection && caught.statusCode === 409) {
        await fetchManagers()
          .then((fresh) => setManagers(sortByEmail(fresh)))
          .catch(() => undefined);
      }
    } finally {
      setResendingId(null);
    }
  }

  async function confirmRemoval(row: ManagerView) {
    setRemovingId(row.userId);
    setCardProblem(null);
    try {
      await removeManager(row.userId);
      setManagers((current) => current.filter((entry) => entry.userId !== row.userId));
      setPendingRemovalId(null);
      setNotice(`Removed ${row.email}. They can't sign in any more.`);
    } catch (caught) {
      setCardProblem({ userId: row.userId, message: describeFailure(caught) });
    } finally {
      setRemovingId(null);
    }
  }

  async function confirmStaff(row: ManagerView) {
    setRemovingId(row.userId);
    setCardProblem(null);
    try {
      await makeManagerStaff(row.userId);
      setManagers((current) => current.filter((entry) => entry.userId !== row.userId));
      setPendingStaffId(null);
      setNotice(`${row.email} is staff again. They keep the same sign in and see only their own shifts.`);
    } catch (caught) {
      setCardProblem({ userId: row.userId, message: describeFailure(caught) });
    } finally {
      setRemovingId(null);
    }
  }

  const isOwner = profile?.role === "owner";
  const atCeiling = managers.length >= MANAGER_CEILING;
  const storeName = (storeId: string) => stores.find((store) => store.storeId === storeId)?.name;

  // The header line stays quiet while loading, so the page only says "Loading" once, in the body
  let subtitle = "";
  if (loadPhase === "ready" && isOwner) {
    subtitle = "People who run the roster for the stores you give them";
  } else if (loadPhase === "ready") {
    subtitle = "Manager accounts";
  }

  return (
    <AppFrame activeLabel="Managers" title="Managers" subtitle={subtitle} profile={profile}>
      {loadPhase === "loading" && <p>Loading your managers</p>}

      {loadPhase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your managers</h2>
          <p>{loadFailure}</p>
          <button type="button" className="secondaryButton" onClick={() => setAttemptCount((n) => n + 1)}>
            Try again
          </button>
        </section>
      )}

      {loadPhase === "ready" && !isOwner && (
        <section className="readCard">
          <h2 className="cardTitle">Owners only</h2>
          <p>Only the owner of the organisation can invite or remove managers.</p>
        </section>
      )}

      {loadPhase === "ready" && isOwner && stores.length === 0 && managers.length === 0 && (
        <NoStoresYet isOwner ownerEmail={null} why="Managers look after the stores you choose for them." />
      )}

      {loadPhase === "ready" && isOwner && (stores.length > 0 || managers.length > 0) && (
        <>
          {!inviteOpen && managers.length > 0 && (
            <div className="storeToolbar">
              <button
                type="button"
                className="primaryButton"
                onClick={openInvite}
                disabled={atCeiling || stores.length === 0}
              >
                Invite a manager
              </button>
              <span className="managerCount">
                {managers.length} of {MANAGER_CEILING} managers
              </span>
            </div>
          )}

          {inviteOpen && (
            <form className="storeFormCard inviteCard" onSubmit={(event) => void handleInvite(event)} noValidate>
              <h2 className="cardTitle">Invite a manager</h2>
              {inviteProblem && (
                <p className="bannerProblem" role="alert">
                  {inviteProblem}
                </p>
              )}
              <div>
                <label className="fieldLabel" htmlFor="managerEmailInput">
                  Email
                </label>
                <input
                  id="managerEmailInput"
                  className="textField"
                  type="email"
                  autoComplete="off"
                  inputMode="email"
                  value={emailDraft}
                  maxLength={EMAIL_CEILING}
                  disabled={inviting}
                  onChange={(event) => setEmailDraft(event.target.value)}
                  autoFocus
                />
                <p className="fieldHint">They get an email with a temporary password. It lasts 7 days.</p>
              </div>
              <StoreChecks
                idPrefix="invite"
                stores={stores}
                picked={inviteStores}
                disabled={inviting}
                onToggle={(storeId) => setInviteStores((current) => toggleStore(current, storeId, stores))}
              />
              <div className="storeFormActions">
                <button type="submit" className="primaryButton" disabled={inviting}>
                  {inviting ? "Sending" : "Send invite"}
                </button>
                <button type="button" className="secondaryButton" onClick={closeInvite} disabled={inviting}>
                  Cancel
                </button>
              </div>
            </form>
          )}

          {notice && (
            <p className="bannerNotice" role="status">
              {notice}
            </p>
          )}

          {managers.length === 0 && !inviteOpen && (
            <section className="managerEmpty">
              <h2 className="cardTitle">No managers yet</h2>
              <p>
                Managers can build rosters, shifts and staff for the stores you give them. They can't add or remove
                stores.
              </p>
              <button type="button" className="primaryButton" onClick={openInvite}>
                Invite a manager
              </button>
            </section>
          )}

          {managers.length > 0 && (
            <div className="managerCards">
              {managers.map((row) => {
                const isEditing = editingId === row.userId;
                const isConfirming = pendingRemovalId === row.userId;
                const isMakingStaff = pendingStaffId === row.userId;
                const isRemoving = removingId === row.userId;
                const knownStores = row.storeIds
                  .map((storeId) => ({ storeId, name: storeName(storeId) }))
                  .filter((entry): entry is { storeId: string; name: string } => entry.name !== undefined);
                return (
                  <article key={row.userId} className="managerCard" aria-label={row.email}>
                    <div className="managerCardTop">
                      <div>
                        <h2 className="managerEmail">{row.email}</h2>
                        <p className="managerMeta">Invited {formatInviteDate(row.invitedAt)}</p>
                      </div>
                      <span className={`statusPill statusPill-${row.status}`}>{STATUS_LABELS[row.status]}</span>
                    </div>

                    {isEditing ? (
                      <StoreChecks
                        idPrefix={`edit${row.userId}`}
                        stores={stores}
                        picked={editStores}
                        disabled={savingEdit}
                        onToggle={(storeId) => setEditStores((current) => toggleStore(current, storeId, stores))}
                      />
                    ) : knownStores.length > 0 ? (
                      <ul className="storeChips" aria-label="Stores">
                        {knownStores.map((entry) => (
                          <li key={entry.storeId} className="storeChip">
                            {entry.name}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="noStoresLine">No stores, so they can't see anything yet</p>
                    )}

                    <div className="managerAccess">
                      <div className="managerAccessText">
                        <p className="managerAccessTitle">
                          Admin access <span className={`managerAccessState${row.adminAccess ? " managerAccessOn" : ""}`}>{row.adminAccess ? "On" : "Off"}</span>
                        </p>
                        <p className="fieldHint">
                          {row.adminAccess
                            ? `Since ${row.adminAccessSince ? formatInviteDate(row.adminAccessSince) : "earlier"}. They can approve their own time off, availability and clock times, change their own pay details, and unlock a locked week, at their stores.`
                            : "You decide their own time off, availability and clock times. Turn it on if you want them to decide these themselves."}
                        </p>
                      </div>
                      {pendingAccessId !== row.userId && !isEditing && !isConfirming && !isMakingStaff && (
                        <button type="button" className="secondaryButton" onClick={() => askAccess(row.userId)}>
                          {row.adminAccess ? "Take away admin access" : "Give admin access"}
                        </button>
                      )}
                    </div>
                    {pendingAccessId === row.userId && (
                      <div className="managerAccessAsk">
                        <p>
                          {row.adminAccess
                            ? "Take away admin access? It stops straight away. You go back to deciding their own time off, availability and clock times, and unlocking weeks."
                            : "Give admin access? They will be able to approve their own time off, availability and clock times and change their own pay details, which can change what they are paid, and unlock a locked week, only at the stores they manage. They still can't add or remove stores, or change managers. Everything they do shows on the Activity page."}
                        </p>
                        <div className="requestActions">
                          <button type="button" className="primaryButton" disabled={savingAccess} onClick={() => void confirmAccess(row)}>
                            {savingAccess ? "Saving" : row.adminAccess ? "Yes, take it away" : "Yes, give it"}
                          </button>
                          <button type="button" className="secondaryButton" disabled={savingAccess} onClick={() => setPendingAccessId(null)}>
                            Keep as it is
                          </button>
                        </div>
                      </div>
                    )}

                    {row.status === "missing" && (
                      <p className="fieldHint managerHint">
                        Their sign in was deleted outside Eebra. Remove them, then invite them again if needed.
                      </p>
                    )}

                    {cardProblem?.userId === row.userId && (
                      <p className="bannerProblem" role="alert">
                        {cardProblem.message}
                      </p>
                    )}

                    <div className="managerCardActions">
                      {isConfirming ? (
                        <>
                          <span className="managerConfirmText">
                            {row.worksShifts ? "Remove this manager? They won't be able to sign in at all, not even to see their own shifts." : "Remove this manager?"}
                          </span>
                          <button
                            type="button"
                            className="dangerButtonFilled"
                            disabled={isRemoving}
                            onClick={() => void confirmRemoval(row)}
                          >
                            {isRemoving ? "Removing" : "Yes, remove"}
                          </button>
                          <button
                            type="button"
                            className="secondaryButton"
                            disabled={isRemoving}
                            onClick={() => setPendingRemovalId(null)}
                          >
                            Keep
                          </button>
                        </>
                      ) : isMakingStaff ? (
                        <>
                          <span className="managerConfirmText">Turn them back into staff? They keep their sign in and shifts, and lose every manager page straight away.</span>
                          <button type="button" className="primaryButton" disabled={isRemoving} onClick={() => void confirmStaff(row)}>
                            {isRemoving ? "Saving" : "Yes, make them staff"}
                          </button>
                          <button type="button" className="secondaryButton" disabled={isRemoving} onClick={() => setPendingStaffId(null)}>
                            Keep as manager
                          </button>
                        </>
                      ) : isEditing ? (
                        <>
                          <button
                            type="button"
                            className="primaryButton"
                            disabled={savingEdit}
                            onClick={() => void saveEdit(row.userId)}
                          >
                            {savingEdit ? "Saving" : "Save stores"}
                          </button>
                          <button
                            type="button"
                            className="secondaryButton"
                            disabled={savingEdit}
                            onClick={() => {
                              setEditingId(null);
                              setCardProblem(null);
                            }}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          {row.status === "invited" && (
                            <button type="button" className="secondaryButton" disabled={resendingId !== null} onClick={() => void resend(row)}>
                              {resendingId === row.userId ? "Sending" : "Resend invite"}
                            </button>
                          )}
                          {stores.length > 0 && (
                            <button type="button" className="secondaryButton" onClick={() => startEdit(row)}>
                              Change stores
                            </button>
                          )}
                          <Link className="secondaryButton" to={`/activity?by=${encodeURIComponent(row.userId)}`}>
                            See activity
                          </Link>
                          {row.worksShifts && row.status !== "missing" && (
                            <button type="button" className="secondaryButton" onClick={() => askStaff(row.userId)}>
                              Make staff again
                            </button>
                          )}
                          <button type="button" className="dangerButton" onClick={() => askRemoval(row.userId)}>
                            Remove
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </AppFrame>
  );
}

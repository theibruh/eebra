import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { AppFrame } from "../components/AppFrame";
import {
  createStaffMember,
  fetchStaff,
  fetchStores,
  fetchWhoAmI,
  removeStaffMember,
  updateStaffMember,
  type StaffDetails,
  type StaffView,
  type StoreView,
  type WhoAmIPayload,
} from "../api-client";
import "./stores-page.css";
import "./staff-page.css";

type LoadPhase = "loading" | "ready" | "failed";
type StaffPhase = "idle" | "loading" | "ready" | "failed";

type FormTarget =
  | { kind: "closed" }
  | { kind: "adding" }
  | { kind: "editing"; staffId: string };

interface StaffFormDraft {
  fullName: string;
  dateOfBirth: string;
  positionTitle: string;
  maxWeeklyHours: string;
  classificationLevel: string;
  contactEmail: string;
  contactPhone: string;
}

type DraftKey = keyof StaffFormDraft;

const BLANK_DRAFT: StaffFormDraft = {
  fullName: "",
  dateOfBirth: "",
  positionTitle: "",
  maxWeeklyHours: "",
  classificationLevel: "",
  contactEmail: "",
  contactPhone: "",
};

const MIN_WEEKLY_HOURS = 1;
const MAX_WEEKLY_HOURS = 80;

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function sortByFullName(rows: StaffView[]): StaffView[] {
  return [...rows].sort((left, right) => left.fullName.localeCompare(right.fullName));
}

function ageFromBirthDate(isoDate: string): number {
  const birthYear = Number(isoDate.slice(0, 4));
  const birthMonth = Number(isoDate.slice(5, 7));
  const birthDay = Number(isoDate.slice(8, 10));
  const today = new Date();
  const monthNow = today.getMonth() + 1;
  let years = today.getFullYear() - birthYear;
  if (monthNow < birthMonth || (monthNow === birthMonth && today.getDate() < birthDay)) {
    years -= 1;
  }
  return years;
}

function textOrNull(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function draftFromStaff(row: StaffView): StaffFormDraft {
  return {
    fullName: row.fullName,
    dateOfBirth: row.dateOfBirth,
    positionTitle: row.positionTitle ?? "",
    maxWeeklyHours: row.maxWeeklyHours === null ? "" : String(row.maxWeeklyHours),
    classificationLevel: row.classificationLevel ?? "",
    contactEmail: row.contactEmail ?? "",
    contactPhone: row.contactPhone ?? "",
  };
}

interface FormFieldProps {
  fieldId: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  inputType?: "text" | "date" | "number" | "email" | "tel";
  maxLength?: number;
  hint?: string;
  autoFocus?: boolean;
  min?: string | number;
  max?: string | number;
  step?: string | number;
}

function FormField(props: FormFieldProps) {
  return (
    <div>
      <label className="fieldLabel" htmlFor={props.fieldId}>
        {props.label}
      </label>
      <input
        id={props.fieldId}
        className="textField"
        type={props.inputType ?? "text"}
        value={props.value}
        maxLength={props.maxLength}
        autoFocus={props.autoFocus}
        min={props.min}
        max={props.max}
        step={props.step}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {props.hint && <p className="fieldHint">{props.hint}</p>}
    </div>
  );
}

export function StaffPage() {
  const [loadPhase, setLoadPhase] = useState<LoadPhase>("loading");
  const [loadFailure, setLoadFailure] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [storeOptions, setStoreOptions] = useState<StoreView[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState("");

  const [staffPhase, setStaffPhase] = useState<StaffPhase>("idle");
  const [staffFailure, setStaffFailure] = useState("");
  const [staffAttempt, setStaffAttempt] = useState(0);
  const [staffRows, setStaffRows] = useState<StaffView[]>([]);

  const [formTarget, setFormTarget] = useState<FormTarget>({ kind: "closed" });
  const [draft, setDraft] = useState<StaffFormDraft>(BLANK_DRAFT);
  const [formProblem, setFormProblem] = useState("");
  const [saving, setSaving] = useState(false);

  const [pendingRemovalId, setPendingRemovalId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [rowProblem, setRowProblem] = useState("");

  useEffect(() => {
    let abandoned = false;
    setLoadPhase("loading");

    async function loadProfileAndStores() {
      const who = await fetchWhoAmI();
      if (abandoned) return;
      setProfile(who);
      if (who.role === "owner") {
        const fetchedStores = await fetchStores();
        if (abandoned) return;
        const orderedStores = [...fetchedStores].sort((left, right) => left.name.localeCompare(right.name));
        setStoreOptions(orderedStores);
        setSelectedStoreId((current) => current || orderedStores[0]?.storeId || "");
      }
      setLoadPhase("ready");
    }

    loadProfileAndStores().catch((caught: unknown) => {
      if (abandoned) return;
      setLoadFailure(describeFailure(caught));
      setLoadPhase("failed");
    });

    return () => {
      abandoned = true;
    };
  }, [attemptCount]);

  useEffect(() => {
    if (!selectedStoreId) {
      setStaffPhase("idle");
      setStaffRows([]);
      return;
    }
    let abandoned = false;
    setStaffPhase("loading");
    setStaffRows([]);

    fetchStaff(selectedStoreId)
      .then((fetched) => {
        if (abandoned) return;
        setStaffRows(sortByFullName(fetched));
        setStaffPhase("ready");
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setStaffFailure(describeFailure(caught));
        setStaffPhase("failed");
      });

    return () => {
      abandoned = true;
    };
  }, [selectedStoreId, staffAttempt]);

  function setDraftField(key: DraftKey, nextValue: string) {
    setDraft((current) => ({ ...current, [key]: nextValue }));
  }

  function closeForm() {
    setFormTarget({ kind: "closed" });
    setDraft(BLANK_DRAFT);
    setFormProblem("");
  }

  function openAddForm() {
    setPendingRemovalId(null);
    setRowProblem("");
    setDraft(BLANK_DRAFT);
    setFormProblem("");
    setFormTarget({ kind: "adding" });
  }

  function openEditForm(row: StaffView) {
    setPendingRemovalId(null);
    setRowProblem("");
    setDraft(draftFromStaff(row));
    setFormProblem("");
    setFormTarget({ kind: "editing", staffId: row.staffId });
  }

  function chooseStore(nextStoreId: string) {
    closeForm();
    setPendingRemovalId(null);
    setRowProblem("");
    setSelectedStoreId(nextStoreId);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!selectedStoreId) return;

    const cleanName = draft.fullName.trim();
    if (cleanName.length === 0) {
      setFormProblem("Give the staff member a name.");
      return;
    }
    if (draft.dateOfBirth === "") {
      setFormProblem("Date of birth is needed to work out their pay rate.");
      return;
    }

    let hoursValue: number | null = null;
    const hoursText = draft.maxWeeklyHours.trim();
    if (hoursText !== "") {
      hoursValue = Number(hoursText);
      if (!Number.isFinite(hoursValue) || hoursValue < MIN_WEEKLY_HOURS || hoursValue > MAX_WEEKLY_HOURS) {
        setFormProblem(`Max weekly hours must be between ${MIN_WEEKLY_HOURS} and ${MAX_WEEKLY_HOURS}.`);
        return;
      }
    }

    const details: StaffDetails = {
      fullName: cleanName,
      dateOfBirth: draft.dateOfBirth,
      positionTitle: textOrNull(draft.positionTitle),
      maxWeeklyHours: hoursValue,
      classificationLevel: textOrNull(draft.classificationLevel),
      contactEmail: textOrNull(draft.contactEmail),
      contactPhone: textOrNull(draft.contactPhone),
    };

    setSaving(true);
    setFormProblem("");
    try {
      if (formTarget.kind === "editing") {
        const changed = await updateStaffMember(selectedStoreId, formTarget.staffId, details);
        setStaffRows((current) =>
          sortByFullName(current.map((row) => (row.staffId === changed.staffId ? changed : row))),
        );
      } else if (formTarget.kind === "adding") {
        const made = await createStaffMember(selectedStoreId, details);
        setStaffRows((current) => sortByFullName([...current, made]));
      }
      closeForm();
    } catch (caught) {
      setFormProblem(describeFailure(caught));
    } finally {
      setSaving(false);
    }
  }

  async function confirmRemoval(staffId: string) {
    if (!selectedStoreId) return;
    setRemovingId(staffId);
    setRowProblem("");
    try {
      await removeStaffMember(selectedStoreId, staffId);
      setStaffRows((current) => current.filter((row) => row.staffId !== staffId));
      setPendingRemovalId(null);
    } catch (caught) {
      setRowProblem(describeFailure(caught));
    } finally {
      setRemovingId(null);
    }
  }

  const isOwner = profile?.role === "owner";
  const initials = profile ? profile.email.slice(0, 2).toUpperCase() : "";
  const chosenStore = storeOptions.find((option) => option.storeId === selectedStoreId);
  let subtitle = "Loading your staff";
  if (loadPhase === "ready" && !isOwner) {
    subtitle = "Staff management";
  } else if (loadPhase === "ready" && chosenStore && staffPhase === "ready") {
    subtitle = `${staffRows.length} at ${chosenStore.name}`;
  } else if (loadPhase === "ready" && storeOptions.length === 0) {
    subtitle = "No stores yet";
  }

  const formIsOpen = formTarget.kind !== "closed";
  const todayIso = new Date().toISOString().slice(0, 10);

  return (
    <AppFrame activeLabel="Staff" title="Staff" subtitle={subtitle} initials={initials}>
      {loadPhase === "loading" && <p>Loading your staff</p>}

      {loadPhase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load staff</h2>
          <p>{loadFailure}</p>
          <button type="button" className="secondaryButton" onClick={() => setAttemptCount((n) => n + 1)}>
            Try again
          </button>
        </section>
      )}

      {loadPhase === "ready" && !isOwner && (
        <section className="readCard">
          <h2 className="cardTitle">Not available here yet</h2>
          <p>Staff management for manager accounts is coming soon. For now it is available to owners.</p>
        </section>
      )}

      {loadPhase === "ready" && isOwner && storeOptions.length === 0 && (
        <section className="readCard">
          <h2 className="cardTitle">Add a store first</h2>
          <p>Staff belong to a store, so create your first store before adding people.</p>
          <p>
            <Link className="primaryButton" to="/stores">
              Go to stores
            </Link>
          </p>
        </section>
      )}

      {loadPhase === "ready" && isOwner && storeOptions.length > 0 && (
        <>
          <div className="staffPicker">
            <label className="fieldLabel" htmlFor="staffStoreSelect">
              Store
            </label>
            <select
              id="staffStoreSelect"
              className="textField"
              value={selectedStoreId}
              onChange={(event) => chooseStore(event.target.value)}
            >
              {storeOptions.map((option) => (
                <option key={option.storeId} value={option.storeId}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>

          {staffPhase === "loading" && <p>Loading staff</p>}

          {staffPhase === "failed" && (
            <section className="readCard problemCard" role="alert">
              <h2 className="cardTitle">Could not load staff for this store</h2>
              <p>{staffFailure}</p>
              <button type="button" className="secondaryButton" onClick={() => setStaffAttempt((n) => n + 1)}>
                Try again
              </button>
            </section>
          )}

          {staffPhase === "ready" && (
            <>
              {!formIsOpen && (
                <div className="storeToolbar">
                  <button type="button" className="primaryButton" onClick={openAddForm}>
                    Add staff member
                  </button>
                </div>
              )}

              {formIsOpen && (
                <form className="staffFormCard" onSubmit={(event) => void handleSubmit(event)} noValidate>
                  <h2 className="cardTitle">
                    {formTarget.kind === "editing" ? "Edit staff member" : "Add a staff member"}
                  </h2>
                  {formProblem && (
                    <p className="bannerProblem" role="alert">
                      {formProblem}
                    </p>
                  )}
                  <div className="staffFormGrid">
                    <FormField
                      fieldId="staffFullName"
                      label="Full name"
                      value={draft.fullName}
                      maxLength={80}
                      autoFocus
                      onChange={(next) => setDraftField("fullName", next)}
                    />
                    <FormField
                      fieldId="staffBirthDate"
                      label="Date of birth"
                      inputType="date"
                      value={draft.dateOfBirth}
                      max={todayIso}
                      hint="Used to work out the correct pay rate."
                      onChange={(next) => setDraftField("dateOfBirth", next)}
                    />
                    <FormField
                      fieldId="staffPosition"
                      label="Position title (optional)"
                      value={draft.positionTitle}
                      maxLength={60}
                      onChange={(next) => setDraftField("positionTitle", next)}
                    />
                    <FormField
                      fieldId="staffLevel"
                      label="Award classification level (optional)"
                      value={draft.classificationLevel}
                      maxLength={40}
                      onChange={(next) => setDraftField("classificationLevel", next)}
                    />
                    <FormField
                      fieldId="staffMaxHours"
                      label="Max weekly hours (optional)"
                      inputType="number"
                      value={draft.maxWeeklyHours}
                      min={MIN_WEEKLY_HOURS}
                      max={MAX_WEEKLY_HOURS}
                      step={0.5}
                      onChange={(next) => setDraftField("maxWeeklyHours", next)}
                    />
                    <FormField
                      fieldId="staffEmail"
                      label="Contact email (optional)"
                      inputType="email"
                      value={draft.contactEmail}
                      maxLength={120}
                      onChange={(next) => setDraftField("contactEmail", next)}
                    />
                    <FormField
                      fieldId="staffPhone"
                      label="Contact phone (optional)"
                      inputType="tel"
                      value={draft.contactPhone}
                      maxLength={30}
                      onChange={(next) => setDraftField("contactPhone", next)}
                    />
                  </div>
                  <div className="storeFormActions">
                    <button type="submit" className="primaryButton" disabled={saving}>
                      {saving ? "Saving" : formTarget.kind === "editing" ? "Save changes" : "Add staff member"}
                    </button>
                    <button type="button" className="secondaryButton" onClick={closeForm} disabled={saving}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {rowProblem && (
                <p className="bannerProblem" role="alert">
                  {rowProblem}
                </p>
              )}

              {staffRows.length === 0 && !formIsOpen && (
                <section className="readCard">
                  <h2 className="cardTitle">No staff yet</h2>
                  <p>Add the people who work at this store so they can be rostered.</p>
                </section>
              )}

              {staffRows.length > 0 && (
                <div className="storeTableScroller">
                  <table className="storeTable staffTable">
                    <thead>
                      <tr>
                        <th scope="col">Name</th>
                        <th scope="col">Position</th>
                        <th scope="col">Level</th>
                        <th scope="col">Age</th>
                        <th scope="col">Max hours</th>
                        <th scope="col">Contact</th>
                        <th scope="col">
                          <span className="visuallyHidden">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {staffRows.map((row) => (
                        <tr key={row.staffId}>
                          <td className="storeNameCell">{row.fullName}</td>
                          <td className={row.positionTitle ? undefined : "storeMutedCell"}>
                            {row.positionTitle ?? "Not set"}
                          </td>
                          <td className={row.classificationLevel ? undefined : "storeMutedCell"}>
                            {row.classificationLevel ?? "Not set"}
                          </td>
                          <td className="storeDateCell">{ageFromBirthDate(row.dateOfBirth)}</td>
                          <td className={row.maxWeeklyHours === null ? "storeMutedCell storeDateCell" : "storeDateCell"}>
                            {row.maxWeeklyHours === null ? "No cap" : row.maxWeeklyHours}
                          </td>
                          <td>
                            {row.contactEmail || row.contactPhone ? (
                              <div className="staffContactCell">
                                {row.contactEmail && <span>{row.contactEmail}</span>}
                                {row.contactPhone && <span>{row.contactPhone}</span>}
                              </div>
                            ) : (
                              <span className="storeMutedCell">No contact details</span>
                            )}
                          </td>
                          <td>
                            <div className="storeRowActions">
                              {pendingRemovalId === row.staffId ? (
                                <>
                                  <span>Delete this person?</span>
                                  <button
                                    type="button"
                                    className="dangerButtonFilled"
                                    disabled={removingId === row.staffId}
                                    onClick={() => void confirmRemoval(row.staffId)}
                                  >
                                    {removingId === row.staffId ? "Deleting" : "Yes, delete"}
                                  </button>
                                  <button
                                    type="button"
                                    className="secondaryButton"
                                    disabled={removingId === row.staffId}
                                    onClick={() => setPendingRemovalId(null)}
                                  >
                                    Keep
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button type="button" className="secondaryButton" onClick={() => openEditForm(row)}>
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    className="dangerButton"
                                    onClick={() => {
                                      setRowProblem("");
                                      setPendingRemovalId(row.staffId);
                                    }}
                                  >
                                    Delete
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </>
      )}
    </AppFrame>
  );
}
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { formatClockTime, measureShift } from "@eebra/core/shift-math";
import { AppFrame } from "../components/AppFrame";
import {
  createShiftTemplate,
  fetchShiftTemplates,
  fetchStores,
  fetchWhoAmI,
  removeShiftTemplate,
  updateShiftTemplate,
  type ShiftTemplateDetails,
  type ShiftTemplateView,
  type StoreView,
  type WhoAmIPayload,
} from "../api-client";
import "./stores-page.css";
import "./shift-templates-page.css";

type LoadPhase = "loading" | "ready" | "failed";
type TemplatePhase = "idle" | "loading" | "ready" | "failed";

type FormTarget =
  | { kind: "closed" }
  | { kind: "adding" }
  | { kind: "editing"; templateId: string };

interface TemplateFormDraft {
  name: string;
  startTime: string;
  endTime: string;
  unpaidBreakMinutes: string;
}

type DraftKey = keyof TemplateFormDraft;

const BLANK_DRAFT: TemplateFormDraft = {
  name: "",
  startTime: "",
  endTime: "",
  unpaidBreakMinutes: "",
};

const NAME_CEILING = 60;
const BREAK_CEILING = 120;

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function sortTemplates(rows: ShiftTemplateView[]): ShiftTemplateView[] {
  return [...rows].sort(
    (left, right) => left.startTime.localeCompare(right.startTime) || left.name.localeCompare(right.name),
  );
}

function formatDuration(totalMinutes: number): string {
  const hoursPart = Math.floor(totalMinutes / 60);
  const minutesPart = totalMinutes % 60;
  if (hoursPart === 0) return `${minutesPart}m`;
  if (minutesPart === 0) return `${hoursPart}h`;
  return `${hoursPart}h ${minutesPart}m`;
}

// A blank break box means no break. Returns null when the text is not a valid whole number of minutes.
function readBreakMinutes(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return 0;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > BREAK_CEILING) return null;
  return parsed;
}

function draftFromTemplate(row: ShiftTemplateView): TemplateFormDraft {
  return {
    name: row.name,
    startTime: row.startTime,
    endTime: row.endTime,
    unpaidBreakMinutes: String(row.unpaidBreakMinutes),
  };
}

interface LabeledInputProps {
  fieldId: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  inputType?: "text" | "time" | "number";
  maxLength?: number;
  hint?: string;
  autoFocus?: boolean;
  min?: number;
  max?: number;
  step?: number;
}

function LabeledInput(props: LabeledInputProps) {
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

export function ShiftTemplatesPage() {
  const [loadPhase, setLoadPhase] = useState<LoadPhase>("loading");
  const [loadFailure, setLoadFailure] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [storeOptions, setStoreOptions] = useState<StoreView[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState("");

  const [templatePhase, setTemplatePhase] = useState<TemplatePhase>("idle");
  const [templateFailure, setTemplateFailure] = useState("");
  const [templateAttempt, setTemplateAttempt] = useState(0);
  const [templateRows, setTemplateRows] = useState<ShiftTemplateView[]>([]);

  const [formTarget, setFormTarget] = useState<FormTarget>({ kind: "closed" });
  const [draft, setDraft] = useState<TemplateFormDraft>(BLANK_DRAFT);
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
      setTemplatePhase("idle");
      setTemplateRows([]);
      return;
    }
    let abandoned = false;
    setTemplatePhase("loading");
    setTemplateRows([]);

    fetchShiftTemplates(selectedStoreId)
      .then((fetched) => {
        if (abandoned) return;
        setTemplateRows(sortTemplates(fetched));
        setTemplatePhase("ready");
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setTemplateFailure(describeFailure(caught));
        setTemplatePhase("failed");
      });

    return () => {
      abandoned = true;
    };
  }, [selectedStoreId, templateAttempt]);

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

  function openEditForm(row: ShiftTemplateView) {
    setPendingRemovalId(null);
    setRowProblem("");
    setDraft(draftFromTemplate(row));
    setFormProblem("");
    setFormTarget({ kind: "editing", templateId: row.templateId });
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

    const cleanName = draft.name.trim();
    if (cleanName.length === 0) {
      setFormProblem("Give the shift a name.");
      return;
    }
    if (draft.startTime === "" || draft.endTime === "") {
      setFormProblem("Choose a start time and an end time.");
      return;
    }
    if (draft.startTime === draft.endTime) {
      setFormProblem("The start and end times must be different.");
      return;
    }
    const breakMinutes = readBreakMinutes(draft.unpaidBreakMinutes);
    if (breakMinutes === null) {
      setFormProblem(`The unpaid break must be a whole number of minutes from 0 to ${BREAK_CEILING}.`);
      return;
    }
    const span = measureShift(draft.startTime, draft.endTime, breakMinutes);
    if (breakMinutes >= span.grossMinutes) {
      setFormProblem("The unpaid break must be shorter than the shift.");
      return;
    }

    const details: ShiftTemplateDetails = {
      name: cleanName,
      startTime: draft.startTime,
      endTime: draft.endTime,
      unpaidBreakMinutes: breakMinutes,
    };

    setSaving(true);
    setFormProblem("");
    try {
      if (formTarget.kind === "editing") {
        const changed = await updateShiftTemplate(selectedStoreId, formTarget.templateId, details);
        setTemplateRows((current) =>
          sortTemplates(current.map((row) => (row.templateId === changed.templateId ? changed : row))),
        );
      } else if (formTarget.kind === "adding") {
        const made = await createShiftTemplate(selectedStoreId, details);
        setTemplateRows((current) => sortTemplates([...current, made]));
      }
      closeForm();
    } catch (caught) {
      setFormProblem(describeFailure(caught));
    } finally {
      setSaving(false);
    }
  }

  async function confirmRemoval(templateId: string) {
    if (!selectedStoreId) return;
    setRemovingId(templateId);
    setRowProblem("");
    try {
      await removeShiftTemplate(selectedStoreId, templateId);
      setTemplateRows((current) => current.filter((row) => row.templateId !== templateId));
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
  let subtitle = "Loading your shifts";
  if (loadPhase === "ready" && !isOwner) {
    subtitle = "Shift templates";
  } else if (loadPhase === "ready" && chosenStore && templatePhase === "ready") {
    const count = templateRows.length;
    subtitle = `${count === 1 ? "1 shift" : `${count} shifts`} at ${chosenStore.name}`;
  } else if (loadPhase === "ready" && storeOptions.length === 0) {
    subtitle = "No stores yet";
  }

  const formIsOpen = formTarget.kind !== "closed";

  // Live preview inside the form, using the same shift maths as the server
  const previewBreak = readBreakMinutes(draft.unpaidBreakMinutes);
  const previewSpan =
    draft.startTime !== "" && draft.endTime !== "" && draft.startTime !== draft.endTime && previewBreak !== null
      ? measureShift(draft.startTime, draft.endTime, previewBreak)
      : null;

  return (
    <AppFrame activeLabel="Shifts" title="Shifts" subtitle={subtitle} initials={initials}>
      {loadPhase === "loading" && <p>Loading your shifts</p>}

      {loadPhase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load shifts</h2>
          <p>{loadFailure}</p>
          <button type="button" className="secondaryButton" onClick={() => setAttemptCount((n) => n + 1)}>
            Try again
          </button>
        </section>
      )}

      {loadPhase === "ready" && !isOwner && (
        <section className="readCard">
          <h2 className="cardTitle">Not available here yet</h2>
          <p>Shift templates for manager accounts are coming soon. For now they are available to owners.</p>
        </section>
      )}

      {loadPhase === "ready" && isOwner && storeOptions.length === 0 && (
        <section className="readCard">
          <h2 className="cardTitle">Add a store first</h2>
          <p>Shift templates belong to a store, so create your first store before adding shifts.</p>
          <p>
            <Link className="primaryButton" to="/stores">
              Go to stores
            </Link>
          </p>
        </section>
      )}

      {loadPhase === "ready" && isOwner && storeOptions.length > 0 && (
        <>
          <div className="shiftPicker">
            <label className="fieldLabel" htmlFor="shiftStoreSelect">
              Store
            </label>
            <select
              id="shiftStoreSelect"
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

          {templatePhase === "loading" && <p>Loading shifts</p>}

          {templatePhase === "failed" && (
            <section className="readCard problemCard" role="alert">
              <h2 className="cardTitle">Could not load shifts for this store</h2>
              <p>{templateFailure}</p>
              <button type="button" className="secondaryButton" onClick={() => setTemplateAttempt((n) => n + 1)}>
                Try again
              </button>
            </section>
          )}

          {templatePhase === "ready" && (
            <>
              {!formIsOpen && (
                <div className="storeToolbar">
                  <button type="button" className="primaryButton" onClick={openAddForm}>
                    Add shift
                  </button>
                </div>
              )}

              {formIsOpen && (
                <form className="shiftFormCard" onSubmit={(event) => void handleSubmit(event)} noValidate>
                  <h2 className="cardTitle">{formTarget.kind === "editing" ? "Edit shift" : "Add a shift"}</h2>
                  {formProblem && (
                    <p className="bannerProblem" role="alert">
                      {formProblem}
                    </p>
                  )}
                  <div className="shiftFormGrid">
                    <LabeledInput
                      fieldId="shiftName"
                      label="Shift name"
                      value={draft.name}
                      maxLength={NAME_CEILING}
                      autoFocus
                      hint="For example Open, Mid or Close."
                      onChange={(next) => setDraftField("name", next)}
                    />
                    <LabeledInput
                      fieldId="shiftStart"
                      label="Start time"
                      inputType="time"
                      value={draft.startTime}
                      onChange={(next) => setDraftField("startTime", next)}
                    />
                    <LabeledInput
                      fieldId="shiftEnd"
                      label="End time"
                      inputType="time"
                      value={draft.endTime}
                      hint="An end time earlier than the start means the shift runs past midnight."
                      onChange={(next) => setDraftField("endTime", next)}
                    />
                    <LabeledInput
                      fieldId="shiftBreak"
                      label="Unpaid break in minutes"
                      inputType="number"
                      value={draft.unpaidBreakMinutes}
                      min={0}
                      max={BREAK_CEILING}
                      step={5}
                      hint="Leave blank for no unpaid break."
                      onChange={(next) => setDraftField("unpaidBreakMinutes", next)}
                    />
                  </div>
                  {previewSpan && (
                    <p className="shiftPreview">
                      {formatDuration(previewSpan.paidMinutes)} paid, {previewSpan.period} shift
                      {previewSpan.crossesMidnight ? ", runs past midnight" : ""}
                    </p>
                  )}
                  <div className="storeFormActions">
                    <button type="submit" className="primaryButton" disabled={saving}>
                      {saving ? "Saving" : formTarget.kind === "editing" ? "Save changes" : "Add shift"}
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

              {templateRows.length === 0 && !formIsOpen && (
                <section className="readCard">
                  <h2 className="cardTitle">No shifts yet</h2>
                  <p>Add the shift patterns this store uses, such as Open and Close, to build rosters faster.</p>
                </section>
              )}

              {templateRows.length > 0 && (
                <div className="storeTableScroller">
                  <table className="storeTable shiftTable">
                    <thead>
                      <tr>
                        <th scope="col">Shift</th>
                        <th scope="col">Time</th>
                        <th scope="col">Break</th>
                        <th scope="col">Paid hours</th>
                        <th scope="col">
                          <span className="visuallyHidden">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {templateRows.map((row) => (
                        <tr key={row.templateId}>
                          <td>
                            <div className="shiftNameCell">
                              <span className={`shiftChip ${row.period === "AM" ? "shiftChipAm" : "shiftChipPm"}`}>
                                {row.period}
                              </span>
                              <span>{row.name}</span>
                            </div>
                          </td>
                          <td className="storeDateCell">
                            {formatClockTime(row.startTime)} to {formatClockTime(row.endTime)}
                            {row.crossesMidnight ? " (next day)" : ""}
                          </td>
                          <td className={row.unpaidBreakMinutes === 0 ? "storeMutedCell" : undefined}>
                            {row.unpaidBreakMinutes === 0 ? "No break" : `${row.unpaidBreakMinutes} min unpaid`}
                          </td>
                          <td className="storeDateCell">{formatDuration(row.paidMinutes)}</td>
                          <td>
                            <div className="storeRowActions">
                              {pendingRemovalId === row.templateId ? (
                                <>
                                  <span>Delete this shift?</span>
                                  <button
                                    type="button"
                                    className="dangerButtonFilled"
                                    disabled={removingId === row.templateId}
                                    onClick={() => void confirmRemoval(row.templateId)}
                                  >
                                    {removingId === row.templateId ? "Deleting" : "Yes, delete"}
                                  </button>
                                  <button
                                    type="button"
                                    className="secondaryButton"
                                    disabled={removingId === row.templateId}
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
                                      setPendingRemovalId(row.templateId);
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
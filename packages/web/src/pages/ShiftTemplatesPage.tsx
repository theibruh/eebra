import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { formatClockTime, formatDuration, measureShift } from "@eebra/core/shift-math";
import { AppFrame } from "../components/AppFrame";
import { OwnerContact } from "../components/OwnerContact";
import { StorePicker } from "../components/StorePicker";
import { useOwnerStores } from "../hooks/use-owner-stores";
import { usePageTip } from "../hooks/use-first-tip";
import { FirstTimeTip } from "../components/FirstTimeTip";
import {
  createShiftTemplate,
  fetchShiftTemplates,
  removeShiftTemplate,
  updateShiftTemplate,
  type ShiftTemplateDetails,
  type ShiftTemplateView,
} from "../api-client";
import { FormField } from "../components/FormField";
import { TapList, useBackToRow } from "../components/TapList";
import { usePhoneLayout } from "../hooks/use-phone-layout";
import "./stores-page.css";
import "./shift-templates-page.css";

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

export function ShiftTemplatesPage() {
  const { phase, failure, profile, isOwner, canManage, stores, selectedStoreId, pickStore, retry } =
    useOwnerStores();

  // Links such as /shifts?store=ID open on that store. Then the address is cleared so the picker works as normal.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    if (phase !== "ready") return;
    const linkStoreId = searchParams.get("store");
    if (!linkStoreId) return;
    if (stores.some((option) => option.storeId === linkStoreId)) pickStore(linkStoreId);
    setSearchParams({}, { replace: true });
  }, [phase, stores, searchParams, pickStore, setSearchParams]);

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
    if (shiftPushedRef.current) {
      shiftPushedRef.current = false;
      window.history.back();
    }
  }

  // On a phone the form takes the list's place, so it gets its own address (?shift=ID) and the back button returns
  // to the list
  const openShiftId = searchParams.get("shift");
  const shiftPushedRef = useRef(false);
  function openShift(row: ShiftTemplateView) {
    shiftPushedRef.current = true;
    setSearchParams({ shift: row.templateId });
    openEditForm(row);
    window.scrollTo(0, 0);
  }
  useBackToRow(openShiftId, () => {
    shiftPushedRef.current = false;
    if (formTarget.kind === "editing") closeForm();
  });
  // After a refresh, or the forward button, there is no form to go with the address
  useEffect(() => {
    if (openShiftId && !shiftPushedRef.current) setSearchParams({}, { replace: true });
  }, [openShiftId, setSearchParams]);
  // The form on screen now, for a save or a delete that lands after someone has moved on
  const formOnScreen = useRef(formTarget);
  formOnScreen.current = formTarget;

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
    pickStore(nextStoreId);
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

    const target = formTarget;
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
      if (formOnScreen.current === target) closeForm();
    } catch (caught) {
      if (formOnScreen.current === target) setFormProblem(describeFailure(caught));
      else setRowProblem(`Your changes to ${cleanName} weren't saved. ${describeFailure(caught)}`);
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
      if (formOnScreen.current.kind === "editing" && formOnScreen.current.templateId === templateId) closeForm();
    } catch (caught) {
      setRowProblem(describeFailure(caught));
    } finally {
      setRemovingId(null);
    }
  }

  const chosenStore = stores.find((option) => option.storeId === selectedStoreId);

  // The header line stays quiet while loading, so the page only says "Loading" once, in the body
  let subtitle = "";
  if (phase === "ready" && !canManage) {
    subtitle = "Shift templates";
  } else if (phase === "ready" && stores.length === 0) {
    subtitle = "No stores yet";
  } else if (phase === "ready" && chosenStore && templatePhase === "ready") {
    const count = templateRows.length;
    subtitle = `${count === 1 ? "1 shift" : `${count} shifts`} at ${chosenStore.name}`;
  }

  const formIsOpen = formTarget.kind !== "closed";
  const editingId = formTarget.kind === "editing" ? formTarget.templateId : null;
  const phoneLayout = usePhoneLayout();
  const tip = usePageTip(canManage ? profile : null, [
    { id: "shiftsFirstShift", when: templatePhase === "ready" && templateRows.length > 0 && !formIsOpen },
  ]);

  // Live preview inside the form, using the same shift maths as the server
  const previewBreak = readBreakMinutes(draft.unpaidBreakMinutes);
  const previewSpan =
    draft.startTime !== "" && draft.endTime !== "" && draft.startTime !== draft.endTime && previewBreak !== null
      ? measureShift(draft.startTime, draft.endTime, previewBreak)
      : null;

  // Delete, then Yes or Keep. In the table's last column, and under the form on a phone.
  function renderDelete(templateId: string) {
    const busy = removingId === templateId;
    if (pendingRemovalId !== templateId) {
      return (
        <button
          type="button"
          className="dangerButton"
          disabled={saving}
          onClick={() => {
            setRowProblem("");
            setPendingRemovalId(templateId);
          }}
        >
          {phoneLayout ? "Delete this shift" : "Delete"}
        </button>
      );
    }
    return (
      <>
        <span>Delete this shift? Shifts already on a roster stay. Anyone with it as a standing shift will need a new one.</span>
        <button type="button" className="dangerButtonFilled" disabled={busy || saving} onClick={() => void confirmRemoval(templateId)}>
          {busy ? "Deleting" : "Yes, delete"}
        </button>
        <button type="button" className="secondaryButton" disabled={busy} onClick={() => setPendingRemovalId(null)}>
          Keep
        </button>
      </>
    );
  }

  return (
    <AppFrame activeLabel="Shifts" title="Shift templates" subtitle={subtitle} profile={profile}>
      {phase === "loading" && <p>Loading your shifts</p>}

      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load shifts</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}

      {phase === "ready" && !canManage && (
        <section className="readCard">
          <h2 className="cardTitle">Not available</h2>
          <p>Only owners and managers can manage shift templates.</p>
        </section>
      )}

      {phase === "ready" && canManage && !isOwner && stores.length === 0 && (
        <section className="readCard">
          <h2 className="cardTitle">No stores yet</h2>
          <p>
            The owner hasn't given you any stores to manage.{" "}
            <OwnerContact ownerEmail={profile?.ownerEmail} task="to add you to a store" />.
          </p>
        </section>
      )}

      {phase === "ready" && isOwner && stores.length === 0 && (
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

      {phase === "ready" && canManage && stores.length > 0 && (
        <>
          <div className="pageToolbar">
            <StorePicker fieldId="shiftStoreSelect" stores={stores} value={selectedStoreId} onChange={chooseStore} />
            {templatePhase === "ready" && !formIsOpen && (
              <div className="pageToolbarActions">
                {templateRows.length > 0 && (
                  <Link className="secondaryButton" to={`/roster?store=${selectedStoreId}`}>
                    Go to roster
                  </Link>
                )}
                <button type="button" className="primaryButton" onClick={openAddForm}>
                  Add shift
                </button>
              </div>
            )}
          </div>

          {(templatePhase === "loading" || templatePhase === "idle") && <p>Loading your shifts</p>}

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
              {formIsOpen && (
                <form className="shiftFormCard" onSubmit={(event) => void handleSubmit(event)} noValidate>
                  <h2 className="cardTitle">{formTarget.kind === "editing" ? "Edit shift" : "Add a shift"}</h2>
                  {formProblem && (
                    <p className="bannerProblem" role="alert">
                      {formProblem}
                    </p>
                  )}
                  <div className="shiftFormGrid">
                    <FormField
                      fieldId="shiftName"
                      label="Shift name"
                      value={draft.name}
                      maxLength={NAME_CEILING}
                      autoFocus
                      hint="For example Open, Mid or Close."
                      onChange={(next) => setDraftField("name", next)}
                    />
                    <FormField
                      fieldId="shiftStart"
                      label="Start time"
                      inputType="time"
                      value={draft.startTime}
                      onChange={(next) => setDraftField("startTime", next)}
                    />
                    <FormField
                      fieldId="shiftEnd"
                      label="End time"
                      inputType="time"
                      value={draft.endTime}
                      hint="An end time earlier than the start means the shift runs past midnight."
                      onChange={(next) => setDraftField("endTime", next)}
                    />
                    <FormField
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
                    <button type="submit" className="primaryButton" disabled={saving || removingId !== null}>
                      {saving ? "Saving" : formTarget.kind === "editing" ? "Save changes" : "Add shift"}
                    </button>
                    <button type="button" className="secondaryButton" onClick={closeForm} disabled={saving || removingId !== null}>
                      Cancel
                    </button>
                  </div>
                  {editingId !== null && phoneLayout && (
                    <div className="shiftFormDelete">
                      <div className="storeRowActions">{renderDelete(editingId)}</div>
                      {rowProblem && (
                        <p className="bannerProblem" role="alert">
                          {rowProblem}
                        </p>
                      )}
                    </div>
                  )}
                </form>
              )}

              {rowProblem && !(phoneLayout && formIsOpen) && (
                <p className="bannerProblem" role="alert">
                  {rowProblem}
                </p>
              )}

              {templateRows.length === 0 && !formIsOpen && (
                <section className="readCard">
                  <h2 className="cardTitle">No shifts yet</h2>
                  <p>Add the shifts this store uses, such as Open and Close. You then pick them on the roster for each person and day.</p>
                </section>
              )}

              {tip.tipId === "shiftsFirstShift" && (
                <FirstTimeTip again={tip.again} onDismiss={tip.dismiss}>
                  These shifts are the choices on the roster. Editing one later changes new roster shifts only, not ones already given out
                </FirstTimeTip>
              )}

              {templateRows.length > 0 && phoneLayout && !formIsOpen && (
                <TapList
                  rows={templateRows.map((row) => ({
                    key: row.templateId,
                    lead: <span className={`shiftChip ${row.period === "AM" ? "shiftChipAm" : "shiftChipPm"}`}>{row.period}</span>,
                    title: row.name,
                    summary: (
                      <>
                        {formatClockTime(row.startTime)} to {formatClockTime(row.endTime)}
                        {row.crossesMidnight ? " (next day)" : ""}
                        <br />
                        {formatDuration(row.paidMinutes)} paid, {row.unpaidBreakMinutes === 0 ? "no break" : `${row.unpaidBreakMinutes} min unpaid break`}
                      </>
                    ),
                    onOpen: () => openShift(row),
                  }))}
                />
              )}

              {templateRows.length > 0 && !phoneLayout && (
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
                              {pendingRemovalId !== row.templateId && (
                                <button type="button" className="secondaryButton" onClick={() => openEditForm(row)}>
                                  Edit
                                </button>
                              )}
                              {renderDelete(row.templateId)}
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
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { formatClockTime, formatDuration, measureShift } from "@eebra/core/shift-math";
import { breakLines, unpaidMinutesOf } from "@eebra/core/shift-breaks";
import { BreaksFields, breakRowsOf, readBreakRows, type BreakRow } from "../components/BreaksFields";
import { AppFrame } from "../components/AppFrame";
import { NoStoresYet } from "../components/NoStoresYet";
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
import { AreaSelect } from "../components/AreaFields";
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
  breaks: BreakRow[];
  areaId: string | null;
}

type DraftKey = Exclude<keyof TemplateFormDraft, "breaks" | "areaId">;

const BLANK_DRAFT: TemplateFormDraft = {
  name: "",
  startTime: "",
  endTime: "",
  breaks: [],
  areaId: null,
};

const NAME_CEILING = 60;

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function sortTemplates(rows: ShiftTemplateView[]): ShiftTemplateView[] {
  return [...rows].sort(
    (left, right) => left.startTime.localeCompare(right.startTime) || left.name.localeCompare(right.name),
  );
}

function draftFromTemplate(row: ShiftTemplateView): TemplateFormDraft {
  return {
    name: row.name,
    startTime: row.startTime,
    endTime: row.endTime,
    breaks: breakRowsOf(row),
    areaId: row.areaId,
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

  const areaName = (areaId: string) => chosenStore?.areas.find((area) => area.areaId === areaId)?.name;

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
  const shownStoreId = useRef(selectedStoreId);
  shownStoreId.current = selectedStoreId;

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
    const reading = readBreakRows(draft.breaks, draft.startTime, draft.endTime);
    if (!reading.ok) {
      setFormProblem(reading.message);
      return;
    }

    const details: ShiftTemplateDetails = {
      name: cleanName,
      startTime: draft.startTime,
      endTime: draft.endTime,
      breaks: reading.breaks,
      areaId: draft.areaId,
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
        // Another store may be on screen by now, and its list must not show this shift
        if (shownStoreId.current === selectedStoreId) {
          setTemplateRows((current) => sortTemplates([...current.filter((row) => row.templateId !== made.templateId), made]));
        }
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
    subtitle = "";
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
  const previewBreaks = readBreakRows(draft.breaks, draft.startTime, draft.endTime);
  const previewSpan =
    draft.startTime !== "" && draft.endTime !== "" && draft.startTime !== draft.endTime && previewBreaks.ok
      ? measureShift(draft.startTime, draft.endTime, unpaidMinutesOf(previewBreaks.breaks))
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
    <AppFrame activeLabel="Shifts" title="Shifts" subtitle={subtitle} profile={profile}>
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
          <p>Only owners and managers can change the shifts.</p>
        </section>
      )}

      {phase === "ready" && canManage && stores.length === 0 && <NoStoresYet isOwner={isOwner} ownerEmail={profile?.ownerEmail} why="Each store has its own shifts, such as Open and Close." />}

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
                    <AreaSelect
                      fieldId="shiftArea"
                      areas={chosenStore?.areas ?? []}
                      value={draft.areaId}
                      disabled={saving}
                      hint="Shifts made from this one start in this area. You can change it on the Roster."
                      onChange={(areaId) => setDraft((current) => ({ ...current, areaId }))}
                    />
                  </div>
                  <BreaksFields
                    idPrefix="shiftBreaks"
                    rows={draft.breaks}
                    onRows={(breaks) => setDraft((current) => ({ ...current, breaks }))}
                    startTime={draft.startTime}
                    endTime={draft.endTime}
                    awardCode={chosenStore?.awardCode ?? null}
                    disabled={saving}
                  />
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
                  {/* Under the buttons, so nothing moves and a second click can't land on something else */}
                  {formProblem && (
                    <p className="bannerProblem" role="alert">
                      {formProblem}
                    </p>
                  )}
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
                        {formatDuration(row.paidMinutes)} paid, {breakLines(row).join(", ") || "no breaks"}
                        {row.areaId !== null && (
                          <>
                            <br />
                            {areaName(row.areaId)}
                          </>
                        )}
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
                        <th scope="col">Breaks</th>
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
                              <span>
                                {row.name}
                                {row.areaId !== null && <span className="storeAreasUnder">{areaName(row.areaId)}</span>}
                              </span>
                            </div>
                          </td>
                          <td className="storeDateCell">
                            {formatClockTime(row.startTime)} to {formatClockTime(row.endTime)}
                            {row.crossesMidnight ? " (next day)" : ""}
                          </td>
                          <td className={breakLines(row).length === 0 ? "storeMutedCell" : "shiftBreaksCell"}>
                            {breakLines(row).length === 0 ? "No breaks" : breakLines(row).map((line, index) => <span key={index}>{line}</span>)}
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
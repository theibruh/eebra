import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AppFrame } from "../components/AppFrame";
import { OwnerContact } from "../components/OwnerContact";
import { StorePicker } from "../components/StorePicker";
import { StandingShiftsGrid } from "../components/StandingShiftsGrid";
import { StaffPinCell } from "../components/StaffPinBox";
import { StaffInviteCard, StaffSignInCell, inviteNotice } from "../components/StaffSignIn";
import { StaffPhoneList, StaffPhonePerson } from "../components/StaffPhoneList";
import {
  StaffPayFields,
  findPayProblem,
  payChanges,
  payDraftFromSaved,
  type PayDraft,
} from "../components/StaffPayFields";
import { partTimeAgreedHoursMatter } from "@eebra/core/store-wage-settings";
import { classificationLevels } from "@eebra/core/staff-wage-settings";
import { EMPLOYMENT_TYPE_LABELS } from "../employment-labels";
import { useOwnerStores } from "../hooks/use-owner-stores";
import { useFirstTip } from "../hooks/use-first-tip";
import { usePhoneLayout } from "../hooks/use-phone-layout";
import { FirstTimeTip } from "../components/FirstTimeTip";
import { EMPLOYMENT_TYPES, type EmploymentType } from "@eebra/core/types";
import { formatDuration } from "@eebra/core/shift-math";
import {
  ApiRejection,
  createStaffMember,
  fetchShiftTemplates,
  fetchStaff,
  fetchPins,
  type PinInfo,
  removeStaffMember,
  updateStaffMember,
  type ShiftTemplateView,
  type StaffDetails,
  type StaffView,
} from "../api-client";
import "../components/store-picker.css";
import "./stores-page.css";
import "./staff-page.css";

type StaffPhase = "idle" | "loading" | "ready" | "failed";

// The Details tab is the staff table and form. Standing shifts is everyone's usual week.
type StaffViewTab = "details" | "standing";

type FormTarget =
  | { kind: "closed" }
  | { kind: "adding" }
  | { kind: "editing"; staffId: string };

interface StaffFormDraft {
  fullName: string;
  dateOfBirth: string;
  positionTitle: string;
  maxWeeklyHours: string;
  // Empty until a type is picked, which also covers people added before types existed
  employmentType: EmploymentType | "";
  contactEmail: string;
  contactPhone: string;
}

type DraftKey = keyof StaffFormDraft;

function isEmploymentType(raw: string): raw is EmploymentType {
  return (EMPLOYMENT_TYPES as readonly string[]).includes(raw);
}

const BLANK_DRAFT: StaffFormDraft = {
  fullName: "",
  dateOfBirth: "",
  positionTitle: "",
  maxWeeklyHours: "",
  employmentType: "",
  contactEmail: "",
  contactPhone: "",
};

const MIN_WEEKLY_HOURS = 1;
const MAX_WEEKLY_HOURS = 80;

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

// A refused delete names the next rostered day, so the manager knows where to look
function describeRemovalFailure(caught: unknown, fullName: string): string {
  if (!(caught instanceof ApiRejection) || !caught.nextShiftDate) return describeFailure(caught);
  const nextDay = new Intl.DateTimeFormat("en-AU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${caught.nextShiftDate}T00:00:00Z`));
  return `${fullName} can't be deleted yet. Their next shift is ${nextDay}. Remove their shifts from today on using the Roster page, then delete them.`;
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

// The picked level's name, like "Fast food employee level 2"
function levelLabel(row: StaffView): string | null {
  if (!row.classification) return null;
  const found = classificationLevels(row.classification.awardCode).find(
    (level) => level.id === row.classification?.levelId,
  );
  return found?.label ?? null;
}

// "Sam", "Sam and Mia", "Sam, Mia and Tom", then "Sam, Mia, Tom and 2 more"
function listNames(fullNames: string[]): string {
  const shown = fullNames.slice(0, 3);
  const extra = fullNames.length - shown.length;
  if (extra > 0) return `${shown.join(", ")} and ${extra} more`;
  if (shown.length === 1) return shown[0] ?? "";
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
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
    employmentType: row.employmentType ?? "",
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
  const { phase, failure, profile, isOwner, canManage, stores, selectedStoreId, pickStore, retry } =
    useOwnerStores();

  // Links such as /staff?store=ID open on that store, and &tab=standing on the Standing shifts tab.
  // Then the address is cleared so the picker works as normal.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    if (phase !== "ready") return;
    const linkStoreId = searchParams.get("store");
    if (!linkStoreId) return;
    if (stores.some((option) => option.storeId === linkStoreId)) pickStore(linkStoreId);
    if (searchParams.get("tab") === "standing") setViewTab("standing");
    setSearchParams({}, { replace: true });
  }, [phase, stores, searchParams, pickStore, setSearchParams]);

  // Phones: the person whose own page is open. Kept in the address (?person=ID) so the phone's
  // back button returns to the list.
  const openPersonId = searchParams.get("person");
  // True when this page opened the person, so "All staff" can step back instead of adding history
  const personPushedRef = useRef(false);
  function openPerson(row: StaffView) {
    setRowProblem("");
    setAccessNotice("");
    personPushedRef.current = true;
    setSearchParams({ person: row.staffId });
    window.scrollTo(0, 0);
  }
  function backToList() {
    if (personPushedRef.current) {
      personPushedRef.current = false;
      window.history.back();
    } else {
      closePerson();
    }
  }
  function closePerson() {
    if (searchParams.has("person")) setSearchParams({}, { replace: true });
  }

  const [staffPhase, setStaffPhase] = useState<StaffPhase>("idle");
  const [staffFailure, setStaffFailure] = useState("");
  const [staffAttempt, setStaffAttempt] = useState(0);
  const [staffRows, setStaffRows] = useState<StaffView[]>([]);
  const [templates, setTemplates] = useState<ShiftTemplateView[]>([]);
  const [viewTab, setViewTab] = useState<StaffViewTab>("details");

  const [formTarget, setFormTarget] = useState<FormTarget>({ kind: "closed" });
  const [draft, setDraft] = useState<StaffFormDraft>(BLANK_DRAFT);
  const [payDraft, setPayDraft] = useState<PayDraft>(() => payDraftFromSaved(null));
  const [formProblem, setFormProblem] = useState("");
  const [saving, setSaving] = useState(false);

  const [pendingRemovalId, setPendingRemovalId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [rowProblem, setRowProblem] = useState("");
  const rowProblemRef = useRef<HTMLParagraphElement>(null);
  // Who the invite card is open for, and the line shown after an invite or a removal
  const [inviteStaffId, setInviteStaffId] = useState<string | null>(null);
  const [accessNotice, setAccessNotice] = useState("");

  // The banner sits above the table, so bring it into view when Delete was pressed further down
  useEffect(() => {
    if (rowProblem) rowProblemRef.current?.scrollIntoView({ block: "nearest" });
  }, [rowProblem]);

  const [pins, setPins] = useState<Record<string, PinInfo>>({});

  function changePin(staffId: string, info: PinInfo | null) {
    setPins((current) => {
      const next = { ...current };
      if (info) next[staffId] = info;
      else delete next[staffId];
      return next;
    });
  }

  useEffect(() => {
    if (!selectedStoreId) {
      setStaffPhase("idle");
      setStaffRows([]);
      return;
    }
    let abandoned = false;
    setStaffPhase("loading");
    setStaffRows([]);
    setTemplates([]);

    // Templates are for the Standing shifts tab, loaded together so switching tabs is instant
    // A failed PIN list only hides PIN states, so it never blocks the staff list
    Promise.all([
      fetchStaff(selectedStoreId),
      fetchShiftTemplates(selectedStoreId),
      fetchPins(selectedStoreId).catch(() => [] as PinInfo[]),
    ])
      .then(([fetched, fetchedTemplates, fetchedPins]) => {
        if (abandoned) return;
        setPins(Object.fromEntries(fetchedPins.map((pin) => [pin.staffId, pin])));
        setStaffRows(sortByFullName(fetched));
        setTemplates([...fetchedTemplates].sort((left, right) => left.startTime.localeCompare(right.startTime)));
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

  function closeInvite() {
    setInviteStaffId(null);
  }

  function closeForm() {
    closeInvite();
    setAccessNotice("");
    setFormTarget({ kind: "closed" });
    setDraft(BLANK_DRAFT);
    setFormProblem("");
  }

  function openInvite(row: StaffView) {
    setFormTarget({ kind: "closed" });
    setPendingRemovalId(null);
    setRowProblem("");
    setAccessNotice("");
    setInviteStaffId(row.staffId);
  }

  function openAddForm() {
    closeInvite();
    setPendingRemovalId(null);
    setRowProblem("");
    setDraft(BLANK_DRAFT);
    setPayDraft(payDraftFromSaved(null));
    setFormProblem("");
    setFormTarget({ kind: "adding" });
  }

  function openEditForm(row: StaffView) {
    closeInvite();
    setPendingRemovalId(null);
    setRowProblem("");
    setDraft(draftFromStaff(row));
    setPayDraft(payDraftFromSaved(row));
    setFormProblem("");
    setFormTarget({ kind: "editing", staffId: row.staffId });
  }

  function chooseTab(nextTab: StaffViewTab) {
    closeForm();
    closePerson();
    setPendingRemovalId(null);
    setRowProblem("");
    setViewTab(nextTab);
  }

  // A standing shift save returns the whole person, so swap them in
  function replaceStaffRow(saved: StaffView) {
    setStaffRows((current) => current.map((row) => (row.staffId === saved.staffId ? saved : row)));
  }

  function chooseStore(nextStoreId: string) {
    closeForm();
    closePerson();
    setPendingRemovalId(null);
    setRowProblem("");
    pickStore(nextStoreId);
  }

  // A part timer's agreed hours are their standing shifts added up, the same sum the wage estimate uses.
  // A day pointing at a deleted shift counts as no hours.
  function agreedMinutes(row: StaffView): number {
    const paidById = new Map(templates.map((template) => [template.templateId, template.paidMinutes]));
    return Object.values(row.standingShifts).reduce(
      (total, templateId) => total + (templateId ? (paidById.get(templateId) ?? 0) : 0),
      0,
    );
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

    if (draft.employmentType === "") {
      setFormProblem("Choose whether they are casual, part time or full time.");
      return;
    }

    const storeAward = chosenStore?.awardCode ?? null;
    const payProblem = findPayProblem(payDraft, storeAward, chosenStore?.weekStartDay ?? 1, draft.employmentType);
    const today = new Date().toISOString().slice(0, 10);
    if (payProblem) {
      setFormProblem(payProblem);
      return;
    }
    const savedRow =
      formTarget.kind === "editing" ? (staffRows.find((row) => row.staffId === formTarget.staffId) ?? null) : null;

    const details: StaffDetails = {
      fullName: cleanName,
      dateOfBirth: draft.dateOfBirth,
      positionTitle: textOrNull(draft.positionTitle),
      maxWeeklyHours: hoursValue,
      employmentType: draft.employmentType,
      contactEmail: textOrNull(draft.contactEmail),
      contactPhone: textOrNull(draft.contactPhone),
    };

    setSaving(true);
    setFormProblem("");
    try {
      if (formTarget.kind === "editing") {
        const changed = await updateStaffMember(selectedStoreId, formTarget.staffId, {
          ...details,
          ...payChanges(payDraft, savedRow, storeAward, draft.employmentType, draft.dateOfBirth, today),
        });
        setStaffRows((current) =>
          sortByFullName(current.map((row) => (row.staffId === changed.staffId ? changed : row))),
        );
      } else if (formTarget.kind === "adding") {
        const made = await createStaffMember(selectedStoreId, {
          ...details,
          ...payChanges(payDraft, null, storeAward, draft.employmentType, draft.dateOfBirth, today),
        });
        setStaffRows((current) => sortByFullName([...current, made]));
      }
      closeForm();
    } catch (caught) {
      setFormProblem(describeFailure(caught));
    } finally {
      setSaving(false);
    }
  }

  async function confirmRemoval({ staffId, fullName }: StaffView) {
    if (!selectedStoreId) return;
    setRemovingId(staffId);
    setRowProblem("");
    try {
      await removeStaffMember(selectedStoreId, staffId);
      setStaffRows((current) => current.filter((row) => row.staffId !== staffId));
      setPendingRemovalId(null);
    } catch (caught) {
      setRowProblem(describeRemovalFailure(caught, fullName));
      setPendingRemovalId(null);
    } finally {
      setRemovingId(null);
    }
  }

  const chosenStore = stores.find((option) => option.storeId === selectedStoreId);

  // Retail and Fast Food (or no award yet): a part timer's standing shifts are their agreed hours, and
  // hours past them cost as overtime. Restaurant and Hospitality: they are guaranteed hours, a weekly floor.
  const storeAwardCode = chosenStore?.awardCode ?? null;
  const agreedHoursMatter = storeAwardCode === null || partTimeAgreedHoursMatter(storeAwardCode);

  // Part timers with no agreed shifts stay listed until each one has some, so the notice can't be lost.
  // Every award needs them: agreed hours (Retail, Fast Food) or guaranteed hours (Restaurant, Hospitality).
  const missingAgreed = staffRows.filter((row) => row.employmentType === "partTime" && agreedMinutes(row) === 0);

  // The header line stays quiet while loading, so the page only says "Loading" once, in the body
  let subtitle = "";
  if (phase === "ready" && !canManage) {
    subtitle = "Staff management";
  } else if (phase === "ready" && stores.length === 0) {
    subtitle = "No stores yet";
  } else if (phase === "ready" && chosenStore && staffPhase === "ready") {
    subtitle = `${staffRows.length} at ${chosenStore.name}`;
  }

  const formIsOpen = formTarget.kind !== "closed";
  const inviteRow = staffRows.find((row) => row.staffId === inviteStaffId);
  const openPersonRow = staffPhase === "ready" ? staffRows.find((row) => row.staffId === openPersonId) : undefined;

  // One tip at a time: on phones, tapping a person comes first; then the Standing shifts tab
  const phoneLayout = usePhoneLayout();
  const onStaffList = staffPhase === "ready" && staffRows.length > 0 && viewTab === "details" && !formIsOpen && !openPersonRow;
  const tip = useFirstTip(canManage ? profile : null, [
    { id: "staffTap", when: onStaffList && phoneLayout },
    { id: "staffStandingTab", when: onStaffList && templates.length > 0 },
    { id: "staffKioskPin", when: onStaffList },
  ]);

  // The open person was deleted, or the address names someone not in this store: back to the list
  useEffect(() => {
    if (staffPhase === "ready" && openPersonId && !staffRows.some((row) => row.staffId === openPersonId)) {
      setSearchParams({}, { replace: true });
    }
  }, [staffPhase, openPersonId, staffRows, setSearchParams]);

  // A part timer's agreed or guaranteed shifts, in the words the Type column uses
  function agreedText(row: StaffView): string | null {
    if (row.employmentType !== "partTime") return null;
    const minutes = agreedMinutes(row);
    if (minutes === 0) return agreedHoursMatter ? "Set agreed shifts" : "Set guaranteed hours";
    return agreedHoursMatter ? `${formatDuration(minutes)} a week` : `Guaranteed ${formatDuration(minutes)} a week`;
  }
  const todayIso = new Date().toISOString().slice(0, 10);

  return (
    <AppFrame activeLabel="Staff" title="Staff" subtitle={subtitle} profile={profile}>
      {phase === "loading" && <p>Loading your staff</p>}

      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load staff</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}

      {phase === "ready" && !canManage && (
        <section className="readCard">
          <h2 className="cardTitle">Not available</h2>
          <p>Only owners and managers can manage staff.</p>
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
          <p>Staff belong to a store, so create your first store before adding people.</p>
          <p>
            <Link className="primaryButton" to="/stores">
              Go to stores
            </Link>
          </p>
        </section>
      )}

      {phase === "ready" && canManage && stores.length > 0 && (
        <>
          <StorePicker fieldId="staffStoreSelect" stores={stores} value={selectedStoreId} onChange={chooseStore} />

          {(staffPhase === "loading" || staffPhase === "idle") && <p>Loading your staff</p>}

          {staffPhase === "failed" && (
            <section className="readCard problemCard" role="alert">
              <h2 className="cardTitle">Could not load staff for this store</h2>
              <p>{staffFailure}</p>
              <button type="button" className="secondaryButton" onClick={() => setStaffAttempt((n) => n + 1)}>
                Try again
              </button>
            </section>
          )}

          {staffPhase === "ready" && staffRows.length > 0 && (
            <div className="staffViewTabs" role="group" aria-label="Show">
              <button
                type="button"
                className="staffViewTab"
                aria-pressed={viewTab === "details"}
                onClick={() => chooseTab("details")}
              >
                Details
              </button>
              <button
                type="button"
                className="staffViewTab"
                aria-pressed={viewTab === "standing"}
                onClick={() => chooseTab("standing")}
              >
                Standing shifts
              </button>
            </div>
          )}

          {tip.tipId === "staffKioskPin" && (
            <FirstTimeTip onDismiss={tip.dismiss}>
              Give each person a kiosk PIN so they can clock in on the wall tablet
            </FirstTimeTip>
          )}

          {tip.tipId === "staffStandingTab" && (
            <FirstTimeTip onDismiss={tip.dismiss}>
              Set each person's usual week on the Standing shifts tab, then the roster can fill those shifts in one tap
            </FirstTimeTip>
          )}

          {staffPhase === "ready" && viewTab === "standing" && staffRows.length > 0 && templates.length === 0 && (
            <section className="readCard">
              <h2 className="cardTitle">Add shifts first</h2>
              <p>Standing shifts use this store's shift patterns, so add those first.</p>
              <p>
                <Link className="primaryButton" to="/shifts">
                  Go to shifts
                </Link>
              </p>
            </section>
          )}

          {staffPhase === "ready" && viewTab === "standing" && staffRows.length > 0 && templates.length > 0 && (
            <StandingShiftsGrid
              key={selectedStoreId}
              storeId={selectedStoreId}
              weekStartDay={chosenStore?.weekStartDay ?? 1}
              openingHours={chosenStore?.openingHours}
              staff={staffRows}
              templates={templates}
              onSaved={replaceStaffRow}
              awardCode={chosenStore?.awardCode ?? null}
            />
          )}

          {staffPhase === "ready" && (viewTab === "details" || staffRows.length === 0) && (
            <>
              {!formIsOpen && (
                <div className={openPersonRow ? "storeToolbar staffDesktopOnly" : "storeToolbar"}>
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
                    <div>
                      <label className="fieldLabel" htmlFor="staffEmploymentType">
                        Employment type
                      </label>
                      <select
                        id="staffEmploymentType"
                        className="textField storePickerSelect"
                        value={draft.employmentType}
                        onChange={(event) => {
                          const picked = event.target.value;
                          setDraftField("employmentType", isEmploymentType(picked) ? picked : "");
                        }}
                      >
                        <option value="" disabled>
                          Choose a type
                        </option>
                        {EMPLOYMENT_TYPES.map((typeKey) => (
                          <option key={typeKey} value={typeKey}>
                            {EMPLOYMENT_TYPE_LABELS[typeKey]}
                          </option>
                        ))}
                      </select>
                      <p className="fieldHint">
                        {draft.employmentType !== "partTime"
                          ? "Decides casual loading and penalty rates."
                          : agreedHoursMatter
                            ? "Decides casual loading and penalty rates. Their agreed hours are the shifts you give them on the Standing shifts tab."
                            : "Decides casual loading and penalty rates. Their guaranteed hours are the shifts you give them on the Standing shifts tab. Extra rostered hours are paid at normal rates."}
                      </p>
                    </div>
                    <FormField
                      fieldId="staffPosition"
                      label="Position title (optional)"
                      value={draft.positionTitle}
                      maxLength={60}
                      onChange={(next) => setDraftField("positionTitle", next)}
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
                  <StaffPayFields
                    draft={payDraft}
                    onChange={setPayDraft}
                    disabled={saving}
                    awardCode={chosenStore?.awardCode ?? null}
                    employmentType={draft.employmentType}
                    dateOfBirth={draft.dateOfBirth}
                    weekStartDay={chosenStore?.weekStartDay ?? 1}
                    isOwner={isOwner}
                    todayIso={todayIso}
                  />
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
                <p ref={rowProblemRef} className="bannerProblem" role="alert">
                  {rowProblem}
                </p>
              )}

              {inviteRow && selectedStoreId && (
                <StaffInviteCard
                  key={inviteRow.staffId}
                  storeId={selectedStoreId}
                  row={inviteRow}
                  onCancel={closeInvite}
                  onInvited={(outcome, saved) => {
                    replaceStaffRow(saved);
                    closeInvite();
                    setAccessNotice(inviteNotice(outcome, saved));
                  }}
                />
              )}

              {accessNotice && !formIsOpen && (
                <p className="bannerNotice" role="status">
                  {accessNotice}
                </p>
              )}

              {missingAgreed.length > 0 && !formIsOpen && (
                <div className={`bannerNotice staffAgreedNudge${openPersonRow ? " staffDesktopOnly" : ""}`} role="status">
                  <span>
                    {listNames(missingAgreed.map((row) => row.fullName))}{" "}
                    {missingAgreed.length === 1 ? "is part time and has" : "are part time and have"}{" "}
                    {agreedHoursMatter
                      ? "no agreed shifts yet. Until they're set, every hour they work is costed as overtime."
                      : "no guaranteed hours yet. The award needs a part timer's guaranteed hours agreed in writing. Add them as standing shifts."}
                  </span>
                  <button type="button" className="secondaryButton" onClick={() => chooseTab("standing")}>
                    {agreedHoursMatter ? "Set agreed shifts" : "Set guaranteed hours"}
                  </button>
                </div>
              )}

              {staffRows.length === 0 && !formIsOpen && (
                <section className="readCard">
                  <h2 className="cardTitle">No staff yet</h2>
                  <p>Add the people who work at this store so they can be rostered.</p>
                </section>
              )}

              {staffRows.length > 0 && !formIsOpen && selectedStoreId && (
                openPersonRow ? (
                  <StaffPhonePerson
                    key={openPersonRow.staffId}
                    storeId={selectedStoreId}
                    row={openPersonRow}
                    pinInfo={pins[openPersonRow.staffId] ?? null}
                    onPinChange={changePin}
                    age={ageFromBirthDate(openPersonRow.dateOfBirth)}
                    levelText={levelLabel(openPersonRow)}
                    agreedText={agreedText(openPersonRow)}
                    deleting={removingId === openPersonRow.staffId}
                    onBack={backToList}
                    onEdit={openEditForm}
                    onOpenStanding={() => chooseTab("standing")}
                    onDelete={(row) => void confirmRemoval(row)}
                    onInvite={openInvite}
                    onResent={(saved) => {
                      replaceStaffRow(saved);
                      setAccessNotice(inviteNotice("resent", saved));
                    }}
                    onRemoved={(removed) => {
                      replaceStaffRow({ ...removed, access: { status: "none", email: null } });
                      if (inviteStaffId === removed.staffId) closeInvite();
                      setAccessNotice(`${removed.fullName} is no longer linked to a sign in at this store.`);
                    }}
                    onProblem={(message) => {
                      setAccessNotice("");
                      setRowProblem(message);
                    }}
                  />
                ) : (
                  <StaffPhoneList
                    rows={staffRows}
                    onOpen={openPerson}
                    showTapTip={tip.tipId === "staffTap"}
                    onDismissTapTip={tip.dismiss}
                  />
                )
              )}

              {staffRows.length > 0 && (
                <div className="storeTableScroller staffDesktopOnly">
                  <table className="storeTable staffTable">
                    <thead>
                      <tr>
                        <th scope="col">Name</th>
                        <th scope="col">Type</th>
                        <th scope="col">Position</th>
                        <th scope="col">Level</th>
                        <th scope="col">Age</th>
                        <th scope="col">Max hours</th>
                        <th scope="col">Contact</th>
                        <th scope="col">Sign in</th>
                        <th scope="col">Kiosk PIN</th>
                        <th scope="col">
                          <span className="visuallyHidden">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {staffRows.map((row) => (
                        <tr key={row.staffId}>
                          <td className="storeNameCell">{row.fullName}</td>
                          <td className={row.employmentType ? undefined : "storeMutedCell"}>
                            {row.employmentType === null ? (
                              "Not set"
                            ) : (
                              <div className="staffContactCell">
                                <span>{EMPLOYMENT_TYPE_LABELS[row.employmentType]}</span>
                                {row.employmentType === "partTime" && (
                                  <button
                                    type="button"
                                    className="linkButton staffAgreedLink"
                                    onClick={() => chooseTab("standing")}
                                  >
                                    {agreedMinutes(row) === 0
                                      ? agreedHoursMatter
                                        ? "Set agreed shifts"
                                        : "Set guaranteed hours"
                                      : agreedHoursMatter
                                        ? `Agreed shifts ${formatDuration(agreedMinutes(row))} a week`
                                        : `Guaranteed ${formatDuration(agreedMinutes(row))} a week`}
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                          <td className={row.positionTitle ? undefined : "storeMutedCell"}>
                            {row.positionTitle ?? "Not set"}
                          </td>
                          <td className={row.classification ? undefined : "storeMutedCell"}>
                            {levelLabel(row) ?? "Not set"}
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
                            <StaffSignInCell
                              storeId={selectedStoreId}
                              row={row}
                              onInvite={openInvite}
                              onResent={(saved) => {
                                replaceStaffRow(saved);
                                setAccessNotice(inviteNotice("resent", saved));
                              }}
                              onRemoved={(removed) => {
                                replaceStaffRow({ ...removed, access: { status: "none", email: null } });
                                if (inviteStaffId === removed.staffId) closeInvite();
                                setAccessNotice(`${removed.fullName} is no longer linked to a sign in at this store.`);
                              }}
                              onProblem={(message) => {
                                setAccessNotice("");
                                setRowProblem(message);
                              }}
                            />
                          </td>
                          <td>
                            <StaffPinCell
                              storeId={selectedStoreId}
                              staffId={row.staffId}
                              fullName={row.fullName}
                              info={pins[row.staffId] ?? null}
                              onChange={changePin}
                            />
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
                                    onClick={() => void confirmRemoval(row)}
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
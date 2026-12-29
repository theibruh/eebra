import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AppFrame } from "../components/AppFrame";
import { anotherStoreWords } from "../components/BillingReminder";
import { FirstTimeTip } from "../components/FirstTimeTip";
import { usePageTip } from "../hooks/use-first-tip";
import { RemovedStores } from "../components/RemovedStores";
import { OwnerContact } from "../components/OwnerContact";
import { BackLink, DetailLine, OpenedHeading, TapList, useBackToRow } from "../components/TapList";
import { usePhoneLayout } from "../hooks/use-phone-layout";
import {
  OpeningHoursFields,
  describeHours,
  draftFromSaved,
  findHoursProblem,
  savedFromDraft,
  type HoursDraft,
  type HoursProblem,
} from "../components/OpeningHoursFields";
import {
  StoreWageFields,
  describeWageSettings,
  findWageProblem,
  wageDraftFromSaved,
  wagePayload,
  type WageDraft,
} from "../components/StoreWageFields";
import {
  StorePolicyFields,
  describePolicies,
  findPolicyProblem,
  policyDraftFromSaved,
  policyPayload,
  type PolicyDraft,
} from "../components/StorePolicyFields";
import type { JobArea } from "@eebra/core/job-areas";
import { WEEKDAY_NAMES } from "@eebra/core/roster-week";
import { StoreAreasFields, areaPayload, areaRowsOf, findAreaProblem, type AreaRow } from "../components/AreaFields";
import { StoreTargetFields, findTargetProblem, sameTarget, targetDraftFromSaved, targetFromDraft, type TargetDraft } from "../components/StoreTargetFields";
import { wageTargetWords } from "@eebra/core/wage-target";
import { DEFAULT_STORE_POLICIES } from "@eebra/core/store-policies";
import { DEFAULT_KIOSK_SETTINGS } from "@eebra/core/clock-times";
import {
  KioskSettingsFields,
  findKioskSettingsProblem,
  kioskDraftFromSaved,
  kioskSettingsPayload,
  type KioskSettingsDraft,
} from "../components/KioskSettingsFields";
import {
  announceInboxChange,
  createStore,
  fetchStores,
  fetchWhoAmI,
  removeStore,
  updateStore,
  type StoreView,
  type WhoAmIPayload,
} from "../api-client";
import "../components/store-picker.css";
import "./stores-page.css";

type LoadPhase = "loading" | "ready" | "failed";

type FormTarget =
  | { kind: "closed" }
  | { kind: "adding" }
  | { kind: "editing"; storeId: string };

const NAME_CEILING = 80;
const ADDRESS_CEILING = 200;
const DEFAULT_WEEK_START_DAY = 1;

const WEEK_DAY_CHOICES = WEEKDAY_NAMES.map((label, index) => ({ value: index + 1, label }));

function weekDayLabel(dayNumber: number): string {
  return WEEK_DAY_CHOICES.find((choice) => choice.value === dayNumber)?.label ?? "Monday";
}

function sortByName(rows: StoreView[]): StoreView[] {
  return [...rows].sort((left, right) => left.name.localeCompare(right.name));
}

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function formatAddedDate(isoStamp: string): string {
  return new Date(isoStamp).toLocaleDateString("en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function StoresPage() {
  // On a phone each store opens on its own page. Kept in the address (?store=ID) so the back button returns to the list.
  const phoneLayout = usePhoneLayout();
  const [searchParams, setSearchParams] = useSearchParams();
  const openStoreId = searchParams.get("store");
  // True when this page opened the store, so "All stores" can step back instead of adding history
  const storePushedRef = useRef(false);

  function openStore(storeId: string) {
    setRowProblem("");
    setRemovedNotice("");
    setPendingRemovalId(null);
    storePushedRef.current = true;
    setSearchParams({ store: storeId });
    window.scrollTo(0, 0);
  }

  function backToList() {
    setPendingRemovalId(null);
    if (storePushedRef.current) {
      storePushedRef.current = false;
      window.history.back();
    } else {
      setSearchParams({}, { replace: true });
    }
  }

  const [loadPhase, setLoadPhase] = useState<LoadPhase>("loading");
  const [loadFailure, setLoadFailure] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [storeRows, setStoreRows] = useState<StoreView[]>([]);

  const [formTarget, setFormTarget] = useState<FormTarget>({ kind: "closed" });
  const [nameDraft, setNameDraft] = useState("");
  const [addressDraft, setAddressDraft] = useState("");
  const [weekStartDraft, setWeekStartDraft] = useState(DEFAULT_WEEK_START_DAY);
  const [hoursDraft, setHoursDraft] = useState<HoursDraft>(() => draftFromSaved(null, true));
  const [hoursProblem, setHoursProblem] = useState<HoursProblem | null>(null);
  const [wageDraft, setWageDraft] = useState<WageDraft>(() => wageDraftFromSaved(null));
  const [policyDraft, setPolicyDraft] = useState<PolicyDraft>(() => policyDraftFromSaved(DEFAULT_STORE_POLICIES));
  const [targetDraft, setTargetDraft] = useState<TargetDraft>(() => targetDraftFromSaved(null));
  const [kioskDraft, setKioskDraft] = useState<KioskSettingsDraft>(() => kioskDraftFromSaved(DEFAULT_KIOSK_SETTINGS));
  const [areaRows, setAreaRows] = useState<AreaRow[]>([]);
  // The store's areas as this form was opened from
  const [areasSeen, setAreasSeen] = useState<JobArea[]>([]);
  const [moreOpen, setMoreOpen] = useState(false);
  const [formProblem, setFormProblem] = useState("");
  const [saving, setSaving] = useState(false);

  const [pendingRemovalId, setPendingRemovalId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [rowProblem, setRowProblem] = useState("");
  const [removedNotice, setRemovedNotice] = useState("");
  const [addedStore, setAddedStore] = useState<StoreView | null>(null);
  const [removedReloads, setRemovedReloads] = useState(0);

  useEffect(() => {
    let abandoned = false;
    setLoadPhase("loading");

    async function loadEverything() {
      const who = await fetchWhoAmI();
      if (abandoned) return;
      setProfile(who);
      // Managers get only their own stores back, to view
      if (who.role === "owner" || who.role === "manager") {
        const fetched = await fetchStores();
        if (abandoned) return;
        setStoreRows(sortByName(fetched));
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

  function closeForm() {
    setFormTarget({ kind: "closed" });
    setNameDraft("");
    setAddressDraft("");
    setWeekStartDraft(DEFAULT_WEEK_START_DAY);
    setHoursProblem(null);
    setFormProblem("");
  }

  function openAddForm() {
    setPendingRemovalId(null);
    setRowProblem("");
    setNameDraft("");
    setAddressDraft("");
    setWeekStartDraft(DEFAULT_WEEK_START_DAY);
    setHoursDraft(draftFromSaved(null, true));
    setWageDraft(wageDraftFromSaved(null));
    setPolicyDraft(policyDraftFromSaved(DEFAULT_STORE_POLICIES));
    setTargetDraft(targetDraftFromSaved(null));
    setAreaRows([]);
    setAreasSeen([]);
    setKioskDraft(kioskDraftFromSaved(DEFAULT_KIOSK_SETTINGS));
    setHoursProblem(null);
    setFormProblem("");
    setMoreOpen(false);
    openAtHours.current = false;
    setAddedStore(null);
    setFormTarget({ kind: "adding" });
  }

  // Plain Edit on a store without hours leaves the box unticked, so a rename never saves hours by accident.
  // The "Set hours" link passes true to start with it ticked.
  function openEditForm(row: StoreView, startWithHours = false) {
    setAddedStore(null);
    setPendingRemovalId(null);
    setRowProblem("");
    setNameDraft(row.name);
    setAddressDraft(row.address ?? "");
    setWeekStartDraft(row.weekStartDay);
    setHoursDraft(draftFromSaved(row.openingHours, row.openingHours !== null || startWithHours));
    openAtHours.current = startWithHours;
    setWageDraft(wageDraftFromSaved(row));
    setPolicyDraft(policyDraftFromSaved(row.policies));
    setTargetDraft(targetDraftFromSaved(row.wageTarget));
    setAreaRows(areaRowsOf(row.areas));
    setAreasSeen(row.areas);
    setKioskDraft(kioskDraftFromSaved(row.kioskSettings ?? DEFAULT_KIOSK_SETTINGS));
    setHoursProblem(null);
    setFormProblem("");
    setMoreOpen(false);
    setFormTarget({ kind: "editing", storeId: row.storeId });
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const cleanName = nameDraft.trim();
    if (cleanName.length === 0) {
      setFormProblem("Give the store a name.");
      return;
    }
    if (cleanName.length > NAME_CEILING) {
      setFormProblem(`Store names can be up to ${NAME_CEILING} characters.`);
      return;
    }
    const cleanAddress = addressDraft.trim();
    const addressValue = cleanAddress.length === 0 ? null : cleanAddress;
    const foundWageProblem = findWageProblem(wageDraft, formTarget.kind === "adding");
    if (foundWageProblem) {
      setFormProblem(foundWageProblem);
      return;
    }
    const foundAreaProblem = findAreaProblem(areaRows);
    if (foundAreaProblem) {
      setFormProblem(foundAreaProblem);
      return;
    }
    const foundTargetProblem = findTargetProblem(targetDraft);
    if (foundTargetProblem) {
      setMoreOpen(true);
      setFormProblem(foundTargetProblem);
      return;
    }
    const foundPolicyProblem = findPolicyProblem(policyDraft);
    if (foundPolicyProblem) {
      setMoreOpen(true);
      setFormProblem(foundPolicyProblem);
      return;
    }
    const foundKioskProblem = findKioskSettingsProblem(kioskDraft);
    if (foundKioskProblem) {
      setMoreOpen(true);
      setFormProblem(foundKioskProblem);
      return;
    }
    const foundHoursProblem = findHoursProblem(hoursDraft);
    if (foundHoursProblem) {
      setHoursProblem(foundHoursProblem);
      setFormProblem(foundHoursProblem.message);
      return;
    }
    const savedPolicies =
      formTarget.kind === "editing"
        ? (storeRows.find((row) => row.storeId === formTarget.storeId)?.policies ?? DEFAULT_STORE_POLICIES)
        : DEFAULT_STORE_POLICIES;
    const policyChanges = policyPayload(policyDraft, savedPolicies);
    const savedKioskSettings =
      formTarget.kind === "editing"
        ? (storeRows.find((row) => row.storeId === formTarget.storeId)?.kioskSettings ?? DEFAULT_KIOSK_SETTINGS)
        : DEFAULT_KIOSK_SETTINGS;
    const kioskChanges = kioskSettingsPayload(kioskDraft, savedKioskSettings);
    const areaChanges = areaPayload(areaRows, areasSeen);
    const savedTarget = formTarget.kind === "editing" ? (storeRows.find((row) => row.storeId === formTarget.storeId)?.wageTarget ?? null) : null;
    const target = targetFromDraft(targetDraft);
    const details = {
      ...(sameTarget(target, savedTarget) ? {} : { wageTarget: target }),
      ...(areaChanges ? { areas: areaChanges, ...(formTarget.kind === "editing" ? { areaIdsSeen: areasSeen.map((area) => area.areaId) } : {}) } : {}),
      ...(policyChanges ? { policies: policyChanges } : {}),
      ...(kioskChanges ? { kioskSettings: kioskChanges } : {}),
      name: cleanName,
      address: addressValue,
      weekStartDay: weekStartDraft,
      openingHours: savedFromDraft(hoursDraft),
      ...wagePayload(wageDraft),
    };

    const editedForm = formTarget;
    setSaving(true);
    setHoursProblem(null);
    setFormProblem("");
    try {
      if (formTarget.kind === "editing") {
        const changed = await updateStore(formTarget.storeId, details);
        setStoreRows((current) =>
          sortByName(current.map((row) => (row.storeId === changed.storeId ? changed : row))),
        );
      } else if (formTarget.kind === "adding") {
        const made = await createStore(details);
        setStoreRows((current) => sortByName([...current, made]));
        setAddedStore(made);
      }
      if (formOnScreen.current === editedForm) closeForm();
    } catch (caught) {
      if (formOnScreen.current === editedForm) setFormProblem(describeFailure(caught));
      else setRowProblem(`Your changes to ${cleanName} weren't saved. ${describeFailure(caught)}`);
    } finally {
      setSaving(false);
    }
  }

  async function confirmRemoval(row: StoreView) {
    setRemovingId(row.storeId);
    setAddedStore(null);
    setRowProblem("");
    setRemovedNotice("");
    try {
      await removeStore(row.storeId);
      setStoreRows((current) => current.filter((kept) => kept.storeId !== row.storeId));
      if (formOnScreen.current.kind === "editing" && formOnScreen.current.storeId === row.storeId) closeForm();
      setRemovedNotice(`${row.name} was removed. You can restore it under Removed stores, at the bottom of this page.`);
      setRemovedReloads((count) => count + 1);
      announceInboxChange();
    } catch (caught) {
      setRowProblem(describeFailure(caught));
    } finally {
      setRemovingId(null);
      setPendingRemovalId(null);
    }
  }

  const isOwner = profile?.role === "owner";
  const isManager = profile?.role === "manager";

  // The header line stays quiet while loading, so the page only says "Loading" once, in the body
  let subtitle = "";
  if (loadPhase === "ready" && (isOwner || isManager)) {
    subtitle = storeRows.length === 1 ? "1 store" : `${storeRows.length} stores`;
    if (isManager) subtitle += ", view only";
  } else if (loadPhase === "ready") {
    subtitle = "Store management";
  }

  const formIsOpen = formTarget.kind !== "closed";

  // The form is long: "Set hours" opens it at the hours, anything else at the top
  const openAtHours = useRef(false);
  const hoursFieldsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (formTarget.kind === "closed") return;
    if (openAtHours.current) {
      hoursFieldsRef.current?.focus({ preventScroll: true });
      hoursFieldsRef.current?.scrollIntoView({ block: "start" });
    } else {
      window.scrollTo(0, 0);
    }
  }, [formTarget]);
  // The form on screen now, for a save that lands after someone has moved on
  const formOnScreen = useRef(formTarget);
  formOnScreen.current = formTarget;
  const openRow = phoneLayout && loadPhase === "ready" ? storeRows.find((row) => row.storeId === openStoreId) : undefined;

  // "Add your first store" on another page comes straight to the form
  const addAsked = searchParams.get("add") !== null;
  useEffect(() => {
    if (loadPhase !== "ready" || !addAsked) return;
    setSearchParams({}, { replace: true });
    if (isOwner) openAddForm();
  }, [loadPhase, addAsked, isOwner, setSearchParams]);

  // The open store was removed, or the address names one that isn't theirs: back to the list
  useEffect(() => {
    if (loadPhase === "ready" && openStoreId && !storeRows.some((row) => row.storeId === openStoreId)) {
      storePushedRef.current = false;
      setSearchParams({}, { replace: true });
    }
  }, [loadPhase, openStoreId, storeRows, setSearchParams]);

  // The browser's back button also closes the store's edit form
  useBackToRow(openStoreId, (leftId) => {
    if (formTarget.kind === "editing" && formTarget.storeId === leftId) closeForm();
  });
  const storePrice = anotherStoreWords(profile?.billing, storeRows.length);
  const tip = usePageTip(loadPhase === "ready" && (isOwner || isManager) ? profile : null, [
    { id: "storesOpeningHours", when: isOwner && !formIsOpen && storeRows.some((row) => row.openingHours === null) },
    { id: "storesKiosk", when: !formIsOpen && storeRows.length > 0 },
  ]);

  // The same pieces in the desktop table and on a store's own page on a phone
  function renderHours(row: StoreView) {
    return row.openingHours ? (
      describeHours(row.openingHours).map((line) => <div key={line}>{line}</div>)
    ) : (
      <>
        <span className="storeMutedCell">Not set</span>
        {isOwner && (
          <button
            type="button"
            className="storeSetHoursButton"
            onClick={() => openEditForm(row, true)}
          >
            Set hours
          </button>
        )}
      </>
    );
  }

  function renderAward(row: StoreView) {
    return (
      describeWageSettings(row) ?? (
      <>
        <span className="storeMutedCell">Not set</span>
        {isOwner && (
          <button type="button" className="storeSetHoursButton" onClick={() => openEditForm(row)}>
            Set award
          </button>
        )}
      </>
    )
    );
  }

  function renderStoreActions(row: StoreView) {
    return pendingRemovalId === row.storeId ? (
      <>
        <span className="removeStoreConfirmText">
          Remove this store? It disappears from every page and its kiosks switch off, so anyone clocked
          in there now can't clock out. Nothing is deleted and you can restore it.
          {storePrice && profile?.billing?.state !== "stopping" && storeRows.length > 1 && " Your plan covers one store less, and the days left come off your next bill."}
        </span>
        <button
          type="button"
          className="primaryButton"
          disabled={removingId === row.storeId}
          onClick={() => void confirmRemoval(row)}
        >
          {removingId === row.storeId ? "Removing" : "Yes, remove"}
        </button>
        <button
          type="button"
          className="secondaryButton"
          disabled={removingId === row.storeId}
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
          className="secondaryButton"
          disabled={removingId !== null}
          onClick={() => {
            setRowProblem("");
            setRemovedNotice("");
            setPendingRemovalId(row.storeId);
          }}
        >
          Remove
        </button>
      </>
    );
  }

  return (
    <AppFrame activeLabel="Stores" title="Stores" subtitle={subtitle} profile={profile}>
      {loadPhase === "loading" && <p>Loading your stores</p>}

      {loadPhase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your stores</h2>
          <p>{loadFailure}</p>
          <button type="button" className="secondaryButton" onClick={() => setAttemptCount((n) => n + 1)}>
            Try again
          </button>
        </section>
      )}

      {loadPhase === "ready" && isManager && storeRows.length === 0 && (
        <section className="readCard">
          <h2 className="cardTitle">No stores yet</h2>
          <p>
            The owner hasn't given you any stores to manage.{" "}
            <OwnerContact ownerEmail={profile?.ownerEmail} task="to add you to a store" />.
          </p>
        </section>
      )}

      {loadPhase === "ready" && isManager && storeRows.length > 0 && (
        <p className="bannerNotice">
          You can view these stores, but only the owner can change them. Wrong stores, hours or details?{" "}
          <OwnerContact ownerEmail={profile?.ownerEmail} task="to change them" />.
        </p>
      )}

      {loadPhase === "ready" && !isOwner && !isManager && (
        <section className="readCard">
          <h2 className="cardTitle">Owners only</h2>
          <p>Only the owner of the organisation can add, edit or remove stores.</p>
        </section>
      )}

      {loadPhase === "ready" && isOwner && (
        <>
          {!formIsOpen && !openRow && (
            <div className="storeToolbar">
              <button type="button" className="primaryButton" onClick={openAddForm}>
                Add store
              </button>
            </div>
          )}

          {formIsOpen && (
            <form className="storeFormCard" onSubmit={(event) => void handleSubmit(event)} noValidate>
              <h2 className="cardTitle">{formTarget.kind === "editing" ? "Edit store" : "Add a store"}</h2>
              {formProblem && (
                <p className="bannerProblem" role="alert">
                  {formProblem}
                </p>
              )}
              <div>
                <label className="fieldLabel" htmlFor="storeNameInput">
                  Store name
                </label>
                <input
                  id="storeNameInput"
                  className="textField"
                  type="text"
                  value={nameDraft}
                  maxLength={NAME_CEILING}
                  onChange={(event) => setNameDraft(event.target.value)}
                  autoFocus={!openAtHours.current}
                />
              </div>
              <div>
                <label className="fieldLabel" htmlFor="storeAddressInput">
                  Address (optional)
                </label>
                <input
                  id="storeAddressInput"
                  className="textField"
                  type="text"
                  value={addressDraft}
                  maxLength={ADDRESS_CEILING}
                  onChange={(event) => setAddressDraft(event.target.value)}
                />
              </div>
              <div>
                <label className="fieldLabel" htmlFor="storeWeekStartInput">
                  Week starts on
                </label>
                <select
                  id="storeWeekStartInput"
                  className="textField pickerSelect"
                  value={weekStartDraft}
                  onChange={(event) => setWeekStartDraft(Number(event.target.value))}
                >
                  {WEEK_DAY_CHOICES.map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.label}
                    </option>
                  ))}
                </select>
                <p className="fieldHint">Each weekly roster for this store runs for seven days from this day.</p>
              </div>
              <StoreWageFields draft={wageDraft} disabled={saving} onChange={setWageDraft} />
              <div ref={hoursFieldsRef} tabIndex={-1} role="group" aria-label="Opening hours" className="storeHoursFields">
                <OpeningHoursFields
                  draft={hoursDraft}
                  problemGroup={hoursProblem?.group ?? null}
                  disabled={saving}
                  onChange={(next) => {
                    setHoursDraft(next);
                    setHoursProblem(null);
                  }}
                />
              </div>
              <StoreAreasFields rows={areaRows} saved={areasSeen} disabled={saving} onRows={setAreaRows} />
              <details
                className="moreSettings"
                open={moreOpen}
                onToggle={(event) => setMoreOpen(event.currentTarget.open)}
              >
                <summary>Wage target, notice and kiosk settings</summary>
                <div className="storeMoreBody">
                  {formTarget.kind === "adding" && (
                    <p className="fieldHint">These suit most stores. You can change them any time.</p>
                  )}
                  <StoreTargetFields draft={targetDraft} disabled={saving} onChange={setTargetDraft} />
                  <StorePolicyFields draft={policyDraft} disabled={saving} onChange={setPolicyDraft} />
                  <KioskSettingsFields draft={kioskDraft} disabled={saving} onChange={setKioskDraft} />
                </div>
              </details>
              {formTarget.kind === "adding" && storePrice && <p className="bannerNotice storePriceNote">{storePrice}</p>}
              <div className="storeFormActions">
                <button type="submit" className="primaryButton" disabled={saving}>
                  {saving ? "Saving" : formTarget.kind === "editing" ? "Save changes" : "Add store"}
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

          {addedStore && !formIsOpen && (
            <p className="bannerNotice" role="status">
              {addedStore.name} was added. Next, <Link to={`/shifts?store=${encodeURIComponent(addedStore.storeId)}`}>make its shifts</Link>, such as Open and Close.
            </p>
          )}

          {removedNotice && (
            <p className="bannerNotice" role="status">
              {removedNotice}
            </p>
          )}

          {storeRows.length === 0 && !formIsOpen && (
            <section className="readCard">
              <h2 className="cardTitle">No stores yet</h2>
              <p>Add your first store to start building rosters.</p>
            </section>
          )}
        </>
      )}

      {tip.tipId === "storesOpeningHours" && (
        <FirstTimeTip again={tip.again} onDismiss={tip.dismiss}>
          Set opening hours on each store, so the roster can warn you about times with nobody on
        </FirstTimeTip>
      )}

      {phoneLayout && loadPhase === "ready" && (isOwner || isManager) && storeRows.length > 0 && !formIsOpen && !openRow && (
        <TapList
          rows={storeRows.map((row) => ({
            key: row.storeId,
            title: row.name,
            summary: (
              <>
                {describeWageSettings(row) ?? <span className="storeUnset">Award not set</span>}
                <br />
                {row.openingHours ? describeHours(row.openingHours).join(", ") : <span className="storeUnset">Opening hours not set</span>}
              </>
            ),
            onOpen: () => openStore(row.storeId),
          }))}
        />
      )}

      {openRow && !formIsOpen && (
        <div className="storeOwnPage">
          <BackLink words="All stores" onBack={backToList} />
          <OpenedHeading className="storeOwnName">{openRow.name}</OpenedHeading>
          <section className="readCard">
            <DetailLine label="Opening hours">{renderHours(openRow)}</DetailLine>
            <DetailLine label="Award">{renderAward(openRow)}</DetailLine>
            {openRow.areas.length > 0 && <DetailLine label="Areas">{openRow.areas.map((area) => area.name).join(", ")}</DetailLine>}
            {openRow.wageTarget && <DetailLine label="Weekly wage target">{wageTargetWords(openRow.wageTarget)}</DetailLine>}
            <DetailLine label="Address">{openRow.address ?? <span className="storeMutedCell">No address</span>}</DetailLine>
            <DetailLine label="Week starts">{weekDayLabel(openRow.weekStartDay)}</DetailLine>
            <DetailLine label="Notice staff give">
              {describePolicies(openRow.policies).map((line) => (
                <div key={line}>{line}</div>
              ))}
            </DetailLine>
            <DetailLine label="Early or late clock ins">Flagged past {(openRow.kioskSettings ?? DEFAULT_KIOSK_SETTINGS).earlyLateWindowMinutes} min</DetailLine>
            <DetailLine label="Added">{formatAddedDate(openRow.createdAt)}</DetailLine>
          </section>
          {isOwner && <div className="storeRowActions storeOwnActions">{renderStoreActions(openRow)}</div>}
        </div>
      )}

      {!phoneLayout && loadPhase === "ready" && (isOwner || isManager) && storeRows.length > 0 && (
        <div className="storeTableScroller">
          <table className="storeTable">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Opening hours</th>
                <th scope="col">Award</th>
                <th scope="col">Notice</th>
                <th scope="col">Address</th>
                <th scope="col">Week starts</th>
                <th scope="col">Added</th>
                {isOwner && (
                  <th scope="col">
                    <span className="visuallyHidden">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {storeRows.map((row) => (
                <tr key={row.storeId}>
                  <td className="storeNameCell">
                    {row.name}
                    {row.areas.length > 0 && <div className="storeAreasUnder">{row.areas.map((area) => area.name).join(", ")}</div>}
                    {row.wageTarget && <div className="storeAreasUnder">{wageTargetWords(row.wageTarget)}</div>}
                  </td>
                  <td className="storeHoursCell">
                    {renderHours(row)}
                  </td>
                  <td className="storeHoursCell">
                    {renderAward(row)}
                  </td>
                  <td className="storeHoursCell">
                    {describePolicies(row.policies).map((line) => (
                      <div key={line}>{line}</div>
                    ))}
                    <div>Early or late flagged past {(row.kioskSettings ?? DEFAULT_KIOSK_SETTINGS).earlyLateWindowMinutes} min</div>
                  </td>
                  <td className={row.address ? undefined : "storeMutedCell"}>
                    {row.address ?? "No address"}
                  </td>
                  <td className="storeDateCell">{weekDayLabel(row.weekStartDay)}</td>
                  <td className="storeDateCell">{formatAddedDate(row.createdAt)}</td>
                  {isOwner && (
                    <td>
                      <div className="storeRowActions">
                        {renderStoreActions(row)}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {loadPhase === "ready" && (isOwner || isManager) && storeRows.length > 0 && !openRow && !(phoneLayout && formIsOpen) && (
        <section className="readCard">
          <h2 className="cardTitle">Clock in tablets</h2>
          {tip.tipId === "storesKiosk" && (
            <FirstTimeTip again={tip.again} onDismiss={tip.dismiss}>Put a tablet on the wall so staff can clock in with a PIN. The Kiosk page sets it up</FirstTimeTip>
          )}
          <p>Set up a tablet where staff clock in with a PIN, or switch one off.</p>
          <Link className="secondaryButton" to="/kiosks">
            Open the Kiosk page
          </Link>
        </section>
      )}

      {loadPhase === "ready" && isOwner && !openRow && !(phoneLayout && formIsOpen) && (
        <RemovedStores
          reloadCount={removedReloads}
          priceWords={storePrice}
          onDeleted={() => setRemovedNotice("")}
          onRestored={(store) => {
            setRemovedNotice("");
            setStoreRows((current) => sortByName([...current.filter((kept) => kept.storeId !== store.storeId), store]));
            announceInboxChange();
          }}
        />
      )}
    </AppFrame>
  );
}
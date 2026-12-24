import { useEffect, useState, type FormEvent } from "react";
import { AppFrame } from "../components/AppFrame";
import { FirstTimeTip } from "../components/FirstTimeTip";
import { useFirstTip } from "../hooks/use-first-tip";
import { KioskDevices } from "../components/KioskDevices";
import { RemovedStores } from "../components/RemovedStores";
import { OwnerContact } from "../components/OwnerContact";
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
import { WEEKDAY_NAMES } from "@eebra/core/roster-week";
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
import "../components/kiosk-devices.css";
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
  const [kioskDraft, setKioskDraft] = useState<KioskSettingsDraft>(() => kioskDraftFromSaved(DEFAULT_KIOSK_SETTINGS));
  const [formProblem, setFormProblem] = useState("");
  const [saving, setSaving] = useState(false);

  const [pendingRemovalId, setPendingRemovalId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [kioskStoreId, setKioskStoreId] = useState<string | null>(null);
  const [rowProblem, setRowProblem] = useState("");
  const [removedNotice, setRemovedNotice] = useState("");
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
    setKioskDraft(kioskDraftFromSaved(DEFAULT_KIOSK_SETTINGS));
    setHoursProblem(null);
    setFormProblem("");
    setFormTarget({ kind: "adding" });
  }

  // Plain Edit on a store without hours leaves the box unticked, so a rename never saves hours by accident.
  // The "Set hours" link passes true to start with it ticked.
  function openEditForm(row: StoreView, startWithHours = false) {
    setPendingRemovalId(null);
    setRowProblem("");
    setNameDraft(row.name);
    setAddressDraft(row.address ?? "");
    setWeekStartDraft(row.weekStartDay);
    setHoursDraft(draftFromSaved(row.openingHours, row.openingHours !== null || startWithHours));
    setWageDraft(wageDraftFromSaved(row));
    setPolicyDraft(policyDraftFromSaved(row.policies));
    setKioskDraft(kioskDraftFromSaved(row.kioskSettings ?? DEFAULT_KIOSK_SETTINGS));
    setHoursProblem(null);
    setFormProblem("");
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
    const foundPolicyProblem = findPolicyProblem(policyDraft);
    if (foundPolicyProblem) {
      setFormProblem(foundPolicyProblem);
      return;
    }
    const foundKioskProblem = findKioskSettingsProblem(kioskDraft);
    if (foundKioskProblem) {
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
    const details = {
      ...(policyChanges ? { policies: policyChanges } : {}),
      ...(kioskChanges ? { kioskSettings: kioskChanges } : {}),
      name: cleanName,
      address: addressValue,
      weekStartDay: weekStartDraft,
      openingHours: savedFromDraft(hoursDraft),
      ...wagePayload(wageDraft),
    };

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
      }
      closeForm();
    } catch (caught) {
      setFormProblem(describeFailure(caught));
    } finally {
      setSaving(false);
    }
  }

  async function confirmRemoval(row: StoreView) {
    setRemovingId(row.storeId);
    setRowProblem("");
    setRemovedNotice("");
    try {
      await removeStore(row.storeId);
      setStoreRows((current) => current.filter((kept) => kept.storeId !== row.storeId));
      if (formTarget.kind === "editing" && formTarget.storeId === row.storeId) closeForm();
      setKioskStoreId((current) => (current === row.storeId ? null : current));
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
  const tip = useFirstTip(loadPhase === "ready" && (isOwner || isManager) ? profile : null, [
    { id: "storesOpeningHours", when: isOwner && !formIsOpen && storeRows.some((row) => row.openingHours === null) },
    { id: "storesKiosk", when: !formIsOpen && storeRows.length > 0 },
  ]);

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
          {!formIsOpen && (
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
                  autoFocus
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
              <StorePolicyFields draft={policyDraft} disabled={saving} onChange={setPolicyDraft} />
              <KioskSettingsFields draft={kioskDraft} disabled={saving} onChange={setKioskDraft} />
              <OpeningHoursFields
                draft={hoursDraft}
                problemGroup={hoursProblem?.group ?? null}
                disabled={saving}
                onChange={(next) => {
                  setHoursDraft(next);
                  setHoursProblem(null);
                }}
              />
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
        <FirstTimeTip onDismiss={tip.dismiss}>
          Set opening hours on each store, so the roster can warn you about times with nobody on
        </FirstTimeTip>
      )}

      {loadPhase === "ready" && (isOwner || isManager) && storeRows.length > 0 && (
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
                  <td className="storeNameCell">{row.name}</td>
                  <td className="storeHoursCell">
                    {row.openingHours ? (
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
                    )}
                  </td>
                  <td className="storeHoursCell">
                    {describeWageSettings(row) ?? (
                      <>
                        <span className="storeMutedCell">Not set</span>
                        {isOwner && (
                          <button type="button" className="storeSetHoursButton" onClick={() => openEditForm(row)}>
                            Set award
                          </button>
                        )}
                      </>
                    )}
                  </td>
                  <td className="storeHoursCell">
                    {describePolicies(row.policies).map((line) => (
                      <div key={line}>{line}</div>
                    ))}
                    <div>Kiosk window: {(row.kioskSettings ?? DEFAULT_KIOSK_SETTINGS).earlyLateWindowMinutes} min</div>
                  </td>
                  <td className={row.address ? undefined : "storeMutedCell"}>
                    {row.address ?? "No address"}
                  </td>
                  <td className="storeDateCell">{weekDayLabel(row.weekStartDay)}</td>
                  <td className="storeDateCell">{formatAddedDate(row.createdAt)}</td>
                  {isOwner && (
                    <td>
                      <div className="storeRowActions">
                        {pendingRemovalId === row.storeId ? (
                          <>
                            <span className="removeStoreConfirmText">
                              Remove this store? It disappears from every page and its kiosks switch off, so anyone clocked
                              in there now can't clock out. Nothing is deleted and you can restore it.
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
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {loadPhase === "ready" && (isOwner || isManager) && storeRows.length > 0 && (
        <section className="readCard kioskSection">
          <h2 className="cardTitle">Kiosk devices</h2>
          {tip.tipId === "storesKiosk" && (
            <FirstTimeTip onDismiss={tip.dismiss}>
              Put a tablet on the wall so staff can clock in with a PIN. Open Kiosks on the tablet itself and turn on kiosk mode
            </FirstTimeTip>
          )}
          <p className="fieldHint">A kiosk is a tablet on the wall where staff clock in with a PIN.</p>
          {storeRows.map((row) => (
            <div key={row.storeId} className="kioskStoreRow">
              <div className="kioskStoreHead">
                <span className="kioskDevicesStoreName">{row.name}</span>
                <button
                  type="button"
                  className="secondaryButton"
                  aria-expanded={kioskStoreId === row.storeId}
                  onClick={() => setKioskStoreId(kioskStoreId === row.storeId ? null : row.storeId)}
                >
                  {kioskStoreId === row.storeId ? "Hide kiosks" : "Kiosks"}
                </button>
              </div>
              {kioskStoreId === row.storeId && <KioskDevices storeId={row.storeId} storeName={row.name} />}
            </div>
          ))}
        </section>
      )}

      {loadPhase === "ready" && isOwner && (
        <RemovedStores
          reloadCount={removedReloads}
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
import type { JobArea } from "@eebra/core/job-areas";
import type { WageTarget } from "@eebra/core/wage-target";
import type { StorePolicies } from "@eebra/core/store-policies";
import type { KioskSettings } from "@eebra/core/clock-times";
import type { OpeningHours } from "@eebra/core/types";
import type { StoreWageSettings, StoreWageSettingsPatch } from "@eebra/core/store-wage-settings";
import { callApi } from "./core";
import { forgetWhoAmI } from "./me";

export interface StoreDetails {
  name: string;
  address: string | null;
  // First day of the roster week, 1 is Monday up to 7 is Sunday
  weekStartDay: number;
  // Null means not set yet, so the roster skips the cover check
  openingHours: OpeningHours | null;
}

// Null for one that isn't saved yet
export interface StoreAreaDraft {
  areaId: string | null;
  name: string;
}

// The award, state and holiday region ride along on create and edit
export type StoreChanges = Partial<StoreDetails> &
  StoreWageSettingsPatch & { policies?: Partial<StorePolicies>; kioskSettings?: Partial<KioskSettings>; areas?: StoreAreaDraft[]; wageTarget?: WageTarget | null; areaIdsSeen?: string[] };

// Older stores come back with a null award and state
export interface StoreView extends StoreDetails, StoreWageSettings {
  storeId: string;
  // Notice days, with the defaults filled in
  policies: StorePolicies;
  // Kiosk window and overstay minutes, with defaults. Older API answers may leave it out.
  kioskSettings?: KioskSettings;
  // Where in the store people work. Empty when the store doesn't use areas.
  areas: JobArea[];
  // Null when the store has none. Older API answers leave it out.
  wageTarget?: WageTarget | null;
  createdAt: string;
  updatedAt: string;
}

export async function fetchStores(): Promise<StoreView[]> {
  const listing = await callApi<{ stores: StoreView[] }>("/stores");
  return listing.stores;
}

export function createStore(
  draft: StoreDetails & StoreWageSettingsPatch & { policies?: Partial<StorePolicies>; kioskSettings?: Partial<KioskSettings>; areas?: StoreAreaDraft[]; wageTarget?: WageTarget | null },
): Promise<StoreView> {
  return callApi<StoreView>("/stores", "POST", draft);
}

export function updateStore(storeId: string, changes: StoreChanges): Promise<StoreView> {
  return callApi<StoreView>(`/stores/${encodeURIComponent(storeId)}`, "PATCH", changes);
}

// A store the owner removed: hidden everywhere, nothing deleted yet
export interface RemovedStoreView {
  storeId: string;
  name: string;
  address: string | null;
  createdAt: string;
  removedAt: string;
  removedByEmail: string | null;
  hasClockRecords: boolean;
  // Null when it doesn't have to wait
  deletableFrom: string | null;
  canDeleteNow: boolean;
  // Set when a delete for good was started and hasn't finished
  deletingSince: string | null;
  deletingByEmail: string | null;
}

export interface StoreDeletionStep {
  done: boolean;
  removedCount: number;
  waitSeconds: number;
}

export async function fetchRemovedStores(): Promise<RemovedStoreView[]> {
  const listing = await callApi<{ stores: RemovedStoreView[] }>("/stores/removed");
  return listing.stores;
}

export async function removeStore(storeId: string): Promise<void> {
  await callApi(`/stores/${encodeURIComponent(storeId)}/remove`, "POST", {}).finally(forgetWhoAmI);
}

export async function restoreStore(storeId: string): Promise<StoreView> {
  const reply = await callApi<{ store: StoreView }>(`/stores/${encodeURIComponent(storeId)}/restore`, "POST", {}).finally(forgetWhoAmI);
  return reply.store;
}

// Deletes one part of a removed store for good. Call again until done. The name is only needed to start.
export function deleteRemovedStore(storeId: string, confirmName: string | null): Promise<StoreDeletionStep> {
  return callApi(`/stores/${encodeURIComponent(storeId)}/delete`, "POST", confirmName === null ? {} : { confirmName });
}

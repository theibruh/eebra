import { callApi } from "./core";

// Kiosk PINs. The list says who has one, never what it is.
export interface PinInfo {
  staffId: string;
  setAt: string;
  setByEmail: string;
}

export interface PinSaved extends PinInfo {
  // Only present when Eebra made the PIN, and only this once
  pin?: string;
}

function pinRoute(storeId: string): string {
  return `/stores/${encodeURIComponent(storeId)}/pins`;
}

export async function fetchPins(storeId: string): Promise<PinInfo[]> {
  const listing = await callApi<{ pins: PinInfo[] }>(pinRoute(storeId));
  return listing.pins;
}

export function savePin(storeId: string, staffId: string, choice: { pin: string } | { generate: true }): Promise<PinSaved> {
  return callApi<PinSaved>(`${pinRoute(storeId)}/${encodeURIComponent(staffId)}`, "PUT", choice);
}

export async function clearPin(storeId: string, staffId: string): Promise<void> {
  await callApi<void>(`${pinRoute(storeId)}/${encodeURIComponent(staffId)}`, "DELETE");
}

// The caller's own kiosk PIN at each store they work at. Never the PIN itself.
export interface MyPinPlace {
  storeId: string;
  storeName: string;
  pin: { setAt: string; setByYou: boolean; setByEmail: string } | null;
}

export async function fetchMyPins(): Promise<MyPinPlace[]> {
  return (await callApi<{ places: MyPinPlace[] }>("/my/pins")).places;
}

export function saveMyPin(storeId: string, pin: string): Promise<MyPinPlace> {
  return callApi<MyPinPlace>(`/my/pins/${encodeURIComponent(storeId)}`, "PUT", { pin });
}

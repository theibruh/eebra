import { callApi } from "./core";

// Kiosk devices: wall tablets that only show the clock in screen for one store
export interface KioskView {
  deviceId: string;
  label: string;
  createdAt: string;
  createdByEmail: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  revokedByEmail: string | null;
}

function kioskRoute(storeId: string): string {
  return `/stores/${encodeURIComponent(storeId)}/kiosks`;
}

export async function fetchKiosks(storeId: string): Promise<KioskView[]> {
  const listing = await callApi<{ kiosks: KioskView[] }>(kioskRoute(storeId));
  return listing.kiosks;
}

// The key comes back once only. The caller must save it on the tablet straight away.
export function createKiosk(storeId: string, label: string): Promise<{ kiosk: KioskView; key: string }> {
  return callApi<{ kiosk: KioskView; key: string }>(kioskRoute(storeId), "POST", { label });
}

export async function revokeKiosk(storeId: string, deviceId: string): Promise<KioskView> {
  const reply = await callApi<{ kiosk: KioskView }>(
    `${kioskRoute(storeId)}/${encodeURIComponent(deviceId)}/revoke`,
    "POST",
    {},
  );
  return reply.kiosk;
}

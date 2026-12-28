import type { WeekAvailability } from "@eebra/core/staff-availability";
import type { RequestOverride, RequestStatus } from "@eebra/core/staff-requests";
import { callApi } from "./core";
import type { MyRequestPlace } from "./requests";

export interface AvailabilityView {
  availabilityId: string;
  storeId: string;
  staffId: string;
  // Only on the manager's list
  staffName?: string;
  days: WeekAvailability;
  effectiveFrom: string;
  note: string | null;
  status: RequestStatus;
  daysGiven: number;
  daysRequired: number;
  shortNotice: boolean;
  createdAt: string;
  createdByEmail: string;
  createdByManager: boolean;
  decidedAt: string | null;
  decidedByEmail: string | null;
  decisionNote: string | null;
  override: RequestOverride | null;
  cancelledAt: string | null;
  cancelledByEmail: string | null;
  updatedAt: string;
}

export interface AvailabilityDraftBody {
  days: WeekAvailability;
  effectiveFrom: string;
  note?: string | null;
}

export function fetchMyAvailability(): Promise<{ places: MyRequestPlace[]; changes: AvailabilityView[] }> {
  return callApi("/my/availability");
}

export function submitMyAvailability(storeId: string, draft: AvailabilityDraftBody, today: string): Promise<AvailabilityView> {
  return callApi<AvailabilityView>("/my/availability", "POST", { storeId, ...draft, today });
}

export function cancelMyAvailability(change: AvailabilityView, today: string): Promise<AvailabilityView> {
  return callApi<AvailabilityView>(
    `/my/availability/${encodeURIComponent(change.storeId)}/${change.effectiveFrom}/${change.availabilityId}/cancel`,
    "POST",
    { today },
  );
}

export async function fetchStoreAvailability(storeId: string, today: string): Promise<AvailabilityView[]> {
  const listing = await callApi<{ changes: AvailabilityView[] }>(`/stores/${encodeURIComponent(storeId)}/availability?today=${today}`);
  return listing.changes;
}

export function createStoreAvailability(storeId: string, staffId: string, draft: AvailabilityDraftBody, today: string, reason: string | null): Promise<AvailabilityView> {
  return callApi<AvailabilityView>(`/stores/${encodeURIComponent(storeId)}/availability`, "POST", {
    staffId,
    ...draft,
    today,
    ...(reason ? { reason } : {}),
  });
}

export function decideStoreAvailability(change: AvailabilityView, action: "approve" | "reject" | "cancel", reason: string | null): Promise<AvailabilityView> {
  return callApi<AvailabilityView>(
    `/stores/${encodeURIComponent(change.storeId)}/availability/${change.staffId}/${change.effectiveFrom}/${change.availabilityId}/decision`,
    "POST",
    { action, ...(reason ? { reason } : {}) },
  );
}

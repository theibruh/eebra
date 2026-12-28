import type { StorePolicies } from "@eebra/core/store-policies";
import type { RequestKind, RequestOverride, RequestStatus } from "@eebra/core/staff-requests";
import { callApi } from "./core";

export interface RequestView {
  requestId: string;
  storeId: string;
  staffId: string;
  // Only on the manager's list
  staffName?: string;
  kind: RequestKind;
  startDate: string;
  endDate: string;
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
  // The manager's list only: days still to come that the person has a shift on
  rosteredOn?: string[];
}

export interface MyRequestPlace {
  storeId: string;
  storeName: string;
  staffId: string;
  fullName: string;
  policies: StorePolicies;
}

export interface RequestDraftBody {
  kind: RequestKind;
  startDate: string;
  endDate: string;
  note?: string | null;
}

export function fetchMyRequests(): Promise<{ places: MyRequestPlace[]; requests: RequestView[] }> {
  return callApi("/my/requests");
}

export function submitMyRequest(storeId: string, draft: RequestDraftBody, today: string): Promise<RequestView> {
  return callApi<RequestView>("/my/requests", "POST", { storeId, ...draft, today });
}

export function cancelMyRequest(request: RequestView, today: string): Promise<RequestView> {
  return callApi<RequestView>(
    `/my/requests/${encodeURIComponent(request.storeId)}/${request.startDate}/${request.requestId}/cancel`,
    "POST",
    { today },
  );
}

export async function fetchStoreRequests(storeId: string, today: string): Promise<RequestView[]> {
  const listing = await callApi<{ requests: RequestView[] }>(`/stores/${encodeURIComponent(storeId)}/requests?today=${today}`);
  return listing.requests;
}

export function createStoreRequest(storeId: string, staffId: string, draft: RequestDraftBody, today: string, reason: string | null): Promise<RequestView> {
  return callApi<RequestView>(`/stores/${encodeURIComponent(storeId)}/requests`, "POST", {
    staffId,
    ...draft,
    today,
    ...(reason ? { reason } : {}),
  });
}

export function decideStoreRequest(request: RequestView, action: "approve" | "reject" | "cancel", reason: string | null): Promise<RequestView> {
  return callApi<RequestView>(
    `/stores/${encodeURIComponent(request.storeId)}/requests/${request.startDate}/${request.requestId}/decision`,
    "POST",
    { action, ...(reason ? { reason } : {}) },
  );
}


// ---------------------------------------------------------------- availability

import { fetchAuthSession } from "aws-amplify/auth";

export interface WhoAmIPayload {
  orgId: string;
  userId: string;
  email: string;
  role: string;
  storeIds: string[];
}

export interface StoreView {
  storeId: string;
  name: string;
  address: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoreChanges {
  name?: string;
  address?: string | null;
}

export interface StaffDetails {
  fullName: string;
  dateOfBirth: string;
  positionTitle: string | null;
  maxWeeklyHours: number | null;
  classificationLevel: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
}

export type StaffChanges = Partial<StaffDetails>;

export interface StaffView extends StaffDetails {
  staffId: string;
  storeId: string;
  createdAt: string;
  updatedAt: string;
}

export class ApiRejection extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

const apiRoot = import.meta.env.VITE_API_URL.replace(/\/+$/, "");

async function buildBearerHeader(): Promise<Record<string, string>> {
  const liveSession = await fetchAuthSession();
  const accessToken = liveSession.tokens?.accessToken?.toString();
  if (!accessToken) {
    throw new ApiRejection(401, "You are signed out.");
  }
  return { Authorization: `Bearer ${accessToken}` };
}

async function callApi<ReplyShape>(
  route: string,
  verb: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
  jsonPayload?: unknown,
): Promise<ReplyShape> {
  const outgoingHeaders = await buildBearerHeader();
  if (jsonPayload !== undefined) {
    outgoingHeaders["Content-Type"] = "application/json";
  }

  const reply = await fetch(`${apiRoot}${route}`, {
    method: verb,
    headers: outgoingHeaders,
    body: jsonPayload !== undefined ? JSON.stringify(jsonPayload) : undefined,
  });

  if (!reply.ok) {
    const failureBody = await reply.json().catch(() => null);
    throw new ApiRejection(reply.status, failureBody?.error ?? `Request failed with status ${reply.status}.`);
  }

  // A 204 reply has no body to parse
  if (reply.status === 204) {
    return undefined as ReplyShape;
  }
  return (await reply.json()) as ReplyShape;
}

export function fetchWhoAmI(): Promise<WhoAmIPayload> {
  return callApi<WhoAmIPayload>("/me");
}

export async function fetchStores(): Promise<StoreView[]> {
  const listing = await callApi<{ stores: StoreView[] }>("/stores");
  return listing.stores;
}

export function createStore(draft: { name: string; address: string | null }): Promise<StoreView> {
  return callApi<StoreView>("/stores", "POST", draft);
}

export function updateStore(storeId: string, changes: StoreChanges): Promise<StoreView> {
  return callApi<StoreView>(`/stores/${encodeURIComponent(storeId)}`, "PATCH", changes);
}

export async function removeStore(storeId: string): Promise<void> {
  await callApi<void>(`/stores/${encodeURIComponent(storeId)}`, "DELETE");
}

function staffRoute(storeId: string): string {
  return `/stores/${encodeURIComponent(storeId)}/staff`;
}

export async function fetchStaff(storeId: string): Promise<StaffView[]> {
  const listing = await callApi<{ staff: StaffView[] }>(staffRoute(storeId));
  return listing.staff;
}

export function createStaffMember(storeId: string, details: StaffDetails): Promise<StaffView> {
  return callApi<StaffView>(staffRoute(storeId), "POST", details);
}

export function updateStaffMember(storeId: string, staffId: string, changes: StaffChanges): Promise<StaffView> {
  return callApi<StaffView>(`${staffRoute(storeId)}/${encodeURIComponent(staffId)}`, "PATCH", changes);
}

export async function removeStaffMember(storeId: string, staffId: string): Promise<void> {
  await callApi<void>(`${staffRoute(storeId)}/${encodeURIComponent(staffId)}`, "DELETE");
}
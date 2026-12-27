import { callApi } from "./core";

// invited until they choose their own password, missing when the Cognito sign in is gone
export type ManagerStatus = "invited" | "active" | "missing";

export interface ManagerView {
  userId: string;
  email: string;
  storeIds: string[];
  status: ManagerStatus;
  invitedAt: string;
  adminAccess: boolean;
  adminAccessSince: string | null;
  // On a Staff list too, so they can go back to being staff
  worksShifts?: boolean;
}

export async function fetchManagers(): Promise<ManagerView[]> {
  const listing = await callApi<{ managers: ManagerView[] }>("/managers");
  return listing.managers;
}

// promoted is true when the email already signed in as staff and now manages these stores too
export function inviteManager(email: string, storeIds: string[]): Promise<{ manager: ManagerView; promoted?: boolean }> {
  return callApi<{ manager: ManagerView; promoted?: boolean }>("/managers", "POST", { email, storeIds });
}

export async function updateManagerStores(userId: string, storeIds: string[]): Promise<ManagerView> {
  const reply = await callApi<{ manager: ManagerView }>(`/managers/${encodeURIComponent(userId)}`, "PATCH", {
    storeIds,
  });
  return reply.manager;
}

export async function setManagerAdminAccess(userId: string, adminAccess: boolean): Promise<ManagerView> {
  const reply = await callApi<{ manager: ManagerView }>(`/managers/${encodeURIComponent(userId)}`, "PATCH", { adminAccess });
  return reply.manager;
}

// A new temporary password by email, for a manager who hasn't signed in yet
export async function resendManagerInvite(userId: string): Promise<void> {
  await callApi<{ email: string }>(`/managers/${encodeURIComponent(userId)}/invite`, "POST");
}

// Back to staff: same sign in, only their own shifts from now on
export async function makeManagerStaff(userId: string): Promise<void> {
  await callApi<void>(`/managers/${encodeURIComponent(userId)}/make-staff`, "POST", {});
}

export async function removeManager(userId: string): Promise<void> {
  await callApi<void>(`/managers/${encodeURIComponent(userId)}`, "DELETE");
}

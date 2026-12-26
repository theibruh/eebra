import type { ActivityKind } from "@eebra/core/activity";
import { callApi } from "./core";

// One line of the activity history. `what` reads on from the name: "approved their own annual leave, 4 to 6 Jan".
export interface ActivityEntry {
  id: string;
  at: string;
  kind: ActivityKind;
  action: string;
  storeId: string | null;
  storeName: string | null;
  byUserId: string;
  byEmail: string;
  byRole: string;
  what: string;
  before: string | null;
  after: string | null;
  ownItem: boolean;
  usedAdminAccess: boolean;
}

export interface ActivityPerson {
  userId: string;
  email: string;
  role: string;
  name: string | null;
}

export interface ActivityFilters {
  store: string;
  by: string;
  kind: string;
}

export interface ActivityPagePayload {
  entries: ActivityEntry[];
  // Where the next page starts. Set with few or no entries when there was a lot to look through.
  nextBefore: string | null;
  // Only with the first page
  people?: ActivityPerson[];
}

export function fetchActivity(filters: ActivityFilters, before: string | null): Promise<ActivityPagePayload> {
  const query = new URLSearchParams();
  if (filters.store) query.set("store", filters.store);
  if (filters.by) query.set("by", filters.by);
  if (filters.kind) query.set("kind", filters.kind);
  if (before) query.set("before", before);
  const text = query.toString();
  return callApi<ActivityPagePayload>(`/activity${text ? `?${text}` : ""}`);
}

import type { AttentionStoreInput } from "@eebra/core/attention";
import { callApi } from "./core";

export interface AttentionPayload {
  today: string;
  // Every store the caller can access: owners all of them, managers their own
  stores: AttentionStoreInput[];
}

// today is the browser's own date, so "this week" matches what the person sees
export function fetchAttention(today: string): Promise<AttentionPayload> {
  return callApi<AttentionPayload>(`/attention?today=${encodeURIComponent(today)}`);
}


// ---------------------------------------------------------------- time off requests

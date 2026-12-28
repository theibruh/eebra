import type { Notice } from "@eebra/core/my-notices";
import type { MyShiftView } from "./my-roster";
import { localToday } from "../dates";
import { callApi } from "./core";

export type MyNotice = Notice<MyShiftView> & { isNew: boolean };

export interface MyNoticesPayload {
  // Newest first, the last 30 days
  notices: MyNotice[];
  newCount: number;
  readAt: string;
}

// The bell is on every page, so moving between pages doesn't ask again for a few minutes. The page itself always asks.
const REUSE_MS = 5 * 60_000;
const NOTICES_SEEN = "eebra:noticesSeen";

let recent: { promise: Promise<MyNoticesPayload>; askedAt: number } | null = null;
let rememberedCount: number | null = null;

export function fetchMyNotices(fresh = false): Promise<MyNoticesPayload> {
  const now = Date.now();
  if (!fresh && recent && now - recent.askedAt < REUSE_MS) return recent.promise;
  const entry = { promise: callApi<MyNoticesPayload>(`/my/notices?today=${encodeURIComponent(localToday())}`), askedAt: now };
  recent = entry;
  entry.promise.then(
    (payload) => {
      if (recent === entry) rememberedCount = payload.newCount;
    },
    () => {
      if (recent === entry) recent = null;
    },
  );
  return entry.promise;
}

// They have looked at everything up to readAt, so the bell goes quiet
export async function markNoticesSeen(readAt: string): Promise<void> {
  await callApi<void>("/my/notices/seen", "POST", { upTo: readAt });
  recent = null;
  rememberedCount = 0;
  window.dispatchEvent(new Event(NOTICES_SEEN));
}

export function onNoticesSeen(listener: () => void): () => void {
  window.addEventListener(NOTICES_SEEN, listener);
  return () => window.removeEventListener(NOTICES_SEEN, listener);
}

export function lastNoticeCount(): number | null {
  return rememberedCount;
}

export function forgetMyNotices(): void {
  recent = null;
  rememberedCount = null;
}

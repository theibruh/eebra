// Open shifts and shifts staff offer: the manager's list, and a staff member's own side of it
import type { JobArea } from "@eebra/core/job-areas";
import type { PlannedBreak } from "@eebra/core/shift-breaks";
import type { OfferedShift, ShiftOfferKind, ShiftOfferStatus } from "@eebra/core/shift-offers";
import type { ShiftDetailsChange } from "./rosters";
import { callApi } from "./core";

function offersRoute(storeId: string): string {
  return `/stores/${encodeURIComponent(storeId)}/open-shifts`;
}

export interface ShiftOfferView {
  date: string;
  offerId: string;
  weekStart: string;
  kind: ShiftOfferKind;
  status: ShiftOfferStatus;
  // Sent back with an answer, so one made on an old view is refused
  version: number;
  shift: OfferedShift;
  // Who offers it, null for a shift a manager left open
  ownerStaffId: string | null;
  ownerName: string | null;
  // Offered to this one person only
  toName: string | null;
  saidNo: boolean;
  createdAt: string;
  createdByEmail: string;
  filledByName: string | null;
  answeredAt: string | null;
  answeredByEmail: string | null;
  // The roster changed since it was offered, so it can't be given away any more
  changed: boolean;
  locked: boolean;
  // block: why they can't take it now, in words
  asks: { staffId: string; fullName: string; at: string; block: string | null }[];
}

export async function fetchShiftOffers(storeId: string): Promise<ShiftOfferView[]> {
  return (await callApi<{ offers: ShiftOfferView[] }>(offersRoute(storeId))).offers;
}

export function leaveShiftOpen(
  storeId: string,
  shift: { date: string; staffNote: string | null; areaId?: string | null } & ({ templateId: string } | { times: NonNullable<ShiftDetailsChange["times"]> }),
): Promise<{ date: string; offerId: string }> {
  return callApi(offersRoute(storeId), "POST", shift);
}

export function approveShiftOffer(storeId: string, offer: ShiftOfferView, staffId: string): Promise<{ staffId: string; fullName: string; published: boolean }> {
  return callApi(`${offersRoute(storeId)}/${offer.date}/${offer.offerId}/approve`, "POST", { staffId, version: offer.version });
}

export function closeShiftOffer(storeId: string, offer: ShiftOfferView): Promise<void> {
  return callApi(`${offersRoute(storeId)}/${offer.date}/${offer.offerId}/close`, "POST", { version: offer.version });
}

// ---------------------------------------------------------------- staff

export interface MyOfferView {
  storeId: string;
  storeName: string;
  date: string;
  offerId: string;
  shift: { templateName: string; startTime: string; endTime: string; unpaidBreakMinutes: number; breaks: PlannedBreak[] | null; staffNote: string | null; area: JobArea | null };
  // Whose shift it is, null for one a manager left open
  fromName: string | null;
  // Offered to them only
  toMe: boolean;
  asked: boolean;
  // yours: a manager gave it to them. gone: to someone else. closed: nobody gets it.
  state: "open" | "yours" | "gone" | "closed";
  // Why they can't have it now after asking, in words
  block: string | null;
}

// A shift of their own that they offered
export interface MyOwnOffer {
  storeId: string;
  date: string;
  status: ShiftOfferStatus;
  toName: string | null;
  saidNo: boolean;
  askedCount: number;
  filledByName: string | null;
  changed: boolean;
}

export interface MyOffersPayload {
  offers: MyOfferView[];
  mine: MyOwnOffer[];
}

export function fetchMyOffers(): Promise<MyOffersPayload> {
  return callApi<MyOffersPayload>("/my/open-shifts");
}

export async function fetchWhoCouldTake(storeId: string, date: string): Promise<{ staffId: string; fullName: string }[]> {
  const query = `storeId=${encodeURIComponent(storeId)}&date=${encodeURIComponent(date)}`;
  return (await callApi<{ people: { staffId: string; fullName: string }[] }>(`/my/open-shifts/people?${query}`)).people;
}

// toStaffId null: everyone who could work it
export function offerMyShift(storeId: string, date: string, toStaffId: string | null): Promise<{ date: string }> {
  return callApi("/my/open-shifts", "POST", { storeId, date, toStaffId });
}

export function keepMyShift(storeId: string, date: string): Promise<void> {
  return callApi("/my/open-shifts/withdraw", "POST", { storeId, date });
}

export function answerOffer(offer: MyOfferView, answer: "ask" | "takeBack" | "no"): Promise<void> {
  return callApi("/my/open-shifts/answers", "POST", { storeId: offer.storeId, date: offer.date, offerId: offer.offerId, answer });
}

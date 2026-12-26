// Sending worked hours to Xero: the connection, what is matched to what, and each pay period
import type { XeroBlock, XeroLists, XeroMatch, XeroPeriod, XeroSendState } from "@eebra/core/xero-timesheets";
import type { MyobByHand } from "@eebra/core/myob-timesheets";
import { callApi } from "./core";

export interface XeroConnectionView {
  available: true;
  isOwner: boolean;
  maySend: boolean;
  status: "none" | "choosing" | "connected" | "reconnect";
  // Only while not connected, for the owner: whether Eebra can take one more business
  hasRoom?: boolean | null;
  businessName?: string | null;
  connectedAt?: string;
  connectedByEmail?: string | null;
  managersMaySend?: boolean;
  choices?: { tenantId: string; name: string }[];
  // Null until read from Xero the first time, or for a manager who may not send
  lists?: (XeroLists & { readAt: string }) | null;
  match?: XeroMatch;
  matchUpdatedAt?: string | null;
  // Straight after disconnecting, when Xero may still list Eebra
  endInXero?: boolean;
}

export interface XeroPersonSend {
  staffId: string;
  state: XeroSendState;
  hours: number;
  sentHours: number | null;
  xeroHours: number | null;
  changedSince: boolean;
  sentToOther: string | null;
  nothingToSend: boolean;
  reason: string | null;
  at: string | null;
  byEmail: string | null;
}

export interface XeroPeriodView {
  period: XeroPeriod;
  // Sent back with the send, so nobody sends hours that changed after they looked
  seen: string;
  serverTime: string;
  blocks: XeroBlock[];
  payTypes: { key: string; payType: string; percent: number | null; hours: number }[];
  staffIds: string[];
  names: Record<string, string>;
  people: XeroPersonSend[];
  notInXero: string[];
  otherCalendar: string[];
  notCosted: { staffId: string; hours: number; reason: string }[];
  byHand: MyobByHand[];
  emptyWeeks: string[];
  waiting: number;
  busySeconds: number;
  // After a send only
  someoneElse?: boolean;
  trouble?: "busy" | "access" | "noPayroll" | "refused" | "noAnswer";
  troubleWords?: string;
  busyDay?: boolean;
}

const at = (storeId: string, path = "") => `/stores/${encodeURIComponent(storeId)}/xero${path}`;

export const fetchXero = (storeId: string) => callApi<XeroConnectionView | { available: false }>(at(storeId));
export const startXeroConnect = (storeId: string) => callApi<{ url: string }>(at(storeId, "/connect"), "POST", {});
export const finishXeroConnect = (storeId: string, code: string, state: string) => callApi<XeroConnectionView>(at(storeId, "/finish"), "POST", { code, state });
export const chooseXeroBusiness = (storeId: string, tenantId: string) => callApi<XeroConnectionView>(at(storeId, "/choose"), "POST", { tenantId });
export const disconnectXero = (storeId: string) => callApi<XeroConnectionView>(at(storeId, "/disconnect"), "POST", {});
export const letManagersSend = (storeId: string, managersMaySend: boolean) => callApi<XeroConnectionView>(at(storeId, "/settings"), "PATCH", { managersMaySend });
export const readXeroLists = (storeId: string) => callApi<{ lists: XeroLists & { readAt: string } }>(at(storeId, "/lists"), "POST", {});
export const saveXeroMatch = (storeId: string, match: XeroMatch, expectUpdatedAt: string | null) => callApi<{ match: XeroMatch; matchUpdatedAt: string }>(at(storeId, "/match"), "PUT", { match, expectUpdatedAt });
export const fetchXeroPeriod = (storeId: string, calendarId: string, date: string) =>
  callApi<XeroPeriodView>(at(storeId, `/period?calendarId=${encodeURIComponent(calendarId)}&date=${encodeURIComponent(date)}`));
export const sendToXero = (storeId: string, calendarId: string, date: string, seen: string, tryAgainBefore: string | null) =>
  callApi<XeroPeriodView>(at(storeId, "/send"), "POST", { calendarId, date, seen, tryAgainBefore });
export const checkXero = (storeId: string, calendarId: string, date: string) => callApi<XeroPeriodView>(at(storeId, "/check"), "POST", { calendarId, date });

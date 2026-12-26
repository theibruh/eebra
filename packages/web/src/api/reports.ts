import type { RecordsEarlierRequests, RecordsRequest, StoreRecordsDays, StoreRecordsStart } from "@eebra/core/store-records";
import type { StoreTimeZone } from "@eebra/core/kiosk";
import type { RosteredShift, RosteredWeekInfo } from "@eebra/core/rostered-side";
import { callApi } from "./core";
import type { ClockDecisionKind, ClockDecisionChoice } from "./inbox";
import type { ClockTimeRecordView } from "./clock-times";

// Raw data for the wage cost report: up to 6 whole roster weeks, costed in the browser
export interface CostReportView {
  from: string;
  weekStarts: string[];
  timeZone: StoreTimeZone | null;
  serverTime: string;
  // One per week asked for: whether its shifts are the published copy or the draft
  rosterWeeks: RosteredWeekInfo[];
  shifts: RosteredShift[];
  notPublished: RosteredShift[];
  records: (Omit<ClockTimeRecordView, "forgotten" | "earlyStartMinutes" | "lateFinishMinutes" | "overstayMinutesNow" | "workedMinutes" | "rostered" | "version" | "addedBy" | "original" | "corrections"> & {
    rostered: Omit<NonNullable<ClockTimeRecordView["rostered"]>, "templateName"> | null;
  })[];
  decisions: { timeId: string; kind: ClockDecisionKind; choice: ClockDecisionChoice; finishAt: string | null }[];
}

export function fetchCostReport(storeId: string, from: string, weeks: number): Promise<CostReportView> {
  return callApi<CostReportView>(`/stores/${encodeURIComponent(storeId)}/reports/costs?from=${encodeURIComponent(from)}&weeks=${weeks}`);
}

// The owner's download of a store's records: what the store is now, then the dated records a few weeks at a time
export function fetchStoreRecords(storeId: string): Promise<StoreRecordsStart> {
  return callApi<StoreRecordsStart>(`/stores/${encodeURIComponent(storeId)}/records`);
}

export function fetchStoreRecordsDays(storeId: string, from: string, to: string): Promise<StoreRecordsDays> {
  return callApi<StoreRecordsDays>(`/stores/${encodeURIComponent(storeId)}/records/days?from=${from}&to=${to}`);
}

// Time off that began before the day and runs into it
export async function fetchEarlierRequests(storeId: string, from: string): Promise<RecordsRequest[]> {
  return (await callApi<RecordsEarlierRequests>(`/stores/${encodeURIComponent(storeId)}/records/earlier-requests?from=${from}`)).requests;
}

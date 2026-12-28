import type { PayrollMatch } from "@eebra/core/myob-timesheets";
import { callApi } from "./core";

// What this store's pay types and people are called in MYOB. updatedAt is null until someone saves it.
export interface PayrollMatchView {
  match: PayrollMatch;
  updatedAt: string | null;
}

export function fetchPayrollMatch(storeId: string): Promise<PayrollMatchView> {
  return callApi<PayrollMatchView>(`/stores/${encodeURIComponent(storeId)}/payroll-match`);
}

export function savePayrollMatch(storeId: string, match: PayrollMatch, expectUpdatedAt: string | null): Promise<PayrollMatchView> {
  return callApi<PayrollMatchView>(`/stores/${encodeURIComponent(storeId)}/payroll-match`, "PUT", { match, expectUpdatedAt });
}

import type { PlannedBreak } from "@eebra/core/shift-breaks";
import { callApi } from "./core";

function shiftTemplateRoute(storeId: string): string {
  return `/stores/${encodeURIComponent(storeId)}/shift-templates`;
}

export type ShiftPeriod = "AM" | "PM";

export interface ShiftTemplateDetails {
  name: string;
  startTime: string;
  endTime: string;
  // The unpaid total follows from the meal breaks
  breaks: PlannedBreak[];
  // Where a shift made from it goes, null for no area
  areaId: string | null;
}

export type ShiftTemplateChanges = Partial<ShiftTemplateDetails>;

export interface ShiftTemplateView extends Omit<ShiftTemplateDetails, "breaks"> {
  unpaidBreakMinutes: number;
  // Null on a shift saved before breaks had kinds and times: only the total is known
  breaks: PlannedBreak[] | null;
  templateId: string;
  storeId: string;
  period: ShiftPeriod;
  paidMinutes: number;
  crossesMidnight: boolean;
  createdAt: string;
  updatedAt: string;
}

export async function fetchShiftTemplates(storeId: string): Promise<ShiftTemplateView[]> {
  const listing = await callApi<{ templates: ShiftTemplateView[] }>(shiftTemplateRoute(storeId));
  return listing.templates;
}

export function createShiftTemplate(storeId: string, details: ShiftTemplateDetails): Promise<ShiftTemplateView> {
  return callApi<ShiftTemplateView>(shiftTemplateRoute(storeId), "POST", details);
}

export function updateShiftTemplate(
  storeId: string,
  templateId: string,
  changes: ShiftTemplateChanges,
): Promise<ShiftTemplateView> {
  return callApi<ShiftTemplateView>(
    `${shiftTemplateRoute(storeId)}/${encodeURIComponent(templateId)}`,
    "PATCH",
    changes,
  );
}

export async function removeShiftTemplate(storeId: string, templateId: string): Promise<void> {
  await callApi<void>(`${shiftTemplateRoute(storeId)}/${encodeURIComponent(templateId)}`, "DELETE");
}

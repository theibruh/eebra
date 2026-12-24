import { rulingOn } from "@eebra/core/manager-access";
import type { WhoAmIPayload } from "./api-client";

// True for a manager's own time off, availability or clock time when the owner hasn't given them admin access,
// so the page says who decides it instead of showing a button the API would refuse
export function ownerDecidesFor(profile: WhoAmIPayload | null, storeId: string, staffId: string): boolean {
  if (!profile || (profile.role !== "owner" && profile.role !== "manager")) return false;
  const role: "owner" | "manager" = profile.role;
  const person = { role, adminAccess: profile.adminAccess === true, staffLinks: profile.staffPlaces };
  return !rulingOn(person, { storeId, staffId }).allowed;
}

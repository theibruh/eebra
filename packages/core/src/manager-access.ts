import type { EebraAccessTier } from "./constants.ts";
import type { StaffLink } from "./types.ts";

// Who may decide what (agreed with Ibrahim 24 Dec 2026). A manager who also works shifts can't decide their own
// time off, availability or clock times unless the owner gave them admin access. Owners always can. Admin access
// also lets a manager unlock a locked week. It never reaches past the stores the owner gave them, and never lets
// them add or remove stores or touch managers. Pure, so the API and the screens follow the same rule.

export interface DecidingPerson {
  role: EebraAccessTier;
  adminAccess: boolean;
  // Their own Staff list entries
  staffLinks: readonly StaffLink[];
  userId?: string;
}

export interface DecidableItem {
  storeId: string;
  // Whose request, availability or clock time it is
  staffId: string;
  // The login that asked for it, when the person asked for themselves. Catches someone whose Staff list entry
  // was unlinked from their login after they asked.
  askedByUserId?: string | null;
}

export interface ItemRuling {
  // The item is about the person deciding
  own: boolean;
  allowed: boolean;
  // Allowed only because of admin access, so the write checks it is still there
  usesAdminAccess: boolean;
}

export const OWNER_DECIDES_WORDS = "The owner decides your own";
export const OWN_ITEM_MESSAGE = "The owner decides your own. Ask them to answer it, or to give you admin access";
export const ADMIN_ACCESS_GONE_MESSAGE = "Your admin access was just removed, so the owner has to do this";
export const OWN_ACCESS_MESSAGE = "Only the owner can delete your own Staff list entry or take away your own sign in";
export const MANAGER_LINK_MESSAGE = "Only the owner, or a manager with admin access, can take away the sign in of someone who is a manager";
export const OWN_PAY_DETAILS_MESSAGE = "Only the owner can change your own pay details and usual shifts. Ask them, or ask for admin access";
export const OWN_PAST_SHIFT_MESSAGE = "Only the owner can change your own shift once the day has passed. Ask them, or ask for admin access";
export const OWN_PAY_MARKS_MESSAGE = "Only the owner can set your own paid leave and pay ticks. Ask them, or ask for admin access";
export const UNLOCK_MESSAGE = "Only the owner, or a manager with admin access, can unlock a week";

export function isOwnEntry(person: Pick<DecidingPerson, "staffLinks">, storeId: string, staffId: string): boolean {
  return person.staffLinks.some((link) => link.storeId === storeId && link.staffId === staffId);
}

export function rulingOn(person: DecidingPerson, item: DecidableItem): ItemRuling {
  const asked = item.askedByUserId !== undefined && item.askedByUserId !== null && item.askedByUserId === person.userId;
  const own = isOwnEntry(person, item.storeId, item.staffId) || asked;
  if (person.role === "owner") return { own, allowed: true, usesAdminAccess: false };
  if (person.role !== "manager") return { own, allowed: false, usesAdminAccess: false };
  if (!own) return { own, allowed: true, usesAdminAccess: false };
  return { own, allowed: person.adminAccess, usesAdminAccess: person.adminAccess };
}

// A manager can put themselves on the roster and change shifts to come, since someone has to. Without admin access they
// can't touch their own shift once its day has passed, nor set what changes its pay: paid leave and the pay ticks.
export type OwnShiftChange = { marksPay: boolean; dayPassed: boolean };
export function ownShiftProblem(ruling: ItemRuling, change: OwnShiftChange): string | null {
  if (ruling.allowed) return null;
  if (change.dayPassed) return OWN_PAST_SHIFT_MESSAGE;
  return change.marksPay ? OWN_PAY_MARKS_MESSAGE : null;
}

export function mayUnlockWeek(person: Pick<DecidingPerson, "role" | "adminAccess">): boolean {
  return person.role === "owner" || (person.role === "manager" && person.adminAccess);
}

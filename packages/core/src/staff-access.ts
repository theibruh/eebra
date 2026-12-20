import type { EebraAccessTier } from "./constants.ts";
import type { StaffLink } from "./types.ts";

// Whether a person on the Staff list can sign in to Eebra
export type StaffAccessStatus = "none" | "invited" | "active";

// The parts of a login record the invite rules look at
export interface LoginSummary {
  userId: string;
  orgId: string;
  email: string;
  role: EebraAccessTier;
  staffLinks: StaffLink[];
  // Missing until the person first gets through after choosing their own password
  firstSignedInAt: string | null;
}

export interface StaffInviteFacts {
  orgId: string;
  // The Staff list entry being invited
  link: StaffLink;
  // The login already linked to that entry, or null when it has none
  linkedLogin: LoginSummary | null;
  // What the sign in service knows about the invited email:
  // null when nobody uses it, "noRecord" when it exists there with no Eebra login record
  // (an unfinished sign up), otherwise the login it belongs to
  emailLogin: LoginSummary | "noRecord" | null;
}

export type StaffInvitePlan =
  // Nobody uses the email: make a new staff login and link it
  | { kind: "create" }
  // The email is already a login in this business (staff at another store, or a manager): add the link
  | { kind: "link"; login: LoginSummary }
  // Already linked to this email and they haven't signed in yet: send the email again
  | { kind: "resend"; login: LoginSummary }
  // Already linked to this email and signed in, so there is nothing to do
  | { kind: "alreadyActive" }
  // The entry is linked to a different login. Remove that access first.
  | { kind: "linkedToOtherLogin"; linkedEmail: string }
  // That login already belongs to another person on this store's Staff list
  | { kind: "loginTakenAtStore" }
  // The email belongs to another business on Eebra
  | { kind: "otherBusiness" }
  // The email exists in the sign in service with no Eebra login (an unfinished sign up)
  | { kind: "unfinishedAccount" };

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Matches the Staff list's contact email limit, since the invite email becomes their contact email
export const INVITE_EMAIL_CEILING = 120;

// Trims and lowercases, so "Sam@Shop.com " and "sam@shop.com" are one login. Null when not an email.
export function normalizeInviteEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > INVITE_EMAIL_CEILING || !EMAIL_SHAPE.test(email)) return null;
  return email;
}

export function sameLink(left: StaffLink, right: StaffLink): boolean {
  return left.storeId === right.storeId && left.staffId === right.staffId;
}

// Decides what pressing Invite does, from what is already saved. Pure, so the backend only reads and writes.
export function planStaffInvite(facts: StaffInviteFacts): StaffInvitePlan {
  const { orgId, link, linkedLogin, emailLogin } = facts;

  if (linkedLogin) {
    const sameLogin = emailLogin !== null && emailLogin !== "noRecord" && emailLogin.userId === linkedLogin.userId;
    if (!sameLogin) return { kind: "linkedToOtherLogin", linkedEmail: linkedLogin.email };
    return linkedLogin.firstSignedInAt ? { kind: "alreadyActive" } : { kind: "resend", login: linkedLogin };
  }

  if (emailLogin === null) return { kind: "create" };
  if (emailLogin === "noRecord") return { kind: "unfinishedAccount" };
  if (emailLogin.orgId !== orgId) return { kind: "otherBusiness" };

  // One person per login per store: two entries at one store would be two different people
  if (emailLogin.staffLinks.some((existing) => existing.storeId === link.storeId)) {
    return { kind: "loginTakenAtStore" };
  }
  return { kind: "link", login: emailLogin };
}

export function staffAccessStatus(linkedLogin: LoginSummary | null): StaffAccessStatus {
  if (!linkedLogin) return "none";
  return linkedLogin.firstSignedInAt ? "active" : "invited";
}

export type AccessRemovalPlan =
  // Only take the link off; the login stays (more links left, or it is an owner or manager)
  | { kind: "unlink"; remainingLinks: StaffLink[] }
  // A staff login with no links left: delete the login too
  | { kind: "deleteLogin" };

export function planAccessRemoval(login: LoginSummary, link: StaffLink): AccessRemovalPlan {
  const remainingLinks = login.staffLinks.filter((existing) => !sameLink(existing, link));
  if (login.role === "staff" && remainingLinks.length === 0) return { kind: "deleteLogin" };
  return { kind: "unlink", remainingLinks };
}

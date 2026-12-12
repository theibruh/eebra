import type { EebraAccessTier } from "./constants.ts";

export interface OrgRecord {
  PK: string;
  SK: "META";
  orgId: string;
  name: string;
  plan: "free" | "pro";
  createdAt: string;
}

export interface UserRecord {
  PK: string;
  SK: string;
  GSI1PK: string;
  GSI1SK: "USER";
  orgId: string;
  userId: string;
  cognitoSub: string;
  email: string;
  name: string | null;
  role: EebraAccessTier;
  storeIds: string[];
  createdAt: string;
}

export interface AuthenticatedContext {
  orgId: string;
  userId: string;
  cognitoSub: string;
  email: string;
  role: EebraAccessTier;
  storeIds: string[];
}

// Stored as PK ORG#<orgId>, SK STORE#<storeId>
export interface StoreRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  name: string;
  address: string | null;
  createdAt: string;
  updatedAt: string;
}

// What the client sends when creating or editing a store
export interface StoreDraft {
  name: string;
  address: string | null;
}

// Stored as PK STORE#<storeId>, SK STAFF#<staffId>
export interface StaffRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  staffId: string;
  fullName: string;
  // Calendar date as YYYY-MM-DD, used by the wage engine to pick the age bracket
  dateOfBirth: string;
  positionTitle: string | null;
  maxWeeklyHours: number | null;
  classificationLevel: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  createdAt: string;
  updatedAt: string;
}

// What the client sends when creating or editing a staff member
export interface StaffDraft {
  fullName: string;
  dateOfBirth: string;
  positionTitle: string | null;
  maxWeeklyHours: number | null;
  classificationLevel: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
}
import type { RosterAccessTier } from "./constants.ts";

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
  role: RosterAccessTier;
  storeIds: string[];
  createdAt: string;
}

export interface AuthenticatedContext {
  orgId: string;
  userId: string;
  cognitoSub: string;
  email: string;
  role: RosterAccessTier;
  storeIds: string[];
}
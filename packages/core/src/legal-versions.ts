// Which wording of the terms an owner agreed to, and which privacy notice staff and managers were shown. Changing
// one of these asks (or tells) everyone again the next time they open Eebra, so only change it when the new wording
// matters to them. The words are in packages/core/src/legal, and its test fails when they change without a decision.
export const TERMS_VERSION = "draft-2026-12-29b";
export const NOTICE_VERSION = "draft-2026-12-29";

// Kept on the login record, so every page load knows without another read
export interface SeenWording {
  version: string;
  at: string;
}

// The lasting proof, one for each person and version, never changed.
// Stored as PK ORG#<orgId>, SK AGREED#<version>#<userId>
export interface TermsAgreementRecord {
  PK: string;
  SK: string;
  orgId: string;
  userId: string;
  email: string;
  version: string;
  agreedAt: string;
}

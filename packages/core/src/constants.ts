export const EEBRA_ACCESS_TIERS = ["owner", "manager", "staff"] as const;

export type EebraAccessTier = (typeof EEBRA_ACCESS_TIERS)[number];

// Where people go for help. Shown on the Help and Settings pages and in every limit only Eebra can lift
export const SUPPORT_EMAIL = "eebrasupport@gmail.com";

// Most managers one organisation can have. The backend enforces it and the Managers page shows it
export const MANAGER_CEILING = 100;

// Most staff logins one organisation can have, separate from managers. The backend enforces it
export const STAFF_ACCOUNT_CEILING = 1000;

// 38 hours is a full time week under every award Eebra has
export const FULL_TIME_WEEK_MINUTES = 38 * 60;

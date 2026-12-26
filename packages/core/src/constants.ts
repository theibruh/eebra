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

// The most a business can add. Far past any real shop, so only a runaway script or someone filling the table meets them.
// Removed stores count until they are deleted for good.
export const STORE_CEILING = 200;
export const STORE_STAFF_CEILING = 1000;
export const STORE_TEMPLATE_CEILING = 200;

// Most invite emails one business can send in a day, and the most that go to one address
export const INVITES_PER_DAY = 30;
export const INVITES_PER_ADDRESS_PER_DAY = 5;

// How many time off requests and availability changes one person can send a store in a day, cancelled ones included
export const ASKS_PER_DAY = 20;

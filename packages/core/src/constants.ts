export const EEBRA_ACCESS_TIERS = ["owner", "manager", "staff"] as const;

export type EebraAccessTier = (typeof EEBRA_ACCESS_TIERS)[number];

// Where people go when they hit a limit only Eebra can lift. Change it here once there is an official address
export const SUPPORT_EMAIL = "theibruh1234@gmail.com";

// Most managers one organisation can have. The backend enforces it and the Managers page shows it
export const MANAGER_CEILING = 100;

// Most staff logins one organisation can have, separate from managers. The backend enforces it
export const STAFF_ACCOUNT_CEILING = 1000;

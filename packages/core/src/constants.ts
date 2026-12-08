export const EEBRA_ACCESS_TIERS = ["owner", "manager", "staff"] as const;

export type EebraAccessTier = (typeof EEBRA_ACCESS_TIERS)[number];
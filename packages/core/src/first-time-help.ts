// First time help: the tips people see once, and the Get started checklist on the Dashboard.
// Which tips someone has seen is kept on their login (USER# item, seenTips), so it follows them
// from phone to computer. Only ids from this list are accepted, so nothing else can fill the item.

export const TIP_IDS = [
  // The Get started checklist. Seen means it was hidden or finished, and it never comes back.
  "gettingStarted",
  // The Dashboard card offering to set up a clock in tablet. Seen means they chose Not now.
  "dashboardKiosk",
  // Roster page
  "rosterTapShift",
  "rosterSickCall",
  "rosterFill",
  "rosterPublish",
  "rosterCostChip",
  "rosterSuggest",
  // Staff page
  "staffStandingTab",
  "staffTap",
  "staffKioskPin",
  // Stores page
  "storesOpeningHours",
  "storesKiosk",
  // Kiosk page
  "kioskOnTablet",
  // Shifts page
  "shiftsFirstShift",
  // Inbox (clock time decisions)
  "inboxDecide",
  // Reports page
  "reportsPeriod",
  // My shifts (staff)
  "myAgreeChange",
  "myTimeOff",
] as const;

export type TipId = (typeof TIP_IDS)[number];

const TIP_ID_SET: ReadonlySet<string> = new Set(TIP_IDS);

export function isTipId(value: unknown): value is TipId {
  return typeof value === "string" && TIP_ID_SET.has(value);
}

// What a stored list reads as: known ids only, each once. Missing or broken reads as nothing seen.
export function readSeenTips(raw: unknown): TipId[] {
  if (!Array.isArray(raw)) return [];
  const seen: TipId[] = [];
  for (const entry of raw) {
    if (isTipId(entry) && !seen.includes(entry)) seen.push(entry);
  }
  return seen;
}

// Tips that were remembered per browser before they moved onto the account. A browser that already
// says "seen" marks them on the account once, so nobody sees a tip again they already dismissed.
export const LEGACY_TIP_KEYS: Readonly<Record<string, TipId>> = {
  "eebra.tip.sickCall": "rosterSickCall",
  "eebra.tip.staffTap": "staffTap",
  "eebra.tip.agreeChange": "myAgreeChange",
};

export interface TipCandidate {
  id: TipId;
  // Whether the thing the tip talks about is on the page right now
  when: boolean;
}

// One tip at a time: the first candidate that applies and was not seen yet, in the page's order
export function firstUnseenTip(candidates: readonly TipCandidate[], seen: ReadonlySet<string>): TipId | null {
  for (const candidate of candidates) {
    if (candidate.when && !seen.has(candidate.id)) return candidate.id;
  }
  return null;
}

// What the checklist needs to know about each store the owner has
export interface GettingStartedStore {
  storeId: string;
  name: string;
  hasAward: boolean;
  hasOpeningHours: boolean;
  staffCount: number;
  hasStandingShifts: boolean;
  hasShiftTemplates: boolean;
  hasPublished: boolean;
}

export type GettingStartedStepId = "addStore" | "award" | "openingHours" | "shifts" | "staff" | "standingShifts" | "publish";

export interface GettingStartedStep {
  id: GettingStartedStepId;
  done: boolean;
  // Optional steps never hold the list open: a store of casuals may have no usual weekly shifts
  optional: boolean;
  // The store the link should open: the first one (by name) still missing this, else the first store.
  // Null when there is no store yet.
  storeId: string | null;
}

export interface GettingStartedProgress {
  steps: GettingStartedStep[];
  doneCount: number;
  requiredCount: number;
  // Every required step is done
  allDone: boolean;
}

// Each step ticks itself off once any store has it. Pure, so it runs in the browser on the Dashboard's data.
export function gettingStartedSteps(stores: readonly GettingStartedStore[]): GettingStartedProgress {
  const ordered = [...stores].sort((left, right) => left.name.localeCompare(right.name));
  const firstStoreId = ordered[0]?.storeId ?? null;
  const step = (id: GettingStartedStepId, has: (store: GettingStartedStore) => boolean, optional = false): GettingStartedStep => {
    const done = ordered.some(has);
    const missing = ordered.find((store) => !has(store));
    return { id, done, optional, storeId: done ? firstStoreId : (missing?.storeId ?? firstStoreId) };
  };

  const steps: GettingStartedStep[] = [
    { id: "addStore", done: ordered.length > 0, optional: false, storeId: firstStoreId },
    step("award", (store) => store.hasAward),
    step("openingHours", (store) => store.hasOpeningHours),
    step("shifts", (store) => store.hasShiftTemplates),
    step("staff", (store) => store.staffCount > 0),
    step("standingShifts", (store) => store.hasStandingShifts, true),
    step("publish", (store) => store.hasPublished),
  ];
  const required = steps.filter((entry) => !entry.optional);
  const doneCount = required.filter((entry) => entry.done).length;
  return { steps, doneCount, requiredCount: required.length, allDone: doneCount === required.length };
}

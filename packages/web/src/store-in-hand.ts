// The store a person is working in, kept while this tab stays open, so moving from the Roster to Clock times doesn't
// quietly go back to their main store. By person, since a shop's computer is often shared. Only an id is kept, and it
// is used only when the API's own list still has that store.
const KEY = "eebra.storeInHand.";

export function storeInHand(userId: string | undefined): string | null {
  if (!userId) return null;
  try {
    return sessionStorage.getItem(KEY + userId);
  } catch {
    return null;
  }
}

// After signing out: the next sign in opens on the main store again
export function forgetStoresInHand(): void {
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(KEY)) sessionStorage.removeItem(key);
  } catch {
    // Storage switched off: nothing was kept
  }
}

// null forgets it, so the next page opens on their main store
export function keepStoreInHand(userId: string | undefined, storeId: string | null): void {
  if (!userId) return;
  try {
    if (storeId) sessionStorage.setItem(KEY + userId, storeId);
    else sessionStorage.removeItem(KEY + userId);
  } catch {
    // Storage switched off: each page opens on their main store
  }
}

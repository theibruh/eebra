import { useSyncExternalStore } from "react";

// The same test as every phone and tablet media query in the CSS, so script and styles agree
const PHONE_LAYOUT_QUERY = "(max-width: 1024px), (pointer: coarse) and (max-width: 1400px)";

function subscribe(listener: () => void): () => void {
  const query = window.matchMedia(PHONE_LAYOUT_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

// True while the page shows its phone and tablet layout
export function usePhoneLayout(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(PHONE_LAYOUT_QUERY).matches);
}

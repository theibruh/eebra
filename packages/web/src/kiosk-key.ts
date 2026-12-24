// The kiosk's own key lives on the tablet only
const STORAGE_KEY = "eebra.kioskKey";

export function readKioskKey(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveKioskKey(key: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, key);
  } catch {
    // Storage blocked: the kiosk page will say this tablet isn't a kiosk
  }
}

export function clearKioskKey(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear
  }
}

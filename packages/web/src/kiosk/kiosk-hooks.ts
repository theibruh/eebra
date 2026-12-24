import { useCallback, useEffect, useRef, useState } from "react";

// True while the screen that sent a request is still showing, so a slow reply never lands on the next person
export function useStillShowing() {
  const showing = useRef(true);
  useEffect(() => {
    showing.current = true;
    return () => {
      showing.current = false;
    };
  }, []);
  return showing;
}

// Keeps the tablet's screen on while the kiosk is showing. Browsers drop the lock when the page is hidden,
// so it is asked for again when the page comes back, and on the next tap after a refusal (some browsers only
// allow it after a tap). Returns whether a lock is held right now; the help screen always gives the tablet's
// own auto lock setting as the backup, since some home screen apps accept the lock and still dim.
export function useWakeLock(active: boolean): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!active || typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let abandoned = false;
    const ask = async () => {
      if (document.visibilityState !== "visible" || (lock && !lock.released)) return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (abandoned) {
          void next.release();
          return;
        }
        lock = next;
        setHeld(true);
        next.addEventListener("release", () => {
          if (!abandoned) setHeld(false);
        });
      } catch {
        // Refused (low battery, power saving or no tap yet): asked again on the next tap
        if (!abandoned) setHeld(false);
      }
    };
    void ask();
    const onVisible = () => {
      if (document.visibilityState === "visible") void ask();
    };
    const onTap = () => void ask();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pointerdown", onTap);
    return () => {
      abandoned = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pointerdown", onTap);
      if (lock) void lock.release();
    };
  }, [active]);
  return held;
}

// The kiosk's own manifest and home screen tags, only while a kiosk page shows, so adding it to the home screen
// opens the kiosk full screen and the rest of Eebra installs as normal
export function useKioskHeadTags() {
  useEffect(() => {
    const added: HTMLElement[] = [];
    const add = (tag: "link" | "meta", attributes: Record<string, string>) => {
      const element = document.createElement(tag);
      for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
      document.head.appendChild(element);
      added.push(element);
    };
    add("link", { rel: "manifest", href: "/kiosk.webmanifest" });
    add("link", { rel: "apple-touch-icon", href: "/kiosk-icon-192.png" });
    add("meta", { name: "apple-mobile-web-app-capable", content: "yes" });
    add("meta", { name: "mobile-web-app-capable", content: "yes" });
    add("meta", { name: "apple-mobile-web-app-title", content: "Eebra kiosk" });
    add("meta", { name: "apple-mobile-web-app-status-bar-style", content: "default" });
    add("meta", { name: "theme-color", content: "#0d6b6b" });
    return () => {
      for (const element of added) element.remove();
    };
  }, []);
}

// Lets the kiosk page open again after a power cut while the Wi-Fi is still coming back. Live builds only:
// in development the page's files change under it all the time.
export function useKioskShell() {
  useEffect(() => {
    if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/kiosk-sw.js", { scope: "/kiosk" }).catch(() => {
      // Not allowed here (private browsing, or no https): the kiosk still works, it just needs Wi-Fi to open
    });
  }, []);
}

// Back buttons and edge swipes stay on the kiosk. Browsers skip history entries made without a tap, so the extra
// entry is added on the first tap, and again each time it is used up.
export function useStayOnKiosk(active: boolean) {
  useEffect(() => {
    if (!active) return;
    let guarded = false;
    const guard = () => {
      if (guarded) return;
      window.history.pushState(window.history.state, "", window.location.href);
      guarded = true;
    };
    const onBack = () => {
      guarded = false;
      guard();
    };
    window.addEventListener("pointerdown", guard);
    window.addEventListener("popstate", onBack);
    return () => {
      window.removeEventListener("pointerdown", guard);
      window.removeEventListener("popstate", onBack);
    };
  }, [active]);
}

const UPDATE_CHECK_MS = 30 * 60_000;
// How long before the same version may be tried again, when the first reload came up on the old page
const UPDATE_RETRY_MS = 6 * 60 * 60_000;
const UPDATE_TRIED_KEY = "eebra.kioskUpdateTried";

function appScriptOf(html: string): string | null {
  return /<script[^>]+src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1] ?? null;
}

// A wall tablet is never reloaded by hand, so while it rests on the names it looks for a newer Eebra twice an hour
// and reloads into it. Each new version is tried once every few hours, so a half finished release can't make it reload in circles.
export function useSelfUpdate(resting: boolean) {
  const lastCheck = useRef(Date.now());
  const check = useCallback(async () => {
    lastCheck.current = Date.now();
    try {
      const running = appScriptOf(document.documentElement.outerHTML);
      const reply = await fetch("/kiosk", { cache: "no-store" });
      if (!running || !reply.ok) return false;
      const latest = appScriptOf(await reply.text());
      if (!latest || latest === running) return false;
      const [triedScript, triedAt] = (sessionStorage.getItem(UPDATE_TRIED_KEY) ?? "").split("|");
      if (triedScript === latest && Date.now() - Number(triedAt) < UPDATE_RETRY_MS) return false;
      sessionStorage.setItem(UPDATE_TRIED_KEY, `${latest}|${Date.now()}`);
      return true;
    } catch {
      // No Wi-Fi or storage switched off: looked for again next time
      return false;
    }
  }, []);
  useEffect(() => {
    if (!resting) return;
    let abandoned = false;
    const timer = window.setInterval(() => {
      if (Date.now() - lastCheck.current < UPDATE_CHECK_MS) return;
      void check().then((newer) => {
        // Someone who tapped their name meanwhile is left alone. The next half hour picks it up
        if (!newer) return;
        if (abandoned) sessionStorage.removeItem(UPDATE_TRIED_KEY);
        else window.location.reload();
      });
    }, 60_000);
    return () => {
      abandoned = true;
      window.clearInterval(timer);
    };
  }, [resting, check]);
}

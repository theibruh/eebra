import { useEffect } from "react";

// Whenever an error notice (role="alert") appears or its message changes, bring it into view if it is
// off screen. Forms keep their Save button at the bottom, so without this a refused save looks like
// nothing happened. Mounted once for the whole app.
export function ErrorScroller() {
  useEffect(() => {
    let queued = false;

    function showFirstHiddenAlert() {
      queued = false;
      const alerts = document.querySelectorAll<HTMLElement>('[role="alert"]');
      for (const alertBox of alerts) {
        if (!alertBox.textContent?.trim()) continue;
        const box = alertBox.getBoundingClientRect();
        if (box.width === 0 && box.height === 0) continue;
        // Leave room for the sticky header and the phone bottom bar
        const fullyVisible = box.top >= 64 && box.bottom <= window.innerHeight - 72;
        if (fullyVisible) continue;
        const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        alertBox.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
        return;
      }
    }

    function isAlertRelated(node: Node | null): boolean {
      const element = node instanceof Element ? node : (node?.parentElement ?? null);
      if (!element) return false;
      return element.matches('[role="alert"]') || element.closest('[role="alert"]') !== null || element.querySelector('[role="alert"]') !== null;
    }

    const observer = new MutationObserver((mutations) => {
      const relevant = mutations.some(
        (mutation) =>
          (mutation.type === "characterData" && isAlertRelated(mutation.target)) ||
          (mutation.type === "childList" && [...mutation.addedNodes].some((node) => isAlertRelated(node))),
      );
      if (!relevant || queued) return;
      queued = true;
      // After the browser has laid the new notice out
      requestAnimationFrame(showFirstHiddenAlert);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);

  return null;
}

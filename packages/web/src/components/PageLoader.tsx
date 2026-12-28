import { Component, Suspense, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { SUPPORT_EMAIL } from "@eebra/core/constants";
import { PageFileProblem, openingPages, retryFailedPages } from "../lazy-pages";
import "../pages/stores-page.css";

// Around every page: a quiet line while a page's file loads, and a way out when it can't be loaded (the connection
// dropped, or Eebra was updated while the tab was open) or the page itself breaks. Without it both are a blank screen.
export function PageLoader({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <>
      <OpeningLine />
      <PageGuard pathname={pathname}>
        <Suspense fallback={<p className="bootNote">Loading</p>}>{children}</Suspense>
      </PageGuard>
    </>
  );
}

const OPENING_AFTER_MS = 250;

// The last page stays up until the next one is ready, so on a slow phone a tap would look like it did nothing
function OpeningLine() {
  const opening = useSyncExternalStore(openingPages.watch, openingPages.count) > 0;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!opening) return;
    const timer = window.setTimeout(() => setSlow(true), OPENING_AFTER_MS);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [opening]);
  return <div role="status">{opening && slow && <p className="pageOpening">Opening the page</p>}</div>;
}

type Trouble = "none" | "file" | "page";

class PageGuard extends Component<{ pathname: string; children: ReactNode }, { trouble: Trouble }> {
  override state: { trouble: Trouble } = { trouble: "none" };

  static getDerivedStateFromError(caught: unknown): { trouble: Trouble } {
    return { trouble: caught instanceof PageFileProblem ? "file" : "page" };
  }

  // Going to another page (the back button, say) leaves the problem behind. Not done with a key, which would start every
  // page from nothing on each tap instead of keeping the last one up until the next is ready.
  override componentDidUpdate(before: { pathname: string }) {
    if (this.state.trouble === "none" || before.pathname === this.props.pathname) return;
    retryFailedPages();
    this.setState({ trouble: "none" });
  }

  override render() {
    if (this.state.trouble === "none") return this.props.children;
    const isFile = this.state.trouble === "file";
    const onKiosk = this.props.pathname === "/kiosk";
    return (
      <main className="pageStopped">
        {onKiosk && <KioskReturn />}
        <section className="readCard problemCard" role="alert">
          <h1 className="cardTitle">{onKiosk ? "The kiosk can't open yet" : isFile ? "This page didn't open" : "This page stopped working"}</h1>
          <p>
            {onKiosk
              ? "The kiosk is waiting for the internet and opens again by itself"
              : isFile
                ? "Your connection may have dropped, or Eebra was just updated. Everything you saved is safe."
                : "That's a fault in Eebra, not something you did. Everything you saved is safe. Reload the page, and if it keeps happening tell us at "}
            {!onKiosk && !isFile && <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>}
          </p>
          <div className="storeFormActions">
            <button type="button" className="primaryButton" onClick={() => window.location.reload()}>
              Reload the page
            </button>
            {!onKiosk && (
              <a className="secondaryButton" href="/">
                Go to the start
              </a>
            )}
          </div>
        </section>
      </main>
    );
  }
}

const KIOSK_RETRY_MS = 10_000;

// Nobody stands at a wall tablet to press Reload. It reloads once Eebra answers again, never into a browser error page.
function KioskReturn() {
  useEffect(() => {
    const timer = window.setInterval(() => {
      fetch("/kiosk", { cache: "no-store" })
        .then((reply) => {
          if (reply.ok) window.location.reload();
        })
        .catch(() => undefined);
    }, KIOSK_RETRY_MS);
    return () => window.clearInterval(timer);
  }, []);
  return null;
}

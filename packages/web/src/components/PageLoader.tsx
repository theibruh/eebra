import { Component, Suspense, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import "../pages/stores-page.css";

// Around every page: a quiet line while a page's file loads, and a way out when it can't be loaded (the connection
// dropped, or Eebra was updated while the tab was open) or the page itself breaks. Without it both are a blank screen.
export function PageLoader({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <PageGuard pathname={pathname}>
      <Suspense fallback={<p className="bootNote">Loading</p>}>{children}</Suspense>
    </PageGuard>
  );
}

class PageGuard extends Component<{ pathname: string; children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  override componentDidCatch(caught: unknown) {
    // Name only: nothing about a person goes in the log
    console.error(`[page] stopped: ${caught instanceof Error ? caught.name : "unknown"}`);
  }

  // Going to another page (the back button, say) leaves the problem behind. Not done with a key, which would start every
  // page from nothing on each tap instead of keeping the last one up until the next is ready.
  override componentDidUpdate(before: { pathname: string }) {
    if (this.state.broken && before.pathname !== this.props.pathname) this.setState({ broken: false });
  }

  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <main className="pageStopped">
        <section className="readCard problemCard" role="alert">
          <h1 className="cardTitle">This page didn't open</h1>
          <p>Your connection may have dropped, or Eebra was just updated. Everything you saved is safe.</p>
          <div className="storeFormActions">
          <button type="button" className="primaryButton" onClick={() => window.location.reload()}>
            Reload the page
          </button>
          <a className="secondaryButton" href="/">
            Go to the start
          </a>
          </div>
        </section>
      </main>
    );
  }
}

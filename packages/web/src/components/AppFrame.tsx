import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Wordmark } from "./Wordmark";
import { useSession } from "../session-keeper";

interface AppFrameProps {
  activeLabel: string;
  title: string;
  subtitle: string;
  initials: string;
  children: ReactNode;
}

const NAV_ENTRIES = [
  { label: "Dashboard", to: "/" },
  { label: "Roster", to: null },
  { label: "Shifts", to: "/shifts" },
  { label: "Stores", to: "/stores" },
  { label: "Staff", to: "/staff" },
];

export function AppFrame({ activeLabel, title, subtitle, initials, children }: AppFrameProps) {
  const { leave } = useSession();

  return (
    <>
      <header className="appNav">
        <Link to="/" className="appNavHome" aria-label="eebra home">
          <Wordmark sizePx={22} tone="onTeal" />
        </Link>
        <nav className="appNavLinks" aria-label="Main">
          {NAV_ENTRIES.map((entry) =>
            entry.to ? (
              <Link
                key={entry.label}
                to={entry.to}
                className={`navLink${entry.label === activeLabel ? " navLinkActive" : ""}`}
                aria-current={entry.label === activeLabel ? "page" : undefined}
              >
                {entry.label}
              </Link>
            ) : (
              <span key={entry.label} className="navLink navLinkDisabled" aria-disabled="true" title="Coming soon">
                {entry.label}
              </span>
            ),
          )}
        </nav>
        <div className="appNavTail">
          <button type="button" className="signOutButton" onClick={() => void leave()}>
            Sign out
          </button>
          <div className="avatarDot" aria-hidden="true">{initials}</div>
        </div>
      </header>
      <div className="appBand">
        <h1 className="appBandTitle">{title}</h1>
        {subtitle && <p className="appBandSub">{subtitle}</p>}
      </div>
      <main className="appMain">
        <div className="desktopHint">Eebra works best on a desktop, but you can still view and edit rosters here.</div>
        {children}
      </main>
    </>
  );
}
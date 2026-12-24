import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Wordmark } from "./Wordmark";
import { useSession } from "../session-keeper";
import { fetchInbox, lastInboxCount, onInboxChange, rememberInboxCount, type InboxPayload, type WhoAmIPayload } from "../api-client";

interface AppFrameProps {
  activeLabel: string;
  title: string;
  subtitle: string;
  // Null while the page is still loading, the account details then stay blank
  profile: WhoAmIPayload | null;
  // Optional content on the right of the cream band, such as the roster's wage cost card
  bandAside?: ReactNode;
  children: ReactNode;
}

type GlyphName = "menu" | "dashboard" | "calendar" | "clock" | "bell";

interface NavEntry {
  label: string;
  // A shorter word for the desktop top bar, where every page has to fit on one line
  barLabel?: string;
  to: string | null;
  placement: "quick" | "more";
  // Shown in the desktop top bar only when the window is wide
  wideOnly?: boolean;
  glyph?: GlyphName;
}

// Quick entries sit in the phone bottom bar, more entries live in the phone drawer.
// Desktop shows every entry inline in the top bar.
const TEAM_ENTRIES: NavEntry[] = [
  { label: "Dashboard", to: "/", placement: "quick", glyph: "dashboard" },
  { label: "Roster", to: "/roster", placement: "quick", glyph: "calendar" },
  { label: "Shifts", to: "/shifts", placement: "quick", glyph: "clock" },
  { label: "Stores", to: "/stores", placement: "more" },
  { label: "Staff", to: "/staff", placement: "more" },
  { label: "Requests", to: "/requests", placement: "more" },
  { label: "Availability", to: "/availability", placement: "more" },
  { label: "Clock times", barLabel: "Times", to: "/times", placement: "more" },
  { label: "Kiosk", to: "/kiosks", placement: "more" },
  { label: "Reports", to: "/reports", placement: "more" },
  { label: "Managers", to: "/managers", placement: "more" },
];

// The top bar has no room for it on a laptop, so there it sits in the account menu, and in the bar on a wide screen
const ACTIVITY_ENTRY: NavEntry = { label: "Activity", to: "/activity", placement: "more", wideOnly: true };

// Their own shifts, for staff and for owners or managers who also work shifts
const MY_SHIFTS_ENTRY: NavEntry = { label: "My shifts", to: "/my", placement: "quick", glyph: "calendar" };
// Asking for days off. Staff have it in their nav; owners and managers reach it from My shifts.
const TIME_OFF_ENTRY: NavEntry = { label: "Time off", to: "/my/requests", placement: "quick", glyph: "clock" };
// The weekly hours someone can work. Same reach as Time off.
const AVAILABILITY_ENTRY: NavEntry = { label: "Availability", to: "/my/availability", placement: "quick", glyph: "menu" };
const STAFF_ENTRIES = [MY_SHIFTS_ENTRY, TIME_OFF_ENTRY, AVAILABILITY_ENTRY];

// Staff see only their own pages. While the profile loads, the My shifts page assumes staff,
// and every other page assumes an owner or manager, since staff are sent away from those.
function navEntriesFor(profile: WhoAmIPayload | null, activeLabel: string): NavEntry[] {
  if (profile === null) {
    // Availability exists on both sides, so the address says which one this is
    return STAFF_ENTRIES.some((entry) => entry.label === activeLabel) && window.location.pathname.startsWith("/my") ? STAFF_ENTRIES : TEAM_ENTRIES;
  }
  if (profile.role === "staff") return STAFF_ENTRIES;
  // Every owner and manager gets it, even with no shifts of their own (the page explains that)
  return [...TEAM_ENTRIES.slice(0, 3), MY_SHIFTS_ENTRY, ...TEAM_ENTRIES.slice(3), ACTIVITY_ENTRY];
}

const GLYPH_SHAPES: Record<GlyphName, ReactNode> = {
  menu: (
    <>
      <line x1="4" x2="20" y1="6" y2="6" />
      <line x1="4" x2="20" y1="12" y2="12" />
      <line x1="4" x2="20" y1="18" y2="18" />
    </>
  ),
  dashboard: (
    <>
      <rect width="7" height="9" x="3" y="3" rx="1" />
      <rect width="7" height="5" x="14" y="3" rx="1" />
      <rect width="7" height="9" x="14" y="12" rx="1" />
      <rect width="7" height="5" x="3" y="16" rx="1" />
    </>
  ),
  calendar: (
    <>
      <path d="M8 2v4" />
      <path d="M16 2v4" />
      <rect width="18" height="18" x="3" y="4" rx="2" />
      <path d="M3 10h18" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </>
  ),
  bell: (
    <>
      <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z" />
      <path d="M10 20a2 2 0 0 0 4 0" />
    </>
  ),
};

// How many inbox items need a look: decisions waiting, new notes that need none, and anyone still clocked in past their finish.
// Asked when the page loads, when the tab comes back into view and when the inbox changes. Never on a timer.
let inboxAskSeq = 0;

// Waiting decisions, new notes that need no decision, and overstays
function inboxCountOf(inbox: InboxPayload): number {
  return inbox.waitingCount + inbox.notes.filter((note) => note.unread && !note.waiting).length + inbox.live.length;
}

function useInboxCount(enabled: boolean): number | null {
  // Starts from the last count, so moving between pages doesn't blink the badge off
  const [count, setCount] = useState<number | null>(lastInboxCount());
  useEffect(() => {
    if (!enabled) return;
    let abandoned = false;
    function ask(fresh: boolean) {
      inboxAskSeq += 1;
      const seq = inboxAskSeq;
      fetchInbox(fresh)
        .then((inbox) => {
          // A slower older answer never replaces a newer one
          if (abandoned || seq !== inboxAskSeq) return;
          const next = inboxCountOf(inbox);
          rememberInboxCount(next);
          setCount(next);
        })
        .catch(() => {
          // The bell just keeps its last number; the inbox page shows any problem
        });
    }
    function handleVisible() {
      if (document.visibilityState === "visible") ask(false);
    }
    ask(false);
    const stopListening = onInboxChange(() => ask(true));
    window.addEventListener("focus", handleVisible);
    document.addEventListener("visibilitychange", handleVisible);
    return () => {
      abandoned = true;
      stopListening();
      window.removeEventListener("focus", handleVisible);
      document.removeEventListener("visibilitychange", handleVisible);
    };
  }, [enabled]);
  return enabled ? count : null;
}

function InboxBell({ count, active }: { count: number | null; active: boolean }) {
  const shown = count !== null && count > 0 ? (count > 99 ? "99+" : String(count)) : null;
  return (
    <Link
      to="/inbox"
      className={`inboxBell${active ? " inboxBellActive" : ""}`}
      aria-label={shown ? `Inbox, ${count} to look at` : "Inbox"}
      title="Inbox"
      aria-current={active ? "page" : undefined}
    >
      <NavGlyph name="bell" />
      {shown && (
        <span className="inboxBadge" aria-hidden="true">
          {shown}
        </span>
      )}
    </Link>
  );
}

function NavGlyph({ name }: { name: GlyphName }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {GLYPH_SHAPES[name]}
    </svg>
  );
}

const ROLE_LABELS: Record<string, string> = { owner: "Owner", manager: "Manager", staff: "Staff" };

// Who is signed in: the email and an Owner, Manager or Staff label, shown above Sign out
function AccountIdentity({ profile }: { profile: WhoAmIPayload }) {
  const roleLabel = ROLE_LABELS[profile.role];
  return (
    <div className="accountIdentity">
      <span className="accountEmail" title={profile.email}>
        {profile.email}
      </span>
      {roleLabel && <span className="accountRole">{roleLabel}</span>}
    </div>
  );
}

export function AppFrame({ activeLabel, title, subtitle, profile, bandAside, children }: AppFrameProps) {
  const initials = profile ? profile.email.slice(0, 2).toUpperCase() : "";
  const { leave } = useSession();
  const [panelOpen, setPanelOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const accountAreaRef = useRef<HTMLDivElement>(null);
  const avatarButtonRef = useRef<HTMLButtonElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const drawerPanelRef = useRef<HTMLElement>(null);

  // Desktop account panel: an outside press or Escape closes it
  useEffect(() => {
    if (!panelOpen) return;

    function handleOutsidePress(event: PointerEvent) {
      const area = accountAreaRef.current;
      if (area && event.target instanceof Node && !area.contains(event.target)) {
        setPanelOpen(false);
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setPanelOpen(false);
        avatarButtonRef.current?.focus();
      }
    }

    document.addEventListener("pointerdown", handleOutsidePress);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePress);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [panelOpen]);

  // Phone drawer: focus moves inside when it opens, Escape closes it and returns focus
  useEffect(() => {
    if (!drawerOpen) return;

    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setDrawerOpen(false);
        menuButtonRef.current?.focus();
      }
    }

    drawerPanelRef.current?.querySelector<HTMLElement>("a, button")?.focus();
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("keydown", handleEscape);
    };
  }, [drawerOpen]);

  async function handleSignOut() {
    setLeaving(true);
    try {
      await leave();
    } catch {
      setLeaving(false);
    }
  }

  const showBell = profile !== null && (profile.role === "owner" || profile.role === "manager");
  const inboxCount = useInboxCount(showBell);
  const navEntries = navEntriesFor(profile, activeLabel);
  const quickEntries = navEntries.filter((entry) => entry.placement === "quick");
  const moreEntries = navEntries.filter((entry) => entry.placement === "more");

  return (
    <>
      <header className="appNav">
        <button
          ref={menuButtonRef}
          type="button"
          className="menuButton"
          aria-label="Open menu"
          aria-expanded={drawerOpen}
          aria-controls="mobileDrawer"
          onClick={() => setDrawerOpen(true)}
        >
          <NavGlyph name="menu" />
        </button>
        <Link to="/" className="appNavHome" aria-label="eebra home">
          <Wordmark sizePx={22} tone="onTeal" />
        </Link>
        <nav className="appNavLinks" aria-label="Main">
          {navEntries.map((entry) =>
            entry.to ? (
              <Link
                key={entry.label}
                to={entry.to}
                className={`navLink${entry.wideOnly ? " navLinkWide" : ""}${entry.label === activeLabel ? " navLinkActive" : ""}`}
                title={entry.barLabel ? entry.label : undefined}
                aria-current={entry.label === activeLabel ? "page" : undefined}
              >
                {entry.barLabel ?? entry.label}
              </Link>
            ) : (
              <span key={entry.label} className="navLink navLinkDisabled" aria-disabled="true" title="Coming soon">
                {entry.label}
              </span>
            ),
          )}
        </nav>
        {showBell && <InboxBell count={inboxCount} active={activeLabel === "Inbox"} />}
        <div className="appNavTail">
          <div className="accountArea" ref={accountAreaRef}>
            <button
              ref={avatarButtonRef}
              type="button"
              className="avatarButton"
              aria-label="Account menu"
              aria-expanded={panelOpen}
              aria-controls="accountPanel"
              onClick={() => setPanelOpen((open) => !open)}
            >
              <span className="avatarDot" aria-hidden="true">
                {initials}
              </span>
            </button>
            {panelOpen && (
              <div id="accountPanel" className="accountPanel">
                {profile && <AccountIdentity profile={profile} />}
                {showBell && (
                  <Link to="/activity" className="accountPanelItem" onClick={() => setPanelOpen(false)}>
                    Activity
                  </Link>
                )}
                <button
                  type="button"
                  className="accountPanelItem"
                  disabled={leaving}
                  onClick={() => void handleSignOut()}
                >
                  {leaving ? "Signing out" : "Sign out"}
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {drawerOpen && (
        <>
          <div className="drawerScrim" onClick={() => setDrawerOpen(false)} aria-hidden="true" />
          <aside id="mobileDrawer" className="drawerPanel" ref={drawerPanelRef} aria-label="More">
            <div className="drawerHead">
              <Wordmark sizePx={22} tone="onLight" />
            </div>
            <nav className="drawerLinks" aria-label="More pages">
              {moreEntries.map((entry) =>
                entry.to ? (
                  <Link
                    key={entry.label}
                    to={entry.to}
                    className={`drawerLink${entry.label === activeLabel ? " drawerLinkActive" : ""}`}
                    aria-current={entry.label === activeLabel ? "page" : undefined}
                    onClick={() => setDrawerOpen(false)}
                  >
                    {entry.label}
                  </Link>
                ) : null,
              )}
            </nav>
            <div className="drawerFoot">
              {profile && <AccountIdentity profile={profile} />}
              <button
                type="button"
                className="drawerSignOut"
                disabled={leaving}
                onClick={() => void handleSignOut()}
              >
                {leaving ? "Signing out" : "Sign out"}
              </button>
            </div>
          </aside>
        </>
      )}

      <div className="appBand">
        <div className="appBandHeading">
          <h1 className="appBandTitle">{title}</h1>
          {subtitle && <p className="appBandSub">{subtitle}</p>}
        </div>
        {bandAside && <div className="appBandAside">{bandAside}</div>}
      </div>
      <main className="appMain">
        {children}
      </main>

      <nav className="bottomBar" aria-label="Quick">
        {quickEntries.map((entry) => {
          const glyph = entry.glyph ? <NavGlyph name={entry.glyph} /> : null;
          return entry.to ? (
            <Link
              key={entry.label}
              to={entry.to}
              className={`bottomTab${entry.label === activeLabel ? " bottomTabActive" : ""}`}
              aria-current={entry.label === activeLabel ? "page" : undefined}
            >
              {glyph}
              <span>{entry.label}</span>
            </Link>
          ) : (
            <span key={entry.label} className="bottomTab bottomTabDisabled" aria-disabled="true">
              {glyph}
              <span>{entry.label}</span>
            </span>
          );
        })}
      </nav>
    </>
  );
}
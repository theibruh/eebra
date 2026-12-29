import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { asksNothing } from "@eebra/core/clock-inbox";
import { CopyrightLine } from "./CopyrightLine";
import { SignOutQuestion } from "./SignOutQuestion";
import { Wordmark } from "./Wordmark";
import { fetchInbox, fetchMyNotices, lastInboxCount, lastNoticeCount, onInboxChange, onNoticesSeen, rememberInboxCount, type InboxPayload, type WhoAmIPayload } from "../api-client";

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

type GlyphName = "menu" | "dashboard" | "calendar" | "clock" | "bell" | "person" | "dayOff" | "dayTicked" | "card";

interface NavEntry {
  label: string;
  to: string;
  glyph?: GlyphName;
  // One line under the label in a desktop menu, so nobody has to open a page to learn what it is for
  hint?: string;
}

// Pages that belong together: one menu in the desktop top bar, one heading in the phone drawer
interface NavGroup {
  label: string;
  entries: NavEntry[];
}

const DASHBOARD_ENTRY: NavEntry = { label: "Dashboard", to: "/", glyph: "dashboard" };
const ROSTER_ENTRY: NavEntry = { label: "Roster", to: "/roster", glyph: "calendar" };
const SHIFTS_ENTRY: NavEntry = { label: "Shifts", to: "/shifts", glyph: "clock", hint: "The start and finish times you pick from on the roster" };
// Their own shifts, for staff and for owners or managers who also work shifts
const MY_SHIFTS_ENTRY: NavEntry = { label: "My shifts", to: "/my", glyph: "person" };
// Asking for days off. Staff have it in their nav; owners and managers reach it from My shifts.
const TIME_OFF_ENTRY: NavEntry = { label: "Time off", to: "/my/requests", glyph: "dayOff" };
// The weekly hours someone can work. Same reach as Time off.
const AVAILABILITY_ENTRY: NavEntry = { label: "Availability", to: "/my/availability", glyph: "dayTicked" };
const STAFF_ENTRIES = [MY_SHIFTS_ENTRY, TIME_OFF_ENTRY, AVAILABILITY_ENTRY];

// The page behind the staff bell. The bell is its only way in, so it is in no menu.
const NOTICES_LABEL = "Notifications";

const TEAM_GROUP: NavGroup = {
  label: "Team",
  entries: [
    { label: "Staff", to: "/staff", hint: "Their details, pay, usual shifts and sign ins" },
    { label: "Open shifts", to: "/open-shifts", hint: "Shifts that need someone, and who asked" },
    { label: "Requests", to: "/requests", hint: "Time off to approve or turn down" },
    { label: "Availability", to: "/availability", hint: "The hours each person can work" },
  ],
};
const HOURS_GROUP: NavGroup = {
  label: "Hours and pay",
  entries: [
    { label: "Clock times", to: "/times", hint: "What people really worked, and fixing it" },
    { label: "Reports", to: "/reports", hint: "Wage costs, and the file for payroll" },
  ],
};
const XERO_ENTRY: NavEntry = { label: "Xero", to: "/xero", hint: "Send worked hours to Xero" };
const MANAGERS_ENTRY: NavEntry = { label: "Managers", to: "/managers", hint: "Who runs which store" };
const RECORDS_ENTRY: NavEntry = { label: "Records", to: "/records", hint: "Download a store's records as Excel" };

const BILLING_ENTRY: NavEntry = { label: "Billing", to: "/billing", glyph: "card", hint: "Your trial, plan, card and receipts" };

function businessGroup(isOwner: boolean, billing: boolean): NavGroup {
  return {
    label: "Business",
    entries: [
      { label: "Stores", to: "/stores", hint: "Opening hours, award and rules" },
      // Once billing is switched on, for the owner. High up, so a phone shows it without scrolling the menu
      ...(billing ? [BILLING_ENTRY] : []),
      SHIFTS_ENTRY,
      { label: "Kiosk", to: "/kiosks", hint: "The tablet staff clock in on" },
      // Only the owner can invite or change managers, or download a whole store
      ...(isOwner ? [MANAGERS_ENTRY] : []),
      { label: "Activity", to: "/activity", hint: "Who changed what, and when" },
      ...(isOwner ? [RECORDS_ENTRY] : []),
    ],
  };
}

// All that is left to open once the owner closed the account (components/AccountGate.tsx)
const CLOSED_ENTRIES: NavEntry[] = [
  { label: "Account", to: "/", glyph: "person" },
  { label: "Records", to: "/records", glyph: "calendar" },
  { label: "Reports", to: "/reports", glyph: "clock" },
];

// Before the trial has started, so nothing leads to a page that would only come back here
const STARTING_ENTRIES: NavEntry[] = [BILLING_ENTRY, { ...RECORDS_ENTRY, glyph: "calendar" }];

interface NavPlan {
  // Always one tap away: the desktop top bar's plain links
  bar: NavEntry[];
  groups: NavGroup[];
  // The phone bottom bar, four at most
  bottom: NavEntry[];
  // Pages that sit in the desktop account menu
  own: NavEntry[];
}

// Staff see only their own pages. While the profile loads, the My shifts page assumes staff,
// and every other page assumes an owner or manager, since staff are sent away from those.
function navPlanFor(profile: WhoAmIPayload | null, activeLabel: string): NavPlan {
  const staffPlan: NavPlan = { bar: STAFF_ENTRIES, groups: [], bottom: STAFF_ENTRIES, own: [] };
  if (profile?.closedAt) {
    const left = profile.billing ? [...CLOSED_ENTRIES, BILLING_ENTRY] : CLOSED_ENTRIES;
    return { bar: left, groups: [], bottom: left, own: [] };
  }
  if (profile?.billing?.state === "needsCard" || profile?.billing?.state === "trialUsed") return { bar: STARTING_ENTRIES, groups: [], bottom: STARTING_ENTRIES, own: [] };
  if (profile?.role === "staff") return staffPlan;
  // Availability exists on both sides, so the address says which one this is
  if (profile === null && window.location.pathname.startsWith("/my") && (activeLabel === NOTICES_LABEL || STAFF_ENTRIES.some((entry) => entry.label === activeLabel))) return staffPlan;
  // Every owner and manager gets My shifts (the page explains itself to someone with none). Only someone who works
  // shifts needs it in the top bar.
  const worksShifts = (profile?.staffPlaces?.length ?? 0) > 0;
  return {
    bar: [DASHBOARD_ENTRY, ROSTER_ENTRY, ...(worksShifts ? [MY_SHIFTS_ENTRY] : [])],
    groups: [TEAM_GROUP, profile?.xero ? { ...HOURS_GROUP, entries: [...HOURS_GROUP.entries, XERO_ENTRY] } : HOURS_GROUP, businessGroup(profile?.role === "owner", !!profile?.billing)],
    bottom: [DASHBOARD_ENTRY, ROSTER_ENTRY, SHIFTS_ENTRY, ...(profile ? [MY_SHIFTS_ENTRY] : [])],
    // Billing is in the Business menu too, but the account menu is where most people look for it
    own: [...(profile && !worksShifts ? [MY_SHIFTS_ENTRY] : []), ...(profile?.role === "owner" && profile.billing ? [BILLING_ENTRY] : [])],
  };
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
  person: (
    <>
      <circle cx="12" cy="8" r="4.5" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </>
  ),
  card: (
    <>
      <rect width="20" height="14" x="2" y="5" rx="2" />
      <path d="M2 10h20" />
    </>
  ),
  dayOff: (
    <>
      <path d="M8 2v4" />
      <path d="M16 2v4" />
      <rect width="18" height="18" x="3" y="4" rx="2" />
      <path d="M3 10h18" />
      <path d="M10 13.5l4 4" />
      <path d="M14 13.5l-4 4" />
    </>
  ),
  dayTicked: (
    <>
      <path d="M8 2v4" />
      <path d="M16 2v4" />
      <rect width="18" height="18" x="3" y="4" rx="2" />
      <path d="M3 10h18" />
      <path d="M9 16l2 2 4-4" />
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
  // The same rule as the inbox's Waiting list: a clock time already answered has nothing left to open
  return inbox.waitingCount + inbox.notes.filter((note) => note.unread && !note.resolved && asksNothing(note.kind)).length + inbox.live.length;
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

// News about the person themselves, for anyone who works shifts
function useNoticeCount(enabled: boolean): number | null {
  const [count, setCount] = useState<number | null>(lastNoticeCount());
  useEffect(() => {
    if (!enabled) return;
    let abandoned = false;
    function ask() {
      fetchMyNotices()
        .then(() => {
          // The newest answer, which may not be this one
          if (!abandoned) setCount(lastNoticeCount());
        })
        .catch(() => {
          // The bell keeps its last number
        });
    }
    function handleVisible() {
      if (document.visibilityState === "visible") ask();
    }
    ask();
    const stopListening = onNoticesSeen(() => setCount(lastNoticeCount()));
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

function HeaderBell({ to, label, count, active }: { to: string; label: string; count: number | null; active: boolean }) {
  const shown = count !== null && count > 0 ? (count > 99 ? "99+" : String(count)) : null;
  return (
    <Link
      to={to}
      className={`inboxBell${active ? " inboxBellActive" : ""}`}
      aria-label={shown ? `${label}, ${count} to look at` : label}
      title={label}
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

// One menu in the desktop top bar. A press opens it; another press, Escape, a press elsewhere or tabbing out closes it.
function NavMenu({ group, activeLabel }: { group: NavGroup; activeLabel: string }) {
  const [open, setOpen] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const holdsActive = group.entries.some((entry) => entry.label === activeLabel);

  useEffect(() => {
    if (!open) return;
    function handlePress(event: PointerEvent) {
      if (event.target instanceof Node && !area.current?.contains(event.target)) setOpen(false);
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    }
    document.addEventListener("pointerdown", handlePress);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", handlePress);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  return (
    <div
      className="navMenu"
      ref={area}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className={`navLink navMenuButton${holdsActive ? " navLinkActive" : ""}`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
      >
        {group.label}
        <svg className="navChevron" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 3.5l3 3 3-3" />
        </svg>
      </button>
      {open && (
        <div className="navMenuPanel" id={panelId}>
          {group.entries.map((entry) => (
            <Link
              key={entry.to}
              to={entry.to}
              className={`navMenuItem${entry.label === activeLabel ? " navMenuItemActive" : ""}`}
              aria-current={entry.label === activeLabel ? "page" : undefined}
              onClick={() => setOpen(false)}
            >
              <span>{entry.label}</span>
              {entry.hint && <small>{entry.hint}</small>}
            </Link>
          ))}
        </div>
      )}
    </div>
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

// For every role: in the account menu on a computer, at the end of the drawer on a phone
const SETTINGS_ENTRY: NavEntry = { label: "Settings", to: "/settings" };
const HELP_ENTRY: NavEntry = { label: "Help", to: "/help" };

function DrawerLink({ entry, activeLabel, onClose }: { entry: NavEntry; activeLabel: string; onClose: () => void }) {
  const active = entry.label === activeLabel;
  return (
    <Link to={entry.to} className={`drawerLink${active ? " drawerLinkActive" : ""}`} aria-current={active ? "page" : undefined} onClick={onClose}>
      {entry.label}
    </Link>
  );
}

export function AppFrame({ activeLabel: pageLabel, title, subtitle, profile, bandAside, children }: AppFrameProps) {
  const initials = profile ? profile.email.slice(0, 2).toUpperCase() : "";
  const [panelOpen, setPanelOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [askingToLeave, setAskingToLeave] = useState(false);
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

  function askToLeave() {
    setPanelOpen(false);
    setDrawerOpen(false);
    setAskingToLeave(true);
  }
  function stay() {
    setAskingToLeave(false);
    // The menu it was pressed in is gone, so focus goes back to whichever button opens it on this screen
    requestAnimationFrame(() => (avatarButtonRef.current?.offsetParent ? avatarButtonRef : menuButtonRef).current?.focus());
  }

  const closed = Boolean(profile?.closedAt);
  const showBell = profile !== null && !closed && (profile.role === "owner" || profile.role === "manager");
  const inboxCount = useInboxCount(showBell);
  // A manager who also works shifts has one bell for both. The Inbox links to the news about themselves.
  const worksShifts = (profile?.staffPlaces?.length ?? 0) > 0;
  const noticeCount = useNoticeCount(worksShifts && !closed);
  const bellCount = inboxCount === null && noticeCount === null ? null : (inboxCount ?? 0) + (noticeCount ?? 0);
  const plan = navPlanFor(profile, pageLabel);
  // An owner's or manager's own Time off and Availability pages open from My shifts, so that is what lights up, not the
  // Availability page for the whole team
  const activeLabel = profile && profile.role !== "staff" && window.location.pathname.startsWith("/my") ? MY_SHIFTS_ENTRY.label : pageLabel;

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
          {plan.bar.map((entry) => (
            <Link key={entry.to} to={entry.to} className={`navLink${entry.label === activeLabel ? " navLinkActive" : ""}`} aria-current={entry.label === activeLabel ? "page" : undefined}>
              {entry.label}
            </Link>
          ))}
          {plan.groups.map((group) => (
            <NavMenu key={group.label} group={group} activeLabel={activeLabel} />
          ))}
        </nav>
        {showBell && <HeaderBell to="/inbox" label="Inbox" count={bellCount} active={activeLabel === "Inbox"} />}
        {profile?.role === "staff" && <HeaderBell to="/my/notices" label="Notifications" count={noticeCount} active={activeLabel === NOTICES_LABEL} />}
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
                {[...plan.own, HELP_ENTRY, ...(closed ? [] : [SETTINGS_ENTRY])].map((entry) => (
                  <Link key={entry.to} to={entry.to} className="accountPanelItem" onClick={() => setPanelOpen(false)}>
                    {entry.label}
                  </Link>
                ))}
                <button type="button" className="accountPanelItem" onClick={askToLeave}>
                  Sign out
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
              {plan.groups.map((group) => (
                <div key={group.label} className="drawerGroup" role="group" aria-label={group.label}>
                  <p className="drawerGroupLabel" aria-hidden="true">
                    {group.label}
                  </p>
                  {/* Pages already in the bottom bar aren't listed twice */}
                  {group.entries
                    .filter((entry) => !plan.bottom.includes(entry))
                    .map((entry) => (
                      <DrawerLink key={entry.to} entry={entry} activeLabel={activeLabel} onClose={() => setDrawerOpen(false)} />
                    ))}
                </div>
              ))}
              <div className="drawerGroup">
                <DrawerLink entry={HELP_ENTRY} activeLabel={activeLabel} onClose={() => setDrawerOpen(false)} />
                {!closed && <DrawerLink entry={SETTINGS_ENTRY} activeLabel={activeLabel} onClose={() => setDrawerOpen(false)} />}
              </div>
            </nav>
            <div className="drawerFoot">
              {profile && <AccountIdentity profile={profile} />}
              <button type="button" className="drawerSignOut" onClick={askToLeave}>
                Sign out
              </button>
            </div>
          </aside>
        </>
      )}

      {askingToLeave && <SignOutQuestion onStay={stay} />}

      <div className="appBand">
        <div className="appBandHeading">
          <h1 className="appBandTitle">{title}</h1>
          {subtitle && <p className="appBandSub">{subtitle}</p>}
        </div>
        {bandAside && <div className="appBandAside">{bandAside}</div>}
      </div>
      <main className="appMain">
        {children}
        <CopyrightLine />
      </main>

      <nav className="bottomBar" aria-label="Quick">
        {plan.bottom.map((entry) => (
          <Link key={entry.to} to={entry.to} className={`bottomTab${entry.label === activeLabel ? " bottomTabActive" : ""}`} aria-current={entry.label === activeLabel ? "page" : undefined}>
            {entry.glyph && <NavGlyph name={entry.glyph} />}
            <span>{entry.label}</span>
          </Link>
        ))}
      </nav>
    </>
  );
}
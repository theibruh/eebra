import { useEffect, useRef, useState, type ReactElement } from "react";
import { Navigate, Route, Routes, useSearchParams } from "react-router-dom";
import { fetchWhoAmI } from "./api-client";
import { readKioskKey } from "./kiosk-key";
import { useSession } from "./session-keeper";
import { pageAfterSignIn } from "./sign-in-return";
import { AccountGate } from "./components/AccountGate";
import { ErrorScroller } from "./components/ErrorScroller";
import { PageLoader } from "./components/PageLoader";
import {
  ActivityPage,
  AvailabilityPage,
  BillingPage,
  ConfirmPage,
  DashboardPage,
  ForgotPasswordPage,
  HelpPage,
  InboxPage,
  KioskPage,
  KiosksPage,
  LandingPage,
  LoginPage,
  ManagersPage,
  MyAvailabilityPage,
  MyNoticesPage,
  MyRequestsPage,
  MyShiftsPage,
  OpenShiftsPage,
  PrivacyPage,
  RecordsPage,
  ReportsPage,
  RequestsPage,
  RosterPage,
  SettingsPage,
  ShiftTemplatesPage,
  SignupPage,
  StaffPage,
  StoresPage,
  TermsPage,
  TimesPage,
  VisitorHelpPage,
  XeroPage,
  XeroReturnPage,
  loadOwnPages,
  loadTeamPages,
} from "./lazy-pages";

function MembersOnly({ children }: { children: ReactElement }) {
  const { phase } = useSession();
  if (phase === "checking") return <p className="bootNote">Loading</p>;
  if (phase === "signedOut") return <Navigate to="/login" replace />;
  return <AccountGate>{children}</AccountGate>;
}

// The front door: the Dashboard for someone signed in, the landing page for everyone else
function Home() {
  const { phase } = useSession();
  // Someone who just signed out here is done for the day, so they get the sign in page as from any other page
  const wasIn = useRef(false);
  useEffect(() => {
    if (phase === "signedIn") wasIn.current = true;
  }, [phase]);
  if (phase === "signedOut" && !wasIn.current) return readKioskKey() ? <Navigate to="/kiosk" replace /> : <LandingPage />;
  return (
    <MembersOnly>
      <TeamOnly>
        <DashboardPage />
      </TeamOnly>
    </MembersOnly>
  );
}

// Help is for anyone. Signed out, it has the answers about getting in.
function HelpForAnyone() {
  const { phase } = useSession();
  if (phase === "signedOut") return <VisitorHelpPage />;
  return (
    <MembersOnly>
      <HelpPage />
    </MembersOnly>
  );
}

// Owner and manager pages. A staff sign in is sent to their own page instead, so it never
// meets pages the API would refuse. If the check itself fails, the page shows its own error.
function TeamOnly({ children }: { children: ReactElement }) {
  const [verdict, setVerdict] = useState<"checking" | "team" | "staff">("checking");
  useEffect(() => {
    let abandoned = false;
    fetchWhoAmI()
      .then((who) => {
        if (abandoned) return;
        setVerdict(who.role === "staff" ? "staff" : "team");
        if (who.role !== "staff") loadTeamPages();
      })
      .catch(() => {
        if (!abandoned) setVerdict("team");
      });
    return () => {
      abandoned = true;
    };
  }, []);
  if (verdict === "checking") return <p className="bootNote">Loading</p>;
  if (verdict === "staff") return <Navigate to="/my" replace />;
  return children;
}

// Someone's own pages, for staff and for managers who work shifts
function OwnPages({ children }: { children: ReactElement }) {
  useEffect(loadOwnPages, []);
  return children;
}

function VisitorsOnly({ children }: { children: ReactElement }) {
  const { phase } = useSession();
  const [query] = useSearchParams();
  if (phase === "checking") return <p className="bootNote">Loading</p>;
  if (phase === "signedIn") return <Navigate to={pageAfterSignIn(query)} replace />;
  // A wall tablet that strays from its screen goes straight back to it. Leaving kiosk mode forgets the key first.
  if (readKioskKey()) return <Navigate to="/kiosk" replace />;
  return children;
}

export function App() {
  return (
    <>
    <ErrorScroller />
    <PageLoader>
    <Routes>
      <Route path="/kiosk" element={<KioskPage />} />
      <Route path="/login" element={<VisitorsOnly><LoginPage /></VisitorsOnly>} />
      <Route path="/signup" element={<VisitorsOnly><SignupPage /></VisitorsOnly>} />
      <Route path="/forgot-password" element={<VisitorsOnly><ForgotPasswordPage /></VisitorsOnly>} />
      <Route path="/confirm" element={<VisitorsOnly><ConfirmPage /></VisitorsOnly>} />
      <Route path="/" element={<Home />} />
      <Route path="/stores" element={<MembersOnly><TeamOnly><StoresPage /></TeamOnly></MembersOnly>} />
      <Route path="/staff" element={<MembersOnly><TeamOnly><StaffPage /></TeamOnly></MembersOnly>} />
      <Route path="/roster" element={<MembersOnly><TeamOnly><RosterPage /></TeamOnly></MembersOnly>} />
      <Route path="/shifts" element={<MembersOnly><TeamOnly><ShiftTemplatesPage /></TeamOnly></MembersOnly>} />
      <Route path="/open-shifts" element={<MembersOnly><TeamOnly><OpenShiftsPage /></TeamOnly></MembersOnly>} />
      <Route path="/requests" element={<MembersOnly><TeamOnly><RequestsPage /></TeamOnly></MembersOnly>} />
      <Route path="/availability" element={<MembersOnly><TeamOnly><AvailabilityPage /></TeamOnly></MembersOnly>} />
      <Route path="/inbox" element={<MembersOnly><TeamOnly><InboxPage /></TeamOnly></MembersOnly>} />
      <Route path="/times" element={<MembersOnly><TeamOnly><TimesPage /></TeamOnly></MembersOnly>} />
      <Route path="/kiosks" element={<MembersOnly><TeamOnly><KiosksPage /></TeamOnly></MembersOnly>} />
      <Route path="/activity" element={<MembersOnly><TeamOnly><ActivityPage /></TeamOnly></MembersOnly>} />
      <Route path="/reports" element={<MembersOnly><TeamOnly><ReportsPage /></TeamOnly></MembersOnly>} />
      <Route path="/xero" element={<MembersOnly><TeamOnly><XeroPage /></TeamOnly></MembersOnly>} />
      <Route path="/xero/return" element={<MembersOnly><TeamOnly><XeroReturnPage /></TeamOnly></MembersOnly>} />
      <Route path="/records" element={<MembersOnly><TeamOnly><RecordsPage /></TeamOnly></MembersOnly>} />
      <Route path="/billing" element={<MembersOnly><TeamOnly><BillingPage /></TeamOnly></MembersOnly>} />
      <Route path="/managers" element={<MembersOnly><TeamOnly><ManagersPage /></TeamOnly></MembersOnly>} />
      <Route path="/my" element={<MembersOnly><OwnPages><MyShiftsPage /></OwnPages></MembersOnly>} />
      <Route path="/my/notices" element={<MembersOnly><OwnPages><MyNoticesPage /></OwnPages></MembersOnly>} />
      <Route path="/my/requests" element={<MembersOnly><OwnPages><MyRequestsPage /></OwnPages></MembersOnly>} />
      <Route path="/my/availability" element={<MembersOnly><OwnPages><MyAvailabilityPage /></OwnPages></MembersOnly>} />
      <Route path="/help" element={<HelpForAnyone />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/terms" element={<TermsPage />} />
      <Route path="/settings" element={<MembersOnly><SettingsPage /></MembersOnly>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </PageLoader>
    </>
  );
}
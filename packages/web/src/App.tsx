import { useEffect, useState, type ReactElement } from "react";
import { Navigate, Route, Routes, useSearchParams } from "react-router-dom";
import { fetchWhoAmI } from "./api-client";
import { readKioskKey } from "./kiosk-key";
import { useSession } from "./session-keeper";
import { pageAfterSignIn } from "./sign-in-return";
import { LoginPage } from "./pages/LoginPage";
import { SignupPage } from "./pages/SignupPage";
import { ConfirmPage } from "./pages/ConfirmPage";
import { ForgotPasswordPage } from "./pages/ForgotPasswordPage";
import { DashboardPage } from "./pages/DashboardPage";
import { StoresPage } from "./pages/StoresPage";
import { StaffPage } from "./pages/StaffPage";
import { ShiftTemplatesPage } from "./pages/ShiftTemplatesPage";
import { RosterPage } from "./pages/RosterPage";
import { ManagersPage } from "./pages/ManagersPage";
import { InboxPage } from "./pages/InboxPage";
import { TimesPage } from "./pages/TimesPage";
import { RecordsPage } from "./pages/RecordsPage";
import { ReportsPage } from "./pages/ReportsPage";
import { ActivityPage } from "./pages/ActivityPage";
import { MyShiftsPage } from "./pages/MyShiftsPage";
import { MyRequestsPage } from "./pages/MyRequestsPage";
import { AvailabilityPage } from "./pages/AvailabilityPage";
import { MyAvailabilityPage } from "./pages/MyAvailabilityPage";
import { RequestsPage } from "./pages/RequestsPage";
import { KioskPage } from "./pages/KioskPage";
import { KiosksPage } from "./pages/KiosksPage";
import { HelpPage } from "./pages/HelpPage";
import { SettingsPage } from "./pages/SettingsPage";
import { ErrorScroller } from "./components/ErrorScroller";

function MembersOnly({ children }: { children: ReactElement }) {
  const { phase } = useSession();
  if (phase === "checking") return <p className="bootNote">Loading</p>;
  if (phase === "signedOut") return <Navigate to="/login" replace />;
  return children;
}

// Owner and manager pages. A staff sign in is sent to their own page instead, so it never
// meets pages the API would refuse. If the check itself fails, the page shows its own error.
function TeamOnly({ children }: { children: ReactElement }) {
  const [verdict, setVerdict] = useState<"checking" | "team" | "staff">("checking");
  useEffect(() => {
    let abandoned = false;
    fetchWhoAmI()
      .then((who) => {
        if (!abandoned) setVerdict(who.role === "staff" ? "staff" : "team");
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
    <Routes>
      <Route path="/kiosk" element={<KioskPage />} />
      <Route path="/login" element={<VisitorsOnly><LoginPage /></VisitorsOnly>} />
      <Route path="/signup" element={<VisitorsOnly><SignupPage /></VisitorsOnly>} />
      <Route path="/forgot-password" element={<VisitorsOnly><ForgotPasswordPage /></VisitorsOnly>} />
      <Route path="/confirm" element={<VisitorsOnly><ConfirmPage /></VisitorsOnly>} />
      <Route path="/" element={<MembersOnly><TeamOnly><DashboardPage /></TeamOnly></MembersOnly>} />
      <Route path="/stores" element={<MembersOnly><TeamOnly><StoresPage /></TeamOnly></MembersOnly>} />
      <Route path="/staff" element={<MembersOnly><TeamOnly><StaffPage /></TeamOnly></MembersOnly>} />
      <Route path="/roster" element={<MembersOnly><TeamOnly><RosterPage /></TeamOnly></MembersOnly>} />
      <Route path="/shifts" element={<MembersOnly><TeamOnly><ShiftTemplatesPage /></TeamOnly></MembersOnly>} />
      <Route path="/requests" element={<MembersOnly><TeamOnly><RequestsPage /></TeamOnly></MembersOnly>} />
      <Route path="/availability" element={<MembersOnly><TeamOnly><AvailabilityPage /></TeamOnly></MembersOnly>} />
      <Route path="/inbox" element={<MembersOnly><TeamOnly><InboxPage /></TeamOnly></MembersOnly>} />
      <Route path="/times" element={<MembersOnly><TeamOnly><TimesPage /></TeamOnly></MembersOnly>} />
      <Route path="/kiosks" element={<MembersOnly><TeamOnly><KiosksPage /></TeamOnly></MembersOnly>} />
      <Route path="/activity" element={<MembersOnly><TeamOnly><ActivityPage /></TeamOnly></MembersOnly>} />
      <Route path="/reports" element={<MembersOnly><TeamOnly><ReportsPage /></TeamOnly></MembersOnly>} />
      <Route path="/records" element={<MembersOnly><TeamOnly><RecordsPage /></TeamOnly></MembersOnly>} />
      <Route path="/managers" element={<MembersOnly><TeamOnly><ManagersPage /></TeamOnly></MembersOnly>} />
      <Route path="/my" element={<MembersOnly><MyShiftsPage /></MembersOnly>} />
      <Route path="/my/requests" element={<MembersOnly><MyRequestsPage /></MembersOnly>} />
      <Route path="/my/availability" element={<MembersOnly><MyAvailabilityPage /></MembersOnly>} />
      <Route path="/help" element={<MembersOnly><HelpPage /></MembersOnly>} />
      <Route path="/settings" element={<MembersOnly><SettingsPage /></MembersOnly>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </>
  );
}
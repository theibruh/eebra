import type { ReactElement } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { useSession } from "./session-keeper";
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

function MembersOnly({ children }: { children: ReactElement }) {
  const { phase } = useSession();
  if (phase === "checking") return <p className="bootNote">Loading</p>;
  if (phase === "signedOut") return <Navigate to="/login" replace />;
  return children;
}

function VisitorsOnly({ children }: { children: ReactElement }) {
  const { phase } = useSession();
  if (phase === "checking") return <p className="bootNote">Loading</p>;
  if (phase === "signedIn") return <Navigate to="/" replace />;
  return children;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<VisitorsOnly><LoginPage /></VisitorsOnly>} />
      <Route path="/signup" element={<VisitorsOnly><SignupPage /></VisitorsOnly>} />
      <Route path="/forgot-password" element={<VisitorsOnly><ForgotPasswordPage /></VisitorsOnly>} />
      <Route path="/confirm" element={<VisitorsOnly><ConfirmPage /></VisitorsOnly>} />
      <Route path="/" element={<MembersOnly><DashboardPage /></MembersOnly>} />
      <Route path="/stores" element={<MembersOnly><StoresPage /></MembersOnly>} />
      <Route path="/staff" element={<MembersOnly><StaffPage /></MembersOnly>} />
      <Route path="/roster" element={<MembersOnly><RosterPage /></MembersOnly>} />
      <Route path="/shifts" element={<MembersOnly><ShiftTemplatesPage /></MembersOnly>} />
      <Route path="/managers" element={<MembersOnly><ManagersPage /></MembersOnly>} />
      <Route path="*"element={<Navigate to="/" replace />} />
    </Routes>
  );
}
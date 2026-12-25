import { lazy, type ComponentType } from "react";

// Each page is a file of its own, loaded when it is first opened, so someone checking their shifts on a phone never
// waits for the award data and the roster grid. A page that is loaded stays loaded.

type Load = () => Promise<{ default: ComponentType }>;

const loadKioskPage: Load = () => import("./pages/KioskPage").then((file) => ({ default: file.KioskPage }));
const loadLoginPage: Load = () => import("./pages/LoginPage").then((file) => ({ default: file.LoginPage }));
const loadSignupPage: Load = () => import("./pages/SignupPage").then((file) => ({ default: file.SignupPage }));
const loadForgotPasswordPage: Load = () => import("./pages/ForgotPasswordPage").then((file) => ({ default: file.ForgotPasswordPage }));
const loadConfirmPage: Load = () => import("./pages/ConfirmPage").then((file) => ({ default: file.ConfirmPage }));
const loadDashboardPage: Load = () => import("./pages/DashboardPage").then((file) => ({ default: file.DashboardPage }));
const loadStoresPage: Load = () => import("./pages/StoresPage").then((file) => ({ default: file.StoresPage }));
const loadStaffPage: Load = () => import("./pages/StaffPage").then((file) => ({ default: file.StaffPage }));
const loadRosterPage: Load = () => import("./pages/RosterPage").then((file) => ({ default: file.RosterPage }));
const loadShiftTemplatesPage: Load = () => import("./pages/ShiftTemplatesPage").then((file) => ({ default: file.ShiftTemplatesPage }));
const loadRequestsPage: Load = () => import("./pages/RequestsPage").then((file) => ({ default: file.RequestsPage }));
const loadAvailabilityPage: Load = () => import("./pages/AvailabilityPage").then((file) => ({ default: file.AvailabilityPage }));
const loadInboxPage: Load = () => import("./pages/InboxPage").then((file) => ({ default: file.InboxPage }));
const loadTimesPage: Load = () => import("./pages/TimesPage").then((file) => ({ default: file.TimesPage }));
const loadKiosksPage: Load = () => import("./pages/KiosksPage").then((file) => ({ default: file.KiosksPage }));
const loadActivityPage: Load = () => import("./pages/ActivityPage").then((file) => ({ default: file.ActivityPage }));
const loadReportsPage: Load = () => import("./pages/ReportsPage").then((file) => ({ default: file.ReportsPage }));
const loadRecordsPage: Load = () => import("./pages/RecordsPage").then((file) => ({ default: file.RecordsPage }));
const loadManagersPage: Load = () => import("./pages/ManagersPage").then((file) => ({ default: file.ManagersPage }));
const loadMyShiftsPage: Load = () => import("./pages/MyShiftsPage").then((file) => ({ default: file.MyShiftsPage }));
const loadMyRequestsPage: Load = () => import("./pages/MyRequestsPage").then((file) => ({ default: file.MyRequestsPage }));
const loadMyAvailabilityPage: Load = () => import("./pages/MyAvailabilityPage").then((file) => ({ default: file.MyAvailabilityPage }));
const loadHelpPage: Load = () => import("./pages/HelpPage").then((file) => ({ default: file.HelpPage }));
const loadSettingsPage: Load = () => import("./pages/SettingsPage").then((file) => ({ default: file.SettingsPage }));

export const KioskPage = lazy(loadKioskPage);
export const LoginPage = lazy(loadLoginPage);
export const SignupPage = lazy(loadSignupPage);
export const ForgotPasswordPage = lazy(loadForgotPasswordPage);
export const ConfirmPage = lazy(loadConfirmPage);
export const DashboardPage = lazy(loadDashboardPage);
export const StoresPage = lazy(loadStoresPage);
export const StaffPage = lazy(loadStaffPage);
export const RosterPage = lazy(loadRosterPage);
export const ShiftTemplatesPage = lazy(loadShiftTemplatesPage);
export const RequestsPage = lazy(loadRequestsPage);
export const AvailabilityPage = lazy(loadAvailabilityPage);
export const InboxPage = lazy(loadInboxPage);
export const TimesPage = lazy(loadTimesPage);
export const KiosksPage = lazy(loadKiosksPage);
export const ActivityPage = lazy(loadActivityPage);
export const ReportsPage = lazy(loadReportsPage);
export const RecordsPage = lazy(loadRecordsPage);
export const ManagersPage = lazy(loadManagersPage);
export const MyShiftsPage = lazy(loadMyShiftsPage);
export const MyRequestsPage = lazy(loadMyRequestsPage);
export const MyAvailabilityPage = lazy(loadMyAvailabilityPage);
export const HelpPage = lazy(loadHelpPage);
export const SettingsPage = lazy(loadSettingsPage);

const LOADERS: Record<string, Load> = {
  "/kiosk": loadKioskPage,
  "/login": loadLoginPage,
  "/signup": loadSignupPage,
  "/forgot-password": loadForgotPasswordPage,
  "/confirm": loadConfirmPage,
  "/": loadDashboardPage,
  "/stores": loadStoresPage,
  "/staff": loadStaffPage,
  "/roster": loadRosterPage,
  "/shifts": loadShiftTemplatesPage,
  "/requests": loadRequestsPage,
  "/availability": loadAvailabilityPage,
  "/inbox": loadInboxPage,
  "/times": loadTimesPage,
  "/kiosks": loadKiosksPage,
  "/activity": loadActivityPage,
  "/reports": loadReportsPage,
  "/records": loadRecordsPage,
  "/managers": loadManagersPage,
  "/my": loadMyShiftsPage,
  "/my/requests": loadMyRequestsPage,
  "/my/availability": loadMyAvailabilityPage,
  "/help": loadHelpPage,
  "/settings": loadSettingsPage,
};

// A page that didn't load asks again when it is opened, so a failure here is nothing to report
function quietly(load: Load): void {
  load().catch(() => undefined);
}

// Starts on the page in the address before anything else, so it loads beside the sign in check and not after it
export function loadFirstPage(pathname: string): void {
  const load = LOADERS[pathname];
  if (load) quietly(load);
}

// How long after the first page is up the others are fetched, so they never compete with what someone is waiting for
const LOAD_AHEAD_MS = 2500;
let loadedAhead = false;

// The pages an owner or manager opens all day, fetched in the background once: every tap after that is instant, and an
// update of Eebra can't take a page away from a tab that was already open. Skipped when the phone is saving data.
export function loadTeamPages(): void {
  if (loadedAhead) return;
  loadedAhead = true;
  const connection = (navigator as { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return;
  window.setTimeout(() => {
    for (const load of [loadRosterPage, loadStaffPage, loadShiftTemplatesPage, loadTimesPage, loadInboxPage, loadRequestsPage, loadAvailabilityPage, loadReportsPage, loadStoresPage, loadDashboardPage]) quietly(load);
  }, LOAD_AHEAD_MS);
}

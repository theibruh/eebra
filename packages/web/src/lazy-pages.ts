import { createElement, lazy, type ComponentType } from "react";

// Each page is a file of its own, loaded when it is first opened, so someone checking their shifts on a phone never
// waits for the award data and the roster grid. A page that is loaded stays loaded.

type Load = () => Promise<{ default: ComponentType }>;

const loadLandingPage: Load = () => import("./pages/LandingPage").then((file) => ({ default: file.LandingPage }));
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
const loadXeroPage: Load = () => import("./pages/XeroPage").then((file) => ({ default: file.XeroPage }));
const loadXeroReturnPage: Load = () => import("./pages/XeroReturnPage").then((file) => ({ default: file.XeroReturnPage }));
const loadBillingPage: Load = () => import("./pages/BillingPage").then((file) => ({ default: file.BillingPage }));
const loadManagersPage: Load = () => import("./pages/ManagersPage").then((file) => ({ default: file.ManagersPage }));
const loadMyShiftsPage: Load = () => import("./pages/MyShiftsPage").then((file) => ({ default: file.MyShiftsPage }));
const loadOpenShiftsPage: Load = () => import("./pages/OpenShiftsPage").then((file) => ({ default: file.OpenShiftsPage }));
const loadMyNoticesPage: Load = () => import("./pages/MyNoticesPage").then((file) => ({ default: file.MyNoticesPage }));
const loadMyRequestsPage: Load = () => import("./pages/MyRequestsPage").then((file) => ({ default: file.MyRequestsPage }));
const loadMyAvailabilityPage: Load = () => import("./pages/MyAvailabilityPage").then((file) => ({ default: file.MyAvailabilityPage }));
const loadHelpPage: Load = () => import("./pages/HelpPage").then((file) => ({ default: file.HelpPage }));
const loadVisitorHelpPage: Load = () => import("./pages/VisitorHelpPage").then((file) => ({ default: file.VisitorHelpPage }));
const loadPrivacyPage: Load = () => import("./pages/LegalPage").then((file) => ({ default: file.PrivacyPage }));
const loadTermsPage: Load = () => import("./pages/LegalPage").then((file) => ({ default: file.TermsPage }));
const loadSettingsPage: Load = () => import("./pages/SettingsPage").then((file) => ({ default: file.SettingsPage }));

// A page's file couldn't be fetched, which is the connection or an update of Eebra, never a fault in the page
export class PageFileProblem extends Error {
  override name = "PageFileProblem";
}

// Pages someone is waiting for right now, for the "Opening" line (components/PageLoader.tsx)
let opening = 0;
const watchers = new Set<() => void>();
const tellWatchers = () => watchers.forEach((watcher) => watcher());
export const openingPages = {
  watch(watcher: () => void): () => void {
    watchers.add(watcher);
    return () => watchers.delete(watcher);
  },
  count: () => opening,
};

const resets = new Set<() => void>();
// React keeps a failed page failed for good. This gives those pages a fresh start, so opening one again asks again.
export function retryFailedPages(): void {
  resets.forEach((reset) => reset());
  resets.clear();
}

function page(load: Load): ComponentType {
  const fresh = () =>
    lazy(async () => {
      opening += 1;
      // Not while React is still drawing
      queueMicrotask(tellWatchers);
      try {
        return await load();
      } catch (cause) {
        resets.add(() => {
          shown = fresh();
        });
        throw new PageFileProblem("A page's file didn't load", { cause });
      } finally {
        opening -= 1;
        tellWatchers();
      }
    });
  let shown = fresh();
  return function Page() {
    return createElement(shown);
  };
}

export const LandingPage = page(loadLandingPage);
export const KioskPage = page(loadKioskPage);
export const LoginPage = page(loadLoginPage);
export const SignupPage = page(loadSignupPage);
export const ForgotPasswordPage = page(loadForgotPasswordPage);
export const ConfirmPage = page(loadConfirmPage);
export const DashboardPage = page(loadDashboardPage);
export const StoresPage = page(loadStoresPage);
export const StaffPage = page(loadStaffPage);
export const RosterPage = page(loadRosterPage);
export const ShiftTemplatesPage = page(loadShiftTemplatesPage);
export const RequestsPage = page(loadRequestsPage);
export const AvailabilityPage = page(loadAvailabilityPage);
export const InboxPage = page(loadInboxPage);
export const TimesPage = page(loadTimesPage);
export const KiosksPage = page(loadKiosksPage);
export const ActivityPage = page(loadActivityPage);
export const ReportsPage = page(loadReportsPage);
export const RecordsPage = page(loadRecordsPage);
export const XeroPage = page(loadXeroPage);
export const XeroReturnPage = page(loadXeroReturnPage);
export const BillingPage = page(loadBillingPage);
export const ManagersPage = page(loadManagersPage);
export const MyShiftsPage = page(loadMyShiftsPage);
export const OpenShiftsPage = page(loadOpenShiftsPage);
export const MyNoticesPage = page(loadMyNoticesPage);
export const MyRequestsPage = page(loadMyRequestsPage);
export const MyAvailabilityPage = page(loadMyAvailabilityPage);
export const HelpPage = page(loadHelpPage);
export const SettingsPage = page(loadSettingsPage);
export const VisitorHelpPage = page(loadVisitorHelpPage);
export const PrivacyPage = page(loadPrivacyPage);
export const TermsPage = page(loadTermsPage);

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
  "/xero": loadXeroPage,
  "/xero/return": loadXeroReturnPage,
  "/billing": loadBillingPage,
  "/managers": loadManagersPage,
  "/my": loadMyShiftsPage,
  "/open-shifts": loadOpenShiftsPage,
  "/my/notices": loadMyNoticesPage,
  "/my/requests": loadMyRequestsPage,
  "/my/availability": loadMyAvailabilityPage,
  "/help": loadHelpPage,
  "/settings": loadSettingsPage,
  "/privacy": loadPrivacyPage,
  "/terms": loadTermsPage,
};

// A page that didn't load asks again when it is opened, so a failure here is nothing to report
function quietly(load: Load): void {
  load().catch(() => undefined);
}

// Starts on the page in the address before anything else, so it loads beside the sign in check and not after it.
// Someone who isn't signed in here is about to be sent to sign in, or to the landing page from the front door.
export function loadFirstPage(pathname: string): void {
  const load = OPEN_TO_ALL.has(pathname) || signedInHere() ? LOADERS[pathname] : pathname === "/" ? loadLandingPage : loadLoginPage;
  if (load) quietly(load);
}

const OPEN_TO_ALL: ReadonlySet<string> = new Set(["/kiosk", "/login", "/signup", "/forgot-password", "/confirm", "/privacy", "/terms"]);

// Only a guess for what to fetch first, from what the sign in library keeps in this browser. SessionKeeper decides.
function signedInHere(): boolean {
  try {
    return Object.keys(localStorage).some((key) => key.endsWith(".LastAuthUser"));
  } catch {
    return false;
  }
}

// How long after the first page is up the others are fetched, so they never compete with what someone is waiting for
const LOAD_AHEAD_MS = 2500;
const loadedAhead = new Set<Load>();

function loadAhead(loads: readonly Load[]): void {
  const connection = (navigator as { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return;
  const fresh = loads.filter((load) => !loadedAhead.has(load));
  if (fresh.length === 0) return;
  fresh.forEach((load) => loadedAhead.add(load));
  window.setTimeout(() => fresh.forEach(quietly), LOAD_AHEAD_MS);
}

// The pages an owner or manager opens all day, fetched in the background once: every tap after that is instant, and an
// update of Eebra can't take a page away from a tab that was already open. Skipped when the phone is saving data.
export function loadTeamPages(): void {
  loadAhead([loadRosterPage, loadStaffPage, loadShiftTemplatesPage, loadTimesPage, loadInboxPage, loadOpenShiftsPage, loadRequestsPage, loadAvailabilityPage, loadReportsPage, loadStoresPage, loadDashboardPage, loadHelpPage, loadSettingsPage]);
}

// The same for someone's own pages, all small and none with award data
export function loadOwnPages(): void {
  loadAhead([loadMyShiftsPage, loadMyNoticesPage, loadMyRequestsPage, loadMyAvailabilityPage, loadHelpPage, loadSettingsPage]);
}

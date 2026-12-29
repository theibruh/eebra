import { Suspense, lazy, useEffect, useState, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { ApiRejection, fetchWhoAmI, type WhoAmIPayload } from "../api-client";

// Few people ever need these, so nobody else waits for them
const ClosedAccountPage = lazy(() => import("../pages/ClosedAccountPage").then((file) => ({ default: file.ClosedAccountPage })));
const ClosedForStaff = lazy(() => import("../pages/ClosedAccountPage").then((file) => ({ default: file.ClosedForStaff })));
const TermsDialog = lazy(() => import("./FirstVisitDialogs").then((file) => ({ default: file.TermsDialog })));
const NoticeDialog = lazy(() => import("./FirstVisitDialogs").then((file) => ({ default: file.NoticeDialog })));

// Around every signed in page. A closed account shows what is left to do with it, and nothing else opens. Otherwise the
// page shows as normal, with the terms over it for an owner who hasn't agreed yet, or the short privacy notice for
// anyone else who hasn't seen it.

// What a closed account's owner can still open
const OPEN_WHILE_CLOSED = new Set(["/records", "/reports", "/help"]);

// What an owner can still use before agreeing: leaving is always open to them, with their records
const OPEN_BEFORE_AGREEING = new Set([...OPEN_WHILE_CLOSED, "/settings"]);

// Until a card is saved, or a plan chosen by a business that had its trial before, every other page leads here
const BILLING_PAGE = "/billing";

// Answered on this visit, by person. An answer already on its way from the API can still say it is waiting.
const answered = new Set<string>();

export function AccountGate({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [who, setWho] = useState<WhoAmIPayload | null>(null);
  // The page that answer was asked for. An older answer may be from before the card was saved.
  const [askedFor, setAskedFor] = useState("");
  const [shutWords, setShutWords] = useState("");

  // Asked on every page, and answered from the page's own question, so it costs nothing extra
  useEffect(() => {
    let abandoned = false;
    fetchWhoAmI()
      .then((answer) => {
        if (abandoned) return;
        setWho(answer);
        setAskedFor(pathname);
        setShutWords("");
      })
      .catch((caught: unknown) => {
        // Any other trouble is the page's own to show
        if (!abandoned && caught instanceof ApiRejection && caught.accountClosed) setShutWords(caught.message);
      });
    return () => {
      abandoned = true;
    };
  }, [pathname]);

  if (shutWords) return <ClosedForStaff words={shutWords} />;
  if (who?.closedAt && !OPEN_WHILE_CLOSED.has(pathname) && !(who.billing && pathname === BILLING_PAGE)) return <ClosedAccountPage profile={who} />;
  const needsBilling = who?.billing?.state === "needsCard" || who?.billing?.state === "trialUsed";
  if (needsBilling && askedFor === pathname && pathname !== BILLING_PAGE && !OPEN_BEFORE_AGREEING.has(pathname)) return <Navigate to={BILLING_PAGE} replace />;
  const waiting = (version: string | null | undefined) => (who && !who.closedAt && version && !answered.has(`${who.userId}#${version}`) ? version : null);
  const terms = OPEN_BEFORE_AGREEING.has(pathname) ? null : waiting(who?.termsToAgree);
  const notice = waiting(who?.noticeToSee);
  function done(version: string) {
    answered.add(`${who!.userId}#${version}`);
    setWho({ ...who! });
  }
  return (
    <>
      {children}
      {/* Its own waiting place, so the page behind never blinks away while a pop-up loads */}
      <Suspense fallback={null}>
        {terms && <TermsDialog version={terms} onDone={() => done(terms)} />}
        {notice && <NoticeDialog version={notice} onDone={() => done(notice)} />}
      </Suspense>
    </>
  );
}


import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { fetchAuthSession, signOut } from "aws-amplify/auth";
import { forgetInbox, forgetMyNotices, forgetWhoAmI } from "./api-client";
import { forgetStoresInHand } from "./store-in-hand";

type SessionPhase = "checking" | "signedOut" | "signedIn";

interface SessionShape {
  phase: SessionPhase;
  recheck: () => Promise<void>;
  // everywhere also ends the sign in on every other device
  leave: (everywhere?: boolean) => Promise<void>;
}

const SessionContext = createContext<SessionShape | null>(null);

export function SessionKeeper({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<SessionPhase>("checking");

  const recheck = useCallback(async () => {
    try {
      const liveSession = await fetchAuthSession();
      const signedIn = Boolean(liveSession.tokens?.accessToken);
      if (!signedIn) {
        forgetWhoAmI();
        forgetInbox();
        forgetMyNotices();
      }
      setPhase(signedIn ? "signedIn" : "signedOut");
    } catch {
      forgetWhoAmI();
      forgetInbox();
      forgetMyNotices();
      setPhase("signedOut");
    }
  }, []);

  const leave = useCallback(async (everywhere = false) => {
    await signOut({ global: everywhere });
    forgetWhoAmI();
    // The next person on this browser never sees the last one's inbox count
    forgetInbox();
    forgetMyNotices();
    forgetStoresInHand();
    setPhase("signedOut");
  }, []);

  useEffect(() => {
    void recheck();
  }, [recheck]);

  // Someone else may have signed in from another tab, or this person been given something new meanwhile, so the next
  // page asks who they are again
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === "visible") forgetWhoAmI();
    };
    document.addEventListener("visibilitychange", onReturn);
    return () => document.removeEventListener("visibilitychange", onReturn);
  }, []);

  const shape = useMemo(() => ({ phase, recheck, leave }), [phase, recheck, leave]);
  return <SessionContext.Provider value={shape}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionShape {
  const shape = useContext(SessionContext);
  if (!shape) {
    throw new Error("useSession must be used inside SessionKeeper");
  }
  return shape;
}
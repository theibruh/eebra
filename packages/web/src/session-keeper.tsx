
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { fetchAuthSession, signOut } from "aws-amplify/auth";

type SessionPhase = "checking" | "signedOut" | "signedIn";

interface SessionShape {
  phase: SessionPhase;
  recheck: () => Promise<void>;
  leave: () => Promise<void>;
}

const SessionContext = createContext<SessionShape | null>(null);

export function SessionKeeper({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<SessionPhase>("checking");

  const recheck = useCallback(async () => {
    try {
      const liveSession = await fetchAuthSession();
      setPhase(liveSession.tokens?.accessToken ? "signedIn" : "signedOut");
    } catch {
      setPhase("signedOut");
    }
  }, []);

  const leave = useCallback(async () => {
    await signOut();
    setPhase("signedOut");
  }, []);

  useEffect(() => {
    void recheck();
  }, [recheck]);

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
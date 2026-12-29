import { useState } from "react";
import { useSession } from "../session-keeper";
import { Popup } from "./Popup";

// Asked before the menu's Sign out, which sits right under Settings and is easy to press by mistake
export function SignOutQuestion({ onStay }: { onStay: () => void }) {
  const { leave } = useSession();
  const [leaving, setLeaving] = useState(false);
  const [problem, setProblem] = useState("");

  async function signOut() {
    setLeaving(true);
    setProblem("");
    try {
      await leave();
    } catch {
      setProblem("Couldn't sign out. Check your connection and try again");
      setLeaving(false);
    }
  }

  return (
    <Popup small title="Sign out?" intro="You'll need your email and password to get back in." onEscape={() => !leaving && onStay()}>
      <div className="firstVisitFoot closeAccountFoot">
        {problem && (
          <p className="bannerProblem" role="alert">
            {problem}
          </p>
        )}
        <button type="button" className="primaryButton" disabled={leaving} onClick={() => void signOut()}>
          {leaving ? "Signing out" : "Sign out"}
        </button>
        <button type="button" className="secondaryButton" disabled={leaving} onClick={onStay}>
          Stay signed in
        </button>
      </div>
    </Popup>
  );
}

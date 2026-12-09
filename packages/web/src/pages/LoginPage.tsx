import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { signIn } from "aws-amplify/auth";
import { AuthShell } from "../components/AuthShell";
import { PasswordField } from "../components/PasswordField";
import { useSession } from "../session-keeper";

export function LoginPage() {
  const navigate = useNavigate();
  const [queryBag] = useSearchParams();
  const { recheck } = useSession();
  const [emailDraft, setEmailDraft] = useState("");
  const [passwordDraft, setPasswordDraft] = useState("");
  const [problemNote, setProblemNote] = useState<string | null>(null);
  const [inFlight, setInFlight] = useState(false);
  const justConfirmed = queryBag.get("confirmed") === "1";

  async function submitLogin(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    setProblemNote(null);
    setInFlight(true);
    const cleanEmail = emailDraft.trim();
    try {
      const outcome = await signIn({ username: cleanEmail, password: passwordDraft });
      if (outcome.nextStep.signInStep === "CONFIRM_SIGN_UP") {
        navigate(`/confirm?email=${encodeURIComponent(cleanEmail)}`);
        return;
      }
      if (!outcome.isSignedIn) {
        setProblemNote("This account needs an extra step that is not built yet.");
        return;
      }
      await recheck();
      navigate("/", { replace: true });
    } catch (caught) {
      const failureName = caught instanceof Error ? caught.name : "";
      if (failureName === "UserAlreadyAuthenticatedException") {
        await recheck();
        navigate("/", { replace: true });
        return;
      }
      if (failureName === "UserNotConfirmedException") {
        navigate(`/confirm?email=${encodeURIComponent(cleanEmail)}`);
        return;
      }
      const credentialsWrong = failureName === "NotAuthorizedException" || failureName === "UserNotFoundException";
      setProblemNote(credentialsWrong ? "That email and password do not match." : "Could not sign in. Please try again.");
    } finally {
      setInFlight(false);
    }
  }

  return (
    <AuthShell heading="Welcome back" blurb="Sign in to manage your rosters.">
      {justConfirmed && (
        <p className="bannerNotice" role="status">
          Email confirmed. Sign in to continue.
        </p>
      )}
      <form className="authForm" onSubmit={submitLogin}>
        <div>
          <label className="fieldLabel" htmlFor="loginEmail">Email</label>
          <input
            id="loginEmail"
            className="textField"
            type="email"
            autoComplete="email"
            placeholder="you@business.com"
            required
            value={emailDraft}
            onChange={(evt) => setEmailDraft(evt.target.value)}
          />
        </div>
        <PasswordField
          fieldId="loginPassword"
          labelText="Password"
          value={passwordDraft}
          onValueChange={setPasswordDraft}
          autoComplete="current-password"
          placeholder="Your password"
        />
        {problemNote && <p className="bannerProblem" role="alert">{problemNote}</p>}
        <button className="primaryButton" type="submit" disabled={inFlight}>
          {inFlight ? "Signing in" : "Sign in"}
        </button>
      </form>
      <p className="footerNote">
        New to eebra? <Link to="/signup">Create an account</Link>
      </p>
    </AuthShell>
  );
}
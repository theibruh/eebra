import { useState, type FormEvent } from "react";
import { SUPPORT_EMAIL } from "@eebra/core/constants";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { confirmSignIn, signIn } from "aws-amplify/auth";
import { AuthShell } from "../components/AuthShell";
import { PasswordField } from "../components/PasswordField";
import { useSession } from "../session-keeper";
import { pageAfterSignIn } from "../sign-in-return";

// Invited managers and staff sign in with the emailed temporary password, then choose their own
type LoginStage = "credentials" | "newPassword";

const PASSWORD_RULES = "Use 8 or more characters with upper and lower case letters and a number.";

function failureNameOf(caught: unknown): string {
  return caught instanceof Error ? caught.name : "";
}

function failureMessageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : "";
}

// Carries any typed email over, so it does not need typing twice
function forgotPasswordLink(emailDraft: string): string {
  const cleanEmail = emailDraft.trim();
  return cleanEmail ? `/forgot-password?email=${encodeURIComponent(cleanEmail)}` : "/forgot-password";
}

export function LoginPage() {
  const navigate = useNavigate();
  const [queryBag] = useSearchParams();
  const { recheck } = useSession();
  const [stage, setStage] = useState<LoginStage>("credentials");
  const [emailDraft, setEmailDraft] = useState(queryBag.get("email") ?? "");
  const [passwordDraft, setPasswordDraft] = useState("");
  const [newPasswordDraft, setNewPasswordDraft] = useState("");
  const [problemNote, setProblemNote] = useState<string | null>(null);
  const [inFlight, setInFlight] = useState(false);
  const justConfirmed = queryBag.get("confirmed") === "1";
  const justReset = queryBag.get("reset") === "1";

  async function finishSignIn() {
    await recheck();
    navigate(pageAfterSignIn(queryBag), { replace: true });
  }

  function backToCredentials(note: string | null) {
    setStage("credentials");
    setPasswordDraft("");
    setNewPasswordDraft("");
    setProblemNote(note);
  }

  async function submitLogin(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    setProblemNote(null);
    setInFlight(true);
    const cleanEmail = emailDraft.trim();
    try {
      // Cognito never allows a password to start or end with a space, so trimming only removes copy and paste noise
      const outcome = await signIn({ username: cleanEmail, password: passwordDraft.trim() });
      const step = outcome.nextStep.signInStep;
      if (step === "CONFIRM_SIGN_UP") {
        navigate(`/confirm?email=${encodeURIComponent(cleanEmail)}`);
        return;
      }
      if (step === "CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED") {
        setPasswordDraft("");
        setNewPasswordDraft("");
        setStage("newPassword");
        return;
      }
      if (!outcome.isSignedIn) {
        setProblemNote("This account needs an extra step that is not built yet.");
        return;
      }
      await finishSignIn();
    } catch (caught) {
      const failureName = failureNameOf(caught);
      // Name and message only, never the password
      console.error(`[login] sign in failed: ${failureName}: ${failureMessageOf(caught)}`);
      if (failureName === "UserAlreadyAuthenticatedException") {
        await finishSignIn();
        return;
      }
      if (failureName === "UserNotConfirmedException") {
        navigate(`/confirm?email=${encodeURIComponent(cleanEmail)}`);
        return;
      }
      // Cognito refuses a temporary password more than 7 days old
      if (failureName === "NotAuthorizedException" && /temporary password has expired/i.test(failureMessageOf(caught))) {
        setProblemNote("Your invite has expired. Ask your manager or the owner to send it again.");
        return;
      }
      const credentialsWrong = failureName === "NotAuthorizedException" || failureName === "UserNotFoundException";
      setProblemNote(credentialsWrong ? "That email and password do not match." : "Could not sign in. Please try again.");
    } finally {
      setInFlight(false);
    }
  }

  async function submitNewPassword(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    setProblemNote(null);
    setInFlight(true);
    try {
      // Trimmed the same way as sign in, so the saved password always matches what they type later
      const outcome = await confirmSignIn({ challengeResponse: newPasswordDraft.trim() });
      if (!outcome.isSignedIn) {
        setProblemNote("This account needs an extra step that is not built yet.");
        return;
      }
      await finishSignIn();
    } catch (caught) {
      const failureName = failureNameOf(caught);
      console.error(`[login] new password failed: ${failureName}: ${failureMessageOf(caught)}`);
      if (failureName === "InvalidPasswordException") {
        setProblemNote(`That password is too weak. ${PASSWORD_RULES}`);
        return;
      }
      // The step only stays open for a few minutes, after that the temporary password is needed again
      if (failureName === "NotAuthorizedException" || failureName === "SignInException") {
        backToCredentials("That took too long. Sign in again with the temporary password from your invite.");
        return;
      }
      setProblemNote("Could not save your password. Please try again.");
    } finally {
      setInFlight(false);
    }
  }

  if (stage === "newPassword") {
    return (
      <AuthShell heading="Choose your password" blurb="You signed in with a temporary password. Pick your own to finish.">
        <form className="authForm" onSubmit={submitNewPassword}>
          {/* Lets password managers save the new password against the right email */}
          <input type="email" autoComplete="username" value={emailDraft.trim()} readOnly hidden />
          <PasswordField
            fieldId="loginNewPassword"
            labelText="New password"
            value={newPasswordDraft}
            onValueChange={setNewPasswordDraft}
            autoComplete="new-password"
            placeholder="Choose a password"
            minLength={8}
            hintText={PASSWORD_RULES}
          />
          {problemNote && <p className="bannerProblem" role="alert">{problemNote}</p>}
          <button className="primaryButton" type="submit" disabled={inFlight}>
            {inFlight ? "Saving" : "Save and sign in"}
          </button>
        </form>
        <p className="footerNote">
          <button type="button" className="linkButton" onClick={() => backToCredentials(null)} disabled={inFlight}>
            Back to sign in
          </button>
        </p>
      </AuthShell>
    );
  }

  return (
    <AuthShell heading="Welcome back" blurb="Sign in to manage your rosters.">
      {justConfirmed && (
        <p className="bannerNotice" role="status">
          Email confirmed. Sign in to continue.
        </p>
      )}
      {justReset && (
        <p className="bannerNotice" role="status">
          Password changed. Sign in with your new password.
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
        <Link to={forgotPasswordLink(emailDraft)}>Forgot password?</Link>
      </p>
      <p className="footerNote">
        New to eebra? <Link to="/signup">Create an account</Link>
      </p>
      <p className="footerNote">
        Can't sign in? Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
      </p>
    </AuthShell>
  );
}

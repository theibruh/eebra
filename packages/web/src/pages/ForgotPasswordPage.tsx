import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { confirmResetPassword, resetPassword } from "aws-amplify/auth";
import { SUPPORT_EMAIL } from "@eebra/core/constants";
import { AuthShell } from "../components/AuthShell";
import { PasswordField } from "../components/PasswordField";

// First ask for the email, then take the emailed code and the new password
type ResetStage = "email" | "code";

const PASSWORD_RULES = "Use 8 or more characters with upper and lower case letters and a number.";

// Same wording whether or not an account exists, so the page never reveals who has one
const CODE_SENT_NOTE = "If an account uses that email, we have sent it a 6 digit code. The code works for 1 hour.";

function failureNameOf(caught: unknown): string {
  return caught instanceof Error ? caught.name : "";
}

function failureMessageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : "";
}

// Turns a Cognito refusal into plain words. Null means treat it as sent.
function describeSendFailure(caught: unknown): string | null {
  const failureName = failureNameOf(caught);
  const failureMessage = failureMessageOf(caught);
  if (failureName === "UserNotFoundException") return null;
  if (failureName === "LimitExceededException" && /daily email limit/i.test(failureMessage)) {
    return `Eebra cannot send more emails today. Try again tomorrow, or contact ${SUPPORT_EMAIL}.`;
  }
  if (failureName === "LimitExceededException" || failureName === "TooManyRequestsException") {
    return "Too many tries. Wait a few minutes and try again.";
  }
  // An invited manager or staff member who never signed in still has the temporary password
  if (failureName === "NotAuthorizedException" && /current state/i.test(failureMessage)) {
    return "This account has not been set up yet. Sign in with the temporary password from your invite email, or ask your manager or the owner to send your invite again.";
  }
  // Someone who signed up but never confirmed their email
  if (failureName === "InvalidParameterException" && /verified email/i.test(failureMessage)) {
    return "This email has not been confirmed yet. Confirm it first, then sign in.";
  }
  return "Could not send a code. Please try again.";
}

export function ForgotPasswordPage() {
  const navigate = useNavigate();
  const [queryBag] = useSearchParams();
  const [stage, setStage] = useState<ResetStage>("email");
  const [emailDraft, setEmailDraft] = useState(queryBag.get("email") ?? "");
  const [codeDraft, setCodeDraft] = useState("");
  const [newPasswordDraft, setNewPasswordDraft] = useState("");
  const [problemNote, setProblemNote] = useState<string | null>(null);
  const [goodNote, setGoodNote] = useState<string | null>(null);
  const [needsConfirm, setNeedsConfirm] = useState(false);
  const [inFlight, setInFlight] = useState(false);

  const cleanEmail = emailDraft.trim();

  // Asks Cognito to email a code. Returns true when the code stage should show.
  async function sendCode(): Promise<boolean> {
    setProblemNote(null);
    setGoodNote(null);
    setNeedsConfirm(false);
    try {
      await resetPassword({ username: cleanEmail });
      return true;
    } catch (caught) {
      // Name and message only, never the code or password
      console.error(`[forgot] send code failed: ${failureNameOf(caught)}: ${failureMessageOf(caught)}`);
      const note = describeSendFailure(caught);
      if (note === null) return true;
      setNeedsConfirm(failureNameOf(caught) === "InvalidParameterException" && /verified email/i.test(failureMessageOf(caught)));
      setProblemNote(note);
      return false;
    }
  }

  async function submitEmail(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    setInFlight(true);
    try {
      if (await sendCode()) {
        setCodeDraft("");
        setNewPasswordDraft("");
        setGoodNote(CODE_SENT_NOTE);
        setStage("code");
      }
    } finally {
      setInFlight(false);
    }
  }

  async function sendFreshCode() {
    setInFlight(true);
    try {
      if (await sendCode()) {
        setGoodNote("A new code is on its way. Use the newest one.");
      }
    } finally {
      setInFlight(false);
    }
  }

  async function submitNewPassword(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    setProblemNote(null);
    setGoodNote(null);
    setInFlight(true);
    try {
      // Trimmed like sign in, so pasted spaces never end up in the code or the saved password
      await confirmResetPassword({
        username: cleanEmail,
        confirmationCode: codeDraft.trim(),
        newPassword: newPasswordDraft.trim(),
      });
      navigate(`/login?reset=1&email=${encodeURIComponent(cleanEmail)}`, { replace: true });
    } catch (caught) {
      const failureName = failureNameOf(caught);
      console.error(`[forgot] new password failed: ${failureName}: ${failureMessageOf(caught)}`);
      if (failureName === "InvalidPasswordException") {
        setProblemNote(`That password is too weak. ${PASSWORD_RULES}`);
      } else if (failureName === "ExpiredCodeException") {
        setProblemNote("That code has expired. Send a new one.");
      } else if (failureName === "CodeMismatchException" || failureName === "UserNotFoundException") {
        // An unknown email reads the same as a wrong code
        setProblemNote("That code is not right. Check the newest email and try again.");
      } else if (failureName === "LimitExceededException" || failureName === "TooManyRequestsException") {
        setProblemNote("Too many tries. Wait a few minutes and try again.");
      } else {
        setProblemNote("Could not change your password. Please try again.");
      }
    } finally {
      setInFlight(false);
    }
  }

  function changeEmail() {
    setStage("email");
    setCodeDraft("");
    setNewPasswordDraft("");
    setProblemNote(null);
    setGoodNote(null);
  }

  if (stage === "code") {
    return (
      <AuthShell heading="Check your email" blurb={`Enter the code sent to ${cleanEmail} and choose a new password.`}>
        <form className="authForm" onSubmit={submitNewPassword}>
          {/* Lets password managers save the new password against the right email */}
          <input type="email" autoComplete="username" value={cleanEmail} readOnly hidden />
          <div>
            <label className="fieldLabel" htmlFor="resetCode">Code</label>
            <input
              id="resetCode"
              className="textField codeField"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={12}
              required
              value={codeDraft}
              onChange={(evt) => setCodeDraft(evt.target.value)}
            />
          </div>
          <PasswordField
            fieldId="resetNewPassword"
            labelText="New password"
            value={newPasswordDraft}
            onValueChange={setNewPasswordDraft}
            autoComplete="new-password"
            placeholder="Choose a password"
            minLength={8}
            hintText={PASSWORD_RULES}
          />
          {problemNote && <p className="bannerProblem" role="alert">{problemNote}</p>}
          {goodNote && <p className="bannerNotice" role="status">{goodNote}</p>}
          <button className="primaryButton" type="submit" disabled={inFlight}>
            {inFlight ? "Saving" : "Save new password"}
          </button>
        </form>
        <p className="footerNote">
          Did not get it?
          <button type="button" className="linkButton" onClick={() => void sendFreshCode()} disabled={inFlight}>
            Send a new code
          </button>
          or
          <button type="button" className="linkButton" onClick={changeEmail} disabled={inFlight}>
            change email
          </button>
        </p>
      </AuthShell>
    );
  }

  return (
    <AuthShell heading="Reset your password" blurb="Enter your email and we will send you a code.">
      <form className="authForm" onSubmit={submitEmail}>
        <div>
          <label className="fieldLabel" htmlFor="forgotEmail">Email</label>
          <input
            id="forgotEmail"
            className="textField"
            type="email"
            autoComplete="email"
            placeholder="you@business.com"
            required
            value={emailDraft}
            onChange={(evt) => setEmailDraft(evt.target.value)}
          />
        </div>
        {problemNote && (
          <p className="bannerProblem" role="alert">
            {problemNote}
            {needsConfirm && (
              <>
                {" "}
                <Link to={`/confirm?email=${encodeURIComponent(cleanEmail)}`}>Confirm your email</Link>
              </>
            )}
          </p>
        )}
        <button className="primaryButton" type="submit" disabled={inFlight}>
          {inFlight ? "Sending" : "Send code"}
        </button>
      </form>
      <p className="footerNote">
        Remembered it? <Link to="/login">Back to sign in</Link>
      </p>
    </AuthShell>
  );
}

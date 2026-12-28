import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { signUp } from "aws-amplify/auth";
import { AuthShell } from "../components/AuthShell";
import { PasswordField } from "../components/PasswordField";
import { limitWords } from "../sign-in-limit-words";

export function SignupPage() {
  const navigate = useNavigate();
  const [fullNameDraft, setFullNameDraft] = useState("");
  const [emailDraft, setEmailDraft] = useState("");
  const [passwordDraft, setPasswordDraft] = useState("");
  const [problemNote, setProblemNote] = useState<string | null>(null);
  const [inFlight, setInFlight] = useState(false);

  async function submitSignup(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    setProblemNote(null);
    setInFlight(true);
    const cleanEmail = emailDraft.trim();
    try {
      await signUp({
        username: cleanEmail,
        // Cognito never allows a password to start or end with a space, so trimming only removes copy and paste noise
        password: passwordDraft.trim(),
        options: { userAttributes: { email: cleanEmail, name: fullNameDraft.trim() } },
      });
      navigate(`/confirm?email=${encodeURIComponent(cleanEmail)}`);
    } catch (caught) {
      const failureName = caught instanceof Error ? caught.name : "";
      if (failureName === "UsernameExistsException") {
        setProblemNote("An account with that email already exists. Try signing in.");
      } else if (failureName === "InvalidPasswordException") {
        setProblemNote("Password needs 8 or more characters with upper and lower case letters and a number.");
      } else {
        setProblemNote(limitWords(caught) ?? "Could not create the account. Check your details and your connection, then try again.");
      }
    } finally {
      setInFlight(false);
    }
  }

  return (
    <AuthShell heading="Create your account" blurb="You will be the owner of your business.">
      <form className="authForm" onSubmit={submitSignup}>
        <div>
          <label className="fieldLabel" htmlFor="signupName">Full name</label>
          <input
            id="signupName"
            className="textField"
            type="text"
            autoComplete="name"
            placeholder="Alex Morgan"
            required
            value={fullNameDraft}
            onChange={(evt) => setFullNameDraft(evt.target.value)}
          />
        </div>
        <div>
          <label className="fieldLabel" htmlFor="signupEmail">Email</label>
          <input
            id="signupEmail"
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
          fieldId="signupPassword"
          labelText="Password"
          value={passwordDraft}
          onValueChange={setPasswordDraft}
          autoComplete="new-password"
          placeholder="Create a password"
          minLength={8}
          hintText="Use 8 or more characters with upper and lower case letters and a number."
        />
        {problemNote && <p className="bannerProblem" role="alert">{problemNote}</p>}
        <button className="primaryButton" type="submit" disabled={inFlight}>
          {inFlight ? "Creating account" : "Create account"}
        </button>
      </form>
      <p className="footerNote">
        Already have an account? <Link to="/login">Sign in</Link>
      </p>
    </AuthShell>
  );
}
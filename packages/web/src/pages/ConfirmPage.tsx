import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { confirmSignUp, resendSignUpCode } from "aws-amplify/auth";
import { AuthShell } from "../components/AuthShell";
import { limitWords } from "../sign-in-limit-words";

export function ConfirmPage() {
  const navigate = useNavigate();
  const [queryBag] = useSearchParams();
  const [emailDraft, setEmailDraft] = useState(queryBag.get("email") ?? "");
  const [codeDraft, setCodeDraft] = useState("");
  const [problemNote, setProblemNote] = useState<string | null>(null);
  const [goodNote, setGoodNote] = useState<string | null>(null);
  const [inFlight, setInFlight] = useState(false);

  async function submitCode(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    setProblemNote(null);
    setGoodNote(null);
    setInFlight(true);
    try {
      await confirmSignUp({ username: emailDraft.trim(), confirmationCode: codeDraft.trim() });
      navigate("/login?confirmed=1");
    } catch (caught) {
      const failureName = caught instanceof Error ? caught.name : "";
      if (failureName === "CodeMismatchException") {
        setProblemNote("That code is not right. Check the email and try again.");
      } else if (failureName === "ExpiredCodeException") {
        setProblemNote("That code has expired. Send a new one.");
      } else if (failureName === "NotAuthorizedException") {
        navigate("/login?confirmed=1");
      } else {
        setProblemNote(limitWords(caught) ?? "Could not confirm the code. Please try again.");
      }
    } finally {
      setInFlight(false);
    }
  }

  async function sendFreshCode() {
    setProblemNote(null);
    setGoodNote(null);
    try {
      await resendSignUpCode({ username: emailDraft.trim() });
      setGoodNote("A new code is on its way.");
    } catch (caught) {
      setProblemNote(limitWords(caught) ?? "Could not send a new code. Check the email address and your connection.");
    }
  }

  return (
    <AuthShell heading="Check your email" blurb="Enter the 6 digit code we sent you.">
      <form className="authForm" onSubmit={submitCode}>
        <div>
          <label className="fieldLabel" htmlFor="confirmEmail">Email</label>
          <input
            id="confirmEmail"
            className="textField"
            type="email"
            autoComplete="email"
            required
            value={emailDraft}
            onChange={(evt) => setEmailDraft(evt.target.value)}
          />
        </div>
        <div>
          <label className="fieldLabel" htmlFor="confirmCode">Confirmation code</label>
          <input
            id="confirmCode"
            className="textField codeField"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            required
            value={codeDraft}
            onChange={(evt) => setCodeDraft(evt.target.value)}
          />
        </div>
        {problemNote && <p className="bannerProblem" role="alert">{problemNote}</p>}
        {goodNote && <p className="bannerNotice" role="status">{goodNote}</p>}
        <button className="primaryButton" type="submit" disabled={inFlight}>
          {inFlight ? "Confirming" : "Confirm and continue"}
        </button>
      </form>
      <p className="footerNote">
        Did not get it?{" "}
        <a href="#resend" onClick={(evt) => { evt.preventDefault(); void sendFreshCode(); }}>Resend code</a>
        {" "}or <Link to="/signup">change email</Link>
      </p>
    </AuthShell>
  );
}
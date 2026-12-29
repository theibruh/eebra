import { Link } from "react-router-dom";
import { AuthShell } from "../components/AuthShell";
import { SupportCard } from "./HelpPage";

// Help for someone who isn't signed in: getting in is the only thing they can be stuck on

const ANSWERS: readonly (readonly [string, string])[] = [
  ["I forgot my password", "Press Forgot password on the sign in page. We email you a code to choose a new one."],
  ["I got an invite. What do I do?", "Sign in with the email the invite came to and the temporary password in it. You then choose your own password. The temporary one works for 7 days, so ask your manager for a new invite after that."],
  ["The email didn't come", "Check your junk mail, and wait a few minutes. If it's an invite, ask your manager to check the address and send it again."],
  ["I want to use Eebra for my business", "Create an account with your work email. The first 5 months are free. You add a card to start, and you're only charged if you choose a plan."],
  ["I can't clock in on the tablet", "Ask your manager for a new PIN. You don't need to sign in here to clock in."],
];

export function VisitorHelpPage() {
  return (
    <AuthShell heading="Help" blurb="For everything else, sign in and open Help. It has answers for your own role.">
      <div>
        {ANSWERS.map(([question, answer]) => (
          <details key={question} className="helpTopic">
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
      <SupportCard isStaff={false} />
      <p className="footerNote">
        <Link to="/login">Sign in</Link> or <Link to="/signup">create an account</Link>
      </p>
    </AuthShell>
  );
}

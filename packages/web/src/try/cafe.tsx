import { Amplify } from "aws-amplify";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import "../styles";
import "./try.css";
import { App } from "../App";
import { SessionKeeper } from "../session-keeper";
import { answer, progress, STORE_ID, WEEK } from "./cafe-server";
import { answerWith } from "./made-up-browser";

// The real Eebra website, signed in as the owner of a made up cafe. Only the server is pretend.

const TOKEN = { payload: {}, toString: () => "try" };
Amplify.configure({}, { Auth: { tokenProvider: { getTokens: async () => ({ accessToken: TOKEN }) } } });

// The landing page around this one ticks off what is fixed
const tellLandingPage = () => window.parent.postMessage(progress(), window.location.origin);
answerWith((method, path, body) => {
  setTimeout(tellLandingPage, 0);
  return answer(method, path, body);
});

// Pages with nothing behind them here say so in place, so nobody lands on an error or the sign in page
const NOT_HERE = /^\/(my|xero|records|billing|kiosk|login|privacy|terms|licences\.txt)(\/|\?|$)/;
// Nor is there a sign in to change or leave, and nobody should type a real password here
const SIGN_IN_BUTTONS = ["Sign out", "Sign out everywhere", "Change password"];
const NOTE_MS = 4000;
const note = document.createElement("div");
note.className = "tryNote";
note.setAttribute("role", "status");
let hide = 0;
document.addEventListener(
  "click",
  (event) => {
    const pressed = event.target instanceof Element ? event.target.closest("a, button") : null;
    if (!pressed) return;
    // The way out on the card shown when a page breaks leads to the real website, so here it starts the cafe again
    if (pressed.matches('.pageStopped a[href="/"]')) {
      event.preventDefault();
      window.location.reload();
      return;
    }
    const aboutSignIn = SIGN_IN_BUTTONS.includes(pressed.textContent?.trim() ?? "");
    if (!aboutSignIn && !NOT_HERE.test(pressed.getAttribute("href") ?? "")) return;
    event.preventDefault();
    event.stopPropagation();
    note.textContent = aboutSignIn ? "There's no sign in here. Press Close to go back to the page" : "That page isn't in the try it version";
    document.body.append(note);
    window.clearTimeout(hide);
    hide = window.setTimeout(() => note.remove(), NOTE_MS);
  },
  true,
);

createRoot(document.getElementById("root")!).render(
  <MemoryRouter initialEntries={[`/roster?store=${STORE_ID}&week=${WEEK}`]}>
    <SessionKeeper>
      <App />
    </SessionKeeper>
  </MemoryRouter>,
);

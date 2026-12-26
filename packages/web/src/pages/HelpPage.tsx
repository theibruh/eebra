import { CopyrightLine } from "../components/CopyrightLine";
import { useState } from "react";
import { Link } from "react-router-dom";
import { SUPPORT_EMAIL } from "@eebra/core/constants";
import { AppFrame } from "../components/AppFrame";
import { findTopics, helpFor, type HelpRole } from "../help-topics";
import { useOwnerStores } from "../hooks/use-owner-stores";
import "./stores-page.css";
import "./help-page.css";

// Answers in plain words for whoever is signed in, with a search, and how to reach Eebra support
export function HelpPage() {
  const { phase, failure, profile, retry } = useOwnerStores();
  const [search, setSearch] = useState("");
  const ready = phase === "ready" && profile !== null;
  const groups = ready ? helpFor(profile.role as HelpRole, profile.xero) : [];
  const shown = findTopics(groups, search);
  const searching = search.trim() !== "";
  const found = shown.reduce((sum, group) => sum + group.topics.length, 0);

  return (
    <AppFrame activeLabel="Help" title="Help" subtitle={ready ? "Find an answer, or ask Eebra support" : ""} profile={profile}>
      {phase === "loading" && <p>Loading help</p>}
      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load help</h2>
          <p>{failure}</p>
          <p>
            You can still email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          </p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}
      {ready && (
        <div className="helpPage">
          <div className="helpSearch">
            <label className="fieldLabel" htmlFor="helpSearch">
              What do you need help with?
            </label>
            <input
              id="helpSearch"
              className="textField"
              type="search"
              autoComplete="off"
              placeholder={profile.role === "staff" ? "Try time off, or PIN" : "Try overtime, or sick"}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <p className="helpCount" role="status">
              {searching && found > 0 ? `${found} ${found === 1 ? "answer" : "answers"}` : ""}
            </p>
          </div>

          {!searching && (
            <nav className="helpJump" aria-label="Help topics">
              {groups.map((group) => (
                <button key={group.id} type="button" className="helpJumpLink" onClick={() => document.getElementById(`help-${group.id}`)?.scrollIntoView({ block: "start" })}>
                  {group.title}
                </button>
              ))}
            </nav>
          )}

          <div className="helpGroups">
            {shown.map((group) => (
              <section key={group.id} id={`help-${group.id}`} className="helpGroup">
                <h2 className="cardTitle">{group.title}</h2>
                {group.topics.map((topic) => (
                  // A new key when a search starts or ends, so a single match opens by itself and closes again after
                  <details key={`${topic.id}|${searching && found === 1}`} className="helpTopic" open={searching && found === 1}>
                    <summary>{topic.question}</summary>
                    {topic.answer.length === 1 ? (
                      <p>{topic.answer[0]}</p>
                    ) : (
                      <ul>
                        {topic.answer.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    )}
                    {topic.link && (
                      <Link className="helpGo" to={topic.link.to}>
                        {topic.link.label}
                      </Link>
                    )}
                  </details>
                ))}
              </section>
            ))}
            {shown.length === 0 && (
              <section className="helpGroup">
                <h2 className="cardTitle">Nothing matches that</h2>
                <p>Try one simple word, or email support below.</p>
                <button type="button" className="secondaryButton" onClick={() => setSearch("")}>
                  Show every topic
                </button>
              </section>
            )}
          </div>

          <SupportCard isStaff={profile.role === "staff"} />
          <CopyrightLine />
        </div>
      )}
    </AppFrame>
  );
}

function SupportCard({ isStaff }: { isStaff: boolean }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(SUPPORT_EMAIL);
      setCopied("yes");
    } catch {
      // Some phones and older browsers refuse: the address is on screen to copy by hand
      setCopied("no");
    }
  }

  return (
    <section className="helpSupport">
      <h2 className="cardTitle">Still stuck?</h2>
      <p>
        Email <strong>{SUPPORT_EMAIL}</strong> and say which page you were on and what happened. A screenshot helps. Never send your password or PIN.
      </p>
      {isStaff && <p>For your shifts or pay, ask your manager first. Eebra support can't change those.</p>}
      <div className="storeFormActions">
        <a className="primaryButton" href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Help with Eebra")}`}>
          Email support
        </a>
        <button type="button" className="secondaryButton" onClick={() => void copy()}>
          Copy address
        </button>
      </div>
      <p className="helpCount" role="status">
        {copied === "yes" ? "Address copied" : copied === "no" ? "Couldn't copy it. Hold or select the address above instead" : ""}
      </p>
    </section>
  );
}

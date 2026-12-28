import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AppFrame } from "../components/AppFrame";
import { fetchMyNotices, fetchWhoAmI, markNoticesSeen, type MyNotice, type WhoAmIPayload } from "../api-client";
import { stampLabel } from "../dates";
import { noticeWords } from "../notice-words";
import "./stores-page.css";
import "../components/request-parts.css";
import "./inbox-page.css";
import "./my-notices-page.css";

type LoadPhase = "loading" | "ready" | "failed";

// What the bell opens: news about the person's own leave, roster, shifts and clock times
export function MyNoticesPage() {
  const [loadPhase, setLoadPhase] = useState<LoadPhase>("loading");
  const [loadFailure, setLoadFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [notices, setNotices] = useState<MyNotice[]>([]);
  // What was new on this visit keeps its dot until they leave the page
  const [newIds, setNewIds] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    let abandoned = false;
    Promise.all([fetchWhoAmI(), fetchMyNotices(true)])
      .then(([who, mine]) => {
        if (abandoned) return;
        setProfile(who);
        setNotices(mine.notices);
        setNewIds((current) => new Set([...current, ...mine.notices.filter((notice) => notice.isNew).map((notice) => notice.id)]));
        setLoadFailure("");
        setLoadPhase("ready");
        // Not saved? The bell keeps its number and the next visit tries again
        if (mine.newCount > 0) markNoticesSeen(mine.readAt).catch(() => undefined);
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setLoadFailure(caught instanceof Error ? caught.message : "Something went wrong.");
        setLoadPhase((current) => (current === "ready" ? "ready" : "failed"));
      });
    return () => {
      abandoned = true;
    };
  }, [attempt]);

  // Coming back to Eebra asks again, since this page may have been open since yesterday
  useEffect(() => {
    function handleVisible() {
      if (document.visibilityState === "visible") setAttempt((count) => count + 1);
    }
    document.addEventListener("visibilitychange", handleVisible);
    return () => document.removeEventListener("visibilitychange", handleVisible);
  }, []);

  const manyStores = (profile?.staffPlaces?.length ?? 0) > 1;

  return (
    <AppFrame activeLabel="Notifications" title="Notifications" subtitle={loadPhase === "ready" ? "About you, from the last 30 days" : ""} profile={profile}>
      {loadPhase === "loading" && <p>Loading your notifications</p>}

      {loadPhase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your notifications</h2>
          <p>{loadFailure}</p>
          <button
            type="button"
            className="secondaryButton"
            onClick={() => {
              setLoadPhase("loading");
              setAttempt((count) => count + 1);
            }}
          >
            Try again
          </button>
        </section>
      )}

      {loadPhase === "ready" && loadFailure && <p className="fieldHint">Couldn't check for anything newer. {loadFailure}</p>}

      {loadPhase === "ready" && notices.length === 0 && (
        <section className="readCard">
          <h2 className="cardTitle">Nothing yet</h2>
          <p>When your leave is answered, your roster comes out or a shift changes, it shows here and on the bell.</p>
        </section>
      )}

      {loadPhase === "ready" && notices.length > 0 && (
        <ul className="requestList">
          {notices.map((notice) => {
            const words = noticeWords(notice);
            return (
              <li key={notice.id}>
                <Link to={words.to} className="requestCard noticeCard">
                  <span className="inboxNoteHead">
                    {newIds.has(notice.id) && (
                      <>
                        <span className="inboxNewDot" aria-hidden="true" />
                        <span className="visuallyHidden">New</span>
                      </>
                    )}
                    <span className="inboxNoteText">
                      <span className="requestTitle">{words.title}</span>
                      {words.lines.map((line) => (
                        <span key={line}>{line}</span>
                      ))}
                      <span className="requestWho">
                        {stampLabel(notice.at)}
                        {manyStores ? ` · ${notice.storeName}` : ""}
                      </span>
                      <span className="noticeAction">{words.action}</span>
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </AppFrame>
  );
}

import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import { PRIVACY_POLICY } from "@eebra/core/legal/privacy-policy";
import { readLegal } from "@eebra/core/legal/reading";
import { TERMS } from "@eebra/core/legal/terms";
import { CopyrightLine } from "../components/CopyrightLine";
import { LegalWords } from "../components/LegalWords";
import { Wordmark } from "../components/Wordmark";

// The privacy policy and the terms, for anyone, signed in or not. The words are in packages/core/src/legal.

const NARROW = "(max-width: 1024px), (pointer: coarse) and (max-width: 1400px)";
// A heading counts as the one being read once it is this near the top
const READING_LINE = 120;

function LegalPage({ source }: { source: string }) {
  const legal = useMemo(() => readLegal(source), [source]);
  const headings = legal.blocks.flatMap((block) => (block.kind === "heading" ? [block] : []));
  const [reading, setReading] = useState(headings[0]?.id ?? "");
  const [far, setFar] = useState(false);
  const [listOpen, setListOpen] = useState(() => !window.matchMedia(NARROW).matches);
  // The section just picked from the list stays marked until the person scrolls, even near the end of the page where
  // it can't reach the top
  const picked = useRef<string | null>(null);

  useEffect(() => {
    const before = document.title;
    document.title = `${legal.title}. Eebra`;
    return () => {
      document.title = before;
    };
  }, [legal.title]);

  useEffect(() => {
    const ids = legal.blocks.flatMap((block) => (block.kind === "heading" ? [block.id] : []));
    function look() {
      setFar(window.scrollY > 900);
      const passed = ids.filter((id) => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) <= READING_LINE);
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      setReading(picked.current ?? (atEnd && window.scrollY > 0 ? ids.at(-1)! : (passed.at(-1) ?? ids[0] ?? "")));
    }
    function letGo() {
      picked.current = null;
    }
    // An address that names a section, from a link someone was sent
    const named = decodeURIComponent(window.location.hash.slice(1));
    if (ids.includes(named)) {
      picked.current = named;
      document.getElementById(named)?.scrollIntoView();
    } else {
      window.scrollTo(0, 0);
    }
    look();
    const hands = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
    window.addEventListener("scroll", look, { passive: true });
    hands.forEach((hand) => window.addEventListener(hand, letGo, { passive: true }));
    return () => {
      window.removeEventListener("scroll", look);
      hands.forEach((hand) => window.removeEventListener(hand, letGo));
    };
  }, [legal]);

  function goTo(event: MouseEvent, id: string) {
    event.preventDefault();
    if (window.matchMedia(NARROW).matches) setListOpen(false);
    picked.current = id;
    setReading(id);
    window.history.replaceState(window.history.state, "", `#${id}`);
    // Once a folded list has closed, so the heading lands where it should
    requestAnimationFrame(() => {
      const heading = document.getElementById(id);
      heading?.scrollIntoView();
      heading?.focus({ preventScroll: true });
    });
  }

  return (
    <div className="legalPage">
      <header className="legalTop">
        <Link to="/" aria-label="eebra home">
          <Wordmark sizePx={22} tone="onTeal" />
        </Link>
      </header>
      <div className="legalBody">
        <nav className="legalList" aria-label="On this page">
          <details open={listOpen} onToggle={(event) => setListOpen(event.currentTarget.open)}>
            <summary>On this page</summary>
            {headings.map((heading) => (
              <a key={heading.id} href={`#${heading.id}`} aria-current={heading.id === reading ? "true" : undefined} onClick={(event) => goTo(event, heading.id)}>
                {heading.words}
              </a>
            ))}
          </details>
        </nav>
        <main>
          <h1>{legal.title}</h1>
          {legal.hasBlanks && <p className="legalDraft">This is a draft. Words in [brackets] are still to be filled in.</p>}
          <LegalWords blocks={legal.blocks} />
        </main>
      </div>
      {far && (
        <button
          type="button"
          className="legalUp"
          onClick={() => {
            picked.current = null;
            window.scrollTo(0, 0);
          }}
        >
          Back to top
        </button>
      )}
      <CopyrightLine />
    </div>
  );
}

export function PrivacyPage() {
  return <LegalPage key="privacy" source={PRIVACY_POLICY} />;
}

export function TermsPage() {
  return <LegalPage key="terms" source={TERMS} />;
}

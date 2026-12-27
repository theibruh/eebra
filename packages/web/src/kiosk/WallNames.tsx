import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { KioskMe } from "../api-client";

// Up to this many people get big tiles that fill the screen; past the second number the first letters show too
const ROOMY_CEILING = 8;
const LETTERS_PAST = 12;
const CLEAR_FIND_MS = 20_000;

type Person = KioskMe["staff"][number];

function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = words[0]?.[0] ?? "";
  const last = words.length > 1 ? (words[words.length - 1]?.[0] ?? "") : "";
  return (first + last).toUpperCase();
}

function letterOf(person: Person): string {
  return (person.displayName.trim()[0] ?? "").toUpperCase();
}

// Everyone with a PIN. It never says who is in or on a break: customers can see this screen, and that is
// nobody's business but the person's and their manager's.
// waiting: taps kept on this tablet that Eebra doesn't have yet. keeps: whether this tablet can keep one.
export function WallNames({ staff, offline, keeps, waiting, onPick }: { staff: Person[]; offline: boolean; keeps: boolean; waiting: number; onPick: (person: Person) => void }) {
  const waitingWords = waiting === 1 ? "1 tap is waiting to send" : `${waiting} taps are waiting to send`;
  const [search, setSearch] = useState("");
  const [letter, setLetter] = useState("");
  // A half typed search clears itself, so the next person sees every name
  useEffect(() => {
    if (!search && !letter) return;
    const timer = window.setTimeout(() => {
      setSearch("");
      setLetter("");
    }, CLEAR_FIND_MS);
    return () => window.clearTimeout(timer);
  }, [search, letter]);

  const showLetters = staff.length > LETTERS_PAST;
  const letters = useMemo(() => [...new Set(staff.map(letterOf))].sort((left, right) => left.localeCompare(right)), [staff]);
  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (term) return staff.filter((person) => person.displayName.toLowerCase().includes(term));
    return letter && showLetters ? staff.filter((person) => letterOf(person) === letter) : staff;
  }, [staff, search, letter, showLetters]);
  const roomy = staff.length <= ROOMY_CEILING;

  return (
    <>
      <div>
        <h1 className="wallTitle">Tap your name</h1>
        <p className="wallSub">Then type your PIN to start, take a break or finish</p>
      </div>
      {offline && (
        <p className="wallNotice wallNotice-amber" role="status">
          {keeps
            ? `No connection. You can still tap your name: this tablet keeps the time and sends it when it's back${waiting > 0 ? `. ${waitingWords}` : ""}`
            : "No connection, so nothing can be saved right now. This tablet keeps trying. If you can't wait, tell your manager your time"}
        </p>
      )}
      {!offline && waiting > 0 && (
        <p className="wallNotice" role="status">
          The connection is back. {waitingWords}
        </p>
      )}
      {staff.length > 0 && (
        <div className="wallFind">
          <input
            className="wallSearch"
            type="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            placeholder="Find your name"
            aria-label="Find your name"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setLetter("");
            }}
          />
          {showLetters && <div className="wallLetters" role="group" aria-label="Names starting with">
            {letters.map((each) => (
              <button
                key={each}
                type="button"
                className="wallLetter"
                aria-pressed={letter === each}
                onClick={() => {
                  setSearch("");
                  setLetter(letter === each ? "" : each);
                }}
              >
                {each}
              </button>
            ))}
          </div>}
        </div>
      )}
      {staff.length === 0 ? (
        <p className="wallNotice">Nobody has a PIN yet. A manager gives each person one on the Staff page, or they choose their own in their Settings. Then their name shows here</p>
      ) : shown.length === 0 ? (
        <p className="wallNotice">No name matches that. If yours is missing, you don't have a PIN yet. Ask your manager for one. If you sign in to Eebra, you can choose one under Settings</p>
      ) : (
        <ul className={roomy ? "wallNames wallNames-roomy" : "wallNames"} style={roomy ? ({ "--wall-rows": Math.ceil(staff.length / 2) } as CSSProperties) : undefined}>
          {shown.map((person) => (
            <li key={person.staffId}>
              <button type="button" className="wallName" onClick={() => onPick(person)}>
                <span className="wallFace" aria-hidden="true">
                  {initialsOf(person.displayName)}
                </span>
                <span>{person.displayName}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

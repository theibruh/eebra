import { useEffect, useMemo, useState } from "react";
import type { StoreTimeZone } from "@eebra/core/kiosk";
import { WALL_TABS, WALL_TAB_NAMES, inWallTab, sortForWall, wallLines, type WallTab } from "@eebra/core/wall-day";
import type { KioskMe } from "../api-client";
import { useEebraNow } from "./WallPanel";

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

// With no answer from Eebra for this long, what a tablet knows about people's days is too old to show
const DAYS_GOOD_FOR_MS = 60 * 60_000;
// Often enough for minutes, without drawing a long list every second
const REDRAW_MS = 10_000;
const NO_ONE: Record<WallTab, string> = {
  everyone: "",
  onShift: "Nobody is clocked in right now",
  late: "Nobody is late",
  meal: "Nobody is on a meal break",
  rest: "Nobody is on a rest break",
};

interface WallNamesProps {
  staff: Person[];
  zone: StoreTimeZone;
  offset: number;
  // When Eebra last said how everyone's day looks
  readAt: number;
  offline: boolean;
  // Whether this tablet can keep a tap, and the ones kept that Eebra doesn't have yet
  keeps: boolean;
  waiting: number;
  waitingStaff: ReadonlySet<string>;
  onPick: (person: Person) => void;
}

// Everyone with a PIN, with their shift, time left and breaks under the name (Ibrahim, 28 Dec 2026). Customers may see
// this screen, so it never says why someone isn't working: leave and a sick call only say there is no shift.
export function WallNames({ staff, zone, offset, readAt, offline, keeps, waiting, waitingStaff, onPick }: WallNamesProps) {
  const now = Math.floor(useEebraNow(offset) / REDRAW_MS) * REDRAW_MS;
  const [tab, setTab] = useState<WallTab>("everyone");
  const waitingWords = waiting === 1 ? "1 tap is waiting to send" : `${waiting} taps are waiting to send`;
  const [search, setSearch] = useState("");
  const [letter, setLetter] = useState("");
  // A half typed search clears itself, so the next person sees every name
  useEffect(() => {
    if (!search && !letter && tab === "everyone") return;
    const timer = window.setTimeout(() => {
      setSearch("");
      setLetter("");
      setTab("everyone");
    }, CLEAR_FIND_MS);
    return () => window.clearTimeout(timer);
  }, [search, letter, tab]);

  const showLetters = staff.length > LETTERS_PAST;
  const letters = useMemo(() => [...new Set(staff.map(letterOf))].sort((left, right) => left.localeCompare(right)), [staff]);
  const people = useMemo(() => {
    const known = now - readAt < DAYS_GOOD_FOR_MS;
    // A kept tap hasn't reached Eebra, so what Eebra said about that person is out of date
    const current = staff.map(({ day, ...person }) => ({ ...person, day: known && !waitingStaff.has(person.staffId) ? day : undefined }));
    return sortForWall(current, now).map((person) => ({ ...person, lines: person.day ? wallLines(person.day, zone, now) : [] }));
  }, [staff, waitingStaff, readAt, now, zone]);
  const showTabs = people.some((person) => person.day);
  const countIn = (each: WallTab) => people.filter((person) => inWallTab(each, person.day, now)).length;
  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    // A typed name is looked for among everyone, whichever tab is open
    if (term) return people.filter((person) => person.displayName.toLowerCase().includes(term));
    return people.filter((person) => (!showTabs || inWallTab(tab, person.day, now)) && (!letter || !showLetters || letterOf(person) === letter));
  }, [people, search, letter, showLetters, tab, showTabs, now]);
  const emptyTab = showTabs && tab !== "everyone" && !search.trim() && countIn(tab) === 0;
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
          {showTabs && (
            <div className="wallTabs" role="group" aria-label="Show">
              {WALL_TABS.map((each) => (
                <button
                  key={each}
                  type="button"
                  className="wallTab"
                  aria-pressed={tab === each && !search.trim()}
                  onClick={() => {
                    setSearch("");
                    setLetter("");
                    setTab(each);
                  }}
                >
                  {WALL_TAB_NAMES[each]} <span>{countIn(each)}</span>
                </button>
              ))}
            </div>
          )}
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
                  // Among everyone, as a typed name is
                  setTab("everyone");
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
      ) : emptyTab ? (
        <p className="wallNotice">{NO_ONE[tab]}</p>
      ) : shown.length === 0 ? (
        <p className="wallNotice">No name matches that. If yours is missing, you don't have a PIN yet. Ask your manager for one. If you sign in to Eebra, you can choose one under Settings</p>
      ) : (
        <ul className={roomy ? "wallNames wallNames-roomy" : "wallNames"}>
          {shown.map((person) => (
            <li key={person.staffId}>
              <button type="button" className="wallName" onClick={() => onPick({ staffId: person.staffId, displayName: person.displayName })}>
                <span className="wallFace" aria-hidden="true">
                  {initialsOf(person.displayName)}
                </span>
                <span className="wallNameWords">
                  <span className="wallNameName">{person.displayName}</span>
                  {person.lines.map((line, index) => (
                    <span key={index} className={`wallLine${line.small ? " wallLine-small" : ""} wallLine-${line.tone}`}>
                      {line.words}
                    </span>
                  ))}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

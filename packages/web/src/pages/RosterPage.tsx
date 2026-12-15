import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { formatClockTime, formatDuration, minuteOfDay } from "@eebra/core/shift-math";
import { addDays, isCalendarDate, isoWeekday, weekDates, weekStartFor } from "@eebra/core/roster-week";
import type { DayOpeningHours, OpeningHours, WeekdayKey } from "@eebra/core/types";
import { checkDayCover, type CoverGap, type DayCover } from "@eebra/core/cover-check";
import { fillCellKey, planStandingFill, type FillSkipReason, type SkippedShift } from "@eebra/core/standing-shifts";
import { AppFrame } from "../components/AppFrame";
import { OwnerContact } from "../components/OwnerContact";
import { StorePicker } from "../components/StorePicker";
import { useOwnerStores } from "../hooks/use-owner-stores";
import {
  assignRosterShift,
  clearRosterShift,
  fetchRosterWeek,
  fillRosterWeek,
  fetchShiftTemplates,
  fetchStaff,
  type RosterShiftView,
  type ShiftTemplateView,
  type StaffView,
} from "../api-client";
import "./stores-page.css";
import "./roster-page.css";

type LoadPhase = "loading" | "ready" | "failed";

// Each loaded result remembers what it was loaded for, so a slow reply never shows under the wrong store or week
interface TeamData {
  storeId: string;
  phase: LoadPhase;
  failure: string;
  staff: StaffView[];
  templates: ShiftTemplateView[];
}

interface WeekData {
  key: string;
  phase: LoadPhase;
  failure: string;
  shifts: RosterShiftView[];
  previousOvernight: RosterShiftView[];
}

const NO_TEAM: TeamData = { storeId: "", phase: "loading", failure: "", staff: [], templates: [] };
const NO_WEEK: WeekData = { key: "", phase: "loading", failure: "", shifts: [], previousOvernight: [] };

// The cell's copy of a shift no longer matches any template, so it needs its own option in the list
const SAVED_COPY = "saved";

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

// Today on this device's clock as YYYY-MM-DD
function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

const SKIP_WORDS: Record<FillSkipReason, string> = {
  filled: "already filled",
  closed: "on a closed day",
  past: "on a day already past",
  templateRemoved: "use a deleted shift",
};

// "Added 10 shifts. Skipped 2: 1 already filled, 1 on a closed day."
function describeFill(addedCount: number, skipped: SkippedShift[]): string {
  const added = addedCount === 1 ? "Added 1 shift." : `Added ${addedCount} shifts.`;
  if (skipped.length === 0) return added;
  const counts = new Map<FillSkipReason, number>();
  for (const item of skipped) counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  const parts = [...counts].map(([reason, count]) => `${count} ${SKIP_WORDS[reason]}`);
  return `${added} Skipped ${skipped.length}: ${parts.join(", ")}.`;
}

function formatDay(calendarDate: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-AU", { ...options, timeZone: "UTC" }).format(
    new Date(`${calendarDate}T00:00:00Z`),
  );
}

// Whole weeks from one week start to another, both YYYY-MM-DD
function weeksBetween(fromWeekStart: string, toWeekStart: string): number {
  const dayCount = (Date.parse(`${toWeekStart}T00:00:00Z`) - Date.parse(`${fromWeekStart}T00:00:00Z`)) / 86_400_000;
  return Math.round(dayCount / 7);
}

function cellKey(staffId: string, date: string): string {
  return `${staffId}|${date}`;
}

function formatTimes(shift: RosterShiftView): string {
  return `${formatClockTime(shift.startTime)} to ${formatClockTime(shift.endTime)}${
    shift.crossesMidnight ? " (next day)" : ""
  }`;
}

function sumMinutes(shifts: RosterShiftView[]): number {
  return shifts.reduce((total, shift) => total + shift.paidMinutes, 0);
}

function hoursForDay(hours: OpeningHours, calendarDate: string): DayOpeningHours | null {
  return hours[String(isoWeekday(calendarDate)) as WeekdayKey];
}

// Turns minutes from midnight into 2:00pm, with 1440 read as midnight
function minuteClock(minute: number): string {
  if (minute >= 24 * 60) return "midnight";
  const hourPart = String(Math.floor(minute / 60)).padStart(2, "0");
  const minutePart = String(minute % 60).padStart(2, "0");
  return formatClockTime(`${hourPart}:${minutePart}`);
}

function describeGap(gap: CoverGap, minStaff: number): string {
  const span = `${minuteClock(gap.startMinute)} to ${minuteClock(gap.endMinute)}`;
  return gap.level === "none" ? `Nobody on ${span}` : `Only ${gap.fewestOn} on ${span} (need ${minStaff})`;
}

// Keeps the header short. The week banner lists every gap in full.
const HEADER_GAP_LIMIT = 2;

function coverLine(cover: DayCover): string {
  if (cover.gaps.length === 0) return "Covered";
  const shown = cover.gaps.slice(0, HEADER_GAP_LIMIT).map((gap) => describeGap(gap, cover.minStaff));
  const hidden = cover.gaps.length - shown.length;
  return hidden > 0 ? `${shown.join(", ")} and ${hidden} more` : shown.join(", ");
}

const COVER_TONES: Record<DayCover["status"], string> = {
  closed: "",
  covered: "rosterCoverOk",
  short: "rosterCoverShort",
  uncovered: "rosterCoverBad",
};

const STRIP_TONES: Record<StripPiece["kind"], string> = {
  ok: "rosterStripOk",
  short: "rosterStripShort",
  none: "rosterStripNone",
};

interface StripPiece {
  kind: "ok" | "none" | "short";
  share: number;
}

// Splits the opening hours into covered and gap pieces, each sized as a share of the day
function stripPieces(cover: DayCover, day: DayOpeningHours): StripPiece[] {
  const openMinute = minuteOfDay(day.open);
  const closeMinute = minuteOfDay(day.close);
  const length = closeMinute - openMinute;
  const pieces: StripPiece[] = [];
  let cursor = openMinute;
  for (const gap of cover.gaps) {
    if (gap.startMinute > cursor) pieces.push({ kind: "ok", share: (gap.startMinute - cursor) / length });
    pieces.push({ kind: gap.level, share: (gap.endMinute - gap.startMinute) / length });
    cursor = gap.endMinute;
  }
  if (closeMinute > cursor) pieces.push({ kind: "ok", share: (closeMinute - cursor) / length });
  return pieces;
}

// Only a store with opening hours set can have closed days. Without hours every day is treated as open.
function isClosedDay(hours: OpeningHours | null | undefined, calendarDate: string): boolean {
  if (!hours) return false;
  return hours[String(isoWeekday(calendarDate)) as WeekdayKey] === null;
}

interface ShiftSelectProps {
  className: string;
  label: string;
  shift: RosterShiftView | undefined;
  templates: ShiftTemplateView[];
  busy: boolean;
  onPick: (templateId: string) => void;
}

function ShiftSelect({ className, label, shift, templates, busy, onPick }: ShiftSelectProps) {
  const current = shift && templates.find((option) => option.templateId === shift.templateId);
  const matchesTemplate =
    !!shift &&
    !!current &&
    current.name === shift.templateName &&
    current.startTime === shift.startTime &&
    current.endTime === shift.endTime &&
    current.unpaidBreakMinutes === shift.unpaidBreakMinutes;
  const value = !shift ? "" : matchesTemplate ? shift.templateId : SAVED_COPY;

  return (
    <select
      className={className}
      aria-label={label}
      value={value}
      disabled={busy}
      onChange={(event) => onPick(event.target.value)}
    >
      <option value="">Off</option>
      {shift && !matchesTemplate && <option value={SAVED_COPY}>{shift.templateName} (saved)</option>}
      {templates.map((option) => (
        <option key={option.templateId} value={option.templateId}>
          {option.name}
        </option>
      ))}
    </select>
  );
}

function HoursLine({ minutes, maxHours }: { minutes: number; maxHours: number | null }) {
  const over = maxHours !== null && minutes > maxHours * 60;
  return (
    <span className={`rosterHours${over ? " rosterHoursOver" : ""}`}>
      {formatDuration(minutes)}
      {maxHours !== null && ` of ${maxHours}h`}
      {over && " ⚑ over limit"}
    </span>
  );
}

export function RosterPage() {
  const { phase, failure, profile, isOwner, canManage, stores, selectedStoreId, pickStore, retry } =
    useOwnerStores();
  const chosenStore = stores.find((option) => option.storeId === selectedStoreId);

  const [weekOffset, setWeekOffset] = useState(0);
  const [chosenDay, setChosenDay] = useState<number | null>(null);
  // Links such as /roster?store=ID&day=2026-12-17 (or &week=) open on that store, week and day
  const [searchParams, setSearchParams] = useSearchParams();
  const [team, setTeam] = useState<TeamData>(NO_TEAM);
  const [week, setWeek] = useState<WeekData>(NO_WEEK);
  const [teamAttempt, setTeamAttempt] = useState(0);
  const [weekAttempt, setWeekAttempt] = useState(0);
  const [busyCells, setBusyCells] = useState<string[]>([]);
  const [saveProblem, setSaveProblem] = useState("");
  const [filling, setFilling] = useState(false);
  // Remembers the week it was for, so the line disappears when the week changes
  const [fillResult, setFillResult] = useState<{ key: string; text: string } | null>(null);

  const today = localToday();
  const weekStartDay = chosenStore?.weekStartDay ?? 1;
  const thisWeekStart = weekStartFor(today, weekStartDay);
  const weekStart = addDays(thisWeekStart, weekOffset * 7);
  const days = weekDates(weekStart);
  const weekKey = `${selectedStoreId}|${weekStart}`;
  // The phone view opens on today in the current week, otherwise on the first day
  const dayIndex = chosenDay ?? Math.max(0, days.indexOf(today));
  const day = days[dayIndex] ?? weekStart;

  // Applies a link's store, week and day once the stores have loaded, then clears them from the address,
  // so the week arrows and store picker work as normal afterwards
  useEffect(() => {
    if (phase !== "ready") return;
    const linkStoreId = searchParams.get("store");
    if (!linkStoreId) return;
    const linkDay = searchParams.get("day");
    const linkDate = linkDay ?? searchParams.get("week");
    const linkStore = stores.find((option) => option.storeId === linkStoreId);
    if (linkStore && linkDate && isCalendarDate(linkDate)) {
      const linkWeekStart = weekStartFor(linkDate, linkStore.weekStartDay);
      pickStore(linkStore.storeId);
      setWeekOffset(weeksBetween(weekStartFor(localToday(), linkStore.weekStartDay), linkWeekStart));
      setChosenDay(linkDay ? weekDates(linkWeekStart).indexOf(linkDay) : null);
    }
    setSearchParams({}, { replace: true });
  }, [phase, stores, searchParams, pickStore, setSearchParams]);

  // Lets a save that finishes late know whether its week is still on screen
  const shownWeekKey = useRef(weekKey);
  shownWeekKey.current = weekKey;

  useEffect(() => {
    if (!selectedStoreId) return;
    let abandoned = false;
    setTeam({ ...NO_TEAM, storeId: selectedStoreId });

    Promise.all([fetchStaff(selectedStoreId), fetchShiftTemplates(selectedStoreId)])
      .then(([staff, templates]) => {
        if (abandoned) return;
        setTeam({
          storeId: selectedStoreId,
          phase: "ready",
          failure: "",
          staff: [...staff].sort((left, right) => left.fullName.localeCompare(right.fullName)),
          templates: [...templates].sort((left, right) => left.startTime.localeCompare(right.startTime)),
        });
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setTeam({ ...NO_TEAM, storeId: selectedStoreId, phase: "failed", failure: describeFailure(caught) });
      });

    return () => {
      abandoned = true;
    };
  }, [selectedStoreId, teamAttempt]);

  useEffect(() => {
    if (!selectedStoreId) return;
    let abandoned = false;
    const key = `${selectedStoreId}|${weekStart}`;
    setWeek({ ...NO_WEEK, key });
    setSaveProblem("");

    fetchRosterWeek(selectedStoreId, weekStart)
      .then((fetched) => {
        if (abandoned) return;
        setWeek({
          key,
          phase: "ready",
          failure: "",
          shifts: fetched.shifts,
          previousOvernight: fetched.previousOvernight,
        });
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setWeek({ ...NO_WEEK, key, phase: "failed", failure: describeFailure(caught) });
      });

    return () => {
      abandoned = true;
    };
  }, [selectedStoreId, weekStart, weekAttempt]);

  const teamPhase: LoadPhase = team.storeId === selectedStoreId ? team.phase : "loading";
  const weekPhase: LoadPhase = week.key === weekKey ? week.phase : "loading";
  const ready = teamPhase === "ready" && weekPhase === "ready";

  // Shifts left behind by removed staff are not shown or counted, only mentioned
  const staffIds = new Set(team.staff.map((member) => member.staffId));
  const shifts = ready ? week.shifts.filter((shift) => staffIds.has(shift.staffId)) : [];
  const orphanCount = ready ? week.shifts.length - shifts.length : 0;
  const shiftByCell = new Map(shifts.map((shift) => [cellKey(shift.staffId, shift.date), shift]));
  // Cover also counts last week's final night. Hours and the grid use this week's shifts only.
  const overnightBefore = ready ? week.previousOvernight.filter((shift) => staffIds.has(shift.staffId)) : [];
  const coverShifts = [...overnightBefore, ...shifts];

  async function pickShift(staffId: string, date: string, templateId: string) {
    if (templateId === SAVED_COPY) return;
    const key = cellKey(staffId, date);
    const savingFor = weekKey;
    const busyId = `${savingFor}|${key}`;
    setBusyCells((current) => [...current, busyId]);
    setSaveProblem("");

    try {
      const saved = templateId
        ? await assignRosterShift(selectedStoreId, weekStart, date, staffId, templateId)
        : (await clearRosterShift(selectedStoreId, weekStart, date, staffId), undefined);
      setWeek((current) => {
        if (current.key !== savingFor) return current;
        const others = current.shifts.filter((shift) => cellKey(shift.staffId, shift.date) !== key);
        return { ...current, shifts: saved ? [...others, saved] : others };
      });
    } catch (caught) {
      if (shownWeekKey.current === savingFor) setSaveProblem(describeFailure(caught));
    } finally {
      setBusyCells((current) => current.filter((id) => id !== busyId));
    }
  }

  function renderSelect(member: StaffView, date: string, className: string) {
    const key = cellKey(member.staffId, date);
    return (
      <ShiftSelect
        className={className}
        label={`${member.fullName}, ${formatDay(date, { weekday: "long", day: "numeric", month: "long" })}`}
        shift={shiftByCell.get(key)}
        templates={team.templates}
        busy={busyCells.includes(`${weekKey}|${key}`)}
        onPick={(templateId) => void pickShift(member.staffId, date, templateId)}
      />
    );
  }

  // A tinted block for a shift, or a dashed Add box. The select sits over the whole block, so a click opens it.
  function renderBlock(member: StaffView, date: string) {
    const key = cellKey(member.staffId, date);
    const shift = shiftByCell.get(key);
    const busy = busyCells.includes(`${weekKey}|${key}`);
    const tone = shift ? (shift.period === "AM" ? "rosterBlockAm" : "rosterBlockPm") : "rosterBlockAdd";
    return (
      <div className={`rosterBlock ${tone}${busy ? " rosterBlockBusy" : ""}`}>
        {shift ? (
          <>
            <span className="rosterBlockName">{shift.templateName}</span>
            <span className="rosterBlockTimes">{formatTimes(shift)}</span>
          </>
        ) : (
          <span aria-hidden="true">+ Add</span>
        )}
        {renderSelect(member, date, "storePickerSelect rosterBlockSelect")}
      </div>
    );
  }

  // What "Fill from standing shifts" would add, worked out with the same rules the server uses
  const fillPlan = ready
    ? planStandingFill({
        days,
        today,
        openingHours: chosenStore?.openingHours ?? null,
        staff: team.staff.map((member) => ({ staffId: member.staffId, standingShifts: member.standingShifts })),
        templateIds: new Set(team.templates.map((template) => template.templateId)),
        filledCells: new Set(week.shifts.map((shift) => fillCellKey(shift.date, shift.staffId))),
      })
    : { add: [], skipped: [] };
  const fillPeople = new Set(fillPlan.add.map((planned) => planned.staffId)).size;

  async function fillFromStanding() {
    const fillingFor = weekKey;
    setFilling(true);
    setSaveProblem("");
    try {
      const result = await fillRosterWeek(selectedStoreId, weekStart, today);
      setWeek((current) => {
        if (current.key !== fillingFor) return current;
        const addedCells = new Set(result.added.map((shift) => cellKey(shift.staffId, shift.date)));
        const kept = current.shifts.filter((shift) => !addedCells.has(cellKey(shift.staffId, shift.date)));
        return { ...current, shifts: [...kept, ...result.added] };
      });
      if (shownWeekKey.current === fillingFor) {
        setFillResult({ key: fillingFor, text: describeFill(result.added.length, result.skipped) });
      }
    } catch (caught) {
      if (shownWeekKey.current === fillingFor) setSaveProblem(describeFailure(caught));
    } finally {
      setFilling(false);
    }
  }

  function chooseStore(nextStoreId: string) {
    setSaveProblem("");
    pickStore(nextStoreId);
  }

  function moveWeek(step: number) {
    setChosenDay(null);
    setWeekOffset((current) => current + step);
  }


  // The header line stays quiet while loading, so the page only says "Loading" once, in the body
  let subtitle = "";
  if (phase === "ready" && !canManage) {
    subtitle = "Weekly roster";
  } else if (phase === "ready" && stores.length === 0) {
    subtitle = "No stores yet";
  } else if (phase === "ready" && chosenStore && ready) {
    subtitle = `${formatDuration(sumMinutes(shifts))} rostered at ${chosenStore.name}`;
  }

  const hasTeam = team.staff.length > 0 && team.templates.length > 0;
  const openingHours = chosenStore?.openingHours;

  // Cover per day, or nothing when the store has no opening hours yet.
  const coverByDate = new Map<string, { cover: DayCover; hours: DayOpeningHours | null }>();
  if (openingHours && ready) {
    for (const date of days) {
      const hours = hoursForDay(openingHours, date);
      const previousDate = addDays(date, -1);
      const cover = checkDayCover(
        hours,
        shifts.filter((shift) => shift.date === date),
        coverShifts.filter((shift) => shift.date === previousDate),
      );
      coverByDate.set(date, { cover, hours });
    }
  }
  const problemDays = days.filter((date) => {
    const status = coverByDate.get(date)?.cover.status;
    return status === "uncovered" || status === "short";
  });
  const anyNobodyOn = problemDays.some((date) => coverByDate.get(date)?.cover.status === "uncovered");

  // Phone only: the chosen day's opening hours as a timeline, a bar per person on and a band per gap.
  // It repeats what the list and status line say, so screen readers skip it.
  function renderDayTimeline(date: string) {
    const entry = coverByDate.get(date);
    if (!entry) return null;
    if (!entry.hours || entry.cover.status === "closed") {
      return <p className="rosterCoverLine">The store is closed this day</p>;
    }
    const openMinute = minuteOfDay(entry.hours.open);
    const closeMinute = minuteOfDay(entry.hours.close);
    const length = closeMinute - openMinute;
    const place = (from: number, to: number) => {
      const start = Math.max(from, openMinute);
      const end = Math.min(to, closeMinute);
      return end > start
        ? { left: `${((start - openMinute) / length) * 100}%`, width: `${((end - start) / length) * 100}%` }
        : null;
    };
    const nameOf = new Map(team.staff.map((member) => [member.staffId, member.fullName]));
    const previousDate = addDays(date, -1);
    const lanes = [
      ...shifts
        .filter((shift) => shift.date === date)
        .map((shift) => {
          const from = minuteOfDay(shift.startTime);
          const to = minuteOfDay(shift.endTime) + (shift.crossesMidnight ? 24 * 60 : 0);
          return { shift, from, to };
        }),
      // Overnight shifts from the day before cover the early hours
      ...coverShifts
        .filter((shift) => shift.date === previousDate && shift.crossesMidnight)
        .map((shift) => ({ shift, from: 0, to: minuteOfDay(shift.endTime) })),
    ]
      .map((lane) => ({ ...lane, spot: place(lane.from, lane.to) }))
      .filter((lane) => lane.spot !== null)
      .sort((left, right) => left.from - right.from);

    return (
      <>
        <div className="rosterTimeline" aria-hidden="true">
          <div className="rosterTimelineAxis">
            <span>{minuteClock(openMinute)}</span>
            <span>{minuteClock(closeMinute)}</span>
          </div>
          {lanes.map((lane) => (
            <div key={`${lane.shift.date}|${lane.shift.staffId}`}>
              <span className="rosterLaneLabel">{nameOf.get(lane.shift.staffId)}</span>
              <div className="rosterLane">
                <span
                  className={`rosterLaneBar ${lane.shift.period === "AM" ? "rosterLaneAm" : "rosterLanePm"}`}
                  style={lane.spot ?? undefined}
                >
                  {lane.shift.templateName}
                </span>
              </div>
            </div>
          ))}
          {entry.cover.gaps.map((gap) => (
            <div key={gap.startMinute}>
              <span className={`rosterLaneLabel ${gap.level === "none" ? "rosterCoverBad" : "rosterCoverShort"}`}>
                {gap.level === "none" ? "Nobody on" : `Only ${gap.fewestOn} on, need ${entry.cover.minStaff}`}
              </span>
              <div className="rosterLane">
                <span
                  className={`rosterLaneGap ${gap.level === "none" ? "rosterLaneGapNone" : "rosterLaneGapShort"}`}
                  style={place(gap.startMinute, gap.endMinute) ?? undefined}
                >
                  {minuteClock(gap.startMinute)} to {minuteClock(gap.endMinute)}
                </span>
              </div>
            </div>
          ))}
        </div>
        <p className={`rosterCoverLine ${COVER_TONES[entry.cover.status]}`}>{coverLine(entry.cover)}</p>
      </>
    );
  }

  // The strip and line under a day header. Closed days and stores without hours show nothing here.
  function renderDayCover(date: string) {
    const entry = coverByDate.get(date);
    if (!entry || !entry.hours || entry.cover.status === "closed") return null;
    const tone = COVER_TONES[entry.cover.status];
    return (
      <>
        <span className="rosterStrip" aria-hidden="true">
          {stripPieces(entry.cover, entry.hours).map((piece, index) => (
            <span key={index} className={STRIP_TONES[piece.kind]} style={{ width: `${piece.share * 100}%` }} />
          ))}
        </span>
        <span className={`rosterCoverLine ${tone}`}>{coverLine(entry.cover)}</span>
      </>
    );
  }

  return (
    <AppFrame activeLabel="Roster" title="Roster" subtitle={subtitle} profile={profile}>
      {phase === "loading" && <p>Loading your roster</p>}

      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load the roster</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}

      {phase === "ready" && !canManage && (
        <section className="readCard">
          <h2 className="cardTitle">Not available</h2>
          <p>Only owners and managers can build rosters.</p>
        </section>
      )}

      {phase === "ready" && canManage && !isOwner && stores.length === 0 && (
        <section className="readCard">
          <h2 className="cardTitle">No stores yet</h2>
          <p>
            The owner hasn't given you any stores to manage.{" "}
            <OwnerContact ownerEmail={profile?.ownerEmail} task="to add you to a store" />.
          </p>
        </section>
      )}

      {phase === "ready" && isOwner && stores.length === 0 && (
        <section className="readCard">
          <h2 className="cardTitle">Add a store first</h2>
          <p>A roster belongs to a store, so create your first store before building one.</p>
          <p>
            <Link className="primaryButton" to="/stores">
              Go to stores
            </Link>
          </p>
        </section>
      )}

      {phase === "ready" && canManage && stores.length > 0 && (
        <>
          <StorePicker fieldId="rosterStoreSelect" stores={stores} value={selectedStoreId} onChange={chooseStore} />

          <div className="rosterWeekBar">
            <button type="button" className="secondaryButton" aria-label="Previous week" onClick={() => moveWeek(-1)}>
              ‹
            </button>
            <p className="rosterWeekLabel" aria-live="polite">
              {formatDay(weekStart, { day: "numeric", month: "short" })} to{" "}
              {formatDay(addDays(weekStart, 6), { day: "numeric", month: "short", year: "numeric" })}
            </p>
            <button type="button" className="secondaryButton" aria-label="Next week" onClick={() => moveWeek(1)}>
              ›
            </button>
            {weekOffset !== 0 && (
              <button type="button" className="secondaryButton" onClick={() => moveWeek(-weekOffset)}>
                This week
              </button>
            )}
          </div>

          {teamPhase !== "failed" && weekPhase !== "failed" && !ready && <p>Loading your roster</p>}

          {(teamPhase === "failed" || weekPhase === "failed") && (
            <section className="readCard problemCard" role="alert">
              <h2 className="cardTitle">Could not load this roster</h2>
              <p>{teamPhase === "failed" ? team.failure : week.failure}</p>
              <button
                type="button"
                className="secondaryButton"
                onClick={() => {
                  if (teamPhase === "failed") setTeamAttempt((n) => n + 1);
                  if (weekPhase === "failed") setWeekAttempt((n) => n + 1);
                }}
              >
                Try again
              </button>
            </section>
          )}

          {ready && team.staff.length === 0 && (
            <section className="readCard">
              <h2 className="cardTitle">Add staff first</h2>
              <p>This store has no staff to roster yet.</p>
              <p>
                <Link className="primaryButton" to="/staff">
                  Go to staff
                </Link>
              </p>
            </section>
          )}

          {ready && team.staff.length > 0 && team.templates.length === 0 && (
            <section className="readCard">
              <h2 className="cardTitle">Add shifts first</h2>
              <p>Add the shift patterns this store uses, then pick them here.</p>
              <p>
                <Link className="primaryButton" to="/shifts">
                  Go to shifts
                </Link>
              </p>
            </section>
          )}

          {saveProblem && (
            <p className="bannerProblem" role="alert">
              {saveProblem}
            </p>
          )}

          {orphanCount > 0 && (
            <p className="bannerNotice">
              {orphanCount === 1 ? "1 shift belongs" : `${orphanCount} shifts belong`} to staff who have been removed,
              and {orphanCount === 1 ? "is" : "are"} not shown.
            </p>
          )}

          {ready && hasTeam && fillPlan.add.length > 0 && (
            <div className="rosterFillBanner">
              <p>
                Standing shifts can fill{" "}
                <strong>
                  {fillPlan.add.length === 1 ? "1 empty cell" : `${fillPlan.add.length} empty cells`}
                </strong>{" "}
                this week for {fillPeople === 1 ? "1 person" : `${fillPeople} people`}.
              </p>
              <button type="button" className="primaryButton" disabled={filling} onClick={() => void fillFromStanding()}>
                {filling ? "Filling" : "Fill from standing shifts"}
              </button>
            </div>
          )}

          {fillResult && fillResult.key === weekKey && (
            <p className="bannerNotice rosterFillDone" role="status">
              {fillResult.text}
            </p>
          )}

          {ready && hasTeam && !openingHours && (
            <p className="bannerNotice">
              {chosenStore?.name ?? "This store"} has no opening hours yet, so gaps in cover can't be checked.{" "}
              {isOwner ? (
                <Link to="/stores">Set opening hours</Link>
              ) : (
                <>
                  <OwnerContact ownerEmail={profile?.ownerEmail} task="to set opening hours" />.
                </>
              )}
            </p>
          )}

          {ready && hasTeam && openingHours && problemDays.length === 0 && (
            <p className="rosterCoverAllGood">Every open hour this week has enough staff</p>
          )}

          {ready && hasTeam && openingHours && problemDays.length > 0 && (
            <div className={`rosterCoverBanner${anyNobodyOn ? " rosterCoverBannerBad" : ""}`} role="status">
              <p className="rosterCoverTitle">
                {problemDays.length === 1 ? "1 day needs" : `${problemDays.length} days need`} more cover
              </p>
              <ul className="rosterCoverList">
                {problemDays.map((date) => {
                  const cover = coverByDate.get(date)?.cover;
                  if (!cover) return null;
                  return (
                    <li key={date}>
                      <span className="rosterCoverDay">{formatDay(date, { weekday: "short", day: "numeric" })}</span>{" "}
                      {cover.gaps.map((gap) => describeGap(gap, cover.minStaff)).join(", ")}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {ready && hasTeam && (
            <>
              <div className="rosterWide rosterGridScroller">
                <table className="rosterTable">
                  <thead>
                    <tr>
                      <th scope="col">Staff</th>
                      {days.map((date) => (
                        <th key={date} scope="col" className={date === today ? "rosterToday" : undefined}>
                          <span className="rosterHeadDay">{formatDay(date, { weekday: "short" })}</span>
                          <span className="rosterHeadDate">{formatDay(date, { day: "numeric", month: "short" })}</span>
                          {date === today && <span className="visuallyHidden">, today</span>}
                          {isClosedDay(openingHours, date) && <span className="rosterHeadNote">Closed</span>}
                          {renderDayCover(date)}
                        </th>
                      ))}
                      <th scope="col">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {team.staff.map((member) => (
                      <tr key={member.staffId}>
                        <th scope="row">{member.fullName}</th>
                        {days.map((date) => {
                          const closed = isClosedDay(openingHours, date);
                          const shift = shiftByCell.get(cellKey(member.staffId, date));
                          // A shift saved before the day was marked closed still shows, so it can be cleared
                          return (
                            <td key={date} className={closed ? "rosterCellClosed" : undefined}>
                              {closed && !shift ? (
                                <span className="rosterClosedText">Closed</span>
                              ) : (
                                renderBlock(member, date)
                              )}
                            </td>
                          );
                        })}
                        <td>
                          <HoursLine
                            minutes={sumMinutes(shifts.filter((shift) => shift.staffId === member.staffId))}
                            maxHours={member.maxWeeklyHours}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">Day hours</th>
                      {days.map((date) => (
                        <td key={date}>{formatDuration(sumMinutes(shifts.filter((shift) => shift.date === date)))}</td>
                      ))}
                      <td>{formatDuration(sumMinutes(shifts))}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              <div className="rosterNarrow">
                <div className="rosterDayTabs" role="group" aria-label="Day">
                  {days.map((date, index) => (
                    <button
                      key={date}
                      type="button"
                      className="rosterDayTab"
                      aria-pressed={index === dayIndex}
                      onClick={() => setChosenDay(index)}
                    >
                      <span>{formatDay(date, { weekday: "short" })}</span>
                      <span>{formatDay(date, { day: "numeric" })}</span>
                    </button>
                  ))}
                </div>
                <div className="rosterDayHead">
                  <h2>{formatDay(day, { weekday: "long", day: "numeric", month: "short" })}</h2>
                  <span>{formatDuration(sumMinutes(shifts.filter((shift) => shift.date === day)))}</span>
                </div>
                {renderDayTimeline(day)}
                <ul className="rosterDayList">
                  {team.staff.map((member) => {
                    const shift = shiftByCell.get(cellKey(member.staffId, day));
                    return (
                      <li key={member.staffId}>
                        <div className="rosterPerson">
                          <span className="rosterPersonName">{member.fullName}</span>
                          <HoursLine
                            minutes={sumMinutes(shifts.filter((row) => row.staffId === member.staffId))}
                            maxHours={member.maxWeeklyHours}
                          />
                        </div>
                        <div className="rosterPick">
                          {renderSelect(
                            member,
                            day,
                            `textField storePickerSelect rosterSelect${
                              shift ? (shift.period === "AM" ? " rosterSelectAm" : " rosterSelectPm") : ""
                            }`,
                          )}
                          <span className="rosterTimes">{shift ? formatTimes(shift) : ""}</span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </>
          )}
        </>
      )}
    </AppFrame>
  );
}

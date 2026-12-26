import { OWNER_DECIDES_WORDS } from "@eebra/core/manager-access";
import { ownerDecidesFor } from "../own-items";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { stampLabel } from "../dates";
import { CallLink } from "../components/CallLink";
import { formatClockTime, formatDuration, minuteOfDay } from "@eebra/core/shift-math";
import { addDays, isCalendarDate, isoWeekday, weekDates, weekStartFor } from "@eebra/core/roster-week";
import type { DayOpeningHours, OpeningHours, WeekdayKey } from "@eebra/core/types";
import { checkDayCover, type DayCover } from "@eebra/core/cover-check";
import { dayListWords, describeGap, groupSameGaps, minuteClock } from "@eebra/core/cover-words";
import { fillSkipCounts, planLastWeekCopy, planStandingFill, type FillSource, type SkippedShift } from "@eebra/core/standing-shifts";
import { changesNeedingNotice, publishedChanges } from "@eebra/core/roster-lifecycle";
import { RosterFill, type FillPlan } from "../components/RosterFill";
import { RosterPrint } from "../components/RosterPrint";
import { formatDay } from "../dates";
import { dayOffPatternThatCounts, isDayOffOn } from "@eebra/core/staff-wage-settings";
import {
  costRosterWeek,
  shiftKey,
  shiftTickOffers,
  type PersonCost,
  type RosterCost,
  type ShiftCost,
  type ShiftTickOffers,
} from "@eebra/core/roster-cost";
import { checkRosterRules, type RosterWarning } from "@eebra/core/roster-rules";
import { availabilityConflicts, shiftInsideAvailability, type AvailabilityPattern } from "@eebra/core/staff-availability";
import { timeOffCellWords, timeOffConflicts, timeOffOn, type TimeOffItem } from "@eebra/core/staff-requests";
import { changeNoticeRule } from "@eebra/core/roster-lifecycle";
import {
  ABSENCE_NOTE_CEILING,
  ABSENCE_REASONS,
  ABSENCE_REASON_LABELS,
  defaultPaidLeave,
  isWorkedShift,
  type AbsenceReason,
} from "@eebra/core/shift-absence";
import type { AbsenceCost } from "@eebra/core/roster-cost";
import { breakLines, breaksLeavingNobody, sameBreaks } from "@eebra/core/shift-breaks";
import { AppFrame } from "../components/AppFrame";
import { NoStoresYet } from "../components/NoStoresYet";
import { OwnerContact } from "../components/OwnerContact";
import { RosterStatusBar } from "../components/RosterStatusBar";
import { RosterShiftBox } from "../components/RosterShiftBox";
import { RosterSuggest } from "../components/RosterSuggest";
import type { OptimiserChange, OptimiserInput } from "@eebra/core/optimiser";
import { FirstTimeTip } from "../components/FirstTimeTip";
import { usePageTip } from "../hooks/use-first-tip";
import { usePhoneLayout } from "../hooks/use-phone-layout";
import { EMPLOYMENT_TYPE_LABELS } from "../employment-labels";
import { StorePicker } from "../components/StorePicker";
import { useOwnerStores } from "../hooks/use-owner-stores";
import {
  ApiRejection,
  assignRosterShift,
  addOneOffShift,
  assignCoverShift,
  changeShiftDetails,
  assignRosterShiftIfUnchanged,
  clearRosterShift,
  clearRosterShiftIfUnchanged,
  tickRosterShift,
  fetchRosterWeek,
  fillRosterWeek,
  fetchShiftTemplates,
  fetchStaff,
  type NearbyShiftView,
  type RosterShiftView,
  type RosterWeekStatusView,
  type RosterWeekView,
  type ShiftTemplateView,
  type ShiftDetailsChange,
  type ShiftTickChange,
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
  // Shifts from three weeks before to the week after, for the wage estimate only
  nearbyShifts: NearbyShiftView[];
  // Approved and waiting time off that touches the week
  timeOff: TimeOffItem[];
  // Approved availability patterns in force this week
  availability: AvailabilityPattern[];
  // Draft, published or locked, with the published copy
  lifecycle: RosterWeekStatusView;
}

const NO_LIFECYCLE: RosterWeekStatusView = { status: null, updatedAt: null, published: null, lockedAt: null, lockedByEmail: null };

function lifecycleOf(fetched: RosterWeekStatusView): RosterWeekStatusView {
  return {
    status: fetched.status,
    updatedAt: fetched.updatedAt,
    published: fetched.published,
    lockedAt: fetched.lockedAt,
    lockedByEmail: fetched.lockedByEmail,
  };
}

// The parts of a loaded week the page keeps
function weekPartsOf(fetched: RosterWeekView) {
  return {
    shifts: fetched.shifts,
    previousOvernight: fetched.previousOvernight,
    nearbyShifts: fetched.nearbyShifts,
    timeOff: fetched.timeOff ?? [],
    availability: fetched.availability ?? [],
    lifecycle: lifecycleOf(fetched),
  };
}

const NO_TEAM: TeamData = { storeId: "", phase: "loading", failure: "", staff: [], templates: [] };
const NO_WEEK: WeekData = {
  key: "",
  phase: "loading",
  failure: "",
  shifts: [],
  previousOvernight: [],
  nearbyShifts: [],
  timeOff: [],
  availability: [],
  lifecycle: NO_LIFECYCLE,
};

// The cell's copy of a shift no longer matches any template, so it needs its own option in the list
const SAVED_COPY = "saved";
// Picker options for sick calls. Template ids are ULIDs, so these can never clash with one.
const ABSENCE_NEW = "absence:new";
const ABSENCE_SHOWN = "absence:shown";
const ABSENCE_DETAILS = "absence:details";
const ABSENCE_UNDO = "absence:undo";
// Opens the box for a shift's own times, breaks and note: for an empty box, or for the shift already there
const OTHER_TIMES = "times:new";
const CHANGE_SHIFT = "times:change";

// What an absent shift costs, in a few words for the block and the box
function absenceCostText(cost: AbsenceCost): string {
  if (cost.publicHoliday) return `Public holiday pay ${formatCents(cost.leaveCents)}`;
  if (cost.paid) return `Paid leave ${formatCents(cost.leaveCents)}`;
  return cost.unpaidBecause === "casual" ? "Casual, unpaid" : "Unpaid";
}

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

// "Added 10 shifts. Skipped 2: 1 already filled, 1 on approved time off."
function describeFill(addedCount: number, skipped: SkippedShift[]): string {
  const added = addedCount === 1 ? "Added 1 shift." : `Added ${addedCount} shifts.`;
  if (skipped.length === 0) return added;
  return `${added} Skipped ${skipped.length}: ${fillSkipCounts(skipped)}.`;
}

// Whole weeks from one week start to another, both YYYY-MM-DD
function weeksBetween(fromWeekStart: string, toWeekStart: string): number {
  const dayCount = (Date.parse(`${toWeekStart}T00:00:00Z`) - Date.parse(`${fromWeekStart}T00:00:00Z`)) / 86_400_000;
  return Math.round(dayCount / 7);
}

// Everything about the week's shifts that a suggestion depends on, so a suggestion made on an older roster
// is never applied
function shiftsSignatureOf(list: readonly RosterShiftView[]): string {
  return list
    .map((shift) =>
      [shift.date, shift.staffId, shift.templateId, shift.startTime, shift.endTime, shift.absence ? "away" : "", shift.coversStaffId ?? "", shift.updatedAt].join("|"),
    )
    .sort()
    .join(";");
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

const MONEY = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });

// Money is kept in whole cents and shown with two decimals, like $1,128.70
function formatCents(cents: number): string {
  return MONEY.format(cents / 100);
}

// Engine hours such as 1.5 shown the same way as rostered hours, like 1h 30m
function formatEngineHours(hours: number): string {
  return formatDuration(Math.round(hours * 60));
}

// "classification level", or "employment type and classification level"
function joinWithAnd(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

// Why a person with shifts this week has no cost, in a short line
function notCostedReason(name: string, entry: PersonCost): string {
  if (entry.status === "missing") return `${name} has no ${joinWithAnd(entry.missing)}`;
  if (entry.status === "failed") return `${name}: ${entry.message}`;
  if (entry.status === "notCosted") return `${name}: ${entry.reason}`;
  return name;
}

const NOTHING_TO_FILL: FillPlan = { add: [], skipped: [] };

// What the row of pills above the grid can open
type WeekPanel = "cover" | "rules" | "costs" | "ticks" | "fill";

// A roster rule warning with the person's name, for the lists above the grid and under the phone day list
type RosterRuleLine = RosterWarning & { fullName: string };

// What a rule list shows as one line: a warning, or the same break warning on several shifts
interface RuleGroup {
  first: RosterRuleLine;
  who: string;
}

// A missing rest break or a break with nobody working is often the same on every shift, so people with the same one on
// the same days share a line. Everything else keeps its own.
function groupRules(warnings: readonly RosterRuleLine[], withDates: boolean): RuleGroup[] {
  const collect = (lists: readonly RosterRuleLine[][], keyOf: (lines: RosterRuleLine[], index: number) => string) => {
    const groups = new Map<string, RosterRuleLine[]>();
    lists.forEach((lines, index) => {
      const key = keyOf(lines, index);
      groups.set(key, [...(groups.get(key) ?? []), ...lines]);
    });
    return [...groups.values()];
  };
  const shared = (line: RosterRuleLine) => line.kind === "restBreak" || line.kind === "breakCover";
  const datesOf = (lines: readonly RosterRuleLine[]) => [...new Set(lines.flatMap((line) => (line.date === null ? [] : [line.date])))].sort();
  const perPerson = collect(warnings.map((warning) => [warning]), ([line], index) => (shared(line!) ? `${line!.kind}|${line!.text}|${line!.staffId}` : String(index)));
  return collect(perPerson, (lines, index) => (shared(lines[0]!) ? `${lines[0]!.kind}|${lines[0]!.text}|${datesOf(lines).join()}` : String(index))).map((lines) => {
    const first = lines[0]!;
    const names = [...new Map(lines.map((line) => [line.staffId, line.fullName])).values()];
    const people = names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} others`;
    const dates = datesOf(lines);
    const day = dates.length > 0 ? dayListWords(dates) : "this week";
    return { first, who: withDates || first.date === null ? `${people}, ${day}` : people };
  });
}

// Shown under the grid on a wide screen, so the people beyond the first few stay one tap away
const NOT_COSTED_SHOWN = 3;

interface AbsenceBoxState {
  key: string;
  cell: string;
  editing: boolean;
  // Undo was asked for while someone covers the shift, so the box asks whether to remove their shift too
  confirmUndo: boolean;
  reason: AbsenceReason;
  note: string;
  paidLeave: boolean;
}

interface ShiftSelectProps {
  className: string;
  label: string;
  // Shown on hover on a wide screen
  title?: string;
  shift: RosterShiftView | undefined;
  templates: ShiftTemplateView[];
  busy: boolean;
  onPick: (templateId: string) => void;
}

function ShiftSelect({ className, label, title, shift, templates, busy, onPick }: ShiftSelectProps) {
  const current = shift && templates.find((option) => option.templateId === shift.templateId);
  const matchesTemplate =
    !!shift &&
    !!current &&
    current.name === shift.templateName &&
    current.startTime === shift.startTime &&
    current.endTime === shift.endTime &&
    sameBreaks(current, shift);
  const absence = shift?.absence ?? null;
  const value = !shift ? "" : absence ? ABSENCE_SHOWN : matchesTemplate ? shift.templateId! : SAVED_COPY;

  return (
    <select
      className={className}
      aria-label={label}
      title={title}
      value={value}
      disabled={busy}
      onChange={(event) => onPick(event.target.value)}
    >
      <option value="">Off</option>
      {absence && <option value={ABSENCE_SHOWN}>Away: {ABSENCE_REASON_LABELS[absence.reason]}</option>}
      {absence && <option value={ABSENCE_DETAILS}>Sick call and cover...</option>}
      {absence && <option value={ABSENCE_UNDO}>Coming in after all</option>}
      {shift && !absence && !matchesTemplate && <option value={SAVED_COPY}>{shift.templateName}, {formatTimes(shift)}</option>}
      {templates.map((option) => (
        <option key={option.templateId} value={option.templateId}>
          {option.name}
        </option>
      ))}
      {!shift && <option value={OTHER_TIMES}>Other times...</option>}
      {shift && !absence && <option value={CHANGE_SHIFT}>Change times, breaks or note...</option>}
      {shift && !absence && <option value={ABSENCE_NEW}>Called in sick...</option>}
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
  // Which pill above the grid is open
  const [weekPanel, setWeekPanel] = useState<WeekPanel | null>(null);
  // The week a print was asked for, to say when it differs from the page
  const [printNote, setPrintNote] = useState<string | null>(null);
  const [fillPicked, setFillPicked] = useState<FillSource | null>(null);
  // Remembers the week it was for, so the line disappears when the week changes
  const [fillResult, setFillResult] = useState<{ key: string; text: string } | null>(null);
  // The shift whose tick box is open under the desktop grid, remembered with its week so it closes on a week change
  // dayOff says whether it was opened from the "Rostered day off?" link or from a chip
  const [openTick, setOpenTick] = useState<{ key: string; cell: string; dayOff: boolean } | null>(null);
  const wideTickRef = useRef<HTMLDivElement>(null);
  // The sick call box under the grid (and under the phone day list). editing is true while the form shows;
  // once saved the box shows the sick call and who can cover. Remembered with its week, like openTick.
  const [absenceBox, setAbsenceBox] = useState<AbsenceBoxState | null>(null);
  // The shift whose breaks are being changed, remembered with its week like the boxes above
  const [shiftBox, setShiftBox] = useState<{ key: string; cell: string; isNew: boolean } | null>(null);
  const wideAbsenceRef = useRef<HTMLDivElement>(null);
  const narrowAbsenceRef = useRef<HTMLDivElement>(null);

  // Bring the sick call box into view when it opens, on whichever layout is showing
  const absenceBoxCell = absenceBox ? `${absenceBox.key}|${absenceBox.cell}|${absenceBox.editing}` : "";
  useEffect(() => {
    if (!absenceBoxCell) return;
    const box = [wideAbsenceRef.current, narrowAbsenceRef.current].find((element) => element && element.offsetParent !== null);
    if (!box) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    box.querySelector<HTMLElement>("input:checked, button")?.focus({ preventScroll: true });
  }, [absenceBoxCell]);

  // The box opens under a tall grid, often below the screen, so bring it into view and put the cursor on its tick
  useEffect(() => {
    if (!openTick) return;
    const box = wideTickRef.current;
    if (!box) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    box.querySelector("input")?.focus({ preventScroll: true });
  }, [openTick]);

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
    if (linkStore) pickStore(linkStore.storeId);
    if (linkStore && linkDate && isCalendarDate(linkDate)) {
      const linkWeekStart = weekStartFor(linkDate, linkStore.weekStartDay);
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
        setWeek({ key, phase: "ready", failure: "", ...weekPartsOf(fetched) });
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
  // Shifts someone is actually coming in for. A sick call keeps the shift on the grid, but it no longer
  // counts toward cover, hours or roster rules.
  const workedShifts = shifts.filter(isWorkedShift);
  // Cover also counts last week's final night. Hours and the grid use this week's shifts only.
  const overnightBefore = ready
    ? week.previousOvernight.filter((shift) => staffIds.has(shift.staffId) && isWorkedShift(shift))
    : [];
  const coverShifts = [...overnightBefore, ...workedShifts];

  // The wage estimate, worked out in the browser on every change. Nothing about money is stored.
  const templatePaidMinutes = useMemo(
    () => new Map(team.templates.map((template) => [template.templateId, template.paidMinutes])),
    [team.templates],
  );
  const rosterCost: RosterCost | null = useMemo(() => {
    if (!ready || !chosenStore) return null;
    return costRosterWeek({
      store: chosenStore,
      weekStart,
      people: team.staff,
      shifts: [...week.shifts, ...week.nearbyShifts],
      templatePaidMinutes,
    });
  }, [ready, chosenStore, weekStart, team.staff, week.shifts, week.nearbyShifts, templatePaidMinutes]);
  const storeCostable = !!chosenStore && chosenStore.awardCode !== null && chosenStore.jurisdiction !== null;
  const personCostById = new Map((rosterCost?.people ?? []).map((entry) => [entry.staffId, entry]));
  const notCosted = storeCostable
    ? team.staff.flatMap((member) => {
        const entry = personCostById.get(member.staffId);
        const rostered = shifts.some((shift) => shift.staffId === member.staffId);
        return entry && entry.status !== "costed" && rostered ? [notCostedReason(member.fullName, entry)] : [];
      })
    : [];

  function shiftCostOf(shift: RosterShiftView): ShiftCost | undefined {
    return rosterCost?.shifts.get(shiftKey(shift.date, shift.staffId));
  }

  // Tick boxes only show for people who can be costed, since the box explains a cost
  function offersFor(member: StaffView, shift: RosterShiftView): ShiftTickOffers | null {
    // Someone not coming in has no extra hours, school day or day off to tick
    if (shift.absence) return null;
    if (!chosenStore || personCostById.get(member.staffId)?.status !== "costed") return null;
    const offers = shiftTickOffers(chosenStore, member, shift, templatePaidMinutes);
    return offers.extraHours || offers.schoolDay || offers.rosteredDayOff ? offers : null;
  }

  // The engine's notes for people still on the team, with their names, in date order
  const nameById = new Map(team.staff.map((member) => [member.staffId, member.fullName]));
  const notices = storeCostable
    ? (rosterCost?.notices ?? []).flatMap((notice) => {
        const fullName = nameById.get(notice.staffId);
        return fullName ? [{ ...notice, fullName }] : [];
      })
    : [];

  // Award rules about how people may be rostered (meal breaks, rest, days off). Warnings only, never a cost.
  const ruleWarnings: RosterRuleLine[] = useMemo(() => {
    if (!ready) return [];
    const names = new Map(team.staff.map((member) => [member.staffId, member.fullName]));
    const awardWarnings = chosenStore?.awardCode
      ? checkRosterRules({
          awardCode: chosenStore.awardCode,
          weekStart,
          people: team.staff,
          shifts: [...week.shifts, ...week.nearbyShifts].filter(isWorkedShift),
        })
      : [];
    // A shift on a day of approved or waiting time off needs no award, so it is checked for every store
    const timeOffWarnings = timeOffConflicts(week.shifts.filter(isWorkedShift), week.timeOff);
    // Outside the hours someone said they can work, for every store
    const availabilityWarnings = availabilityConflicts(week.shifts.filter(isWorkedShift), week.availability, team.staff, chosenStore?.awardCode ?? null);
    // A break that leaves nobody on, checked against the opening hours, for every store
    const worked = [...week.shifts, ...week.previousOvernight].filter((shift) => names.has(shift.staffId) && isWorkedShift(shift));
    const breakWarnings = weekDates(weekStart).flatMap((date) => {
      const hours = chosenStore?.openingHours ? hoursForDay(chosenStore.openingHours, date) : null;
      const before = addDays(date, -1);
      const gaps = breaksLeavingNobody(hours, worked.filter((shift) => shift.date === date), worked.filter((shift) => shift.date === before));
      // One line for each person's day, however many of their breaks have nobody else on
      return [...new Set(gaps.map((gap) => gap.staffId))].map((staffId): RosterWarning => {
        const mine = gaps.filter((gap) => gap.staffId === staffId);
        const times = mine.map((gap) => minuteClock(gap.fromMinute));
        return {
          staffId,
          date,
          kind: "breakCover",
          severity: "check",
          text:
            mine.length === 1
              ? `Nobody is working during their ${mine[0]!.kind} break, ${times[0]} to ${minuteClock(mine[0]!.toMinute)}`
              : `Nobody is working during their breaks at ${times.slice(0, -1).join(", ")} and ${times[times.length - 1]}`,
          clause: "",
        };
      });
    });
    return [...awardWarnings, ...timeOffWarnings, ...availabilityWarnings, ...breakWarnings].flatMap((warning) => {
      const fullName = names.get(warning.staffId);
      return fullName ? [{ ...warning, fullName }] : [];
    });
  }, [ready, chosenStore, weekStart, team.staff, week.shifts, week.previousOvernight, week.nearbyShifts, week.timeOff, week.availability]);
  const ruleCellSeverity = new Map<string, RosterWarning["severity"]>();
  for (const warning of ruleWarnings) {
    // These can be on every shift at once, so the list says it and the shifts stay quiet
    if (warning.date === null || warning.kind === "restBreak" || warning.kind === "breakCover") continue;
    const key = cellKey(warning.staffId, warning.date);
    if (ruleCellSeverity.get(key) !== "mustFix") ruleCellSeverity.set(key, warning.severity);
  }

  // A short line on a shift that has a rule warning, so the list above the grid can be matched to it
  function renderRuleMark(staffId: string, date: string) {
    const severity = ruleCellSeverity.get(cellKey(staffId, date));
    if (!severity) return null;
    return (
      <span className={`rosterRuleMark${severity === "mustFix" ? " rosterRuleMarkMust" : ""}`}>
        {severity === "mustFix" ? "Breaks a rule" : "Check a rule"}
      </span>
    );
  }

  function renderRuleList(shown: RosterRuleLine[], withDates: boolean) {
    return (
      <ul className="rosterNotesList rosterRulesList">
        {groupRules(shown, withDates).map(({ first: warning, who }, index) => (
          <li
            key={`${warning.staffId}|${warning.date ?? "week"}|${warning.kind}|${index}`}
            className={warning.severity === "mustFix" ? "rosterRuleMust" : "rosterRuleCheck"}
          >
            <span className="visuallyHidden">{warning.severity === "mustFix" ? "Breaks a rule: " : "Check: "}</span>
            <span className="rosterNotesWho">{who}</span> {warning.text}.
          </li>
        ))}
      </ul>
    );
  }

  function dayCents(date: string): number {
    return rosterCost?.dayCents.get(date) ?? 0;
  }

  async function pickShift(staffId: string, date: string, templateId: string) {
    if (templateId === SAVED_COPY || templateId === ABSENCE_SHOWN) return;
    const key = cellKey(staffId, date);
    if (templateId === ABSENCE_NEW || templateId === ABSENCE_DETAILS) {
      const shift = shiftByCell.get(key);
      const member = team.staff.find((row) => row.staffId === staffId);
      if (shift && member) openAbsenceBox(member, shift);
      return;
    }
    if (templateId === CHANGE_SHIFT || templateId === OTHER_TIMES) {
      setOpenTick(null);
      setAbsenceBox(null);
      setShiftBox({ key: weekKey, cell: key, isNew: templateId === OTHER_TIMES });
      return;
    }
    if (templateId === ABSENCE_UNDO) {
      const shift = shiftByCell.get(key);
      const member = team.staff.find((row) => row.staffId === staffId);
      if (shift && member) await askUndoAbsence(member, shift);
      return;
    }
    // A box left open would still hold the times of the shift being replaced
    setShiftBox((now) => (now?.key === weekKey && now.cell === key ? null : now));
    const savingFor = weekKey;
    const busyId = `${savingFor}|${key}`;
    setBusyCells((current) => [...current, busyId]);
    setSaveProblem("");

    try {
      const saved = templateId
        ? await assignRosterShift(selectedStoreId, weekStart, date, staffId, templateId, shiftByCell.get(key)?.staffNote ?? null)
        : (await clearRosterShift(selectedStoreId, weekStart, date, staffId), undefined);
      setWeek((current) => {
        if (current.key !== savingFor) return current;
        const others = current.shifts.filter((shift) => cellKey(shift.staffId, shift.date) !== key);
        return { ...current, shifts: saved ? [...others, saved] : others };
      });
    } catch (caught) {
      if (shownWeekKey.current !== savingFor) return;
      setSaveProblem(describeFailure(caught));
      // Locked somewhere else meanwhile: load the week again so the page shows it locked
      if (caught instanceof ApiRejection && caught.statusCode === 409) await reloadWeekQuietly(savingFor);
    } finally {
      setBusyCells((current) => current.filter((id) => id !== busyId));
    }
  }

  // Loads the week again after the server refused a change, keeping any message on screen
  async function reloadWeekQuietly(loadedFor: string) {
    try {
      const fetched = await fetchRosterWeek(selectedStoreId, weekStart);
      setWeek((current) => (current.key !== loadedFor ? current : { ...current, ...weekPartsOf(fetched) }));
    } catch {
      // The message already on screen is enough
    }
  }

  // Saves ticks, a sick call or a cover link change on one shift. True when it saved.
  function saveTick(shift: RosterShiftView, change: ShiftTickChange): Promise<boolean> {
    return saveShift(shift, () => tickRosterShift(selectedStoreId, weekStart, shift.date, shift.staffId, shift.updatedAt, change));
  }

  // Null when saved, or why not, which the box shows beside its button
  function saveDetails(place: { staffId: string; date: string }, shift: RosterShiftView | undefined, details: ShiftDetailsChange): Promise<string | null> {
    return trySavingShift(place, () =>
      shift ? changeShiftDetails(selectedStoreId, weekStart, shift, details) : addOneOffShift(selectedStoreId, weekStart, place.date, place.staffId, details),
    );
  }

  // Runs one save on a shift already there, with any problem shown above the grid. True when it saved.
  async function saveShift(shift: RosterShiftView, send: () => Promise<RosterShiftView>): Promise<boolean> {
    const savingFor = weekKey;
    const problem = await trySavingShift(shift, send);
    if (problem !== null && shownWeekKey.current === savingFor) setSaveProblem(problem);
    return problem === null;
  }

  // Runs one save on one box. Null when it saved, or the problem in words.
  async function trySavingShift(shift: { staffId: string; date: string }, send: () => Promise<RosterShiftView>): Promise<string | null> {
    const key = cellKey(shift.staffId, shift.date);
    const savingFor = weekKey;
    const savingWeek = weekStart;
    const busyId = `${savingFor}|tick|${key}`;
    setBusyCells((current) => [...current, busyId]);
    setSaveProblem("");

    try {
      const saved = await send();
      setWeek((current) => {
        if (current.key !== savingFor) return current;
        const others = current.shifts.filter((row) => cellKey(row.staffId, row.date) !== key);
        return { ...current, shifts: [...others, saved] };
      });
      return null;
    } catch (caught) {
      // Someone changed or cleared the shift meanwhile, so load the week again and say why
      if (caught instanceof ApiRejection && (caught.statusCode === 409 || caught.statusCode === 404)) {
        try {
          const fetched = await fetchRosterWeek(selectedStoreId, savingWeek);
          setWeek((current) => (current.key !== savingFor ? current : { ...current, ...weekPartsOf(fetched) }));
          return caught.statusCode === 409 && !caught.message.startsWith("This shift was just changed")
            ? caught.message
            : "That shift was changed somewhere else, so the roster was reloaded. Check it and try again.";
        } catch {
          // Fall through to the original message
        }
      }
      return describeFailure(caught);
    } finally {
      setBusyCells((current) => current.filter((id) => id !== busyId));
    }
  }

  // Only permanent staff can be paid leave; a casual's sick call is never paid
  function canBePaidLeave(member: StaffView, reason: AbsenceReason): boolean {
    return member.employmentType !== "casual" && reason !== "noShow" && !ownerDecidesFor(profile, selectedStoreId, member.staffId);
  }

  // Opens the sick call box: the form for a new one, or the saved sick call with the cover list
  function openAbsenceBox(member: StaffView, shift: RosterShiftView) {
    setOpenTick(null);
    setShiftBox(null);
    const saved = shift.absence;
    const reason = saved?.reason ?? "sick";
    setAbsenceBox({
      key: weekKey,
      cell: cellKey(shift.staffId, shift.date),
      editing: !saved,
      confirmUndo: false,
      reason,
      note: saved?.note ?? "",
      paidLeave: saved ? saved.paidLeave : canBePaidLeave(member, reason) && defaultPaidLeave(reason),
    });
  }

  // Undoes a sick call. When someone covers the shift, the box first asks whether to remove their shift too,
  // so nobody is left paying two people for one shift by forgetting it.
  async function askUndoAbsence(member: StaffView, shift: RosterShiftView) {
    if (coverFor(shift)) {
      openAbsenceBox(member, shift);
      setAbsenceBox((current) => (current ? { ...current, confirmUndo: true } : current));
      return;
    }
    if (await saveTick(shift, { absence: null })) setAbsenceBox(null);
  }

  // Answers the box's question: undo the sick call, and remove the cover shift when asked to
  async function undoAbsence(shift: RosterShiftView, removeCover: boolean) {
    const cover = coverFor(shift);
    if (!(await saveTick(shift, { absence: null }))) return;
    setAbsenceBox(null);
    if (removeCover && cover) await pickShift(cover.staffId, cover.date, "");
  }

  async function saveAbsence(member: StaffView, shift: RosterShiftView, box: AbsenceBoxState) {
    const note = box.note.trim();
    const saved = await saveTick(shift, {
      absence: {
        reason: box.reason,
        note: note.length > 0 ? note : null,
        // A manager keeps the paid leave the owner gave them when they only fix the reason or note
        paidLeave: ownerDecidesFor(profile, selectedStoreId, member.staffId)
          ? box.reason !== "noShow" && shift.absence?.paidLeave === true
          : canBePaidLeave(member, box.reason) && box.paidLeave,
      },
    });
    if (saved) setAbsenceBox((current) => (current && current.cell === box.cell ? { ...current, editing: false } : current));
  }

  // Gives the cover person the same shift as the absent one, linked back to the person they cover for
  async function assignCover(coverId: string, absentShift: RosterShiftView) {
    const date = absentShift.date;
    const key = cellKey(coverId, date);
    const savingFor = weekKey;
    const busyId = `${savingFor}|${key}`;
    setBusyCells((current) => [...current, busyId]);
    setSaveProblem("");
    try {
      const saved = await assignCoverShift(selectedStoreId, weekStart, date, coverId, absentShift.staffId);
      setWeek((current) => {
        if (current.key !== savingFor) return current;
        const others = current.shifts.filter((shift) => cellKey(shift.staffId, shift.date) !== key);
        return { ...current, shifts: [...others, saved] };
      });
    } catch (caught) {
      if (shownWeekKey.current !== savingFor) return;
      setSaveProblem(describeFailure(caught));
      // The cell filled or the sick call was undone somewhere else: show the week as it is now
      if (caught instanceof ApiRejection && (caught.statusCode === 409 || caught.statusCode === 404)) {
        await reloadWeekQuietly(savingFor);
      }
    } finally {
      setBusyCells((current) => current.filter((id) => id !== busyId));
    }
  }

  // The worked shift that covers for this absent one, if someone was linked to it
  function coverFor(absentShift: RosterShiftView): RosterShiftView | undefined {
    return workedShifts.find((shift) => shift.date === absentShift.date && shift.coversStaffId === absentShift.staffId);
  }

  // "Covering for Sam", only while Sam is still marked away that day
  function coveringName(shift: RosterShiftView): string | null {
    if (!shift.coversStaffId || shift.absence) return null;
    const covered = shiftByCell.get(cellKey(shift.coversStaffId, shift.date));
    if (!covered?.absence) return null;
    return staffNames.get(shift.coversStaffId) ?? null;
  }

  function absenceCostOf(shift: RosterShiftView): AbsenceCost | undefined {
    if (!storeCostable) return undefined;
    return rosterCost?.absences.get(shiftKey(shift.date, shift.staffId));
  }

  // What the award asks when this person's published shifts change, or null when it sets no notice
  function noticeRuleFor(staffId: string) {
    return changeNoticeRule(chosenStore?.awardCode ?? null, team.staff.find((member) => member.staffId === staffId)?.employmentType ?? null);
  }

  // Whether the person covering can see their new shift yet, and what the award asks before they're told.
  // Null when there is nothing to say: the week was never published, or it is locked with the change left out.
  function coverStandingOf(cover: RosterShiftView, coverName: string): { words: string; toPublish: boolean } | null {
    const published = week.lifecycle.published;
    if (!published) return null;
    const changes = publishedChanges(published.shifts, week.shifts).filter((change) => change.staffId === cover.staffId && change.date === cover.date);
    if (changes.length === 0) return { words: `${coverName} can see it.`, toPublish: false };
    if (week.lifecycle.status === "locked") return null;
    // The same rule as the publish box, so the two never disagree
    const rule = changesNeedingNotice(changes, today, noticeRuleFor)[0]?.rule;
    const ask =
      rule === undefined ? "" : rule === "fastFoodPartTime" ? ` ${coverName} is part time, so get their agreement in writing first.` : ` It's short notice, so check that ${coverName} agrees.`;
    return { words: `${coverName} sees it once you publish the changes.${ask}`, toPublish: true };
  }

  // The Publish button sits at the top of the page, a long way up a phone from the sick call box
  function goToPublish() {
    const bar = document.querySelector<HTMLElement>(".rosterStatusBar");
    if (!bar) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    bar.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    bar.querySelector<HTMLElement>(".primaryButton")?.focus({ preventScroll: true });
  }

  // The box for a shift's own times, breaks and note
  function renderShiftBox(idPrefix: string) {
    if (!shiftBox || shiftBox.key !== weekKey || weekLocked) return null;
    const shift = shiftBox.isNew ? undefined : shiftByCell.get(shiftBox.cell);
    const [staffId = "", date = ""] = shiftBox.cell.split("|");
    const member = team.staff.find((row) => row.staffId === staffId);
    if (!member || (!shiftBox.isNew && (!shift || shift.absence))) return null;
    return (
      <RosterShiftBox
        key={`${idPrefix}|${shiftBox.key}|${shiftBox.cell}|${shiftBox.isNew}`}
        idPrefix={idPrefix}
        fullName={member.fullName}
        date={date}
        shift={shift}
        awardCode={chosenStore?.awardCode ?? null}
        isShiftworker={member.isShiftworker}
        onSave={(details, filledFrom) => saveDetails({ staffId, date }, filledFrom, details)}
        // A slow save must not close a box opened for someone else meanwhile
        onClose={() => setShiftBox((now) => (now && now.key === shiftBox.key && now.cell === shiftBox.cell ? null : now))}
      />
    );
  }

  // Small grey lines under a shift's times, like "Meal 12:30pm, 30m", then the note for staff
  function renderBreaks(shift: RosterShiftView) {
    const lines = breakLines(shift);
    return (
      <>
        {lines.length > 0 && (
          <span className="rosterBreaks">
            {lines.map((line, index) => (
              <span key={index}>{line}</span>
            ))}
          </span>
        )}
        {shift.staffNote && <span className="rosterStaffNote" title={shift.staffNote}>{shift.staffNote}</span>}
      </>
    );
  }

  // The sick call box. idPrefix keeps ids unique between the wide and phone views, which are both on the page.
  function renderAbsenceBox(idPrefix: string) {
    if (!absenceBox || absenceBox.key !== weekKey) return null;
    const box = absenceBox;
    const shift = shiftByCell.get(box.cell);
    const member = shift && team.staff.find((row) => row.staffId === shift.staffId);
    if (!shift || !member) return null;
    // Undone or replaced somewhere else while the box showed it
    if (!box.editing && !shift.absence) return null;
    const busy = busyCells.includes(`${weekKey}|tick|${box.cell}`);
    const dayShort = formatDay(shift.date, { weekday: "short", day: "numeric", month: "short" });
    const dayName = formatDay(shift.date, { weekday: "long" });
    const title = `${member.fullName} can't work ${dayShort}, ${formatTimes(shift)}`;
    const close = () => setAbsenceBox(null);

    if (box.editing) {
      const noteId = `${idPrefix}-absenceNote`;
      const paidId = `${idPrefix}-absencePaid`;
      const showPaid = canBePaidLeave(member, box.reason);
      return (
        <div className="rosterTickBox rosterAbsenceBox">
          <div className="rosterTickHead">
            <p className="rosterTickTitle">{title}</p>
          </div>
          <fieldset className="rosterAbsenceReasons" disabled={busy || weekLocked}>
            <legend className="rosterTickIntro">Reason</legend>
            {ABSENCE_REASONS.map((reason) => (
              <label key={reason} className="rosterAbsenceReason">
                <input
                  type="radio"
                  name={`${idPrefix}-absenceReason`}
                  value={reason}
                  checked={box.reason === reason}
                  onChange={() =>
                    setAbsenceBox({ ...box, reason, paidLeave: canBePaidLeave(member, reason) && defaultPaidLeave(reason) })
                  }
                />
                {ABSENCE_REASON_LABELS[reason]}
              </label>
            ))}
          </fieldset>
          <label className="rosterAbsenceNoteLabel" htmlFor={noteId}>
            Note (optional)
          </label>
          <input
            id={noteId}
            className="textField rosterAbsenceNote"
            type="text"
            maxLength={ABSENCE_NOTE_CEILING}
            value={box.note}
            disabled={busy || weekLocked}
            aria-describedby={`${noteId}-hint`}
            onChange={(event) => setAbsenceBox({ ...box, note: event.target.value.replace(/[\u0000-\u001f\u007f]/g, "") })}
          />
          <p className="rosterAbsenceHint" id={`${noteId}-hint`}>
            No medical details needed. {box.note.length} of {ABSENCE_NOTE_CEILING} characters
          </p>
          {showPaid ? (
            <label className="rosterTickLabel" htmlFor={paidId}>
              <input
                id={paidId}
                type="checkbox"
                checked={box.paidLeave}
                disabled={busy || weekLocked}
                onChange={() => setAbsenceBox({ ...box, paidLeave: !box.paidLeave })}
              />
              {box.reason === "other"
                ? "Paid leave, for example compassionate leave"
                : "Paid personal leave (untick if they have none left)"}
            </label>
          ) : (
            <p className="rosterAbsenceHint">
              {ownerDecidesFor(profile, selectedStoreId, member.staffId) && member.employmentType !== "casual" && box.reason !== "noShow"
                ? shift.absence?.paidLeave
                  ? "The owner made this paid leave. It stays paid."
                  : "Saved without paid leave for now. The owner decides whether yours is paid."
                : member.employmentType === "casual"
                ? "Casuals aren't paid for shifts they don't work."
                : "A shift they didn't turn up for isn't paid."}
            </p>
          )}
          <div className="rosterAbsenceActions">
            <button
              type="button"
              className="primaryButton"
              disabled={busy || weekLocked}
              onClick={() => void saveAbsence(member, shift, box)}
            >
              {busy ? "Saving" : "Save"}
            </button>
            <button
              type="button"
              className="secondaryButton"
              onClick={() => (shift.absence ? setAbsenceBox({ ...box, editing: false }) : close())}
            >
              Cancel
            </button>
          </div>
        </div>
      );
    }

    const absence = shift.absence!;
    const cost = absenceCostOf(shift);
    const cover = coverFor(shift);
    const coverName = cover ? staffNames.get(cover.staffId) ?? "Someone" : null;
    const coverStanding = cover && coverName ? coverStandingOf(cover, coverName) : null;
    const dayCover = coverByDate.get(shift.date)?.cover;
    const gapLine = dayCover && dayCover.gaps.length > 0 ? `${dayName}: ${coverLine(dayCover)}.` : null;
    // People free that day: nobody with a shift in their cell, the absent person included
    const free = team.staff
      .filter((row) => row.staffId !== member.staffId && !shiftByCell.has(cellKey(row.staffId, shift.date)))
      .map((row) => {
        const weekMinutes = sumMinutes(workedShifts.filter((worked) => worked.staffId === row.staffId));
        const overLimit =
          row.maxWeeklyHours !== null && weekMinutes + shift.paidMinutes > row.maxWeeklyHours * 60;
        return { row, weekMinutes, overLimit, dayOff: isPersonDayOff(row, shift.date) };
      })
      .sort((left, right) => left.weekMinutes - right.weekMinutes || left.row.fullName.localeCompare(right.row.fullName));

    return (
      <div className="rosterTickBox rosterAbsenceBox">
        <div className="rosterTickHead">
          <p className="rosterTickTitle">{title}</p>
          <button type="button" className="secondaryButton rosterTickClose" onClick={close}>
            Close
          </button>
        </div>
        <p className="rosterAbsenceSummary">
          <span className="rosterAbsenceTag">{ABSENCE_REASON_LABELS[absence.reason]}</span>
          {absence.note ? ` ${absence.note}` : ""}
        </p>
        {cost && <p className="rosterTickResult">{absenceCostText(cost)}</p>}
        {cost?.publicHoliday && !absence.paidLeave && (
          <p className="rosterAbsenceHint">It's a public holiday, so they're paid for it even without leave.</p>
        )}
        <p className="rosterAbsenceHint">
          Recorded by {absence.recordedByEmail}, {stampLabel(absence.recordedAt)}
        </p>
        {!weekLocked && box.confirmUndo && cover && coverName ? (
          <div className="rosterAbsenceConfirm" role="group" aria-label="Undo sick call">
            <p>
              {coverName} is covering this shift. Remove {coverName}'s shift too?
            </p>
            <div className="rosterAbsenceActions">
              <button type="button" className="primaryButton" disabled={busy} onClick={() => void undoAbsence(shift, true)}>
                Yes, remove it
              </button>
              <button type="button" className="secondaryButton" disabled={busy} onClick={() => void undoAbsence(shift, false)}>
                Keep {coverName}'s shift
              </button>
              <button type="button" className="linkButton" disabled={busy} onClick={() => setAbsenceBox({ ...box, confirmUndo: false })}>
                Don't undo
              </button>
            </div>
          </div>
        ) : (
          !weekLocked && (
            <div className="rosterAbsenceActions">
              <button type="button" className="secondaryButton" disabled={busy} onClick={() => setAbsenceBox({ ...box, editing: true })}>
                Change
              </button>
              <button
                type="button"
                className="secondaryButton"
                disabled={busy}
                onClick={() => void askUndoAbsence(member, shift)}
              >
                Undo sick call
              </button>
            </div>
          )
        )}

        <div className="rosterAbsenceCover">
          {cover && coverName ? (
            <p>
              {coverName} is covering {member.fullName}'s shift.
              {coverStanding && ` ${coverStanding.words}`}{" "}
              {coverStanding?.toPublish && (
                <button type="button" className="linkButton" onClick={goToPublish}>
                  Go to publish
                </button>
              )}
            </p>
          ) : weekLocked ? (
            <p className="rosterAbsenceHint">Nobody was linked as covering this shift.</p>
          ) : (
            <>
              <p className="rosterTickTitle">Who's covering?</p>
              {gapLine && <p className="rosterAbsenceGap">{gapLine}</p>}
              {free.length === 0 ? (
                <p className="rosterAbsenceHint">Everyone else already has a shift on {dayName}.</p>
              ) : (
                <>
                  <p className="rosterAbsenceHint">
                    Tap a name to give them the same shift, {formatTimes(shift)}.
                  </p>
                  <ul className="rosterCoverPeople">
                    {free.map(({ row, weekMinutes, overLimit, dayOff }) => {
                      const coverBusy = busyCells.includes(`${weekKey}|${cellKey(row.staffId, shift.date)}`);
                      return (
                        <li key={row.staffId}>
                          <button
                            type="button"
                            className="secondaryButton rosterCoverPerson"
                            disabled={coverBusy}
                            onClick={() => void assignCover(row.staffId, shift)}
                          >
                            <span className="rosterCoverPersonName">{row.fullName}</span>
                            <span>
                              free, {formatDuration(weekMinutes)} this week
                              {dayOff ? ", their rostered day off" : ""}
                            </span>
                            {overLimit && <span className="rosterCoverPersonOver">Goes over their {row.maxWeeklyHours}h limit</span>}
                          </button>
                          {row.contactPhone && <CallLink phone={row.contactPhone} name={row.fullName} className="callLink rosterCoverCall" />}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  // The amber overtime chip, or for a shift with a tick box, a chip that opens it on a wide screen
  function renderChip(
    member: StaffView,
    shift: RosterShiftView,
    cost: ShiftCost | undefined,
    offers: ShiftTickOffers | null,
    asButton: boolean,
  ) {
    const overtime = cost && cost.overtimeHours > 0 ? `${formatEngineHours(cost.overtimeHours)} OT` : null;
    let label: string | null = overtime;
    let tone = "rosterChipOvertime";
    if (offers?.extraHours) {
      if (shift.extraHoursAgreed) {
        label = "Agreed";
        tone = "rosterChipNote";
      } else if (!overtime) {
        label = "Extra hours";
        tone = "rosterChipNote";
      }
    } else if (offers?.schoolDay) {
      label = shift.noSchoolToday ? "No school" : "School day";
      tone = "rosterChipNote";
    }
    if (!label) return null;
    // The day off has its own link under the cost, so the overtime chip only opens a box for extra hours or school days
    const opensBox = !!offers && (offers.extraHours !== null || offers.schoolDay !== null);
    if (!opensBox || !asButton) return <span className={`rosterChip ${tone}`}>{label}</span>;

    const cell = cellKey(shift.staffId, shift.date);
    const open = openTick?.key === weekKey && openTick.cell === cell && !openTick.dayOff;
    const dayName = formatDay(shift.date, { weekday: "long" });
    return (
      <button
        type="button"
        className={`rosterChip ${tone} rosterChipButton`}
        aria-expanded={open}
        aria-label={`${label}. ${offers.extraHours ? "Extra hours" : "School day"} for ${member.fullName} on ${dayName}`}
        onClick={() => setOpenTick(open ? null : { key: weekKey, cell, dayOff: false })}
      >
        {label}
        <svg className="rosterChipArrow" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>
    );
  }

  // True when the date is one of the person's rostered days off, set on their staff record
  function isPersonDayOff(member: StaffView, date: string): boolean {
    const pattern = dayOffPatternThatCounts(chosenStore?.awardCode ?? null, member.employmentType, member.dayOffPattern);
    return isDayOffOn(pattern, date);
  }

  // Desktop: on a shift that falls on the person's rostered day off, a link that opens the day off box
  // under the grid. Amber while it costs double time, teal once they agreed to move the day off.
  function renderDayOffLink(member: StaffView, shift: RosterShiftView) {
    if (!rosterCost || !storeCostable || personCostById.get(member.staffId)?.status !== "costed") return null;
    if (!offersFor(member, shift)?.rosteredDayOff) return null;
    const cell = cellKey(shift.staffId, shift.date);
    const open = openTick?.key === weekKey && openTick.cell === cell && openTick.dayOff;
    const moved = shift.dayOffMoved;
    const dayName = formatDay(shift.date, { weekday: "long" });
    return (
      <button
        type="button"
        className={`rosterDayOffLink${moved ? "" : " rosterDayOffLinkOn"}`}
        aria-expanded={open}
        aria-label={`${moved ? "Day off moved" : "Their rostered day off, costs double time"}: ${member.fullName} on ${dayName}`}
        onClick={() => setOpenTick(open ? null : { key: weekKey, cell, dayOff: true })}
      >
        {moved ? "Day off moved" : "Their day off"}
      </button>
    );
  }

  // The cost under a shift: its dollars and any chip, or "Not costed" when something about the person is missing
  function renderShiftCost(member: StaffView, shift: RosterShiftView, chipsAsButtons: boolean) {
    if (!rosterCost || !storeCostable) return null;
    if (personCostById.get(member.staffId)?.status !== "costed") {
      return <span className="rosterCostLine rosterCostMissing">Not costed</span>;
    }
    const cost = shiftCostOf(shift);
    return (
      <span className="rosterCostLine">
        <span className="rosterCostValue">{cost ? formatCents(cost.totalCents) : ""}</span>
        {renderChip(member, shift, cost, offersFor(member, shift), chipsAsButtons)}
      </span>
    );
  }

  // Under an absent shift: what the day off costs, or "Not costed" when the person can't be costed
  function renderAbsenceCost(member: StaffView, shift: RosterShiftView) {
    if (!rosterCost || !storeCostable) return null;
    if (personCostById.get(member.staffId)?.status !== "costed") {
      return <span className="rosterCostLine rosterCostMissing">Not costed</span>;
    }
    const cost = absenceCostOf(shift);
    return cost ? <span className="rosterCostLine rosterAbsenceCost">{absenceCostText(cost)}</span> : null;
  }

  // A person's week: their cost, or "Not costed" when they have shifts and can't be costed
  function personWeekCost(member: StaffView): string {
    if (!rosterCost || !storeCostable) return "";
    const entry = personCostById.get(member.staffId);
    const rostered = shifts.some((shift) => shift.staffId === member.staffId);
    if (!entry || entry.status !== "costed") return rostered ? "Not costed" : "";
    return rostered || entry.totalCents > 0 ? formatCents(entry.totalCents) : "";
  }

  // The box that explains a shift's tick and saves it. idPrefix keeps ids unique between the wide and phone views.
  function renderTickBox(member: StaffView, shift: RosterShiftView, offers: ShiftTickOffers, idPrefix: string, onClose?: () => void) {
    const cost = shiftCostOf(shift);
    const busy = busyCells.includes(`${weekKey}|tick|${cellKey(shift.staffId, shift.date)}`);
    const dayName = formatDay(shift.date, { weekday: "long" });
    const inputId = `${idPrefix}-${shift.date}-${shift.staffId}`;
    let intro: string;
    let label: string;
    let checked: boolean;
    let change: ShiftTickChange;
    if (offers.extraHours) {
      const { agreedMinutes, paidMinutes } = offers.extraHours;
      const extraMinutes = paidMinutes - agreedMinutes;
      intro =
        agreedMinutes > 0
          ? `${member.fullName} is part time. Their agreed shift on ${dayName} is ${formatDuration(agreedMinutes)}, this shift is ${formatDuration(paidMinutes)}.`
          : `${member.fullName} is part time and has no agreed shift on ${dayName}. This shift is ${formatDuration(paidMinutes)}.`;
      label =
        extraMinutes > 0
          ? `Extra ${formatDuration(extraMinutes)} agreed in writing (paid at the normal rate)`
          : "Extra hours agreed in writing (paid at the normal rate)";
      checked = shift.extraHoursAgreed;
      change = { extraHoursAgreed: !checked };
    } else if (offers.rosteredDayOff) {
      const { percent, minimumHours } = offers.rosteredDayOff;
      const double = percent === 200 ? "double time" : `${percent}%`;
      intro = shift.dayOffMoved
        ? `${dayName} is ${member.fullName}'s rostered day off, but they agreed to move it, so this shift costs as a normal day.`
        : `${dayName} is ${member.fullName}'s rostered day off, so this shift costs ${double}, paid for at least ${minimumHours} hours. To give them the day off, delete the shift.`;
      label = "They agreed to move their day off (cost it as a normal day)";
      checked = shift.dayOffMoved;
      change = { dayOffMoved: !checked };
    } else {
      const school = offers.schoolDay!;
      intro = shift.noSchoolToday
        ? `${member.fullName}'s shift is costed with the ${school.usualMinimumHours} hour minimum, because there is no school today.`
        : `${member.fullName}'s shift is costed with the ${school.schoolMinimumHours} hour school day minimum. No school today? Tick this to use the ${school.usualMinimumHours} hour minimum.`;
      label = "No school today";
      checked = shift.noSchoolToday;
      change = { noSchoolToday: !checked };
    }

    return (
      <div className="rosterTickBox" key={`${idPrefix}|${shift.date}|${shift.staffId}`}>
        <div className="rosterTickHead">
          <p className="rosterTickTitle">
            {member.fullName}, {formatDay(shift.date, { weekday: "short", day: "numeric", month: "short" })}
          </p>
          {onClose && (
            <button type="button" className="secondaryButton rosterTickClose" onClick={onClose}>
              Close
            </button>
          )}
        </div>
        <p className="rosterTickIntro">{intro}</p>
        <label className="rosterTickLabel" htmlFor={inputId}>
          <input
            id={inputId}
            type="checkbox"
            checked={checked}
            disabled={busy || weekLocked || ownerDecidesFor(profile, selectedStoreId, member.staffId)}
            onChange={() => void saveTick(shift, change)}
          />
          {label}
        </label>
        {ownerDecidesFor(profile, selectedStoreId, member.staffId) && <p className="rosterAbsenceHint">{OWNER_DECIDES_WORDS}</p>}
        {cost && (
          <p className="rosterTickResult">
            Shift cost {formatCents(cost.totalCents)},{" "}
            {cost.overtimeHours > 0 ? `${formatEngineHours(cost.overtimeHours)} of overtime` : "no overtime"}
          </p>
        )}
      </div>
    );
  }

  function renderSelect(member: StaffView, date: string, className: string, title?: string) {
    const key = cellKey(member.staffId, date);
    return (
      <ShiftSelect
        className={className}
        title={title}
        label={`${member.fullName}, ${formatDay(date, { weekday: "long", day: "numeric", month: "long" })}${
          isPersonDayOff(member, date) ? ", their rostered day off" : ""
        }${timeOffOn(week.timeOff, member.staffId, date) ? ", on time off" : ""}`}
        shift={shiftByCell.get(key)}
        templates={team.templates}
        busy={weekLocked || busyCells.includes(`${weekKey}|${key}`)}
        onPick={(templateId) => void pickShift(member.staffId, date, templateId)}
      />
    );
  }

  // A tinted block for a shift, or a dashed Add box. The select sits over the whole block, so a click opens it.
  function renderBlock(member: StaffView, date: string) {
    const key = cellKey(member.staffId, date);
    const shift = shiftByCell.get(key);
    const busy = busyCells.includes(`${weekKey}|${key}`);
    const tone = !shift
      ? "rosterBlockAdd"
      : shift.absence
        ? "rosterBlockAbsent"
        : shift.period === "AM"
          ? "rosterBlockAm"
          : "rosterBlockPm";
    let hover: string | undefined;
    if (shift && !weekLocked) {
      hover = shift.absence
        ? "Click for the sick call and who's covering"
        : "Click to change the shift, or to record a sick call";
    }
    const covering = shift ? coveringName(shift) : null;
    return (
      <div
        className={`rosterBlock ${tone}${busy ? " rosterBlockBusy" : ""}${weekLocked ? " rosterBlockLocked" : ""}${
          shift && !weekLocked ? " rosterBlockHasMore" : ""
        }`}
      >
        {/* Three dots so a shift reads as something to click. Only a picture: the select under it takes the click. */}
        {shift && !weekLocked && (
          <svg className="rosterBlockMore" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <circle cx="7" cy="2.5" r="1.4" fill="currentColor" />
            <circle cx="7" cy="7" r="1.4" fill="currentColor" />
            <circle cx="7" cy="11.5" r="1.4" fill="currentColor" />
          </svg>
        )}
        {shift?.absence ? (
          <>
            <span className="rosterBlockName">{shift.templateName}</span>
            <span className="rosterBlockTimes">
              <s>{formatTimes(shift)}</s>
              <span className="visuallyHidden">, not coming in</span>
            </span>
            <span className="rosterAbsenceTag">{ABSENCE_REASON_LABELS[shift.absence.reason]}</span>
            {renderAbsenceCost(member, shift)}
            {!weekLocked && !coverFor(shift) && <span className="rosterNeedsCover">Needs cover</span>}
            {coverFor(shift) && (
              <span className="rosterCoveredBy">Covered by {staffNames.get(coverFor(shift)!.staffId) ?? "someone"}</span>
            )}
          </>
        ) : shift ? (
          <>
            <span className="rosterBlockName">{shift.templateName}</span>
            <span className="rosterBlockTimes">{formatTimes(shift)}</span>
            {renderBreaks(shift)}
            {covering && <span className="rosterCoveringFor">Covering for {covering}</span>}
            {renderShiftCost(member, shift, true)}
            {renderDayOffLink(member, shift)}
            {renderRuleMark(member.staffId, date)}
          </>
        ) : timeOffOn(week.timeOff, member.staffId, date) ? (
          <span aria-hidden="true" className="rosterBlockDayOff rosterBlockTimeOff">
            {timeOffCellWords(timeOffOn(week.timeOff, member.staffId, date)!)}
            {!weekLocked && <span>+ Add</span>}
          </span>
        ) : isPersonDayOff(member, date) ? (
          <span aria-hidden="true" className="rosterBlockDayOff">
            Their day off
            {!weekLocked && <span>+ Add</span>}
          </span>
        ) : (
          // A locked week can't take a new shift, so its empty cells say nothing
          <span aria-hidden="true">{weekLocked ? "" : "+ Add"}</span>
        )}
        {renderSelect(member, date, "pickerSelect rosterBlockSelect", hover)}
      </div>
    );
  }

  // What "Fill the week" would add from each place, worked out with the same rules the server uses
  const fillPlans = useMemo<Record<FillSource, FillPlan>>(() => {
    if (!ready) return { standing: NOTHING_TO_FILL, lastWeek: NOTHING_TO_FILL };
    const input = {
      weekStart,
      today,
      awardCode: chosenStore?.awardCode ?? null,
      openingHours: chosenStore?.openingHours ?? null,
      people: team.staff,
      templates: new Map(team.templates.map((template) => [template.templateId, template])),
      shifts: [...week.shifts, ...week.nearbyShifts],
      timeOff: week.timeOff,
      availability: week.availability,
    };
    return { standing: planStandingFill(input), lastWeek: planLastWeekCopy({ ...input, lastWeek: week.nearbyShifts }) };
  }, [ready, weekStart, today, chosenStore, team, week.shifts, week.nearbyShifts, week.timeOff, week.availability]);
  const weekBeforeWords = `${formatDay(addDays(weekStart, -7), { day: "numeric", ...(addDays(weekStart, -7).slice(0, 7) === addDays(weekStart, -1).slice(0, 7) ? {} : { month: "short" }) })} to ${formatDay(addDays(weekStart, -1), { day: "numeric", month: "short" })}`;
  const lastWeekShifts = week.nearbyShifts.filter((shift) => shift.date < weekStart && shift.date >= addDays(weekStart, -7));
  const fillResultShown = fillResult !== null && fillResult.key === weekKey;
  const anyStandingShifts = team.staff.some((member) =>
    Object.values(member.standingShifts ?? {}).some((templateId) => templateId !== null),
  );
  // A new week or store starts from its own best choice
  useEffect(() => setFillPicked(null), [weekKey]);
  // Until someone picks: standing shifts when they have something to add, else last week when it does
  const fillSource: FillSource = fillPicked ?? (fillPlans.standing.add.length === 0 && (fillPlans.lastWeek.add.length > 0 || !anyStandingShifts) ? "lastWeek" : "standing");
  const lastWeekByCell = new Map(lastWeekShifts.map((shift) => [cellKey(shift.staffId, addDays(shift.date, 7)), shift]));
  const fillChangedSince = new Set(fillPlans.lastWeek.add.filter((planned) => {
    const before = lastWeekByCell.get(cellKey(planned.staffId, planned.date));
    const now = team.templates.find((template) => template.templateId === planned.templateId);
    return before && now && (before.startTime !== now.startTime || before.endTime !== now.endTime || !sameBreaks(before, now));
  }).map((planned) => `${planned.date}|${planned.staffId}`));

  async function fillWeek() {
    const fillingFor = weekKey;
    // Stays on this choice once it has nothing left, so a second tap can't fill from the other one
    setFillPicked(fillSource);
    setFilling(true);
    setSaveProblem("");
    try {
      const result = await fillRosterWeek(selectedStoreId, weekStart, today, fillSource);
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
      if (shownWeekKey.current !== fillingFor) return;
      setSaveProblem(describeFailure(caught));
      if (caught instanceof ApiRejection && caught.statusCode === 409) await reloadWeekQuietly(fillingFor);
    } finally {
      setFilling(false);
    }
  }

  // Suggest cheapest roster: the week as the optimiser sees it. Shifts of removed staff are left out, as on the grid.
  const shiftsSignature = shiftsSignatureOf(shifts);
  function optimiserInputFor(rearrange: boolean): OptimiserInput {
    return {
      store: chosenStore ?? { awardCode: null, jurisdiction: null, holidayRegion: null, spanException: null, inBrokenHill: false, hospitalityBusiness: null, weekStartDay, openingHours: null },
      weekStart,
      today,
      locked: weekLocked,
      people: team.staff,
      templates: team.templates,
      shifts,
      nearbyShifts: week.nearbyShifts,
      timeOff: week.timeOff,
      availability: week.availability,
      rearrange,
    };
  }

  // Saves a suggestion one change at a time through the usual routes, only if the week is still as it was
  // when the suggestion was made. Answers the line to show afterwards.
  async function applySuggestion(
    changes: OptimiserChange[],
    signature: string,
    progress: (done: number, total: number) => void,
  ): Promise<string> {
    const applyingFor = weekKey;
    const applyStore = selectedStoreId;
    const applyWeek = weekStart;
    const teamIds = new Set(team.staff.map((member) => member.staffId));
    setFilling(true);
    setSaveProblem("");
    try {
      let fetched: RosterWeekView;
      try {
        fetched = await fetchRosterWeek(applyStore, applyWeek);
      } catch (caught) {
        return `Nothing was saved. ${describeFailure(caught)}`;
      }
      setWeek((current) => (current.key !== applyingFor ? current : { ...current, ...weekPartsOf(fetched) }));
      if (fetched.status === "locked") return "This week was locked meanwhile, so nothing was saved.";
      if (shiftsSignatureOf(fetched.shifts.filter((shift) => teamIds.has(shift.staffId))) !== signature) {
        return "The roster changed since the suggestion, so nothing was saved. Suggest again to see changes for the roster as it is now.";
      }
      // Time off or availability approved since the suggestion was made
      const templateTimes = new Map(team.templates.map((template) => [template.templateId, template]));
      const clash = changes.find((change) => {
        if (change.kind === "remove" || change.templateId === null) return false;
        const template = templateTimes.get(change.templateId);
        if (!template) return true;
        return (
          timeOffOn(fetched.timeOff ?? [], change.staffId, change.date) !== null ||
          !shiftInsideAvailability(
            { staffId: change.staffId, date: change.date, startTime: template.startTime, endTime: template.endTime },
            fetched.availability ?? [],
          )
        );
      });
      if (clash) {
        return "Time off, availability or shifts changed since the suggestion, so nothing was saved. Suggest again.";
      }
      // New shifts go in before any are taken off, so a stop part way never leaves a day with fewer people on
      const ordered = [...changes].sort((left, right) => Number(left.kind === "remove") - Number(right.kind === "remove"));
      // Each save is refused (409) if its box changed after this check, so an edit another manager makes
      // meanwhile, such as a sick call, is never overwritten
      const savedStamps = new Map(fetched.shifts.map((shift) => [cellKey(shift.staffId, shift.date), shift.updatedAt]));
      let saved = 0;
      for (const change of ordered) {
        progress(saved, ordered.length);
        const key = cellKey(change.staffId, change.date);
        const stamp = savedStamps.get(key) ?? null;
        try {
          let result: RosterShiftView | undefined;
          if (change.kind === "remove" || change.templateId === null) {
            if (stamp !== null) await clearRosterShiftIfUnchanged(applyStore, applyWeek, change.date, change.staffId, stamp);
          } else {
            result = await assignRosterShiftIfUnchanged(applyStore, applyWeek, change.date, change.staffId, change.templateId, stamp);
          }
          setWeek((current) => {
            if (current.key !== applyingFor) return current;
            const others = current.shifts.filter((shift) => cellKey(shift.staffId, shift.date) !== key);
            return { ...current, shifts: result ? [...others, result] : others };
          });
          saved += 1;
        } catch (caught) {
          try {
            const again = await fetchRosterWeek(applyStore, applyWeek);
            setWeek((current) => (current.key !== applyingFor ? current : { ...current, ...weekPartsOf(again) }));
          } catch {
            // The message below is enough
          }
          return `Saved ${saved} of ${ordered.length} changes, then stopped: ${describeFailure(caught)}`;
        }
      }
      return saved === 1 ? "1 change saved." : `${saved} changes saved.`;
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
    subtitle = `${formatDuration(sumMinutes(workedShifts))} rostered at ${chosenStore.name}`;
  }

  const hasTeam = team.staff.length > 0;
  // A locked week refuses every change, so its cells, ticks and Fill are switched off
  const weekLocked = ready && week.lifecycle.status === "locked";
  const staffNames = new Map(team.staff.map((member) => [member.staffId, member.fullName]));
  const openingHours = chosenStore?.openingHours;

  // Paper shows what staff were sent once the week is published, so the wall and their phones agree
  const published = week.lifecycle.published;
  const printShifts = published ? published.shifts : shifts;
  const unpublishedCount = published ? publishedChanges(published.shifts, week.shifts).length : 0;
  function printRoster() {
    setPrintNote(weekKey);
    window.print();
  }

  // Cover per day, or nothing when the store has no opening hours yet.
  const coverByDate = new Map<string, { cover: DayCover; hours: DayOpeningHours | null }>();
  if (openingHours && ready) {
    for (const date of days) {
      const hours = hoursForDay(openingHours, date);
      const previousDate = addDays(date, -1);
      const cover = checkDayCover(
        hours,
        workedShifts.filter((shift) => shift.date === date),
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

  // Why Suggest cheapest roster can't run here, if it can't
  let suggestBlocked: { text: string; linkTo: string | null; linkText: string } | null = null;
  if (!storeCostable) {
    suggestBlocked = {
      text: "Suggestions need the store's award and state, so Eebra can price each shift.",
      linkTo: isOwner ? `/stores?store=${selectedStoreId}` : null,
      linkText: "Set them",
    };
  } else if (!openingHours) {
    suggestBlocked = {
      text: "Suggestions need opening hours, so Eebra knows how many people the store needs on.",
      linkTo: isOwner ? `/stores?store=${selectedStoreId}` : null,
      linkText: "Set opening hours",
    };
  } else if (days.every((date) => date <= today)) {
    suggestBlocked = { text: "Every day this week has started or passed, so there is nothing left to suggest.", linkTo: null, linkText: "" };
  }

  const suggestUseful = !suggestBlocked && problemDays.some((date) => date > today);

  // The cream band's wage cost card, and an amber box when the store or someone can't be costed
  let bandAside: ReactNode = null;
  if (phase === "ready" && canManage && chosenStore && ready && hasTeam) {
    if (!storeCostable) {
      bandAside = (
        <div className="rosterCostWarn">
          <p className="rosterCostWarnTitle">No wage costs yet</p>
          <p>
            {chosenStore.name} has no award and state set.{" "}
            {isOwner ? (
              <Link to={`/stores?store=${selectedStoreId}`}>Set them</Link>
            ) : (
              <>
                <OwnerContact ownerEmail={profile?.ownerEmail} task="to set the store's award and state" />.
              </>
            )}
          </p>
        </div>
      );
    } else if (rosterCost) {
      const shownReasons = notCosted.slice(0, NOT_COSTED_SHOWN);
      const hiddenCount = notCosted.length - shownReasons.length;
      // Paid whether or not they are rostered, so a week with few shifts can still cost money
      const unrosteredCents = rosterCost.people.reduce(
        (sum, person) => sum + (person.status === "costed" ? (person.result.guaranteedHoursShortfall?.cents ?? 0) : 0),
        0,
      );
      bandAside = (
        <>
          <div className="rosterCostCard">
            <p className="rosterCostCardLabel">Estimated wage cost</p>
            <p className="rosterCostCardTotal">{formatCents(rosterCost.weekCents)}</p>
            <p className="rosterCostCardSuper">Plus super {formatCents(rosterCost.superCents)}</p>
            {unrosteredCents > 0 && (
              <p className="rosterCostCardSuper">Includes {formatCents(unrosteredCents)} for guaranteed hours not on the roster</p>
            )}
          </div>
          {notCosted.length > 0 && (
            <div className="rosterCostWarn" role="status">
              <p className="rosterCostWarnTitle">
                {notCosted.length === 1 ? "1 person not costed" : `${notCosted.length} people not costed`}
              </p>
              <p>
                {shownReasons.join(". ")}
                {hiddenCount > 0 ? `, and ${hiddenCount} more` : ""}. <Link to={`/staff?store=${encodeURIComponent(selectedStoreId)}`}>Open staff</Link>
              </p>
            </div>
          )}
        </>
      );
    }
  }

  // The desktop tick box for the chip last tapped, if that shift still offers one
  let openTickBox: ReactNode = null;
  if (openTick && openTick.key === weekKey) {
    const shift = shiftByCell.get(openTick.cell);
    const member = shift && team.staff.find((row) => row.staffId === shift.staffId);
    const found = shift && member ? offersFor(member, shift) : null;
    // From the day off link, show only the day off box, even if the shift also has another tick
    const offers = found && openTick.dayOff
      ? found.rosteredDayOff ? { extraHours: null, schoolDay: null, rosteredDayOff: found.rosteredDayOff } : null
      : found;
    if (shift && member && offers) openTickBox = renderTickBox(member, shift, offers, "wideTick", () => setOpenTick(null));
  }

  // Desktop: how many shifts this week have a box to tick, so people know the arrowed chips open something
  const weekTickCount = team.staff.reduce((count, member) => {
    return (
      count +
      days.filter((date) => {
        const shift = shiftByCell.get(cellKey(member.staffId, date));
        const offers = shift ? offersFor(member, shift) : null;
        return !!offers && (offers.extraHours !== null || offers.schoolDay !== null);
      }).length
    );
  }, 0);
  // First time tips, one at a time, in the order a new manager meets them
  const phoneLayout = usePhoneLayout();

  // Shifts this week that fall on someone's rostered day off and still cost double time
  const dayOffShiftCount = shifts.filter((shift) => {
    if (shift.dayOffMoved) return false;
    const member = team.staff.find((row) => row.staffId === shift.staffId);
    return !!member && offersFor(member, shift)?.rosteredDayOff != null;
  }).length;

  // What to check this week, one pill each: a count and a colour, opened one at a time. The grid stays near the top.
  const weekPills: { id: WeekPanel; tone: "red" | "amber" | "teal"; words: string }[] = [];
  if (problemDays.length > 0) {
    weekPills.push({ id: "cover", tone: anyNobodyOn ? "red" : "amber", words: problemDays.length === 1 ? "1 day needs cover" : `${problemDays.length} days need cover` });
  }
  const ruleCount = groupRules(ruleWarnings, true).length;
  if (ruleCount > 0) {
    weekPills.push({
      id: "rules",
      tone: ruleWarnings.some((warning) => warning.severity === "mustFix") ? "red" : "amber",
      words: ruleCount === 1 ? "1 roster rule to check" : `${ruleCount} roster rules to check`,
    });
  }
  if (notices.length > 0) weekPills.push({ id: "costs", tone: "teal", words: notices.length === 1 ? "1 cost note" : `${notices.length} cost notes` });
  if (dayOffShiftCount + weekTickCount > 0) weekPills.push({ id: "ticks", tone: "teal", words: "Boxes you can tick" });
  // A pill that has nothing left to say closes itself
  const shownPanel = weekPanel !== null && ((weekPanel === "fill" && !weekLocked) || weekPills.some((pill) => pill.id === weekPanel)) ? weekPanel : null;
  // Closed for good, so it doesn't spring open again when the next gap appears
  useEffect(() => {
    if (ready && weekPanel !== null && shownPanel === null) setWeekPanel(null);
  }, [ready, weekPanel, shownPanel]);

  const canEditWeek = ready && hasTeam && !weekLocked;
  const tip = usePageTip(canManage ? profile : null, [
    { id: "rosterTapShift", when: canEditWeek },
    { id: "rosterFill", when: canEditWeek && fillPlans.standing.add.length + fillPlans.lastWeek.add.length > 0 },
    { id: "rosterSuggest", when: canEditWeek && suggestUseful },
    { id: "rosterPublish", when: canEditWeek && week.lifecycle.status === "draft" && shifts.length > 0 },
    { id: "rosterSickCall", when: canEditWeek && shifts.length > 0 },
    // Phones show every tick box under the day list already
    { id: "rosterCostChip", when: canEditWeek && !phoneLayout && weekTickCount > 0 },
  ]);
  const tipWords: Record<string, string> = {
    rosterTapShift: phoneLayout
      ? "Pick a shift beside each person to put them on, or pick another to change it"
      : "Click an empty box to add a shift, or click a shift to change its times or breaks, leave a note, clear it or record a sick call",
    rosterFill: "Fill the week puts everyone's standing shifts, or the shifts of the week before, into the empty boxes from tomorrow on. You see what goes in first, and nothing already on the roster is replaced",
    rosterSuggest:
      "Gaps in cover? Suggest cheapest roster fills them with the cheapest people who are free. You see every change, and the cost, before anything is saved",
    rosterPublish: "Staff only see this roster once you press Publish. Changes after that wait for Publish changes",
    rosterSickCall: `Someone can't come in? Tap their shift and pick "Called in sick"`,
    rosterCostChip: "A chip with an arrow on a shift opens a box under the grid, for things only you know, like extra hours agreed in writing",
  };

  // Phone: every tick box for the chosen day sits under the list, no tap needed
  // Shifts on someone's rostered day off share one short box
  const dayTickBoxes = team.staff.flatMap((member) => {
    const shift = shiftByCell.get(cellKey(member.staffId, day));
    const offers = shift ? offersFor(member, shift) : null;
    if (!shift || !offers || (offers.rosteredDayOff && !offers.extraHours && !offers.schoolDay)) return [];
    return [renderTickBox(member, shift, offers, "dayTick")];
  });
  const dayOffRows = team.staff.flatMap((member) => {
    const shift = shiftByCell.get(cellKey(member.staffId, day));
    const offers = shift ? offersFor(member, shift) : null;
    return shift && offers?.rosteredDayOff ? [{ member, shift, minimumHours: offers.rosteredDayOff.minimumHours }] : [];
  });
  // Notes about the whole week are in the pills at the top
  const dayNotices = notices.filter((notice) => notice.date === day);
  const dayRuleWarnings = ruleWarnings.filter((warning) => warning.date === day);

  function renderNoticeList(shown: typeof notices, withDates: boolean) {
    return (
      <ul className="rosterNotesList">
        {shown.map((notice, index) => (
          <li key={`${notice.staffId}|${notice.date ?? "week"}|${notice.kind}|${index}`}>
            <span className="rosterNotesWho">
              {notice.fullName}
              {withDates || notice.date === null
                ? `, ${notice.date === null ? "this week" : formatDay(notice.date, { weekday: "short", day: "numeric", month: "short" })}`
                : ""}
            </span>{" "}
            {notice.text}.
          </li>
        ))}
      </ul>
    );
  }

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
      ...workedShifts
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
    <AppFrame activeLabel="Roster" title="Roster" subtitle={subtitle} profile={profile} bandAside={bandAside}>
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

      {phase === "ready" && canManage && stores.length === 0 && <NoStoresYet isOwner={isOwner} ownerEmail={profile?.ownerEmail} why="Each store has its own roster." />}

      {phase === "ready" && canManage && stores.length > 0 && (
        <>
          <div className="pageToolbar">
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
                <button type="button" className="secondaryButton rosterThisWeek" onClick={() => moveWeek(-weekOffset)}>
                  This week
                </button>
              )}
              <Link className="linkButton" to={`/times?store=${selectedStoreId}&week=${weekStart}`}>
                Clock times
              </Link>
              {ready && hasTeam && (
                <button type="button" className="linkButton" disabled={printShifts.length === 0} onClick={printRoster}>
                  Print
                </button>
              )}
            </div>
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
                <Link className="primaryButton" to={`/staff?store=${encodeURIComponent(selectedStoreId)}`}>
                  Go to staff
                </Link>
              </p>
            </section>
          )}

          {ready && team.staff.length > 0 && team.templates.length === 0 && (
            <p className="bannerNotice">
              Save the shifts you use often on the <Link to={`/shifts?store=${selectedStoreId}`}>Shifts page</Link>, then pick them here. For a one-off, pick Other times in anyone's box.
            </p>
          )}

          {printNote === weekKey && unpublishedCount > 0 && (
            <p className="bannerNotice" role="status">
              The print is the published roster, the one staff see. {unpublishedCount === 1 ? "1 change" : `${unpublishedCount} changes`} on this page {unpublishedCount === 1 ? "isn't" : "aren't"} on
              it until you publish {unpublishedCount === 1 ? "it" : "them"}.
            </p>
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

          {ready && hasTeam && (
            <RosterPrint
              storeName={chosenStore?.name ?? ""}
              days={days}
              closedDays={new Set(openingHours ? days.filter((date) => openingHours[String(isoWeekday(date)) as WeekdayKey] === null) : [])}
              people={team.staff}
              shifts={printShifts}
              publishedOn={published ? new Date(published.at).toLocaleDateString("en-AU", { day: "numeric", month: "long" }) : null}
            />
          )}

          {ready && hasTeam && (
            <RosterStatusBar
              key={`status|${weekKey}`}
              storeId={selectedStoreId}
              weekStart={weekStart}
              today={today}
              lifecycle={week.lifecycle}
              shifts={week.shifts}
              staffNames={staffNames}
              noticeRuleFor={noticeRuleFor}
              typeLabelFor={(staffId) => {
                const type = team.staff.find((member) => member.staffId === staffId)?.employmentType;
                return type ? EMPLOYMENT_TYPE_LABELS[type].toLowerCase() : null;
              }}
              canUnlock={isOwner || profile?.adminAccess === true}
              onLifecycle={(next) =>
                setWeek((current) => (current.key !== weekKey ? current : { ...current, lifecycle: next }))
              }
              onReloaded={(fetched) =>
                setWeek((current) => (current.key !== weekKey ? current : { ...current, ...weekPartsOf(fetched) }))
              }
            />
          )}

          {ready && hasTeam && (
            <div className="weekStrip">
              {openingHours && problemDays.length === 0 && (
                <p className="weekStripGood">
                  <span className="weekStripDot weekStripDotGood" aria-hidden="true" />
                  Every open hour has enough staff
                </p>
              )}
              {weekPills.map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  className="weekStripPill"
                  aria-expanded={shownPanel === pill.id}
                  aria-controls="rosterWeekPanel"
                  onClick={() => setWeekPanel(shownPanel === pill.id ? null : pill.id)}
                >
                  <span className={`weekStripDot weekStripDot-${pill.tone}`} aria-hidden="true" />
                  {pill.words}
                </button>
              ))}
              {!weekLocked && (
                <div className="weekStripActions">
                  <button
                    type="button"
                    className="secondaryButton"
                    aria-expanded={shownPanel === "fill"}
                    aria-controls="rosterWeekPanel"
                    onClick={() => setWeekPanel(shownPanel === "fill" ? null : "fill")}
                  >
                    Fill the week
                  </button>
                  <RosterSuggest
                    key={`suggest|${weekKey}`}
                    storeId={selectedStoreId}
                    shiftsSignature={shiftsSignature}
                    buildInput={optimiserInputFor}
                    published={week.lifecycle.status === "published"}
                    blocked={suggestBlocked}
                    staffNames={staffNames}
                    templates={team.templates}
                    describeCover={(cover) => cover.gaps.map((gap) => describeGap(gap, cover.minStaff)).join(", ")}
                    busy={filling || busyCells.length > 0}
                    onApply={applySuggestion}
                  />
                </div>
              )}
              <div id="rosterWeekPanel" className="weekPanel" hidden={shownPanel === null}>
                {shownPanel === "cover" && (
                  <ul className="weekPanelList">
                    {groupSameGaps(
                      problemDays.flatMap((date) => {
                        const cover = coverByDate.get(date)?.cover;
                        return cover ? [{ date, minStaff: cover.minStaff, gaps: cover.gaps }] : [];
                      }),
                    ).map((group) => (
                      <li key={group.text}>
                        <span className="rosterCoverDay">{dayListWords(group.dates)}</span> {group.text}
                      </li>
                    ))}
                  </ul>
                )}
                {shownPanel === "rules" && renderRuleList(ruleWarnings, true)}
                {shownPanel === "costs" && renderNoticeList(notices, true)}
                {shownPanel === "ticks" && (
                  <>
                    {dayOffShiftCount > 0 && (
                      <p>
                        {dayOffShiftCount === 1 ? "1 shift falls" : `${dayOffShiftCount} shifts fall`} on someone's rostered day
                        off and {dayOffShiftCount === 1 ? "costs" : "cost"} double time. If they agreed to move it,{" "}
                        {phoneLayout ? "open that day and tick the box under the list" : 'click "Their day off" on the shift'}.
                      </p>
                    )}
                    {weekTickCount > 0 && (
                      <p>
                        {weekTickCount === 1 ? "1 shift has" : `${weekTickCount} shifts have`} a box to tick, for extra hours
                        agreed in writing or no school today.{" "}
                        {phoneLayout ? "It's under the list on that day" : "Click the chip with an arrow on the shift to open it"}.
                      </p>
                    )}
                  </>
                )}
                {shownPanel === "fill" && (
                  <RosterFill
                    source={fillSource}
                    onSource={setFillPicked}
                    plans={fillPlans}
                    staffNames={staffNames}
                    weekBefore={weekBeforeWords}
                    changedSince={fillChangedSince}
                    empty={{
                      standing: anyStandingShifts ? null : (
                        <>
                          Standing shifts are the shifts someone works every week. Nobody has any yet.{" "}
                          <Link to={`/staff?store=${encodeURIComponent(selectedStoreId)}&tab=standing`}>Set standing shifts</Link>
                        </>
                      ),
                      lastWeek: lastWeekShifts.length > 0 ? null : `Nobody is on the roster for ${weekBeforeWords}, so there is nothing to copy.`,
                    }}
                    busy={filling}
                    onFill={() => void fillWeek()}
                  />
                )}
              </div>
            </div>
          )}

          {fillResult && fillResultShown && (
            <div className="bannerNotice rosterFillDone">
              <p role="status">{fillResult.text}</p>
            </div>
          )}

          {ready && hasTeam && !openingHours && (
            <p className="bannerNotice">
              {chosenStore?.name ?? "This store"} has no opening hours yet, so gaps in cover can't be checked.{" "}
              {isOwner ? (
                <Link to={`/stores?store=${selectedStoreId}`}>Set opening hours</Link>
              ) : (
                <>
                  <OwnerContact ownerEmail={profile?.ownerEmail} task="to set opening hours" />.
                </>
              )}
            </p>
          )}

          {tip.tipId && <FirstTimeTip again={tip.again} onDismiss={tip.dismiss}>{tipWords[tip.tipId]}</FirstTimeTip>}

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
                    </tr>
                  </thead>
                  <tbody>
                    {team.staff.map((member) => (
                      <tr key={member.staffId}>
                        <th scope="row">
                          <span className="rosterRowName">{member.fullName}</span>
                          <HoursLine
                            minutes={sumMinutes(workedShifts.filter((shift) => shift.staffId === member.staffId))}
                            maxHours={member.maxWeeklyHours}
                          />
                          <span
                            className={`rosterRowCost${personWeekCost(member) === "Not costed" ? " rosterCostMissing" : ""}`}
                          >
                            {personWeekCost(member)}
                          </span>
                        </th>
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
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">
                        Day total
                        <span className="rosterFootWeek">Week {formatDuration(sumMinutes(workedShifts))}</span>
                      </th>
                      {days.map((date) => (
                        <td key={date}>
                          <span className="rosterFootHours">
                            {formatDuration(sumMinutes(workedShifts.filter((shift) => shift.date === date)))}
                          </span>
                          {rosterCost && storeCostable && <span>{formatCents(dayCents(date))}</span>}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                </table>
              </div>
              {openTickBox && (
                <div className="rosterWide rosterTickWide" ref={wideTickRef}>
                  {openTickBox}
                </div>
              )}
              <div className="rosterWide rosterTickWide rosterAbsenceSlot" ref={wideAbsenceRef}>
                {renderAbsenceBox("wideAbsence")}
                {renderShiftBox("wideBreaks")}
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
                  <span>{formatDuration(sumMinutes(workedShifts.filter((shift) => shift.date === day)))}</span>
                </div>
                {rosterCost && storeCostable && (
                  <p className="rosterDayCost">
                    {formatDay(day, { weekday: "long", day: "numeric", month: "long" })} costs{" "}
                    <strong>{formatCents(dayCents(day))}</strong>
                  </p>
                )}
                {renderDayTimeline(day)}
                {dayRuleWarnings.length > 0 && (
                  <div
                    className={`rosterNotes rosterNotesDay rosterRules${dayRuleWarnings.some((warning) => warning.severity === "mustFix") ? " rosterRulesMust" : ""}`}
                  >
                    <p className="rosterNotesTitle">Roster rules</p>
                    {renderRuleList(dayRuleWarnings, false)}
                  </div>
                )}
                {dayNotices.length > 0 && (
                  <div className="rosterNotes rosterNotesDay">
                    <p className="rosterNotesTitle">Cost notes</p>
                    {renderNoticeList(dayNotices, false)}
                  </div>
                )}
                <ul className="rosterDayList">
                  {team.staff.map((member) => {
                    const shift = shiftByCell.get(cellKey(member.staffId, day));
                    return (
                      <li key={member.staffId}>
                        <div className="rosterPerson">
                          <span className="rosterPersonName">{member.fullName}</span>
                          <HoursLine
                            minutes={sumMinutes(workedShifts.filter((row) => row.staffId === member.staffId))}
                            maxHours={member.maxWeeklyHours}
                          />
                          {personWeekCost(member) && (
                            <span
                              className={`rosterRowCost${personWeekCost(member) === "Not costed" ? " rosterCostMissing" : ""}`}
                            >
                              {personWeekCost(member) === "Not costed" ? "Not costed" : `${personWeekCost(member)} this week`}
                            </span>
                          )}
                        </div>
                        <div className="rosterPick">
                          {renderSelect(
                            member,
                            day,
                            `textField pickerSelect rosterSelect${
                              !shift
                                ? ""
                                : shift.absence
                                  ? " rosterSelectAbsent"
                                  : shift.period === "AM"
                                    ? " rosterSelectAm"
                                    : " rosterSelectPm"
                            }`,
                          )}
                          <span className="rosterTimes">
                            {shift?.absence ? (
                              <>
                                <s>{formatTimes(shift)}</s>
                                <span className="visuallyHidden">, not coming in</span>
                              </>
                            ) : shift ? (
                              formatTimes(shift)
                            ) : timeOffOn(week.timeOff, member.staffId, day) ? (
                              timeOffCellWords(timeOffOn(week.timeOff, member.staffId, day)!)
                            ) : isPersonDayOff(member, day) ? (
                              "Their rostered day off"
                            ) : (
                              ""
                            )}
                          </span>
                          {shift && !shift.absence && renderBreaks(shift)}
                          {shift && !shift.absence && coveringName(shift) && (
                            <span className="rosterCoveringFor">Covering for {coveringName(shift)}</span>
                          )}
                          {shift?.absence && renderAbsenceCost(member, shift)}
                          {shift?.absence && !weekLocked && !coverFor(shift) && (
                            <span className="rosterNeedsCover">Needs cover</span>
                          )}
                          {shift && !shift.absence && renderShiftCost(member, shift, false)}
                          {shift && renderRuleMark(member.staffId, day)}
                        </div>
                      </li>
                    );
                  })}
                </ul>
                <div className="rosterTickWide rosterAbsenceSlot" ref={narrowAbsenceRef}>
                  {absenceBox && absenceBox.cell.endsWith(`|${day}`) && renderAbsenceBox("dayAbsence")}
                  {shiftBox && shiftBox.cell.endsWith(`|${day}`) && renderShiftBox("dayBreaks")}
                </div>
                {dayTickBoxes.length > 0 && <div className="rosterDayTicks">{dayTickBoxes}</div>}
                {dayOffRows.length > 0 && (
                  <div className="rosterTickBox rosterDayOffBox">
                    <p className="rosterTickTitle">Rostered days off</p>
                    <p className="rosterTickIntro">
                      This is their rostered day off, so the shift costs double time, paid for at least{" "}
                      {dayOffRows[0]!.minimumHours} hours. Tick if they agreed to move it. To give them the day off, delete
                      the shift.
                    </p>
                    {dayOffRows.map(({ member, shift }) => {
                      const inputId = `dayOff-${shift.date}-${shift.staffId}`;
                      const busy = busyCells.includes(`${weekKey}|tick|${cellKey(shift.staffId, shift.date)}`);
                      return (
                        <label key={inputId} className="rosterTickLabel" htmlFor={inputId}>
                          <input
                            id={inputId}
                            type="checkbox"
                            checked={shift.dayOffMoved}
                            disabled={busy || weekLocked}
                            onChange={() => void saveTick(shift, { dayOffMoved: !shift.dayOffMoved })}
                          />
                          {member.fullName} agreed to move it
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}
    </AppFrame>
  );
}

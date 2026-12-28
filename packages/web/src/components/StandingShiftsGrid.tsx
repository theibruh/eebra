import { useEffect, useRef, useState } from "react";
import { formatClockTime, formatDuration } from "@eebra/core/shift-math";
import { FULL_TIME_WEEK_MINUTES } from "@eebra/core/constants";
import { WEEKDAY_NAMES } from "@eebra/core/roster-week";
import type { OpeningHours, WeekdayKey } from "@eebra/core/types";
import { OWNER_DECIDES_WORDS } from "@eebra/core/manager-access";
import type { AwardCode } from "@eebra/core/awards/award-types";
import { partTimeAgreedHoursMatter } from "@eebra/core/store-wage-settings";
import { standingAvailabilityNotes, type StandingAvailabilityNote } from "@eebra/core/standing-shifts";
import type { AvailabilityPattern } from "@eebra/core/staff-availability";
import { fetchStoreAvailability, updateStandingShifts, type ShiftTemplateView, type StaffView } from "../api-client";
import { dayLabel, localToday } from "../dates";
import { EMPLOYMENT_TYPE_LABELS } from "../employment-labels";
import "../pages/roster-page.css";
import "./standing-shifts-grid.css";

interface StandingShiftsGridProps {
  storeId: string;
  // Columns start on the store's first day of the roster week
  weekStartDay: number;
  openingHours: OpeningHours | null | undefined;
  staff: StaffView[];
  templates: ShiftTemplateView[];
  onSaved: (row: StaffView) => void;
  // Under Retail and Fast Food a part timer's standing shifts are their agreed hours (past them is
  // overtime). Under Restaurant and Hospitality they are guaranteed hours, a weekly floor.
  awardCode: AwardCode | null;
  // A manager's own row, which only the owner changes
  ownerDecides: (staffId: string) => boolean;
}

// A day pointing at a deleted template gets its own option, so it shows and can be cleared
const REMOVED = "removed";

function cellKey(staffId: string, dayKey: WeekdayKey): string {
  return `${staffId}|${dayKey}`;
}

function describeFailure(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function orderedDayKeys(weekStartDay: number): WeekdayKey[] {
  return Array.from({ length: 7 }, (_unused, offset) => String(((weekStartDay - 1 + offset) % 7) + 1) as WeekdayKey);
}

function dayName(dayKey: WeekdayKey): string {
  return WEEKDAY_NAMES[Number(dayKey) - 1] ?? "";
}

// Worded for a weekly habit: "Usual Saturday shift is outside the hours they said they can work"
function availabilityNoteWords(note: StandingAvailabilityNote, startOfSentence = true): string {
  const lead = note.fromDate ? `${startOfSentence ? "From" : "from"} ${dayLabel(note.fromDate)}, their usual` : startOfSentence ? "Usual" : "usual";
  return `${lead} ${dayName(note.dayKey)} shift is outside the hours they said they can work`;
}

const MUST_FIX_WORDS = "Part timers under this award only work inside their availability, so change it or agree new hours with them";

// Each person's usual week, a select per day, laid out like the roster grid. Phones show one day at a time.
// Every pick saves straight away. Saves for the same person run one after another, so none trips the server's change check.
export function StandingShiftsGrid({
  storeId,
  weekStartDay,
  openingHours,
  staff,
  templates,
  onSaved,
  awardCode,
  ownerDecides,
}: StandingShiftsGridProps) {
  // A store with no award yet keeps the agreed shifts wording, the stricter reading
  const agreedHoursMatter = awardCode === null || partTimeAgreedHoursMatter(awardCode);
  const dayKeys = orderedDayKeys(weekStartDay);
  const [chosenDay, setChosenDay] = useState<WeekdayKey>(dayKeys[0] ?? "1");
  // Picks still saving, shown straight away so the grid never jumps back
  const [pending, setPending] = useState<Record<string, string | null>>({});
  const [problem, setProblem] = useState("");
  const saveQueues = useRef(new Map<string, Promise<void>>());

  const templateById = new Map(templates.map((template) => [template.templateId, template]));

  // Approved availability (in force today and changes still to come), for the notes under each usual shift.
  // If it can't load, the grid still works and says the check was skipped.
  const [availability, setAvailability] = useState<AvailabilityPattern[] | null>(null);
  const [availabilityFailed, setAvailabilityFailed] = useState(false);
  useEffect(() => {
    let abandoned = false;
    fetchStoreAvailability(storeId, localToday())
      .then((changes) => {
        if (abandoned) return;
        setAvailability(
          changes
            .filter((change) => change.status === "approved")
            .map((change) => ({ staffId: change.staffId, effectiveFrom: change.effectiveFrom, days: change.days })),
        );
      })
      .catch(() => {
        if (!abandoned) setAvailabilityFailed(true);
      });
    return () => {
      abandoned = true;
    };
  }, [storeId]);

  function isClosed(dayKey: WeekdayKey): boolean {
    return !!openingHours && openingHours[dayKey] === null;
  }

  function valueFor(member: StaffView, dayKey: WeekdayKey): string | null {
    const key = cellKey(member.staffId, dayKey);
    return key in pending ? (pending[key] ?? null) : member.standingShifts[dayKey];
  }

  function pick(member: StaffView, dayKey: WeekdayKey, picked: string) {
    if (picked === REMOVED) return;
    const templateId = picked === "" ? null : picked;
    const key = cellKey(member.staffId, dayKey);
    setProblem("");
    setPending((current) => ({ ...current, [key]: templateId }));

    const previous = saveQueues.current.get(member.staffId) ?? Promise.resolve();
    const next = previous.then(async () => {
      try {
        onSaved(await updateStandingShifts(storeId, member.staffId, { [dayKey]: templateId }));
      } catch (caught) {
        setProblem(`${member.fullName}, ${dayName(dayKey)}: ${describeFailure(caught)}`);
      } finally {
        setPending((current) => {
          const rest = { ...current };
          delete rest[key];
          return rest;
        });
      }
    });
    saveQueues.current.set(member.staffId, next);
  }

  function weeklyMinutes(member: StaffView): number {
    return dayKeys.reduce((total, dayKey) => {
      const value = valueFor(member, dayKey);
      return total + (value ? (templateById.get(value)?.paidMinutes ?? 0) : 0);
    }, 0);
  }

  function personNote(member: StaffView) {
    const minutes = weeklyMinutes(member);
    const overMax = member.maxWeeklyHours !== null && minutes > Math.round(member.maxWeeklyHours * 60);
    const maxNote = overMax ? ` (over their ${member.maxWeeklyHours}h max)` : "";
    // For a part timer the standing shifts are their agreed shifts: the award's agreed hours each day
    if (member.employmentType === "partTime" && !agreedHoursMatter) {
      const fullTimeWeek = minutes >= FULL_TIME_WEEK_MINUTES;
      return (
        <span className={`standingNote${overMax || fullTimeWeek ? " standingNoteDiffers" : ""}`}>
          {minutes === 0 ? "Part time, no guaranteed hours yet" : `Part time, guaranteed ${formatDuration(minutes)} a week`}
          {fullTimeWeek ? " (38h or more is a full time week)" : maxNote}
        </span>
      );
    }
    if (member.employmentType === "partTime") {
      // 38 hours is a full time week under both awards, so a part timer's pattern must stay under it
      const fullTimeWeek = minutes >= FULL_TIME_WEEK_MINUTES;
      return (
        <span className={`standingNote${overMax || fullTimeWeek || minutes === 0 ? " standingNoteDiffers" : ""}`}>
          {minutes === 0 ? "Part time, no agreed shifts yet" : `Part time, agreed shifts ${formatDuration(minutes)} a week`}
          {fullTimeWeek ? " (38h or more is a full time week)" : maxNote}
        </span>
      );
    }
    const typeLabel = member.employmentType ? `${EMPLOYMENT_TYPE_LABELS[member.employmentType]}, ` : "";
    return (
      <span className={`standingNote${overMax ? " standingNoteDiffers" : ""}`}>
        {typeLabel}
        {formatDuration(minutes)} a week
        {maxNote}
      </span>
    );
  }

  function renderSelect(member: StaffView, dayKey: WeekdayKey, className: string) {
    const value = valueFor(member, dayKey);
    const removed = value !== null && !templateById.has(value);
    return (
      <select
        className={className}
        aria-label={`${member.fullName}, ${dayName(dayKey)}`}
        value={value === null ? "" : removed ? REMOVED : value}
        disabled={ownerDecides(member.staffId)}
        title={ownerDecides(member.staffId) ? OWNER_DECIDES_WORDS : undefined}
        onChange={(event) => pick(member, dayKey, event.target.value)}
      >
        <option value="">Off</option>
        {removed && <option value={REMOVED}>Shift removed</option>}
        {templates.map((template) => (
          <option key={template.templateId} value={template.templateId}>
            {template.name}
          </option>
        ))}
      </select>
    );
  }

  // Same look as the roster: a tinted block, a dashed Add box, or a warning when the template was deleted
  function renderBlock(member: StaffView, dayKey: WeekdayKey) {
    const value = valueFor(member, dayKey);
    const template = value ? templateById.get(value) : undefined;
    const busy = cellKey(member.staffId, dayKey) in pending;
    const tone = template
      ? template.period === "AM"
        ? "rosterBlockAm"
        : "rosterBlockPm"
      : value
        ? "standingBlockRemoved"
        : "rosterBlockAdd";
    return (
      <div className={`rosterBlock ${tone}${busy ? " rosterBlockBusy" : ""}${value ? " rosterBlockHasMore" : ""}`}>
        {/* Three dots so a filled cell reads as clickable, as on the roster. The select under it takes the click. */}
        {value && (
          <svg className="rosterBlockMore" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <circle cx="7" cy="2.5" r="1.4" fill="currentColor" />
            <circle cx="7" cy="7" r="1.4" fill="currentColor" />
            <circle cx="7" cy="11.5" r="1.4" fill="currentColor" />
          </svg>
        )}
        {template ? (
          <>
            <span className="rosterBlockName">{template.name}</span>
            <span className="rosterBlockTimes">
              {formatClockTime(template.startTime)} to {formatClockTime(template.endTime)}
            </span>
          </>
        ) : value ? (
          <span className="rosterBlockName">Shift removed</span>
        ) : (
          <span aria-hidden="true">+ Add</span>
        )}
        {renderSelect(member, dayKey, "pickerSelect rosterBlockSelect")}
      </div>
    );
  }

  // Worked out from the picks on screen, so a note appears or clears as soon as a cell changes
  const notes = availability
    ? standingAvailabilityNotes({
        today: localToday(),
        staff: staff.map((member) => ({
          staffId: member.staffId,
          employmentType: member.employmentType,
          standingShifts: Object.fromEntries(dayKeys.map((dayKey) => [dayKey, valueFor(member, dayKey)])) as StaffView["standingShifts"],
        })),
        templates: templateById,
        availability,
        awardCode,
      })
        // A usual shift on a closed day is never filled, so it needs no note. 
        .filter((note) => !isClosed(note.dayKey))
        // Person by person as the notes come, then in the grid's day order
        .sort(
          (left, right) =>
            staff.findIndex((member) => member.staffId === left.staffId) - staff.findIndex((member) => member.staffId === right.staffId) ||
            dayKeys.indexOf(left.dayKey) - dayKeys.indexOf(right.dayKey),
        )
    : [];
  const noteByCell = new Map(notes.map((note) => [cellKey(note.staffId, note.dayKey), note]));
  const nameById = new Map(staff.map((member) => [member.staffId, member.fullName]));
  const anyMustFix = notes.some((note) => note.severity === "mustFix");

  // A short line under the cell; the box above the grid gives the full words
  function renderCellNote(member: StaffView, dayKey: WeekdayKey) {
    const note = noteByCell.get(cellKey(member.staffId, dayKey));
    if (!note) return null;
    const className = `rosterRuleMark standingAvailabilityMark${note.severity === "mustFix" ? " rosterRuleMarkMust" : ""}`;
    return (
      <span className={className} title={availabilityNoteWords(note)}>
        {note.fromDate ? `Outside availability from ${dayLabel(note.fromDate)}` : "Outside availability"}
      </span>
    );
  }

  const chosenClosed = isClosed(chosenDay);
  const phoneRows = chosenClosed ? staff.filter((member) => valueFor(member, chosenDay) !== null) : staff;

  return (
    <>
      <p className="standingIntro">
        Pick each person's usual shift for each day. It saves as you go. Then Fill the week on the Roster page copies it in.
      </p>
      {staff.some((member) => member.employmentType === "partTime") && (
        <p className="standingIntro">
          {agreedHoursMatter
            ? "For part timers these are their agreed shifts: hours past them are costed as overtime unless the extra hours were agreed in writing."
            : "For part timers these are their guaranteed hours, paid each week even when not rostered. Hours rostered past them are paid at normal rates."}
        </p>
      )}

      {problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}

      {availabilityFailed && (
        <p className="standingIntro">Couldn't load approved availability, so usual shifts aren't checked against it right now.</p>
      )}

      {notes.length > 0 && (
        <div className={`rosterNotes rosterRules standingAvailabilityBox${anyMustFix ? " rosterRulesMust" : ""}`} role="status">
          <p className="rosterNotesTitle">
            {notes.length === 1 ? "1 usual shift is" : `${notes.length} usual shifts are`} outside approved availability
          </p>
          <ul className="rosterNotesList rosterRulesList">
            {notes.map((note) => (
              <li key={cellKey(note.staffId, note.dayKey)} className={note.severity === "mustFix" ? "rosterRuleMust" : "rosterRuleCheck"}>
                <span className="visuallyHidden">{note.severity === "mustFix" ? "Must fix: " : "Check: "}</span>
                <span className="rosterNotesWho">{nameById.get(note.staffId) ?? "Someone"}</span>: {availabilityNoteWords(note, false)}.
                {note.severity === "mustFix" && ` ${MUST_FIX_WORDS}.`}
              </li>
            ))}
          </ul>
          <p className="standingAvailabilityHint">Fill the week, on the Roster page, skips a usual shift on the days it falls outside their hours.</p>
        </div>
      )}

      <div className="rosterWide rosterGridScroller">
        <table className="rosterTable standingTable">
          <thead>
            <tr>
              <th scope="col">Staff</th>
              {dayKeys.map((dayKey) => (
                <th key={dayKey} scope="col">
                  <span className="rosterHeadDate">{dayName(dayKey).slice(0, 3)}</span>
                  {isClosed(dayKey) && <span className="rosterHeadNote">Closed</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {staff.map((member) => (
              <tr key={member.staffId}>
                <th scope="row">
                  <span className="standingName">{member.fullName}</span>
                  {personNote(member)}
                </th>
                {dayKeys.map((dayKey) => {
                  const closed = isClosed(dayKey);
                  // A standing shift saved before the day was marked closed still shows, so it can be cleared
                  return (
                    <td key={dayKey} className={closed ? "rosterCellClosed" : undefined}>
                      {closed && valueFor(member, dayKey) === null ? (
                        <span className="rosterClosedText">Closed</span>
                      ) : (
                        <>
                          {renderBlock(member, dayKey)}
                          {renderCellNote(member, dayKey)}
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="rosterNarrow">
        <div className="rosterDayTabs" role="group" aria-label="Day">
          {dayKeys.map((dayKey) => (
            <button
              key={dayKey}
              type="button"
              className="rosterDayTab"
              aria-pressed={dayKey === chosenDay}
              onClick={() => setChosenDay(dayKey)}
            >
              <span>{dayName(dayKey).slice(0, 3)}</span>
            </button>
          ))}
        </div>
        <div className="rosterDayHead">
          <h2>{dayName(chosenDay)}</h2>
        </div>
        {chosenClosed && <p className="rosterCoverLine">The store is closed on {dayName(chosenDay)}s</p>}
        <ul className="rosterDayList">
          {phoneRows.map((member) => {
            const value = valueFor(member, chosenDay);
            const template = value ? templateById.get(value) : undefined;
            const tint = template ? (template.period === "AM" ? " rosterSelectAm" : " rosterSelectPm") : "";
            return (
              <li key={member.staffId}>
                <div className="rosterPerson">
                  <span className="rosterPersonName">{member.fullName}</span>
                  {personNote(member)}
                </div>
                <div className="rosterPick">
                  {renderSelect(member, chosenDay, `textField pickerSelect rosterSelect${tint}`)}
                  <span className="rosterTimes">
                    {template ? `${formatClockTime(template.startTime)} to ${formatClockTime(template.endTime)}` : ""}
                  </span>
                  {renderCellNote(member, chosenDay)}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}

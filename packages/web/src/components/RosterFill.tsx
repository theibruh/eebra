import type { ReactNode } from "react";
import { fillSkipCounts, fillSkipWords, fillSkipsToName, FILL_SOURCES, type FillSource, type PlannedShift, type SkippedShift } from "@eebra/core/standing-shifts";
import { formatDay, shortClockTime } from "../format-day";
import "./roster-fill.css";

// The panel under "Fill the week" on the Roster page: pick where the shifts come from, see what goes in and who is
// left out, then fill. Nothing is saved before the button is pressed.

export interface FillPlan {
  add: PlannedShift[];
  skipped: SkippedShift[];
}

interface RosterFillProps {
  source: FillSource;
  onSource: (source: FillSource) => void;
  plans: Record<FillSource, FillPlan>;
  staffNames: ReadonlyMap<string, string>;
  templates: ReadonlyMap<string, { name: string; startTime: string; endTime: string }>;
  // The week before the one on screen, in words: "4 to 10 Jan"
  weekBefore: string;
  // The boxes ("date|staffId") whose shift has had its times or break changed on the Shifts page since the week before
  changedSince: ReadonlySet<string>;
  // Shown when that source has no shifts at all
  empty: Record<FillSource, ReactNode | null>;
  busy: boolean;
  onFill: () => void;
}

function count(howMany: number, one: string, many: string): string {
  return `${howMany} ${howMany === 1 ? one : many}`;
}

export function RosterFill({ source, onSource, plans, staffNames, templates, weekBefore, changedSince, empty, busy, onFill }: RosterFillProps) {
  const plan = plans[source];
  const skips = fillSkipsToName(plan.skipped);
  const nameOf = (staffId: string) => staffNames.get(staffId) ?? "Someone removed";
  const byPerson = new Map<string, PlannedShift[]>();
  for (const planned of plan.add) byPerson.set(planned.staffId, [...(byPerson.get(planned.staffId) ?? []), planned]);
  const people = [...byPerson].sort(([left], [right]) => nameOf(left).localeCompare(nameOf(right)));
  const sortedSkips = [...skips].sort((left, right) => left.date.localeCompare(right.date) || nameOf(left.staffId).localeCompare(nameOf(right.staffId)));
  const day = (date: string) => formatDay(date, { weekday: "short", day: "numeric", month: "short" });

  const shiftWords = (planned: PlannedShift) => {
    const template = templates.get(planned.templateId);
    const times = template ? ` ${shortClockTime(template.startTime)} to ${shortClockTime(template.endTime)}` : "";
    return `${formatDay(planned.date, { weekday: "short" })}${times}${source === "lastWeek" && changedSince.has(`${planned.date}|${planned.staffId}`) ? " (new times)" : ""}`;
  };

  return (
    <div className="rosterFill">
      <div className="rosterFillSources" role="group" aria-label="Fill the week from">
        {FILL_SOURCES.map((option) => (
          <button key={option} type="button" className="rosterFillSource" aria-pressed={source === option} disabled={busy} onClick={() => onSource(option)}>
            {option === "standing" ? "Standing shifts" : `Week before, ${weekBefore}`}
            <small>{plans[option].add.length === 0 ? "Nothing to add" : count(plans[option].add.length, "shift to add", "shifts to add")}</small>
          </button>
        ))}
      </div>
      <div className="weekPanelFill">
        <p>
          {empty[source] ??
            (plan.add.length > 0 ? (
              <>
                {source === "standing" ? "Puts people's usual shifts into" : `Copies the shifts of ${weekBefore} into`} <strong>{count(plan.add.length, "empty box", "empty boxes")}</strong> for{" "}
                {count(byPerson.size, "person", "people")}. Nothing already on the roster changes.
                {skips.length > 0 && ` It will skip ${fillSkipCounts(skips)}.`}
                {source === "lastWeek" && changedSince.size > 0 && ` ${count(changedSince.size, "shift was", "shifts were")} changed on the Shifts page since then, so the new times go in.`}
              </>
            ) : (
              <>
                {source === "standing" ? "Standing shifts have" : `The week of ${weekBefore} has`} nothing to add to this week
                {skips.length > 0 ? ` (${fillSkipCounts(skips)})` : ""}.
              </>
            ))}
        </p>
        {plan.add.length > 0 && (
          <button type="button" className="primaryButton" disabled={busy} onClick={onFill}>
            {busy ? "Filling" : `Fill ${count(plan.add.length, "shift", "shifts")}`}
          </button>
        )}
      </div>
      {people.length > 0 && (
        <details className="rosterFillSkips">
          <summary>See what goes in</summary>
          <ul>
            {people.map(([staffId, shifts]) => (
              <li key={staffId}>
                <strong>{nameOf(staffId)}</strong>: {shifts.map(shiftWords).join(", ")}
              </li>
            ))}
          </ul>
        </details>
      )}
      {sortedSkips.length > 0 && (
        <details className="rosterFillSkips">
          <summary>See who is left out and why</summary>
          <ul>
            {sortedSkips.map((skip) => (
              <li key={`${skip.date}|${skip.staffId}`}>
                <strong>{nameOf(skip.staffId)}</strong>, {day(skip.date)}: {fillSkipWords(skip)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

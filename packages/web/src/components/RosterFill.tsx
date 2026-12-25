import type { ReactNode } from "react";
import { fillSkipCounts, fillSkipWords, fillSkipsToName, FILL_SOURCES, type FillSource, type PlannedShift, type SkippedShift } from "@eebra/core/standing-shifts";
import { formatDay } from "../format-day";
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
  templateNames: ReadonlyMap<string, string>;
  // How many of last week's shifts have had their times changed on the Shifts page since
  newTimes: number;
  // Shown when that source has no shifts at all
  empty: Record<FillSource, ReactNode | null>;
  busy: boolean;
  onFill: () => void;
}

const SOURCE_LABELS: Record<FillSource, string> = { standing: "Standing shifts", lastWeek: "Last week" };

function count(howMany: number, one: string, many: string): string {
  return `${howMany} ${howMany === 1 ? one : many}`;
}

export function RosterFill({ source, onSource, plans, staffNames, templateNames, newTimes, empty, busy, onFill }: RosterFillProps) {
  const plan = plans[source];
  const skips = fillSkipsToName(plan.skipped);
  const nameOf = (staffId: string) => staffNames.get(staffId) ?? "Someone removed";
  const byPerson = new Map<string, PlannedShift[]>();
  for (const planned of plan.add) byPerson.set(planned.staffId, [...(byPerson.get(planned.staffId) ?? []), planned]);
  const people = [...byPerson].sort(([left], [right]) => nameOf(left).localeCompare(nameOf(right)));
  const sortedSkips = [...skips].sort((left, right) => left.date.localeCompare(right.date) || nameOf(left.staffId).localeCompare(nameOf(right.staffId)));
  const day = (date: string) => formatDay(date, { weekday: "short", day: "numeric", month: "short" });

  return (
    <div className="rosterFill">
      <div className="rosterFillSources" role="group" aria-label="Fill the week from">
        {FILL_SOURCES.map((option) => (
          <button key={option} type="button" className="rosterFillSource" aria-pressed={source === option} disabled={busy} onClick={() => onSource(option)}>
            {SOURCE_LABELS[option]}
            <small>{plans[option].add.length === 0 ? "Nothing to add" : count(plans[option].add.length, "shift to add", "shifts to add")}</small>
          </button>
        ))}
      </div>
      <div className="weekPanelFill">
        <p>
          {empty[source] ??
            (plan.add.length > 0 ? (
              <>
                {source === "standing" ? "Puts people's usual shifts into" : "Copies last week's shifts into"} <strong>{count(plan.add.length, "empty box", "empty boxes")}</strong> for{" "}
                {count(byPerson.size, "person", "people")}. Nothing already on the roster changes.
                {skips.length > 0 && ` It will skip ${fillSkipCounts(skips)}.`}
                {source === "lastWeek" && newTimes > 0 && ` ${count(newTimes, "shift has", "shifts have")} new times since last week, and the new times are used.`}
              </>
            ) : (
              <>
                {source === "standing" ? "Standing shifts have" : "Last week has"} nothing to add to this week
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
                <strong>{nameOf(staffId)}</strong>: {shifts.map((planned) => `${formatDay(planned.date, { weekday: "short" })} ${templateNames.get(planned.templateId) ?? ""}`.trim()).join(", ")}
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

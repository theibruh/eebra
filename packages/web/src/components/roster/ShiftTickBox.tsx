import { OWNER_DECIDES_WORDS } from "@eebra/core/manager-access";
import { formatDuration } from "@eebra/core/shift-math";
import { formatDay } from "../../dates";
import type { ShiftCost, ShiftTickOffers } from "@eebra/core/roster-cost";
import type { RosterShiftView, ShiftTickChange, StaffView } from "../../api-client";
import { formatCents, formatEngineHours } from "./roster-words";

interface ShiftTickBoxProps {
  member: StaffView;
  // Their own shift, so the owner sets the tick
  ownerDecides: boolean;
  shift: RosterShiftView;
  offers: ShiftTickOffers;
  // Keeps ids unique between the wide and phone views, which are both on the page
  idPrefix: string;
  cost: ShiftCost | undefined;
  busy: boolean;
  weekLocked: boolean;
  onTick: (change: ShiftTickChange) => void;
  onClose?: () => void;
}

// The box that explains a shift's tick and saves it.
export function ShiftTickBox({ member, ownerDecides, shift, offers, idPrefix, cost, busy, weekLocked, onTick, onClose }: ShiftTickBoxProps) {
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
    <div className="rosterTickBox">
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
          disabled={busy || weekLocked || ownerDecides}
          onChange={() => onTick(change)}
        />
        {label}
      </label>
      {ownerDecides && <p className="rosterAbsenceHint">{OWNER_DECIDES_WORDS}</p>}
      {cost && (
        <p className="rosterTickResult">
          Shift cost {formatCents(cost.totalCents + cost.addedCents)},{" "}
          {cost.overtimeHours > 0 ? `${formatEngineHours(cost.overtimeHours)} of overtime` : "no overtime"}
        </p>
      )}
    </div>
  );
}

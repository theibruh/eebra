import { formatDay } from "../../dates";
import { type RosterRuleLine, groupRules } from "./roster-words";
import type { RosterNotice } from "@eebra/core/roster-cost";

export function RosterRuleList({ shown, withDates }: { shown: RosterRuleLine[]; withDates: boolean }) {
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

// The wage engine's notes about people's shifts
export function CostNoticeList({ shown, withDates }: { shown: (RosterNotice & { fullName: string })[]; withDates: boolean }) {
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

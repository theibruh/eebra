import { formatClockTime, formatDuration } from "@eebra/core/shift-math";
import type { MyNotice } from "./api-client";
import { dayLabel, dayRangeLabel, weekRange } from "./dates";
import { shiftChangeWords } from "./shift-change-words";

export interface NoticeWords {
  title: string;
  lines: string[];
  to: string;
  // What opening it shows
  action: string;
}

const LEAVE_WORDS = { unavailable: "time off", annualLeave: "annual leave", personalLeave: "sick or carer's leave", other: "leave" } as const;

const TIME_WORDS = {
  changed: "Your manager changed your clock times",
  notWorked: "Your manager marked one of your clock ins as not worked",
  added: "Your manager added a shift you worked",
  finishSet: "Your manager set your finish time",
} as const;

const wrote = (note: string | null): string[] => (note ? [`Your manager wrote: ${note}`] : []);

// One piece of news in plain words. The person reading it is the one it is about.
export function noticeWords(notice: MyNotice): NoticeWords {
  switch (notice.kind) {
    case "timeOff": {
      const what = LEAVE_WORDS[notice.request];
      const title = notice.cancelled ? `Your ${what} was cancelled by a manager` : notice.added ? `Your manager put in ${what} for you` : `Your ${what} ${notice.approved ? "was approved" : "wasn't approved"}`;
      return { title, lines: [dayRangeLabel(notice.startDate, notice.endDate), ...wrote(notice.note)], to: "/my/requests", action: "See your time off" };
    }
    case "availability":
      return {
        title: notice.cancelled ? "A manager cancelled your availability change" : notice.added ? "Your manager changed the hours you can work" : `Your new availability ${notice.approved ? "was approved" : "wasn't approved"}`,
        lines: [`From ${dayLabel(notice.from)}`, ...wrote(notice.note)],
        to: "/my/availability",
        action: "See your availability",
      };
    case "rosterOut":
      return {
        title: `Your roster is out for ${weekRange(notice.weekStart)}`,
        lines: [`You have ${notice.shifts === 1 ? "1 shift" : `${notice.shifts} shifts`}, ${formatDuration(notice.minutes)}`],
        to: "/my",
        action: "See your shifts",
      };
    case "shiftsChanged": {
      const told = notice.changes.map((change) => {
        const words = shiftChangeWords({ ...change, kind: !change.before ? "added" : !change.after ? "removed" : "changed" });
        return `${dayLabel(change.date)}: ${words.now}${words.was ? `. ${words.was}` : ""}`;
      });
      return {
        title: told.length === 1 ? "One of your shifts changed" : `${told.length} of your shifts changed`,
        lines: told,
        to: "/my",
        action: notice.agree ? "Check it and say if you agree" : "See your shifts",
      };
    }
    case "offeredToYou":
      return {
        title: `${notice.fromName ?? "Someone"} offered you a shift`,
        lines: [`${dayLabel(notice.date)}, ${formatClockTime(notice.startTime)} to ${formatClockTime(notice.endTime)}`],
        to: "/my",
        action: "Answer on My shifts",
      };
    case "notYours":
      return { title: "You didn't get the shift you asked for", lines: [dayLabel(notice.date)], to: "/my", action: "See your shifts" };
    case "offerClosed":
      return { title: "Your manager said no to giving your shift away", lines: [`${dayLabel(notice.date)}. It's still yours`], to: "/my", action: "See your shifts" };
    case "saidNo":
      return { title: `${notice.toName ?? "The person you asked"} can't take your shift`, lines: [`${dayLabel(notice.date)}. It's still yours`], to: "/my", action: "See your shifts" };
    case "timesChanged":
      return {
        title: TIME_WORDS[notice.what],
        lines: [dayLabel(notice.date)],
        to: "/my",
        action: "See your hours",
      };
  }
}

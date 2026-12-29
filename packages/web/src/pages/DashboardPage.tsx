import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { addDays } from "@eebra/core/roster-week";
import { formatClockTime, formatDuration } from "@eebra/core/shift-math";
import { timeWords } from "@eebra/core/clock-inbox";
import type { OnNow } from "@eebra/core/on-now";
import { dayListWords, describeGap } from "@eebra/core/cover-words";
import { collectAttention, groupAttention, ruleGroupWords, storesWithoutKiosk, type AttentionItem, type AttentionStoreInput, type StoreAttention } from "@eebra/core/attention";
import { AppFrame } from "../components/AppFrame";
import { BillingReminder } from "../components/BillingReminder";
import { NoStoresYet } from "../components/NoStoresYet";
import { CallLink } from "../components/CallLink";
import { OwnerContact } from "../components/OwnerContact";
import { GettingStartedCard } from "../components/GettingStarted";
import { useFirstTip } from "../hooks/use-first-tip";
import { fetchAttention, fetchWhoAmI, type WhoAmIPayload } from "../api-client";
import "./dashboard-page.css";

type LoadPhase = "loading" | "ready" | "failed";

// Today on this device's clock as YYYY-MM-DD
function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function formatDay(calendarDate: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-AU", { ...options, timeZone: "UTC" }).format(
    new Date(`${calendarDate}T00:00:00Z`),
  );
}

// "14 to 20 Dec", or "28 Dec to 3 Jan" across a month end
function weekRange(weekStart: string): string {
  const weekEnd = addDays(weekStart, 6);
  const sameMonth = weekStart.slice(0, 7) === weekEnd.slice(0, 7);
  const first = formatDay(weekStart, sameMonth ? { day: "numeric" } : { day: "numeric", month: "short" });
  return `${first} to ${formatDay(weekEnd, { day: "numeric", month: "short" })}`;
}

// Up to three names in full, then a count, so a long list never fills the card
function describeNames(fullNames: string[]): string {
  if (fullNames.length > 3) return `${fullNames.length} staff`;
  if (fullNames.length === 1) return fullNames[0] ?? "";
  return `${fullNames.slice(0, -1).join(", ")} and ${fullNames[fullNames.length - 1]}`;
}

interface AttentionLine {
  key: string;
  dot: string;
  text: string;
  detail: string;
  // Null means the person can't fix it themselves, so the line is plain text
  to: string | null;
  goWords: string;
}

function rosterLink(storeId: string, param: "day" | "week", date: string): string {
  return `/roster?store=${encodeURIComponent(storeId)}&${param}=${date}`;
}

function toLine(storeId: string, item: AttentionItem, isOwner: boolean): AttentionLine {
  switch (item.kind) {
    case "cover":
      return {
        key: `cover|${item.dates[0]}`,
        dot: item.level === "none" ? "attentionDotNone" : "attentionDotShort",
        text: item.gaps.map((gap) => describeGap(gap, item.minStaff)).join(", "),
        detail: dayListWords(item.dates),
        to: rosterLink(storeId, "day", item.dates[0] ?? item.weekStart),
        goWords: "Open roster",
      };
    case "overHours":
      return {
        key: `over|${item.weekStart}|${item.staffId}`,
        dot: "attentionDotOver",
        text: `${item.fullName} is ${formatDuration(item.paidMinutes - item.maxWeeklyHours * 60)} over their ${
          item.maxWeeklyHours
        }h limit`,
        detail: `Week of ${formatDay(item.weekStart, { day: "numeric", month: "short" })}`,
        to: rosterLink(storeId, "week", item.weekStart),
        goWords: "Open roster",
      };
    case "noStaff":
      return {
        key: "noStaff",
        dot: "attentionDotSetup",
        text: "No staff added yet",
        detail: "Add them to start rostering",
        to: `/staff?store=${encodeURIComponent(storeId)}`,
        goWords: "Add staff",
      };
    case "noOpeningHours":
      return {
        key: "hours",
        dot: "attentionDotSetup",
        text: "Opening hours aren't set, so cover can't be checked",
        // Only owners can edit stores
        detail: isOwner ? "" : "to set them",
        to: isOwner ? `/stores?store=${encodeURIComponent(storeId)}` : null,
        goWords: "Set hours",
      };
    case "noEmploymentType":
      return {
        key: "untyped",
        dot: "attentionDotSetup",
        text: `${describeNames(item.fullNames)} ${item.fullNames.length === 1 ? "has" : "have"} no employment type`,
        detail: "Needed for pay rates",
        // Owners and managers can both edit staff
        to: `/staff?store=${encodeURIComponent(storeId)}`,
        goWords: "Open staff",
      };
    case "noAward":
      return {
        key: "award",
        dot: "attentionDotSetup",
        text: "Award and state aren't set, so wages can't be worked out",
        // Only owners can edit stores
        detail: isOwner ? "" : "to set them",
        to: isOwner ? `/stores?store=${encodeURIComponent(storeId)}` : null,
        goWords: "Set award",
      };
    case "noClassification":
      return {
        key: "level",
        dot: "attentionDotSetup",
        text: `${describeNames(item.fullNames)} ${item.fullNames.length === 1 ? "has" : "have"} no classification level`,
        detail: "Needed for pay rates",
        to: `/staff?store=${encodeURIComponent(storeId)}`,
        goWords: "Open staff",
      };
    case "noStartDate":
      return {
        key: "startDate",
        dot: "attentionDotSetup",
        text: `${describeNames(item.fullNames)} ${item.fullNames.length === 1 ? "has" : "have"} no start date`,
        detail: "Aged 18 to 20 earn more after 6 months",
        to: `/staff?store=${encodeURIComponent(storeId)}`,
        goWords: "Open staff",
      };
    case "noAgreedShifts":
      return {
        key: "agreed",
        dot: "attentionDotSetup",
        text: `${describeNames(item.fullNames)} ${item.fullNames.length === 1 ? "is a part timer" : "are part timers"} with no agreed shifts`,
        detail: "Every hour is costed as overtime until they're set",
        to: `/staff?store=${encodeURIComponent(storeId)}&tab=standing`,
        goWords: "Set agreed shifts",
      };
    case "noGuaranteedHours":
      return {
        key: "guaranteed",
        dot: "attentionDotSetup",
        text: `${describeNames(item.fullNames)} ${item.fullNames.length === 1 ? "is a part timer" : "are part timers"} with no guaranteed hours`,
        detail: "The award needs them agreed in writing. Add them as standing shifts",
        to: `/staff?store=${encodeURIComponent(storeId)}&tab=standing`,
        goWords: "Set guaranteed hours",
      };
    case "partTimeFullWeek":
      return {
        key: "fullWeek",
        dot: "attentionDotSetup",
        text: `${describeNames(item.fullNames)} ${item.fullNames.length === 1 ? "is a part timer" : "are part timers"} with standing shifts of 38h or more`,
        detail: "That is a full time week. Change their type to full time, or take a shift off",
        to: `/staff?store=${encodeURIComponent(storeId)}&tab=standing`,
        goWords: "Open standing shifts",
      };
    case "payChange": {
      const { change, past } = item;
      const day = formatDay(change.date, { weekday: "short", day: "numeric", month: "short" });
      const why = {
        birthday: `${past ? "turned" : "turns"} ${change.age} on ${day}`,
        sixMonths: `${past ? "passed" : "passes"} 6 months in the job on ${day}`,
        apprenticeStart: `${past ? "started" : "starts"} their apprenticeship on ${day}`,
        apprentice: `${past ? "moved" : "moves"} to a new stage of the apprenticeship on ${day}`,
        apprenticeEnd: `${past ? "finished" : "finishes"} their apprenticeship on ${day}`,
      }[change.reason];
      const finished = change.reason === "apprenticeEnd";
      const rate = finished
        ? `${past ? "is" : "will be"} ${hourly(change.toCents)} an hour, the rate for their level`
        : `${past ? "went" : "goes"} from ${hourly(change.fromCents)} to ${hourly(change.toCents)} an hour`;
      const casual = change.casualCents === null ? "" : `, or ${hourly(change.casualCents)} with casual loading`;
      return {
        key: `pay|${change.staffId}|${change.date}`,
        dot: "attentionDotSetup",
        text: `${change.fullName} ${why}, so their base rate ${rate}${casual}`,
        detail: finished
          ? "Check their level and pay details in Staff, then update your payroll software"
          : "Eebra's costs change by themselves, but your payroll software may need updating",
        to: `/staff?store=${encodeURIComponent(storeId)}`,
        goWords: "Open staff",
      };
    }
    case "certificate":
      return {
        key: `certificate|${item.staffId}|${item.name}`,
        dot: item.ranOut ? "attentionDotNone" : "attentionDotShort",
        text: `${item.fullName}: ${item.name} ${item.ranOut ? "ran out on" : "is valid until"} ${formatDay(item.expiresOn, { day: "numeric", month: "short", year: "numeric" })}`,
        detail: "Put the new date on their Staff page once they've renewed it",
        to: `/staff?person=${encodeURIComponent(item.staffId)}&at=${encodeURIComponent(storeId)}`,
        goWords: `Open ${item.fullName.split(" ")[0]}`,
      };
    case "rosterRule":
      // Red for a rule the award says must not be broken, amber for one that can be fine by agreement
      return {
        key: `rule|${item.weekStart}|${item.staffId}|${item.date ?? "week"}|${item.rule}`,
        dot: item.severity === "mustFix" ? "attentionDotNone" : "attentionDotShort",
        text: `${item.fullName}: ${item.text}`,
        detail: `${item.rule === "timeOff" ? "Time off clash" : item.rule === "outsideAvailability" ? "Outside availability" : "Roster rule"} · ${
          item.date === null
            ? `Week of ${formatDay(item.weekStart, { day: "numeric", month: "short" })}`
            : formatDay(item.date, { weekday: "short", day: "numeric", month: "short" })
        }`,
        to: item.date === null ? rosterLink(storeId, "week", item.weekStart) : rosterLink(storeId, "day", item.date),
        goWords: "Open roster",
      };
    case "notPublished":
      return {
        key: `publish|${item.weekStart}`,
        dot: "attentionDotShort",
        text: "Roster isn't published yet, so staff can't see it",
        detail: `Week of ${formatDay(item.weekStart, { day: "numeric", month: "short" })}`,
        to: rosterLink(storeId, "week", item.weekStart),
        goWords: "Open roster",
      };
    case "unpublishedChanges":
      return {
        key: `changes|${item.weekStart}`,
        dot: "attentionDotShort",
        text: `${item.count === 1 ? "1 roster change isn't" : `${item.count} roster changes aren't`} published yet`,
        detail: `Week of ${formatDay(item.weekStart, { day: "numeric", month: "short" })}`,
        to: rosterLink(storeId, "week", item.weekStart),
        goWords: "Open roster",
      };
    case "pendingRequests":
      return {
        key: "requests",
        dot: "attentionDotShort",
        text: `${item.count === 1 ? "1 time off request is" : `${item.count} time off requests are`} waiting for an answer`,
        detail: item.shortNoticeCount > 0 ? `${item.shortNoticeCount} gave short notice, so approving needs a reason` : "",
        to: `/requests?store=${encodeURIComponent(storeId)}`,
        goWords: "Open requests",
      };
    case "pendingShiftAsks":
      return {
        key: "shiftAsks",
        dot: "attentionDotShort",
        text: `Someone asked for ${item.count === 1 ? "a shift" : `${item.count} shifts`} that ${item.count === 1 ? "needs" : "need"} a person`,
        detail: "Pick who gets it. Nothing on the roster moves until you do",
        to: `/open-shifts?store=${encodeURIComponent(storeId)}`,
        goWords: "Open shifts",
      };
    case "pendingAvailability":
      return {
        key: "availability",
        dot: "attentionDotShort",
        text: `${item.count === 1 ? "1 availability change is" : `${item.count} availability changes are`} waiting for an answer`,
        detail: item.shortNoticeCount > 0 ? `${item.shortNoticeCount} gave short notice, so approving needs a reason` : "",
        to: `/availability?store=${encodeURIComponent(storeId)}`,
        goWords: "Open availability",
      };
    case "pendingClockDecisions":
      return {
        key: "clockDecisions",
        dot: "attentionDotShort",
        text: `${item.count === 1 ? "1 clock in question" : `${item.count} clock in questions`} to answer`,
        detail: "Early starts, late finishes, missed meal breaks, clock ins with no shift or a missing clock out",
        to: `/inbox?store=${encodeURIComponent(storeId)}`,
        goWords: "Open inbox",
      };
    case "removedStaffShifts":
      return {
        key: `removed|${item.weekStart}`,
        dot: "attentionDotSetup",
        text: `${item.count === 1 ? "1 shift belongs" : `${item.count} shifts belong`} to removed staff`,
        detail: `Week of ${formatDay(item.weekStart, { day: "numeric", month: "short" })}`,
        to: rosterLink(storeId, "week", item.weekStart),
        goWords: "Open roster",
      };
  }
}

function hourly(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

// Each person once, so "Ann, Bob and 3 more" is people and not shifts
function groupNames(items: readonly { staffId: string; fullName: string }[]): string {
  const names = [...new Map(items.map((item) => [item.staffId, item.fullName])).values()];
  return names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

interface AttentionGroupProps {
  title: string;
  storeId: string;
  items: AttentionItem[];
  isOwner: boolean;
  ownerEmail: string | null;
}

function AttentionGroup({ title, storeId, items, isOwner, ownerEmail }: AttentionGroupProps) {
  if (items.length === 0) return null;
  const attentionLine = (item: AttentionItem) => {
    const line = toLine(storeId, item, isOwner);
    if (line.to === null) {
      return (
        <div key={line.key} className="attentionRow">
          <span className={`attentionDot ${line.dot}`} aria-hidden="true" />
          <span className="attentionText">
            {line.text}
            <small>
              <OwnerContact ownerEmail={ownerEmail} task={line.detail} />
            </small>
          </span>
        </div>
      );
    }
    return (
      <Link key={line.key} className="attentionRow" to={line.to}>
        <span className={`attentionDot ${line.dot}`} aria-hidden="true" />
        <span className="attentionText">
          {line.text}
          {line.detail && <small>{line.detail}</small>}
        </span>
        <span className="attentionGo">
          <span className="attentionGoWords">{line.goWords} </span>›
        </span>
      </Link>
    );
  };
  return (
    <>
      <h3 className="attentionGroup">{title}</h3>
      {groupAttention(items).map((group) =>
        group.together ? (
          <details key={`group|${group.rule}`} className="attentionTogether">
            <summary className="attentionRow">
              <span className={`attentionDot ${group.mustFix ? "attentionDotNone" : "attentionDotShort"}`} aria-hidden="true" />
              <span className="attentionText">
                {ruleGroupWords(group.rule)}
                <small>{groupNames(group.items)}</small>
              </span>
              <span className="attentionGo">
                <span className="attentionGoWords attentionGoShut">Show </span>
                <span className="attentionGoWords attentionGoOpen">Hide </span>
                {group.items.length}
              </span>
            </summary>
            {group.items.map((item) => attentionLine(item))}
          </details>
        ) : (
          attentionLine(group.item)
        ),
      )}
    </>
  );
}

// Who is at the store, and who to ring. Quiet when the store is empty and nobody is missing.
function OnNowBox({ now }: { now: OnNow }) {
  if (now.in.length === 0 && now.late.length === 0) return null;
  return (
    <div className="onNow">
      <p className="onNowTitle">
        On now <span>at {timeWords(now.timeZone, now.at)}</span>
      </p>
      {now.in.length === 0 ? (
        <p className="onNowNobody">Nobody is clocked in</p>
      ) : (
        <ul className="onNowPeople">
          {now.in.map((person) => (
            <li key={person.staffId}>
              {person.fullName} <small>{person.onBreak ? "on a break" : `since ${timeWords(now.timeZone, person.since)}`}</small>
            </li>
          ))}
        </ul>
      )}
      {now.late.map((person) => (
        <p key={person.staffId} className="onNowLate">
          <span className="attentionDot attentionDotShort" aria-hidden="true" />
          <span>
            {person.fullName} {person.finished ? "didn't clock in for" : "hasn't clocked in for"} the {formatClockTime(person.startTime)} start
          </span>
          {person.phone && !person.finished && <CallLink phone={person.phone} name={person.fullName} />}
        </p>
      ))}
    </div>
  );
}

interface StoreCardProps {
  store: StoreAttention;
  isOwner: boolean;
  ownerEmail: string | null;
}

function StoreCard({ store, isOwner, ownerEmail }: StoreCardProps) {
  return (
    <section className="attentionCard" aria-label={store.name}>
      <div className="attentionCardHead">
        <h2>{store.name}</h2>
        <span className={`attentionPill${store.total === 0 ? " attentionPillClear" : ""}`}>
          {store.total === 0 ? "All clear" : store.total === 1 ? "1 thing" : `${store.total} things`}
        </span>
      </div>
      {store.onNow && <OnNowBox now={store.onNow} />}
      {store.total === 0 ? (
        <p className="attentionClearRow">Every open day this week and next has enough people, no roster rules to check, and the rosters are published</p>
      ) : (
        <>
          <AttentionGroup title="Waiting for you" storeId={store.storeId} items={store.requests} isOwner={isOwner} ownerEmail={ownerEmail} />
          <AttentionGroup
            title={`This week, ${weekRange(store.thisWeekStart)}`}
            storeId={store.storeId}
            items={store.thisWeek}
            isOwner={isOwner}
            ownerEmail={ownerEmail}
          />
          <AttentionGroup
            title={`Next week, ${weekRange(store.nextWeekStart)}`}
            storeId={store.storeId}
            items={store.nextWeek}
            isOwner={isOwner}
            ownerEmail={ownerEmail}
          />
          <AttentionGroup title="Certificates" storeId={store.storeId} items={store.certificates} isOwner={isOwner} ownerEmail={ownerEmail} />
          <AttentionGroup title="Setup" storeId={store.storeId} items={store.setup} isOwner={isOwner} ownerEmail={ownerEmail} />
        </>
      )}
      <AttentionGroup title="Pay rates that change" storeId={store.storeId} items={store.pay} isOwner={isOwner} ownerEmail={ownerEmail} />
    </section>
  );
}

export function DashboardPage() {
  const [loadPhase, setLoadPhase] = useState<LoadPhase>("loading");
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [stores, setStores] = useState<StoreAttention[]>([]);
  // The raw answer, which the owner's Get started checklist reads
  const [rawStores, setRawStores] = useState<AttentionStoreInput[]>([]);
  const [failureText, setFailureText] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);

  useEffect(() => {
    let abandoned = false;
    setLoadPhase("loading");
    const today = localToday();
    Promise.all([fetchWhoAmI(), fetchAttention(today)])
      .then(([who, attention]) => {
        if (abandoned) return;
        setProfile(who);
        setStores(attention.stores.map((store) => collectAttention(store, today)));
        setRawStores(attention.stores);
        setLoadPhase("ready");
      })
      .catch((caught: unknown) => {
        if (abandoned) return;
        setFailureText(caught instanceof Error ? caught.message : "Something went wrong.");
        setLoadPhase("failed");
      });
    return () => {
      abandoned = true;
    };
  }, [attemptCount]);

  // Coming back to the page after a minute or more reads it again quietly, so who is on now is never an hour old
  const readAt = useRef(Date.now());
  useEffect(() => {
    let abandoned = false;
    function comeBack() {
      if (document.visibilityState !== "visible" || loadPhase !== "ready" || Date.now() - readAt.current < 60_000) return;
      readAt.current = Date.now();
      const today = localToday();
      fetchAttention(today)
        .then((attention) => {
          if (abandoned) return;
          setStores(attention.stores.map((store) => collectAttention(store, today)));
          setRawStores(attention.stores);
        })
        // The page still shows what it had, with the time it was read
        .catch(() => undefined);
    }
    document.addEventListener("visibilitychange", comeBack);
    return () => {
      abandoned = true;
      document.removeEventListener("visibilitychange", comeBack);
    };
  }, [loadPhase]);

  const total = stores.reduce((sum, store) => sum + store.total, 0);

  // Owners only, until they finish or hide it. The server leaves out the setup facts once it is seen,
  // so a store without them means the checklist is done on another device.
  const isOwner = profile?.role === "owner";
  const checklist = useFirstTip(loadPhase === "ready" && isOwner ? profile : null, [
    { id: "gettingStarted", when: rawStores.every((store) => store.setup !== undefined) },
  ]);
  const showChecklist = checklist.tipId === "gettingStarted";

  // Its own call, so it can sit beside the checklist. Not now is remembered on the login, like a tip.
  const noKiosk = storesWithoutKiosk(rawStores);
  const firstNoKiosk = noKiosk[0];
  const kioskOffer = useFirstTip(loadPhase === "ready" ? profile : null, [{ id: "dashboardKiosk", when: firstNoKiosk !== undefined }]);

  // The header line stays quiet while loading, so the page only says "Loading" once, in the body
  const brandNew = loadPhase === "ready" && stores.length === 0 && isOwner;
  let subtitle = brandNew ? "Set up your store, then build your first roster" : "";
  if (loadPhase === "ready" && stores.length > 0) {
    const where = stores.length === 1 ? "this week and next" : "across your stores, this week and next";
    subtitle = total === 0 ? "Nothing needs attention" : `${total === 1 ? "1 thing" : `${total} things`} ${where}`;
  }

  return (
    <AppFrame activeLabel="Dashboard" title={brandNew ? "Welcome to Eebra" : "Needs attention"} subtitle={subtitle} profile={profile}>
      {profile?.billing && <BillingReminder billing={profile.billing} />}
      {loadPhase === "loading" && <p>Loading your stores</p>}

      {loadPhase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load what needs attention</h2>
          <p>{failureText}</p>
          <button type="button" className="secondaryButton" onClick={() => setAttemptCount((n) => n + 1)}>
            Try again
          </button>
        </section>
      )}

      {showChecklist && <GettingStartedCard stores={rawStores} onHide={checklist.dismiss} />}

      {kioskOffer.tipId === "dashboardKiosk" && firstNoKiosk && (
        <section className="kioskOffer">
          <div>
            <h2 className="cardTitle">Set up a clock in tablet</h2>
            <p>
              {noKiosk.length === 1 ? `${firstNoKiosk.name} has` : `${noKiosk.length} stores have`} nowhere for staff to clock in yet. Any iPad or Android tablet on the wall will do.
            </p>
          </div>
          <div className="kioskOfferButtons">
            <Link className="primaryButton" to={`/kiosks?store=${encodeURIComponent(firstNoKiosk.storeId)}`}>
              Set it up
            </Link>
            <button type="button" className="linkButton" onClick={kioskOffer.dismiss}>
              Not now
            </button>
          </div>
        </section>
      )}

      {loadPhase === "ready" && stores.length === 0 && !showChecklist && (
        <NoStoresYet isOwner={isOwner} ownerEmail={profile?.ownerEmail} why="Once a store has staff, shifts and opening hours, anything that needs fixing shows here." />
      )}

      {loadPhase === "ready" && stores.length > 0 && (
        <div className="attentionList">
          {stores.map((store) => (
            <StoreCard
              key={store.storeId}
              store={store}
              isOwner={profile?.role === "owner"}
              ownerEmail={profile?.ownerEmail ?? null}
            />
          ))}
        </div>
      )}
    </AppFrame>
  );
}

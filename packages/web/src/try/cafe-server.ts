import { checkDayCover } from "@eebra/core/cover-check";
import { publishedChanges, toPublishedShift } from "@eebra/core/roster-lifecycle";
import { addDays, weekDates } from "@eebra/core/roster-week";
import { measureShift } from "@eebra/core/shift-math";
import { planLastWeekCopy, planStandingFill } from "@eebra/core/standing-shifts";
import recorded from "./cafe-data.json?raw";
import { RealDate, TIME_NOW, TODAY } from "./made-up-browser";

// The pretend server behind the try it version. It starts from what the real API answered for the made up cafe
// (cafe-data.json), and keeps roster changes in memory until the page closes. Every price, rule and plan is worked out by
// the app's own code.

// Recorded answers have no types of their own
type Loose = any;

const saved = JSON.parse(recorded) as Record<string, Loose>;
const NOT_HERE = "This is the try it version, so that part is switched off. Everything on the Roster page works";
const OWNER = "alex@cornercafe.example";

export const STORE_ID: string = saved["/stores"].stores[0].storeId;
// The week with three things to fix
export const WEEK = "2027-01-25";
const SATURDAY = "2027-01-30";
const SUNDAY = "2027-01-31";

const reply = (status: number, body?: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = () => reply(409, { error: NOT_HERE });

let ticks = 0;
// Never the same twice, as each saved change needs its own time
const stamp = () => new Date(Date.now() + ++ticks).toISOString();

const templatesOf = (storeId: string): Loose[] => saved[`/stores/${storeId}/shift-templates`].templates;
const mealMinutes = (breaks: Loose[]): number => breaks.filter((one) => one.kind === "meal").reduce((sum, one) => sum + one.minutes, 0);

const BLANK = { templateId: null, templateName: "One-off", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 0, breaks: [], staffNote: null, area: null, extraHoursAgreed: false, noSchoolToday: false, dayOffMoved: false, absence: null, coversStaffId: null };

// A shift as the API sends it, with what follows from its times
function asSent(shift: Loose): Loose {
  const { paidMinutes, crossesMidnight, period } = measureShift(shift.startTime, shift.endTime, shift.unpaidBreakMinutes);
  return { ...shift, paidMinutes, crossesMidnight, period, updatedAt: stamp() };
}

function rosterAnswer(method: string, storeId: string, weekStart: string, rest: string, body: Loose): Response {
  const prefix = `/stores/${storeId}/rosters/`;
  const key = prefix + weekStart;
  const sample = saved[prefix + WEEK];
  if (!sample) return refuse();
  // Any other week starts out empty
  const week = (saved[key] ??= { ...sample, status: null, updatedAt: null, published: null, weekStart, days: weekDates(weekStart), shifts: [], previousOvernight: [], nearbyShifts: [], timeOff: [], availability: [] });
  // Shifts in the weeks around it as they are now, for the hours, rest and fill rules
  const around = (): Loose[] =>
    Object.entries(saved)
      .filter(([path]) => /\/rosters\/[\d-]+$/.test(path) && path !== key)
      .flatMap(([, other]) => other.shifts)
      .filter((shift) => shift.date >= addDays(weekStart, -21) && shift.date <= addDays(weekStart, 13));
  // The recording has the published week but not its history, which holds that one publish
  week.history ??= week.published ? [{ at: week.published.at, byEmail: OWNER, firstPublish: true, shiftCount: week.published.shifts.length, changeCount: 0, changes: [], names: {}, agreements: {} }] : [];
  const touch = () => {
    week.status ??= "draft";
    week.updatedAt = stamp();
  };

  if (method === "GET" && rest === "") return reply(200, { ...week, nearbyShifts: around() });
  if (method === "GET" && rest === "history") return reply(200, { entries: week.history, nextBefore: null });

  if (method === "POST" && rest === "publish") {
    const at = stamp();
    const shifts = week.shifts.map(toPublishedShift);
    const changes = week.published ? publishedChanges(week.published.shifts, shifts) : [];
    week.history = [{ at, byEmail: OWNER, firstPublish: !week.published, shiftCount: shifts.length, changeCount: changes.length, changes, names: {}, agreements: {} }, ...week.history];
    Object.assign(week, { status: "published", updatedAt: at, published: { at, byUserId: saved["/me"].userId, byEmail: OWNER, shifts } });
    return reply(200, { status: week.status, updatedAt: at, published: week.published, lockedAt: null, lockedByEmail: null });
  }

  if (method === "POST" && rest === "fill") {
    const templates = templatesOf(storeId);
    const store = saved["/stores"].stores[0];
    const near = around();
    const input = {
      weekStart,
      today: TODAY,
      awardCode: store.awardCode,
      openingHours: store.openingHours,
      people: saved[`/stores/${storeId}/staff`].staff,
      templates: new Map(templates.map((one) => [one.templateId, one])),
      shifts: [...week.shifts, ...near],
      timeOff: week.timeOff,
      availability: week.availability,
    };
    const plan = body.from === "lastWeek" ? planLastWeekCopy({ ...input, lastWeek: near }) : planStandingFill(input);
    const added = plan.add.map(({ staffId, date, templateId, templateName, shift }) =>
      asSent({
        ...BLANK,
        staffId,
        date,
        templateId,
        templateName: templateName ?? templates.find((one) => one.templateId === templateId)?.name ?? BLANK.templateName,
        startTime: shift.startTime,
        endTime: shift.endTime,
        unpaidBreakMinutes: shift.unpaidBreakMinutes,
        breaks: shift.breaks ?? null,
      }),
    );
    week.shifts.push(...added);
    if (added.length > 0) touch();
    return reply(200, { added, skipped: plan.skipped });
  }

  const box = /^shifts\/([\d-]+)\/([^/]+?)(?:\/details)?$/.exec(rest);
  if (!box) return refuse();
  const [, date, staffId] = box;
  const at = week.shifts.findIndex((shift: Loose) => shift.date === date && shift.staffId === staffId);
  if (method === "DELETE") {
    if (at >= 0) week.shifts.splice(at, 1);
    touch();
    return reply(204);
  }
  const next: Loose = { ...BLANK, ...(method === "PATCH" ? week.shifts[at] : {}), staffId, date };
  const from = body.templateId ? templatesOf(storeId).find((one) => one.templateId === body.templateId) : body.coversStaffId ? week.shifts.find((shift: Loose) => shift.date === date && shift.staffId === body.coversStaffId) : null;
  if (from) {
    Object.assign(next, { templateId: from.templateId, templateName: from.name ?? from.templateName, startTime: from.startTime, endTime: from.endTime, breaks: from.breaks ?? null, unpaidBreakMinutes: from.unpaidBreakMinutes, coversStaffId: body.coversStaffId ?? null });
  }
  if (body.times) Object.assign(next, body.times, { unpaidBreakMinutes: mealMinutes(body.times.breaks) });
  for (const field of ["staffNote", "extraHoursAgreed", "noSchoolToday", "dayOffMoved"]) if (field in body) next[field] = body[field];
  if ("coversStaffId" in body && body.coversStaffId === null) next.coversStaffId = null;
  if ("absence" in body) next.absence = body.absence && { note: null, ...body.absence, recordedAt: stamp(), recordedByEmail: OWNER };
  const shift = asSent(next);
  if (at >= 0) week.shifts[at] = shift;
  else week.shifts.push(shift);
  touch();
  return reply(200, shift);
}

function openShiftAnswer(storeId: string, offerId: string | undefined, body: Loose): Response {
  const offers: Loose[] = saved[`/stores/${storeId}/open-shifts`].offers;
  if (offerId) {
    const offer = offers.find((one) => one.offerId === offerId);
    if (offer) Object.assign(offer, { status: "closed", answeredAt: stamp(), answeredByEmail: OWNER, version: offer.version + 1 });
    return reply(204);
  }
  const from = templatesOf(storeId).find((one) => one.templateId === body.templateId);
  const shift: Loose = from
    ? { templateId: from.templateId, templateName: from.name, startTime: from.startTime, endTime: from.endTime, unpaidBreakMinutes: from.unpaidBreakMinutes, breaks: from.breaks }
    : { templateId: null, templateName: BLANK.templateName, ...body.times, unpaidBreakMinutes: mealMinutes(body.times.breaks) };
  if (body.date < TODAY || (body.date === TODAY && shift.startTime <= TIME_NOW)) return reply(400, { error: "That time has passed, so pick a later one" });
  if (body.staffNote) shift.staffNote = body.staffNote;
  const weekStart = addDays(body.date, -((new RealDate(`${body.date}T00:00:00Z`).getUTCDay() + 6) % 7));
  const newId = `TRY${++ticks}`;
  offers.push({ date: body.date, offerId: newId, weekStart, kind: "open", status: "open", version: 1, shift, ownerStaffId: null, ownerName: null, toName: null, saidNo: false, createdAt: stamp(), createdByEmail: OWNER, filledByName: null, answeredAt: null, answeredByEmail: null, changed: false, locked: false, asks: [] });
  return reply(201, { date: body.date, offerId: newId });
}

export function answer(method: string, path: string, body: Loose): Response {
  const bare = path.split("?")[0]!;
  const week = /^\/stores\/([^/]+)\/rosters\/([\d-]+)(?:\/(.*))?$/.exec(bare);
  if (week) return rosterAnswer(method, week[1]!, week[2]!, week[3] ?? "", body);
  const offer = /^\/stores\/([^/]+)\/open-shifts(?:\/[\d-]+\/([^/]+)\/close)?$/.exec(bare);
  if (offer && method === "POST") return openShiftAnswer(offer[1]!, offer[2], body);
  if (method === "GET") {
    const found = saved[path] ?? Object.entries(saved).find(([known]) => known.split("?")[0] === bare)?.[1];
    return found ? reply(200, found) : refuse();
  }
  if (bare === "/me/seen-tips") return reply(200, { seenTips: saved["/me"].seenTips });
  return refuse();
}

const idOf = (name: string): string => saved[`/stores/${STORE_ID}/staff`].staff.find((one: Loose) => one.fullName.startsWith(name)).staffId;
const JACK = idOf("Jack");
const LEO = idOf("Leo");

// Which of the three problems are fixed, in the order the landing page lists them
export function progress(): { eebraTry: boolean[]; published: boolean } {
  const week = saved[`/stores/${STORE_ID}/rosters/${WEEK}`];
  const working: Loose[] = week.shifts.filter((shift: Loose) => !shift.absence);
  const on = (date: string) => working.filter((shift) => shift.date === date);
  const hours = saved["/stores"].stores[0].openingHours;
  const covered = (day: number, date: string) => checkDayCover(hours[day], on(date) as Parameters<typeof checkDayCover>[1], []).gaps.length === 0;
  const leosMinutes = working.filter((shift) => shift.staffId === LEO).reduce((sum: number, shift) => sum + shift.paidMinutes, 0);
  return {
    eebraTry: [covered(7, SUNDAY), !on(SATURDAY).some((shift) => shift.staffId === JACK) && covered(6, SATURDAY), leosMinutes <= 38 * 60],
    published: week.status === "published",
  };
}

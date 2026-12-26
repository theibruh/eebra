import type { StoreRecord } from "@eebra/core/types";
import { EMPTY_XERO_MATCH, hoursOf, sameLines, timesheetInTheWay, xeroPreview, type XeroDraft, type XeroLine, type XeroPeriod, type XeroPreview, type XeroSendState, type XeroTimesheetView } from "@eebra/core/xero-timesheets";
import { claimEnd, claimSender, newSendRecord, otherSender, readSendRecords, saveSendRecord, stateNow, type SendChange, type Sender, type SendRecord } from "../send-records";
import { readWorkedHours, type WorkedHours } from "../worked-hours";
import { sha256, type XeroSettings } from "./settings";
import { XeroError, readTimesheets, sendTimesheet, type XeroTrouble } from "./xero-client";
import { readSavedMatch, throughTheDoor, type XeroConnectionRecord, type XeroListsRecord } from "./xero-connection";

// One pay period's timesheets: what would go, what went, and the sending itself, a few people at a time. The browser asks
// again until everyone is done, so a closed laptop only pauses it.

const PRODUCT = "xero";
const PEOPLE_PER_REQUEST = 8;
// One request has 20 seconds at most, and one call to Xero can take 6 of them
const START_NOTHING_AFTER_MS = 9000;

export const ALREADY_THERE = "Xero already has a timesheet for them in this pay period that Eebra didn't make, so nothing was sent. Add the hours there, or delete it in Xero and try again.";
const GONE_WORDS = "Their timesheet isn't in Xero any more. Send it again if it was deleted by mistake.";
// The person's one timesheet went from somewhere else in Eebra. Deleting it would lose those hours, so that is never the advice.
function sentElsewhere(sender: Sender, me: { orgId: string; storeId: string }, nameOf: (staffId: string) => string): string {
  const who =
    sender.orgId !== me.orgId ? "Another Eebra account already sent" : sender.storeId !== me.storeId ? `${sender.storeName} already sent` : `Eebra already sent ${nameOf(sender.staffId)}'s hours to`;
  return `${who} this person's timesheet in Xero for this pay period, and Xero takes one each. ${sender.storeId === me.storeId ? "Check who is matched to who under Match names." : "Add these hours to that timesheet in Xero."}`;
}
const NO_REASON = "Xero said no without saying why. Check this person and their pay items in Xero.";

export interface PeriodState {
  period: XeroPeriod;
  preview: XeroPreview;
  worked: WorkedHours;
  records: Map<string, SendRecord<XeroLine[]>>;
  // The names in Xero, by employee id
  theirNames: Map<string, string>;
  // Changes when the hours, the matching or the pay items do, so nobody sends something other than what they looked at
  seen: string;
}

export async function readPeriod(store: StoreRecord, tenantId: string, lists: XeroListsRecord, calendarId: string, period: XeroPeriod): Promise<PeriodState> {
  const [worked, match, records] = await Promise.all([readWorkedHours(store, period), readSavedMatch(store.storeId), readSendRecords<XeroLine[]>(store.storeId, PRODUCT, tenantId, period.from)]);
  const preview = xeroPreview({ exported: worked.exported, match: match ?? EMPTY_XERO_MATCH, lists, calendarId, period });
  const theirNames = new Map(lists.people.map((person) => [person.id.toLowerCase(), person.name]));
  return { period, preview, worked, records, theirNames, seen: sha256(JSON.stringify([tenantId, calendarId, period, preview.drafts])) };
}

export interface PersonSend {
  staffId: string;
  state: XeroSendState;
  // The hours that would go, or that went
  hours: number;
  // What was sent, once something was, and what Xero holds
  sentHours: number | null;
  xeroHours: number | null;
  // Someone corrected their hours after they were sent. Nothing in Xero is changed for it.
  changedSince: boolean;
  // It went to someone in Xero they aren't matched to any more: who that was
  sentToOther: string | null;
  // Nothing to send for them now, so there is nothing to try again
  nothingToSend: boolean;
  reason: string | null;
  at: string | null;
  byEmail: string | null;
}

export function peopleOf(state: PeriodState): PersonSend[] {
  const drafts = new Map(state.preview.drafts.map((draft) => [draft.staffId, draft]));
  return [...new Set([...drafts.keys(), ...[...state.records.values()].filter((record) => record.status !== "waiting" && record.status !== "failed").map((record) => record.staffId)])].map((staffId) => {
    const record = state.records.get(staffId);
    const draft = drafts.get(staffId);
    const now = record ? stateNow(record) : "waiting";
    const sent = now === "sent";
    return {
      staffId,
      state: now,
      hours: draft?.hours ?? 0,
      sentHours: sent ? record!.hours : null,
      xeroHours: sent ? record!.theirHours : null,
      changedSince: sent && !sameLines(draft?.lines ?? [], record!.lines),
      sentToOther: (sent || now === "unsure") && draft && draft.employeeId.toLowerCase() !== record!.theirId.toLowerCase() ? (state.theirNames.get(record!.theirId.toLowerCase()) ?? "someone no longer in Xero") : null,
      nothingToSend: !draft,
      reason: now === "failed" ? record!.reason : null,
      at: record && now !== "waiting" ? record.at : null,
      byEmail: record && now !== "waiting" ? record.byEmail : null,
    };
  });
}

export interface SendBatch {
  // Whether anything was asked of Xero for anyone, and who it confirmed
  tried: boolean;
  sent: { staffId: string; hours: number }[];
  notConfirmed: string[];
  // Someone else is sending some of these right now
  someoneElse: boolean;
  trouble: XeroTrouble | null;
}

// Sends the next few. Failed ones are only tried again when they failed before tryAgainBefore (when the person pressed the
// button), or the browser asking again and again would try them forever.
export async function sendNext(input: {
  settings: XeroSettings;
  connection: XeroConnectionRecord;
  store: StoreRecord;
  state: PeriodState;
  tryAgainBefore: string | null;
  byEmail: string;
  startedAt: number;
  // Always called at the end when something went or wasn't confirmed, also when something here broke, for the history
  onDone: (batch: SendBatch) => Promise<void>;
}): Promise<SendBatch> {
  const { settings, store, state, tryAgainBefore, byEmail, startedAt } = input;
  const { period, records } = state;
  const session = { record: input.connection };
  const nameOf = (staffId: string) => state.worked.staff.find((person) => person.staffId === staffId)?.fullName ?? "someone";
  const tenantId = input.connection.business!.tenantId;
  const batch: SendBatch = { tried: false, sent: [], notConfirmed: [], someoneElse: false, trouble: null };
  const due = state.preview.drafts.filter((draft) => {
    const record = records.get(draft.staffId);
    if (!record) return true;
    const now = stateNow(record);
    if (now === "sending") batch.someoneElse = true;
    return now === "waiting" || ((now === "failed" || now === "unsure") && tryAgainBefore !== null && record.at <= tryAgainBefore);
  });
  if (due.length === 0) return batch;
  const next = due.slice(0, PEOPLE_PER_REQUEST);
  try {
    // What Xero has now, before anything is sent: a timesheet someone typed in, one whose answer got lost, or one from
    // another store of the same business
    const there = await throughTheDoor(settings, session, (door) => readTimesheets(door, period));
    for (const draft of next) {
      if (Date.now() - startedAt > START_NOTHING_AFTER_MS) break;
      const outcome = await sendOne(draft, there);
      if (outcome === "taken") {
        batch.someoneElse = true;
        continue;
      }
      if (outcome === "sent") batch.sent.push({ staffId: draft.staffId, hours: records.get(draft.staffId)!.hours });
      else batch.notConfirmed.push(draft.staffId);
      // Xero may be down. The next request starts by reading from it, so nobody else ends up not sure.
      if (outcome === "unsure") break;
    }
  } catch (caught) {
    if (!(caught instanceof XeroError)) throw caught;
    batch.trouble = caught.trouble;
  } finally {
    if (batch.sent.length + batch.notConfirmed.length > 0) await input.onDone(batch);
  }
  return batch;

  async function sendOne(draft: XeroDraft, there: readonly XeroTimesheetView[]): Promise<"sent" | "failed" | "unsure" | "taken"> {
    const was = records.get(draft.staffId);
    const wasUnsure = was !== undefined && stateNow(was) === "unsure";
    const start = was ?? newSendRecord<XeroLine[]>({ orgId: store.orgId, storeId: store.storeId, staffId: draft.staffId, product: PRODUCT, accountId: tenantId, from: period.from, to: period.to }, { theirId: draft.employeeId, lines: draft.lines, hours: draft.hours, byEmail });
    const keep = async (record: SendRecord<XeroLine[]>, change: SendChange<XeroLine[]>) => {
      const saved = await saveSendRecord(record, change);
      if (saved) records.set(draft.staffId, saved);
      return saved;
    };
    const present = timesheetInTheWay(there, draft.employeeId, period) ?? (wasUnsure ? timesheetInTheWay(there, was.theirId, period) : undefined);
    if (present) {
      // The answer was lost but Xero saved it: exactly what we sent is there
      if (wasUnsure && present.employeeId.toLowerCase() === was.theirId.toLowerCase() && sameLines(present.lines, was.lines)) {
        return (await keep(was, { status: "sent", sentId: present.id, theirHours: hoursOf(present.lines), reason: null, claimUntil: 0 })) ? "sent" : "taken";
      }
      const sender = await otherSender(PRODUCT, tenantId, present.employeeId, period.from, { storeId: store.storeId, staffId: draft.staffId });
      return (await keep(start, { status: "failed", reason: sender ? sentElsewhere(sender, store, nameOf) : ALREADY_THERE, claimUntil: 0, byEmail })) ? "failed" : "taken";
    }
    // Xero was read a moment ago. This is what keeps another store from sending to the same person in between.
    const sender = await claimSender(PRODUCT, tenantId, draft.employeeId, period.from, { orgId: store.orgId, storeId: store.storeId, storeName: store.name, staffId: draft.staffId });
    if (sender === "busy") return "taken";
    if (sender !== "mine") return (await keep(start, { status: "failed", reason: sentElsewhere(sender, store, nameOf), claimUntil: 0, byEmail })) ? "failed" : "taken";
    // Unsure and not there: it never arrived. The same thing under the same key can't be saved twice even if it is only slow.
    const attempt = was?.status === "failed" ? was.attempt + 1 : start.attempt;
    const claimed = await keep(start, { status: "sending", theirId: draft.employeeId, lines: draft.lines, hours: draft.hours, to: period.to, reason: null, attempt, claimUntil: claimEnd(), byEmail });
    if (!claimed) return "taken";
    batch.tried = true;
    const key = `${sha256(JSON.stringify([store.storeId, tenantId, draft.employeeId, period, draft.lines]))}-${attempt}`;
    try {
      const saved = await throughTheDoor(settings, session, (door) => sendTimesheet(door, { employeeId: draft.employeeId, period, lines: draft.lines }, key));
      await keep(claimed, { status: "sent", sentId: saved.id, theirHours: hoursOf(saved.lines), claimUntil: 0 });
      return "sent";
    } catch (caught) {
      const trouble: XeroTrouble = caught instanceof XeroError ? caught.trouble : { kind: "noAnswer" };
      if (trouble.kind === "refused") {
        await keep(claimed, { status: "failed", reason: trouble.words || NO_REASON, claimUntil: 0 });
        return "failed";
      }
      if (trouble.kind === "noAnswer") {
        await keep(claimed, { status: "unsure", claimUntil: 0 });
        if (!(caught instanceof XeroError)) throw caught;
        return "unsure";
      }
      // Too many calls, or no longer let in: Xero did nothing with it, so they go back to waiting and everything stops
      await keep(claimed, { status: "waiting", claimUntil: 0 });
      throw caught;
    }
  }
}

// How many are still to go without anyone pressing "try again"
export function stillWaiting(state: PeriodState, tryAgainBefore: string | null): number {
  return state.preview.drafts.filter((draft) => {
    const record = state.records.get(draft.staffId);
    const now = record ? stateNow(record) : "waiting";
    return now === "waiting" || ((now === "failed" || now === "unsure") && tryAgainBefore !== null && record!.at <= tryAgainBefore);
  }).length;
}

// Looks at what Xero holds for everyone sent, and for anyone whose answer got lost. Reads only: nothing in Xero is changed.
export async function checkPeriod(settings: XeroSettings, connection: XeroConnectionRecord, state: PeriodState): Promise<void> {
  const there = await throughTheDoor(settings, { record: connection }, (door) => readTimesheets(door, state.period));
  for (const record of [...state.records.values()]) {
    const now = stateNow(record);
    if (now !== "sent" && now !== "unsure") continue;
    const sheet = there.find((one) => one.id === record.sentId) ?? (now === "unsure" ? there.find((one) => one.employeeId.toLowerCase() === record.theirId.toLowerCase() && one.from === record.from && sameLines(one.lines, record.lines)) : undefined);
    let change: SendChange<XeroLine[]> | null = null;
    if (sheet) {
      const theirHours = hoursOf(sheet.lines);
      if (now === "unsure" || theirHours !== record.theirHours) change = { status: "sent", sentId: sheet.id, theirHours, claimUntil: 0 };
    } else if (now === "sent") {
      change = { status: "failed", reason: GONE_WORDS, theirHours: null, claimUntil: 0 };
    }
    if (!change) continue;
    const saved = await saveSendRecord(record, change);
    if (saved) state.records.set(record.staffId, saved);
  }
}

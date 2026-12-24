import { Router, type Request, type Response } from "express";
import { DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { ulid } from "ulid";
import { activityOf } from "@eebra/core/activity";
import {
  ADD_BACK_YEARS,
  CORRECTION_CEILING,
  TYPED_TIME_KEYS,
  answerNumber,
  clockTimesWords,
  inForce,
  mealBreakExtraFrom,
  planMealBreakAdded,
  planTimes,
  questionsFor,
  shiftStartAt,
  readCorrectionReason,
  readTypedTimes,
  startsNearDay,
  type ClockTimes,
} from "@eebra/core/clock-corrections";
import { readTimeKey } from "@eebra/core/clock-inbox";
import { earlyStartMinutes, isStaleOpen, kioskSettingsOf, lateFinishMinutes, matchRosteredShift } from "@eebra/core/clock-times";
import { localMomentIn, storeTimeZone } from "@eebra/core/kiosk";
import { isClockTime } from "@eebra/core/shift-math";
import type { StaffRecord } from "@eebra/core/types";
import type { ItemRuling } from "@eebra/core/manager-access";
import { ADMIN_GONE_REFUSAL, OWN_ITEM_REFUSAL, activityPut, adminAccessCheck, adminAccessGone, ownItemRuling, saveTogether, type TransactItem } from "../activity-log";
import { noteKeysOf, notePuts, notesForRecord } from "../clock-notes";
import { correctionKey, editCountPut, findClash, questionsNow, readClockEntry, readEditCount, readIsShiftworker, readShiftSiblings, settleItems, settleSiblings, timesOf, type ClockCorrectionRecord, type ClockEntry } from "../clock-records";
import { readGatedStore, readGatedStoreId, requireStoreAccess } from "../middleware/store-gate";
import { ID_PATTERN, readBody, readParam } from "../route-helpers";
import { closeWithoutClockOut, readNearbyShifts, type ClockRecord } from "./kiosk";
import { correctionView } from "./times";

const correctionDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const correctionTableName = process.env.EEBRA_TABLE_NAME!;

const CHANGED_MEANWHILE = "These times changed since you opened them. Reload to see the latest, then try again";

// Correcting clock times and adding forgotten ones, mounted at /stores/:storeId/times. Nothing saved by the kiosk is
// ever changed: a correction is its own item with who, when, why, and the times before and after. Finished weeks can
// be corrected, and weeks whose roster is locked too: a lock freezes the roster, and an error in what someone worked
// has to be corrected whenever it is found (Fair Work Regulations r.3.44).
export const clockCorrectionsRouter = Router({ mergeParams: true });
clockCorrectionsRouter.use(requireStoreAccess);

// The caller's ruling on this person's times, or null with the refusal sent
function rulingFor(req: Request, res: Response, storeId: string, staffId: string): ItemRuling | null {
  const ruling = ownItemRuling(req.auth!, { storeId, staffId });
  if (ruling.allowed) return ruling;
  res.status(403).json(OWN_ITEM_REFUSAL);
  return null;
}

// Saves a transaction, or answers why it wasn't saved
async function saveOrRefuse(res: Response, items: TransactItem[]): Promise<boolean> {
  try {
    await saveTogether(items);
    return true;
  } catch (caught) {
    if (adminAccessGone(caught, items)) {
      res.status(403).json(ADMIN_GONE_REFUSAL);
      return false;
    }
    if (!(caught instanceof TransactionCanceledException)) throw caught;
    res.status(409).json({ error: CHANGED_MEANWHILE });
    return false;
  }
}

// One correction on a record. after is null to mark it as not worked.
async function saveCorrection(req: Request, res: Response, entry: ClockEntry, after: ClockTimes | null, reason: string, ruling: ItemRuling): Promise<void> {
  const { saved } = entry;
  const store = readGatedStore(res);
  const caller = req.auth!;
  const number = (entry.corrections[entry.corrections.length - 1]?.number ?? 0) + 1;
  if (number > CORRECTION_CEILING) {
    res.status(409).json({ error: `This has been corrected ${CORRECTION_CEILING} times, the most Eebra keeps for one clock time` });
    return;
  }
  const edits = await readEditCount(saved.storeId, saved.staffId);
  if (after) {
    if (!startsNearDay(saved.timeZone, saved.date, after.inAt)) {
      res.status(400).json({ error: "That start is on another day. Mark this one as not worked and add the right day instead" });
      return;
    }
    // Times inside the ones already in force can't run into anything new, so an error is never kept because of an old overlap
    const before = timesOf(entry);
    const inside = !entry.record.notWorked && before.outAt !== null && after.inAt >= before.inAt && after.outAt! <= before.outAt;
    const clash = inside ? null : await findClash(saved, { inAt: after.inAt, outAt: after.outAt! });
    if (clash) {
      res.status(409).json({ error: clash });
      return;
    }
  }
  const at = new Date().toISOString();
  const before = timesOf(entry);
  const correction: ClockCorrectionRecord = {
    PK: saved.PK,
    SK: correctionKey(saved, number),
    orgId: saved.orgId,
    storeId: saved.storeId,
    staffId: saved.staffId,
    timeId: saved.timeId,
    date: saved.date,
    number,
    at,
    byUserId: caller.userId,
    byEmail: caller.email,
    reason,
    before,
    beforeNotWorked: entry.record.notWorked,
    after,
  };
  const [isShiftworker, siblings] = await Promise.all([readIsShiftworker(saved.storeId, saved.staffId), readShiftSiblings(saved)]);
  const settled = settleItems({ before: entry, correction, siblings, store, isShiftworker, at, byEmail: caller.email });
  const words = (times: ClockTimes) => clockTimesWords(saved.timeZone, times);
  const items: TransactItem[] = [
    { Put: { TableName: correctionTableName, Item: correction, ConditionExpression: "attribute_not_exists(PK)" } },
    ...settled.items,
    editCountPut(saved.storeId, saved.orgId, saved.staffId, edits),
    activityPut(
      caller,
      store,
      activityOf.clockTimesCorrected({ staffId: saved.staffId, name: saved.fullName }, saved.date, entry.record.notWorked ? "Not worked" : words(before), after ? words(after) : null, reason, at),
      at,
      ruling,
    ),
    ...(ruling.usesAdminAccess ? [adminAccessCheck(caller)] : []),
  ];
  if (!(await saveOrRefuse(res, items))) return;
  res.status(201).json({ correction: correctionView(correction), needsDecision: settled.needs, version: saved.version + 1 });
}

// Edit a record's times, or mark it as not worked: { version, reason, startDate, startTime, finishDate, finishTime,
// breaks } or { version, reason, notWorked: true }
clockCorrectionsRouter.post("/:date/:staffId/:timeId/corrections", async (req, res) => {
  const body = readBody(req, res, ["version", "reason", "notWorked", ...TYPED_TIME_KEYS]);
  if (!body) return;
  const timeSK = readTimeKey(readParam(req, "date"), readParam(req, "staffId"), readParam(req, "timeId"), ID_PATTERN);
  if (!timeSK) {
    res.status(400).json({ error: "Invalid clock record" });
    return;
  }
  const { version } = body;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    res.status(400).json({ error: "version must be the one the clock time was loaded with" });
    return;
  }
  const reasonReading = readCorrectionReason(body.reason);
  if (!reasonReading.ok) {
    res.status(400).json({ error: reasonReading.message });
    return;
  }
  const notWorked = body.notWorked === true;
  if (body.notWorked !== undefined && (!notWorked || TYPED_TIME_KEYS.some((key) => body[key] !== undefined))) {
    res.status(400).json({ error: "Send either the times or notWorked: true" });
    return;
  }
  const typedReading = notWorked ? null : readTypedTimes(body);
  if (typedReading && !typedReading.ok) {
    res.status(400).json({ error: typedReading.message });
    return;
  }

  const storeId = readGatedStoreId(res);
  const { orgId } = req.auth!;
  let entry = await readClockEntry(storeId, orgId, timeSK);
  if (!entry) {
    res.status(404).json({ error: "Clock record not found" });
    return;
  }
  const ruling = rulingFor(req, res, storeId, entry.saved.staffId);
  if (!ruling) return;
  if (entry.saved.version !== version) {
    res.status(409).json({ error: CHANGED_MEANWHILE });
    return;
  }
  const now = Date.now();
  if (entry.saved.status === "open") {
    if (!isStaleOpen(entry.saved, now)) {
      res.status(409).json({ error: `${entry.saved.fullName} is still clocked in. They can end the shift on the kiosk, then you can edit it` });
      return;
    }
    // Forgotten 16 hours ago: closed the way the inbox does, then corrected
    const closed = await closeWithoutClockOut(entry.saved, new Date(now).toISOString());
    entry = closed ? await readClockEntry(storeId, orgId, timeSK) : undefined;
    if (!entry) {
      res.status(409).json({ error: CHANGED_MEANWHILE });
      return;
    }
  }
  if (typedReading === null) {
    if (entry.record.notWorked) {
      res.status(409).json({ error: "This is already marked as not worked" });
      return;
    }
    await saveCorrection(req, res, entry, null, reasonReading.reason, ruling);
    return;
  }
  // The same times again are only a change when they bring back one marked as not worked
  const current = timesOf(entry);
  let plan = planTimes(entry.saved.timeZone, typedReading.typed, current, now);
  if (!plan.ok && entry.record.notWorked && current.outAt !== null) {
    const checked = planTimes(entry.saved.timeZone, typedReading.typed, null, now);
    if (checked.ok) plan = { ok: true, times: current };
  }
  if (!plan.ok) {
    res.status(400).json({ error: plan.message });
    return;
  }
  await saveCorrection(req, res, entry, plan.times, reasonReading.reason, ruling);
});

// "They had one": the answer to a missing meal break that is really a correction, from the inbox or the Clock times
// page. { kind: "noMealBreak", choice: "hadBreak", breakStart, breakEnd, reason?, replaces? }
export async function addMealBreak(req: Request, res: Response, timeSK: string, body: Record<string, unknown>): Promise<void> {
  if (body.finishDate !== undefined || body.finishTime !== undefined) {
    res.status(400).json({ error: "A finish time is only set for a missing clock out" });
    return;
  }
  const { breakStart, breakEnd } = body;
  if (typeof breakStart !== "string" || !isClockTime(breakStart) || typeof breakEnd !== "string" || !isClockTime(breakEnd)) {
    res.status(400).json({ error: "Break times must be HH:MM" });
    return;
  }
  // The question already says what was wrong, so a reason is only for anything more
  const reasonReading = body.reason === undefined || body.reason === null || body.reason === "" ? ({ ok: true, reason: "Their meal break wasn't clocked" } as const) : readCorrectionReason(body.reason);
  if (!reasonReading.ok) {
    res.status(400).json({ error: reasonReading.message });
    return;
  }
  const storeId = readGatedStoreId(res);
  const store = readGatedStore(res);
  const entry = await readClockEntry(storeId, req.auth!.orgId, timeSK);
  if (!entry) {
    res.status(404).json({ error: "Clock record not found" });
    return;
  }
  const ruling = rulingFor(req, res, storeId, entry.saved.staffId);
  if (!ruling) return;
  const current = timesOf(entry);
  const [isShiftworker, siblings] = await Promise.all([readIsShiftworker(storeId, entry.saved.staffId), readShiftSiblings(entry.saved)]);
  const asked = questionsNow(entry, store, isShiftworker, new Date().toISOString(), siblings);
  if (!asked.includes("noMealBreak") || !store.awardCode || entry.record.notWorked || entry.record.status === "open" || current.outAt === null) {
    res.status(409).json({ error: "This clock time doesn't need that decision" });
    return;
  }
  const standing = entry.decisions.find((made) => made.kind === "noMealBreak");
  if (standing && body.replaces !== answerNumber(standing)) {
    res.status(409).json({ error: `${standing.decidedByEmail} already decided this` });
    return;
  }
  const plan = planMealBreakAdded(entry.saved.timeZone, store.awardCode, { ...current, outAt: current.outAt }, breakStart, breakEnd, Date.now(), shiftStartAt(entry.record, entry.decisions, siblings, Date.now()));
  if (!plan.ok) {
    res.status(400).json({ error: plan.message });
    return;
  }
  await saveCorrection(req, res, entry, plan.times, reasonReading.reason, ruling);
}

// Add a whole record for a shift nobody clocked: { staffId, reason, startDate, startTime, finishDate, finishTime, breaks }
clockCorrectionsRouter.post("/", async (req, res) => {
  const body = readBody(req, res, ["staffId", "reason", ...TYPED_TIME_KEYS]);
  if (!body) return;
  const { staffId } = body;
  if (typeof staffId !== "string" || !ID_PATTERN.test(staffId)) {
    res.status(400).json({ error: "Pick a person" });
    return;
  }
  const reasonReading = readCorrectionReason(body.reason);
  if (!reasonReading.ok) {
    res.status(400).json({ error: reasonReading.message });
    return;
  }
  const typedReading = readTypedTimes(body);
  if (!typedReading.ok) {
    res.status(400).json({ error: typedReading.message });
    return;
  }
  const storeId = readGatedStoreId(res);
  const store = readGatedStore(res);
  const caller = req.auth!;
  const zone = storeTimeZone(store);
  if (!zone) {
    res.status(409).json({ error: "This store has no state set, so Eebra can't tell its local time. Set it on the Stores page" });
    return;
  }
  const partition = `STORE#${storeId}`;
  const staffKey = { PK: partition, SK: `STAFF#${staffId}` };
  const lookup = await correctionDocClient.send(new GetCommand({ TableName: correctionTableName, Key: staffKey, ConsistentRead: true }));
  const person = lookup.Item as StaffRecord | undefined;
  if (!person || person.orgId !== caller.orgId) {
    res.status(404).json({ error: "That person isn't on this store's staff list" });
    return;
  }
  const ruling = rulingFor(req, res, storeId, staffId);
  if (!ruling) return;
  const now = Date.now();
  const plan = planTimes(zone, typedReading.typed, null, now);
  if (!plan.ok) {
    res.status(400).json({ error: plan.message });
    return;
  }
  const { inAt, outAt, breaks } = plan.times;
  if (Number(typedReading.typed.startDate.slice(0, 4)) < new Date(now).getUTCFullYear() - ADD_BACK_YEARS) {
    res.status(400).json({ error: `Times can be added up to ${ADD_BACK_YEARS} years back. Check the year` });
    return;
  }
  const start = Date.parse(inAt);
  const [edits, nearby] = await Promise.all([readEditCount(storeId, staffId), readNearbyShifts({ store, storeId }, staffId, zone, start)]);
  const clash = await findClash({ storeId, orgId: caller.orgId, staffId, timeZone: zone, timeId: null }, { inAt, outAt: outAt! });
  if (clash) {
    res.status(409).json({ error: clash });
    return;
  }

  // Matched to the roster the way a clock in at that moment would have been
  const rostered = matchRosteredShift(zone, start, nearby);
  const settings = kioskSettingsOf(store);
  const at = new Date(now).toISOString();
  const timeId = ulid();
  const date = rostered ? rostered.date : localMomentIn(zone, start).date;
  const record: ClockRecord = {
    PK: partition,
    SK: `TIME#${date}#${staffId}#${timeId}`,
    orgId: caller.orgId,
    storeId,
    staffId,
    timeId,
    date,
    fullName: person.fullName,
    timeZone: zone,
    inAt,
    breaks,
    outAt,
    status: "closed",
    punches: [],
    rostered,
    earlyStartMinutes: rostered ? earlyStartMinutes(inAt, rostered.startAt) : null,
    lateFinishMinutes: rostered ? lateFinishMinutes(outAt!, rostered.endAt) : null,
    needsDecision: [],
    earlyLateWindowMinutes: settings.earlyLateWindowMinutes,
    overstayMinutes: settings.overstayMinutes,
    addedBy: { at, byUserId: caller.userId, byEmail: caller.email, reason: reasonReading.reason },
    version: 1,
    createdAt: at,
    updatedAt: at,
  };
  const awardCode = store.awardCode ?? null;
  const isShiftworker = person.isShiftworker === true;
  const siblings = await readShiftSiblings(record);
  const added = inForce(record, [], []).record;
  record.needsDecision = questionsFor(added, [], { awardCode, windowMinutes: settings.earlyLateWindowMinutes, isShiftworker }, now, siblings);
  const shiftStart = shiftStartAt(added, [], siblings, now);
  const notes = notesForRecord(record, record.needsDecision, at, mealBreakExtraFrom(awardCode, shiftStart, outAt!), shiftStart);
  record.noteKeys = noteKeysOf(notes);
  const items: TransactItem[] = [
    { ConditionCheck: { TableName: correctionTableName, Key: staffKey, ConditionExpression: "attribute_exists(PK)" } },
    { Put: { TableName: correctionTableName, Item: record, ConditionExpression: "attribute_not_exists(PK)" } },
    ...notePuts(notes),
    ...settleSiblings({ record: added, decisions: [] }, siblings, store, isShiftworker, at, caller.email),
    editCountPut(storeId, caller.orgId, staffId, edits),
    activityPut(caller, store, activityOf.clockTimesAdded({ staffId, name: person.fullName }, date, clockTimesWords(zone, plan.times), reasonReading.reason, at), at, ruling),
    ...(ruling.usesAdminAccess ? [adminAccessCheck(caller)] : []),
  ];
  if (!(await saveOrRefuse(res, items))) return;
  res.status(201).json({ date, staffId, timeId, needsDecision: record.needsDecision });
});

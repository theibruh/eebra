import { ulid } from "ulid";
import { asksNothing, decisionGsiKey, type ClockNoteRecord, type NoteKind } from "@eebra/core/clock-inbox";
import type { LateMealBreak } from "@eebra/core/clock-corrections";
import type { ClockAction, DecisionKind, RosteredMatch } from "@eebra/core/clock-times";
import type { HeldTapWhy } from "@eebra/core/held-taps";
import type { StoreTimeZone } from "@eebra/core/kiosk";

// Inbox notes, written in the same write as the clock punch they are about, so a note can never be missing
// for a saved punch or point at one that was never saved. Key: STORE#<storeId> / NOTE#<createdAt>#<noteId>.

const noteTableName = process.env.EEBRA_TABLE_NAME!;

export type NoteKeys = Partial<Record<DecisionKind | "lateMealBreak", string>>;

interface NoteSource {
  orgId: string;
  storeId: string;
  staffId: string;
  fullName: string;
  timeZone: StoreTimeZone;
  SK: string;
  inAt: string;
  outAt: string | null;
  rostered: RosteredMatch | null;
  earlyStartMinutes: number | null;
  lateFinishMinutes: number | null;
}

export function buildNote(fields: {
  orgId: string;
  storeId: string;
  kind: NoteKind;
  staffId: string;
  fullName: string;
  timeZone: StoreTimeZone;
  createdAt: string;
  timeSK?: string | null;
  inAt?: string | null;
  outAt?: string | null;
  rosteredStartAt?: string | null;
  rosteredEndAt?: string | null;
  minutes?: number | null;
  extraFromAt?: string | null;
  extraPercent?: number | null;
  late?: LateMealBreak;
  tap?: { action: ClockAction; at: string; why: HeldTapWhy };
}): ClockNoteRecord {
  const noteId = ulid();
  const needsDecision = !asksNothing(fields.kind);
  const SK = `NOTE#${fields.createdAt}#${noteId}`;
  return {
    PK: `STORE#${fields.storeId}`,
    SK,
    orgId: fields.orgId,
    storeId: fields.storeId,
    noteId,
    kind: fields.kind,
    createdAt: fields.createdAt,
    staffId: fields.staffId,
    fullName: fields.fullName,
    timeZone: fields.timeZone,
    timeSK: fields.timeSK ?? null,
    inAt: fields.inAt ?? null,
    outAt: fields.outAt ?? null,
    rosteredStartAt: fields.rosteredStartAt ?? null,
    rosteredEndAt: fields.rosteredEndAt ?? null,
    minutes: fields.minutes ?? null,
    ...(fields.kind === "noMealBreak" || fields.kind === "lateMealBreak" ? { extraFromAt: fields.extraFromAt ?? null, extraPercent: fields.extraPercent ?? null } : {}),
    ...(fields.late ? { breakAt: fields.late.breakAt, minBreakMinutes: fields.late.minBreakMinutes, opensAt: fields.late.opensAt, notCounted: fields.late.notCounted } : {}),
    ...(fields.tap ? { tapAction: fields.tap.action, tapAt: fields.tap.at, tapWhy: fields.tap.why } : {}),
    readBy: [],
    needsDecision,
    // Only notes waiting for a decision carry the index key, so the waiting ones are one small query
    ...(needsDecision ? { GSI1PK: decisionGsiKey(fields.storeId), GSI1SK: `${fields.createdAt}#${noteId}` } : {}),
  };
}

// One note per decision kind the record has just gained. The record is the one in force, with the finish a manager set
// when there was no clock out. mealBreakExtra: when the award's extra for a missed meal break started, if it pays one.
// shiftStart: when the whole shift started, for someone who clocked out during it and back in.
export function notesForRecord(record: NoteSource, kinds: readonly DecisionKind[], createdAt: string, mealBreakExtra: { at: string; percent: number } | null = null, shiftStart: string = record.inAt): ClockNoteRecord[] {
  return kinds.map((kind) =>
    buildNote({
      orgId: record.orgId,
      storeId: record.storeId,
      kind,
      staffId: record.staffId,
      fullName: record.fullName,
      timeZone: record.timeZone,
      createdAt,
      timeSK: record.SK,
      inAt: kind === "noMealBreak" ? shiftStart : record.inAt,
      outAt: record.outAt,
      rosteredStartAt: record.rostered?.startAt ?? null,
      rosteredEndAt: record.rostered?.endAt ?? null,
      minutes: kind === "earlyStart" ? record.earlyStartMinutes : kind === "lateFinish" ? record.lateFinishMinutes : null,
      extraFromAt: mealBreakExtra?.at ?? null,
      extraPercent: mealBreakExtra?.percent ?? null,
    }),
  );
}

// The note that says a meal break came late and what that means. Nothing to answer. Times and minutes only: what it
// costs is worked out when the inbox is read, since nothing about money is stored.
export function lateMealBreakNote(record: NoteSource, late: LateMealBreak, createdAt: string): ClockNoteRecord {
  return buildNote({
    orgId: record.orgId,
    storeId: record.storeId,
    kind: "lateMealBreak",
    staffId: record.staffId,
    fullName: record.fullName,
    timeZone: record.timeZone,
    createdAt,
    timeSK: record.SK,
    inAt: late.startAt,
    outAt: record.outAt,
    rosteredStartAt: record.rostered?.startAt ?? null,
    rosteredEndAt: record.rostered?.endAt ?? null,
    minutes: late.minutes,
    extraFromAt: late.dueAt,
    extraPercent: late.percent,
    late,
  });
}

export function notePuts(notes: readonly ClockNoteRecord[]) {
  return notes.map((note) => ({ Put: { TableName: noteTableName, Item: note, ConditionExpression: "attribute_not_exists(PK)" } }));
}

// Which note is about which kind of question (or the late meal break), kept on the clock record so a decision or a
// correction finds it with a plain key read
export function noteKeysOf(notes: readonly ClockNoteRecord[]): NoteKeys {
  const keys: NoteKeys = {};
  for (const note of notes) {
    if (note.kind !== "personHeld" && note.kind !== "heldTap") keys[note.kind] = note.SK;
  }
  return keys;
}

import { ulid } from "ulid";
import { decisionGsiKey, type ClockNoteRecord, type NoteKind } from "@eebra/core/clock-inbox";
import type { DecisionKind, RosteredMatch } from "@eebra/core/clock-times";
import type { StoreTimeZone } from "@eebra/core/kiosk";

// Inbox notes, written in the same write as the clock punch they are about, so a note can never be missing
// for a saved punch or point at one that was never saved. Key: STORE#<storeId> / NOTE#<createdAt>#<noteId>.

const noteTableName = process.env.EEBRA_TABLE_NAME!;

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
}): ClockNoteRecord {
  const noteId = ulid();
  const needsDecision = fields.kind !== "personHeld";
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
    ...(fields.kind === "noMealBreak" ? { extraFromAt: fields.extraFromAt ?? null, extraPercent: fields.extraPercent ?? null } : {}),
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

export function notePuts(notes: readonly ClockNoteRecord[]) {
  return notes.map((note) => ({ Put: { TableName: noteTableName, Item: note, ConditionExpression: "attribute_not_exists(PK)" } }));
}

// Which note a decision kind settles, kept on the clock record so a decision finds it with a plain key read
export function noteKeysOf(notes: readonly ClockNoteRecord[]): Partial<Record<DecisionKind, string>> {
  const keys: Partial<Record<DecisionKind, string>> = {};
  for (const note of notes) {
    if (note.kind !== "personHeld") keys[note.kind] = note.SK;
  }
  return keys;
}

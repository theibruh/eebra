// A rostered shift the person did not work: they called in sick, stayed home to care for family, didn't show
// up, or something else. The shift stays on the roster with the absence written on it, so the record shows
// what happened (agreed with Ibrahim 20 Dec 2026, option A). Nothing here is a roster change staff are told
// about: the published copy ignores it. The person who covers gets an ordinary shift of their own, linked
// back with coversStaffId.

export const ABSENCE_REASONS = ["sick", "carer", "noShow", "other"] as const;
export type AbsenceReason = (typeof ABSENCE_REASONS)[number];

export const ABSENCE_REASON_LABELS: Record<AbsenceReason, string> = {
  sick: "Sick",
  carer: "Caring for family",
  noShow: "Didn't show up",
  other: "Other",
};

// A short note only, so nobody is tempted to write medical details, and no record grows large
export const ABSENCE_NOTE_CEILING = 100;

// Saved on the roster shift. Set by the server: recordedAt and recordedByEmail.
export interface ShiftAbsence {
  reason: AbsenceReason;
  // Trimmed, 1 to 100 characters, or null for none
  note: string | null;
  // Full and part time only: the day is paid leave at their base rate. Eebra does not track leave balances,
  // so the manager says so. Sick and caring default to paid (untick when no leave is left), other defaults to
  // unpaid (tick for compassionate leave, say), and a no show is never paid. Casuals are never paid.
  paidLeave: boolean;
  recordedAt: string;
  recordedByEmail: string;
}

// What the browser sends to record or change an absence
export interface AbsenceDraft {
  reason: AbsenceReason;
  note: string | null;
  paidLeave: boolean;
}

// What a new absence of this reason starts as
export function defaultPaidLeave(reason: AbsenceReason): boolean {
  return reason === "sick" || reason === "carer";
}

export function isAbsenceReason(value: unknown): value is AbsenceReason {
  return typeof value === "string" && (ABSENCE_REASONS as readonly string[]).includes(value);
}

// Reads an absence from a request body: an object { reason, note?, paidLeave? } or null to clear it.
// A missing paidLeave takes the reason's default.
// The note is trimmed; an empty note reads as none. Unknown keys are refused.
export function readAbsenceDraft(raw: unknown): { ok: true; draft: AbsenceDraft | null } | { ok: false; message: string } {
  if (raw === null) return { ok: true, draft: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "absence must be { reason, note, paidLeave } or null" };
  }
  const fields = raw as Record<string, unknown>;
  const unknownKey = Object.keys(fields).find((key) => key !== "reason" && key !== "note" && key !== "paidLeave");
  if (unknownKey !== undefined) return { ok: false, message: `Unknown absence field: ${unknownKey}` };
  if (!isAbsenceReason(fields.reason)) {
    return { ok: false, message: `absence reason must be one of ${ABSENCE_REASONS.join(", ")}` };
  }
  let note: string | null = null;
  if (fields.note !== undefined && fields.note !== null) {
    if (typeof fields.note !== "string") return { ok: false, message: "absence note must be text" };
    const trimmed = fields.note.trim();
    if (trimmed.length > ABSENCE_NOTE_CEILING) {
      return { ok: false, message: `The note can be at most ${ABSENCE_NOTE_CEILING} characters` };
    }
    // Control characters would only be noise in a one line note
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) return { ok: false, message: "The note must be a single line of text" };
    note = trimmed.length > 0 ? trimmed : null;
  }
  if (fields.paidLeave !== undefined && typeof fields.paidLeave !== "boolean") {
    return { ok: false, message: "paidLeave must be true or false" };
  }
  const paidLeave = fields.paidLeave === undefined ? defaultPaidLeave(fields.reason) : fields.paidLeave;
  if (paidLeave && fields.reason === "noShow") {
    return { ok: false, message: "A no show isn't paid leave. Pick sick or caring if they gave a reason" };
  }
  return { ok: true, draft: { reason: fields.reason, note, paidLeave } };
}

// A shift someone actually worked, as far as the roster knows. Cover, hours, roster rules and the wage engine
// only count these.
export function isWorkedShift(shift: { absence?: object | null }): boolean {
  return shift.absence === undefined || shift.absence === null;
}

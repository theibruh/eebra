import { NOTICE_DAYS_CEILING, NOTICE_DAYS_FLOOR, POLICY_KEYS, type PolicyKey, type StorePolicies } from "@eebra/core/store-policies";

// One text box per notice setting. Kept as text so a half typed number never jumps around.
export type PolicyDraft = Record<PolicyKey, string>;

const FIELD_COPY: Record<PolicyKey, { label: string; hint: string }> = {
  leaveNoticeDays: {
    label: "Leave notice (days)",
    hint: "How far ahead staff ask for annual or other planned leave. Sick and carer's leave has no notice rule.",
  },
  unavailableNoticeDays: {
    label: "Days they can't work notice (days)",
    hint: "How far ahead staff say they can't work a day.",
  },
  availabilityNoticeDays: {
    label: "Availability change notice (days)",
    hint: "How far ahead a change to someone's weekly availability must start.",
  },
};

export function policyDraftFromSaved(saved: StorePolicies): PolicyDraft {
  return {
    leaveNoticeDays: String(saved.leaveNoticeDays),
    unavailableNoticeDays: String(saved.unavailableNoticeDays),
    availabilityNoticeDays: String(saved.availabilityNoticeDays),
  };
}

function readDays(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= NOTICE_DAYS_FLOOR && value <= NOTICE_DAYS_CEILING ? value : null;
}

export function findPolicyProblem(draft: PolicyDraft): string | null {
  for (const key of POLICY_KEYS) {
    if (readDays(draft[key]) === null) {
      return `${FIELD_COPY[key].label} must be a whole number from ${NOTICE_DAYS_FLOOR} to ${NOTICE_DAYS_CEILING}.`;
    }
  }
  return null;
}

// Only the numbers that differ from what is saved, so an unrelated edit never writes them.
// Undefined when nothing changed. Call findPolicyProblem first.
export function policyPayload(draft: PolicyDraft, saved: StorePolicies): Partial<StorePolicies> | undefined {
  const changes: Partial<StorePolicies> = {};
  for (const key of POLICY_KEYS) {
    const value = readDays(draft[key]);
    if (value !== null && value !== saved[key]) changes[key] = value;
  }
  return Object.keys(changes).length > 0 ? changes : undefined;
}

export function describePolicies(policies: StorePolicies): string[] {
  return [
    `Leave: ${dayWord(policies.leaveNoticeDays)}`,
    `Can't work: ${dayWord(policies.unavailableNoticeDays)}`,
    `Availability: ${dayWord(policies.availabilityNoticeDays)}`,
  ];
}

function dayWord(days: number): string {
  if (days === 0) return "no notice";
  return days === 1 ? "1 day" : `${days} days`;
}

interface StorePolicyFieldsProps {
  draft: PolicyDraft;
  disabled: boolean;
  onChange: (next: PolicyDraft) => void;
}

export function StorePolicyFields({ draft, disabled, onChange }: StorePolicyFieldsProps) {
  return (
    <fieldset className="policyFields" disabled={disabled}>
      <legend className="fieldLabel">Notice staff give</legend>
      <p className="fieldHint">
        Staff who ask inside these days can still send the request. A manager or the owner then approves it with a
        reason, and Eebra keeps a record.
      </p>
      <div className="policyGrid">
        {POLICY_KEYS.map((key) => (
          <div key={key}>
            <label className="fieldLabel" htmlFor={`policy-${key}`}>
              {FIELD_COPY[key].label}
            </label>
            <input
              id={`policy-${key}`}
              className="textField"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={draft[key]}
              onChange={(event) => onChange({ ...draft, [key]: event.target.value })}
            />
            <p className="fieldHint">{FIELD_COPY[key].hint}</p>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

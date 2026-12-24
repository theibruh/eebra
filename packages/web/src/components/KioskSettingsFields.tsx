import { KIOSK_SETTING_KEYS, KIOSK_SETTING_LIMITS, type KioskSettingKey, type KioskSettings } from "@eebra/core/clock-times";

// The kiosk's early or late window and overstay minutes on the store form. Kept as text so a half typed
// number never jumps around.
export type KioskSettingsDraft = Record<KioskSettingKey, string>;

const FIELD_COPY: Record<KioskSettingKey, { label: string; hint: string }> = {
  earlyLateWindowMinutes: {
    label: "Early or late window (minutes)",
    hint: "Clocking in earlier or finishing later than the roster by more than this goes to a manager to decide. Inside it, the real times are paid.",
  },
  overstayMinutes: {
    label: "Still clocked in after (minutes)",
    hint: "Someone still clocked in this long after their rostered finish is flagged to a manager.",
  },
};

export function kioskDraftFromSaved(saved: KioskSettings): KioskSettingsDraft {
  return { earlyLateWindowMinutes: String(saved.earlyLateWindowMinutes), overstayMinutes: String(saved.overstayMinutes) };
}

function readMinutes(key: KioskSettingKey, text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  const limits = KIOSK_SETTING_LIMITS[key];
  return value >= limits.floor && value <= limits.ceiling ? value : null;
}

export function findKioskSettingsProblem(draft: KioskSettingsDraft): string | null {
  for (const key of KIOSK_SETTING_KEYS) {
    if (readMinutes(key, draft[key]) === null) {
      const limits = KIOSK_SETTING_LIMITS[key];
      return `${FIELD_COPY[key].label} must be a whole number from ${limits.floor} to ${limits.ceiling}.`;
    }
  }
  return null;
}

// Only the numbers that differ from what is saved. Undefined when nothing changed. Call findKioskSettingsProblem first.
export function kioskSettingsPayload(draft: KioskSettingsDraft, saved: KioskSettings): Partial<KioskSettings> | undefined {
  const changes: Partial<KioskSettings> = {};
  for (const key of KIOSK_SETTING_KEYS) {
    const value = readMinutes(key, draft[key]);
    if (value !== null && value !== saved[key]) changes[key] = value;
  }
  return Object.keys(changes).length > 0 ? changes : undefined;
}

interface KioskSettingsFieldsProps {
  draft: KioskSettingsDraft;
  disabled: boolean;
  onChange: (next: KioskSettingsDraft) => void;
}

export function KioskSettingsFields({ draft, disabled, onChange }: KioskSettingsFieldsProps) {
  return (
    <fieldset className="policyFields" disabled={disabled}>
      <legend className="fieldLabel">Kiosk clock in</legend>
      <p className="fieldHint">Eebra always saves the real clock in and out times and never rounds them.</p>
      <div className="policyGrid">
        {KIOSK_SETTING_KEYS.map((key) => (
          <div key={key}>
            <label className="fieldLabel" htmlFor={`kiosk-${key}`}>
              {FIELD_COPY[key].label}
            </label>
            <input
              id={`kiosk-${key}`}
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

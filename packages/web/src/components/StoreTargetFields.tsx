import { WAGE_TARGET_CEILING, type WageTarget } from "@eebra/core/wage-target";

// Kept as text so a half typed number never jumps around
export interface TargetDraft {
  kind: "none" | WageTarget["kind"];
  dollars: string;
  percent: string;
}

export function targetDraftFromSaved(saved: WageTarget | null | undefined): TargetDraft {
  if (!saved) return { kind: "none", dollars: "", percent: "" };
  return { kind: saved.kind, dollars: String(saved.dollars), percent: saved.kind === "sales" && saved.percent !== null ? String(saved.percent) : "" };
}

// "3,500" and "$3500" are how people write it
const numberOf = (text: string) => {
  const plain = text.replace(/[$,%\s]/g, "");
  return /^\d{1,7}$/.test(plain) ? Number(plain) : null;
};

export function findTargetProblem(draft: TargetDraft): string | null {
  if (draft.kind === "none") return null;
  const dollars = numberOf(draft.dollars);
  if (dollars === null || dollars < 1 || dollars > WAGE_TARGET_CEILING) return `${draft.kind === "budget" ? "Weekly wage budget" : "Expected weekly sales"} must be whole dollars, like 3500.`;
  const percent = numberOf(draft.percent);
  if (draft.kind === "sales" && draft.percent.trim() !== "" && (percent === null || percent < 1 || percent > 100)) return "Wages as a share of sales must be a whole number from 1 to 100, or empty.";
  return null;
}

// Call findTargetProblem first
export function targetFromDraft(draft: TargetDraft): WageTarget | null {
  if (draft.kind === "none") return null;
  const dollars = numberOf(draft.dollars)!;
  return draft.kind === "budget" ? { kind: "budget", dollars } : { kind: "sales", dollars, percent: numberOf(draft.percent) };
}

export const sameTarget = (left: WageTarget | null, right: WageTarget | null) => JSON.stringify(targetDraftFromSaved(left)) === JSON.stringify(targetDraftFromSaved(right));

export function StoreTargetFields({ draft, disabled, onChange }: { draft: TargetDraft; disabled: boolean; onChange: (next: TargetDraft) => void }) {
  return (
    <fieldset className="policyFields" disabled={disabled}>
      <legend className="fieldLabel">Weekly wage target</legend>
      <p className="fieldHint">The Roster shows each week's estimated cost, before super, against it. It never stops you rostering anyone.</p>
      <div className="policyGrid">
        <div>
          <label className="fieldLabel" htmlFor="targetKind">
            Compare with
          </label>
          <select id="targetKind" className="textField pickerSelect" value={draft.kind} onChange={(event) => onChange({ ...draft, kind: event.target.value as TargetDraft["kind"] })}>
            <option value="none">Nothing</option>
            <option value="budget">A wage budget</option>
            <option value="sales">Expected sales</option>
          </select>
        </div>
        {draft.kind !== "none" && (
          <div>
            <label className="fieldLabel" htmlFor="targetDollars">
              {draft.kind === "budget" ? "Wage budget for a week ($)" : "Expected sales for a week ($)"}
            </label>
            <input id="targetDollars" className="textField" type="text" inputMode="numeric" autoComplete="off" value={draft.dollars} onChange={(event) => onChange({ ...draft, dollars: event.target.value })} />
          </div>
        )}
        {draft.kind === "sales" && (
          <div>
            <label className="fieldLabel" htmlFor="targetPercent">
              Most wages should be of sales (%), optional
            </label>
            <input id="targetPercent" className="textField" type="text" inputMode="numeric" autoComplete="off" value={draft.percent} onChange={(event) => onChange({ ...draft, percent: event.target.value })} />
          </div>
        )}
      </div>
    </fieldset>
  );
}

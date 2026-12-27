// What a store wants to spend on wages in a week: a set amount, or a share of the sales it expects. The owner sets it on
// the store and the Roster shows the week's estimated cost against it. It never blocks anything. Pure.

export type WageTarget =
  | { kind: "budget"; dollars: number }
  // percent: the most wages should be of the sales. Null when the owner only wants to see the share.
  | { kind: "sales"; dollars: number; percent: number | null };

export const WAGE_TARGET_CEILING = 1_000_000;

const isWhole = (value: unknown, most: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= most;

export type WageTargetReading = { ok: true; target: WageTarget | null } | { ok: false; message: string };

// Reads the "wageTarget" part of a request body. Null takes it off.
export function readWageTarget(raw: unknown): WageTargetReading {
  if (raw === null) return { ok: true, target: null };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "Weekly target must be an object or null" };
  const body = raw as Record<string, unknown>;
  if (body.kind !== "budget" && body.kind !== "sales") return { ok: false, message: "Weekly target must be a budget or sales" };
  const allowed = body.kind === "budget" ? ["kind", "dollars"] : ["kind", "dollars", "percent"];
  const extra = Object.keys(body).find((key) => !allowed.includes(key));
  if (extra !== undefined) return { ok: false, message: `Weekly target has an unknown field: ${extra}` };
  if (!isWhole(body.dollars, WAGE_TARGET_CEILING)) return { ok: false, message: "Weekly target must be whole dollars from 1 to 1,000,000" };
  if (body.kind === "budget") return { ok: true, target: { kind: "budget", dollars: body.dollars } };
  const percent = body.percent ?? null;
  if (percent !== null && !isWhole(percent, 100)) return { ok: false, message: "Wages as a share of sales must be a whole number from 1 to 100" };
  return { ok: true, target: { kind: "sales", dollars: body.dollars, percent } };
}

const dollars = (amount: number) => `$${Math.round(amount).toLocaleString("en-AU")}`;

export function wageTargetWords(target: WageTarget | null | undefined): string {
  if (!target) return "Not set";
  if (target.kind === "budget") return `Wages up to ${dollars(target.dollars)} a week`;
  return `Sales of ${dollars(target.dollars)} a week${target.percent === null ? "" : `, wages up to ${target.percent}% of that`}`;
}

export interface WageTargetCheck {
  words: string;
  over: boolean;
}

// The week's cost before super against the target, said so nobody has to do the sum
export function checkWageTarget(target: WageTarget, weekCents: number): WageTargetCheck {
  const limitDollars = target.kind === "budget" ? target.dollars : target.percent === null ? null : (target.dollars * target.percent) / 100;
  const over = limitDollars !== null && weekCents > Math.round(limitDollars * 100);
  // Cents only when the gap is too small to show in dollars
  const gap = limitDollars === null ? 0 : Math.abs(limitDollars * 100 - weekCents) / 100;
  const gapWords = gap === 0 ? "Right on" : `${gap < 1 ? "Less than $1" : dollars(Math.floor(gap))} ${over ? "over" : "under"}`;
  if (target.kind === "budget") {
    return { words: `${gapWords} your ${dollars(target.dollars)} budget`, over };
  }
  const share = weekCents / target.dollars;
  const shareWords = `${share.toFixed(1)}% of ${dollars(target.dollars)} expected sales`;
  return { words: target.percent === null ? shareWords : `${shareWords}. ${gapWords} your ${target.percent}% goal`, over };
}

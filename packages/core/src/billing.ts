// What Eebra costs and where a business stands with it: the free trial, the plan, a payment that failed, and when an
// account closes because of it. No Stripe in here. The landing page, the terms and the emails promise exactly this.
import { TRIAL_MONTHS } from "./account-closing.ts";

export type PlanKind = "monthly" | "yearly";
export const PLAN_KINDS: readonly PlanKind[] = ["monthly", "yearly"];

// For one store, in cents, with no GST. Stripe gets its prices from here, so there is only one place to change them.
export const STORE_PRICE_CENTS: Record<PlanKind, number> = { monthly: 5900, yearly: 59000 };

// After a payment fails, how long the owner has before the account closes
export const PAYMENT_GRACE_DAYS = 14;
// The first email about the trial ending goes out this long before, and the second one this long before
export const TRIAL_EMAIL_DAYS = 14;
export const TRIAL_LAST_EMAIL_DAYS = 3;
// A change between monthly and yearly is made at Stripe this long before the next payment, so stores added or removed
// until then are still counted day by day
export const PLAN_CHANGE_DAYS = 3;
// How long after a business is deleted Eebra still knows it had a free trial
export const TRIAL_RECORD_YEARS = 2;

const DAY_MS = 24 * 60 * 60 * 1000;

export const isPlanKind = (raw: unknown): raw is PlanKind => raw === "monthly" || raw === "yearly";

// A plan covers at least one store
export const storesToPayFor = (stores: number): number => Math.max(1, stores);
export const planCents = (kind: PlanKind, stores: number): number => STORE_PRICE_CENTS[kind] * storesToPayFor(stores);
// What a year costs less than 12 months, for one store
export const YEARLY_SAVING_CENTS = STORE_PRICE_CENTS.monthly * 12 - STORE_PRICE_CENTS.yearly;

// "$1,180", and cents only when there are some
export function dollars(cents: number): string {
  const whole = Math.trunc(cents / 100).toLocaleString("en-AU");
  return cents % 100 === 0 ? `$${whole}` : `$${whole}.${String(cents % 100).padStart(2, "0")}`;
}
export const periodWord = (kind: PlanKind): string => (kind === "monthly" ? "month" : "year");
export const pricePhrase = (kind: PlanKind, stores: number): string => `${dollars(planCents(kind, stores))} a ${periodWord(kind)}`;
// The price in one sentence, said the same way on every page and in every email
export const PRICE_WORDS = `${dollars(STORE_PRICE_CENTS.monthly)} a month per store, or ${dollars(STORE_PRICE_CENTS.yearly)} a year, with any number of staff`;
// "2 stores × $59", the sum behind the price
export function priceWorking(kind: PlanKind, stores: number): string {
  const count = storesToPayFor(stores);
  return `${count} ${count === 1 ? "store" : "stores"} × ${dollars(STORE_PRICE_CENTS[kind])}`;
}

// ---------------------------------------------------------------- ABN

const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];

// The 11 digits, or null when it can't be a real ABN. The Tax Office's check: take 1 from the first digit, multiply each
// by its weight, and the total divides by 89.
export function readAbn(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const digits = raw.replace(/\s/g, "");
  if (!/^[1-9]\d{10}$/.test(digits)) return null;
  const total = ABN_WEIGHTS.reduce((sum, weight, index) => sum + weight * (Number(digits[index]) - (index === 0 ? 1 : 0)), 0);
  return total % 89 === 0 ? digits : null;
}
export const abnWords = (abn: string): string => abn.replace(/^(\d{2})(\d{3})(\d{3})(\d{3})$/, "$1 $2 $3 $4");

// ---------------------------------------------------------------- where a business stands

export interface SavedCard {
  id: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}

export interface SavedPlan {
  kind: PlanKind;
  stores: number;
  subscriptionId: string;
  itemId: string;
  // The next payment, or the end of the time paid for when it is stopping
  paidUntil: string;
  stopping: boolean;
}

export type TrialEmail = "trialSoon" | "trialLast" | "paymentFailed";

// PK ORG#<orgId>, SK BILLING. The nightly look finds them in gsi1 under BILLING_KEY.
export interface BillingRecord {
  PK: string;
  SK: "BILLING";
  GSI1PK: string;
  GSI1SK: string;
  orgId: string;
  ownerEmail: string;
  abn: string;
  customerId: string;
  card?: SavedCard | null;
  plan?: SavedPlan | null;
  trialStartedAt?: string;
  trialEndsAt?: string;
  // This business, or its card or email, had a trial before
  trialRefused?: boolean;
  // The scrambled notes that it had its trial, so they can be found when the business is deleted
  trialNotes?: string[];
  failedSince?: string | null;
  // When a plan last ran out or was cancelled
  planEndedAt?: string | null;
  // When each email went out
  emailed?: Partial<Record<TrialEmail, string>>;
  // The plan they changed to, which starts at the next payment
  nextKind?: PlanKind | null;
  // Choosing a plan on a closed account opens it again once the plan is really there
  opensWithPlan?: boolean;
  // Nobody else may start a plan until this moment
  planBusyUntil?: number;
  // When Stripe was last asked, in milliseconds, so an older answer never replaces a newer one
  askedStripeAt?: number;
}
export const BILLING_KEY = "BILLING";
export const TRIAL_USED_KEY = "TRIALUSED";

export type BillingState =
  // No card yet, so the trial hasn't started
  | "needsCard"
  // Had a trial before. Only a plan gets them in.
  | "trialUsed"
  | "trial"
  // In the trial, with a plan that starts when it ends
  | "chosen"
  | "paying"
  | "failed"
  // Stopped, and still open until the time paid for runs out
  | "stopping"
  // The trial or the plan ran out
  | "over";

type Standing = Pick<BillingRecord, "card" | "plan" | "trialEndsAt" | "trialRefused" | "failedSince" | "planEndedAt">;

export const inTrial = (billing: Pick<BillingRecord, "trialEndsAt"> | null, now: number): boolean => !!billing?.trialEndsAt && Date.parse(billing.trialEndsAt) > now;

export function billingStateOf(billing: Standing | null, now: number): BillingState {
  if (!billing) return "needsCard";
  if (billing.plan) {
    if (billing.failedSince) return "failed";
    if (billing.plan.stopping) return "stopping";
    return inTrial(billing, now) ? "chosen" : "paying";
  }
  if (inTrial(billing, now)) return "trial";
  if (billing.trialEndsAt || billing.planEndedAt) return "over";
  return billing.trialRefused && billing.card ? "trialUsed" : "needsCard";
}

// Whether the account may be open. A failed payment has its own 14 days, which closesAt looks after.
export function inGoodStanding(state: BillingState): boolean {
  return state === "trial" || state === "chosen" || state === "paying" || state === "stopping";
}

// ---------------------------------------------------------------- what the nightly look does

// The trial's last day, moved later when the first email is late, so everyone has their 14 days and the day in the email is
// the day the trial really ends
export function trialEndAfterEmail(trialEndsAt: string, sentAt: string): string {
  return new Date(Math.max(Date.parse(trialEndsAt), plusDays(sentAt, TRIAL_EMAIL_DAYS))).toISOString();
}

// Whether a waiting change of plan should be made at Stripe now
export function planChangeDue(billing: BillingRecord, now: number): boolean {
  const { plan, nextKind } = billing;
  if (!plan || !nextKind || nextKind === plan.kind || plan.stopping || billing.failedSince) return false;
  const until = Date.parse(plan.paidUntil);
  return now < until && (inTrial(billing, now) || now >= until - PLAN_CHANGE_DAYS * DAY_MS);
}

const plusDays = (iso: string, days: number): number => Date.parse(iso) + days * DAY_MS;

// A plan that was really paid for and is over. One called off during the trial leaves the trial as it was.
const planRanOut = (billing: BillingRecord): boolean => !!billing.planEndedAt && !(billing.trialEndsAt && billing.planEndedAt < billing.trialEndsAt);

// The email that is due now, if any. One missed night never skips an email, and the last one never goes out alone.
export function emailDue(billing: BillingRecord, now: number): TrialEmail | null {
  const sent = billing.emailed ?? {};
  if (billing.failedSince) return sent.paymentFailed && sent.paymentFailed >= billing.failedSince ? null : "paymentFailed";
  if (billing.plan || !billing.trialEndsAt || planRanOut(billing)) return null;
  // A day early, because the look is only once a night and 14 days is the least we promise
  if (!sent.trialSoon) return now >= plusDays(billing.trialEndsAt, -TRIAL_EMAIL_DAYS - 1) ? "trialSoon" : null;
  const closes = closesAt(billing);
  return !sent.trialLast && closes !== null && now >= closes - TRIAL_LAST_EMAIL_DAYS * DAY_MS ? "trialLast" : null;
}

// When this account closes by itself, in milliseconds, or null when it doesn't. The terms promise the email at least 14
// days before, so nothing closes until 14 days after that email really went out, however late it was.
export function closesAt(billing: BillingRecord): number | null {
  const sent = billing.emailed ?? {};
  if (billing.failedSince) {
    if (!sent.paymentFailed || sent.paymentFailed < billing.failedSince) return null;
    return Math.max(plusDays(billing.failedSince, PAYMENT_GRACE_DAYS), plusDays(sent.paymentFailed, PAYMENT_GRACE_DAYS));
  }
  if (billing.plan) return null;
  // They stopped it themselves and were told the day, so there is nothing to wait for
  if (planRanOut(billing)) return Date.parse(billing.planEndedAt!);
  if (!billing.trialEndsAt || !sent.trialSoon) return null;
  return Math.max(Date.parse(billing.trialEndsAt), plusDays(sent.trialSoon, TRIAL_EMAIL_DAYS));
}

export function trialNoteForgottenAt(deletedAt: number): string {
  const end = new Date(deletedAt);
  end.setUTCFullYear(end.getUTCFullYear() + TRIAL_RECORD_YEARS);
  return end.toISOString();
}

// ---------------------------------------------------------------- what the owner's pages get

export type EndedWhy = "trial" | "plan" | "payment";

export const endedWhy = (billing: BillingRecord): EndedWhy => (billing.failedSince ? "payment" : planRanOut(billing) ? "plan" : "trial");

export interface BillingView {
  state: BillingState;
  stores: number;
  abn: string | null;
  card: Omit<SavedCard, "id"> | null;
  plan: (Omit<SavedPlan, "subscriptionId" | "itemId"> & { nextKind: PlanKind | null }) | null;
  trialEndsAt: string | null;
  // The last day to fix a failed payment
  payBy: string | null;
  // What ran out, when the state is "over"
  ended: EndedWhy | null;
  // The account is closed, and choosing a plan opens it again
  closed: boolean;
}

export function billingViewOf(billing: BillingRecord | null, stores: number, closed: boolean, now: number): BillingView {
  const plan = billing?.plan;
  const card = billing?.card;
  const state = billingStateOf(billing, now);
  return {
    state,
    stores,
    abn: billing?.abn ?? null,
    card: card ? { brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear } : null,
    plan: plan ? { kind: plan.kind, stores: plan.stores, paidUntil: plan.paidUntil, stopping: plan.stopping, nextKind: billing?.nextKind && billing.nextKind !== plan.kind && !plan.stopping ? billing.nextKind : null } : null,
    trialEndsAt: billing?.trialEndsAt ?? null,
    payBy: billing?.failedSince ? new Date(closesAt(billing) ?? plusDays(billing.failedSince, PAYMENT_GRACE_DAYS)).toISOString() : null,
    ended: billing && state === "over" ? endedWhy(billing) : null,
    closed,
  };
}

const BRANDS: Record<string, string> = { visa: "Visa", mastercard: "Mastercard", amex: "American Express", eftpos_au: "eftpos", jcb: "JCB", diners: "Diners Club", discover: "Discover", unionpay: "UnionPay" };
export const cardWords = (card: Pick<SavedCard, "brand" | "last4">): string => `${BRANDS[card.brand] ?? "Card"} ending ${card.last4}`;
export const cardExpiry = (card: Pick<SavedCard, "expMonth" | "expYear">): string => `${String(card.expMonth).padStart(2, "0")}/${String(card.expYear).slice(-2)}`;
// A card works to the end of its last month
export const cardExpired = (card: Pick<SavedCard, "expMonth" | "expYear">, at: number): boolean => at >= Date.UTC(card.expYear, card.expMonth, 1);

export { TRIAL_MONTHS };

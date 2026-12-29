import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { periodWord, STORE_PRICE_CENTS, type PlanKind, type SavedCard } from "@eebra/core/billing";
import type { StripeSettings } from "./settings";

// Every call to Stripe, one at a time, from Stripe's published API (docs.stripe.com/api). No Stripe package: it is plain web
// calls. Nothing here retries by itself. How a call went is told apart, so the caller knows whether money may have moved.

const API = "https://api.stripe.com/v1";
// The shapes read below are this version's, whatever the Stripe account is set to
const VERSION = "2026-12-16.endive";
const TIMEOUT_MS = 8000;

export type StripeTrouble =
  // The bank said no to the card
  | "card"
  // Stripe understood and refused
  | "refused"
  // It isn't there, or isn't any more
  | "missing"
  // No answer, or one that doesn't say. Whether Stripe did it isn't known.
  | "noAnswer";

export class StripeError extends Error {
  readonly trouble: StripeTrouble;
  // Stripe's own short word for it, such as "insufficient_funds"
  readonly reason: string;
  constructor(trouble: StripeTrouble, reason = "") {
    super(`Stripe: ${trouble}`);
    this.name = "StripeError";
    this.trouble = trouble;
    this.reason = reason;
  }
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
let ask: Fetch = (url, init) => fetch(url, init);
// For tests and the practice copy, so nothing there ever reaches the real Stripe
export function useFakeStripe(fake: Fetch): void {
  ask = fake;
}

type Fields = Record<string, string | number | boolean | undefined>;
type Answer = Record<string, unknown>;

function formOf(fields: Fields): string {
  const form = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) if (value !== undefined) form.append(name, String(value));
  return form.toString();
}

async function call(settings: StripeSettings, method: "GET" | "POST" | "DELETE", path: string, fields: Fields = {}, onceKey?: string): Promise<Answer> {
  const form = formOf(fields);
  let reply: Response;
  let body: unknown;
  try {
    reply = await ask(`${API}${path}${method === "GET" && form ? `?${form}` : ""}`, {
      method,
      headers: {
        authorization: `Bearer ${settings.secretKey}`,
        "stripe-version": VERSION,
        ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded", "idempotency-key": onceKey ?? randomUUID() } : {}),
      },
      ...(method === "POST" ? { body: form } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    body = await reply.json();
  } catch {
    throw new StripeError("noAnswer");
  }
  if (reply.ok && typeof body === "object" && body !== null) return body as Answer;
  const error = ((body as { error?: unknown } | null)?.error ?? {}) as { type?: unknown; code?: unknown; decline_code?: unknown };
  const reason = [error.decline_code, error.code].find((one) => typeof one === "string") as string | undefined;
  if (error.type === "card_error" || reply.status === 402) throw new StripeError("card", reason);
  if (reply.status === 404 || reason === "resource_missing") throw new StripeError("missing", reason);
  if (reply.status >= 400 && reply.status < 500 && reply.status !== 409 && reply.status !== 429) throw new StripeError("refused", reason);
  throw new StripeError("noAnswer", reason);
}

const textOf = (raw: unknown): string => (typeof raw === "string" ? raw : "");
const objectOf = (raw: unknown): Answer => (typeof raw === "object" && raw !== null ? (raw as Answer) : {});
const idOf = (raw: unknown): string => textOf(raw) || textOf(objectOf(raw).id);
const listOf = (raw: unknown): Answer[] => {
  const { data } = objectOf(raw);
  return Array.isArray(data) ? data.map(objectOf) : [];
};
const momentOf = (raw: unknown): string => {
  if (typeof raw !== "number") throw new StripeError("noAnswer", "shape");
  return new Date(raw * 1000).toISOString();
};

function cardOf(raw: unknown): SavedCard | null {
  const method = objectOf(raw);
  const card = objectOf(method.card);
  const id = textOf(method.id);
  if (!id || typeof card.last4 !== "string") return null;
  return { id, brand: textOf(card.brand), last4: card.last4, expMonth: Number(card.exp_month), expYear: Number(card.exp_year) };
}

// ---------------------------------------------------------------- the customer and their card

export async function makeCustomer(settings: StripeSettings, org: { orgId: string; email: string }): Promise<string> {
  // The same key for ten minutes, so a second tap or a lost answer doesn't make a second customer. Not for longer: Stripe
  // repeats its first answer to a key for a day, even when that was a fault of its own.
  const made = await call(settings, "POST", "/customers", { email: org.email, "metadata[orgId]": org.orgId }, `eebra-customer-${org.orgId}-${Math.floor(Date.now() / 600_000)}`);
  const id = textOf(made.id);
  if (!id) throw new StripeError("noAnswer", "shape");
  return id;
}

export async function readCustomer(settings: StripeSettings, customerId: string): Promise<{ orgId: string; card: SavedCard | null } | null> {
  try {
    const found = await call(settings, "GET", `/customers/${encodeURIComponent(customerId)}`, { "expand[0]": "invoice_settings.default_payment_method" });
    if (found.deleted === true) return null;
    return { orgId: textOf(objectOf(found.metadata).orgId), card: cardOf(objectOf(found.invoice_settings).default_payment_method) };
  } catch (caught) {
    if (caught instanceof StripeError && caught.trouble === "missing") return null;
    throw caught;
  }
}

// Ends any plan at once and removes the card. Stripe keeps the receipts, as tax law asks.
export async function deleteCustomer(settings: StripeSettings, customerId: string): Promise<void> {
  try {
    await call(settings, "DELETE", `/customers/${encodeURIComponent(customerId)}`);
  } catch (caught) {
    if (!(caught instanceof StripeError && caught.trouble === "missing")) throw caught;
  }
}

// The address of Stripe's own page for typing in a card. Nothing is charged there.
export async function cardPage(settings: StripeSettings, customerId: string): Promise<string> {
  const made = await call(settings, "POST", "/checkout/sessions", {
    mode: "setup",
    customer: customerId,
    "allowed_payment_method_types[0]": "card",
    // Stripe swaps the word in brackets for the page's own id
    success_url: `${settings.website}/billing?card={CHECKOUT_SESSION_ID}`,
    cancel_url: `${settings.website}/billing`,
    "custom_text[submit][message]": "Eebra won't charge this card unless you choose a plan.",
  });
  const url = textOf(made.url);
  if (!url.startsWith("https://") && !url.startsWith("http://127.0.0.1")) throw new StripeError("noAnswer", "shape");
  return url;
}

export interface FinishedCardPage {
  customerId: string;
  card: SavedCard;
  // The same for the same card number, even for another customer
  fingerprint: string;
}

// Null while the page isn't finished
export async function readCardPage(settings: StripeSettings, sessionId: string): Promise<FinishedCardPage | null> {
  const session = await call(settings, "GET", `/checkout/sessions/${encodeURIComponent(sessionId)}`, { "expand[0]": "setup_intent.payment_method" });
  const method = objectOf(session.setup_intent).payment_method;
  const card = cardOf(method);
  if (session.mode !== "setup" || session.status !== "complete" || !card) return null;
  return { customerId: idOf(session.customer), card, fingerprint: textOf(objectOf(objectOf(method).card).fingerprint) };
}

export async function useCard(settings: StripeSettings, customerId: string, cardId: string): Promise<void> {
  await call(settings, "POST", `/customers/${encodeURIComponent(customerId)}`, { "invoice_settings[default_payment_method]": cardId });
}

// ---------------------------------------------------------------- the plan

// Stripe's price for one store. Made the first time it is needed, from the price in core, so the two can't differ. A new
// price gets a new name, and plans already running keep the old one until they are moved.
async function priceFor(settings: StripeSettings, kind: PlanKind): Promise<string> {
  const cents = STORE_PRICE_CENTS[kind];
  const name = `eebra_${kind}_${cents}`;
  const find = async () => textOf(listOf(await call(settings, "GET", "/prices", { "lookup_keys[0]": name, active: true }))[0]?.id);
  const found = await find();
  if (found) return found;
  try {
    const made = await call(settings, "POST", "/prices", {
      currency: "aud",
      unit_amount: cents,
      "recurring[interval]": periodWord(kind),
      lookup_key: name,
      nickname: `One store, ${kind}`,
      "product_data[name]": "Eebra, one store",
    });
    return textOf(made.id);
  } catch (caught) {
    // Made by someone else a moment ago: Stripe allows each name once
    const now = await find();
    if (now) return now;
    throw caught;
  }
}

export interface StripePlan {
  subscriptionId: string;
  itemId: string;
  kind: PlanKind;
  stores: number;
  paidUntil: string;
  stopping: boolean;
  // A payment is owed and hasn't gone through
  owing: boolean;
  invoiceId: string;
  // Stripe writes a renewal's bill about an hour before it charges the card
  invoice: "draft" | "open" | null;
}

function planOf(raw: Answer): StripePlan {
  const item = listOf(raw.items)[0] ?? {};
  const interval = objectOf(objectOf(item.price).recurring).interval;
  const invoiceStatus = objectOf(raw.latest_invoice).status;
  if (interval !== "month" && interval !== "year") throw new StripeError("noAnswer", "shape");
  return {
    subscriptionId: textOf(raw.id),
    itemId: textOf(item.id),
    kind: interval === "month" ? "monthly" : "yearly",
    stores: Number(item.quantity),
    paidUntil: momentOf(item.current_period_end),
    stopping: raw.cancel_at_period_end === true,
    owing: raw.status === "past_due" || raw.status === "unpaid",
    invoiceId: idOf(raw.latest_invoice),
    invoice: invoiceStatus === "draft" || invoiceStatus === "open" ? invoiceStatus : null,
  };
}

// The business's running plan. Stripe leaves out the ones that ended.
export async function readPlan(settings: StripeSettings, customerId: string): Promise<StripePlan | null> {
  const found = listOf(await call(settings, "GET", "/subscriptions", { customer: customerId, limit: 10, "expand[0]": "data.latest_invoice" }));
  const running = found.find((one) => ["active", "trialing", "past_due", "unpaid"].includes(textOf(one.status)));
  return running ? planOf(running) : null;
}

// Starts a plan. With firstPaymentAt nothing is taken until then; without it the card is charged now, and if the bank says
// no there is no plan at all.
export async function startPlan(settings: StripeSettings, plan: { orgId: string; customerId: string; kind: PlanKind; stores: number; firstPaymentAt: number | null }): Promise<StripePlan> {
  return planOf(
    await call(settings, "POST", "/subscriptions", {
      customer: plan.customerId,
      "items[0][price]": await priceFor(settings, plan.kind),
      "items[0][quantity]": plan.stores,
      trial_end: plan.firstPaymentAt === null ? undefined : Math.floor(plan.firstPaymentAt / 1000),
      payment_behavior: "error_if_incomplete",
      "metadata[orgId]": plan.orgId,
    }),
  );
}

// Monthly to yearly or back. Nothing is taken now: the new price starts when the time already paid for runs out.
export async function switchPlan(settings: StripeSettings, plan: { subscriptionId: string; itemId: string; paidUntil: string }, kind: PlanKind, stores: number): Promise<StripePlan> {
  return planOf(
    await call(settings, "POST", `/subscriptions/${encodeURIComponent(plan.subscriptionId)}`, {
      "items[0][id]": plan.itemId,
      "items[0][price]": await priceFor(settings, kind),
      "items[0][quantity]": stores,
      trial_end: Math.floor(Date.parse(plan.paidUntil) / 1000),
      proration_behavior: "none",
    }),
  );
}

// A store came or went. Stripe works out the days left: more is charged now, less comes off the next bill.
export async function setStores(settings: StripeSettings, plan: { subscriptionId: string; itemId: string }, stores: number): Promise<StripePlan> {
  return planOf(
    await call(settings, "POST", `/subscriptions/${encodeURIComponent(plan.subscriptionId)}`, {
      "items[0][id]": plan.itemId,
      "items[0][quantity]": stores,
      proration_behavior: "always_invoice",
    }),
  );
}

export async function setStopping(settings: StripeSettings, subscriptionId: string, stopping: boolean): Promise<StripePlan> {
  return planOf(await call(settings, "POST", `/subscriptions/${encodeURIComponent(subscriptionId)}`, { cancel_at_period_end: stopping }));
}

export async function endPlanNow(settings: StripeSettings, subscriptionId: string): Promise<void> {
  try {
    await call(settings, "DELETE", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
  } catch (caught) {
    if (!(caught instanceof StripeError && caught.trouble === "missing")) throw caught;
  }
}

// A bill that hasn't been charged yet never will be
export async function dropDraftInvoice(settings: StripeSettings, invoiceId: string): Promise<void> {
  await call(settings, "POST", `/invoices/${encodeURIComponent(invoiceId)}`, { auto_advance: false });
}

export async function payInvoice(settings: StripeSettings, invoiceId: string): Promise<void> {
  await call(settings, "POST", `/invoices/${encodeURIComponent(invoiceId)}/pay`);
}

// ---------------------------------------------------------------- Stripe's own page for receipts and changing the card

const PAGE_NAME = "Eebra receipts and card v1";

// The page only shows receipts and the card. Stopping a plan is done in Eebra, where the page says what it means.
export async function ownerPage(settings: StripeSettings, customerId: string, only: "card" | null): Promise<string> {
  const known = listOf(await call(settings, "GET", "/billing_portal/configurations", { active: true, limit: 100 })).find((one) => objectOf(one.metadata).eebra === PAGE_NAME);
  const configuration =
    textOf(known?.id) ||
    textOf(
      (
        await call(settings, "POST", "/billing_portal/configurations", {
          "business_profile[headline]": "Your Eebra card and receipts",
          "features[invoice_history][enabled]": true,
          "features[payment_method_update][enabled]": true,
          "features[customer_update][enabled]": false,
          "features[subscription_cancel][enabled]": false,
          "features[subscription_update][enabled]": false,
          "metadata[eebra]": PAGE_NAME,
        })
      ).id,
    );
  const made = await call(settings, "POST", "/billing_portal/sessions", {
    customer: customerId,
    configuration,
    return_url: `${settings.website}/billing?back=1`,
    ...(only === "card" ? { "flow_data[type]": "payment_method_update" } : {}),
  });
  const url = textOf(made.url);
  if (!url.startsWith("https://") && !url.startsWith("http://127.0.0.1")) throw new StripeError("noAnswer", "shape");
  return url;
}

// ---------------------------------------------------------------- messages from Stripe

const MESSAGE_AGE_SECONDS = 300;

// Whether Stripe really sent this. The signature covers the exact bytes and the time, so nothing changed or replayed passes.
export function isFromStripe(settings: StripeSettings, raw: Buffer, header: string | undefined, now: number): boolean {
  if (!header || header.length > 4000) return false;
  const parts = header.split(",").map((part) => part.trim().split("=") as [string, string | undefined]);
  const time = parts.find(([name]) => name === "t")?.[1] ?? "";
  if (!/^\d{1,12}$/.test(time) || Math.abs(now / 1000 - Number(time)) > MESSAGE_AGE_SECONDS) return false;
  const wanted = createHmac("sha256", settings.messageSecret).update(`${time}.`).update(raw).digest();
  return parts.some(([name, value]) => {
    if (name !== "v1" || !value || !/^[0-9a-f]{64}$/.test(value)) return false;
    return timingSafeEqual(Buffer.from(value, "hex"), wanted);
  });
}

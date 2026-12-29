import { createHmac } from "node:crypto";
import { useFakeStripe } from "../../src/stripe/stripe-client.ts";

// A pretend Stripe: customers, the card page, prices, plans, invoices and the receipts page, in the shapes of Stripe's
// published API. It refuses a field Stripe doesn't list, repeats an answer for a repeated key, and has its own clock, so a
// trial can end and a card can fail without waiting.

type Trouble = "lostAfter" | "lostBefore" | "serverError" | "busy" | "refused";
interface FakeCard { id: string; brand: string; last4: string; exp_month: number; exp_year: number; fingerprint: string; declines?: string }
interface FakeCustomer { id: string; email: string; orgId: string; card: string | null; credit: number }
interface FakePrice { id: string; key: string; cents: number; interval: "month" | "year" }
interface FakePlan { id: string; item: string; customer: string; price: string; quantity: number; status: string; periodStart: number; periodEnd: number; trialEnd: number | null; stopping: boolean; invoice: string }
interface FakeInvoice { id: string; customer: string; plan: string; cents: number; paid: boolean; at: number; draft?: boolean; dropped?: boolean }

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const no = (status: number, type: string, code: string, decline_code?: string) => answer(status, { error: { type, code, ...(decline_code ? { decline_code } : {}), message: "Stripe's own words, never shown" } });
const missing = () => no(404, "invalid_request_error", "resource_missing");

// The fields Eebra may send to each address, from docs.stripe.com/api
const FIELDS: [RegExp, RegExp][] = [
  [/^POST \/customers$/, /^(email|metadata\[orgId\])$/],
  [/^POST \/customers\/[^/]+$/, /^invoice_settings\[default_payment_method\]$/],
  [/^POST \/checkout\/sessions$/, /^(mode|customer|allowed_payment_method_types\[0\]|success_url|cancel_url|custom_text\[submit\]\[message\])$/],
  [/^POST \/prices$/, /^(currency|unit_amount|recurring\[interval\]|lookup_key|nickname|product_data\[name\])$/],
  [/^POST \/subscriptions$/, /^(customer|items\[0\]\[(price|quantity)\]|trial_end|payment_behavior|metadata\[orgId\])$/],
  [/^POST \/subscriptions\/[^/]+$/, /^(items\[0\]\[(id|price|quantity)\]|trial_end|proration_behavior|cancel_at_period_end)$/],
  [/^POST \/invoices\/[^/]+\/pay$/, /^$/],
  [/^POST \/invoices\/[^/]+$/, /^auto_advance$/],
  [/^POST \/billing_portal\/configurations$/, /^(business_profile\[headline\]|features\[(invoice_history|payment_method_update|customer_update|subscription_cancel|subscription_update)\]\[enabled\]|metadata\[eebra\])$/],
  [/^POST \/billing_portal\/sessions$/, /^(customer|configuration|return_url|flow_data\[type\])$/],
];

function addPeriod(from: number, interval: "month" | "year"): number {
  const next = new Date(from * 1000);
  const day = next.getUTCDate();
  next.setUTCDate(1);
  if (interval === "month") next.setUTCMonth(next.getUTCMonth() + 1);
  else next.setUTCFullYear(next.getUTCFullYear() + 1);
  next.setUTCDate(Math.min(day, new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate()));
  return next.getTime() / 1000;
}

export class FakeStripe {
  calls: string[] = [];
  customers = new Map<string, FakeCustomer>();
  cards = new Map<string, FakeCard>();
  prices: FakePrice[] = [];
  plans: FakePlan[] = [];
  invoices: FakeInvoice[] = [];
  sessions = new Map<string, { customer: string; card: string | null }>();
  configurations: { id: string; name: string }[] = [];
  // Where the card page and the receipts page are. The practice copy puts its own here.
  pages = "https://checkout.stripe.test";
  lastPortal: { customer: string; returnTo: string; flow: string | null } | null = null;
  // How long each answer takes, so two taps can overlap
  slowMs = 0;
  // Stripe's clock, moved by advance()
  private shift = 0;
  private number = 0;
  private troubles: { match: RegExp; trouble: Trouble }[] = [];
  private repeats = new Map<string, { form: string; status: number; body: string }>();

  install(): void {
    useFakeStripe((url, init) => this.fetch(url, init));
  }
  reset(): void {
    this.calls = [];
    for (const map of [this.customers, this.cards, this.sessions, this.repeats]) map.clear();
    this.prices = [];
    this.plans = [];
    this.invoices = [];
    this.configurations = [];
    this.lastPortal = null;
    this.troubles = [];
    this.shift = 0;
    this.slowMs = 0;
    this.number = 0;
  }
  // How the next call that matches "POST /subscriptions" goes instead
  trouble(match: RegExp, trouble: Trouble): void {
    this.troubles.push({ match, trouble });
  }
  now(): number {
    return Math.floor((Date.now() + this.shift) / 1000);
  }
  private id(kind: string): string {
    this.number += 1;
    return `${kind}_test_${this.number}`;
  }

  // ---- what a person does on Stripe's own pages
  typeCard(sessionId: string, fingerprint: string, more: Partial<FakeCard> = {}): void {
    this.sessions.get(sessionId)!.card = this.addCard(fingerprint, more);
  }
  private addCard(fingerprint: string, more: Partial<FakeCard> = {}): string {
    const card = { id: this.id("pm"), brand: "visa", last4: "4242", exp_month: 8, exp_year: 2032, fingerprint, ...more };
    this.cards.set(card.id, card);
    return card.id;
  }
  changeCard(customerId: string, fingerprint: string, more: Partial<FakeCard> = {}): void {
    this.customers.get(customerId)!.card = this.addCard(fingerprint, more);
  }
  declineEverything(customerId: string, words: string | undefined): void {
    this.cards.get(this.customers.get(customerId)!.card!)!.declines = words;
  }
  paid(customerId: string): number[] {
    return this.invoices.filter((one) => one.customer === customerId && one.paid && one.cents > 0).map((one) => one.cents);
  }

  // Time goes by at Stripe: trials end, plans renew or stop, and the card is charged an hour after a renewal's bill is written
  advance(to: number): void {
    this.shift = to - Date.now();
    for (const plan of this.plans) {
      while (plan.status !== "canceled" && plan.periodEnd <= this.now()) {
        if (plan.stopping) {
          plan.status = "canceled";
          break;
        }
        plan.trialEnd = null;
        plan.periodStart = plan.periodEnd;
        plan.periodEnd = addPeriod(plan.periodStart, this.priceOf(plan).interval);
        plan.status = "active";
        Object.assign(this.bill(plan, this.priceOf(plan).cents * plan.quantity), { draft: true, at: plan.periodStart });
      }
    }
    for (const invoice of this.invoices) {
      if (!invoice.draft || invoice.dropped || invoice.at + 3600 > this.now()) continue;
      invoice.draft = false;
      const plan = this.plans.find((one) => one.id === invoice.plan)!;
      if (this.charge(invoice) && plan.status === "active") plan.status = "past_due";
    }
  }
  // Stripe gave up on a payment, which ends the plan in most accounts
  giveUp(customerId: string): void {
    for (const plan of this.plans) if (plan.customer === customerId) plan.status = "canceled";
  }

  private priceOf(plan: FakePlan): FakePrice {
    return this.prices.find((one) => one.id === plan.price)!;
  }
  private bill(plan: FakePlan, cents: number): FakeInvoice {
    const customer = this.customers.get(plan.customer)!;
    const credit = Math.max(0, Math.min(customer.credit, cents));
    customer.credit -= credit;
    const invoice = { id: this.id("in"), customer: plan.customer, plan: plan.id, cents: cents - credit, paid: false, at: this.now() };
    this.invoices.push(invoice);
    plan.invoice = invoice.id;
    return invoice;
  }
  // The bank's word for no, or null once it is paid
  private charge(invoice: FakeInvoice): string | null {
    const cardId = this.customers.get(invoice.customer)?.card;
    if (invoice.cents > 0) {
      if (!cardId) return "no_card";
      const words = this.cards.get(cardId)!.declines;
      if (words) return words;
    }
    invoice.paid = true;
    return null;
  }

  // A message as Stripe would sign it
  message(type: string, object: Record<string, unknown>, options: { secret?: string; at?: number } = {}): { rawBody: string; headers: Record<string, string> } {
    const rawBody = JSON.stringify({ id: this.id("evt"), object: "event", type, data: { object } });
    const at = Math.floor((options.at ?? Date.now()) / 1000);
    const signature = createHmac("sha256", options.secret ?? process.env.STRIPE_MESSAGE_SECRET!).update(`${at}.${rawBody}`).digest("hex");
    return { rawBody, headers: { "stripe-signature": `t=${at},v0=${"0".repeat(64)},v1=${signature},payload=abc`, "content-type": "application/json; charset=utf-8" } };
  }

  // ---------------------------------------------------------------- the API

  private planView(plan: FakePlan, whole = false) {
    const invoice = this.invoices.find((one) => one.id === plan.invoice);
    const price = this.priceOf(plan);
    return {
      id: plan.id,
      object: "subscription",
      customer: plan.customer,
      status: plan.status,
      cancel_at_period_end: plan.stopping,
      trial_end: plan.trialEnd,
      latest_invoice: whole && invoice ? { id: invoice.id, status: invoice.draft ? "draft" : invoice.paid ? "paid" : "open" } : plan.invoice || null,
      items: { object: "list", data: [{ id: plan.item, quantity: plan.quantity, current_period_start: plan.periodStart, current_period_end: plan.periodEnd, price: { id: price.id, unit_amount: price.cents, recurring: { interval: price.interval } } }] },
    };
  }
  private cardView(cardId: string | null) {
    const card = cardId ? this.cards.get(cardId) : undefined;
    return card ? { id: card.id, object: "payment_method", type: "card", card: { brand: card.brand, last4: card.last4, exp_month: card.exp_month, exp_year: card.exp_year, fingerprint: card.fingerprint } } : null;
  }

  private async fetch(url: string, init: RequestInit): Promise<Response> {
    if (this.slowMs > 0) await new Promise((done) => setTimeout(done, this.slowMs));
    const address = new URL(url);
    const headers = new Headers(init.headers);
    if (address.origin !== "https://api.stripe.com" || !address.pathname.startsWith("/v1/")) throw new Error(`Not Stripe: ${url}`);
    if (headers.get("authorization") !== "Bearer sk_test_EEBRA") return no(401, "invalid_request_error", "api_key");
    if (!/^\d{4}-\d\d-\d\d\.\w+$/.test(headers.get("stripe-version") ?? "")) throw new Error("No Stripe version");
    const method = init.method ?? "GET";
    const path = address.pathname.slice(3);
    const name = `${method} ${path}`;
    this.calls.push(name);
    const at = this.troubles.findIndex((one) => one.match.test(name));
    const trouble = at >= 0 ? this.troubles.splice(at, 1)[0]!.trouble : null;
    if (trouble === "lostBefore") throw new Error("socket hang up");
    if (trouble === "busy") return no(429, "invalid_request_error", "rate_limit");
    if (trouble === "refused") return no(400, "invalid_request_error", "parameter_invalid");
    const form = new URLSearchParams(method === "POST" ? String(init.body ?? "") : address.search);
    if (method === "POST") {
      const allowed = FIELDS.find(([route]) => route.test(name))?.[1];
      if (!allowed) throw new Error(`Eebra isn't meant to call ${name}`);
      for (const field of form.keys()) if (!allowed.test(field)) throw new Error(`${name} has no field ${field}`);
    }
    const key = method === "POST" ? headers.get("idempotency-key") : null;
    if (method === "POST" && !key) throw new Error(`${name} without an idempotency key`);
    const before = key ? this.repeats.get(key) : undefined;
    if (before) return before.form === form.toString() ? answer(before.status, JSON.parse(before.body)) : no(400, "idempotency_error", "idempotency_key_in_use");
    // Stripe repeats even its own faults for the same key
    const reply = trouble === "serverError" ? no(500, "api_error", "") : this.answerTo(method, path, form);
    if (key) this.repeats.set(key, { form: form.toString(), status: reply.status, body: await reply.clone().text() });
    if (trouble === "lostAfter") throw new Error("socket hang up");
    return reply;
  }

  private answerTo(method: string, path: string, form: URLSearchParams): Response {
    const [, area, id, deed] = path.split("/");
    if (area === "customers") {
      if (method === "POST" && !id) {
        const customer = { id: this.id("cus"), email: form.get("email")!, orgId: form.get("metadata[orgId]") ?? "", card: null, credit: 0 };
        this.customers.set(customer.id, customer);
        return answer(200, { id: customer.id, object: "customer" });
      }
      const customer = this.customers.get(id!);
      if (!customer) return missing();
      if (method === "DELETE") {
        this.customers.delete(id!);
        for (const plan of this.plans) if (plan.customer === id) plan.status = "canceled";
        return answer(200, { id, deleted: true });
      }
      if (method === "POST") customer.card = form.get("invoice_settings[default_payment_method]");
      const expanded = form.get("expand[0]") === "invoice_settings.default_payment_method";
      return answer(200, { id, object: "customer", email: customer.email, metadata: { orgId: customer.orgId }, invoice_settings: { default_payment_method: expanded ? this.cardView(customer.card) : customer.card } });
    }
    if (area === "checkout") {
      if (method === "POST") {
        if (!this.customers.has(form.get("customer")!) || form.get("mode") !== "setup") return no(400, "invalid_request_error", "parameter_invalid");
        const sessionId = this.id("cs");
        this.sessions.set(sessionId, { customer: form.get("customer")!, card: null });
        const back = form.get("success_url")!.replace("{CHECKOUT_SESSION_ID}", sessionId);
        return answer(200, { id: sessionId, url: `${this.pages}/card?${new URLSearchParams({ session: sessionId, back, cancel: form.get("cancel_url")! })}` });
      }
      const session = this.sessions.get(deed!);
      if (!session) return missing();
      return answer(200, { id: deed, mode: "setup", status: session.card ? "complete" : "open", customer: session.customer, setup_intent: session.card ? { id: "seti_1", payment_method: this.cardView(session.card) } : null });
    }
    if (area === "prices") {
      if (method === "GET") return answer(200, { object: "list", data: this.prices.filter((one) => one.key === form.get("lookup_keys[0]")).map((one) => ({ id: one.id })) });
      if (form.get("currency") !== "aud" || this.prices.some((one) => one.key === form.get("lookup_key"))) return no(400, "invalid_request_error", "resource_already_exists");
      const price = { id: this.id("price"), key: form.get("lookup_key")!, cents: Number(form.get("unit_amount")), interval: form.get("recurring[interval]") as "month" | "year" };
      this.prices.push(price);
      return answer(200, { id: price.id });
    }
    if (area === "subscriptions") {
      if (method === "GET") return answer(200, { object: "list", data: this.plans.filter((one) => one.customer === form.get("customer") && one.status !== "canceled").map((one) => this.planView(one, form.get("expand[0]") === "data.latest_invoice")) });
      if (method === "POST" && !id) return this.start(form);
      const plan = this.plans.find((one) => one.id === id);
      if (!plan || plan.status === "canceled") return missing();
      if (method === "DELETE") {
        plan.status = "canceled";
        return answer(200, this.planView(plan));
      }
      return this.change(plan, form);
    }
    if (area === "invoices") {
      const invoice = this.invoices.find((one) => one.id === id);
      if (!invoice) return missing();
      if (!deed) {
        if (!invoice.draft) return no(400, "invalid_request_error", "invoice_not_editable");
        invoice.dropped = form.get("auto_advance") === "false";
        return answer(200, { id, status: "draft" });
      }
      if (invoice.paid) return no(400, "invalid_request_error", "invoice_already_paid");
      const words = this.charge(invoice);
      if (words) return no(402, "card_error", "card_declined", words);
      const plan = this.plans.find((one) => one.id === invoice.plan);
      if (plan?.status === "past_due") plan.status = "active";
      return answer(200, { id, status: "paid" });
    }
    if (area === "billing_portal" && id === "configurations") {
      if (method === "POST") this.configurations.push({ id: this.id("bpc"), name: form.get("metadata[eebra]")! });
      const list = this.configurations.map((one) => ({ id: one.id, metadata: { eebra: one.name } }));
      return answer(200, method === "POST" ? list.at(-1) : { object: "list", data: list });
    }
    if (area === "billing_portal" && id === "sessions") {
      if (!this.customers.has(form.get("customer")!) || !this.configurations.some((one) => one.id === form.get("configuration"))) return missing();
      this.lastPortal = { customer: form.get("customer")!, returnTo: form.get("return_url")!, flow: form.get("flow_data[type]") };
      return answer(200, { url: `${this.pages}/portal?${new URLSearchParams({ customer: this.lastPortal.customer, back: this.lastPortal.returnTo, flow: this.lastPortal.flow ?? "" })}` });
    }
    throw new Error(`Eebra isn't meant to call ${method} ${path}`);
  }

  private start(form: URLSearchParams): Response {
    const customer = this.customers.get(form.get("customer")!);
    const price = this.prices.find((one) => one.id === form.get("items[0][price]"));
    const quantity = Number(form.get("items[0][quantity]"));
    const trialEnd = form.has("trial_end") ? Number(form.get("trial_end")) : null;
    if (!customer || !price || !(quantity >= 1) || form.get("payment_behavior") !== "error_if_incomplete" || (trialEnd !== null && trialEnd <= this.now())) return no(400, "invalid_request_error", "parameter_invalid");
    const now = this.now();
    const plan: FakePlan = { id: this.id("sub"), item: this.id("si"), customer: customer.id, price: price.id, quantity, status: trialEnd ? "trialing" : "active", periodStart: now, periodEnd: trialEnd ?? addPeriod(now, price.interval), trialEnd, stopping: false, invoice: "" };
    const words = this.charge(this.bill(plan, trialEnd ? 0 : price.cents * quantity));
    if (words) {
      this.invoices.pop();
      return no(402, "card_error", "card_declined", words);
    }
    this.plans.push(plan);
    return answer(200, this.planView(plan));
  }

  private change(plan: FakePlan, form: URLSearchParams): Response {
    if (form.has("items[0][id]") && form.get("items[0][id]") !== plan.item) return no(400, "invalid_request_error", "parameter_invalid");
    if (form.has("cancel_at_period_end")) plan.stopping = form.get("cancel_at_period_end") === "true";
    const quantity = form.has("items[0][quantity]") ? Number(form.get("items[0][quantity]")) : plan.quantity;
    const priceId = form.get("items[0][price]") ?? plan.price;
    if (form.has("trial_end")) {
      if (Number(form.get("trial_end")) <= this.now()) return no(400, "invalid_request_error", "parameter_invalid");
      plan.trialEnd = plan.periodEnd = Number(form.get("trial_end"));
      plan.status = "trialing";
    } else if (priceId !== plan.price) throw new Error("A new price with no trial_end is charged at once, which Eebra never means to do");
    const extra = quantity - plan.quantity;
    plan.quantity = quantity;
    plan.price = priceId;
    if (extra !== 0 && form.get("proration_behavior") === "always_invoice" && plan.status !== "trialing") {
      const left = (plan.periodEnd - this.now()) / (plan.periodEnd - plan.periodStart);
      const cents = Math.round(this.priceOf(plan).cents * extra * left);
      if (cents < 0) this.customers.get(plan.customer)!.credit -= cents;
      else if (this.charge(this.bill(plan, cents))) plan.status = "past_due";
    }
    return answer(200, this.planView(plan));
  }
}

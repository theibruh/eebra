import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { Router, type Response } from "express";
import { activityOf } from "@eebra/core/activity";
import { billingStateOf, billingViewOf, inTrial, isPlanKind, planCents, pricePhrase, readAbn, storesToPayFor, type BillingRecord } from "@eebra/core/billing";
import { SUPPORT_EMAIL } from "@eebra/core/constants";
import type { AuthenticatedContext } from "@eebra/core/types";
import { activityPut, saveTogether } from "../activity-log";
import { agreeToPlan, changePlanIfDue, countStores, finishCard, keepCustomer, keepNextKind, letGoOfPlan, matchStores, readBilling, refreshBilling, stopPlan } from "../billing/billing-store";
import { readBody } from "../route-helpers";
import { stripeSettings, type StripeSettings } from "../stripe/settings";
import { cardPage, makeCustomer, ownerPage, payInvoice, readPlan, setStopping, startPlan, StripeError } from "../stripe/stripe-client";

// The owner's trial, card and plan. Card numbers are only ever typed on Stripe's own page. Every change is made at Stripe
// first and then read back, so what the owner sees is what Stripe has.
export const billingRouter = Router();

const settingsOf = (res: Response) => res.locals.stripe as StripeSettings;

billingRouter.use((req, res, next) => {
  if (req.auth!.role !== "owner") {
    res.status(403).json({ error: "Only the owner can see or change billing" });
    return;
  }
  const settings = stripeSettings();
  if (!settings) {
    res.status(404).json({ error: "Billing isn't switched on" });
    return;
  }
  res.locals.stripe = settings;
  next();
});

const CARD_WORDS: Record<string, string> = {
  insufficient_funds: "The bank says there isn't enough money on this card. You haven't been charged. Try another card",
  expired_card: "This card has expired. Change your card and try again",
  authentication_required: "Your bank wants to check it's really you, which can't be done here. You haven't been charged. Try another card",
};

// Everything Stripe can say no to, in words for the owner. Anything else is a fault of ours and goes on as one.
function answerTrouble(res: Response, caught: unknown): void {
  if (!(caught instanceof StripeError)) throw caught;
  if (caught.trouble === "card") {
    res.status(402).json({ error: CARD_WORDS[caught.reason] ?? "Your bank said no to this card. You haven't been charged. Change your card, or ask your bank why" });
    return;
  }
  console.error("Stripe trouble:", caught.trouble, /^[a-z_]{1,60}$/.test(caught.reason) ? caught.reason : "");
  res.status(409).json({
    error:
      caught.trouble === "noAnswer"
        ? "Stripe, who take our card payments, didn't answer. Wait a minute, reload the page and check before you try again"
        : `Something went wrong with the payment page. Nothing was changed. Try again, or email ${SUPPORT_EMAIL}`,
  });
}

async function sendView(res: Response, caller: AuthenticatedContext, billing: BillingRecord | null, closed = caller.accountClosedAt !== null): Promise<void> {
  res.json(billingViewOf(billing, await countStores(caller.orgId), closed, Date.now()));
}

billingRouter.get("/", async (req, res) => {
  await sendView(res, req.auth!, await readBilling(req.auth!.orgId));
});

// { abn }: the address of Stripe's page for the card
billingRouter.post("/card", async (req, res) => {
  const body = readBody(req, res, ["abn"]);
  if (!body) return;
  const abn = readAbn(body.abn);
  if (!abn) {
    res.status(400).json({ error: "That isn't a real ABN. Check the 11 digits" });
    return;
  }
  const { orgId, email } = req.auth!;
  const billing = await readBilling(orgId);
  if (billing?.trialStartedAt || billing?.plan) {
    res.status(409).json({ error: "Your card is already saved. Reload the page" });
    return;
  }
  try {
    const customerId = billing?.customerId ?? (await makeCustomer(settingsOf(res), { orgId, email }));
    await keepCustomer({ orgId, email }, abn, customerId);
    res.json({ url: await cardPage(settingsOf(res), customerId) });
  } catch (caught) {
    // The trial began in another tab a moment ago
    if (caught instanceof ConditionalCheckFailedException) {
      res.status(409).json({ error: "Your card is already saved. Reload the page" });
      return;
    }
    answerTrouble(res, caught);
  }
});

// { sessionId }: back from Stripe's page. The trial starts here, unless this business had one before.
billingRouter.post("/card/done", async (req, res) => {
  const body = readBody(req, res, ["sessionId"]);
  if (!body) return;
  if (typeof body.sessionId !== "string" || !/^cs_[A-Za-z0-9_]{1,200}$/.test(body.sessionId)) {
    res.status(400).json({ error: "That link isn't from the card page. Add your card again" });
    return;
  }
  try {
    const outcome = await finishCard(settingsOf(res), req.auth!.orgId, body.sessionId);
    if (outcome !== "saved") {
      res.status(409).json({ error: "Your card wasn't saved. Add it again" });
      return;
    }
    await sendView(res, req.auth!, await readBilling(req.auth!.orgId));
  } catch (caught) {
    if (caught instanceof StripeError && caught.trouble === "missing") res.status(409).json({ error: "Your card wasn't saved. Add it again" });
    else answerTrouble(res, caught);
  }
});

// { plan, cents }: starts a plan, or changes to the other one. cents is the price on their screen, so they never agree to
// one amount and pay another (a store added in another tab, a new price).
billingRouter.post("/plan", async (req, res) => {
  const body = readBody(req, res, ["plan", "cents"]);
  if (!body) return;
  const { plan: kind, cents } = body;
  if (!isPlanKind(kind)) {
    res.status(400).json({ error: "Choose monthly or yearly" });
    return;
  }
  const caller = req.auth!;
  const { orgId } = caller;
  const settings = settingsOf(res);
  const billing = await readBilling(orgId);
  if (!billing?.card) {
    res.status(409).json({ error: "Add a card first" });
    return;
  }
  const stores = storesToPayFor(await countStores(orgId));
  if (cents !== planCents(kind, stores)) {
    res.status(409).json({ error: "The price just changed, because your stores did. Reload the page to see the new one" });
    return;
  }
  const state = billingStateOf(billing, Date.now());
  if (state === "failed") {
    res.status(409).json({ error: "Pay what is owing first, then you can change your plan" });
    return;
  }
  if (state === "stopping" && !caller.accountClosedAt) {
    res.status(409).json({ error: "Your plan is stopping. Press Keep my plan first" });
    return;
  }
  if (billing.plan?.kind === kind && !billing.plan.stopping && !caller.accountClosedAt) {
    // Staying after all: a change that was waiting is called off
    if (billing.nextKind) await keepNextKind(orgId, null);
    await sendView(res, caller, { ...billing, nextKind: null });
    return;
  }
  if (!(await agreeToPlan({ by: caller, kind, stores, price: pricePhrase(kind, stores), opensAccount: caller.accountClosedAt !== null }))) {
    res.status(409).json({ error: "Your plan is already being started. Wait a minute and reload the page" });
    return;
  }
  try {
    // Asked again now: a try whose answer was lost may have started one
    const running = await readPlan(settings, billing.customerId);
    if (running?.owing || running?.invoice) {
      await refreshBilling(settings, orgId);
      await letGoOfPlan(orgId, true);
      res.status(409).json({ error: running.owing ? "Pay what is owing first, then you can change your plan. Reload the page" : "A payment is being taken right now. Try again in about two hours" });
      return;
    }
    if (running) {
      const kept = running.stopping ? await setStopping(settings, running.subscriptionId, false) : running;
      // Made at Stripe just before the next payment, so stores that come and go until then are still counted by the day
      await keepNextKind(orgId, kept.kind === kind ? null : kind);
    } else {
      await startPlan(settings, { orgId, customerId: billing.customerId, kind, stores, firstPaymentAt: inTrial(billing, Date.now()) ? Date.parse(billing.trialEndsAt!) : null });
    }
    const now = await refreshBilling(settings, orgId);
    const after = now && (await changePlanIfDue(settings, now, Date.now()));
    await letGoOfPlan(orgId);
    await sendView(res, caller, after, false);
  } catch (caught) {
    // A clear no can be tried again straight away. After no answer the hold stays its minute, so Stripe can catch up.
    if (caught instanceof StripeError && caught.trouble !== "noAnswer") await letGoOfPlan(orgId, true);
    answerTrouble(res, caught);
  }
});

billingRouter.post("/stop", async (req, res) => {
  if (!readBody(req, res, [])) return;
  const caller = req.auth!;
  const billing = await readBilling(caller.orgId);
  if (!billing?.plan || billing.plan.stopping) {
    await sendView(res, caller, billing);
    return;
  }
  try {
    await stopPlan(settingsOf(res), billing);
    if (billing.nextKind) await keepNextKind(caller.orgId, null);
    const after = await refreshBilling(settingsOf(res), caller.orgId);
    await saveTogether([activityPut(caller, null, activityOf.planStopped(), new Date().toISOString())]);
    await sendView(res, caller, after);
  } catch (caught) {
    answerTrouble(res, caught);
  }
});

billingRouter.post("/keep", async (req, res) => {
  if (!readBody(req, res, [])) return;
  const caller = req.auth!;
  const billing = await readBilling(caller.orgId);
  if (!billing?.plan?.stopping) {
    await sendView(res, caller, billing);
    return;
  }
  if (caller.accountClosedAt) {
    res.status(409).json({ error: "Open your account again first" });
    return;
  }
  try {
    await setStopping(settingsOf(res), billing.plan.subscriptionId, false);
    await refreshBilling(settingsOf(res), caller.orgId);
    await matchStores(settingsOf(res), caller.orgId);
    const after = await readBilling(caller.orgId);
    await saveTogether([activityPut(caller, null, activityOf.planKept(), new Date().toISOString())]);
    await sendView(res, caller, after);
  } catch (caught) {
    answerTrouble(res, caught);
  }
});

// Tries a failed payment again now, on the card saved now
billingRouter.post("/pay", async (req, res) => {
  if (!readBody(req, res, [])) return;
  const caller = req.auth!;
  const settings = settingsOf(res);
  const billing = await readBilling(caller.orgId);
  if (!billing?.plan) {
    await sendView(res, caller, billing);
    return;
  }
  try {
    const plan = await readPlan(settings, billing.customerId);
    if (plan?.owing && plan.invoiceId) await payInvoice(settings, plan.invoiceId);
    await refreshBilling(settings, caller.orgId);
    // Stores added while it was owing
    await matchStores(settings, caller.orgId);
    await sendView(res, caller, await readBilling(caller.orgId));
  } catch (caught) {
    answerTrouble(res, caught);
  }
});

// Back from Stripe's page, where the card may have changed
billingRouter.post("/refresh", async (req, res) => {
  if (!readBody(req, res, [])) return;
  try {
    await sendView(res, req.auth!, await refreshBilling(settingsOf(res), req.auth!.orgId));
  } catch (caught) {
    answerTrouble(res, caught);
  }
});

// { only }: "card" opens on changing the card, null on the receipts
billingRouter.post("/portal", async (req, res) => {
  const body = readBody(req, res, ["only"]);
  if (!body) return;
  if (body.only !== "card" && body.only !== null) {
    res.status(400).json({ error: "Say what to open" });
    return;
  }
  const billing = await readBilling(req.auth!.orgId);
  if (!billing?.card) {
    res.status(409).json({ error: "Add a card first" });
    return;
  }
  try {
    res.json({ url: await ownerPage(settingsOf(res), billing.customerId, body.only) });
  } catch (caught) {
    answerTrouble(res, caught);
  }
});

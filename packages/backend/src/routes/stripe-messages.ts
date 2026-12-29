import { Router } from "express";
import { finishCard, readBilling, refreshBilling } from "../billing/billing-store";
import { stripeSettings } from "../stripe/settings";
import { isFromStripe, readCustomer } from "../stripe/stripe-client";

// Stripe tells us something happened: a card was saved, a payment worked or failed, a plan ended. Open to the internet, so
// the signature on each message is checked first. A message is only a reason to look: what changed is asked of Stripe
// itself, so messages that come twice, late or in the wrong order do no harm.
export const stripeMessagesRouter = Router();

const CARD_PAGE_DONE = "checkout.session.completed";
const WORTH_A_LOOK = /^(customer\.subscription\.|invoice\.(paid|payment_failed|payment_action_required)$|customer\.updated$|checkout\.session\.completed$)/;

stripeMessagesRouter.post("/", async (req, res) => {
  const settings = stripeSettings();
  const raw: unknown = req.body;
  if (!settings || !Buffer.isBuffer(raw) || !isFromStripe(settings, raw, req.header("stripe-signature"), Date.now())) {
    res.status(401).json({ error: "Not signed by Stripe" });
    return;
  }
  const message = JSON.parse(raw.toString("utf8")) as { type?: unknown; data?: { object?: { id?: unknown; customer?: unknown } } };
  const type = typeof message.type === "string" ? message.type : "";
  const about = message.data?.object ?? {};
  const customerId = type === "customer.updated" ? about.id : about.customer;
  if (WORTH_A_LOOK.test(type) && typeof customerId === "string") {
    const customer = await readCustomer(settings, customerId);
    const billing = customer?.orgId ? await readBilling(customer.orgId) : null;
    // Another product on the same Stripe account, or a business that is gone
    if (billing?.customerId === customerId) {
      if (type === CARD_PAGE_DONE && typeof about.id === "string") await finishCard(settings, billing.orgId, about.id);
      else await refreshBilling(settings, billing.orgId);
    }
  }
  // Anything that failed above answers 500, and Stripe sends the message again later
  res.json({ received: true });
});

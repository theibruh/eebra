import { Router } from "express";
import { deletesAt, emailMatches } from "@eebra/core/account-closing";
import { inGoodStanding } from "@eebra/core/billing";
import { closeAccountNow, openAccountAgain, switchOffEverything } from "../account-state";
import { readBilling, standingOf, stopPlanForSure } from "../billing/billing-store";
import { readBody } from "../route-helpers";
import { describeError } from "../safe-log";
import { stripeSettings } from "../stripe/settings";
import { StripeError } from "../stripe/stripe-client";

// The owner closes the business's whole Eebra account, or opens it again within 90 days. Closing deletes nothing. The
// sign in check (auth-guard.ts) then stops everyone else and lets the owner only read; closed-accounts.ts deletes the
// business once the 90 days are up.
export const accountRouter = Router();

accountRouter.use((req, res, next) => {
  if (req.auth!.role !== "owner") {
    res.status(403).json({ error: "Only the owner can close the account" });
    return;
  }
  next();
});

// { confirmEmail, hasRecords: true }: their own sign in email typed out, and a tick that they know about the records
accountRouter.post("/close", async (req, res) => {
  const body = readBody(req, res, ["confirmEmail", "hasRecords"]);
  if (!body) return;
  const caller = req.auth!;
  if (body.hasRecords !== true) {
    res.status(400).json({ error: "Tick that you know how long you have to download your records" });
    return;
  }
  if (!emailMatches(body.confirmEmail, caller.email)) {
    res.status(400).json({ error: "That isn't the email you sign in with" });
    return;
  }
  let closedAt = caller.accountClosedAt;
  if (!closedAt) {
    // No more payments, before anything closes. If Stripe can't be reached the account stays open, so nobody is ever
    // charged for a closed one.
    const settings = stripeSettings();
    const billing = settings ? await readBilling(caller.orgId) : null;
    // Even with no plan saved: one may have started whose answer was lost
    if (settings && billing) {
      try {
        await stopPlanForSure(settings, billing);
      } catch (caught) {
        if (!(caught instanceof StripeError)) throw caught;
        console.error("A plan wasn't stopped, so the account stayed open:", describeError(caught));
        res.status(409).json({ error: "We couldn't stop your payments just now, so your account is still open. Try again in a minute" });
        return;
      }
    }
    closedAt = await closeAccountNow(caller);
    if (!closedAt) {
      res.status(409).json({ error: "The account was just changed somewhere else. Reload the page" });
      return;
    }
  }
  await switchOffEverything(caller);
  res.json({ closedAt, deletesAt: deletesAt(closedAt) });
});

accountRouter.post("/reopen", async (req, res) => {
  if (!readBody(req, res, [])) return;
  const caller = req.auth!;
  if (caller.accountClosedAt) {
    // The trial or the plan ran out, so only a plan opens it (routes/billing.ts)
    if (stripeSettings()) {
      const billing = await readBilling(caller.orgId);
      if (billing && !inGoodStanding(standingOf(billing)) && standingOf(billing) !== "needsCard") {
        res.status(409).json({ error: "Your free time has run out. Choose a plan on the Billing page to open your account again" });
        return;
      }
    }
    if (!(await openAccountAgain(caller, caller.accountClosedAt))) {
      res.status(409).json({ error: "The account was just changed somewhere else. Reload the page" });
      return;
    }
  }
  res.json({ closedAt: null, deletesAt: null });
});

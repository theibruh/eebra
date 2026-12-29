import { activityOf } from "@eebra/core/activity";
import { closesAt, emailDue, endedWhy, inGoodStanding, type EndedWhy, type BillingRecord } from "@eebra/core/billing";
import { billingEmail } from "@eebra/core/billing-emails";
import { closeAccountNow, eebraItself, switchOffEverything } from "../account-state";
import { describeError } from "../safe-log";
import type { StripeSettings } from "../stripe/settings";
import { changePlanIfDue, forgetOldTrialNotes, listBilling, matchStores, moveTrialEnd, noteEmailed, readBilling, readOrg, refreshBilling, standingOf, stopPlanForSure } from "./billing-store";
import { currentMailer } from "./mailer";

// The nightly look at every trial and plan: asks Stripe again in case a message was missed, sends the email that is due,
// and closes an account whose trial or plan ran out. One business in trouble never holds up the others.

export interface NightResult {
  looked: number;
  emailed: number;
  closed: number;
  // Something failed, or there was no time left. The next night carries on.
  unfinished: number;
}

export async function lookAtBilling(settings: StripeSettings | null, now: number, deadline: number): Promise<NightResult> {
  const result: NightResult = { looked: 0, emailed: 0, closed: 0, unfinished: 0 };
  if (!settings) return result;
  await forgetOldTrialNotes(now);
  // The ones Stripe was asked about longest ago first, so a night that runs out of time still gets round to everyone
  const all = (await listBilling()).sort((left, right) => (left.askedStripeAt ?? 0) - (right.askedStripeAt ?? 0));
  for (const { orgId } of all) {
    if (Date.now() >= deadline) {
      result.unfinished += 1;
      continue;
    }
    try {
      result.looked += 1;
      await lookAtOne(settings, orgId, now, result);
    } catch (caught) {
      console.error("A business's billing wasn't looked at:", describeError(caught));
      result.unfinished += 1;
    }
  }
  return result;
}

async function lookAtOne(settings: StripeSettings, orgId: string, now: number, result: NightResult): Promise<void> {
  const org = await readOrg(orgId);
  let billing = await readBilling(orgId);
  if (!org || !billing) return;
  // Nothing at Stripe can change by itself for a business that never tried to choose a plan. A try whose answer was lost
  // leaves planBusyUntil behind.
  if (billing.plan || billing.failedSince || billing.opensWithPlan || billing.planBusyUntil) billing = await refreshBilling(settings, orgId);
  if (!billing || org.closedAt) return;
  await matchStores(settings, orgId);
  billing = await changePlanIfDue(settings, (await readBilling(orgId)) ?? billing, Math.max(now, Date.now()));
  if (!billing) return;

  const kind = emailDue(billing, now);
  const mailer = currentMailer();
  // Never earlier than the trouble it is about, or it would go out again tomorrow
  const at = new Date(Math.max(now, Date.now())).toISOString();
  const trialEnds = kind === "trialSoon" && mailer ? await moveTrialEnd(billing, at) : billing.trialEndsAt;
  if (trialEnds) billing = { ...billing, trialEndsAt: trialEnds };
  if (kind && mailer && trialEnds !== null) {
    await mailer(org.ownerEmail ?? billing.ownerEmail, billingEmail(kind, billing, settings.website, Date.parse(at)));
    await noteEmailed(orgId, kind, billing, at);
    billing = { ...billing, emailed: { ...billing.emailed, [kind]: at } };
    result.emailed += 1;
  }

  const due = closesAt(billing);
  if (due === null || due > Math.max(now, Date.now())) return;
  await closeForBilling(settings, billing, result);
}

const WHY: Record<EndedWhy, string> = { payment: "a payment didn't go through for 14 days", plan: "the plan was stopped", trial: "the free trial ended with no plan" };

async function closeForBilling(settings: StripeSettings, seen: BillingRecord, result: NightResult): Promise<void> {
  const { orgId } = seen;
  // Asked at the last moment, so a plan chosen or paid for while this ran is never cut off
  const billing = await refreshBilling(settings, orgId);
  if (!billing) return;
  const state = standingOf(billing);
  if (inGoodStanding(state) || closesAt(billing) === null) return;
  // First no more payments, then closed. The other way round could charge a closed business.
  await stopPlanForSure(settings, billing);
  const why = WHY[endedWhy(billing)];
  const by = eebraItself(orgId, null);
  if (!(await closeAccountNow(by, activityOf.accountClosedByEebra(why)))) return;
  await switchOffEverything(by);
  await refreshBilling(settings, orgId);
  result.closed += 1;
}

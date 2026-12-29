import { createHmac } from "node:crypto";
import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { activityOf } from "@eebra/core/activity";
import { trialEndsAt } from "@eebra/core/account-closing";
import { BILLING_KEY, billingStateOf, inTrial, storesToPayFor, planChangeDue, trialEndAfterEmail, trialNoteForgottenAt, TRIAL_USED_KEY, type BillingRecord, type PlanKind, type SavedPlan, type TrialEmail } from "@eebra/core/billing";
import type { AuthenticatedContext, OrgRecord } from "@eebra/core/types";
import { eebraItself, openAccountAgain } from "../account-state";
import { activityPut, saveTogether, type TransactItem } from "../activity-log";
import { listLiveStores } from "../live-stores";
import { queryAllPages } from "../query-pages";
import { describeError } from "../safe-log";
import { refusedAt } from "../staff-logins";
import type { StripeSettings } from "../stripe/settings";
import { deleteCustomer, dropDraftInvoice, endPlanNow, readCardPage, readCustomer, readPlan, setStopping, setStores, StripeError, switchPlan, useCard, type StripePlan } from "../stripe/stripe-client";

// What Eebra keeps about a business's trial, card and plan, and how it is kept the same as Stripe's. Stripe is always the
// one that knows: a message from it only means "look again" (refreshBilling), and nothing in a message is believed.

const billingDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const billingTableName = process.env.EEBRA_TABLE_NAME!;
export const billingKeyOf = (orgId: string) => ({ PK: `ORG#${orgId}`, SK: "BILLING" });
const metaKeyOf = (orgId: string) => ({ PK: `ORG#${orgId}`, SK: "META" });

export async function readBilling(orgId: string): Promise<BillingRecord | null> {
  const found = await billingDocClient.send(new GetCommand({ TableName: billingTableName, Key: billingKeyOf(orgId), ConsistentRead: true }));
  return (found.Item as BillingRecord | undefined) ?? null;
}

export async function readOrg(orgId: string): Promise<OrgRecord | null> {
  const found = await billingDocClient.send(new GetCommand({ TableName: billingTableName, Key: metaKeyOf(orgId), ConsistentRead: true }));
  return (found.Item as OrgRecord | undefined) ?? null;
}

export const countStores = async (orgId: string): Promise<number> => (await listLiveStores(orgId)).length;

// Kept from the moment they give their ABN, before any card
export async function keepCustomer(org: { orgId: string; email: string }, abn: string, customerId: string): Promise<void> {
  await billingDocClient.send(
    new UpdateCommand({
      TableName: billingTableName,
      Key: billingKeyOf(org.orgId),
      // The ABN stays as it was once the trial began, or it could be swapped for one that never had a trial
      UpdateExpression: "SET orgId = :org, ownerEmail = :email, customerId = :customer, abn = :abn, GSI1PK = :list, GSI1SK = :org",
      ConditionExpression: "attribute_not_exists(trialStartedAt)",
      ExpressionAttributeValues: { ":org": org.orgId, ":email": org.email, ":customer": customerId, ":abn": abn, ":list": BILLING_KEY },
    }),
  );
}

// ---------------------------------------------------------------- one trial for each business

// Scrambled with our own key, so the note can be matched but never read back
function trialNotesOf(settings: StripeSettings, facts: { abn: string; email: string; fingerprint: string }): string[] {
  const scramble = (kind: string, value: string) => `${TRIAL_USED_KEY}#${kind}#${createHmac("sha256", settings.noteKey).update(`${kind}:${value}`).digest("base64url")}`;
  return [scramble("abn", facts.abn), scramble("email", facts.email.trim().toLowerCase()), ...(facts.fingerprint ? [scramble("card", facts.fingerprint)] : [])];
}

// The owner is back from Stripe's card page, or Stripe says it is finished. Safe to run twice, or by both at once.
// "waiting": the page isn't finished. "notYours": that page belongs to another business.
export async function finishCard(settings: StripeSettings, orgId: string, sessionId: string): Promise<"saved" | "waiting" | "notYours"> {
  const billing = await readBilling(orgId);
  if (!billing) return "notYours";
  const page = await readCardPage(settings, sessionId);
  if (!page) return "waiting";
  if (page.customerId !== billing.customerId) return "notYours";
  // An address kept from an earlier visit must not bring an old card back
  if (billing.card && billing.trialStartedAt) return "saved";
  await useCard(settings, billing.customerId, page.card.id);
  const now = Date.now();
  const startedAt = new Date(now).toISOString();
  const notes = trialNotesOf(settings, { abn: billing.abn, email: billing.ownerEmail, fingerprint: page.fingerprint });
  try {
    await saveTogether([
      {
        Update: {
          TableName: billingTableName,
          Key: billingKeyOf(orgId),
          UpdateExpression: "SET card = :card, trialStartedAt = :now, trialEndsAt = :end, trialNotes = :notes REMOVE trialRefused",
          ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(trialStartedAt) AND (attribute_not_exists(#plan) OR #plan = :none)",
          ExpressionAttributeNames: { "#plan": "plan" },
          ExpressionAttributeValues: { ":card": page.card, ":now": startedAt, ":end": trialEndsAt(startedAt), ":notes": notes, ":none": null },
        },
      },
      { Update: { TableName: billingTableName, Key: metaKeyOf(orgId), UpdateExpression: "SET billingStartedAt = :now", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":now": startedAt } } },
      ...notes.map((note): TransactItem => ({ Put: { TableName: billingTableName, Item: { PK: note, SK: "USED", orgId, usedAt: startedAt }, ConditionExpression: "attribute_not_exists(PK) OR orgId = :org", ExpressionAttributeValues: { ":org": orgId } } })),
    ]);
  } catch (caught) {
    // The other one of the two got there first
    if (refusedAt(caught, 0)) return "saved";
    if (!notes.some((_, index) => refusedAt(caught, index + 2))) throw caught;
    // The ABN, the email or the card had a trial with another business
    await billingDocClient.send(
      new UpdateCommand({
        TableName: billingTableName,
        Key: billingKeyOf(orgId),
        UpdateExpression: "SET card = :card, trialRefused = :yes",
        ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(trialStartedAt)",
        ExpressionAttributeValues: { ":card": page.card, ":yes": true },
      }),
    ).catch((clash: unknown) => {
      if (!(clash instanceof ConditionalCheckFailedException)) throw clash;
    });
  }
  return "saved";
}

// ---------------------------------------------------------------- the same as Stripe

const savedPlanOf = (plan: StripePlan): SavedPlan => ({ kind: plan.kind, stores: plan.stores, subscriptionId: plan.subscriptionId, itemId: plan.itemId, paidUntil: plan.paidUntil, stopping: plan.stopping });

// Asks Stripe about the card and the plan and saves the answer. Opens the account again when a plan was chosen for that. A
// closed account with any other running plan has it stopped, so a lost answer or a late message can't leave one charging.
export async function refreshBilling(settings: StripeSettings, orgId: string, again = false): Promise<BillingRecord | null> {
  const before = await readBilling(orgId);
  if (!before) return null;
  const askedAt = Date.now();
  const [customer, plan] = await Promise.all([readCustomer(settings, before.customerId), readPlan(settings, before.customerId)]);
  const now = new Date(askedAt).toISOString();
  const after: BillingRecord = {
    ...before,
    // A card that can't be read now is no reason to forget the one we know
    card: customer?.card ?? before.card ?? null,
    plan: plan ? savedPlanOf(plan) : null,
    // Stripe giving up on a payment ends its plan, and the owner still has the days they were promised
    failedSince: plan ? (plan.owing ? (before.failedSince ?? now) : null) : (before.failedSince ?? null),
    planEndedAt: plan ? null : before.plan ? now : (before.planEndedAt ?? null),
    askedStripeAt: askedAt,
  };
  try {
    await saveTogether([
      {
        Update: {
          TableName: billingTableName,
          Key: billingKeyOf(orgId),
          UpdateExpression: "SET card = :card, #plan = :plan, failedSince = :failed, planEndedAt = :ended, askedStripeAt = :asked",
          // An answer asked for earlier never replaces a later one
          ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(askedStripeAt) OR askedStripeAt <= :asked)",
          ExpressionAttributeNames: { "#plan": "plan" },
          ExpressionAttributeValues: { ":card": after.card, ":plan": after.plan, ":failed": after.failedSince, ":ended": after.planEndedAt, ":asked": askedAt },
        },
      },
      // A plan also lets in a business that never had a trial
      ...(after.plan ? [{ Update: { TableName: billingTableName, Key: metaKeyOf(orgId), UpdateExpression: "SET billingStartedAt = if_not_exists(billingStartedAt, :now)", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":now": now } } }] : []),
    ]);
  } catch (caught) {
    if (!refusedAt(caught, 0)) throw caught;
    return readBilling(orgId);
  }
  if (after.opensWithPlan && after.plan && !after.failedSince) await openForPlan(orgId, after.ownerEmail);
  else if (!again && after.plan && !after.plan.stopping && !after.opensWithPlan && (await readOrg(orgId))?.closedAt) {
    await stopPlan(settings, after);
    return refreshBilling(settings, orgId, true);
  }
  return after;
}

async function openForPlan(orgId: string, email: string): Promise<void> {
  const org = await readOrg(orgId);
  if (org?.closedAt && !(await openAccountAgain(eebraItself(orgId, org.closedAt, email), org.closedAt))) return;
  await billingDocClient.send(new UpdateCommand({ TableName: billingTableName, Key: billingKeyOf(orgId), UpdateExpression: "REMOVE opensWithPlan", ConditionExpression: "attribute_exists(PK)" }));
}

// Keeps the number of stores paid for the same as the number there are. Never throws: the store was already saved, and the
// nightly look puts right whatever failed here.
export async function matchStores(settings: StripeSettings | null, orgId: string): Promise<void> {
  if (!settings) return;
  try {
    const billing = await readBilling(orgId);
    // A plan with a payment owing is left as it is until that is settled
    if (!billing?.plan || billing.failedSince) return;
    const stores = storesToPayFor(await countStores(orgId));
    // One that is stopping has no next bill to take money off, but a store added to it is still paid for
    if (stores === billing.plan.stores || (billing.plan.stopping && stores < billing.plan.stores)) return;
    await setStores(settings, billing.plan, stores);
    await refreshBilling(settings, orgId);
  } catch (caught) {
    console.error("The number of stores on a plan wasn't changed:", describeError(caught));
  }
}

// ---------------------------------------------------------------- stopping

// No more payments. In the trial, or with a payment owing, the plan ends now; otherwise the time paid for is kept.
// Stripe is asked what is running first, since what we saved may be from before an answer that was lost.
export async function stopPlan(settings: StripeSettings, billing: BillingRecord, now = Date.now()): Promise<void> {
  const plan = await readPlan(settings, billing.customerId);
  if (!plan) return;
  // Today's bill is written but not charged. It is dropped, and there is no paid time left to keep.
  if (plan.invoice === "draft") await dropDraftInvoice(settings, plan.invoiceId);
  if (plan.invoice === "draft" || inTrial(billing, now) || plan.owing || billing.failedSince) await endPlanNow(settings, plan.subscriptionId);
  else if (!plan.stopping) await setStopping(settings, plan.subscriptionId, true);
}

// The same, and sure of it: throws unless Stripe says nothing more will be charged
export async function stopPlanForSure(settings: StripeSettings, billing: BillingRecord): Promise<void> {
  await stopPlan(settings, billing);
  const after = await refreshBilling(settings, billing.orgId);
  if (after?.plan && !after.plan.stopping) throw new StripeError("noAnswer", "stillRunning");
}

// ---------------------------------------------------------------- monthly to yearly, or back

// Null stays on the plan they have
export async function keepNextKind(orgId: string, kind: PlanKind | null): Promise<void> {
  await billingDocClient.send(
    new UpdateCommand({ TableName: billingTableName, Key: billingKeyOf(orgId), UpdateExpression: "SET nextKind = :kind", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":kind": kind } }),
  );
}

// Makes a waiting change at Stripe once it is close enough to the next payment
export async function changePlanIfDue(settings: StripeSettings, billing: BillingRecord, now: number): Promise<BillingRecord | null> {
  if (!planChangeDue(billing, now)) return billing;
  const running = await readPlan(settings, billing.customerId);
  // Never while a bill is on its way: the change would hide it
  if (!running || running.owing || running.invoice || running.stopping) return refreshBilling(settings, billing.orgId);
  if (running.kind !== billing.nextKind) await switchPlan(settings, running, billing.nextKind!, storesToPayFor(await countStores(billing.orgId)));
  await keepNextKind(billing.orgId, null);
  return refreshBilling(settings, billing.orgId);
}

export const standingOf = (billing: BillingRecord | null) => billingStateOf(billing, Date.now());

// Before the first email goes out. Null when they just chose a plan, so there is nothing to warn about.
export async function moveTrialEnd(billing: BillingRecord, sentAt: string): Promise<string | null> {
  const end = trialEndAfterEmail(billing.trialEndsAt!, sentAt);
  if (end === billing.trialEndsAt) return end;
  try {
    await billingDocClient.send(
      new UpdateCommand({
        TableName: billingTableName,
        Key: billingKeyOf(billing.orgId),
        UpdateExpression: "SET trialEndsAt = :end",
        ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(#plan) OR #plan = :none) AND (attribute_not_exists(planBusyUntil) OR planBusyUntil < :now)",
        ExpressionAttributeNames: { "#plan": "plan" },
        ExpressionAttributeValues: { ":end": end, ":none": null, ":now": Date.now() },
      }),
    );
    return end;
  } catch (caught) {
    if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
    return null;
  }
}

export async function noteEmailed(orgId: string, kind: TrialEmail, billing: BillingRecord, at: string): Promise<void> {
  await billingDocClient.send(
    new UpdateCommand({
      TableName: billingTableName,
      Key: billingKeyOf(orgId),
      UpdateExpression: "SET emailed = :emailed",
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeValues: { ":emailed": { ...billing.emailed, [kind]: at } },
    }),
  );
}

// ---------------------------------------------------------------- when a business is deleted

// Before the business itself goes: ends the plan and removes the card at Stripe, and takes its name off the notes of its
// trial, which stay two more years. Throws when Stripe can't be reached, so the next night tries the whole thing again.
export async function forgetBilling(settings: StripeSettings | null, orgId: string, now: number): Promise<void> {
  const billing = await readBilling(orgId);
  if (!billing) return;
  if (!settings) throw new StripeError("noAnswer", "switchedOff");
  await deleteCustomer(settings, billing.customerId);
  const forgetAt = trialNoteForgottenAt(now);
  for (const note of billing.trialNotes ?? []) {
    try {
      await billingDocClient.send(
        new UpdateCommand({
          TableName: billingTableName,
          Key: { PK: note, SK: "USED" },
          UpdateExpression: "SET GSI1PK = :list, GSI1SK = :order REMOVE orgId",
          ConditionExpression: "orgId = :org",
          ExpressionAttributeValues: { ":list": TRIAL_USED_KEY, ":order": forgetAt, ":org": orgId },
        }),
      );
    } catch (caught) {
      // Done on an earlier night that was cut off
      if (!(caught instanceof ConditionalCheckFailedException)) throw caught;
    }
  }
}

export async function forgetOldTrialNotes(now: number): Promise<number> {
  const due = await queryAllPages<{ PK: string; SK: string }>(billingDocClient, {
    TableName: billingTableName,
    IndexName: "gsi1",
    KeyConditionExpression: "GSI1PK = :list AND GSI1SK <= :now",
    ExpressionAttributeValues: { ":list": TRIAL_USED_KEY, ":now": new Date(now).toISOString() },
  });
  for (const { PK, SK } of due) await billingDocClient.send(new DeleteCommand({ TableName: billingTableName, Key: { PK, SK } }));
  return due.length;
}

export async function listBilling(): Promise<BillingRecord[]> {
  return queryAllPages<BillingRecord>(billingDocClient, {
    TableName: billingTableName,
    IndexName: "gsi1",
    KeyConditionExpression: "GSI1PK = :list",
    ExpressionAttributeValues: { ":list": BILLING_KEY },
  });
}

// The lasting proof of each yes to a plan: who, when, and the price they saw. And the hold on starting a plan, so a double
// tap or two tabs can't start two. Stripe's lists can run a moment behind, so the hold outlasts one request.
export const PLAN_HOLD_MS = 60_000;
export async function agreeToPlan(input: { by: AuthenticatedContext; kind: string; stores: number; price: string; opensAccount: boolean }): Promise<boolean> {
  const { orgId, userId, email } = input.by;
  const now = Date.now();
  const at = new Date(now).toISOString();
  try {
    await saveTogether([
      {
        Update: {
          TableName: billingTableName,
          Key: billingKeyOf(orgId),
          UpdateExpression: `SET planBusyUntil = :until${input.opensAccount ? ", opensWithPlan = :yes" : ""}`,
          ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(planBusyUntil) OR planBusyUntil < :now)",
          ExpressionAttributeValues: { ":until": now + PLAN_HOLD_MS, ":now": now, ...(input.opensAccount ? { ":yes": true } : {}) },
        },
      },
      {
        Put: {
          TableName: billingTableName,
          Item: { PK: `ORG#${orgId}`, SK: `PLANAGREED#${at}`, orgId: orgId, userId: userId, email: email, plan: input.kind, stores: input.stores, price: input.price, agreedAt: at },
          ConditionExpression: "attribute_not_exists(PK)",
        },
      },
      activityPut(input.by, null, activityOf.planChosen(input.price), at),
    ]);
    return true;
  } catch (caught) {
    if (!refusedAt(caught, 0)) throw caught;
    return false;
  }
}
// refused: no plan came of it, so it no longer opens a closed account either
export async function letGoOfPlan(orgId: string, refused = false): Promise<void> {
  await billingDocClient.send(new UpdateCommand({ TableName: billingTableName, Key: billingKeyOf(orgId), UpdateExpression: refused ? "REMOVE planBusyUntil, opensWithPlan" : "REMOVE planBusyUntil", ConditionExpression: "attribute_exists(PK)" }));
}

import { Link } from "react-router-dom";
import { dollars, periodWord, STORE_PRICE_CENTS, TRIAL_EMAIL_DAYS } from "@eebra/core/billing";
import type { WhoAmIPayload } from "../api-client";
import { dateWords } from "../dates";

const DAY_MS = 24 * 60 * 60 * 1000;
// How long before a stopped plan ends the Dashboard says so
const STOPPING_DAYS = 31;

// What one more store does to the bill, or null when it changes nothing now: no plan yet, one with a
// payment owing, or the first store, which the plan already covers.
export function anotherStoreWords(billing: WhoAmIPayload["billing"], stores: number): string | null {
  const plan = billing?.plan;
  if (!plan || (billing.state !== "paying" && billing.state !== "chosen" && billing.state !== "stopping") || stores === 0) return null;
  const adds = `This adds ${dollars(STORE_PRICE_CENTS[plan.kind])} a ${periodWord(plan.kind)} to your plan`;
  if (billing.state === "stopping") return `Your plan stops on ${dateWords(plan.paidUntil)}. Today your card is charged for this store for the days until then.`;
  return billing.state === "chosen" ? `${adds}. Nothing to pay until ${dateWords(plan.paidUntil)}.` : `${adds}. Today your card is charged only for the days left until ${dateWords(plan.paidUntil)}.`;
}

// One line at the top of the owner's Dashboard, only when something about the trial or a payment needs them
export function BillingReminder({ billing }: { billing: NonNullable<WhoAmIPayload["billing"]> }) {
  const line = lineFor(billing);
  if (!line) return null;
  return (
    <p className={line.bad ? "bannerProblem billingReminder" : "bannerNotice billingReminder"}>
      <span>{line.words}</span>
      <Link to="/billing">{line.go}</Link>
    </p>
  );
}

function lineFor({ state, plan, trialEndsAt, payBy, ended }: NonNullable<WhoAmIPayload["billing"]>): { words: string; go: string; bad: boolean } | null {
  if (state === "failed") return { words: `Your payment didn't go through. Everything still works. Pay by ${payBy ? dateWords(payBy) : "the date on the Billing page"} or your account closes.`, go: "Fix my payment", bad: true };
  if (state === "over") return { words: ended === "trial" ? "Your free trial has ended and you weren't charged. Choose a plan to keep using Eebra." : "Your plan has ended. Choose a plan to keep using Eebra.", go: "Choose a plan", bad: true };
  if (state === "stopping" && plan && Date.parse(plan.paidUntil) - Date.now() < STOPPING_DAYS * DAY_MS) return { words: `Your plan stops on ${dateWords(plan.paidUntil)}. After that your account closes, and rosters and clock ins stop.`, go: "Keep my plan", bad: false };
  if (state !== "trial" || !trialEndsAt) return null;
  const left = Date.parse(trialEndsAt) - Date.now();
  if (left > TRIAL_EMAIL_DAYS * DAY_MS) return null;
  return { words: `Your free trial ends on ${dateWords(trialEndsAt)}. You won't be charged, but your account closes unless you choose a plan.`, go: "Choose a plan", bad: false };
}

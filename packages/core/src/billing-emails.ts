// The emails about a trial or a payment. Only the owner gets them.
import { CLOSED_ACCOUNT_DAYS } from "./account-closing.ts";
import { closesAt, PAYMENT_GRACE_DAYS, pricePhrase, STORE_PRICE_CENTS, dollars, type BillingRecord, type TrialEmail } from "./billing.ts";
import { SUPPORT_EMAIL } from "./constants.ts";

export interface EmailWords {
  subject: string;
  text: string;
  html: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
// "Friday 25 June 2027", in Sydney
export const emailDay = (at: number): string => new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(at).replace(",", "");
const escape = (text: string) => text.replace(/[&<>"]/g, (mark) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[mark]!);

function build(subject: string, paragraphs: string[], button: string, link: string): EmailWords {
  const foot = `Questions? Email ${SUPPORT_EMAIL}`;
  return {
    subject,
    text: [...paragraphs, `${button}: ${link}`, foot].join("\n\n"),
    html:
      `<div style="font:16px/1.6 Arial,sans-serif;color:#1d1f2a;max-width:560px;margin:auto;padding:16px">` +
      paragraphs.map((words) => `<p>${escape(words)}</p>`).join("") +
      `<p><a href="${escape(link)}" style="display:inline-block;background:#0d6b6b;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none">${escape(button)}</a></p>` +
      `<p style="color:#6a6555;font-size:14px">${escape(foot)}</p></div>`,
  };
}

const PRICE = `${dollars(STORE_PRICE_CENTS.monthly)} a month per store, or ${dollars(STORE_PRICE_CENTS.yearly)} a year`;

export function billingEmail(kind: TrialEmail, billing: BillingRecord, website: string, now: number): EmailWords {
  const link = `${website.replace(/\/+$/, "")}/billing`;
  if (kind === "paymentFailed") {
    const due = emailDay(now + PAYMENT_GRACE_DAYS * DAY_MS);
    const amount = billing.plan ? ` for ${pricePhrase(billing.plan.kind, billing.plan.stores)}` : "";
    return build("Your Eebra payment didn't go through", [
      `We couldn't take your payment${amount}. Everything still works for now.`,
      `Please pay by ${due}, with this card or another one. After that your account closes, and rosters, clock ins and the tablet stop.`,
    ], "Fix my payment", link);
  }
  // The day it really closes: 14 days from this email if it went out late
  const closes = kind === "trialSoon" ? closesAt({ ...billing, emailed: { ...billing.emailed, trialSoon: new Date(now).toISOString() } }) : closesAt(billing);
  const day = emailDay(closes ?? now);
  const nothing = `Don't want it? Do nothing. Your card won't be charged. Your account closes on ${day}, and rosters, clock ins and the tablet stop. You then have ${CLOSED_ACCOUNT_DAYS} days to download your records.`;
  return kind === "trialSoon"
    ? build(`Your Eebra trial ends on ${day}`, [`Your free trial is nearly over. It ends on ${day}.`, `Want to keep Eebra? Choose a plan. It's ${PRICE}, with any number of staff. You keep the free time you have left.`, nothing], "Choose a plan", link)
    : build("Your Eebra trial is about to end", [`Your free trial ends on ${day}.`, `To keep your rosters and clock ins going, choose a plan before then. It's ${PRICE}.`, nothing], "Choose a plan", link);
}

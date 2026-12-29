import { lookAtBilling } from "./billing/nightly";
import { deleteClosedAccounts } from "./closed-accounts";
import { describeError } from "./safe-log";
import { stripeSettings } from "./stripe/settings";

// What the nightly timer runs: first every trial and plan, for at most half the time, then the closed accounts that are due.
// It stops itself a minute before AWS would cut it off, and the next night carries on.
export const handler = async (_event: unknown, context: { getRemainingTimeInMillis: () => number }) => {
  const left = Math.max(0, context.getRemainingTimeInMillis() - 60_000);
  const start = Date.now();
  try {
    const billing = await lookAtBilling(stripeSettings(), start, start + left / 2);
    console.log(`Billing: ${billing.looked} looked at, ${billing.emailed} emailed, ${billing.closed} closed, ${billing.unfinished} to finish next time`);
  } catch (caught) {
    // Trouble with billing never stops the deletes the privacy policy promises
    console.error("The nightly look at billing stopped:", describeError(caught));
  }
  const result = await deleteClosedAccounts(Date.now(), start + left);
  console.log(`Closed accounts: ${result.due} due, ${result.deleted} deleted, ${result.unfinished} to finish next time`);
  return result;
};

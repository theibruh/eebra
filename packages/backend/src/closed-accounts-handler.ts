import { deleteClosedAccounts } from "./closed-accounts";

// What the daily timer runs. It stops itself a minute before AWS would cut it off, and the next day carries on.
export const handler = async (_event: unknown, context: { getRemainingTimeInMillis: () => number }) => {
  const result = await deleteClosedAccounts(Date.now(), Date.now() + Math.max(0, context.getRemainingTimeInMillis() - 60_000));
  console.log(`Closed accounts: ${result.due} due, ${result.deleted} deleted, ${result.unfinished} to finish next time`);
  return result;
};

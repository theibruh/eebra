import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";

const BUSY_ERRORS = new Set(["ThrottlingException", "ProvisionedThroughputExceededException", "RequestLimitExceeded"]);
const BUSY_REASONS = new Set(["ThrottlingError", "ProvisionedThroughputExceeded"]);

// Did DynamoDB turn this away for being over a limit, after the SDK's own tries? Nothing is wrong with the request.
export function isTableBusy(caught: unknown): boolean {
  if (caught instanceof TransactionCanceledException) {
    const codes = (caught.CancellationReasons ?? []).map((reason) => reason.Code ?? "None").filter((code) => code !== "None");
    return codes.some((code) => BUSY_REASONS.has(code)) && codes.every((code) => BUSY_REASONS.has(code) || code === "TransactionConflict");
  }
  return caught instanceof Error && BUSY_ERRORS.has(caught.name);
}

// Was a save refused because of what is in the table, such as someone changing it first? A busy table is not that:
// those errors go on to app.ts, which answers 503, so the tablet keeps the tap instead of being told it clashed.
export function wasRefused(caught: unknown): caught is TransactionCanceledException {
  return caught instanceof TransactionCanceledException && !isTableBusy(caught);
}

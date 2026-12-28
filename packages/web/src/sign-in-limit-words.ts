import { SUPPORT_EMAIL } from "@eebra/core/constants";

// What Cognito's limits read as on the pages before sign in, so nobody is told their own details are wrong when they
// aren't. Null when it was something else.
export function limitWords(caught: unknown): string | null {
  if (!(caught instanceof Error)) return null;
  if (caught.name === "LimitExceededException" && /daily email limit/i.test(caught.message)) {
    return `Eebra can't send more emails today. Try again tomorrow, or email ${SUPPORT_EMAIL} and we'll help.`;
  }
  if (caught.name === "LimitExceededException" || caught.name === "TooManyRequestsException" || caught.name === "TooManyFailedAttemptsException") {
    return "Too many tries. Wait a few minutes and try again.";
  }
  return null;
}

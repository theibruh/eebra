// One request to the Eebra API: the sign in, a retry for a lost connection, and words for what went wrong
import { fetchAuthSession } from "aws-amplify/auth";

export class ApiRejection extends Error {
  readonly statusCode: number;
  // Set when a staff delete is refused because the person is still rostered
  readonly nextShiftDate: string | null;
  // What went wrong with Xero, when that is what the refusal is about
  readonly xero: string | null;

  // The whole business's account is closed, so this is no fault of what was asked
  readonly accountClosed: boolean;

  constructor(statusCode: number, message: string, nextShiftDate: string | null = null, xero: string | null = null, accountClosed = false) {
    super(message);
    this.statusCode = statusCode;
    this.nextShiftDate = nextShiftDate;
    this.xero = xero;
    this.accountClosed = accountClosed;
  }
}

export const apiRoot = import.meta.env.VITE_API_URL.replace(/\/+$/, "");

const READ_RETRY_MS = 800;

export const UNREACHABLE_MESSAGE = "Couldn't reach Eebra. Check your connection and try again.";

// What the person sees. Refusals such as 400 or 409 carry a message written for them, so those pass through.
function messageForUser(status: number, serverMessage: string | undefined): string {
  if (status === 401) return "Your sign in has expired. Sign out and sign in again.";
  // A 429 from Eebra itself (such as the daily invite email limit) explains itself
  if (status === 429) return serverMessage ?? "Eebra is temporarily unavailable. Try again in a minute.";
  // A busy or switched off service answers 502, 503 or 504 before any of our code runs
  if (status === 502 || status === 503 || status === 504) return "Eebra is temporarily unavailable. Try again in a minute.";
  if (status >= 500) return "Something went wrong on our end. Try again.";
  // Signed in before the sign up finished saving, which takes a few seconds
  if (status === 403 && serverMessage === "User not provisioned in database") return "Your account is still being set up. Wait a few seconds, then try again.";
  return serverMessage ?? "That didn't work. Try again.";
}

async function buildBearerHeader(): Promise<Record<string, string>> {
  const liveSession = await fetchAuthSession();
  const accessToken = liveSession.tokens?.accessToken?.toString();
  if (!accessToken) {
    throw new ApiRejection(401, "You are signed out.");
  }
  return { Authorization: `Bearer ${accessToken}` };
}

// Told about every "you may not", which can mean the person's role or stores were just changed
let refusalListener: () => void = () => undefined;
export function onRefusal(listener: () => void): void {
  refusalListener = listener;
}

export async function callApi<ReplyShape>(
  route: string,
  verb: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" = "GET",
  jsonPayload?: unknown,
): Promise<ReplyShape> {
  // The console keeps the technical detail for debugging. Never log tokens or request bodies.
  const callName = `${verb} ${route}`;
  let reply: Response;
  try {
    const outgoingHeaders = await buildBearerHeader();
    if (jsonPayload !== undefined) {
      outgoingHeaders["Content-Type"] = "application/json";
    }
    const send = () =>
      fetch(`${apiRoot}${route}`, {
        method: verb,
        headers: outgoingHeaders,
        body: jsonPayload !== undefined ? JSON.stringify(jsonPayload) : undefined,
      });
    // A dropped connection is tried once more, for reads only: a save might have landed before its reply was lost
    reply =
      verb === "GET"
        ? await send().catch(async () => {
            await new Promise((resume) => setTimeout(resume, READ_RETRY_MS));
            return send();
          })
        : await send();
  } catch (cause) {
    console.error(`[api] ${callName} got no reply`, cause);
    if (cause instanceof ApiRejection) {
      if (cause.statusCode === 401) refusalListener();
      throw cause;
    }
    throw new ApiRejection(0, UNREACHABLE_MESSAGE);
  }

  if (!reply.ok) {
    const failureBody = await reply.json().catch(() => null);
    if (reply.status === 401 || reply.status === 403) refusalListener();
    console.error(`[api] ${callName} failed with status ${reply.status}`, failureBody);
    throw new ApiRejection(
      reply.status,
      messageForUser(reply.status, failureBody?.error),
      failureBody?.nextShiftDate ?? null,
      failureBody?.xero ?? null,
      failureBody?.accountClosed === true,
    );
  }

  // A 204 reply has no body to parse
  if (reply.status === 204) {
    return undefined as ReplyShape;
  }
  return (await reply.json()) as ReplyShape;
}

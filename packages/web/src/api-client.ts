import { fetchAuthSession } from "aws-amplify/auth";

export interface WhoAmIPayload {
  orgId: string;
  userId: string;
  email: string;
  role: string;
  storeIds: string[];
}

export class ApiRejection extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

const apiRoot = import.meta.env.VITE_API_URL.replace(/\/+$/, "");

async function buildBearerHeader(): Promise<Record<string, string>> {
  const liveSession = await fetchAuthSession();
  const accessToken = liveSession.tokens?.accessToken?.toString();
  if (!accessToken) {
    throw new ApiRejection(401, "You are signed out.");
  }
  return { Authorization: `Bearer ${accessToken}` };
}

export async function fetchWhoAmI(): Promise<WhoAmIPayload> {
  const reply = await fetch(`${apiRoot}/me`, { headers: await buildBearerHeader() });
  if (!reply.ok) {
    const failureBody = await reply.json().catch(() => null);
    throw new ApiRejection(reply.status, failureBody?.error ?? `Request failed with status ${reply.status}.`);
  }
  return (await reply.json()) as WhoAmIPayload;
}
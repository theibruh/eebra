// Starts the real Express app on a local pipe with every outside service replaced by a fake:
// the table by FakeDynamo, the user pool by FakeCognito, and token checking by a plain lookup.
// Nothing here touches AWS, so the tests are free and can be run any time.

process.env.EEBRA_TABLE_NAME = "eebra-test-table";
process.env.USER_POOL_ID = "ap-southeast-2_TESTPOOL";
process.env.USER_POOL_CLIENT_ID = "testclientid";
process.env.AWS_REGION = "ap-southeast-2";
// Xero is switched on for the tests, with made up keys and a pretend Xero, so the sweeps reach its routes too
process.env.XERO_CLIENT_ID = "TESTXEROID";
process.env.XERO_CLIENT_SECRET = "TESTXEROSECRET";
process.env.XERO_RETURN_URL = "http://localhost:5173/xero/return";
process.env.XERO_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");

// So is billing, with a pretend Stripe
process.env.STRIPE_SECRET_KEY = "sk_test_EEBRA";
process.env.STRIPE_MESSAGE_SECRET = "whsec_eebratest";
process.env.WEBSITE_ADDRESS = "http://localhost:5173";
process.env.TRIAL_NOTE_KEY = Buffer.alloc(32, 9).toString("base64");

import { localMomentIn } from "@eebra/core/kiosk";
import { randomUUID } from "node:crypto";
import { Agent, request, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { ulid } from "ulid";
import { FakeDynamo } from "./fakes/fake-dynamo.ts";
import { FakeCognito } from "./fakes/fake-cognito.ts";
import { FakeXero } from "./fakes/xero.ts";
import { FakeStripe } from "./fakes/stripe.ts";

export const dynamo = new FakeDynamo();
export const cognito = new FakeCognito();
export const xero = new FakeXero();
xero.install();
export const stripe = new FakeStripe();
stripe.install();

type SendFunction = (command: never) => Promise<unknown>;
(DynamoDBDocumentClient.prototype as unknown as { send: SendFunction }).send = ((command: never) =>
  dynamo.send(command)) as SendFunction;
(CognitoIdentityProviderClient.prototype as unknown as { send: SendFunction }).send = ((command: never) =>
  cognito.send(command)) as SendFunction;

// A token is "tok:" plus the person's Cognito sub. Anything else is an invalid token.
const verifierPrototype = Object.getPrototypeOf(
  CognitoJwtVerifier.create({ userPoolId: process.env.USER_POOL_ID, tokenUse: "access", clientId: process.env.USER_POOL_CLIENT_ID }),
) as { verify: (token: string) => Promise<{ sub: string }> };
verifierPrototype.verify = async (token: string) => {
  if (!token.startsWith("tok:") || token.length < 8) throw new Error("Invalid token");
  return { sub: token.slice(4) };
};

// What the app prints with console.error is collected, so a test can tell an expected failure from a surprise
const printedErrors: string[] = [];
const realConsoleError = console.error;
console.error = (...parts: unknown[]) => {
  printedErrors.push(parts.map((part) => (part instanceof Error ? `${part.name}: ${part.message}` : String(part))).join(" "));
};
export function takeErrors(): string[] {
  return printedErrors.splice(0, printedErrors.length);
}
export function showErrorsForDebugging(): void {
  console.error = realConsoleError;
}

const { eebraApp } = await import("../src/app.ts");

let server: Server | undefined;
// Kept open between requests, and only ever used for the server it was made with
let agent = new Agent({ keepAlive: true });
// A named pipe (a socket file off Windows) in place of a port: the same HTTP to the same app, without the few
// milliseconds a request that a virus scanner adds to every local port. The sweeps make thousands of requests.
const socketPath = process.platform === "win32" ? `\\\\.\\pipe\\eebra-test-${process.pid}-${randomUUID()}` : join(tmpdir(), `eebra-${randomUUID().slice(0, 12)}.sock`);

export async function startServer(): Promise<void> {
  agent = new Agent({ keepAlive: true });
  server = eebraApp.listen(socketPath);
  await new Promise<void>((resolve) => server!.once("listening", resolve));
}

export async function stopServer(): Promise<void> {
  agent.destroy();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  server?.closeAllConnections();
}

export function resetWorld(): void {
  dynamo.reset();
  cognito.reset();
  xero.reset();
  stripe.reset();
  takeErrors();
}

export interface Reply {
  status: number;
  // Parsed JSON, or null when the body was empty or not JSON
  body: any;
  text: string;
  headers: Headers;
}

interface CallOptions {
  token?: string | null;
  body?: unknown;
  // Sent as is, for malformed or oversized bodies
  rawBody?: string;
  headers?: Record<string, string>;
}

// One request over the pipe. The address is tidied the way a browser would before it is sent.
function send(method: string, path: string, headers: Record<string, string>, body: string | undefined): Promise<{ status: number; text: string; headers: Headers }> {
  const address = new URL(path, "http://127.0.0.1");
  const length = body !== undefined ? { "content-length": String(Buffer.byteLength(body)) } : method === "GET" || method === "DELETE" ? {} : { "content-length": "0" };
  return new Promise((resolve, reject) => {
    const outgoing = request({ agent, socketPath, method, path: address.pathname + address.search, headers: { host: "127.0.0.1", ...headers, ...length } }, (incoming: IncomingMessage) => {
      const pieces: Buffer[] = [];
      incoming.on("data", (piece: Buffer) => pieces.push(piece));
      incoming.on("error", reject);
      incoming.on("end", () => {
        const received = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) for (const one of [value ?? []].flat()) received.append(name, one);
        resolve({ status: incoming.statusCode!, text: Buffer.concat(pieces).toString("utf8"), headers: received });
      });
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

export async function call(method: string, path: string, options: CallOptions = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers["content-type"] ??= "application/json";
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers["content-type"] = "application/json";
  }
  const response = await send(method, path, headers, body);
  const { text } = response;
  let parsed: unknown = null;
  try {
    parsed = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed, text, headers: response.headers };
}

// ---------------------------------------------------------------- seeding

export interface Login {
  userId: string;
  sub: string;
  email: string;
  token: string;
}

export interface Org {
  orgId: string;
  owner: Login;
}

function stamp(): string {
  return new Date().toISOString();
}

export function seedOrg(label = "a"): Org {
  const orgId = ulid();
  const sub = randomUUID();
  const email = `owner-${label}-${orgId.slice(-6).toLowerCase()}@example.com`;
  dynamo.put({
    PK: `ORG#${orgId}`,
    SK: "META",
    orgId,
    name: `${email}'s Organisation`,
    plan: "free",
    ownerEmail: email,
    staffAccountCount: 0,
    createdAt: stamp(),
    // Its card is saved and its trial has begun, so nothing asks for one (billing.test.ts starts without)
    billingStartedAt: stamp(),
  });
  dynamo.put({
    PK: `ORG#${orgId}`,
    SK: `USER#${sub}`,
    GSI1PK: `SUB#${sub}`,
    GSI1SK: "USER",
    orgId,
    userId: sub,
    cognitoSub: sub,
    email,
    name: null,
    role: "owner",
    storeIds: [],
    createdAt: stamp(),
  });
  cognito.add(email, "CONFIRMED", sub);
  return { orgId, owner: { userId: sub, sub, email, token: `tok:${sub}` } };
}

export function seedManager(org: Org, storeIds: string[], label = "m"): Login {
  const sub = randomUUID();
  const email = `${label}-${sub.slice(0, 6)}@example.com`;
  dynamo.put({
    PK: `ORG#${org.orgId}`,
    SK: `USER#${sub}`,
    GSI1PK: `SUB#${sub}`,
    GSI1SK: "USER",
    orgId: org.orgId,
    userId: sub,
    cognitoSub: sub,
    email,
    name: null,
    role: "manager",
    storeIds,
    createdAt: stamp(),
  });
  cognito.add(email, "CONFIRMED", sub);
  return { userId: sub, sub, email, token: `tok:${sub}` };
}

export function seedStore(org: Org, fields: Record<string, unknown> = {}): string {
  const storeId = ulid();
  const now = stamp();
  dynamo.put({
    PK: `ORG#${org.orgId}`,
    SK: `STORE#${storeId}`,
    orgId: org.orgId,
    storeId,
    name: "Test store",
    address: null,
    weekStartDay: 1,
    awardCode: null,
    jurisdiction: null,
    holidayRegion: null,
    spanException: null,
    inBrokenHill: false,
    hospitalityBusiness: null,
    createdAt: now,
    updatedAt: now,
    ...fields,
  });
  return storeId;
}

export function seedTemplate(org: Org, storeId: string, fields: Record<string, unknown> = {}): string {
  const templateId = ulid();
  const now = stamp();
  dynamo.put({
    PK: `STORE#${storeId}`,
    SK: `TEMPLATE#${templateId}`,
    orgId: org.orgId,
    storeId,
    templateId,
    name: "Morning",
    startTime: "09:00",
    endTime: "17:00",
    unpaidBreakMinutes: 30,
    createdAt: now,
    updatedAt: now,
    ...fields,
  });
  return templateId;
}

export function seedStaff(org: Org, storeId: string, fields: Record<string, unknown> = {}): string {
  const staffId = ulid();
  const now = stamp();
  dynamo.put({
    PK: `STORE#${storeId}`,
    SK: `STAFF#${staffId}`,
    orgId: org.orgId,
    storeId,
    staffId,
    fullName: "Sam Test",
    dateOfBirth: "1995-03-27",
    positionTitle: null,
    maxWeeklyHours: null,
    employmentType: "casual",
    classificationLevel: null,
    classification: null,
    startDate: null,
    contactEmail: null,
    contactPhone: null,
    createdAt: now,
    updatedAt: now,
    ...fields,
  });
  return staffId;
}

// A staff login linked to a Staff list entry, as the invite route would leave it
export function seedStaffLogin(org: Org, link: { storeId: string; staffId: string }, label = "s", signedIn = true): Login {
  const sub = randomUUID();
  const email = `${label}-${sub.slice(0, 6)}@example.com`;
  dynamo.put({
    PK: `ORG#${org.orgId}`,
    SK: `USER#${sub}`,
    GSI1PK: `SUB#${sub}`,
    GSI1SK: "USER",
    orgId: org.orgId,
    userId: sub,
    cognitoSub: sub,
    email,
    name: null,
    role: "staff",
    storeIds: [],
    staffLinks: [link],
    ...(signedIn ? { firstSignedInAt: stamp() } : {}),
    createdAt: stamp(),
  });
  const staffItem = dynamo.get(`STORE#${link.storeId}`, `STAFF#${link.staffId}`)!;
  dynamo.put({ ...staffItem, userId: sub });
  cognito.add(email, signedIn ? "CONFIRMED" : "FORCE_CHANGE_PASSWORD", sub);
  return { userId: sub, sub, email, token: `tok:${sub}` };
}

export function today(): string {
  return localMomentIn("Australia/Sydney", Date.now()).date;
}

// The Monday of the week that holds the given date, as YYYY-MM-DD
export function mondayOf(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  const offset = (parsed.getUTCDay() + 6) % 7;
  parsed.setUTCDate(parsed.getUTCDate() - offset);
  return parsed.toISOString().slice(0, 10);
}

export function addDaysTo(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

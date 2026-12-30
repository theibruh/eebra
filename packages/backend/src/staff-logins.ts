import { createHash } from "node:crypto";
import { describeError } from "./safe-log";
import { INVITES_PER_ADDRESS_PER_DAY, INVITES_PER_DAY, SUPPORT_EMAIL } from "@eebra/core/constants";
import { ConditionalCheckFailedException, DynamoDBClient, TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
  LimitExceededException,
  TooManyRequestsException,
  UserNotFoundException,
} from "@aws-sdk/client-cognito-identity-provider";
import { saveTogether, type TransactItem } from "./activity-log";
import type { StaffLink, StaffRecord, UserRecord } from "@eebra/core/types";
import {
  planAccessRemoval,
  staffAccessStatus,
  type LoginSummary,
  type StaffAccessStatus,
} from "@eebra/core/staff-access";
import { wasRefused } from "./table-busy";

// Shared by the staff routes (invite, list, remove, delete) and the managers route (remove a
// manager who also had shift links). Logins are USER# items in the org partition.

const loginDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const loginTableName = process.env.EEBRA_TABLE_NAME!;
const cognito = new CognitoIdentityProviderClient({});
const userPoolId = process.env.USER_POOL_ID!;

// BatchGetItem takes at most 100 keys a call
const BATCH_GET_CEILING = 100;

export interface StaffAccessView {
  status: StaffAccessStatus;
  // The email they sign in with, which may differ from the contact email if that was edited later
  email: string | null;
}

export const NO_ACCESS: StaffAccessView = { status: "none", email: null };

export function toLoginSummary(record: UserRecord): LoginSummary {
  return {
    userId: record.userId,
    orgId: record.orgId,
    email: record.email,
    role: record.role,
    staffLinks: record.staffLinks ?? [],
    firstSignedInAt: record.firstSignedInAt ?? null,
  };
}

export function accessViewOf(login: UserRecord | undefined): StaffAccessView {
  if (!login) return NO_ACCESS;
  return { status: staffAccessStatus(toLoginSummary(login)), email: login.email };
}

export async function readLogin(orgId: string, userId: string): Promise<UserRecord | undefined> {
  const found = await loginDocClient.send(
    new GetCommand({
      TableName: loginTableName,
      Key: { PK: `ORG#${orgId}`, SK: `USER#${userId}` },
      ConsistentRead: true,
    }),
  );
  return found.Item as UserRecord | undefined;
}

// The logins linked to a page of Staff list entries, keyed by userId, read in batches of 100
export async function readLinkedLogins(orgId: string, records: StaffRecord[]): Promise<Map<string, UserRecord>> {
  const userIds = [...new Set(records.map((record) => record.userId).filter((id): id is string => typeof id === "string"))];
  const logins = new Map<string, UserRecord>();
  for (let start = 0; start < userIds.length; start += BATCH_GET_CEILING) {
    let pending: Record<string, unknown>[] | undefined = userIds
      .slice(start, start + BATCH_GET_CEILING)
      .map((userId) => ({ PK: `ORG#${orgId}`, SK: `USER#${userId}` }));
    // DynamoDB may hand back some keys unread when busy, so ask again for those
    while (pending && pending.length > 0) {
      const batch = await loginDocClient.send(
        new BatchGetCommand({ RequestItems: { [loginTableName]: { Keys: pending } } }),
      );
      for (const item of (batch.Responses?.[loginTableName] ?? []) as UserRecord[]) {
        logins.set(item.userId, item);
      }
      pending = batch.UnprocessedKeys?.[loginTableName]?.Keys as Record<string, unknown>[] | undefined;
    }
  }
  return logins;
}

// What the sign in service knows about an email: null when unused, "noRecord" when it exists
// there with no Eebra login record or an unconfirmed email (an unfinished sign up), otherwise the login record
export async function findLoginByEmail(email: string): Promise<UserRecord | "noRecord" | null> {
  let cognitoSub: string | undefined;
  try {
    const found = await cognito.send(new AdminGetUserCommand({ UserPoolId: userPoolId, Username: email }));
    // Someone signed in could change their own email to one they don't own. Until it is confirmed it proves nothing, so
    // nobody is given a store or a Staff list entry through it.
    if (found.UserAttributes?.find((attribute) => attribute.Name === "email_verified")?.Value === "true") {
      cognitoSub = found.UserAttributes.find((attribute) => attribute.Name === "sub")?.Value;
    }
  } catch (err) {
    if (err instanceof UserNotFoundException) return null;
    throw err;
  }
  if (!cognitoSub) return "noRecord";

  const found = await loginDocClient.send(
    new QueryCommand({
      TableName: loginTableName,
      IndexName: "gsi1",
      KeyConditionExpression: "GSI1PK = :sub AND GSI1SK = :userSort",
      ExpressionAttributeValues: { ":sub": `SUB#${cognitoSub}`, ":userSort": "USER" },
    }),
  );
  const login = found.Items?.[0] as UserRecord | undefined;
  // The email they joined with, not one the account was given since
  return login && login.email.toLowerCase() === email.toLowerCase() ? login : "noRecord";
}

// Cognito makes the login and emails a temporary password. Returns the new login's sub.
// Throws InviteLimitError, with nothing sent, when the business has used up its invites for the day.
export async function createCognitoLogin(orgId: string, email: string): Promise<string> {
  await claimInviteEmail(orgId, email);
  const created = await cognito.send(
    new AdminCreateUserCommand({
      UserPoolId: userPoolId,
      Username: email,
      UserAttributes: [
        { Name: "email", Value: email },
        { Name: "email_verified", Value: "true" },
      ],
      DesiredDeliveryMediums: ["EMAIL"],
    }),
  );
  const cognitoSub = created.User?.Attributes?.find((attribute) => attribute.Name === "sub")?.Value;
  if (!cognitoSub) throw new Error("Cognito created the user without a sub");
  return cognitoSub;
}

// The default Cognito sender allows about 50 emails a day until SES is set up
const INVITE_EMAIL_LIMIT_MESSAGE = `Eebra has sent as many invite emails as it can for now. Try again in a day, or contact Eebra support at ${SUPPORT_EMAIL}`;

// Invites go to any address a manager types, so INVITES_PER_DAY and INVITES_PER_ADDRESS_PER_DAY limit them, even when a
// person is removed and invited again each time.
const INVITE_CLAIM_ATTEMPTS = 8;

// Its message is for the person sending the invite
export class InviteLimitError extends Error {}
const ADDRESS_LIMIT_MESSAGE = "That email has been sent as many invites as it can get in a day. Ask them to check their junk mail, or try again in a day";
// Many invites at the same moment, so this one was never counted or sent
export class InviteBusyError extends Error {}
export const INVITE_BUSY_MESSAGE = "A lot of invites are going out at once. Nothing was sent to this one. Try it again";

// Eebra's own daily limit, or Cognito's
export function isInviteLimit(err: unknown): boolean {
  return err instanceof InviteLimitError || err instanceof LimitExceededException || err instanceof TooManyRequestsException;
}

export function inviteLimitMessage(err: unknown): string {
  return err instanceof InviteLimitError ? err.message : INVITE_EMAIL_LIMIT_MESSAGE;
}

interface InviteCount {
  day: string;
  total: number;
  // How many went to each address, under a hash so no email is kept here
  addresses: Record<string, number>;
  version: number;
}

// Counts one invite email before it is sent. One item per business, started again each day (UTC), so it never grows
// past a day's invites. A send that then fails still counts: that only ever makes the limit stricter.
async function claimInviteEmail(orgId: string, email: string): Promise<void> {
  const key = { PK: `ORG#${orgId}`, SK: "INVITECOUNT" };
  const address = createHash("sha256").update(email).digest("hex").slice(0, 32);
  for (let attempt = 1; ; attempt += 1) {
    const day = new Date().toISOString().slice(0, 10);
    const lookup = await loginDocClient.send(new GetCommand({ TableName: loginTableName, Key: key, ConsistentRead: true }));
    const saved = lookup.Item as InviteCount | undefined;
    const today: Pick<InviteCount, "total" | "addresses"> = saved?.day === day ? saved : { total: 0, addresses: {} };
    const toAddress = today.addresses[address] ?? 0;
    if (today.total >= INVITES_PER_DAY) throw new InviteLimitError(INVITE_EMAIL_LIMIT_MESSAGE);
    if (toAddress >= INVITES_PER_ADDRESS_PER_DAY) throw new InviteLimitError(ADDRESS_LIMIT_MESSAGE);
    const next: InviteCount = { day, total: today.total + 1, addresses: { ...today.addresses, [address]: toAddress + 1 }, version: (saved?.version ?? 0) + 1 };
    try {
      await loginDocClient.send(
        new PutCommand({
          TableName: loginTableName,
          Item: { ...key, ...next },
          ...(saved
            ? { ConditionExpression: "#version = :seen", ExpressionAttributeNames: { "#version": "version" }, ExpressionAttributeValues: { ":seen": saved.version } }
            : { ConditionExpression: "attribute_not_exists(PK)" }),
        }),
      );
      return;
    } catch (err) {
      // Another invite was counted at the same moment
      if (!(err instanceof ConditionalCheckFailedException)) throw err;
      if (attempt >= INVITE_CLAIM_ATTEMPTS) throw new InviteBusyError("Too many invites at once");
      await new Promise((resolve) => setTimeout(resolve, 10 * attempt + Math.random() * 20));
    }
  }
}

// Each email cancels the password in the one before and uses up the daily allowance, so one person gets at most one
// every few minutes, however often the button is pressed
export const INVITE_WAIT_MINUTES = 5;
export const INVITE_JUST_SENT_MESSAGE = `An invite went to them in the last ${INVITE_WAIT_MINUTES} minutes. Ask them to check their junk mail, or wait a few minutes and send it again`;

// A fresh temporary password, emailed again. Only works before they choose their own password. False when one was sent
// moments ago, and nothing is sent.
export async function resendInvite(login: Pick<UserRecord, "orgId" | "userId" | "email">): Promise<boolean> {
  const now = Date.now();
  const cutoff = new Date(now - INVITE_WAIT_MINUTES * 60_000).toISOString();
  const key = { PK: `ORG#${login.orgId}`, SK: `USER#${login.userId}` };
  const stamp = new Date(now).toISOString();
  try {
    await loginDocClient.send(
      new UpdateCommand({
        TableName: loginTableName,
        Key: key,
        UpdateExpression: "SET inviteSentAt = :now",
        // The first invite went out when the login was made
        ConditionExpression: "attribute_exists(PK) AND createdAt < :cutoff AND (attribute_not_exists(inviteSentAt) OR inviteSentAt < :cutoff)",
        ExpressionAttributeValues: { ":now": stamp, ":cutoff": cutoff },
      }),
    );
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException) return false;
    throw err;
  }
  try {
    await claimInviteEmail(login.orgId, login.email);
    await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: userPoolId,
        Username: login.email,
        MessageAction: "RESEND",
        DesiredDeliveryMediums: ["EMAIL"],
      }),
    );
  } catch (err) {
    // Nothing was sent, so nobody has to wait. If this fails too, they wait a few minutes.
    await loginDocClient
      .send(
        new UpdateCommand({
          TableName: loginTableName,
          Key: key,
          UpdateExpression: "REMOVE inviteSentAt",
          ConditionExpression: "inviteSentAt = :mine",
          ExpressionAttributeValues: { ":mine": stamp },
        }),
      )
      .catch(() => undefined);
    throw err;
  }
  return true;
}

// With expectedSub, only that very login is deleted. A half finished removal can be picked up days later, and by
// then the same email may have been invited again as a new login, which must be left alone.
export async function deleteCognitoLogin(email: string, expectedSub?: string): Promise<void> {
  // Their own id second, for someone who changed their email with Amazon directly, so the one we saved no longer finds them
  for (const name of expectedSub === undefined ? [email] : [email, expectedSub]) {
    try {
      if (expectedSub !== undefined) {
        const found = await cognito.send(new AdminGetUserCommand({ UserPoolId: userPoolId, Username: name }));
        if (found.UserAttributes?.find((attribute) => attribute.Name === "sub")?.Value !== expectedSub) continue;
      }
      await cognito.send(new AdminDeleteUserCommand({ UserPoolId: userPoolId, Username: name }));
      return;
    } catch (err) {
      if (!(err instanceof UserNotFoundException)) throw err;
    }
  }
}

// Which write in a transaction was refused, by its place in the list
export function refusedAt(caught: unknown, position: number): boolean {
  if (!(caught instanceof TransactionCanceledException)) return false;
  return caught.CancellationReasons?.[position]?.Code === "ConditionalCheckFailed";
}

export function isTransactionRefusal(caught: unknown): boolean {
  return wasRefused(caught);
}

// The update that sets or clears a Staff list entry's login, only if it still points where we read it.
// An invite can also save the invite email as the contact email in the same write, since one
// transaction may touch an item only once. That part is locked on the entry's updatedAt.
export function staffLinkUpdate(
  link: StaffLink,
  expectedUserId: string | null,
  nextUserId: string | null,
  contactEmail?: { email: string; savedStamp: string },
) {
  const conditions = ["attribute_exists(PK)", expectedUserId === null ? "attribute_not_exists(userId)" : "userId = :expectedUser"];
  const values: Record<string, unknown> = {};
  if (expectedUserId !== null) values[":expectedUser"] = expectedUserId;

  const setParts: string[] = [];
  if (nextUserId !== null) {
    setParts.push("userId = :nextUser");
    values[":nextUser"] = nextUserId;
  }
  if (contactEmail) {
    setParts.push("contactEmail = :contactEmail", "updatedAt = :now");
    conditions.push("updatedAt = :savedStamp");
    values[":contactEmail"] = contactEmail.email;
    values[":now"] = new Date().toISOString();
    values[":savedStamp"] = contactEmail.savedStamp;
  }
  const expression = [
    setParts.length > 0 ? `SET ${setParts.join(", ")}` : "",
    nextUserId === null ? "REMOVE userId" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    TableName: loginTableName,
    Key: { PK: `STORE#${link.storeId}`, SK: `STAFF#${link.staffId}` },
    UpdateExpression: expression,
    ConditionExpression: conditions.join(" AND "),
    ExpressionAttributeValues: values,
  };
}

// Longer than any request can run, so an older mark was left by a removal that died half way
const LOGIN_DELETION_HOLD_MS = 60_000;

// For writes that give an existing login something new (a store, the manager role): refused while it is being deleted
export const LOGIN_NOT_DELETING = "(attribute_not_exists(loginDeletingAt) OR loginDeletingAt < :holdOver)";
export function loginHoldOver(): string {
  return new Date(Date.now() - LOGIN_DELETION_HOLD_MS).toISOString();
}

export type RemovalOutcome = "removed" | "changedMeanwhile";

// Takes one Staff list entry's access away. When it was a staff login's last link, the login goes
// too: Cognito first, then the table, so a retry after any failure still finishes the job.
// Owner and manager logins are only ever unlinked, never deleted here (planAccessRemoval).
// historyItem: the activity record, saved in the same write as the change. Left out when a whole store is being
// deleted for good, which has its own record.
// entryGone: the Staff list entry itself no longer exists, so only the login's side is changed.
export async function removeStaffAccess(orgId: string, link: StaffLink, userId: string, { historyItem, entryGone = false }: { historyItem?: TransactItem; entryGone?: boolean } = {}): Promise<RemovalOutcome> {
  const history = historyItem ? [historyItem] : [];
  const login = await readLogin(orgId, userId);
  if (!login) {
    if (entryGone) return "removed";
    // The login is already gone, so only the entry's pointer is left to clear
    try {
      await saveTogether([{ Update: staffLinkUpdate(link, userId, null) }, ...history]);
    } catch (caught) {
      if (!isTransactionRefusal(caught)) throw caught;
    }
    return "removed";
  }

  const summary = toLoginSummary(login);
  const plan = planAccessRemoval(summary, link);
  const loginKey = { PK: `ORG#${orgId}`, SK: `USER#${userId}` };
  const entryUpdate = entryGone ? [] : [{ Update: staffLinkUpdate(link, userId, null) }];

  try {
    if (plan.kind === "deleteLogin") {
      // Marked first, and only if it is still a staff login with the links just read. The Cognito delete can't be
      // undone, so a login that gained a store or became a manager a moment ago must never get that far.
      try {
        await loginDocClient.send(
          new UpdateCommand({
            TableName: loginTableName,
            Key: loginKey,
            UpdateExpression: "SET loginDeletingAt = :now",
            ConditionExpression: `#role = :staff AND ${login.staffLinks ? "staffLinks = :seen" : "attribute_not_exists(staffLinks)"}`,
            ExpressionAttributeNames: { "#role": "role" },
            ExpressionAttributeValues: {
              ":now": new Date().toISOString(),
              ":staff": "staff",
              ...(login.staffLinks ? { ":seen": login.staffLinks } : {}),
            },
          }),
        );
      } catch (caught) {
        if (caught instanceof ConditionalCheckFailedException) return "changedMeanwhile";
        throw caught;
      }
      await deleteCognitoLogin(login.email, login.cognitoSub);
      await saveTogether([
        {
          Delete: {
            TableName: loginTableName,
            Key: loginKey,
            ConditionExpression: "#role = :staff",
            ExpressionAttributeNames: { "#role": "role" },
            ExpressionAttributeValues: { ":staff": "staff" },
          },
        },
        ...entryUpdate,
        {
          Update: {
            TableName: loginTableName,
            Key: { PK: `ORG#${orgId}`, SK: "META" },
            UpdateExpression: "ADD staffAccountCount :minusOne",
            ConditionExpression: "attribute_exists(PK)",
            ExpressionAttributeValues: { ":minusOne": -1 },
          },
        },
        ...history,
      ]);
      return "removed";
    }

    await saveTogether([
      {
        Update: {
          TableName: loginTableName,
          Key: loginKey,
          UpdateExpression: "SET staffLinks = :remaining",
          // Locked on the number of links read, so a link added meanwhile is never lost
          ConditionExpression:
            summary.staffLinks.length === 0
              ? "attribute_not_exists(staffLinks) OR size(staffLinks) = :zero"
              : "size(staffLinks) = :readCount",
          ExpressionAttributeValues: {
            ":remaining": plan.remainingLinks,
            ...(summary.staffLinks.length === 0 ? { ":zero": 0 } : { ":readCount": summary.staffLinks.length }),
          },
        },
      },
      ...entryUpdate,
      ...history,
    ]);
    return "removed";
  } catch (caught) {
    if (isTransactionRefusal(caught)) return "changedMeanwhile";
    throw caught;
  }
}

// When a manager or owner login is deleted, clear the pointer on each Staff list entry it was linked to.
// Failures are only logged: a pointer to a missing login reads as no access.
export async function clearLinksOfDeletedLogin(login: UserRecord): Promise<void> {
  for (const link of login.staffLinks ?? []) {
    await loginDocClient
      .send(
        new UpdateCommand({
          TableName: loginTableName,
          Key: { PK: `STORE#${link.storeId}`, SK: `STAFF#${link.staffId}` },
          UpdateExpression: "REMOVE userId",
          ConditionExpression: "userId = :userId",
          ExpressionAttributeValues: { ":userId": login.userId },
        }),
      )
      .catch((err: unknown) => {
        console.error("Could not clear a staff link after removing a login:", describeError(err));
      });
  }
}

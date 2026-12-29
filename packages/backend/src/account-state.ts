import { CLOSED_ACCOUNTS_KEY } from "@eebra/core/account-closing";
import { activityOf, type ActivityEvent } from "@eebra/core/activity";
import type { AuthenticatedContext } from "@eebra/core/types";
import { activityPut, saveTogether } from "./activity-log";
import { listStoresEvenRemoved } from "./live-stores";
import { describeError } from "./safe-log";
import { refusedAt } from "./staff-logins";
import { switchOffKiosks } from "./switch-off-kiosks";
import { dropConnection } from "./xero/xero-connection";

// Closing a business's account and opening it again, whoever asked: the owner in Settings, or billing when a trial or plan
// runs out. Closing deletes nothing (closed-accounts.ts does that 90 days later).

const stateTableName = process.env.EEBRA_TABLE_NAME!;
const metaKeyOf = (orgId: string) => ({ PK: `ORG#${orgId}`, SK: "META" });

// Eebra itself, for what the nightly timer does. The history shows "Eebra" where a person's email would be.
export function eebraItself(orgId: string, accountClosedAt: string | null, email = "Eebra"): AuthenticatedContext {
  return {
    orgId,
    userId: "eebra",
    cognitoSub: "eebra",
    email,
    role: "owner",
    storeIds: [],
    staffLinks: [],
    adminAccess: false,
    firstSignedInAt: null,
    seenTips: [],
    showTips: false,
    homeStoreId: null,
    agreedTerms: null,
    seenNotice: null,
    orgCreatedAt: null,
    accountClosedAt,
  };
}

// The moment it closed, or null when it was already closed or changed at that same moment
export async function closeAccountNow(by: AuthenticatedContext, event: ActivityEvent = activityOf.accountClosed()): Promise<string | null> {
  const now = new Date().toISOString();
  try {
    await saveTogether([
      {
        Update: {
          TableName: stateTableName,
          Key: metaKeyOf(by.orgId),
          UpdateExpression: "SET closedAt = :now, closedByEmail = :email, GSI1PK = :closed, GSI1SK = :order",
          ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(closedAt)",
          ExpressionAttributeValues: { ":now": now, ":email": by.email, ":closed": CLOSED_ACCOUNTS_KEY, ":order": `${now}#${by.orgId}` },
        },
      },
      activityPut(by, null, event, now),
    ]);
    return now;
  } catch (caught) {
    if (!refusedAt(caught, 0)) throw caught;
    return null;
  }
}

// The account is already closed to everyone, so a tablet or Xero that can't be switched off now is only a leftover.
// Opening the account again switches the tablets off first, and the final delete ends Xero.
export async function switchOffEverything(by: AuthenticatedContext): Promise<void> {
  for (const store of await listStoresEvenRemoved(by.orgId)) {
    try {
      await switchOffKiosks(store, by);
      await dropConnection(store, false);
    } catch (caught) {
      console.error("A closed account's kiosk or Xero wasn't switched off:", describeError(caught));
    }
  }
}

// False when it was changed somewhere else at the same moment, or its delete has begun
export async function openAccountAgain(by: AuthenticatedContext, closedAt: string): Promise<boolean> {
  // Before it opens, so there is never a moment where a forgotten tablet works again
  for (const store of await listStoresEvenRemoved(by.orgId)) await switchOffKiosks(store, by);
  try {
    await saveTogether([
      {
        Update: {
          TableName: stateTableName,
          Key: metaKeyOf(by.orgId),
          UpdateExpression: "REMOVE closedAt, closedByEmail, GSI1PK, GSI1SK",
          ConditionExpression: "closedAt = :seen AND attribute_not_exists(purgingSince)",
          ExpressionAttributeValues: { ":seen": closedAt },
        },
      },
      activityPut(by, null, activityOf.accountReopened(), new Date().toISOString()),
    ]);
    return true;
  } catch (caught) {
    if (!refusedAt(caught, 0)) throw caught;
    return false;
  }
}

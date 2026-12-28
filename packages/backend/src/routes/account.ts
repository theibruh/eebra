import { Router } from "express";
import { CLOSED_ACCOUNTS_KEY, deletesAt, emailMatches } from "@eebra/core/account-closing";
import { activityOf } from "@eebra/core/activity";
import { activityPut, saveTogether } from "../activity-log";
import { listStoresEvenRemoved } from "../live-stores";
import { readBody } from "../route-helpers";
import { describeError } from "../safe-log";
import { refusedAt } from "../staff-logins";
import { dropConnection } from "../xero/xero-connection";
import { switchOffKiosks } from "./removed-stores";

const accountTableName = process.env.EEBRA_TABLE_NAME!;

// The owner closes the business's whole Eebra account, or opens it again within 90 days. Closing deletes nothing. The
// sign in check (auth-guard.ts) then stops everyone else and lets the owner only read; closed-accounts.ts deletes the
// business once the 90 days are up.
export const accountRouter = Router();

accountRouter.use((req, res, next) => {
  if (req.auth!.role !== "owner") {
    res.status(403).json({ error: "Only the owner can close the account" });
    return;
  }
  next();
});

// { confirmEmail, hasRecords: true }: their own sign in email typed out, and a tick that they know about the records
accountRouter.post("/close", async (req, res) => {
  const body = readBody(req, res, ["confirmEmail", "hasRecords"]);
  if (!body) return;
  const caller = req.auth!;
  if (body.hasRecords !== true) {
    res.status(400).json({ error: "Tick that you know how long you have to download your records" });
    return;
  }
  if (!emailMatches(body.confirmEmail, caller.email)) {
    res.status(400).json({ error: "That isn't the email you sign in with" });
    return;
  }
  let closedAt = caller.accountClosedAt;
  if (!closedAt) {
    const now = new Date().toISOString();
    try {
      await saveTogether([
        {
          Update: {
            TableName: accountTableName,
            Key: { PK: `ORG#${caller.orgId}`, SK: "META" },
            UpdateExpression: "SET closedAt = :now, closedByEmail = :email, GSI1PK = :closed, GSI1SK = :order",
            ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(closedAt)",
            ExpressionAttributeValues: { ":now": now, ":email": caller.email, ":closed": CLOSED_ACCOUNTS_KEY, ":order": `${now}#${caller.orgId}` },
          },
        },
        activityPut(caller, null, activityOf.accountClosed(), now),
      ]);
      closedAt = now;
    } catch (caught) {
      if (!refusedAt(caught, 0)) throw caught;
      res.status(409).json({ error: "The account was just changed somewhere else. Reload the page" });
      return;
    }
  }
  // The account is already closed to everyone, so a tablet or Xero that can't be switched off now is only a leftover.
  // Opening the account again switches the tablets off first, and the final delete ends Xero.
  for (const store of await listStoresEvenRemoved(caller.orgId)) {
    try {
      await switchOffKiosks(store, caller);
      await dropConnection(store, false);
    } catch (caught) {
      console.error("A closed account's kiosk or Xero wasn't switched off:", describeError(caught));
    }
  }
  res.json({ closedAt, deletesAt: deletesAt(closedAt) });
});

accountRouter.post("/reopen", async (req, res) => {
  if (!readBody(req, res, [])) return;
  const caller = req.auth!;
  if (caller.accountClosedAt) {
    // Before it opens, so there is never a moment where a forgotten tablet works again
    for (const store of await listStoresEvenRemoved(caller.orgId)) await switchOffKiosks(store, caller);
    try {
      await saveTogether([
        {
          Update: {
            TableName: accountTableName,
            Key: { PK: `ORG#${caller.orgId}`, SK: "META" },
            UpdateExpression: "REMOVE closedAt, closedByEmail, GSI1PK, GSI1SK",
            ConditionExpression: "closedAt = :seen AND attribute_not_exists(purgingSince)",
            ExpressionAttributeValues: { ":seen": caller.accountClosedAt },
          },
        },
        activityPut(caller, null, activityOf.accountReopened(), new Date().toISOString()),
      ]);
    } catch (caught) {
      if (!refusedAt(caught, 0)) throw caught;
      res.status(409).json({ error: "The account was just changed somewhere else. Reload the page" });
      return;
    }
  }
  res.json({ closedAt: null, deletesAt: null });
});

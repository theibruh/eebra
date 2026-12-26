import { describeError } from "../safe-log";
import { Router } from "express";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { UnsupportedUserStateException, UsernameExistsException } from "@aws-sdk/client-cognito-identity-provider";
import type { StaffRecord } from "@eebra/core/types";
import { activityOf } from "@eebra/core/activity";
import { MANAGER_LINK_MESSAGE, OWN_ACCESS_MESSAGE } from "@eebra/core/manager-access";
import { activityPut, saveTogether } from "../activity-log";
import { readGatedStore } from "../middleware/store-gate";
import { normalizeInviteEmail, planStaffInvite } from "@eebra/core/staff-access";
import { STAFF_ACCOUNT_CEILING, SUPPORT_EMAIL } from "@eebra/core/constants";
import type { StaffLink, UserRecord } from "@eebra/core/types";
import {
  createCognitoLogin,
  isInviteLimit,
  deleteCognitoLogin,
  findLoginByEmail,
  isTransactionRefusal,
  readLogin,
  refusedAt,
  removeStaffAccess,
  INVITE_JUST_SENT_MESSAGE,
  resendInvite,
  INVITE_EMAIL_LIMIT_MESSAGE,
  INVITE_BUSY_MESSAGE,
  InviteBusyError,
  staffLinkUpdate,
  LOGIN_NOT_DELETING,
  loginHoldOver,
  toLoginSummary,
} from "../staff-logins";
import {
  staffDocClient,
  staffTableName,
  toStaffView,
  accessOfRecord,
  storeIdFrom,
  storeAwardFrom,
  cutsOwnLink,
  isManagersLink,
  readStaffIdParam,
  readStaffRecord,
} from "./staff-store";

// Giving a person on the Staff list their own sign in, and taking it away.

export const staffAccessRouter = Router({ mergeParams: true });

// The invite email becomes their contact email, so the Staff list shows where it went
function contactEmailChange(record: StaffRecord, email: string) {
  return record.contactEmail === email ? undefined : { email, savedStamp: record.updatedAt };
}

// Gives a person on the Staff list their own sign in. A new email makes a login and Cognito emails a
// temporary password; an email that is already a login in this business is linked, with no new email;
// before they sign in, inviting again sends the email again.
staffAccessRouter.post("/:staffId/access", async (req, res) => {
  const caller = req.auth!;
  const storeId = storeIdFrom(res);
  const staffId = readStaffIdParam(req);
  if (!staffId) {
    res.status(400).json({ error: "Invalid staff id" });
    return;
  }
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    res.status(400).json({ error: "Send a JSON object" });
    return;
  }
  const fields = body as Record<string, unknown>;
  if (Object.keys(fields).some((key) => key !== "email")) {
    res.status(400).json({ error: "Only an email can be sent" });
    return;
  }
  const email = normalizeInviteEmail(fields.email);
  if (!email) {
    res.status(400).json({ error: "Enter a valid email address" });
    return;
  }

  const record = await readStaffRecord(storeId, staffId);
  if (!record) {
    res.status(404).json({ error: "Staff member not found" });
    return;
  }
  const link: StaffLink = { storeId, staffId };
  const linkedLogin = record.userId ? await readLogin(caller.orgId, record.userId) : undefined;
  const emailLogin = await findLoginByEmail(email);
  const plan = planStaffInvite({
    orgId: caller.orgId,
    link,
    linkedLogin: linkedLogin ? toLoginSummary(linkedLogin) : null,
    emailLogin: emailLogin === null || emailLogin === "noRecord" ? emailLogin : toLoginSummary(emailLogin),
  });

  const respond = async (status: number, outcome: "invited" | "linked" | "resent") => {
    const fresh = (await readStaffRecord(storeId, staffId)) ?? record;
    res.status(status).json({ outcome, staff: toStaffView(fresh, storeAwardFrom(res), await accessOfRecord(caller.orgId, fresh)) });
  };

  switch (plan.kind) {
    case "alreadyActive":
      res.status(409).json({ error: `${record.fullName} can already sign in` });
      return;
    case "linkedToOtherLogin":
      res.status(409).json({
        error: `${record.fullName} already signs in as ${plan.linkedEmail}. Remove that access first to use a different email`,
      });
      return;
    case "loginTakenAtStore":
      res.status(409).json({ error: "That email already belongs to someone else on this store's Staff list" });
      return;
    case "otherBusiness":
      res.status(409).json({
        error: `That email already has an Eebra account with another business. Use a different email, or contact Eebra support at ${SUPPORT_EMAIL} if that's a problem`,
      });
      return;
    case "unfinishedAccount":
      res.status(409).json({
        error: `That email has an Eebra sign up that was never finished. Use a different email, or contact Eebra support at ${SUPPORT_EMAIL}`,
      });
      return;

    case "resend":
      try {
        if (!(await resendInvite(plan.login))) {
          res.status(409).json({ error: INVITE_JUST_SENT_MESSAGE });
          return;
        }
      } catch (err) {
        // They chose their own password but haven't opened Eebra since, so they already have access
        if (err instanceof UnsupportedUserStateException) {
          res.status(409).json({ error: `${record.fullName} has already set their password and can sign in` });
          return;
        }
        if (isInviteLimit(err)) {
          res.status(429).json({ error: INVITE_EMAIL_LIMIT_MESSAGE });
          return;
        }
        if (err instanceof InviteBusyError) {
          res.status(409).json({ error: INVITE_BUSY_MESSAGE });
          return;
        }
        throw err;
      }
      // An email went out and nothing in the table changed, so there is no write to join. The email can't be
      // taken back, so a failure to save the record is logged, not shown as a failed invite.
      await saveTogether([
        activityPut(caller, readGatedStore(res), activityOf.signInGiven({ staffId, name: record.fullName }, "resent"), new Date().toISOString()),
      ]).catch((err: unknown) => {
        console.error("Could not record a resent invite on the activity history:", describeError(err));
      });
      await respond(200, "resent");
      return;

    case "link": {
      const login = plan.login;
      try {
        await saveTogether([
          {
            Update: {
              TableName: staffTableName,
              Key: { PK: `ORG#${caller.orgId}`, SK: `USER#${login.userId}` },
              UpdateExpression: "SET staffLinks = :links",
              // Locked on the number of links read, so a link added meanwhile is never lost
              ConditionExpression:
                (login.staffLinks.length === 0
                  ? "attribute_exists(PK) AND (attribute_not_exists(staffLinks) OR size(staffLinks) = :zero)"
                  : "size(staffLinks) = :readCount") + ` AND ${LOGIN_NOT_DELETING}`,
              ExpressionAttributeValues: {
                ":links": [...login.staffLinks, link],
                ":holdOver": loginHoldOver(),
                ...(login.staffLinks.length === 0 ? { ":zero": 0 } : { ":readCount": login.staffLinks.length }),
              },
            },
          },
          { Update: staffLinkUpdate(link, record.userId ?? null, login.userId, contactEmailChange(record, email)) },
          activityPut(caller, readGatedStore(res), activityOf.signInGiven({ staffId, name: record.fullName }, "linked"), new Date().toISOString()),
        ]);
      } catch (caught) {
        if (isTransactionRefusal(caught)) {
          res.status(409).json({ error: "This person or their sign in was just changed somewhere else. Reload and try again" });
          return;
        }
        throw caught;
      }
      await respond(200, "linked");
      return;
    }

    case "create": {
      // A quick look first, so nobody is emailed when the business is already full. The transaction below is the real guard.
      const meta = await staffDocClient.send(
        new GetCommand({ TableName: staffTableName, Key: { PK: `ORG#${caller.orgId}`, SK: "META" } }),
      );
      const fullMessage = `An organisation can have up to ${STAFF_ACCOUNT_CEILING} staff sign ins. To add more, contact Eebra support at ${SUPPORT_EMAIL}`;
      if (((meta.Item?.staffAccountCount as number | undefined) ?? 0) >= STAFF_ACCOUNT_CEILING) {
        res.status(409).json({ error: fullMessage });
        return;
      }

      let cognitoSub: string;
      try {
        cognitoSub = await createCognitoLogin(caller.orgId, email);
      } catch (err) {
        // Someone took the email between the lookup and now
        if (err instanceof UsernameExistsException) {
          res.status(409).json({ error: "That email was just given an Eebra account. Try again" });
          return;
        }
        if (isInviteLimit(err)) {
          res.status(429).json({ error: INVITE_EMAIL_LIMIT_MESSAGE });
          return;
        }
        if (err instanceof InviteBusyError) {
          res.status(409).json({ error: INVITE_BUSY_MESSAGE });
          return;
        }
        throw err;
      }

      const stamp = new Date().toISOString();
      const login: UserRecord = {
        PK: `ORG#${caller.orgId}`,
        SK: `USER#${cognitoSub}`,
        GSI1PK: `SUB#${cognitoSub}`,
        GSI1SK: "USER",
        orgId: caller.orgId,
        userId: cognitoSub,
        cognitoSub,
        email,
        name: null,
        role: "staff",
        storeIds: [],
        staffLinks: [link],
        createdAt: stamp,
      };
      try {
        await saveTogether([
          { Put: { TableName: staffTableName, Item: login, ConditionExpression: "attribute_not_exists(PK)" } },
          { Update: staffLinkUpdate(link, record.userId ?? null, cognitoSub, contactEmailChange(record, email)) },
          {
            Update: {
              TableName: staffTableName,
              Key: { PK: `ORG#${caller.orgId}`, SK: "META" },
              UpdateExpression: "ADD staffAccountCount :one",
              ConditionExpression:
                "attribute_exists(PK) AND (attribute_not_exists(staffAccountCount) OR staffAccountCount < :ceiling)",
              ExpressionAttributeValues: { ":one": 1, ":ceiling": STAFF_ACCOUNT_CEILING },
            },
          },
          activityPut(caller, readGatedStore(res), activityOf.signInGiven({ staffId, name: record.fullName }, "invited"), stamp),
        ]);
      } catch (caught) {
        // Undo the Cognito login so the email can be invited again
        await deleteCognitoLogin(email, cognitoSub).catch((undoErr: unknown) => {
          console.error("Could not undo the Cognito user after a failed staff invite:", describeError(undoErr));
        });
        if (refusedAt(caught, 2)) {
          res.status(409).json({ error: fullMessage });
          return;
        }
        if (isTransactionRefusal(caught)) {
          res.status(409).json({ error: "This person was just changed somewhere else. Reload and try again" });
          return;
        }
        throw caught;
      }
      await respond(201, "invited");
      return;
    }
  }
});

// Takes away this person's sign in at this store. If it was their only store, their login is deleted.
// Always 204, even when they had no sign in, so a retry is harmless.
staffAccessRouter.delete("/:staffId/access", async (req, res) => {
  const storeId = storeIdFrom(res);
  const staffId = readStaffIdParam(req);
  if (!staffId) {
    res.status(400).json({ error: "Invalid staff id" });
    return;
  }
  if (cutsOwnLink(req.auth!, storeId, staffId)) {
    res.status(403).json({ error: OWN_ACCESS_MESSAGE, ownerDecides: true });
    return;
  }
  const record = await readStaffRecord(storeId, staffId);
  if (!record?.userId) {
    res.status(204).end();
    return;
  }
  if (await isManagersLink(req.auth!, record.userId)) {
    res.status(403).json({ error: MANAGER_LINK_MESSAGE, ownerDecides: true });
    return;
  }
  const removal = await removeStaffAccess(
    req.auth!.orgId,
    { storeId, staffId },
    record.userId,
    { historyItem: activityPut(req.auth!, readGatedStore(res), activityOf.signInRemoved({ staffId, name: record.fullName }), new Date().toISOString()) },
  );
  if (removal === "changedMeanwhile") {
    res.status(409).json({ error: "This person's sign in was just changed somewhere else. Reload and try again" });
    return;
  }
  res.status(204).end();
});

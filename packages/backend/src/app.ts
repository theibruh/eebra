import { describeError } from "./safe-log";
import express from "express";
import cors from "cors";
import { healthRouter } from "./routes/health";
import { meRouter } from "./routes/me";
import { accountRouter } from "./routes/account";
import { billingRouter } from "./routes/billing";
import { stripeMessagesRouter } from "./routes/stripe-messages";
import { storesRouter } from "./routes/stores";
import { removedStoresRouter } from "./routes/removed-stores";
import { staffRouter } from "./routes/staff";
import { shiftTemplatesRouter } from "./routes/shift-templates";
import { rostersRouter } from "./routes/rosters";
import { attentionRouter } from "./routes/attention";
import { managersRouter } from "./routes/managers";
import { activityRouter } from "./routes/activity";
import { myRequestsRouter, storeRequestsRouter } from "./routes/requests";
import { myAvailabilityRouter, storeAvailabilityRouter } from "./routes/availability";
import { myNoticesRouter } from "./routes/my-notices";
import { myPinsRouter } from "./routes/my-pins";
import { myRosterRouter } from "./routes/my-roster";
import { myShiftOffersRouter } from "./routes/my-shift-offers";
import { shiftOffersRouter } from "./routes/shift-offers";
import { kiosksRouter } from "./routes/kiosks";
import { kioskPinsRouter } from "./routes/kiosk-pins";
import { kioskRouter } from "./routes/kiosk";
import { clockTimesRouter, inboxRouter } from "./routes/inbox";
import { myTimesRouter, storeTimesRouter } from "./routes/times";
import { clockCorrectionsRouter } from "./routes/clock-corrections";
import { payrollMatchRouter } from "./routes/payroll-match";
import { xeroRouter } from "./routes/xero";
import { recordsRouter } from "./routes/records";
import { reportsRouter } from "./routes/reports";
import { isClashOnly } from "./activity-log";
import { isTableBusy } from "./table-busy";
import { authGuard } from "./middleware/auth-guard";
import "./augmentations";

export const eebraApp = express();

eebraApp.disable("x-powered-by");
eebraApp.use(cors());
// Replies hold rosters, pay and birthdays, so no browser or proxy may keep a copy, on a shared tablet above all
eebraApp.use((_req, res, next) => {
  res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  next();
});
// A store of 1,000 people has a longer list of payroll names than the usual 100 KB
eebraApp.use("/stores/:storeId/payroll-match", express.json({ limit: "300kb" }));
eebraApp.use("/stores/:storeId/xero/match", express.json({ limit: "300kb" }));
// Stripe signs the exact bytes it sent, so these are never parsed on the way in
eebraApp.use("/stripe/messages", express.raw({ type: () => true, limit: "300kb" }));
eebraApp.use(express.json());

eebraApp.use("/health", healthRouter);
eebraApp.use("/me", authGuard, meRouter);
// Closing the whole business's account and opening it again. The sign in check lets these through while it is closed.
eebraApp.use("/account", authGuard, accountRouter);
// The owner's trial, card and plan. Also open while the account is closed, since a plan opens it again.
eebraApp.use("/billing", authGuard, billingRouter);
eebraApp.use("/attention", authGuard, attentionRouter);
eebraApp.use("/managers", authGuard, managersRouter);
eebraApp.use("/activity", authGuard, activityRouter);
eebraApp.use("/inbox", authGuard, inboxRouter);
// Staff (and anyone linked to a Staff list entry) reach only their own requests here
eebraApp.use("/my/requests", authGuard, myRequestsRouter);
eebraApp.use("/my/availability", authGuard, myAvailabilityRouter);
eebraApp.use("/my/roster", authGuard, myRosterRouter);
eebraApp.use("/my/open-shifts", authGuard, myShiftOffersRouter);
eebraApp.use("/my/notices", authGuard, myNoticesRouter);
eebraApp.use("/my/times", authGuard, myTimesRouter);
eebraApp.use("/my/pins", authGuard, myPinsRouter);
// A kiosk tablet signs in with its own key (kioskGuard inside the router), never a person's token
eebraApp.use("/kiosk", kioskRouter);
// Stripe signs its messages with a secret only it and Eebra know
eebraApp.use("/stripe/messages", stripeMessagesRouter);

// The store scoped mounts must come before /stores, otherwise the owner only stores router would catch their paths first
eebraApp.use("/stores/:storeId/staff", authGuard, staffRouter);
eebraApp.use("/stores/:storeId/shift-templates", authGuard, shiftTemplatesRouter);
eebraApp.use("/stores/:storeId/rosters", authGuard, rostersRouter);
eebraApp.use("/stores/:storeId/open-shifts", authGuard, shiftOffersRouter);
eebraApp.use("/stores/:storeId/requests", authGuard, storeRequestsRouter);
eebraApp.use("/stores/:storeId/availability", authGuard, storeAvailabilityRouter);
eebraApp.use("/stores/:storeId/kiosks", authGuard, kiosksRouter);
eebraApp.use("/stores/:storeId/pins", authGuard, kioskPinsRouter);
// The week view has the store gate on its own route and hands anything else on to the decision route
eebraApp.use("/stores/:storeId/times", authGuard, storeTimesRouter, clockTimesRouter, clockCorrectionsRouter);
eebraApp.use("/stores/:storeId/reports", authGuard, reportsRouter);
// Owner only, with its own gate: it also works on a removed store
eebraApp.use("/stores/:storeId/records", authGuard, recordsRouter);
eebraApp.use("/stores/:storeId/payroll-match", authGuard, payrollMatchRouter);
eebraApp.use("/stores/:storeId/xero", authGuard, xeroRouter);
eebraApp.use("/stores", authGuard, removedStoresRouter, storesRouter);

// Anything that matched no route
eebraApp.use((_req: express.Request, res: express.Response) => {
  res.status(404).json({ error: "Not found" });
});

// Mistakes by the caller that Express and the body parser report (broken JSON, a body over the size limit,
// a badly encoded address) are the caller's 4xx. The wording is fixed, so nothing from the request is echoed back.
function clientErrorStatus(err: unknown): number | null {
  if (typeof err !== "object" || err === null) return null;
  const { status, statusCode } = err as { status?: unknown; statusCode?: unknown };
  const code = typeof status === "number" ? status : statusCode;
  return typeof code === "number" && code >= 400 && code < 500 ? code : null;
}

const CLIENT_ERROR_MESSAGES: Record<number, string> = {
  400: "The request could not be read. Check that it is valid JSON",
  413: "That request is too large",
  415: "Send the request as JSON",
};

eebraApp.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const clientStatus = clientErrorStatus(err);
  if (clientStatus !== null) {
    res.status(clientStatus).json({ error: CLIENT_ERROR_MESSAGES[clientStatus] ?? "The request could not be processed" });
    return;
  }
  // Two saves kept meeting on the same item. Nothing was saved, so trying again is the right answer.
  if (isClashOnly(err)) {
    res.status(409).json({ error: "Something else changed at the same moment. Try again" });
    return;
  }
  // The table is at its limit for this second (sst.config.ts). The website says to try again in a minute.
  if (isTableBusy(err)) {
    console.error("The table is at its limit:", describeError(err));
    res.status(503).json({ error: "Eebra is busy right now. Try again in a minute" });
    return;
  }
  console.error("Unhandled error:", describeError(err));
  res.status(500).json({ error: "Internal server error" });
});

import express from "express";
import cors from "cors";
import { healthRouter } from "./routes/health";
import { meRouter } from "./routes/me";
import { storesRouter } from "./routes/stores";
import { staffRouter } from "./routes/staff";
import { shiftTemplatesRouter } from "./routes/shift-templates";
import { rostersRouter } from "./routes/rosters";
import { attentionRouter } from "./routes/attention";
import { managersRouter } from "./routes/managers";
import { authGuard } from "./middleware/auth-guard";
import "./augmentations";

export const eebraApp = express();

eebraApp.use(cors());
eebraApp.use(express.json());

eebraApp.use("/health", healthRouter);
eebraApp.use("/me", authGuard, meRouter);
eebraApp.use("/attention", authGuard, attentionRouter);
eebraApp.use("/managers", authGuard, managersRouter);

// The store scoped mounts must come before /stores, otherwise the owner only stores router would catch their paths first
eebraApp.use("/stores/:storeId/staff", authGuard, staffRouter);
eebraApp.use("/stores/:storeId/shift-templates", authGuard, shiftTemplatesRouter);
eebraApp.use("/stores/:storeId/rosters", authGuard, rostersRouter);
eebraApp.use("/stores", authGuard, storesRouter);

eebraApp.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ error: "Internal server error" });
});
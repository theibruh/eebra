import express from "express";
import cors from "cors";
import { healthRouter } from "./routes/health";
import { meRouter } from "./routes/me";
import { storesRouter } from "./routes/stores";
import { staffRouter } from "./routes/staff";
import { authGuard } from "./middleware/auth-guard";
import "./augmentations";

export const eebraApp = express();

eebraApp.use(cors());
eebraApp.use(express.json());

eebraApp.use("/health", healthRouter);
eebraApp.use("/me", authGuard, meRouter);

// The staff mount must come before /stores, otherwise the owner only stores router would catch staff paths first
eebraApp.use("/stores/:storeId/staff", authGuard, staffRouter);
eebraApp.use("/stores", authGuard, storesRouter);

eebraApp.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ error: "Internal server error" });
});
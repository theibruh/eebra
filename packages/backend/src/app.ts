import express from "express";
import cors from "cors";
import { healthRouter } from "./routes/health";
import { meRouter } from "./routes/me";
import { storesRouter } from "./routes/stores";
import { authGuard } from "./middleware/auth-guard";
import "./augmentations";

export const eebraApp = express();

eebraApp.use(cors());
eebraApp.use(express.json());

eebraApp.use("/health", healthRouter);
eebraApp.use("/me", authGuard, meRouter);
eebraApp.use("/stores", authGuard, storesRouter);

eebraApp.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ error: "Internal server error" });
});
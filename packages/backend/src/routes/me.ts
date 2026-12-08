import { Router } from "express";

export const meRouter = Router();

meRouter.get("/", (req, res) => {
  const authContext = req.auth!;
  res.json({
    orgId: authContext.orgId,
    userId: authContext.userId,
    email: authContext.email,
    role: authContext.role,
    storeIds: authContext.storeIds,
  });
});
import type { Request, Response, NextFunction } from "express";
import { isRemovedStore } from "@eebra/core/store-removal";
import type { StoreRecord } from "@eebra/core/types";
import { REMOVED_STORE_MESSAGE, readStoreEvenRemoved } from "../live-stores";

const STORE_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

// Runs before store scoped routes: role check, manager store scope, then proof the store is in the caller's org
// and has not been removed. This is the one place a removed store is refused for all of them.
export async function requireStoreAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
  const caller = req.auth!;
  if (caller.role !== "owner" && caller.role !== "manager") {
    res.status(403).json({ error: "Only owners and managers can manage this" });
    return;
  }

  // Plain Request types a param as string or string[], so keep only a real string
  const rawStoreId = req.params.storeId;
  const storeId = typeof rawStoreId === "string" ? rawStoreId : undefined;
  if (!storeId || !STORE_ID_PATTERN.test(storeId)) {
    res.status(400).json({ error: "Invalid store id" });
    return;
  }

  if (caller.role === "manager" && !caller.storeIds.includes(storeId)) {
    res.status(403).json({ error: "You do not manage this store" });
    return;
  }

  const store = await readStoreEvenRemoved(caller.orgId, storeId);
  if (!store) {
    res.status(404).json({ error: "Store not found" });
    return;
  }
  if (isRemovedStore(store)) {
    res.status(410).json({ error: REMOVED_STORE_MESSAGE });
    return;
  }

  res.locals.storeId = storeId;
  res.locals.store = store;
  next();
}

// Only call this after requireStoreAccess has run on the route
export function readGatedStoreId(res: Response): string {
  return res.locals.storeId as string;
}

// The store item the gate already read, so routes need no second read. Only call after requireStoreAccess.
export function readGatedStore(res: Response): StoreRecord {
  return res.locals.store as StoreRecord;
}
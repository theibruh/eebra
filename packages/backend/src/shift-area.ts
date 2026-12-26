import type { Response } from "express";
import type { StoreRecord } from "@eebra/core/types";
import { readAreaId, type JobArea } from "@eebra/core/job-areas";

// Reads the area picked for a shift. Undefined: nothing was picked. Null: no area. False: a 400 was sent.
export function readShiftArea(raw: unknown, store: Pick<StoreRecord, "areas">, res: Response): JobArea | null | undefined | false {
  if (raw === undefined) return undefined;
  const reading = readAreaId(raw);
  if (!reading.ok) {
    res.status(400).json({ error: reading.message });
    return false;
  }
  if (reading.areaId === null) return null;
  const area = store.areas?.find((one) => one.areaId === reading.areaId);
  if (area) return area;
  res.status(400).json({ error: "That area is not in this store any more. Reload and try again" });
  return false;
}

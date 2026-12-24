import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { addDays } from "@eebra/core/roster-week";
import { rosteredSideOfWeek, type RosteredShift, type RosteredWeekInfo } from "@eebra/core/rostered-side";
import type { RosterRecord, RosterShiftRecord } from "@eebra/core/types";
import { queryAllPages } from "./query-pages";

// The engine looks 3 weeks back (roster cycles, rest, the 6th day) and 1 week ahead (the 6th day)
const WEEKS_BEFORE = 3;

export interface RosteredWeeks {
  // From 3 weeks before the first week to the week after the last: the published copy of each published or locked
  // week (with sick calls and cover, which only the draft holds), the draft of the others
  shifts: RosteredShift[];
  // Added since their week was published and not published yet: not rostered, only their wage ticks matter
  notPublished: RosteredShift[];
  // Which roster was used, for the weeks asked for
  weeks: RosteredWeekInfo[];
  // The weeks asked for whose roster is locked
  lockedWeeks: string[];
}

// The rostered side of one or more roster weeks, in one Query. For owners and managers only: it can hold draft shifts.
// It leaves out sick call notes, who recorded them and who published.
export async function readRosteredWeeks(
  docClient: DynamoDBDocumentClient,
  tableName: string,
  storeId: string,
  orgId: string,
  weekStarts: readonly string[],
): Promise<RosteredWeeks> {
  const first = weekStarts[0]!;
  const last = weekStarts[weekStarts.length - 1]!;
  const items = await queryAllPages<RosterRecord | RosterShiftRecord>(docClient, {
    TableName: tableName,
    KeyConditionExpression: "PK = :store AND SK BETWEEN :fromKey AND :toKey",
    // The week start day can't change once rosters exist, so every week key in the range is one of the store's weeks.
    // "~" sorts after "#", so the last week's shifts are in.
    ExpressionAttributeValues: {
      ":store": `STORE#${storeId}`,
      ":fromKey": `ROSTER#${addDays(first, -7 * WEEKS_BEFORE)}`,
      ":toKey": `ROSTER#${addDays(last, 7)}#~`,
    },
  });
  const byWeek = new Map<string, { header: RosterRecord | null; shifts: RosterShiftRecord[] }>();
  // Weeks asked for with nothing saved yet still get an answer
  for (const weekStart of weekStarts) byWeek.set(weekStart, { header: null, shifts: [] });
  for (const item of items) {
    if (item.orgId !== orgId) continue;
    // ROSTER#<weekStart> is the header, ROSTER#<weekStart>#SHIFT#... a shift
    const [, weekStart = "", rest] = item.SK.split("#");
    const week = byWeek.get(weekStart) ?? { header: null, shifts: [] };
    byWeek.set(weekStart, week);
    if (rest === undefined) week.header = item as RosterRecord;
    else if (rest === "SHIFT") week.shifts.push(item as RosterShiftRecord);
  }
  const sides = [...byWeek].map(([weekStart, week]) => rosteredSideOfWeek(weekStart, week.header, week.shifts));
  const asked = new Set(weekStarts);
  return {
    shifts: sides.flatMap((side) => side.shifts),
    notPublished: sides.flatMap((side) => side.notPublished),
    weeks: sides.map((side) => side.info).filter((info) => asked.has(info.weekStart)),
    lockedWeeks: weekStarts.filter((weekStart) => byWeek.get(weekStart)?.header?.status === "locked"),
  };
}

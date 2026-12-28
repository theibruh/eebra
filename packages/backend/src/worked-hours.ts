import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import type { AwardCode } from "@eebra/core/awards/award-types";
import { addedOnOf, type RosterCostPerson, type RosterCostStore } from "@eebra/core/roster-cost";
import { storeTimeZone } from "@eebra/core/kiosk";
import { addDays } from "@eebra/core/roster-week";
import { measureShift } from "@eebra/core/shift-math";
import { classificationForStore, staffWageExtrasOf } from "@eebra/core/staff-wage-settings";
import { normalizeStandingShifts } from "@eebra/core/standing-shifts";
import { storeWageSettingsOf } from "@eebra/core/store-wage-settings";
import type { ShiftTemplateRecord, StaffRecord, StoreRecord } from "@eebra/core/types";
import { costReportWeeks, payrollExport, weeksCovering, type PayrollExport, type ReportRange } from "@eebra/core/wage-report";
import { readClockEntries, type ClockEntry } from "./clock-records";
import { queryAllPages } from "./query-pages";
import { readRosteredWeeks } from "./rostered-weeks";

const hoursDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const hoursTableName = process.env.EEBRA_TABLE_NAME!;

// Clock records as the wage maths and the Reports page need them. Never the kiosk ids or punch list: the times in force
// (corrected ones once corrected) and what a manager has to decide. Who corrected what, and why, stays on the Clock times page.
export function payRecordsOf(entries: readonly ClockEntry[]) {
  return entries.map(({ record }) => ({
    date: record.date,
    staffId: record.staffId,
    timeId: record.timeId,
    // The name at clock in, for someone since removed from the Staff list
    fullName: record.fullName,
    inAt: record.inAt,
    breaks: record.breaks,
    outAt: record.outAt,
    status: record.status,
    rostered: record.rostered
      ? {
          date: record.rostered.date,
          startTime: record.rostered.startTime,
          endTime: record.rostered.endTime,
          unpaidBreakMinutes: record.rostered.unpaidBreakMinutes,
          startAt: record.rostered.startAt,
          endAt: record.rostered.endAt,
        }
      : null,
    needsDecision: record.needsDecision,
    notWorked: record.notWorked,
    added: record.added,
  }));
}

// What was decided only: no reasons, no who decided
export function payDecisionsOf(entries: readonly ClockEntry[]) {
  return entries.flatMap((entry) => entry.decisions).map((decision) => ({ timeId: decision.timeId, kind: decision.kind, choice: decision.choice, finishAt: decision.finishAt }));
}

// A store and a person as the wage maths need them
export function wageStoreOf(store: StoreRecord): RosterCostStore {
  return { ...storeWageSettingsOf(store), weekStartDay: store.weekStartDay ?? 1, openingHours: store.openingHours ?? null };
}

export function wagePersonOf(person: StaffRecord, awardCode: AwardCode | null): RosterCostPerson {
  return {
    staffId: person.staffId,
    dateOfBirth: person.dateOfBirth,
    employmentType: person.employmentType ?? null,
    classification: classificationForStore(person.classification, awardCode),
    startDate: person.startDate ?? null,
    standingShifts: normalizeStandingShifts(person.standingShifts),
    ...staffWageExtrasOf(person as unknown as Parameters<typeof staffWageExtrasOf>[0]),
  };
}

export interface WorkedHours {
  exported: PayrollExport;
  // Everyone on the Staff list
  staff: { staffId: string; fullName: string }[];
  // And the names at clock in of anyone since taken off it
  formerNames: Record<string, string>;
}

// The worked hours of some days, worked out here by the same code as the Reports page, so what is sent to a payroll
// product never depends on numbers a browser sent. Dollar amounts are part of the answer and never saved or sent on.
export async function readWorkedHours(store: StoreRecord, range: ReportRange): Promise<WorkedHours> {
  const { storeId, orgId } = store;
  const weekStartDay = store.weekStartDay ?? 1;
  const weekStarts = weeksCovering(range, weekStartDay);
  const listOf = <Item extends { orgId: string }>(prefix: string) =>
    queryAllPages<Item>(hoursDocClient, {
      TableName: hoursTableName,
      KeyConditionExpression: "PK = :store AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":store": `STORE#${storeId}`, ":prefix": prefix },
      ConsistentRead: true,
    }).then((items) => items.filter((item) => item.orgId === orgId));
  const [rostered, entries, staff, templates] = await Promise.all([
    readRosteredWeeks(hoursDocClient, hoursTableName, storeId, orgId, weekStarts),
    // A record's shift can start the day before its date or end the day after, so one day either side
    readClockEntries({ storeId, orgId, from: addDays(weekStarts[0]!, -1), to: addDays(weekStarts[weekStarts.length - 1]!, 7), consistent: true }),
    listOf<StaffRecord>("STAFF#"),
    listOf<ShiftTemplateRecord>("TEMPLATE#"),
  ]);
  const weeks = costReportWeeks({
    store: wageStoreOf(store),
    people: staff.map((person) => wagePersonOf(person, store.awardCode ?? null)),
    shifts: rostered.shifts,
    rosterTicks: [...rostered.shifts, ...rostered.notPublished],
    rosterWeeks: rostered.weeks,
    templatePaidMinutes: new Map(templates.map((one) => [one.templateId, measureShift(one.startTime, one.endTime, one.unpaidBreakMinutes).paidMinutes])),
    zone: storeTimeZone(store),
    records: payRecordsOf(entries),
    decisions: payDecisionsOf(entries),
    nowMillis: Date.now(),
    addedOn: addedOnOf(staff, storeTimeZone(store)),
    weekStarts,
  });
  const here = new Set(staff.map((person) => person.staffId));
  return {
    exported: payrollExport(weeks, range),
    staff: staff.map(({ staffId, fullName }) => ({ staffId, fullName })),
    formerNames: Object.fromEntries(entries.filter(({ record }) => !here.has(record.staffId)).map(({ record }) => [record.staffId, record.fullName])),
  };
}

export async function readStaffNames(store: Pick<StoreRecord, "storeId" | "orgId">): Promise<Map<string, string>> {
  const staff = await queryAllPages<StaffRecord>(hoursDocClient, {
    TableName: hoursTableName,
    KeyConditionExpression: "PK = :store AND begins_with(SK, :prefix)",
    ExpressionAttributeValues: { ":store": `STORE#${store.storeId}`, ":prefix": "STAFF#" },
  });
  return new Map(staff.filter((person) => person.orgId === store.orgId).map((person) => [person.staffId, person.fullName]));
}

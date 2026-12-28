import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRequestRecord,
  noticeDaysFor,
  planDecision,
  planNotice,
  planStaffCancel,
  readReason,
  readRequestDraft,
  requestCoversDate,
  requestsOverlap,
} from "./staff-requests.ts";
import { DEFAULT_STORE_POLICIES } from "./store-policies.ts";
import { isFarAhead, timeOffCellWords, timeOffConflicts, timeOffOn, withoutApprovedLeave, type TimeOffItem } from "./staff-requests.ts";

const TODAY = "2026-12-20";
const base = { kind: "annualLeave", startDate: "2027-01-10", endDate: "2027-01-14" };
const decider = { userId: "u1", email: "boss@example.com", at: "2026-12-20T01:00:00.000Z" };

test("each kind uses its own notice rule, and sick leave has none", () => {
  const policies = { leaveNoticeDays: 28, unavailableNoticeDays: 3, availabilityNoticeDays: 10 };
  assert.equal(noticeDaysFor("annualLeave", policies), 28);
  assert.equal(noticeDaysFor("other", policies), 28);
  assert.equal(noticeDaysFor("unavailable", policies), 3);
  assert.equal(noticeDaysFor("personalLeave", policies), 0);
});

test("reads a good request and trims the note", () => {
  const reading = readRequestDraft({ ...base, note: "  Wedding  " }, TODAY);
  assert.deepEqual(reading, { ok: true, draft: { kind: "annualLeave", startDate: "2027-01-10", endDate: "2027-01-14", note: "Wedding" } });
  const blank = readRequestDraft({ ...base, note: "   " }, TODAY);
  assert.equal(blank.ok && blank.draft.note, null);
  assert.equal(readRequestDraft({ ...base }, TODAY).ok, true);
});

test("refuses bad kinds, dates, order, span and notes", () => {
  const bad: Record<string, unknown>[] = [
    { ...base, kind: "holiday" },
    { ...base, kind: 5 },
    { ...base, startDate: "2027-02-30" },
    { ...base, startDate: "10/01/2027" },
    { ...base, endDate: undefined },
    { ...base, endDate: "2027-01-09" },
    { ...base, startDate: "2027-01-01", endDate: "2028-01-03" },
    { ...base, startDate: "2026-12-19", endDate: "2026-12-20" },
    { ...base, note: 5 },
    { ...base, note: "x".repeat(201) },
  ];
  for (const body of bad) assert.equal(readRequestDraft(body, TODAY).ok, false, JSON.stringify(body));
});

test("allows exactly 366 days but not 367", () => {
  assert.equal(readRequestDraft({ ...base, startDate: "2027-01-01", endDate: "2028-01-01" }, TODAY).ok, true);
  assert.equal(readRequestDraft({ ...base, startDate: "2027-01-01", endDate: "2028-01-02" }, TODAY).ok, false);
});

test("sick leave may start up to 14 days back, other kinds may not start in the past", () => {
  const back14 = { kind: "personalLeave", startDate: "2026-12-06", endDate: "2026-12-06" };
  assert.equal(readRequestDraft(back14, TODAY).ok, true);
  assert.equal(readRequestDraft({ ...back14, startDate: "2026-12-05", endDate: "2026-12-05" }, TODAY).ok, false);
  assert.equal(readRequestDraft({ kind: "unavailable", startDate: TODAY, endDate: TODAY }, TODAY).ok, true);
  assert.equal(readRequestDraft({ kind: "unavailable", startDate: "2026-12-19", endDate: TODAY }, TODAY).ok, false);
});

test("short notice is worked out against the store's rule", () => {
  const enough = planNotice({ kind: "annualLeave", startDate: "2027-01-03", endDate: "2027-01-03", note: null }, TODAY, DEFAULT_STORE_POLICIES);
  assert.deepEqual(enough, { daysGiven: 14, daysRequired: 14, shortNotice: false });
  const short = planNotice({ kind: "annualLeave", startDate: "2027-01-02", endDate: "2027-01-02", note: null }, TODAY, DEFAULT_STORE_POLICIES);
  assert.deepEqual(short, { daysGiven: 13, daysRequired: 14, shortNotice: true });
  const sameDay = planNotice({ kind: "unavailable", startDate: TODAY, endDate: TODAY, note: null }, TODAY, DEFAULT_STORE_POLICIES);
  assert.equal(sameDay.shortNotice, true);
  const noRule = planNotice({ kind: "unavailable", startDate: TODAY, endDate: TODAY, note: null }, TODAY, { ...DEFAULT_STORE_POLICIES, unavailableNoticeDays: 0 });
  assert.equal(noRule.shortNotice, false);
});

test("sick leave is never short notice, even after the day", () => {
  const plan = planNotice({ kind: "personalLeave", startDate: "2026-12-18", endDate: "2026-12-18", note: null }, TODAY, DEFAULT_STORE_POLICIES);
  assert.equal(plan.shortNotice, false);
  assert.equal(plan.daysRequired, 0);
});

test("overlap and covering are inclusive of both ends", () => {
  const week = { startDate: "2027-01-04", endDate: "2027-01-10" };
  assert.equal(requestsOverlap(week, { startDate: "2027-01-10", endDate: "2027-01-12" }), true);
  assert.equal(requestsOverlap(week, { startDate: "2027-01-11", endDate: "2027-01-12" }), false);
  assert.equal(requestsOverlap(week, { startDate: "2026-12-30", endDate: "2027-01-04" }), true);
  assert.equal(requestCoversDate(week, "2027-01-04"), true);
  assert.equal(requestCoversDate(week, "2027-01-10"), true);
  assert.equal(requestCoversDate(week, "2027-01-11"), false);
});

test("reasons are optional text with a ceiling", () => {
  assert.deepEqual(readReason(undefined), { ok: true, reason: null });
  assert.deepEqual(readReason("  "), { ok: true, reason: null });
  assert.deepEqual(readReason(" cover found "), { ok: true, reason: "cover found" });
  assert.equal(readReason(5).ok, false);
  assert.equal(readReason("x".repeat(201)).ok, false);
});

test("approving a request with enough notice needs no reason", () => {
  const plan = planDecision({ status: "pending", shortNotice: false, daysGiven: 20, daysRequired: 14 }, "approve", null, decider);
  assert.deepEqual(plan, { ok: true, status: "approved", override: null, decisionNote: null });
});

test("approving a short notice request needs a reason and keeps the override record", () => {
  const request = { status: "pending", shortNotice: true, daysGiven: 3, daysRequired: 14 } as const;
  const refused = planDecision(request, "approve", null, decider);
  assert.equal(refused.ok, false);
  assert.equal(!refused.ok && refused.code, "reasonNeeded");
  const approved = planDecision(request, "approve", "Family emergency", decider);
  assert.deepEqual(approved, {
    ok: true,
    status: "approved",
    decisionNote: "Family emergency",
    override: { reason: "Family emergency", byUserId: "u1", byEmail: "boss@example.com", at: decider.at, daysRequired: 14, daysGiven: 3 },
  });
});

test("rejecting a short notice request needs no reason and leaves no override", () => {
  const plan = planDecision({ status: "pending", shortNotice: true, daysGiven: 1, daysRequired: 14 }, "reject", null, decider);
  assert.deepEqual(plan, { ok: true, status: "rejected", override: null, decisionNote: null });
});

test("a decided request can't be approved or rejected again, but an active one can be cancelled", () => {
  for (const status of ["approved", "rejected", "cancelled"] as const) {
    const again = planDecision({ status, shortNotice: false, daysGiven: 20, daysRequired: 14 }, "approve", null, decider);
    assert.equal(!again.ok && again.code, "notPending", status);
  }
  const cancelApproved = planDecision({ status: "approved", shortNotice: false, daysGiven: 20, daysRequired: 14 }, "cancel", "Changed plans", decider);
  assert.deepEqual(cancelApproved, { ok: true, status: "cancelled", override: null, decisionNote: "Changed plans" });
  const cancelClosed = planDecision({ status: "rejected", shortNotice: false, daysGiven: 20, daysRequired: 14 }, "cancel", null, decider);
  assert.equal(!cancelClosed.ok && cancelClosed.code, "cannotCancel");
});

test("staff can cancel a pending request, or approved leave that hasn't started", () => {
  assert.equal(planStaffCancel({ status: "pending", startDate: "2026-12-01" }, TODAY).ok, true);
  assert.equal(planStaffCancel({ status: "approved", startDate: "2026-12-21" }, TODAY).ok, true);
  assert.equal(planStaffCancel({ status: "approved", startDate: TODAY }, TODAY).ok, false);
  assert.equal(planStaffCancel({ status: "approved", startDate: "2026-12-10" }, TODAY).ok, false);
  assert.equal(planStaffCancel({ status: "rejected", startDate: "2027-01-01" }, TODAY).ok, false);
  assert.equal(planStaffCancel({ status: "cancelled", startDate: "2027-01-01" }, TODAY).ok, false);
});

test("a new record is pending, keyed by start date and person, and carries the notice it had", () => {
  const record = buildRequestRecord({
    orgId: "O",
    storeId: "S",
    staffId: "P",
    requestId: "R",
    draft: { kind: "unavailable", startDate: "2027-01-05", endDate: "2027-01-06", note: null },
    notice: { daysGiven: 16, daysRequired: 14, shortNotice: false },
    at: "2026-12-20T00:00:00.000Z",
    byUserId: "u",
    byEmail: "e@example.com",
    byManager: false,
  });
  assert.equal(record.PK, "STORE#S");
  assert.equal(record.SK, "REQUEST#2027-01-05#R");
  assert.equal(record.GSI1PK, "REQ#S#P");
  assert.equal(record.GSI1SK, "2027-01-05#R");
  assert.equal(record.status, "pending");
  assert.equal(record.daysGiven, 16);
});

const leave = (fields: Partial<TimeOffItem> = {}): TimeOffItem => ({
  requestId: "R1",
  staffId: "P1",
  kind: "annualLeave",
  startDate: "2027-01-05",
  endDate: "2027-01-07",
  status: "approved",
  shortNotice: false,
  ...fields,
});

test("time off covers a person's days inclusively, and approved wins over waiting", () => {
  const items = [leave({ requestId: "W", status: "pending", kind: "unavailable" }), leave({ requestId: "A" })];
  assert.equal(timeOffOn(items, "P1", "2027-01-05")?.requestId, "A");
  assert.equal(timeOffOn(items, "P1", "2027-01-07")?.requestId, "A");
  assert.equal(timeOffOn(items, "P1", "2027-01-08"), null);
  assert.equal(timeOffOn(items, "P2", "2027-01-06"), null);
  assert.equal(timeOffOn([leave({ status: "pending" })], "P1", "2027-01-06")?.status, "pending");
  assert.equal(timeOffOn([leave({ status: "rejected" }), leave({ status: "cancelled" })], "P1", "2027-01-06"), null);
});

test("grid words say what it is and whether it is still waiting", () => {
  assert.equal(timeOffCellWords(leave()), "Annual leave");
  assert.equal(timeOffCellWords(leave({ kind: "unavailable" })), "Can't work");
  assert.equal(timeOffCellWords(leave({ kind: "personalLeave" })), "Sick leave");
  assert.equal(timeOffCellWords(leave({ kind: "other" })), "On leave");
  assert.equal(timeOffCellWords(leave({ status: "pending" })), "Asked: Annual leave");
});

test("a shift on approved time off must be fixed, one on waiting time off is only checked", () => {
  const shifts = [
    { staffId: "P1", date: "2027-01-04" },
    { staffId: "P1", date: "2027-01-05" },
    { staffId: "P2", date: "2027-01-05" },
  ];
  const approved = timeOffConflicts(shifts, [leave()]);
  assert.equal(approved.length, 1);
  assert.equal(approved[0]?.severity, "mustFix");
  assert.equal(approved[0]?.date, "2027-01-05");
  assert.equal(approved[0]?.kind, "timeOff");
  assert.match(approved[0]?.text ?? "", /approved request for annual leave/);
  const waiting = timeOffConflicts(shifts, [leave({ status: "pending", kind: "unavailable" })]);
  assert.equal(waiting[0]?.severity, "check");
  assert.match(waiting[0]?.text ?? "", /not answered yet/);
  assert.deepEqual(timeOffConflicts(shifts, []), []);
});

test("only approved time off takes a shift out of cover, and only that person's own days", () => {
  const shifts = ["2027-01-04", "2027-01-05"].flatMap((date) => ["P1", "P2"].map((staffId) => ({ staffId, date })));
  assert.deepEqual(withoutApprovedLeave(shifts, [leave()]).map((shift) => `${shift.staffId} ${shift.date}`), ["P1 2027-01-04", "P2 2027-01-04", "P2 2027-01-05"]);
  assert.equal(withoutApprovedLeave(shifts, [leave({ status: "pending" })]).length, 4);
  assert.equal(withoutApprovedLeave(shifts, []).length, 4);
});

test("a missing day is asked for in plain words, and a far off year can be questioned", () => {
  const reading = readRequestDraft({ ...base, startDate: "" }, TODAY);
  assert.deepEqual(reading, { ok: false, message: "Pick the first day" });
  assert.equal(isFarAhead("2030-01-10", TODAY), true);
  assert.equal(isFarAhead("2027-12-20", TODAY), false);
});

import type { Certificate } from "./certificates.ts";
import type { JobArea } from "./job-areas.ts";
import type { PlannedBreak } from "./shift-breaks.ts";
import type { SavedStorePolicies } from "./store-policies.ts";
import type { WageTarget } from "./wage-target.ts";
import type { SavedKioskSettings } from "./clock-times.ts";
import type { EebraAccessTier } from "./constants.ts";
import type { SeenWording } from "./legal-versions.ts";
import type { AwardCode } from "./awards/award-types.ts";
import type { Jurisdiction } from "./awards/public-holidays.ts";
import type { HolidayRegionId, HospitalityBusiness, StoreSpanException } from "./store-wage-settings.ts";
import type { StaffClassification, StaffWageExtras } from "./staff-wage-settings.ts";
import type { PublishHistoryEntry } from "./roster-lifecycle.ts";
import type { RosterCostPerson } from "./roster-cost.ts";
import type { ShiftAbsence } from "./shift-absence.ts";

export interface OrgRecord {
  PK: string;
  SK: "META";
  orgId: string;
  name: string;
  plan: "free" | "pro";
  createdAt: string;
  // The owner's email, so managers' "ask the owner" lines need one read. Missing on orgs made
  // before it was saved; /me fills it in the first time it runs.
  ownerEmail?: string;
  // How many staff logins the org has, checked against STAFF_ACCOUNT_CEILING. Missing reads as 0.
  staffAccountCount?: number;
  // Set while the account is closed, with the index keys the daily delete finds it by (account-closing.ts)
  closedAt?: string;
  closedByEmail?: string;
  // Set once a card was saved and the trial began, or a plan did. Nothing can be changed before that (billing.ts)
  billingStartedAt?: string;
  // The 90 days are over and the delete has begun, so there is no way back
  purgingSince?: string;
}

// One of a person's Staff list entries that their login is linked to. A person who works at two
// stores has two entries, so one login can carry several links (at most one per store).
export interface StaffLink {
  storeId: string;
  staffId: string;
}

export interface UserRecord {
  PK: string;
  SK: string;
  GSI1PK: string;
  GSI1SK: "USER";
  orgId: string;
  userId: string;
  cognitoSub: string;
  email: string;
  name: string | null;
  role: EebraAccessTier;
  // The stores an owner or manager runs. Empty for staff, whose stores come from staffLinks.
  storeIds: string[];
  // The Staff list entries this login belongs to. Any role can have them (a manager who also
  // works shifts). Missing on older records, which means none.
  staffLinks?: StaffLink[];
  // Set just before this staff login is deleted, so nobody links or promotes it in the same moment
  loginDeletingAt?: string;
  // Set by /me the first time this login gets through, which is after the person chose their
  // own password. Missing means an invited person has not signed in yet.
  firstSignedInAt?: string;
  // When their invite was last sent again. Missing means only the first one went out
  inviteSentAt?: string;
  // Managers only, given and taken away by the owner: they may decide their own time off, availability and clock
  // times and unlock a week, at their own stores. Missing means no.
  adminAccess?: boolean;
  adminAccessSince?: string | null;
  // Managers only: when their stores or admin access last changed
  updatedAt?: string;
  // First time tips this person dismissed (ids from TIP_IDS in first-time-help). Missing means none.
  seenTips?: string[];
  // Settings page choices, changed only by this person. Missing means tips on and no store picked.
  showTips?: boolean;
  homeStoreId?: string | null;
  // How far they have read their own bell. Missing means never opened.
  noticesSeenAt?: string;
  // The terms this owner last agreed to, and the privacy notice anyone else last saw. Missing means never.
  agreedTerms?: SeenWording;
  seenNotice?: SeenWording;
  createdAt: string;
}

export interface AuthenticatedContext {
  orgId: string;
  userId: string;
  cognitoSub: string;
  email: string;
  role: EebraAccessTier;
  storeIds: string[];
  staffLinks: StaffLink[];
  // A manager the owner gave admin access. Always false for owners, who can already do everything, and for staff.
  adminAccess: boolean;
  // Null until /me records their first visit
  firstSignedInAt: string | null;
  // Known tip ids only, read from the login record
  seenTips: string[];
  showTips: boolean;
  homeStoreId: string | null;
  // The wording they last agreed to (owners) or were shown (everyone else). Null for never.
  agreedTerms: string | null;
  seenNotice: string | null;
  // When the business signed up, which starts its free trial. Null on a business with no record of it.
  orgCreatedAt: string | null;
  // Set while the business's account is closed. Only its owner gets this far then, and only to read.
  accountClosedAt: string | null;
}

// Stored as PK ORG#<orgId>, SK STORE#<storeId>
export interface StoreRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  name: string;
  address: string | null;
  // First day of the roster week, 1 is Monday up to 7 is Sunday.
  // Missing on stores created before this setting existed, which read as Monday.
  weekStartDay?: number;
  // Missing means not set yet, so the cover check is skipped
  openingHours?: OpeningHours;
  // Wage settings, checked together by mergeStoreWageSettings. Missing on
  // stores made before wages existed, which read as not set (no costs shown).
  awardCode?: AwardCode | null;
  jurisdiction?: Jurisdiction | null;
  // Which part of the state, for holidays that apply in only part of it
  holidayRegion?: HolidayRegionId | null;
  // Retail only, widens the span of ordinary hours
  spanException?: StoreSpanException | null;
  // NSW only, pays the Broken Hill allowance to everyone at the store
  inBrokenHill?: boolean;
  // Hospitality only: catering company, motel or other, for the laundry amounts
  hospitalityBusiness?: HospitalityBusiness | null;
  // Notice days for leave, days off and availability changes. Missing keys read as 14.
  policies?: SavedStorePolicies;
  // Kiosk clock in window and overstay minutes. Missing keys read as 10.
  kioskSettings?: SavedKioskSettings;
  // The parts of the store people work in (job-areas.ts). Missing or empty means the store doesn't use them.
  areas?: JobArea[];
  // Weekly wage budget or expected sales. Missing means not set.
  wageTarget?: WageTarget;
  // Set while the store is removed: hidden everywhere, nothing deleted, taken off again by a restore
  removedAt?: string;
  removedByUserId?: string;
  removedByEmail?: string;
  // Set once deleting it for good has started. From then it can't be restored, only finished.
  deletingSince?: string;
  deletingByUserId?: string;
  deletingByEmail?: string;
  createdAt: string;
  updatedAt: string;
}

// One trading day. Close is later than open on the same day, and "24:00" means midnight.
export interface DayOpeningHours {
  open: string;
  close: string;
  // Fewest people who should be on at any time while open, 1 to 20
  minStaff: number;
}

// 1 is Monday up to 7 is Sunday
export const WEEKDAY_KEYS = ["1", "2", "3", "4", "5", "6", "7"] as const;
export type WeekdayKey = (typeof WEEKDAY_KEYS)[number];

// Every weekday is present, and null means closed that day
export type OpeningHours = Record<WeekdayKey, DayOpeningHours | null>;

// A shift template id for each weekday, or null for no standing shift that day
export type StandingShifts = Record<WeekdayKey, string | null>;

// Decides casual loading and how penalty rates apply once wages exist
export const EMPLOYMENT_TYPES = ["casual", "partTime", "fullTime"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

// Stored as PK STORE#<storeId>, SK STAFF#<staffId>. The wage extras (shiftworker,
// apprentice, allowances, roster cycle and so on) are missing on older records,
// which read as off or not set through staffWageExtrasOf.
export interface StaffRecord extends Partial<StaffWageExtras> {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  staffId: string;
  fullName: string;
  // Calendar date as YYYY-MM-DD, used by the wage engine to pick the age bracket
  dateOfBirth: string;
  positionTitle: string | null;
  maxWeeklyHours: number | null;
  // Missing on records made before employment types existed, which read as null (not set)
  employmentType?: EmploymentType | null;
  // A part timer's agreed hours are not stored: they are the paid hours of their standing shifts.
  // Older records may still hold a typed contractedWeeklyHours, which nothing reads and any edit removes.
  // Their usual week, a shift template per weekday. Missing on older records, which means none.
  standingShifts?: StandingShifts | null;
  // The store's areas they can work in. Missing or empty means anywhere.
  areaIds?: string[];
  // What they hold and when it runs out. Missing means none.
  certificates?: Certificate[];
  // Old free text, kept until the Staff form moves to the pick list. The wage engine never reads it.
  classificationLevel: string | null;
  // Their level under the award it was picked from. Missing on older records, which means not set.
  classification?: StaffClassification | null;
  // First day with this employer, YYYY-MM-DD. Splits junior rates at 18 to 20. Missing means not set.
  startDate?: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  // The login linked to this entry (a Cognito sub), so the person can sign in. Missing means none.
  userId?: string | null;
  createdAt: string;
  updatedAt: string;
}

// What stays of someone deleted from the Staff list, because Fair Work wants employers to keep it for 7 years: who they
// were, their age, level and how they were employed. Never their phone, email, PIN or certificates. In words, as they
// read on the day, so a later award change never alters them. Only the owner's Records download shows it.
// Stored as PK STORE#<storeId>, SK FORMER#<staffId>
export interface FormerStaffRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  staffId: string;
  fullName: string;
  dateOfBirth: string;
  positionTitle: string | null;
  employmentType: EmploymentType | null;
  startDate: string | null;
  level: string | null;
  payDetails: string;
  // In words with their times, since the shifts themselves may be deleted later. Null for none.
  usualShifts?: string | null;
  // What the wage estimate needs, so their past weeks can still be estimated in the store's records
  payInputs?: RosterCostPerson;
  createdAt: string;
  removedAt: string;
  removedByEmail: string;
}

// Stored as PK STORE#<storeId>, SK TEMPLATE#<templateId>
export interface ShiftTemplateRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  templateId: string;
  name: string;
  // 24 hour clock times as HH:MM. An end time earlier than the start means the shift runs past midnight.
  startTime: string;
  endTime: string;
  // Always the sum of the meal breaks
  unpaidBreakMinutes: number;
  // Missing on records saved before breaks had kinds and times
  breaks?: PlannedBreak[];
  // Where a roster shift made from it goes, null or missing for no area
  areaId?: string | null;
  createdAt: string;
  updatedAt: string;
}

// Draft: staff never see it. Published: staff see the published copy, edits wait for "Publish changes".
// Locked: nothing in the week can change until an owner unlocks it, which puts it back to published.
export type RosterStatus = "draft" | "published" | "locked";

// One shift as it was when the week was published, the copy staff see
export interface PublishedShift {
  date: string;
  staffId: string;
  templateName: string;
  startTime: string;
  endTime: string;
  // Always the sum of the meal breaks
  unpaidBreakMinutes: number;
  // Missing on records saved before breaks had kinds and times
  breaks?: PlannedBreak[] | null;
  // A short note from the manager that the person sees. Missing when there is none.
  staffNote?: string | null;
  // Where in the store they work, null or missing for a shift with no area
  area?: JobArea | null;
}

// Saved on the week header each time it is published
export interface PublishedCopy {
  at: string;
  byUserId: string;
  byEmail: string;
  shifts: PublishedShift[];
}

// Stored as PK STORE#<storeId>, SK ROSTER#<weekStart>
export interface RosterRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  // YYYY-MM-DD, always falls on the store's weekStartDay
  weekStart: string;
  status: RosterStatus;
  // Missing until the week is first published
  published?: PublishedCopy;
  // Set while locked, removed on unlock
  lockedAt?: string;
  lockedByEmail?: string;
  createdAt: string;
  // Moves on every shift added, changed or cleared, so a publish can tell the week changed since it was loaded
  updatedAt: string;
}

// Stored as PK STORE#<storeId>, SK PUBLISH#<weekStart>#<at>, one per publish, never changed afterwards.
// Kept outside the ROSTER# keys on purpose, so no roster read ever picks it up. Deleted only with the whole store.
export interface PublishHistoryRecord extends PublishHistoryEntry {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  weekStart: string;
}

// Stored as PK STORE#<storeId>, SK ROSTER#<weekStart>#SHIFT#<date>#<staffId>
// One shift per staff member per day. A shift belongs to the day it starts.
export interface RosterShiftRecord {
  PK: string;
  SK: string;
  orgId: string;
  storeId: string;
  weekStart: string;
  date: string;
  staffId: string;
  // Reference only. The fields below are a copy taken at assign time, so later template edits never change this shift.
  // Null for a shift made or changed by hand (one-off-shift.ts).
  templateId: string | null;
  templateName: string;
  startTime: string;
  endTime: string;
  // Always the sum of the meal breaks
  unpaidBreakMinutes: number;
  // Missing on records saved before breaks had kinds and times
  breaks?: PlannedBreak[];
  // A short note from the manager that the person sees. Missing when there is none.
  staffNote?: string;
  // Where in the store they work, missing for a shift with no area
  area?: JobArea;
  // Ticks used by the wage estimate, missing means false. A new assign writes a fresh record, so they clear.
  // Part time: the hours past this day's agreed shift were agreed in writing.
  extraHoursAgreed?: boolean;
  // School student: no school that day, so the 1.5 hour school day minimum does not apply
  noSchoolToday?: boolean;
  // Restaurant and Hospitality: the shift falls on the person's rostered day off, but they agreed to move it,
  // so it costs as a normal day. Older records may carry rosteredDayOff, which is no longer read.
  dayOffMoved?: boolean;
  // The person didn't work this shift (sick, caring, no show or other). Missing means they worked it.
  // Cleared by a new assign, which writes a fresh record.
  absence?: ShiftAbsence;
  // This shift covers for someone absent the same day (their staffId). Reference only, for the label.
  coversStaffId?: string;
  createdAt: string;
  updatedAt: string;
}
import {
  addDaysTo,
  mondayOf,
  seedManager,
  seedOrg,
  seedStaff,
  seedStaffLogin,
  seedStore,
  seedTemplate,
  today,
  type Login,
  type Org,
} from "./harness.ts";

// Two businesses. Org A has two stores, a manager who only has the first, and a staff login.
// Org B is a stranger who must never reach anything of A's.
export interface World {
  a: Org;
  b: Org;
  storeA1: string;
  storeA2: string;
  storeB1: string;
  managerA1: Login;
  managerA2: Login;
  staffLoginA: Login;
  staffA1: string;
  staffA1Other: string;
  staffB1: string;
  templateA1: string;
  templateA2: string;
  templateB1: string;
  weekStart: string;
  weekDate: string;
}

export function buildWorld(): World {
  const a = seedOrg("a");
  const b = seedOrg("b");
  const storeA1 = seedStore(a, { name: "A one" });
  const storeA2 = seedStore(a, { name: "A two" });
  const storeB1 = seedStore(b, { name: "B one" });
  const managerA1 = seedManager(a, [storeA1], "m1");
  const managerA2 = seedManager(a, [storeA2], "m2");
  const staffA1 = seedStaff(a, storeA1, { fullName: "Alex Alpha" });
  const staffA1Other = seedStaff(a, storeA1, { fullName: "Bo Beta" });
  const staffB1 = seedStaff(b, storeB1, { fullName: "Zed Zulu" });
  const staffLoginA = seedStaffLogin(a, { storeId: storeA1, staffId: staffA1 }, "staff");
  const templateA1 = seedTemplate(a, storeA1);
  const templateA2 = seedTemplate(a, storeA2);
  const templateB1 = seedTemplate(b, storeB1);
  // A week in the past, so locking is allowed, and a date inside it
  const weekStart = addDaysTo(mondayOf(today()), -21);
  return {
    a,
    b,
    storeA1,
    storeA2,
    storeB1,
    managerA1,
    managerA2,
    staffLoginA,
    staffA1,
    staffA1Other,
    staffB1,
    templateA1,
    templateA2,
    templateB1,
    weekStart,
    weekDate: addDaysTo(weekStart, 2),
  };
}

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEVICE_LOCKOUT,
  EMPTY_LOCKOUT,
  PERSON_LOCKOUT,
  afterWrongTry,
  buildKioskKey,
  isWeakPin,
  kioskDisplayName,
  localMomentIn,
  lockSecondsLeft,
  parseKioskKey,
  pinProblem,
  readKioskLabel,
  readLockout,
  storeTimeZone,
  tabletTimeWarning,
  triesLeft,
  utcFromLocal,
  zoneTimeWords,
} from "./kiosk.ts";

test("the kiosk clock is labelled with its city", () => {
  assert.equal(zoneTimeWords("Australia/Brisbane"), "Brisbane time");
  assert.equal(zoneTimeWords("Australia/Broken_Hill"), "Broken Hill time");
});

test("a tablet keeping a different time from the store is warned about before it becomes a kiosk", () => {
  const summer = Date.parse("2026-12-24T10:50:00.000Z");
  assert.equal(
    tabletTimeWarning({ jurisdiction: "QLD" }, 660, summer),
    "This store is set to Queensland, so the kiosk will show Brisbane time, 8:50pm. This tablet says 9:50pm. If the store is in another state, set it on the Stores page before anyone clocks in.",
  );
  assert.equal(tabletTimeWarning({ jurisdiction: "NSW" }, 660, summer), null);
  // Melbourne and Sydney keep the same time, so the wrong one of those two is not noticed here
  assert.equal(tabletTimeWarning({ jurisdiction: "VIC" }, 660, summer), null);
  // In winter Queensland and New South Wales agree
  assert.equal(tabletTimeWarning({ jurisdiction: "QLD" }, 600, Date.parse("2026-07-01T00:00:00.000Z")), null);
  assert.match(tabletTimeWarning({ jurisdiction: "NSW", inBrokenHill: true }, 660, summer)!, /set to Broken Hill, so the kiosk will show Broken Hill time, 9:20pm/);
  assert.match(tabletTimeWarning({ jurisdiction: "WA" }, 0, summer)!, /Perth time, 6:50pm\. This tablet says 10:50am/);
  // No state means no store time to compare with; the page says that on its own
  assert.equal(tabletTimeWarning({ jurisdiction: null }, 660, summer), null);
});

test("every state has a time zone, and Broken Hill keeps South Australian time", () => {
  assert.equal(storeTimeZone({ jurisdiction: "NSW" }), "Australia/Sydney");
  assert.equal(storeTimeZone({ jurisdiction: "ACT" }), "Australia/Sydney");
  assert.equal(storeTimeZone({ jurisdiction: "VIC" }), "Australia/Melbourne");
  assert.equal(storeTimeZone({ jurisdiction: "TAS" }), "Australia/Hobart");
  assert.equal(storeTimeZone({ jurisdiction: "QLD" }), "Australia/Brisbane");
  assert.equal(storeTimeZone({ jurisdiction: "SA" }), "Australia/Adelaide");
  assert.equal(storeTimeZone({ jurisdiction: "NT" }), "Australia/Darwin");
  assert.equal(storeTimeZone({ jurisdiction: "WA" }), "Australia/Perth");
  assert.equal(storeTimeZone({ jurisdiction: "NSW", inBrokenHill: true }), "Australia/Broken_Hill");
  // The Broken Hill tick means nothing outside NSW
  assert.equal(storeTimeZone({ jurisdiction: "VIC", inBrokenHill: true }), "Australia/Melbourne");
  assert.equal(storeTimeZone({ jurisdiction: null }), null);
  assert.equal(storeTimeZone({}), null);
});

test("store local time follows daylight saving in Sydney but not Brisbane", () => {
  // 1am UTC on 3 Jan 2027 is noon in Sydney (summer, +11) and 11am in Brisbane (+10 all year)
  const moment = Date.UTC(2027, 0, 3, 1, 0);
  assert.deepEqual(localMomentIn("Australia/Sydney", moment), { date: "2027-01-03", time: "12:00", offsetMinutes: 660 });
  assert.deepEqual(localMomentIn("Australia/Brisbane", moment), { date: "2027-01-03", time: "11:00", offsetMinutes: 600 });
  assert.equal(localMomentIn("Australia/Adelaide", moment).offsetMinutes, 630);
  assert.equal(localMomentIn("Australia/Broken_Hill", moment).offsetMinutes, 630);
  assert.equal(localMomentIn("Australia/Darwin", moment).offsetMinutes, 570);
  assert.equal(localMomentIn("Australia/Perth", moment).offsetMinutes, 480);
  // In winter Sydney is +10 and Adelaide +9:30
  const winter = Date.UTC(2027, 5, 15, 0, 0);
  assert.equal(localMomentIn("Australia/Sydney", winter).offsetMinutes, 600);
  assert.equal(localMomentIn("Australia/Adelaide", winter).offsetMinutes, 570);
});

test("a late night clock out in UTC is the next morning's date in Perth only when it should be", () => {
  // 3:30pm UTC on 24 Dec is 2:30am on 25 Dec in Sydney but 11:30pm on 24 Dec in Perth
  const moment = Date.UTC(2026, 11, 24, 15, 30);
  assert.deepEqual(localMomentIn("Australia/Sydney", moment).date, "2026-12-25");
  assert.deepEqual(localMomentIn("Australia/Perth", moment), { date: "2026-12-24", time: "23:30", offsetMinutes: 480 });
});

test("local clock times turn back into the right UTC moment, across daylight saving", () => {
  assert.equal(utcFromLocal("Australia/Sydney", "2027-01-03", "12:00"), Date.UTC(2027, 0, 3, 1, 0));
  assert.equal(utcFromLocal("Australia/Brisbane", "2027-01-03", "11:00"), Date.UTC(2027, 0, 3, 1, 0));
  assert.equal(utcFromLocal("Australia/Broken_Hill", "2027-06-15", "09:30"), Date.UTC(2027, 5, 15, 0, 0));
  // Clocks go forward at 2am on 4 Oct 2026 in Sydney: 1:59am is +10, 3:00am is +11
  assert.equal(utcFromLocal("Australia/Sydney", "2026-10-04", "01:59"), Date.UTC(2026, 9, 3, 15, 59));
  assert.equal(utcFromLocal("Australia/Sydney", "2026-10-04", "03:00"), Date.UTC(2026, 9, 3, 16, 0));
  // 2:30am never happens that night, and reads as 3:30am
  assert.equal(utcFromLocal("Australia/Sydney", "2026-10-04", "02:30"), Date.UTC(2026, 9, 3, 16, 30));
  // Clocks go back at 3am on 4 Apr 2027: 2:30am happens twice, and the first one is used
  assert.equal(utcFromLocal("Australia/Sydney", "2027-04-04", "02:30"), Date.UTC(2027, 3, 3, 15, 30));
  // Adelaide moves on the same nights, half an hour off Sydney
  assert.equal(utcFromLocal("Australia/Adelaide", "2026-10-04", "03:00"), Date.UTC(2026, 9, 3, 16, 30));
});

test("a round trip through local time lands on the same moment every half hour of a changeover day", () => {
  for (const zone of ["Australia/Sydney", "Australia/Adelaide", "Australia/Broken_Hill", "Australia/Hobart"] as const) {
    const start = Date.UTC(2026, 9, 3, 10, 0);
    for (let step = 0; step < 48; step += 1) {
      const moment = start + step * 30 * 60000;
      const local = localMomentIn(zone, moment);
      assert.equal(utcFromLocal(zone, local.date, local.time), moment, `${zone} ${local.date} ${local.time}`);
    }
  }
});

test("PINs are 4 to 6 digits and easy ones are refused", () => {
  assert.equal(pinProblem("4821"), null);
  assert.equal(pinProblem("482193"), null);
  assert.equal(pinProblem("123"), "A PIN is 4 to 6 digits");
  assert.equal(pinProblem("1234567"), "A PIN is 4 to 6 digits");
  assert.equal(pinProblem("12a4"), "A PIN is 4 to 6 digits");
  assert.equal(pinProblem(" 4821"), "A PIN is 4 to 6 digits");
  assert.equal(pinProblem(4821), "A PIN is 4 to 6 digits");
  for (const easy of ["1111", "000000", "1234", "4321", "123456", "987654", "0123", "2580", "1212", "1987", "2024", "696969"]) {
    assert.ok(isWeakPin(easy), easy);
    assert.match(pinProblem(easy) ?? "", /too easy/);
  }
  assert.equal(isWeakPin("1235"), false);
  assert.equal(isWeakPin("0987"), false);
  assert.equal(isWeakPin("9870"), false);
});

test("five wrong PINs lock a person for 15 minutes, and old tries are forgotten", () => {
  const now = Date.UTC(2027, 0, 4, 22, 0);
  let state = EMPTY_LOCKOUT;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    state = afterWrongTry(state, PERSON_LOCKOUT, now + attempt * 1000);
    assert.equal(triesLeft(state, PERSON_LOCKOUT, now + attempt * 1000), 5 - attempt);
    assert.equal(lockSecondsLeft(state, now + attempt * 1000), 0);
  }
  state = afterWrongTry(state, PERSON_LOCKOUT, now + 5000);
  assert.equal(lockSecondsLeft(state, now + 5000), 15 * 60);
  assert.equal(triesLeft(state, PERSON_LOCKOUT, now + 5000), 0);
  // Once the lock runs out they start again with five tries
  const later = now + 5000 + 15 * 60000;
  assert.equal(lockSecondsLeft(state, later), 0);
  assert.equal(triesLeft(state, PERSON_LOCKOUT, later), 5);
  state = afterWrongTry(state, PERSON_LOCKOUT, later);
  assert.equal(state.failures, 1);

  // Four wrong tries, then nothing for over an hour: the count starts again
  let slow = EMPTY_LOCKOUT;
  for (let attempt = 0; attempt < 4; attempt += 1) slow = afterWrongTry(slow, PERSON_LOCKOUT, now);
  slow = afterWrongTry(slow, PERSON_LOCKOUT, now + 61 * 60000);
  assert.equal(slow.failures, 1);
  assert.equal(slow.lockedUntil, null);
});

test("a person locked three times in a day waits for a manager to set a new PIN", () => {
  let now = Date.UTC(2027, 0, 4, 22, 0);
  let state = EMPTY_LOCKOUT;
  for (let lock = 1; lock <= 3; lock += 1) {
    for (let attempt = 0; attempt < 5; attempt += 1) state = afterWrongTry(state, PERSON_LOCKOUT, now);
    assert.equal(state.recentLocks, lock);
    if (lock < 3) {
      assert.equal(state.heldForManager, false);
      assert.equal(lockSecondsLeft(state, now), 15 * 60);
      now += 16 * 60000;
    }
  }
  assert.equal(state.heldForManager, true);
  assert.ok(lockSecondsLeft(state, now + 7 * 86400000) > 0, "still locked a week later");
  // Locks a day apart don't add up
  let spread = EMPTY_LOCKOUT;
  let when = Date.UTC(2027, 0, 4, 22, 0);
  for (let lock = 0; lock < 3; lock += 1) {
    for (let attempt = 0; attempt < 5; attempt += 1) spread = afterWrongTry(spread, PERSON_LOCKOUT, when);
    when += 25 * 3600000;
  }
  assert.equal(spread.heldForManager, false);
  assert.equal(spread.recentLocks, 1);
});

test("a kiosk locks after 20 wrong PINs in 15 minutes over everyone", () => {
  const now = Date.UTC(2027, 0, 4, 22, 0);
  let state = EMPTY_LOCKOUT;
  for (let attempt = 1; attempt < 20; attempt += 1) state = afterWrongTry(state, DEVICE_LOCKOUT, now + attempt * 10000);
  assert.equal(lockSecondsLeft(state, now + 200000), 0);
  state = afterWrongTry(state, DEVICE_LOCKOUT, now + 200000);
  assert.ok(lockSecondsLeft(state, now + 200000) > 0);
});

test("saved lockout values that are broken or missing read as no wrong tries", () => {
  assert.deepEqual(readLockout(undefined), EMPTY_LOCKOUT);
  assert.deepEqual(readLockout({ failures: -3, windowStartedAt: "soon", lockedUntil: 7 }), EMPTY_LOCKOUT);
  assert.deepEqual(readLockout({ failures: 2, windowStartedAt: "2027-01-01T00:00:00.000Z", lockedUntil: null }), {
    ...EMPTY_LOCKOUT,
    failures: 2,
    windowStartedAt: "2027-01-01T00:00:00.000Z",
  });
});

test("kiosk keys read back their store and device, and anything else is refused", () => {
  const parts = { storeId: "01ARZ3NDEKTSV4RRFFQ69G5FAV", deviceId: "01BX5ZZKBKACTAV9WEVGEMMVRZ", secret: "A".repeat(43) };
  const key = buildKioskKey(parts);
  assert.deepEqual(parseKioskKey(key), parts);
  assert.equal(parseKioskKey(key.replace("ek1", "ek2")), null);
  assert.equal(parseKioskKey(`${key}.extra`), null);
  assert.equal(parseKioskKey(key.slice(0, -1)), null);
  assert.equal(parseKioskKey("ek1.lower.case.x"), null);
  assert.equal(parseKioskKey(null), null);
  assert.equal(parseKioskKey("x".repeat(500)), null);
});

test("kiosk names are trimmed and capped, and staff show as first name and last initial", () => {
  assert.deepEqual(readKioskLabel("  Front   counter iPad "), { value: "Front counter iPad" });
  assert.ok("error" in readKioskLabel(""));
  assert.ok("error" in readKioskLabel("x".repeat(41)));
  assert.ok("error" in readKioskLabel(5));
  assert.equal(kioskDisplayName("Sam Kelly"), "Sam K");
  assert.equal(kioskDisplayName("  Mary Anne van der berg "), "Mary B");
  assert.equal(kioskDisplayName("Cher"), "Cher");
  assert.equal(kioskDisplayName(""), "");
});

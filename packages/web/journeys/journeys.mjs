const DESK = { width: 1400, height: 950, touch: false };
const PHONE = { width: 390, height: 844, touch: true };
// The tablet tries a kept tap again every 15 seconds, so one that just missed the connection needs that and a bit more
const KEPT_TAP_GOES_MS = 25_000;
const TABLET = { width: 1180, height: 820, touch: true };
const PIN = "4821";

const sydneyDay = (add = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date(Date.now() + add * 864e5));
const mondayOf = (date) => {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
};
// As the roster names a box, like "Monday 28 December"
const longDay = (date) => new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${date}T00:00:00Z`)).replace(",", "");

const addStaff = async (owner, name, type) => {
  await owner.click("Add staff member");
  await owner.fill("Full name", name);
  await owner.fill("Date of birth", "1995-03-04");
  await owner.choose("Employment type", type);
  await owner.choose("Classification level", "~Level 2,");
  await owner.click("Add staff member");
  await owner.sees(name);
};

const typePin = async (tablet, person, pin = PIN) => {
  await tablet.click(`~${person}`);
  await tablet.sees("Type your PIN");
  for (const digit of pin) await tablet.click(digit);
  await tablet.click("Go");
};

const punch = async (tablet, at, time, action) => {
  await at(time);
  await tablet.go("/kiosk");
  await typePin(tablet, "Ann");
  await tablet.click(action);
  await tablet.click("~Yes");
  await tablet.sees("Done");
  await tablet.click("Done");
};

export const journeys = {
  "the landing page": async ({ open, step }) => {
    const visitor = await open("visitor", PHONE);

    step("reading it on a phone");
    await visitor.go("/");
    await visitor.sees("Know what the week costs before you publish it", "$59 a month", "Your first 5 months are free");
    await visitor.fits();

    step("opening the working roster and shutting it");
    await visitor.click("~Open the real roster");
    await visitor.sees("3 things to fix");
    await visitor.click("Close");
    await visitor.seesNot("3 things to fix");
    // Back on a phone shuts it too, and stays on the page
    await visitor.click("~Open the real roster");
    await visitor.sees("3 things to fix");
    await visitor.run("history.back()");
    await visitor.seesNot("3 things to fix");
    await visitor.sees("Know what the week costs before you publish it");

    step("going on to sign up, and back by the logo");
    await visitor.click("Start 5 months free", { css: ".plan" });
    await visitor.sees("Create your account");
    await visitor.click("eebra home");
    await visitor.sees("Know what the week costs before you publish it");

    step("fixing the made up cafe's week");
    const cafe = await open("cafe", DESK);
    await cafe.go("/try.html");
    await cafe.sees("Corner Café", "2 days need cover");
    await cafe.choose("~Jack Wilson, Sunday", "~Open");
    await cafe.choose("~Leo Papas, Sunday", "~Off");
    await cafe.choose("~Priya Shah, Sunday", "~Close");
    await cafe.choose("~Jack Wilson, Saturday", "~Off");
    await cafe.choose("~Priya Shah, Saturday", "~Close");
    await cafe.sees("Every open hour has enough staff");
    await cafe.click("Publish week");
    await cafe.sees("Publish 28 shifts?");
    await cafe.click("Publish week");
    await cafe.sees("Published 21 Jan");
    await cafe.click("This week");
    await cafe.click("History");
    await cafe.sees("Publish history", "28 shifts");
    await cafe.seesNot("before Eebra kept a history");
  },

  "new business": async ({ open, server, at, step }) => {
    const today = sydneyDay();
    const owner = await open("owner", DESK);
    await owner.signIn(await server("/__owner"));

    step("reading and agreeing to the terms");
    await owner.go("/");
    await owner.sees("Terms and privacy", "Scroll to the end to continue");
    // Someone who won't agree can still leave with their records
    await owner.click("close your account");
    await owner.sees("Your Eebra account", "Close account");
    await owner.seesNot("Terms and privacy");
    await owner.go("/");
    await owner.sees("Terms and privacy");
    // The words arrive a moment after the pop-up, and the end only counts once they are there
    await owner.sees("Who this is between");
    await owner.run(`document.querySelector(".firstVisitBox").scrollTo(0, 1e6)`);
    await owner.seesNot("Scroll to the end to continue");
    await owner.tick("I agree to the terms for my business, and I can agree for it");
    await owner.click("Agree and continue");
    await owner.seesNot("Terms and privacy");

    step("adding a store");
    await owner.go("/");
    await owner.seesNot("Terms and privacy");
    await owner.sees("Welcome to Eebra", "0 of 6 done");
    await owner.go("/stores");
    await owner.click("Add store");
    await owner.fill("Store name", "Corner Café");
    await owner.choose("Award", "~Restaurant");
    await owner.choose("State", "New South Wales");
    await owner.tick("Set opening hours for this store");
    await owner.click("Sunday");
    await owner.fill("Opens", "09:00");
    await owner.fill("Closes", "17:00");
    await owner.click("Add store");
    await owner.sees("1 store", "9:00am to 5:00pm");

    step("adding a shift with suggested breaks");
    await owner.go("/shifts");
    await owner.click("Add shift");
    await owner.fill("Shift name", "Day");
    await owner.fill("Start time", "09:00");
    await owner.fill("End time", "17:00");
    await owner.click("Suggest breaks");
    await owner.click("Add shift");
    await owner.sees("1 shift", "7h 30m");

    step("adding staff, a PIN and a sign in");
    await owner.go("/staff");
    await addStaff(owner, "Ann Nguyen", "Casual");
    await addStaff(owner, "Bob Lee", "Full time");
    await owner.click("~Ann Nguyen");
    await owner.click("Set PIN");
    await owner.fill("PIN for Ann", PIN);
    await owner.click("Save PIN");
    await owner.sees("Reset PIN");
    await owner.click("Invite to Eebra");
    await owner.fill("Their email", "ann@example.com");
    await owner.click("Send invite");
    await owner.sees("ann@example.com");
    const annLogin = await server("/__login", { email: "ann@example.com" });

    step("building and publishing the roster");
    await owner.go("/roster");
    await owner.choose(`~Ann Nguyen, ${longDay(today)}`, "~Day");
    await owner.sees("9:00am to 5:00pm", "Meal ");
    await owner.click("Publish week");
    await owner.sees("Publish 1 shift?");
    await owner.click("Publish week");
    await owner.sees("Published", "History");

    step("staff see the shift and ask for a day off");
    const ann = await open("Ann", PHONE);
    await ann.signIn(annLogin);
    await ann.go("/my");
    await ann.sees("What Eebra keeps about you");
    await ann.click("OK, got it");
    await ann.sees("Day", "9:00am to 5:00pm", "Today");
    await ann.fits();
    await ann.go("/my/requests");
    await ann.choose("What is it", "Annual leave");
    await ann.fill("First day", sydneyDay(20));
    await ann.fill("Last day", sydneyDay(22));
    await ann.fill("Note for your manager (optional)", "Family wedding");
    await ann.doubleClick("Send request");
    await ann.sees("Family wedding", "Waiting");
    await ann.fits();
    await ann.seesNot("already");
    await ann.go("/my/requests");
    await ann.sees("Family wedding");
    if ((await ann.count("Family wedding")) !== 1) throw new Error("A double tap sent the request twice");

    step("the owner approves the day off");
    await owner.go("/requests");
    await owner.sees("Ann Nguyen", "Family wedding");
    await owner.click("Approve");
    await owner.sees("Nothing waiting");
    await ann.go("/my");
    await ann.click("Notifications, 2 to look at");
    await ann.sees("Your annual leave was approved", "Your roster is out for");
    await ann.fits();
    await ann.go("/my");
    await ann.click("Notifications");
    await ann.click("~Your annual leave was approved");
    await ann.sees("Approved");

    step("turning a tablet into the kiosk");
    const tablet = await open("tablet", TABLET);
    await tablet.signIn(await server("/__owner"));
    await tablet.go("/kiosks");
    await tablet.fill("Name for this tablet", "Front counter");
    await tablet.click("~Turn on kiosk mode");
    await tablet.sees("Ann");

    step("clocking in, a break and clocking out");
    await at("08:58");
    await tablet.go("/kiosk");
    await typePin(tablet, "Ann");
    await tablet.click("~Start shift");
    await tablet.sees("Yes, start shift");
    await tablet.click("No, go back");
    await tablet.click("~Start shift");
    await tablet.click("~Yes");
    await tablet.sees("Done");
    await tablet.click("Done");
    await punch(tablet, at, "12:30", "~Meal break");
    await punch(tablet, at, "13:01", "~End meal break");
    await punch(tablet, at, "17:40", "~End shift");

    step("the owner reads the clock times and approves the late finish");
    await owner.go("/inbox");
    await owner.sees("Ann clocked out 40 minutes late", "Pay to 5:40pm or to 5:00pm?");
    await owner.click("Pay to 5:40pm");
    await owner.click("Yes, save");
    await owner.sees("Nothing waiting for you");
    await owner.go("/times");
    await owner.sees("Nothing needs an answer", "Clocked 8:58am to 5:40pm");
    await owner.go("/reports");
    await owner.sees("Store total", "Ann Nguyen");
    await owner.seesLike(/Ann Nguyen.*8h 1[0-3]m/);
    await ann.go("/my");
    await ann.sees("Clocked 8:58am to 5:40pm");
    // 8h 42m less the meal break of half an hour and a bit
    await ann.seesLike(/Paid 8h 1[0-3]m/);
    await ann.seesNot("your manager may still check the times");
  },

  // The Dashboard names who hasn't come, then who is in, and a certificate about to run out
  "who is on, and a certificate": async ({ open, server, at, step }) => {
    const today = sydneyDay();
    const { sub, storeId, key } = await server("/__shop", { today });
    await at("08:50");
    const owner = await open("owner", DESK);
    await owner.signIn(sub);
    await owner.go(`/roster?store=${storeId}&week=${today}`);
    await owner.click("Publish week");
    await owner.sees("Publish 1 shift?");
    await owner.click("Publish week");
    await owner.sees("Published");

    step("Ann is late, then clocks in");
    await at("09:04");
    await owner.go("/");
    await owner.sees("Harbour Bistro");
    await owner.seesNot("hasn't clocked in");
    await at("09:06");
    await owner.go("/");
    await owner.sees("Ann Nguyen hasn't clocked in for the 9:00am start");
    const tablet = await open("tablet", TABLET);
    await tablet.go("/kiosk");
    await tablet.run(`localStorage.setItem("eebra.kioskKey", ${JSON.stringify(key)})`);
    await tablet.go("/kiosk");
    await tablet.sees("6m late");
    await tablet.click("~Late");
    await tablet.sees("Ann N");
    await punch(tablet, at, "09:08", "~Start shift");
    await tablet.go("/kiosk");
    await tablet.sees("left");
    await tablet.seesNot("late");
    await tablet.click("~On shift");
    await tablet.sees("Ann N");
    await tablet.fits();
    await owner.go("/");
    await owner.sees("since 9:08am");
    await owner.seesNot("hasn't clocked in");

    step("an RSA that runs out soon");
    await owner.go("/staff");
    await owner.click("Ann Nguyen");
    await owner.click("Edit details");
    await owner.click("Add a certificate");
    await owner.fill("Certificate", "RSA");
    await owner.fill("Last day it's valid", sydneyDay(12));
    await owner.click("Save changes");
    await owner.sees("RSA, valid to");
    await owner.go("/");
    await owner.sees("Ann Nguyen: RSA is valid until");
    await owner.click("~Ann Nguyen: RSA is valid until");
    await owner.sees("RSA, valid to");
    await owner.fits();
  },

  // The things that go wrong in a real shop: the server is down, an answer is lost, a wrong PIN, two taps at once
  "when things go wrong": async ({ open, server, at, step }) => {
    const { sub, key } = await server("/__shop", { today: sydneyDay() });
    const owner = await open("owner", PHONE);
    await owner.signIn(sub);

    step("the server is down");
    await server("/__trouble", { kind: "down" });
    for (const page of ["/", "/roster", "/staff", "/times"]) {
      await owner.go(page);
      await owner.sees("Try again");
      await owner.fits();
    }
    await server("/__trouble", { kind: "none" });
    await owner.click("Try again");
    await owner.sees("Ann Nguyen");

    step("a wrong PIN, then an answer lost on the way back, on the tablet");
    const tablet = await open("tablet", TABLET);
    await tablet.go("/kiosk");
    await tablet.run(`localStorage.setItem("eebra.kioskKey", ${JSON.stringify(key)})`);
    await at("08:58");
    await tablet.go("/kiosk");
    await typePin(tablet, "Ann", "9999");
    await tablet.sees("PIN isn't right");
    await tablet.go("/kiosk");
    await typePin(tablet, "Ann");
    await tablet.sees("Start shift");
    await server("/__trouble", { kind: "lost" });
    await tablet.click("~Start shift");
    await tablet.doubleClick("~Yes");
    await tablet.sees("Waiting to send, Ann N");
    await server("/__trouble", { kind: "none" });
    await tablet.click("Done");
    await tablet.sees("Ann N");
    await tablet.seesNot("waiting to send", KEPT_TAP_GOES_MS);

    step("only one clock in was saved");
    await owner.go("/times");
    await owner.sees("Clocked 8:58am");
    if ((await owner.count("Clocked 8:58am")) !== 1) throw new Error("One lost answer made two clock ins");

    step("two quick taps on Save make one shift");
    await owner.go("/shifts");
    await owner.click("Add shift");
    await owner.fill("Shift name", "Twice tapped");
    await owner.fill("Start time", "10:00");
    await owner.fill("End time", "14:00");
    await owner.doubleClick("Add shift");
    await owner.sees("2 shifts");
    await owner.go("/shifts");
    if ((await owner.count("Twice tapped")) !== 1) throw new Error("A double tap made two shifts");
  },

  // The owner sets a budget, sees it on the roster, and a manager who also works shifts goes back to being staff
  "a wage budget, and a manager changed to staff": async ({ open, server, step }) => {
    const today = sydneyDay();
    const { sub, storeId, staffSub, staffEmail } = await server("/__shop", { today });
    const owner = await open("owner", DESK);
    await owner.signIn(sub);

    step("setting a budget and seeing it on the roster");
    await owner.go(`/stores?store=${storeId}`);
    await owner.click("Edit", { css: "tr", has: "Harbour Bistro" });
    await owner.click("Wage target, notice and kiosk settings");
    await owner.choose("Compare with", "A wage budget");
    await owner.fill("Wage budget for a week ($)", "$1");
    await owner.click("Save changes");
    await owner.sees("Wages up to $1 a week");
    await owner.go(`/roster?store=${storeId}&week=${today}`);
    await owner.sees("over your $1 budget");

    step("making someone a manager, then staff again");
    await owner.go("/managers");
    await owner.click("Invite a manager");
    await owner.fill("Email", staffEmail);
    await owner.tick("Harbour Bistro");
    await owner.click("~Send invite");
    await owner.sees("Change to staff");
    const ann = await open("Ann", PHONE);
    await ann.signIn(staffSub);
    await ann.go("/staff");
    await ann.sees("Ann Nguyen");
    await owner.click("Change to staff");
    await owner.click("Yes, make them staff");
    await owner.sees("is now staff");
    await ann.go("/my");
    await ann.sees("At Harbour Bistro");
    await ann.fits();
  },

  // The internet drops at the tablet, which even starts again, and nobody's time is lost
  "a morning with no internet": async ({ open, server, at, step }) => {
    const { managerSub, storeId, key } = await server("/__shop", { today: sydneyDay() });
    const tablet = await open("tablet", TABLET);
    await tablet.go("/kiosk");
    await tablet.run(`localStorage.setItem("eebra.kioskKey", ${JSON.stringify(key)})`);
    await at("08:58");
    await tablet.go("/kiosk");
    await tablet.sees("Ann N");

    step("tapping with no connection, twice, with a restart between");
    await server("/__trouble", { kind: "down" });
    await typePin(tablet, "Ann");
    await tablet.sees("No connection right now");
    await tablet.fits();
    await tablet.doubleClick("~Start shift");
    await tablet.sees("Yes, start shift");
    await tablet.doubleClick("~Yes");
    await tablet.sees("Waiting to send, Ann N", "8:58am");
    await tablet.go("/kiosk");
    await tablet.sees("No connection", "1 tap is waiting to send");
    await typePin(tablet, "Ann");
    await tablet.sees("already kept");
    await tablet.click("~Meal break");
    await tablet.click("~Yes");
    await tablet.sees("Waiting to send, Ann N");
    if (await tablet.run(`JSON.stringify(localStorage).includes("${PIN}")`)) throw new Error("The PIN can be read on the tablet");

    step("the connection comes back");
    await server("/__trouble", { kind: "none" });
    await tablet.go("/kiosk");
    await tablet.sees("Ann N");
    await tablet.seesNot("waiting to send", KEPT_TAP_GOES_MS);
    await tablet.click("~Ann");
    await tablet.sees("Type your PIN");
    for (const digit of PIN) await tablet.click(digit);
    await tablet.click("Go");
    await tablet.sees("End meal break");

    step("a manager checks the time");
    const manager = await open("manager", DESK);
    await manager.signIn(managerSub);
    await manager.go(`/times?store=${storeId}&week=${sydneyDay()}`);
    await manager.sees("Clocked 8:58am", "Tablet time, to check");
    await manager.go("/inbox");
    await manager.click("Times are right");
    await manager.click("Yes, save");
    await manager.sees("Nothing waiting for you");
    await manager.go("/times");
    await manager.seesNot("Tablet time, to check");
  },

  // A shift just for one day, then a change to it with a note
  "a one-off shift and a note": async ({ open, server, step }) => {
    const { sub, staffSub, storeId } = await server("/__shop", { today: sydneyDay() });
    const nextWeek = mondayOf(sydneyDay(7));
    const box = `~Ann Nguyen, ${longDay(nextWeek)}`;
    const owner = await open("owner", DESK);
    await owner.signIn(sub);

    step("adding a shift with its own times");
    await owner.go(`/roster?store=${storeId}&week=${nextWeek}`);
    await owner.choose(box, "~Other times");
    await owner.fill("Starts", "10:00");
    await owner.fill("Finishes", "15:00");
    await owner.fill("Note for Ann", "Bring the keys");
    await owner.doubleClick("Add shift");
    await owner.sees("One-off", "10:00am to 3:00pm", "Bring the keys");

    step("publishing, and the person seeing it");
    await owner.click("Publish week");
    await owner.sees("Publish 1 shift?");
    await owner.click("Publish week");
    await owner.sees("History");
    const ann = await open("Ann", PHONE);
    await ann.signIn(staffSub);
    await ann.go("/my");
    await ann.sees("10:00am to 3:00pm", "Bring the keys");

    step("moving the shift after publishing");
    await owner.choose(box, "~Change times");
    await owner.fill("Finishes", "16:00");
    await owner.click("Save changes");
    await owner.sees("10:00am to 4:00pm");
    await owner.click("Publish changes");
    await owner.sees("Publish 1 change?", "now 10:00am to 4:00pm (was 10:00am to 3:00pm)");
    await owner.click("Publish changes");
    await owner.seesNot("unpublished change");
    await ann.go("/my");
    await ann.sees("Now 10:00am to 4:00pm", "Was 10:00am to 3:00pm");
  },

  // A staff member can't work a shift, someone else asks for it, and a manager decides
  "giving a shift away": async ({ open, server, step }) => {
    const { managerSub, staffSub, benSub, storeId } = await server("/__shop", { today: sydneyDay() });
    const nextWeek = sydneyDay(7);
    const manager = await open("manager", DESK);
    await manager.signIn(managerSub);
    await manager.go(`/roster?store=${storeId}&week=${nextWeek}`);
    const day = new Date(`${nextWeek}T00:00:00Z`).toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
    await manager.choose(`Ann Nguyen, ${day}`, "~Day");
    await manager.sees("9:00am to 5:00pm");
    await manager.click("Publish week");
    await manager.sees("Publish 1 shift?");
    await manager.click("Publish week");
    await manager.sees("History");

    step("offering a shift");
    const ann = await open("Ann", PHONE);
    await ann.signIn(staffSub);
    await ann.go("/my");
    await ann.click("Can't work it? Offer it");
    await ann.sees("Anyone who could work it (1 person)");
    await ann.doubleClick("Offer this shift");
    await ann.sees("You offered this to everyone who could work it", "It's still your shift");
    await ann.fits();

    step("someone else asking for it");
    const ben = await open("Ben", PHONE);
    await ben.signIn(benSub);
    await ben.go("/my");
    await ben.sees("Shifts you can ask for", "Ann Nguyen offered this to everyone who could work it");
    await ben.doubleClick("Ask for this shift");
    await ben.sees("You asked for this. It isn't your shift until a manager approves it.");
    await ben.fits();

    step("the manager giving it to them");
    await manager.go("/");
    await manager.sees("Someone asked for a shift that needs a person");
    await manager.go(`/open-shifts?store=${storeId}`);
    await manager.sees("Ben Okoro", "Costs the same as now");
    await manager.doubleClick("Give them the shift");
    await manager.sees("Ben Okoro has the shift", "staff can see it now");
    await manager.go(`/roster?store=${storeId}&week=${nextWeek}`);
    await manager.seesNot("unpublished change");

    step("both people seeing it, with nothing left to agree to");
    await ben.go("/my");
    await ben.sees("Your manager gave you this shift", "Nothing waiting for you to agree to");
    await ann.go("/my");
    await ann.sees("Nothing waiting for you to agree to");
    await ann.seesNot("Can't work it? Offer it");
  },

  // Where people work, from the store's list through to what each person sees
  "job areas": async ({ open, server, step }) => {
    const { sub, managerSub, staffSub } = await server("/__shop", { today: sydneyDay() });
    const today = longDay(sydneyDay());

    step("the owner listing the store's areas");
    const owner = await open("owner", DESK);
    await owner.signIn(sub);
    await owner.go("/stores");
    await owner.click("Edit");
    await owner.click("Add an area");
    await owner.fill("Area 1", "Kitchen");
    await owner.click("Add another area");
    await owner.fill("Area 2", "Bar");
    await owner.doubleClick("Save changes");
    await owner.sees("Kitchen, Bar");

    step("a manager saying who works where");
    const manager = await open("manager", DESK);
    await manager.signIn(managerSub);
    await manager.go("/staff");
    await manager.click("Ann Nguyen");
    await manager.click("Edit details");
    await manager.tick("Bar");
    await manager.click("Save changes");
    await manager.sees("Areas");

    step("changing one shift's area and looking at one area");
    await manager.go("/roster");
    await manager.choose(`Ann Nguyen, ${today}`, "~Change times");
    await manager.choose("Area", "Kitchen");
    await manager.click("Save changes");
    await manager.sees("Not one of their areas");
    await manager.choose(`Ann Nguyen, ${today}`, "~Change times");
    await manager.choose("Area", "Bar");
    await manager.click("Save changes");
    await manager.seesNot("Not one of their areas");
    await manager.click("Publish week");
    await manager.sees("Publish 1 shift?");
    await manager.click("Publish week");
    await manager.sees("History");

    step("the person seeing where to go");
    const ann = await open("Ann", PHONE);
    await ann.signIn(staffSub);
    await ann.go("/my");
    await ann.sees("Bar");
    await ann.fits();
  },

  // Hours to a pretend Xero, with one answer lost on the way
  "sending hours to Xero": async ({ open, server, step }) => {
    const { storeId, sub, managerSub } = await server("/__shop", { today: sydneyDay() });
    const weekStart = mondayOf(sydneyDay(-7));
    await server("/__xero", { storeId, sub, weekStart, lose: 1 });

    step("the owner connecting");
    const owner = await open("owner", DESK);
    await owner.signIn(sub);
    await owner.go("/xero");
    await owner.click("Connect Xero");
    await owner.sees("Before you can send");
    const address = await owner.run("location.href");
    if (address.includes("code=")) throw new Error("The code from Xero stayed in the address");

    step("matching names");
    await owner.click("Match names");
    await owner.sees("Same name in Xero");
    await owner.choose("~Ordinary, 125%", "~Ordinary Hours");
    await owner.click("Save");

    step("sending, with an answer lost");
    await owner.click("Send to Xero");
    await owner.sees("1 of 2 sent, 1 not sure");
    await owner.click("Try 1 again");
    await owner.sees("2 of 2 sent");
    await owner.click("Check against Xero");
    await owner.sees("Xero has the same hours");
    const sheets = await server("/__xeroSheets");
    if (sheets !== 2) throw new Error(`Xero holds ${sheets} timesheets for 2 people`);

    step("a manager who may not send");
    const manager = await open("manager", PHONE);
    await manager.signIn(managerSub);
    await manager.go("/xero");
    await manager.sees("The owner sends these hours");
    await manager.fits();
  },

  // Each person only reaches what is theirs
  "who can see what": async ({ open, server, step }) => {
    const { otherStoreId, managerSub, staffSub } = await server("/__shop", { today: sydneyDay() });

    step("a manager only has their own store, and no owner pages");
    const manager = await open("manager", DESK);
    await manager.signIn(managerSub);
    await manager.go("/stores");
    await manager.sees("Harbour Bistro");
    await manager.seesNot("Second Shop");
    await manager.seesNot("Add store");
    await manager.go(`/roster?store=${otherStoreId}`);
    await manager.sees("Harbour Bistro");
    await manager.seesNot("Second Shop");
    await manager.go("/managers");
    await manager.sees("Owners only");

    step("staff only have their own pages");
    const ann = await open("Ann", PHONE);
    await ann.signIn(staffSub);
    for (const page of ["/roster", "/staff", "/reports", "/stores", "/inbox"]) {
      await ann.go(page);
      await ann.sees("My shifts");
      const where = await ann.run("location.pathname");
      if (where !== "/my") throw new Error(`Staff could open ${page}`);
    }
  },

  // Closing stops everyone but leaves the owner the records, and one button brings it all back
  "signing out": async ({ open, server, step }) => {
    const { sub, staffSub } = await server("/__shop", { today: sydneyDay() });

    step("the owner presses it by mistake, then means it");
    const owner = await open("owner", DESK);
    await owner.signIn(sub);
    await owner.go("/");
    await owner.click("Account menu");
    await owner.click("Sign out");
    await owner.sees("Sign out?");
    await owner.click("Stay signed in");
    await owner.seesNot("Sign out?");
    await owner.go("/staff");
    await owner.sees("Ann Nguyen");
    await owner.click("Account menu");
    await owner.click("Sign out");
    await owner.click("Sign out", { css: "dialog" });
    await owner.sees("Forgot password");

    step("the same on a staff phone");
    const ann = await open("Ann", PHONE);
    await ann.signIn(staffSub);
    await ann.go("/my");
    await ann.click("Open menu");
    await ann.click("Sign out");
    await ann.sees("Sign out?", "Stay signed in");
    await ann.fits();
    await ann.click("Sign out", { css: "dialog" });
    await ann.sees("Forgot password");
  },

  "closing the account": async ({ open, server, step }) => {
    const { sub, ownerEmail, staffSub } = await server("/__shop", { today: sydneyDay() });
    const owner = await open("owner", DESK);
    await owner.signIn(sub);
    const ann = await open("Ann", PHONE);
    await ann.signIn(staffSub);

    step("closing it in Settings");
    await owner.go("/settings");
    await owner.sees("Free trial until");
    await owner.click("Close account");
    await owner.sees("Do you have your 7 year records?", "section 535", "From your payroll provider");
    await owner.click("I have them, continue");
    await owner.tick("~I know my records are deleted after 90 days");
    await owner.fill("~to confirm", "someone@else.com");
    await owner.click("Close my account");
    await owner.sees("Type the email you sign in with");
    await owner.fill("~to confirm", ownerEmail);
    await owner.click("Close my account");
    await owner.sees("Your account is closed", "Your records are deleted on");

    step("everyone else is stopped, the owner can only read");
    await ann.go("/my");
    await ann.sees("This account is closed", "Sign out");
    await ann.fits();
    await owner.go("/roster");
    await owner.sees("Your account is closed");
    await owner.click("Download records");
    await owner.sees("Harbour Bistro");

    step("opening it again");
    await owner.go("/");
    await owner.click("Open my account again");
    await owner.sees("Needs attention");
    await owner.go("/roster");
    await owner.sees("Ann Nguyen");
    await ann.go("/my");
    await ann.sees("My shifts", "At Harbour Bistro");
  },
};

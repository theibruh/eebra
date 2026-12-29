// Everything on the Help page. Button and page names here must match the screens word for word, so change
// them here too when a screen changes. Written for someone who has never seen Eebra.

export type HelpRole = "owner" | "manager" | "staff";

export interface HelpTopic {
  id: string;
  // Asked the way a person would ask it
  question: string;
  // One short step or fact each
  answer: string[];
  link?: { to: string; label: string };
  // Other words people search with
  also?: string;
  // Left out: every role that sees the group
  roles?: HelpRole[];
  // Only when this Eebra can connect to Xero, or only when it can't
  xero?: boolean;
  // Only once billing is switched on, or only while it isn't
  billing?: boolean;
}

export interface HelpGroup {
  id: string;
  title: string;
  roles: HelpRole[];
  topics: HelpTopic[];
}

const TEAM: HelpRole[] = ["owner", "manager"];

export const HELP_GROUPS: HelpGroup[] = [
  {
    id: "start",
    title: "Getting started",
    roles: ["owner"],
    topics: [
      {
        id: "first-roster",
        question: "How do I set up my first roster?",
        answer: [
          "Add your store on the Stores page, with its state, award and opening hours.",
          "Add your shifts on the Shifts page, like Open 6am to 2pm.",
          "Add your people on the Staff page, with their type and classification level.",
          "Open the Roster page, click an empty box and pick a shift.",
          "Press Publish week. Staff with a sign in can then see their shifts.",
        ],
        link: { to: "/", label: "Open Dashboard" },
        also: "begin new setup",
      },
      {
        id: "which-award",
        question: "Which award should I pick?",
        answer: [
          "Shops: General Retail. Mostly takeaway food: Fast Food. Mostly eat in: Restaurant. Pubs, hotels and motels: Hospitality.",
          "A café or restaurant inside a hotel, pub or club usually falls under that venue's award, even if you lease the space.",
          "Not sure? Check with the Fair Work Ombudsman before you rely on the wage estimates.",
        ],
        link: { to: "/stores", label: "Open Stores" },
      },
    ],
  },
  {
    id: "rosters",
    title: "Rosters",
    roles: TEAM,
    topics: [
      {
        id: "add-shift",
        question: "How do I give someone a shift?",
        answer: ["Open the Roster page and pick the week.", "Click an empty box in their row and pick a shift.", "For times that aren't on your Shifts page, pick Other times. It adds a shift just for that day.", "To change or take off a shift, click it again."],
        link: { to: "/roster", label: "Open Roster" },
        also: "assign rostering change remove one-off once custom different times",
      },
      {
        id: "change-one-day",
        question: "How do I change someone's times, or leave them a note, for one day?",
        answer: [
          "Click their shift on the Roster and pick Change times, breaks or note. It changes that day only.",
          "The person sees the note on My shifts, and on the tablet after their PIN, once the roster is published. Notes aren't on the printed roster and aren't copied to other weeks.",
          "If the week is already published, press Publish changes so they see it. New times may need them to agree. A note or a moved break doesn't.",
        ],
        link: { to: "/roster", label: "Open Roster" },
        also: "message start later finish early edit shift one-off",
      },
      {
        id: "set-breaks",
        question: "How do I set meal and rest breaks?",
        answer: [
          "On the Shifts page, open a shift and press Add break, or press Suggest breaks to fill in what your award asks for. Everyone given that shift gets those breaks.",
          "To move one person's break on one day, click their shift on the Roster and pick Change times, breaks or note. That way not everyone is at lunch at once.",
          "Meal breaks are unpaid and rest breaks are paid. The planned times are a reminder. What people clock on the tablet decides their pay.",
        ],
        link: { to: "/shifts", label: "Open Shifts" },
        also: "lunch break time unpaid paid smoko suggest",
      },
      {
        id: "areas",
        question: "How do I show where someone works, like Kitchen or Bar?",
        answer: [
          "The owner adds the store's areas on the Stores page: press Edit, then Add an area.",
          "On the Staff page, edit a person and tick the areas they work in. Leave them all empty if they can work anywhere.",
          "Give a saved shift an area on the Shifts page, or change it for one day: click the shift on the Roster and pick Change times, breaks, area or note. If nobody picks one and the person works in just one area, the shift goes there.",
          "On the Roster, pick an area above the week to see only those people. Staff see their area on My shifts, on the tablet and on the printed roster.",
          "You can still put anyone in any area. Eebra marks it so you can check. Suggest cheapest roster and open shifts keep to the areas people work in. Fill puts in everyone's usual shifts as you set them.",
        ],
        link: { to: "/staff", label: "Open Staff" },
        also: "department section station role position kitchen bar floor counter filter",
      },
      {
        id: "certificates",
        question: "How do I keep track of an RSA or first aid certificate?",
        answer: [
          "On the Staff page, open the person and press Edit details, then Add a certificate. Put in its name and the last day it's valid.",
          "The Dashboard tells you 30 days before it runs out, and again once it has. When they renew it, change the day there.",
          "Eebra keeps the name and the day only, not a photo or a number. It never stops you rostering someone, so check it yourself before a shift that needs it.",
        ],
        link: { to: "/staff", label: "Open Staff" },
        also: "rsa responsible service alcohol food safety expiry expire licence license qualification training visa",
      },
      {
        id: "who-is-on",
        question: "Who is at work right now?",
        answer: [
          "The Dashboard shows who is clocked in at each store with a clock in tablet, and who is on a break.",
          "It also names anyone who hasn't clocked in 5 minutes after their published start, with their phone number so you can ring them. If they're away, mark it on the Roster and the line goes.",
        ],
        link: { to: "/", label: "Open Dashboard" },
        also: "late no show on now working clocked in today missing",
      },
      {
        id: "same-every-week",
        question: "Someone works the same shifts every week. Do I add them each time?",
        answer: [
          "No. Set their usual week once, on the Standing shifts tab of the Staff page.",
          "Then press Fill the week on the Roster page, pick Standing shifts, check what goes in, and press Fill. It only fills empty boxes, and says who it left out and why.",
        ],
        link: { to: "/staff", label: "Open Staff" },
        also: "standing repeat copy recurring regular",
      },
      {
        id: "copy-last-week",
        question: "How do I copy last week's roster?",
        answer: [
          "Open the new week on the Roster page, press Fill the week and pick the week before. Check what goes in, then press Fill.",
          "It only fills empty boxes from tomorrow on, and leaves out anyone who is away or can't work. If someone called in sick, their own shift is copied and the cover shift isn't.",
          "A saved shift goes in with its times on the Shifts page today. One-off shifts, and shifts you changed for one day, go in as they were last week. Notes aren't copied.",
        ],
        link: { to: "/roster", label: "Open Roster" },
        also: "duplicate repeat previous same again",
      },
      {
        id: "print-roster",
        question: "How do I print the roster?",
        answer: [
          "Press Print at the top of the Roster page, next to the dates. It makes an A4 page on its side with names, days, times and breaks, and no costs or leave. A big team takes a second page: more than about 30 people, or about 16 when shifts have breaks.",
          "Once a week is published, the print shows the published roster, the same one staff see. Before that it says Draft.",
        ],
        link: { to: "/roster", label: "Open Roster" },
        also: "paper wall staff room pdf",
      },
      {
        id: "cheapest",
        question: "What does Suggest cheapest roster do?",
        answer: [
          "It finds the cheapest people who are free to cover your opening hours, and shows you the changes and the cost.",
          "Nothing changes until you press Apply.",
          "It needs the store's award, state and opening hours, and never uses someone who is on leave or can't work then.",
        ],
        link: { to: "/roster", label: "Open Roster" },
        also: "optimiser save money automatic",
      },
      {
        id: "publish",
        question: "When do staff see their shifts?",
        answer: [
          "Only after you press Publish week. Until then it's a draft only owners and managers can see.",
          "If you change a published week, press Publish changes so staff see the new version.",
          "Lock week stops any more changes once the week is over. The owner, or a manager with admin access, can unlock it.",
        ],
        link: { to: "/roster", label: "Open Roster" },
        also: "lock draft",
      },
      {
        id: "sick",
        question: "Someone called in sick. What do I do?",
        answer: ["On the Roster page, click their shift and pick Called in sick.", "Eebra lists who is free to cover. Pick one, and both people stay on record.", "Tick paid leave if they're full or part time and have leave left."],
        link: { to: "/roster", label: "Open Roster" },
        also: "absent cover replacement no show ill",
      },
      {
        id: "warnings",
        question: "What do the red and amber warnings mean?",
        answer: ["Red needs fixing: nobody on, too many hours, a clash with time off, or a broken award rule.", "Amber can be fine, for example if the person agreed. Check it and carry on.", "The Dashboard lists this week's and next week's in one place, with a link to the day."],
        link: { to: "/", label: "Open Dashboard" },
        also: "rules colours alerts",
      },
    ],
  },
  {
    id: "staff",
    title: "Staff and sign ins",
    roles: TEAM,
    topics: [
      {
        id: "invite",
        question: "How do staff get their own sign in?",
        answer: ["On the Staff page, open the person, press Invite to Eebra and check their email.", "They get an email with a temporary password that lasts 7 days. Press Resend invite if it ran out.", "They can then see their shifts, ask for time off and set when they can work."],
        link: { to: "/staff", label: "Open Staff" },
        also: "login account email password access",
      },
      {
        id: "not-costed",
        question: "Why does someone say Not costed?",
        answer: ["Eebra is missing something it needs: their classification level, their type, or the store's award and state.", "Fill in Pay details on the Staff page, or the award and state on the Stores page.", "People on a yearly salary arrangement are never costed by the hour."],
        link: { to: "/staff", label: "Open Staff" },
        also: "missing level wage",
      },
      {
        id: "agreed-hours",
        question: "Why does a part timer cost so much overtime?",
        answer: ["In Retail and Fast Food, a part timer's agreed hours are their standing shifts. With none set, every hour counts as overtime.", "Set them on the Standing shifts tab of the Staff page."],
        link: { to: "/staff", label: "Open Staff" },
        also: "overtime ot contract",
      },
    ],
  },
  {
    id: "time-off",
    title: "Time off and availability",
    roles: TEAM,
    topics: [
      {
        id: "open-shifts",
        question: "How do I find someone for a shift?",
        answer: [
          "On the Open shifts page, press Leave a shift open. Staff who could work it see it on My shifts and can ask for it.",
          "Staff can also offer a shift they can't work. It waits on the same page and stays theirs until you decide.",
          "Under each person who asked you see the cost, their hours that week and any roster rule it breaks. Press Give them the shift.",
          "If the week is published, both people see the change straight away. They asked for it, so there's nothing left to agree to.",
          "Someone with time off, a shift that day or other availability can't ask. Eebra sends no messages about open shifts, so tell your team to look.",
          "If two people want to swap shifts on the same day, change both on the Roster, since each of them has a shift that day already.",
        ],
        link: { to: "/open-shifts", label: "Open Open shifts" },
        also: "swap trade cover replacement marketplace offer",
      },
      {
        id: "approve",
        question: "Where do I approve time off?",
        answer: ["On the Requests page. The Dashboard also says when one is waiting.", "One sent with less notice than your store asks for needs a reason before you can approve it.", "Approved time off shows on the roster, and Fill and Suggest skip it.", "If they already have a shift that day, the request says so. Approving doesn't remove the shift, so take it off the roster or find someone else."],
        link: { to: "/requests", label: "Open Requests" },
        also: "leave holiday annual vacation",
      },
      {
        id: "availability",
        question: "Where do I see when people can work?",
        answer: ["On the Availability page. Staff send changes, and you approve them.", "You can also set it for someone who has no sign in."],
        link: { to: "/availability", label: "Open Availability" },
      },
    ],
  },
  {
    id: "kiosk",
    title: "Kiosk and clock times",
    roles: TEAM,
    topics: [
      {
        id: "set-up-kiosk",
        question: "How do I set up a clock in tablet?",
        answer: ["Give each person a PIN on the Staff page.", "On the tablet itself, sign in to Eebra and open the Kiosk page.", "Follow step 2 to turn it into a kiosk. It signs you out, and only shows the clock in screen after that.", "Follow step 3 to lock the tablet to Eebra, so nobody can leave the page."],
        link: { to: "/kiosks", label: "Open Kiosk" },
        also: "ipad android punch wall",
      },
      {
        id: "kiosk-names",
        question: "What do the times under each name mean?",
        answer: ["They come from the published roster and what people tapped: how late someone is, how long until they finish, and when their breaks are.", "They turn red when a break or finish is only minutes away.", "People at work, late or about to start come first. The buttons above the names show only who is on shift, late or on a break.", "Anyone who can see the tablet can see these times, so think about where it stands."],
        link: { to: "/kiosks", label: "Open Kiosk" },
        also: "late minutes left tabs sort order filter tablet wall",
      },
      {
        id: "kiosk-time",
        question: "Why is the kiosk an hour out?",
        answer: ["The kiosk uses the time of the state your store is set to, not the tablet's clock. Queensland has no daylight saving, so it is an hour behind Sydney in summer.", "Check the store's state on the Stores page. Once people have clocked in there, the state can't move to another time zone."],
        link: { to: "/stores", label: "Open Stores" },
        also: "timezone clock wrong daylight saving behind",
      },
      {
        id: "kiosk-offline",
        question: "What if the internet drops at the tablet?",
        answer: ["People can still tap their name, type their PIN and say what they're doing. The tablet keeps the time and sends it by itself when the connection is back.", "Those times are marked Tablet time. Your Inbox asks you to check each one, and when several people were caught out you can check the day together.", "If a kept tap can't be used, such as a wrong PIN, your Inbox says so and you add the time on the Clock times page.", "Don't leave kiosk mode or clear the tablet's browser while taps are waiting. Help on the tablet lists them."],
        link: { to: "/inbox", label: "Open Inbox" },
        also: "offline wifi connection down no internet outage",
      },
      {
        id: "forgot-pin",
        question: "Someone forgot their PIN",
        answer: ["If they sign in to Eebra, they can choose a new one themselves on the Settings page.", "Or on the Staff page, open the person, press Reset PIN and tell them the new one.", "After 5 wrong tries they have to wait 15 minutes, and after 20 in a day the PIN stops working. A new PIN lets them in straight away, and is the only way in if it keeps happening."],
        link: { to: "/staff", label: "Open Staff" },
        also: "locked out reset",
      },
      {
        id: "forgot-clock",
        question: "Someone forgot to clock in or out",
        answer: ["Open Clock times. Press Add missing times for a missed clock in.", "For a wrong or missing finish, answer the question at the top, or tap the person's row and press Edit times.", "Give a reason. The old times are always kept under History."],
        link: { to: "/times", label: "Open Clock times" },
        also: "missed wrong edit fix punch",
      },
      {
        id: "short-clock-in",
        question: "Why does a two minute clock in cost hours of pay?",
        answer: ["Awards set a shortest shift. A casual who starts work is usually paid at least 2 or 3 hours, even if they leave straight away.", "If it was a mistake and they did no work, tap their row on Clock times and press Mark as not worked. Then it costs nothing."],
        link: { to: "/times", label: "Open Clock times" },
        also: "minimum engagement test tap mistake",
      },
      {
        id: "no-roster-clock-in",
        question: "Everyone clocked in with no rostered shift. Do I answer each one?",
        answer: ["No. When there are three or more on one day, your Inbox shows one card. Press Approve all, check the names and times, then confirm.", "People who are on the roster that day clock in without this question."],
        link: { to: "/inbox", label: "Open Inbox" },
        also: "approve all together unrostered no roster",
      },
      {
        id: "no-meal-break",
        question: "What is the No meal break question?",
        answer: ["It shows when someone worked long enough to need a meal break and none was clocked.", "Under the Restaurant and Hospitality awards a missed break adds 50% extra. It is counted until you say they had one or chose not to take it.", "Pick They had one if they took it but forgot to clock it."],
        link: { to: "/inbox", label: "Open Inbox" },
        also: "lunch penalty break",
      },
      {
        id: "late-meal-break",
        question: "Why does a late meal break cost more?",
        answer: ["Under the Restaurant and Hospitality awards, a meal break of at least 30 minutes must start within 6 hours of starting work. After that, 50% extra is owed until the break starts.", "Clock times always shows it. Your Inbox also tells you when a break clocked on the tablet came later than the few minutes your store allows.", "A break in the first hour (Restaurant) or first 2 hours (Hospitality) is too early to count."],
        link: { to: "/inbox", label: "Open Inbox" },
        also: "lunch penalty 6 hours inbox extra",
      },
      {
        id: "worked-through-break",
        question: "Someone worked through their unpaid break. How is it paid?",
        answer: ["The time is always paid, because it was work.", "For full and part timers, it is overtime when it takes them past the paid hours on their roster, or past a part timer's usual hours that day if those are longer. For casuals it is normal hours, unless they pass the award's daily or weekly limit.", "Awards give no grace for a few minutes, so a 25 minute break on a 30 minute roster pays 5 minutes of overtime. If they did take the break, press Edit times and add it."],
        link: { to: "/times", label: "Open Clock times" },
        also: "lunch skipped short break overtime casual",
      },
    ],
  },
  {
    id: "wages",
    title: "Wages and reports",
    roles: TEAM,
    topics: [
      {
        id: "rostered-clocked",
        question: "What is the difference between rostered and clocked?",
        answer: ["Rostered is what the roster would cost. Clocked is what people really worked, after your answers and edits.", "Press a person's name on Reports to see each shift and why it costs what it does."],
        link: { to: "/reports", label: "Open Reports" },
        also: "cost compare actual",
      },
      {
        id: "payroll",
        question: "How do I send hours to payroll?",
        answer: ["On Reports, pick the week and download Worked hours for payroll.", "For MYOB Business, press Match names to MYOB once, then download the MYOB file each week.", "Import each day once. If clock times change after you import, delete that week's timesheets in MYOB before importing again.", "QuickBooks and Employment Hero ask you which column is which when you load a file, but our CSV isn't laid out for either, so check with them first.", "A week is only in the file if people clocked in, it's over and nobody is still clocked in."],
        link: { to: "/reports", label: "Open Reports" },
        also: "xero myob quickbooks employment hero keypay import timesheet export csv excel download",
      },
      {
        id: "xero-by-hand",
        question: "Can I load hours into Xero?",
        answer: ["Xero has no timesheet import of its own that we could find, so type the hours in from the Excel file on Reports, or use an import app from Xero's App Store."],
        link: { to: "/reports", label: "Open Reports" },
        also: "payroll timesheet import",
        xero: false,
      },
      {
        id: "xero-connect",
        question: "How do I connect Xero?",
        answer: ["Open Xero under Hours and pay, pick the store and press Connect Xero. You sign in on Xero's own page, and Eebra never sees your password.", "Then press Match names and pick the Xero person and pay item for each of yours. You do this once.", "Eebra reads names, pay items and pay calendars from Xero, and writes draft timesheets. It never keeps tax file numbers, bank details or addresses.", "Only the owner can connect or disconnect. Tick Managers may send to let managers send too."],
        link: { to: "/xero", label: "Open Xero" },
        also: "payroll link match employees pay items disconnect",
        roles: ["owner"],
        xero: true,
      },
      {
        id: "xero-send",
        question: "How do I send hours to Xero?",
        answer: ["On the Xero page, pick the pay period and press Send to Xero. It has to be over, with every clock time decided.", "They go in as drafts. In Xero, open Payroll, Timesheets, check them and approve them. Nobody is paid before that.", "If someone's hours change after you send them, change them in Xero too. Eebra shows who, but never changes what is already in Xero.", "Allowances in dollars, paid leave and people Eebra can't cost aren't sent. The page lists them so you can add them."],
        link: { to: "/xero", label: "Open Xero" },
        also: "payroll timesheet draft failed not sure try again",
        xero: true,
      },
      {
        id: "estimate",
        question: "Is this what I should pay people?",
        answer: ["It is an estimate from the award rates, not a payslip. Your payroll provider works out the final pay, tax and leave.", "It doesn't know about above award pay or your own workplace agreement."],
        also: "payslip accurate tax super",
      },
    ],
  },
  {
    id: "business",
    title: "Stores and managers",
    roles: TEAM,
    topics: [
      {
        id: "manager-access",
        question: "What can a manager do?",
        answer: ["Managers run the stores they're given: rosters, staff, requests and clock times.", "They can't add or change stores, or invite other managers.", "They can't approve their own time off or clock times, set their own pay details, paid leave or usual shifts, change their own shift once the day has passed, or unlock a week, unless the owner gives them admin access on the Managers page."],
        also: "permission role admin",
      },
      {
        id: "wage-target",
        question: "Can I set a weekly wage budget?",
        answer: ["Yes. On the Stores page, edit the store, open Wage target, notice and kiosk settings, and pick a wage budget or your expected sales.", "The Roster then shows how far each week's estimated cost is under or over, before super. With expected sales it shows wages as a share of them.", "It's only a guide. It never stops anyone being rostered, and managers can see it but not change it."],
        link: { to: "/stores", label: "Open Stores" },
        also: "budget sales percent labour cost target",
        roles: ["owner"],
      },
      {
        id: "manager-to-staff",
        question: "How do I change a manager to staff?",
        answer: ["On their card on the Managers page, press Change to staff. They keep the same sign in, shifts and clock times, and stop seeing the manager pages straight away.", "The button only shows for someone on a Staff list. For anyone else, add them on the Staff page first, or press Remove.", "Remove is different: it deletes their sign in, so they can't see their own shifts either."],
        link: { to: "/managers", label: "Open Managers" },
        also: "demote step down remove manager",
      },
      {
        id: "manager-invite-again",
        question: "A manager's invite ran out or never came",
        answer: ["Ask them to check their junk folder first.", "Then press Resend invite on their card on the Managers page. They get a new temporary password that lasts 7 days, and the old one stops working.", "Only the owner can do this."],
        link: { to: "/managers", label: "Open Managers" },
        also: "resend email temporary password expired",
      },
      {
        id: "pay-rate-changes",
        question: "Someone's birthday changes their pay rate. What do I do?",
        answer: ["Eebra changes its own costs on the day, so there is nothing to do here.", "Your payroll software may not. The Dashboard shows a line from a week before to a week after, with the old and new base rate, so you can update it there. For a casual it also gives the new rate with casual loading in it.", "It covers juniors' birthdays, six months in the job where the award pays more after it, and an apprenticeship starting, moving on or finishing.", "When an apprenticeship finishes, check the person's level in Staff. It decides their pay from then on."],
        link: { to: "/", label: "Open Dashboard" },
        also: "junior age apprentice increase payroll",
      },
      {
        id: "activity",
        question: "How do I see who changed something?",
        answer: ["The Activity page lists what owners and managers change, with who and when.", "Clock times also have a History of their own, and the roster has a Publish history."],
        link: { to: "/activity", label: "Open Activity" },
        also: "history log audit",
      },
      {
        id: "remove-store",
        question: "How do I remove a store?",
        answer: ["On the Stores page, press Remove on the store (on a phone, tap the store first). It disappears and its kiosks switch off.", "You can bring it back under Removed stores at the bottom of that page, or delete it for good there.", "A store people have clocked in at can only be deleted for good after 30 days."],
        link: { to: "/stores", label: "Open Stores" },
        roles: ["owner"],
        also: "delete close restore",
      },
      {
        id: "what-it-costs",
        billing: true,
        question: "What does Eebra cost, and when am I charged?",
        answer: ["The first 5 months are free. After that it's $59 a month per store, or $590 a year, with any number of staff.", "You're only charged if you choose a plan on the Billing page. If you don't, your account closes when the trial ends and you have 90 days to download your records.", "Choose a plan during the trial and you keep the free time you have left. The first payment is the day it ends."],
        link: { to: "/billing", label: "Open Billing" },
        roles: ["owner"],
        also: "price trial free pay money subscription charge gst",
      },
      {
        id: "change-card",
        billing: true,
        question: "How do I change my card or get a receipt?",
        answer: ["On the Billing page, press Change card or Open receipts. Both open a page run by Stripe, who look after our card payments. Your card number never reaches Eebra.", "If a payment didn't go through, change the card if you need to, then press Pay now. Everything keeps working while you fix it, until the date shown there."],
        link: { to: "/billing", label: "Open Billing" },
        roles: ["owner"],
        also: "invoice failed declined payment expired tax",
      },
      {
        id: "stop-plan",
        billing: true,
        question: "How do I stop my plan?",
        answer: ["On the Billing page, press Stop my plan. No more payments are taken, and Eebra keeps working until the time you've paid for runs out. Then your account closes.", "Changed your mind before then? Press Keep my plan on the same page.", "To change between monthly and yearly, press Change to yearly or Change to monthly. The new price starts at your next payment."],
        link: { to: "/billing", label: "Open Billing" },
        roles: ["owner"],
        also: "cancel subscription refund yearly monthly switch",
      },
      {
        id: "close-account",
        question: "How do I close my Eebra account?",
        answer: ["Open Settings, press Close account at the bottom, and follow the steps. Managers, staff and tablets stop straight away.", "For 90 days you can still sign in to download your records or open the account again. Then everything is deleted.", "Employers must make and keep employee records for 7 years (Fair Work Act 2009, section 535), so download a copy of each store first. Pay, leave balances and super come from your payroll provider."],
        link: { to: "/settings", label: "Open Settings" },
        roles: ["owner"],
        also: "delete cancel leave stop reopen trial",
      },
      {
        id: "download-records",
        question: "How do I download all my records?",
        answer: ["On the Records page, pick the store and a period, then press Download. You get one Excel file with a tab each for staff, former staff, clock times and every change to them, estimated wages, rosters, time off, availability, publish history and shifts. The 7 year checklist tab shows what the law says to keep.", "It works for a removed store too, so you can keep a copy before deleting it for good.", "Wages in it are Eebra's estimate. What you really paid, leave balances and super come from your payroll provider, such as Xero or MYOB. Kiosk PINs aren't in it, since nobody can read them back.", "The file holds birthdays, contact details and sick calls, so keep it somewhere safe."],
        link: { to: "/records", label: "Open Records" },
        roles: ["owner"],
        also: "export backup excel accountant fair work audit copy data",
      },
    ],
  },
  {
    id: "my-shifts",
    title: "Your shifts",
    roles: ["staff"],
    topics: [
      {
        id: "my-shifts",
        question: "Where are my shifts?",
        answer: ["On My shifts. They show once your manager publishes the roster. Days already gone this week are behind Show earlier days.", "Your breaks are listed under each shift. If a break moves, the new time shows here, and so does any note from your manager.", "If a week is empty, it may not be published yet. Ask your manager."],
        link: { to: "/my", label: "Open My shifts" },
        also: "roster when work",
      },
      {
        id: "my-change",
        question: "My shift changed. What does I agree mean?",
        answer: ["It tells your manager you're fine with the new times, and saves the date you said so.", "Not fine with it? Don't press it. Talk to your manager."],
        link: { to: "/my", label: "Open My shifts" },
      },
      {
        id: "my-hours",
        question: "The hours I worked look wrong",
        answer: ["My shifts shows the times you clocked, and says when a manager changed them.", "Paid can be a minute or two over the times shown, because part minutes are rounded your way.", "Only a manager can fix them, so tell yours what the times should be."],
        link: { to: "/my", label: "Open My shifts" },
        also: "pay clock",
      },
      {
        id: "my-calendar",
        question: "Can my shifts go in my phone's calendar?",
        answer: ["On My shifts, press Add my shifts to my calendar, then open the file. It has every published shift still to come.", "The calendar doesn't change by itself. If your roster changes, press it again and delete any shift you no longer have. My shifts always has the latest."],
        link: { to: "/my", label: "Open My shifts" },
        also: "ical google apple outlook sync",
      },
      {
        id: "my-bell",
        question: "How do I hear about news?",
        answer: ["The bell at the top shows a number when something new is about you: leave answered or cancelled, your roster out, a shift changed, a shift offered to you or your clock times changed.", "Tap it to read them. It keeps the last 30 days.", "Your phone doesn't buzz. You see the number when you open Eebra."],
        link: { to: "/my/notices", label: "Open Notifications" },
        also: "notification alert approved message",
      },
    ],
  },
  {
    id: "my-time-off",
    title: "Time off and availability",
    roles: ["staff"],
    topics: [
      {
        id: "my-offer",
        question: "I can't work a shift. What do I do?",
        answer: [
          "On My shifts, press Can't work it? Offer it under the shift, and pick one person or everyone who could work it.",
          "Eebra doesn't message them, so talk to them yourself too. When someone says yes, call your store and ask your manager to approve it.",
          "It stays your shift until a manager gives it to someone else. Then it moves off your shifts.",
          "Changed your mind? Press Keep my shift before that.",
          "Sick? Call your store now, don't wait for someone to take it. Call too if the shift is soon.",
        ],
        link: { to: "/my", label: "Open My shifts" },
        also: "swap trade give away cover",
      },
      {
        id: "my-ask-shift",
        question: "How do I get an extra shift?",
        answer: ["When a shift needs someone and you're free, it shows on My shifts under Shifts you can ask for.", "Press Ask for this shift. A manager picks who gets it, and it joins your shifts if that's you."],
        link: { to: "/my", label: "Open My shifts" },
        also: "more hours swap open pick up",
      },
      {
        id: "my-time-off",
        question: "How do I ask for time off?",
        answer: ["Open Time off, pick what it is and the days, and send it.", "Your manager approves it or not, and you'll see the answer on the same page."],
        link: { to: "/my/requests", label: "Open Time off" },
        also: "leave holiday annual sick",
      },
      {
        id: "my-availability",
        question: "How do I change the days I can work?",
        answer: ["Open Availability, set the hours for each day and when it starts, and send it.", "It counts once your manager approves it."],
        link: { to: "/my/availability", label: "Open Availability" },
      },
    ],
  },
  {
    id: "my-kiosk",
    title: "Clocking in",
    roles: ["staff"],
    topics: [
      {
        id: "my-clock-in",
        question: "How do I clock in?",
        answer: ["On the tablet at work, tap your name and type your PIN.", "Tap Start shift, and End shift when you finish. The tablet asks if you're sure, so press Yes.", "Tap Meal break or Rest break when it starts, and End break when you're back.", "If your manager planned your breaks, the tablet shows when they are.", "No internet? The tablet still keeps your time and sends it later. Tap once and press Yes, that's enough."],
        also: "kiosk start finish break confirm sure",
      },
      {
        id: "my-pin",
        question: "I forgot my PIN",
        answer: ["Choose a new one on the Settings page, under Your clock in PIN. Nobody can look up the old one.", "It works straight away, even if you're locked out after 5 wrong tries.", "No phone on you? Your manager can give you a new one too."],
        link: { to: "/settings", label: "Open Settings" },
        also: "locked change choose own new",
      },
    ],
  },
  {
    id: "account",
    title: "Your account",
    roles: ["owner", "manager", "staff"],
    topics: [
      {
        id: "password",
        question: "How do I change my password?",
        answer: ["Open Settings and press Change password.", "Signed out and can't remember it? Press Forgot password on the sign in page."],
        link: { to: "/settings", label: "Open Settings" },
        also: "reset login",
      },
      {
        id: "lost-phone",
        question: "I lost my phone",
        answer: ["Open Settings on another device and press Sign out everywhere.", "Then change your password."],
        link: { to: "/settings", label: "Open Settings" },
        also: "stolen security",
      },
      {
        id: "my-details",
        question: "What does Eebra keep about me?",
        answer: ["The privacy policy says what is kept, who can see it and for how long.", "To fix something, ask your manager, or email support below."],
        link: { to: "/privacy", label: "Read the privacy policy" },
        also: "privacy data personal details delete terms",
      },
      {
        id: "tips",
        question: "How do I turn off the tips?",
        answer: ["Open Settings and switch off Show tips. You can start them again there too."],
        link: { to: "/settings", label: "Open Settings" },
        also: "popup hints got it",
      },
    ],
  },
];

export function helpFor(role: HelpRole, xero = false, billing = false): HelpGroup[] {
  return HELP_GROUPS.filter((group) => group.roles.includes(role))
    .map((group) => ({ ...group, topics: group.topics.filter((topic) => (!topic.roles || topic.roles.includes(role)) && (topic.xero === undefined || topic.xero === xero) && (topic.billing === undefined || topic.billing === billing)) }))
    .filter((group) => group.topics.length > 0);
}

// Every word typed has to appear somewhere in the topic, in any order. Words that say nothing are skipped.
const FILLER = new Set(["a", "an", "the", "i", "do", "how", "my", "to", "is", "of", "in", "can", "what"]);
export function findTopics(groups: HelpGroup[], search: string): HelpGroup[] {
  const words = search.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== "" && !FILLER.has(word));
  if (words.length === 0) return groups;
  return groups
    .map((group) => ({
      ...group,
      topics: group.topics.filter((topic) => {
        const text = [group.title, topic.question, ...topic.answer, topic.also ?? ""].join(" ").toLowerCase();
        return words.every((word) => text.includes(word));
      }),
    }))
    .filter((group) => group.topics.length > 0);
}

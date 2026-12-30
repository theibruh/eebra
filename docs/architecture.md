# Eebra architecture

How Eebra fits together today, from the outside in, following the C4 levels: context, containers, components. GitHub renders the Mermaid blocks below.

Everything runs in AWS in `ap-southeast-2`, defined in `sst.config.ts` (SST v4). The dev stage and the live stage (`production`) are separate copies in separate accounts. See "Deploys to live" at the end.

## How the website loads

- Each page is a file of its own (`packages/web/src/lazy-pages.ts`), fetched when it is first opened. The page in the address starts loading before the sign in check (someone signed out gets the sign in page instead, or the landing page at `/`). About 2.5 seconds later the pages that person opens all day are fetched in the background, unless the phone is saving data. Staff pages and the kiosk never load award data.
- `components/PageLoader.tsx` keeps the last page up until the next is ready, says "Opening the page" when that takes over a quarter of a second, and shows a card with a way out when a file can't be fetched or a page breaks.
- **The kiosk without Wi-Fi:** the build lists the kiosk page's files in a `kiosk-files` tag in `index.html` (`vite.config.ts`), and `public/kiosk-sw.js` keeps every one of them. The build fails if the kiosk page isn't found, so the list can't go missing quietly.
- The fonts (Inter and Space Grotesk, open licence) are our own files in `packages/web/src/fonts`, so no visitor's browser asks Google for them. The two everyday ones are in the kiosk's kept files too, and the build adds their licences to `licences.txt`.
- All stylesheets are imported in one fixed order in `styles.ts`, so how pages are split never changes which rule wins. New ones go at the end. The landing page is the one exception: its styles load with the page, and every rule starts at `.landing`.

## The landing page and the working roster (29 Dec 2026)

`/` is the Dashboard for someone signed in and the landing page (`pages/LandingPage.tsx`) for everyone else. A wall tablet goes to its kiosk, and signing out from the Dashboard still ends on the sign in page. Prices, trial length, reminder days and the support address come from `@eebra/core`, so the page can't disagree with the app. The pictures in `src/pictures` are real screenshots of a made up cafe.

"Open the real roster" shows `try.html` in a frame: the app itself, with only the server pretend.

```
 BROWSER (nothing here reaches AWS)
+--------------------------+  (1) opens    +--------------------------------------+
| LandingPage.tsx          |-------------->| try.html in a frame                  |
| "3 things to fix" list   |               | made-up-browser.ts: own clock, own   |
|                          |<--------------|   storage, every request answered    |
+--------------------------+  (4) what is  | cafe.tsx: the real App, Roster page  |
                              fixed so far |        | (2) asks        ^ (3) answer |
                                           |        v                 |            |
                                           | cafe-server.ts + cafe-data.json      |
                                           +--------------------------------------+
```

1. The frame is only fetched when someone presses the button. "Start again" makes a new one.
2. The app asks for rosters and saves shifts as always. `made-up-browser.ts` catches every request, refuses other websites, and swaps `localStorage` and `sessionStorage` before the app loads, so someone really signed in to Eebra in the same browser isn't touched.
3. `cafe-server.ts` answers from what the real API once said about the cafe (`cafe-data.json`), keeps changes in memory, and uses `@eebra/core` for every rule. The Roster page fully works. Other pages open but don't save, and pages with nothing behind them say so.
4. After each answer it tells the landing page which of the three problems are fixed.

The cafe lives on 21 January 2027. When the API's answers change shape, `cafe-data.json` has to follow: the "landing page" journey fixes the week and publishes it, so a mismatch fails on GitHub.

## Request flow

```
 BROWSER                          AWS ap-southeast-2
+----------------------+   (1)   +----------------------+  (2)  +----------------------+
| React web app        |-------->| Cognito user pool    |------>| Post confirmation    |
| Amplify Auth [built] |<--------| [built]              |       | Lambda [built]       |
|                      | tokens  +----------------------+       +----------+-----------+
|                      |                    ^ (5)                          | (3)
| api-client.ts        |   (4)   +----------+-----------+  (6)  +----------v-----------+
| callApi + Bearer     |-------->| Function URL then    |------>| DynamoDB EebraTable  |
|                      |<--------| EebraApi Lambda      |<------| on demand [built]    |
+----------------------+  JSON   | Express [built]      |       +----------------------+
                                 +----------------------+
```

1. The browser signs up and signs in with Cognito through Amplify Auth and receives tokens.
2. When a signup is confirmed, Cognito runs the post confirmation Lambda.
3. That Lambda writes the new Org and its owner User to the table.
4. `api-client.ts` sends HTTPS JSON requests with the access token to the Lambda function URL, which runs the API Lambda.
5. `authGuard` checks the token signature against the user pool's public keys.
6. The API routes read and write the single DynamoDB table.
7. When an owner invites or removes a manager, the API Lambda also creates, reads or deletes that user in the Cognito user pool (see Manager invites below).

Both Lambdas write logs to CloudWatch with one week retention.

## Level 1: context

```mermaid
flowchart LR
  manager["Store owner or manager<br/>builds stores, staff, shifts and rosters"]
  eebra["Eebra<br/>roster and wage web app"]
  email["Cognito default email sender<br/>verification codes and manager invites"]

  manager -- "uses in a browser" --> eebra
  eebra -- "sends sign up codes and invites through" --> email
  email -- "verification code or temporary password" --> manager
```

## Level 2: containers

```mermaid
flowchart LR
  subgraph browser["Browser"]
    web["Web app<br/>React 19, Vite 8, React Router 7, Amplify Auth v6"]
  end

  subgraph aws["AWS ap-southeast-2, deployed by SST"]
    pool["Cognito user pool<br/>EebraAuth"]
    trigger["Lambda<br/>post confirmation trigger"]
    url["Lambda function URL<br/>cors off, Express handles CORS"]
    api["Lambda EebraApi<br/>Express 5 through serverless-http"]
    table[("DynamoDB EebraTable<br/>on demand, PK and SK, index gsi1")]
    logs["CloudWatch Logs<br/>1 week retention"]
  end

  web -- "1 sign up and sign in" --> pool
  pool -- "2 on confirmed signup" --> trigger
  trigger -- "3 write Org and User" --> table
  web -- "4 HTTPS JSON with Bearer access token" --> url
  url --> api
  api -- "5 verify token with pool keys" --> pool
  api -- "6 read and write items" --> table
  api -- "7 create, read and delete manager users" --> pool
  api --> logs
  trigger --> logs
```

## Level 3: components

### API Lambda

```mermaid
flowchart TB
  request["Request from the function URL"] --> handler["handler.ts<br/>serverless-http wrapper"]
  handler --> app["app.ts<br/>cors, JSON body, route mounts, error handler"]

  app --> health["/health<br/>no auth"]
  app --> guard["authGuard<br/>verify access token, find User by gsi1 SUB#sub"]

  guard --> me["/me<br/>caller profile"]
  guard --> account["/account<br/>owner only: close, reopen"]
  guard --> attention["/attention<br/>every store the caller can access:<br/>hours, staff, shifts from 3 weeks back<br/>to the week after next"]
  guard --> gate["requireStoreAccess<br/>owner or manager, store scope, store in caller org"]
  guard --> staffGate["staff.ts, staff-access-routes.ts<br/>requireStoreAccess"]
  guard --> owners["ownersOnly"]
  guard --> managers["/managers<br/>owner only: invite, list, change stores, remove"]
  managers -- "AdminCreateUser, AdminGetUser, AdminDeleteUser" --> pool["Cognito user pool"]

  gate --> templates["/stores/:storeId/shift-templates"]
  gate --> rosters["/stores/:storeId/rosters<br/>load a week with nearby weeks, assign and clear a cell,<br/>save wage ticks and sick calls on a shift, fill empty cells from standing shifts,<br/>publish (with a history record per publish), lock and unlock a week<br/>(locked weeks refuse every edit), list a week's publish history"]
  staffGate --> staff["/stores/:storeId/staff"]
  guard --> stores["/stores<br/>list: owners every store, managers their storeIds<br/>create, edit, remove, restore, delete for good: owners only"]
  owners -. "on create, edit, remove, restore, delete" .-> stores

  core["@eebra/core<br/>types, shift-math, roster-week, cover-check,<br/>standing-shifts, roster-cost, awards, constants"]
  templates -. "measureShift" .-> core
  rosters -. "measureShift, week dates, planStandingFill, publishedChanges, buildPublishHistoryEntry" .-> core
  staff -. "types" .-> core
  stores -. "types" .-> core
  attention -. "week dates" .-> core

  table[("EebraTable")]
  guard --> table
  gate --> table
  me --> table
  account --> table
  attention --> table
  templates --> table
  rosters --> table
  staff --> table
  stores --> table
  managers --> table
```

Store scoped mounts sit before `/stores` in `app.ts` so the owner only stores router does not catch their paths. The org always comes from `req.auth`, never from the client.

### Web app

```mermaid
flowchart TB
  main["main.tsx<br/>Amplify setup, router, SessionKeeper"] --> appRoutes["App.tsx<br/>MembersOnly and VisitorsOnly routes"]

  appRoutes --> authPages["LoginPage, SignupPage, ConfirmPage<br/>inside AuthShell"]
  appRoutes --> frame["AppFrame<br/>teal nav, phone bottom bar and drawer"]

  frame --> dashboard["DashboardPage<br/>Needs attention, a card per store"]
  frame --> storesPage["StoresPage"]
  frame --> staffPage["StaffPage"]
  frame --> shiftsPage["ShiftTemplatesPage"]
  frame --> rosterPage["RosterPage<br/>week grid on desktop, one day at a time on phones"]

  staffPage --> picker["StorePicker and useOwnerStores"]
  shiftsPage --> picker
  rosterPage --> picker

  authPages --> amplify["Amplify Auth<br/>Cognito sign in, sign up, tokens"]
  dashboard -. "collectAttention" .-> coreWeb["@eebra/core attention<br/>runs in the browser"]
  dashboard --> client["api-client.ts, split by subject in src/api<br/>callApi, one function per endpoint"]
  storesPage --> client
  picker --> client
  staffPage --> client
  shiftsPage --> client
  rosterPage --> client
  client -- "reads the access token" --> amplify
```

### Needs attention

The Dashboard makes **one** call, `GET /attention?today=YYYY-MM-DD`, instead of three per store. With the account's Lambda concurrency limit of 10, an owner with four stores would otherwise fire twelve calls at once and some would be throttled.

The route returns raw data for each store the caller can access (owners every store in the org, managers their `storeIds`): opening hours, week start day, award, staff, and every shift from three weeks before this week to the end of the week after next (one Query per store on the `ROSTER#` key range). It also sends this week and next week's roster status (draft, published or locked) and how many changes are not published yet, worked out with `publishedChanges` from the week headers in the same key range. It decides nothing. `collectAttention` in `@eebra/core` turns that into the list in the browser (rosters not published or with unpublished changes, cover gaps, hours over a limit, setup gaps, and the roster rule warnings from `checkRosterRules`, which need the three weeks of history), using the browser's own date, and is unit tested. Nothing is stored.

Per call it reads the caller's stores, then two Queries per store (staff, and one key range across both roster weeks). No new AWS resources.

### Manager invites

There are two fixed roles. An owner signs up and gets a new org. A manager is invited by an owner and only sees the stores the owner gives them.

```
 BROWSER                          AWS ap-southeast-2
+----------------------+   (1)   +----------------------+  (2)  +----------------------+
| Owner: Managers page |-------->| EebraApi /managers   |------>| Cognito user pool    |
| [new]                |<--------| [new]                |       | AdminCreateUser      |
+----------------------+  (5)    +----------+-----------+       +----------+-----------+
                                            | (4)                          | (3)
+----------------------+   (6)              v                              v
| Manager: sign in,    |-------> +----------------------+       +----------------------+
| choose password [new]|         | DynamoDB manager     |       | Invite email with a  |
| then every page      |-------->| USER# item           |       | temporary password   |
+----------------------+   (7)   +----------------------+       +----------------------+
```

1. The owner sends `POST /managers` with an email and the stores to give.
2. The API checks the caller is an owner and the stores are in the org, then asks Cognito to create the user with the email marked verified.
3. Cognito emails the temporary password itself, using the invite template in `sst.config.ts`.
4. The API writes a `USER#` item in the owner's org with `role` manager, the chosen `storeIds` and `userId` equal to the Cognito `sub`. If that write fails, the Cognito user is deleted again.
5. The API returns the new manager with status invited.
6. The manager signs in with the temporary password. Cognito asks for a new password, then issues tokens. The post confirmation Lambda does not run for invited users, so no new org is made.
7. From then on `authGuard` finds the `USER#` item by `sub` on every request, so store changes and removals apply straight away.

Resending an invite (26 Dec 2026): `POST /managers/:userId/invite` emails a new temporary password while the manager still hasn't chosen their own (409 after that, or when the email now belongs to another login).

Routes, all owner only: `GET /managers` (status invited or active, read from Cognito), `POST /managers`, `PATCH /managers/:userId` with `{ storeIds }`, and `DELETE /managers/:userId`. Delete removes the Cognito user first and then the `USER#` item, so a retry after a failure still finishes. An email that already has an Eebra account gets a 409, and an org can have up to 10 managers.

The API Lambda has one extra IAM permission for this, `AdminCreateUser`, `AdminGetUser` and `AdminDeleteUser` on this user pool only. No new AWS resources.

### Staff sign ins

A third role, `staff`. Owners (any store) and managers (their stores) invite a person on the Staff list from the Staff page. One login can cover a person's entries at several stores, and an owner or manager who also works shifts is linked to their entry with no second login.

```
 BROWSER                          AWS ap-southeast-2
+----------------------+   (1)   +-----------------------+  (2)  +----------------------+
| Manager: Staff page  |-------->| EebraApi POST .../    |------>| Cognito user pool    |
| "Invite to Eebra"    |<--------| staff/:id/access [new]|       | AdminGetUser, then   |
| [new]                |   (5)   +-----------+-----------+       | AdminCreateUser      |
+----------------------+                     | (4)               +----------+-----------+
                                             v                            | (3)
+----------------------+   (6)   +-----------------------+                v
| Sam: sign in, choose |-------->| One transaction:      |       +----------------------+
| password [built],    |         | USER# role staff,     |       | Invite email with a  |
| then My shifts [new] |         | STAFF# userId,        |       | temporary password   |
+----------+-----------+         | META count + 1 [new]  |       +----------------------+
           | (7) GET /me         +-----------------------+
           v
+----------------------------------------------+
| /me: org META for ownerEmail (one read),     |
| firstSignedInAt on the first visit, and the  |
| stores Sam works at [changing]               |
+----------------------------------------------+
```

1. The Staff page sends `POST /stores/:storeId/staff/:staffId/access` with `{ email }`. The staff gate checks an owner, or a manager of this store.
2. The API asks Cognito whether the email exists, and if so finds its `USER#` item through `gsi1`. `planStaffInvite` in `@eebra/core/staff-access` decides: create, link, resend, or refuse (another business, an unfinished sign up, someone else at this store, or already active).
3. For a new login, Cognito creates the user and emails the temporary password. Inviting again before the first sign in resends it (`MessageAction RESEND`).
4. One transaction writes the `USER#` item (`role` staff, `storeIds` empty, `staffLinks` `[{ storeId, staffId }]`), sets `userId` on the `STAFF#` item, adds 1 to `staffAccountCount` on the org `META` item (refused at 1,000, `STAFF_ACCOUNT_CEILING`) and saves the invite email as the contact email. If it fails, the Cognito user is deleted again. Linking an existing login appends to its `staffLinks` instead, locked on how many links were read, and sends no email.
5. The reply is `{ outcome: invited | linked | resent, staff }`, the person with their `access` `{ status: none | invited | active, email }`.
6. Sam signs in with the temporary password and chooses their own, as managers do.
7. `/me` reads the owner's email from the org `META` item (saved at sign up; older orgs fill it in on first use), records `firstSignedInAt` on the first visit (which makes the person active) and returns `staffPlaces`. In the web app, a staff login is sent from every owner and manager page to `/my`.

`DELETE /stores/:storeId/staff/:staffId/access` (always 204) takes the link off. When it was a staff login's last link, Cognito is deleted first, then the `USER#` item with the count going down by 1. Deleting a person from the Staff list removes their access first. Removing a manager clears their links. Staff are refused by every other route (403), as before.

Inviting a staff login's email as a manager (`POST /managers`) promotes it in one transaction: `role` becomes manager with the chosen `storeIds`, its `staffLinks` stay, the staff count goes down by 1, and no email is sent (the reply carries `promoted: true`). An email that is already a manager or the owner gets a 409.

No new AWS resources and no new IAM permissions: it reuses `AdminCreateUser`, `AdminGetUser` and `AdminDeleteUser`. Cognito is free up to 10,000 monthly active users per account; its default sender allows about 50 emails a day until SES (Ticket 11).

### Standing shifts

Each staff member can have a usual week: a shift template for each weekday, or none. A roster week is only filled from it when someone presses "Fill the week" and picks Standing shifts. Loading a week never writes anything.

```
 BROWSER                              AWS ap-southeast-2
+--------------------------+  (1)   +---------------------------+  (2)  +----------------------+
| Staff page               |------->| EebraApi PATCH staff      |------>| DynamoDB STAFF# item |
| Standing shifts tab [new]|<-------| [changing]                |       | standingShifts [new] |
+--------------------------+        +---------------------------+       +----------+-----------+
                                                                                   | (4)
+--------------------------+  (3)   +---------------------------+                  v
| Roster page              |------->| EebraApi POST .../fill    |------> reads staff, templates,
| Fill button [new]        |<-------| [new]                     |        the week's shifts, then
+--------------------------+  (6)   +-------------+-------------+        writes the empty cells
                                                  | (5)
                                                  v
                                    +---------------------------+
                                    | @eebra/core               |
                                    | planStandingFill [new]    |
                                    +---------------------------+
```

1. Picking a cell on the Standing shifts tab sends `PATCH /stores/:storeId/staff/:staffId` with only the changed days, such as `{ standingShifts: { "3": "<templateId>" } }`.
2. The API checks the template is in the store, merges the days into the saved week and writes it, only if nobody changed the person since it read them (409 otherwise).
3. The Roster page sends `POST /stores/:storeId/rosters/:weekStart/fill` with the browser's `today`.
4. The API reads the store's staff, shift templates, the roster from three weeks before to the week after (for the roster rules), and the time off and availability touching the week or the morning after it. Five Queries. The week load uses the same reader (`readWeekAndAround`), so the browser and the fill always plan from the same things.
5. `planStandingFill` decides what to add, from tomorrow on, a person at a time in date order. Who may work what comes from `@eebra/core/roster-placement` (`placementBlock`, `personRules`, `rulesAddedBy`), the same code Suggest cheapest roster uses, so the two never disagree. Skip reasons (`reason`, with `detail` in plain words for the last two): `past`, `closed`, `filled`, `today`, `templateRemoved`, `dayOff`, `timeOff`, `timeOffWaiting` (asked, not answered yet), `outsideAvailability`, `overlap` (another of their own shifts), `maxHours`, `rosterRule` (a must fix roster rule newly broken or made worse, this week or next). A shift past midnight also needs the next day free. The Roster page runs the same plan in the browser, so the banner says how many it will skip and "See who and why" lists each one before the button is pressed; the banner stays on screen greyed with "Nothing to fill" when there is nothing to add.
6. The API writes each new shift with a check that the cell is still empty, ten at a time, and returns what was added and what was skipped and why.
7. The Standing shifts tab loads `GET /stores/:storeId/availability` and marks each usual shift outside the approved availability in force today, or outside an approved change that starts later (`standingAvailabilityNotes`). Red for Restaurant and Hospitality part timers, amber for everyone else.

No new AWS resources. A fill is one Lambda run with at most one write per person per day.

**Copying last week (26 Dec 2026).** The same button and route: `{ today, from: "lastWeek" }` (missing `from` means `"standing"`). `planLastWeekCopy` turns the week before into a pattern per person and runs `planStandingFill` on it, so the skips and reasons are the same, plus `wasCover` (a shift taken for someone away, not copied; the away person's own shift is) and `leftStaff`. A saved shift goes in by template, with the times it has now. A one-off shift, or one changed by hand, goes in exactly as it was (27 Dec 2026). A note is not copied. The preview runs in the browser from `nearbyShifts`, which carry `templateId` and `coversStaffId`.

**Printing (26 Dec 2026).** `components/RosterPrint.tsx` holds a hidden page that replaces everything else on paper: names, days and times only. It prints the published copy once there is one, so the wall matches what staff see, and says Draft before that. Browser only, nothing stored.

### Roster wage costs

The Roster page shows an estimated wage cost per shift, person, day and week. The cost is worked out in the browser by `costRosterWeek` in `@eebra/core/roster-cost`, which hands each person's week to the wage engine. Nothing about money is stored.

```
 BROWSER                              AWS ap-southeast-2
+--------------------------+  (1)   +---------------------------+  (2)  +----------------------+
| Roster page              |------->| EebraApi GET week         |------>| DynamoDB ROSTER#     |
| costRosterWeek [new]     |<-------| [changing]                |<------| items [built]        |
|                          |  (3)   +---------------------------+       | ticks [new]          |
|                          |  (4)   +---------------------------+  (5)  |                      |
| tick boxes [new]         |------->| EebraApi PATCH shift      |------>|                      |
+--------------------------+<-------| [new]                     |       +----------------------+
                                    +---------------------------+
```

1. The Roster page asks for a week with `GET /stores/:storeId/rosters/:weekStart`, as before.
2. The API runs one Query over the week keys from three weeks before to the week after (`SK BETWEEN "ROSTER#<start minus 21 days>" AND "ROSTER#<start plus 7 days>#~"`). Before, it ran two Queries (the week, and the day before).
3. The answer keeps `shifts` and `previousOvernight` and adds `nearbyShifts`: every other shift in that range, with only times, break and ticks. The browser costs the week with them, because the rest check, the 6th day rule and roster cycles of up to 4 weeks look at nearby weeks.
4. Ticking "extra hours agreed in writing" (part time) or "no school today" (school student) sends `PATCH /stores/:storeId/rosters/:weekStart/shifts/:date/:staffId` with `{ updatedAt, extraHoursAgreed?, noSchoolToday? }`.
5. The API updates the shift only if its `updatedAt` still matches (409 if it changed, 404 if the cell is empty). Assigning a shift writes a fresh record, so the ticks clear.

No new AWS resources. A week load reads about five weeks of shift items instead of one, still a single Lambda run.

### Roster lifecycle

Each roster week is a draft, published or locked. A draft is never shown to staff. Publishing saves a copy of every shift on the week header, and that copy is what staff will see in the staff portal. Managers can keep editing a published week; the edits are "unpublished changes" until someone presses Publish changes, which saves a fresh copy. A locked week refuses every edit until an owner unlocks it, which puts it back to published. A published week never goes back to draft, because staff may have seen it.

```
 BROWSER                              AWS ap-southeast-2
+--------------------------+  (1)   +---------------------------+  (2)  +-----------------------+
| Roster page              |------->| EebraApi assign, clear,   |------>| ROSTER#<week> header  |
| assign, clear, tick, fill|<-------| tick, fill [changing]     |       | status draft,         |
|                          |        | refused when locked       |       | published, locked     |
|                          |  (3)   +---------------------------+  (4)  | published copy [new]  |
| Publish, Lock [step 2]   |------->| POST publish, lock,       |------>| lockedAt [new]        |
|                          |<-------| unlock [new]              |       +-----------------------+
+--------------------------+  (5)   +-------------+-------------+
                                                  | (6)
                                    +-------------v-------------+
                                    | @eebra/core               |
                                    | publishedChanges [new]    |
                                    +---------------------------+
```

1. The Roster page assigns, clears, ticks and fills shifts as before.
2. Each of those writes checks the week header in the same DynamoDB transaction and is refused with 409 when the week is locked. Assigning, clearing and filling also move the header's `updatedAt`. Ticks don't, because they change the wage estimate, not what staff see.
3. `POST /stores/:storeId/rosters/:weekStart/publish` with `{ updatedAt }` (the header's `updatedAt` as the browser loaded it, or null for a week never started), `POST .../lock` and `POST .../unlock` (no body).
4. Publish saves `published` `{ at, byUserId, byEmail, shifts }` on the header, only if `updatedAt` still matches (409 otherwise), so nobody publishes a roster they haven't seen. Lock takes `{ today }` (the browser's date, within a day of the server's) and is refused for a draft, while there are unpublished changes, and until the week's last day has passed, so sick calls and replacements can still be recorded while the week runs. Unlock is owners only and puts the week back to published.
5. The Roster page shows a status bar above the grid (`components/RosterStatusBar.tsx`). Publish loads the week again first and shows exactly what will go out, so it always sends a fresh `updatedAt`. A locked week switches off its cells, ticks and Fill. The week GET and the three routes return `status`, `updatedAt`, `published`, `lockedAt` and `lockedByEmail`.
6. `publishedChanges` compares the published copy with the week's shifts (added, removed, changed), and `shortNoticeChanges` picks the ones under 7 days away, which the awards say need 7 days' notice or the person's agreement. The lock route uses the first; the Roster page will use both.

No new AWS resources. The header grows by about 120 bytes per published shift (DynamoDB's item limit is 400 KB, publish is refused past 2,000 shifts). Edits are now transactions, which cost two write units instead of one, a fraction of a cent.

### Publish history

The header only keeps the latest published copy, so each publish also writes a history record that is never changed afterwards: when, who, and what changed since the last publish (old and new times per person). The staff portal (Ticket 7B) will list these as a person's "Changes", and the roster change notices (Ticket 8) will use them.

```
 BROWSER                              AWS ap-southeast-2
+--------------------------+  (1)   +---------------------------+  (2)  +---------------------------+
| Roster page              |------->| POST .../publish          |------>| ROSTER#<week> header      |
| status box: Publish      |<-------| [changing]                |       | published copy [built]    |
|                          |        | one transaction:          |  (2)  +---------------------------+
|                          |        | header + history record   |------>| PUBLISH#<week>#<at> [new] |
|                          |  (4)   +---------------------------+       | when, who, changes, names |
| status box: History      |------->| GET .../history [new]     |------>|                           |
| list, expand a publish   |<-------| newest first, 10 a page   |  (5)  +---------------------------+
| [new]                    |        +-------------+-------------+
+--------------------------+                      | (3)
                                    +-------------v-------------+
                                    | @eebra/core               |
                                    | buildPublishHistoryEntry  |
                                    | publishHistorySummary     |
                                    | [new]                     |
                                    +---------------------------+
```

1. Publish works as before: the browser sends the week's `updatedAt` as it loaded it.
2. The header update and a new `PUBLISH#<weekStart>#<at>` record go in one DynamoDB transaction, so they land together or not at all. A refused publish (week changed, locked, or another publish in the same millisecond) leaves no record.
3. `buildPublishHistoryEntry` compares the previous published copy with the shifts going out. A first publish records only the shift count. A later one records each change (added, removed, changed, with old and new times), capped at 300 per record so it always fits in one item, plus the true count. Names of the people in the changes are copied from the staff records at that moment, so someone removed later still reads by name.
4. `GET /stores/:storeId/rosters/:weekStart/history` returns `{ entries, nextBefore }`, newest first, 10 at a time. `?before=<at>` gives the older ones. Owners and managers can read it.
5. The Roster status box has a History link that lists the publishes ("20 Dec, 3:04 pm by owner@example.com: 2 changes") and opens each one to its changes.

The key starts with `PUBLISH#`, not `ROSTER#`, on purpose: the week load, the Dashboard's `/attention`, the week start day lock and the staff page all read `ROSTER#` key ranges, and none of them should see history. Deleting a store for good removes it with everything else in the partition.

No new AWS resources. Each publish writes one extra item of usually under 2 KB (at most about 190 KB), a fraction of a cent. Reading history is one Query of up to 11 items.

### Sick calls and replacements

When someone can't come in, the manager marks their shift instead of deleting it, so the roster keeps a record of who was meant to work, why they didn't, and who covered.

```
 BROWSER (Roster page)                    AWS (EebraApi Lambda)                  DynamoDB
+------------------------------+       +------------------------------+       +---------------------------+
| tap Sam's shift,             |  (1)  | PATCH shift                  |  (2)  | Sam's shift item          |
| "Called in sick..."          |------>| { updatedAt, absence }       |------>|  absence [new]            |
| reason, note, paid tick      |       | locked week refused          |       |  { reason, note,          |
|                              |       +------------------------------+       |    paidLeave, recordedAt, |
| "Who's covering?" pick Alex  |  (3)  | PUT Alex's cell              |  (4)  |    recordedByEmail }      |
|                              |------>| { coversStaffId }            |------>| Alex's shift item         |
|                              |       | cell empty + Sam absent,     |       |  coversStaffId [new]      |
|                              |       | checked in one transaction   |       +---------------------------+
| costRosterWeek [changing]    |  (5)  |                              |
| leave at base rate, cover,   |<------| week GET returns absence and |
| hours and rules skip absent  |       | coversStaffId [changing]     |
+------------------------------+       +------------------------------+
```

1. Picking "Called in sick..." in the shift picker opens a box under the grid: reason (sick, caring for family, didn't show up, other), an optional note of at most 100 characters ("No medical details needed") and, for full and part timers, a paid leave tick.
2. `PATCH /stores/:storeId/rosters/:weekStart/shifts/:date/:staffId` with `{ updatedAt, absence }` saves it on the shift, only if `updatedAt` still matches. The server adds who recorded it and when. `absence: null` undoes it. A sick call doesn't move the week's `updatedAt`, so it is not a roster change needing a publish, and a locked week refuses it like any edit.
3. "Who's covering?" lists people with nothing on that day. Picking one sends `PUT` for their cell with the absent shift's template and `coversStaffId`.
4. The transaction checks that the cell is still empty and that the covered shift is still marked absent (409 otherwise). The cover shift is a normal shift, so it shows as a change in the next publish and in the notice box. `PATCH` with `coversStaffId: null` removes the link only.
5. In the browser an absent shift drops out of the cover check, weekly hours, roster rules and the Dashboard. The wage estimate costs it as personal leave: the base rate (no casual loading, penalties or overtime) for the shift's ordinary hours, plus super. Casuals, no shows and leave marked unpaid cost nothing, except that a permanent worker off on a public holiday is still paid for it. Rules and sources in `packages/core/src/awards/sources.md` ("Personal leave on a rostered shift").

No new AWS resources and no new routes. Two optional fields on an existing item.

## Staff requests, availability and notice policies (Ticket 7B pushes 4 and 5)

Agreed 20 Dec 2026. No new AWS resources: everything is new items in the existing table and new routes on the existing `EebraApi` Lambda. Cost is a fraction of a cent per request, capped by the account Lambda limit of 10.

```
BROWSER                                              AWS (ap-southeast-2)
-------                                              --------------------
Staff phone/tablet                                   Cognito  (sign in, unchanged)            [built]
 1 My requests: submit, see, cancel   ----------->   EebraApi Lambda (Express)                 [changing]
 2 My availability: propose a change  ----------->    3 /my/... routes: staff only, store and
                                                         person come from their staffLinks,
                                                         never from the client                 [new]
Manager / owner browser                               4 /stores/:storeId/... routes:
 5 Requests inbox: approve, reject,   ----------->       requireStoreAccess                    [new]
   override with a reason                             6 notice check: checkNotice in
 6 Roster grid: blocked cells, warns                     @eebra/core/store-policies            [built]
   outside availability                                DynamoDB single table                    [changing]
 7 Store form: three notice numbers   ----------->      STORE#<id> / REQUEST#<start>#<id>      [new]
                                                        STORE#<id> / AVAIL#<staff>#<from>      [new]
                                                        ORG#<org> / STORE#<id> .policies       [built]
```

- 1 and 2: staff only see and change their own items. A staff login is refused on every store route.
- 3: a request carries `storeId` and `staffId`; the server checks the pair is in the caller's `staffLinks`.
- 6: `checkNotice` counts calendar days from the day asked to the first day affected. Sick and carer's leave has no notice rule.
- A request inside the notice days is still accepted and flagged `short notice`. Only an owner or manager can approve it, and must give a reason. The approval saves `override: { reason, byUserId, byEmail, at, daysRequired, daysGiven }` on the request. Requests are never edited in place after a decision and never deleted (record expiry, security backlog item 25).

```mermaid
flowchart LR
  Staff[Staff phone or tablet] -->|submit, cancel| MyRoutes[/my routes/]
  MyRoutes -->|checkNotice| Policies[(Store policies)]
  MyRoutes --> Requests[(REQUEST items)]
  Manager[Owner or manager] -->|approve, reject, override with reason| StoreRoutes[/stores routes/]
  StoreRoutes --> Requests
  Requests -->|approved days block cells| Roster[Roster grid]
  Avail[(AVAIL items)] -->|outside availability warning| Roster
```

## My roster and agreeing to changes (Ticket 7B push 3, 24 Dec 2026)

A staff login (or an owner or manager who is on a Staff list) sees their own published shifts and the changes made to them, and can agree to each change. Everything comes from the links on their own login; the browser only sends today's date.

- `GET /my/roster?today=YYYY-MM-DD`: for every store the login is linked to (the Staff list entry must still exist and still point at this login), the week holding today, two weeks back and six ahead, in that store's own week start day. Each week reads its `ROSTER#<weekStart>` header only (one GetItem a week), and only the `published` copy, never the draft shifts, so unpublished edits never reach staff. Draft weeks are left out. One Query reads the store's `PUBLISH#` history records for those weeks and one Query its `AGREE#` records. Returns `places`, `weeks` (the person's own published shifts with paid minutes, and `away: true` on one the manager recorded them as not working, read with one BatchGetItem of those exact shifts and never the reason or note, or because they have that day approved off, which adds `dayOff: true`) and `changes` (newest publish first, at most 100, each with before and after, `current`, `agreedAt` and `cannotAgree`: `dayPassed`, `replaced` or `ownLeave`, when they have that day approved off).
- `POST /my/roster/agreements` `{ storeId, weekStart, publishAt, date, today }`: the person agrees to the change to their own shift on `date` in the publish at `publishAt`. Refused (404) when the change isn't theirs or doesn't exist, (409) when the day has passed, a later publish replaced it, or they have approved time off that day. Written with `attribute_not_exists`, never changed or deleted; agreeing again returns the first agreement (200).
- `GET /stores/:storeId/rosters/:weekStart/history` now adds `agreements` to each entry, a map of `"date|staffId"` to when that person agreed, shown as "Agreed by Sam on 24 Dec" in the Publish history.

```mermaid
flowchart LR
  Staff[Staff phone] -->|1 GET /my/roster?today| MyRoster[/my/roster/]
  MyRoster -->|2 staffLinks from the login| User[(USER item)]
  MyRoster -->|3 published copy only| Header[(ROSTER week header)]
  MyRoster -->|4 their changes| History[(PUBLISH history)]
  MyRoster -->|5 already agreed| Agree[(AGREE items)]
  Staff -->|6 I agree to this change| Agreements[/my/roster/agreements/]
  Agreements -->|conditional put, never changed| Agree
  Manager[Owner or manager] -->|7 Publish history| HistoryRoute[/rosters/:week/history/]
  HistoryRoute --> History
  HistoryRoute -->|who agreed| Agree
```

## First time help (Ticket 10C, 24 Dec 2026)

Tips that wait for "Got it" the first time and come back later as a 4 second reminder, and an owner's Get started checklist on the Dashboard. What a person has seen lives on their own login, so it follows them from phone to computer. No new AWS resources; one small write per dismissed tip.

- `USER#` item gains `seenTips`: a list of tip ids, only ids from `TIP_IDS` in `@eebra/core/first-time-help` (about a dozen), so it can never grow past that. Missing means nothing seen. `authGuard` reads it into `req.auth.seenTips` (unknown ids dropped) and `GET /me` returns it.
- `POST /me/seen-tips` `{ tipId }`, every role (owner, manager, staff), changes only the caller's own record (keys from `req.auth`). Unknown id or any other key 400. Always 204: `SET seenTips = list_append(if_not_exists(seenTips, :none), :tip)` with `attribute_exists(PK) AND (attribute_not_exists(seenTips) OR NOT contains(seenTips, :tipId))`, so two tabs or a retry add it once; no write at all when the sign in already shows it.
- `GET /attention` also sends `payChanges` (`payChangesAround` in `@eebra/core/pay-changes`: juniors' birthdays, six months in the job and apprenticeship stages that move a base rate, a week either side of today, worked out on the server so the Dashboard never loads award data) and `standingMinutes` per person, for the part timer at 38 hours line. One more Query per store (`TEMPLATE#`).
- `GET /attention` adds `setup { hasShiftTemplates, hasPublished }` per store, only for an owner who has not seen `gettingStarted` yet: two `Limit 1` key only Queries per store (`TEMPLATE#`, `PUBLISH#`), plus any non draft week header already in the window it reads. The checklist (`gettingStartedSteps`, pure, in the browser) ticks each step off from that and the store data. Finishing or hiding it marks `gettingStarted` seen, and the facts stop being read.
- Reminders (25 Dec 2026): `usePageTip` wraps `useFirstTip` on every page with tips. Once a tip was seen it comes back on a later visit as a small corner reminder that leaves after 4 seconds (resting the mouse on it or tapping it keeps it): at most one each time a page opens, and not again once it has run its 4 seconds until the app is loaded again. The Dashboard checklist never comes back by itself.
- `PATCH /me/settings` `{ showTips?, homeStoreId?, restartTips?: true }`, every role, changes only the caller's own record. `showTips` false hides every tip, `homeStoreId` is the store the store pages open on until another is picked (a live store the caller runs, else 404; null for the first by name). The picked one is kept in the browser tab only (`store-in-hand.ts`), so every page stays on it, `restartTips` empties `seenTips`. Both settings come back on `/me`. The `/settings` page also changes the password and signs out every device, straight with Cognito.
- Web: `useFirstTip(profile, candidates)` shows at most one tip per page; "Got it" hides it at once, saves it on the account, and keeps a per person copy in the browser in case the save fails (offline). The old per browser keys (`eebra.tip.sickCall`, `eebra.tip.staffTap`, `eebra.tip.agreeChange`) are copied onto the account once and then removed.

```mermaid
flowchart LR
  Browser[Any signed in page] -->|1 GET /me| Me[/me/]
  Me -->|seenTips| User[(USER item)]
  Browser -->|2 Got it: POST /me/seen-tips| Seen[/me/seen-tips/]
  Seen -->|conditional list_append, own record only| User
  Settings[Settings page] -->|PATCH /me/settings| Mine[/me/settings/]
  Mine -->|showTips, homeStoreId, seenTips emptied| User
  Dashboard[Owner Dashboard] -->|3 GET /attention| Attention[/attention/]
  Attention -->|setup facts until gettingStarted is seen| Store[(STORE partition: TEMPLATE, PUBLISH, ROSTER)]
```

## Kiosk clock in: devices and PINs (Ticket 8 part A, 24 Dec 2026)

A wall tablet becomes a kiosk for one store. It never holds a person's sign in: it has its own long random key, and it can only reach the `/kiosk` routes of that store. Staff tap their name, then type their PIN. No new AWS resources; a few reads per kiosk tap.

- Turning it on: an owner or manager of the store opens the Kiosk page (`/kiosks`) on the tablet itself, step 2 "Turn this tablet into a kiosk". `POST /stores/:storeId/kiosks` `{ label }` saves a `KIOSK#<deviceId>` item and returns the key once (`ek1.<storeId>.<deviceId>.<secret>`, 32 random bytes, `Cache-Control: no-store`). Only a SHA-256 of the secret is stored (a 256 bit random secret can't be guessed, so a slow hash would only slow every tap). The tablet keeps the key in `localStorage` (`eebra.kioskKey`), signs the manager out and opens `/kiosk`. At most 10 kiosks switched on per store, 50 ever.
- Every `/kiosk` request sends `X-Eebra-Kiosk: <key>`. `kioskGuard` parses it, reads the `KIOSK#` item with a consistent read, compares the hash in constant time, refuses a switched off kiosk or a deleted store (401), and takes the org and store from the saved item, never from the request. Cognito tokens are ignored on `/kiosk`, and the kiosk header is ignored everywhere else. The key is never logged. The last used time is written at most every 5 minutes, best effort.
- `GET /stores/:storeId/kiosks` lists them (never the key or hash); `POST .../kiosks/:deviceId/revoke` switches one off for good (the first time and name are kept). Removing a store switches all its kiosks off.
- PINs: `PUT /stores/:storeId/pins/:staffId` `{ pin }` (4 to 6 digits; no repeated digits, runs, common picks or years) or `{ generate: true }` (a random 6 digit PIN, returned once), `DELETE` clears, `GET /stores/:storeId/pins` lists who has one (`staffId`, `setAt`, `setByEmail`). Saved as `PIN#<staffId>` apart from the Staff list entry, hashed with scrypt (N 2^14, r 8, p 1, 16 byte salt), never returned. PINs need not be unique: the kiosk asks for the name first, so each try is one scrypt check. Deleting the person deletes the PIN in the same transaction. A person in two stores has a PIN per store.
- Choosing your own PIN (26 Dec 2026, Settings page): `GET /my/pins` `{ places: [{ storeId, storeName, pin: { setAt, setByYou, setByEmail } or null }] }` and `PUT /my/pins/:storeId` `{ pin }`, for any login on a store's Staff list, its own entry only (checked again as it saves). Same rules and banned PINs as a manager's, same `writePin`, same line in the activity history. The old PIN isn't asked for, since the password already proved who they are, and a new one lifts a lockout just as a manager's does. A PIN is never sent back.
- `GET /kiosk/me`: store name, time zone (worked out from the state by `storeTimeZone` in `@eebra/core/kiosk`), kiosk name, and the people with a PIN as first name and last initial. `POST /kiosk/check-pin` `{ staffId, pin }`: 200 `{ staffId, displayName }`, 403 `wrongPin` with `triesLeft`, 423 `personLocked`, `personHeld` or `kioskLocked`, 404 `noPin`, 409 `busy`. Each try is counted before the PIN is checked (conditional on a version number), so tries sent at once all count; a right PIN gives the try back. A person locks for 15 minutes after 5 wrong tries in an hour, and after 3 locks in a day until a new PIN is set, by a manager or by the person in their Settings. A kiosk pauses for 15 minutes after 20 wrong tries in 15 minutes. `checkKioskPin` is shared with the clock routes (part B).

```mermaid
flowchart LR
  subgraph Tablet[Wall tablet]
    Manager[Manager signed in, Kiosk page] -->|1 POST /stores/:id/kiosks| Kiosks
    KioskPage[kiosk page, key in localStorage] -->|3 X-Eebra-Kiosk key| Guard
  end
  Kiosks[/stores/:id/kiosks/] -->|2 KIOSK item, SHA-256 of secret| Table[(STORE partition)]
  Guard[kioskGuard] -->|consistent read, constant time compare| Table
  Guard --> KioskRoutes[/kiosk/me and /kiosk/check-pin/]
  KioskRoutes -->|PIN item, scrypt, lockout| Table
  StaffPage[Staff page] -->|4 PUT /stores/:id/pins/:staffId| Pins[/stores/:id/pins/]
  Pins -->|PIN item| Table
```

## Kiosk clock in: clocking in, breaks and clock out (Ticket 8 part B, 24 Dec 2026)

Staff tap their name, type their PIN, then one of four slots: Start shift, Meal break, Rest break, End shift. Every tap sends the PIN again (no session on the tablet) and runs `checkKioskPin`, so the wrong PIN lockout covers these routes too. The time saved is always the server's UTC time, to the millisecond, never rounded and never sent by the tablet. No new AWS resources: a clock in is about 6 reads and one 4 item transaction.

```mermaid
flowchart LR
  subgraph Tablet[Wall tablet, /kiosk page]
    Names[1 tap your name] --> Pad[2 PIN pad]
    Pad --> Actions[4 start, meal, rest, end]
    Actions --> Done[6 confirmation with Eebra's time, back to the names]
  end
  Pad -->|3 POST /kiosk/status staffId, pin| Status[/kiosk/status/]
  Actions -->|5 POST /kiosk/clock staffId, pin, action| Clock[/kiosk/clock/]
  Status --> Guard[kioskGuard and checkKioskPin]
  Clock --> Guard
  Guard -->|OPENTIME pointer, TIME record, nearby roster shifts| Table[(STORE partition)]
  Clock -->|clock in: one transaction, staff and kiosk checked, pointer and record put only if new| Table
```

- `action` is `clockIn`, `mealStart`, `restStart`, `breakEnd` or `clockOut`. The status `shift` also carries `unpaidBreakMinutes`, `startAt` and `endAt`, for the bar of the day.
- `POST /kiosk/status` `{ staffId, pin }` returns `displayName`, `state` (`out`, `in`, `onBreak`), `allowedActions`, the open record's summary, the rostered shift a clock in now would belong to, `missedClockOut` words when a forgotten record was just closed, `laterToday` (a shift later the same day that is still too far off to match, so the tablet can name its time; only one they were told about, and never on an approved day off), and `serverTime`. `POST /kiosk/clock` `{ staffId, pin, action }` returns 201 (clock in) or 200 with `at`, `localTime`, the new `state` and the record summary. Refusals: 409 `alreadyIn`, `notIn`, `alreadyOnBreak`, `notOnBreak`, `tooManyBreaks` (4 breaks a shift), `alreadyOut` (a second Clock out tap within 10 minutes), `missedClockOut`, `busy` (with the fresh state), `noTimeZone` (the store has no state; checked before the PIN so no try is counted); plus the PIN answers of `/kiosk/check-pin`. Bad bodies are 400 before the PIN is checked.
- One open record per person per store: clock in writes `OPENTIME#<staffId>` (only if none exists) and the `TIME#` record in one transaction that also checks the person is still on the Staff list and the kiosk still switched on, so two taps at once (even on two kiosks) open one record. Breaks are conditional updates on the record's `version`; clock out updates the record and deletes the pointer in one transaction. Clock out while on a break ends the break at the same moment.
- The store's state (and Broken Hill) fixes its time zone, and every clock record is read in it, so once any `TIME#` record exists a store PATCH that would change the zone is refused (409, like the week start day). A change within the same zone (NSW to ACT, or the award) still goes through.
- The rostered shift: the person's shifts on the store dates yesterday, today and tomorrow (in the store's time zone from its state) are read from the roster (`rosterCandidateFor`): in a published or locked week the published copy's times win, since that is what staff were told (a draft edit not yet published doesn't move them); the draft still decides a sick call on the day and a shift added after publishing with no published copy (a same day cover shift counts). A week never published uses its draft. A clock in belongs to the shift that starts within 3 hours and hasn't finished, nearest start first. A shift marked as a sick call never matches. Real start and finish come from `utcFromLocal`, so a night shift across a daylight saving change is an hour longer or shorter in real time. On the night clocks go back, a time inside the repeated hour reads as its first instance.
- Flags for a manager (`needsDecision`, read by part C's inbox): `earlyStart` when the clock in is more than the store's window before the rostered start, `lateFinish` the same after the rostered finish, `unrostered` when no shift matched, `missingClockOut` when a record was closed with no clock out. Inside the window the real times are paid. The window and overstay minutes are copied onto the record at clock in.
- Forgotten clock out: a record still open 16 hours after its clock in is closed on the person's next tap as `status: noClockOut` with `outAt` null (no finish time guessed) and `missingClockOut`, and the kiosk says so. Deleting a person who is clocked in closes their record the same way in the delete's transaction.
- Store `kioskSettings` `{ earlyLateWindowMinutes 0 to 60, overstayMinutes 5 to 240 }`, default 10 and 10, on store POST and PATCH (owners only, merged, locked on `updatedAt`), always returned with defaults. Managers see the window on the Stores table.
- A store with any `TIME#` record can only be deleted for good 30 days after it was removed, since clock records are time and wage records (see "Removing a store").
- A person may clock out mid shift and back in; the second record matches the same rostered shift. Part D must allow several records against one roster shift.
- Kiosk page (`/kiosk`, `packages/web/src/kiosk`): a teal panel that never changes (logo, Eebra's clock with seconds, date, "Brisbane time", store) beside the task side (under it when upright). Names (search and first letters past 12 people, with each person's times under them, see "Times under the names and the staff bell"), PIN pad, the person's day and four fixed slots, each asking "are you sure" before it saves, a saved screen. Back to the names after 8 seconds (saved) or 20 seconds with no taps. See "Meal and rest breaks, and setting up a kiosk" below.

## Times under the names and the staff bell (28 Dec 2026)

```mermaid
flowchart LR
  Tablet[Clock in tablet] -->|1 GET /kiosk/me with its key| KioskMe[/kiosk/me/]
  KioskMe -->|2 today's shifts, open records, away days| Table[(DynamoDB table)]
  KioskMe -->|3 a day for each name| Tablet
  Phone[Staff phone] -->|4 GET /my/notices| Notices[/my/notices/]
  Notices -->|5 own requests, roster changes, offers, clock corrections| Table
  Phone -->|6 POST /my/notices/seen| Notices
  Notices -->|7 noticesSeenAt on their own USER item| Table
```

- **Times under the names:** each person in `GET /kiosk/me` may carry `day` (the shift, the open clock record's times and breaks, or when they finished). `@eebra/core/wall-day` turns it into the lines, the tabs (Everyone, On shift, Late, Meal break, Rest break) and the order, in the browser. If reading the days fails, the names still come, without times. Customers can see this screen, so leave, a sick call and a day off all read "No shift today", and the API never sends which one it was. Only shifts the person was shown (published, or covering for someone) are there, the same rule as "late" on the Dashboard. Times are hidden once Eebra's last answer is an hour old, and for anyone with a tap still waiting on the tablet.
- **Asking first:** every start, break and finish asks once, with or without a connection. The yes button wakes after 400ms, so a double tap never lands on it. Nothing is sent before yes.
- **The staff bell:** nothing extra is stored. `GET /my/notices?today=` works the news out from records Eebra already keeps (`@eebra/core/my-notices`): time off and availability answered, cancelled or put in by a manager, a roster published, their shifts changed, a shift offered to them or not given, clock times corrected. Own links only, the last 30 days, at most 50, and never who decided. `POST /my/notices/seen` `{ upTo }` moves `noticesSeenAt` forward, never back. A manager who also works shifts has one bell for both, and the Inbox links on to `/my/notices`.
- It is asked when a page opens and when the tab comes back into view, reused for 5 minutes, and opening the list always asks. It can't reach a phone with Eebra closed.

## Small extras (27 Dec 2026)

- **Weekly wage target:** a store's optional `wageTarget`, `{ kind: "budget", dollars }` or `{ kind: "sales", dollars, percent | null }`, set by the owner on store POST and PATCH (null takes it off) and returned to managers. `checkWageTarget` in `@eebra/core/wage-target` compares it with the week's estimated cost, before super, in the browser. It never blocks anything. One figure per store, the same every week.
- **Shifts in a phone's calendar:** My shifts makes an `.ics` file in the browser (`@eebra/core/calendar-file`) from the published shifts still to come. No public link and no route. Times are exact moments in the store's time zone (`GET /my/roster` places carry `timeZone`). A shift keeps the same id, so calendars that support it update it when it is added again.
- **A manager back to staff:** `POST /managers/:userId/make-staff` `{}` (owner only, 204). Same login, links and password; stores and admin access go; the staff sign in count goes up in the same transaction. 409 for someone on no Staff list (`worksShifts` on the manager view says so first).
- **Dashboard:** three or more of the same roster rule in one week are one line that opens (`groupAttention` in `@eebra/core/attention`). The count at the top still counts each one.

- **Certificates:** a person's optional `certificates`, up to 10 `{ name, expiresOn | null }`, sent whole on staff POST and PATCH (`@eebra/core/certificates`). `GET /attention` returns only the ones that ran out or do within 30 days. Names and dates only: no files, no numbers, and nothing is blocked.
- **Approved leave is not cover:** a shift on a day its person has approved off doesn't count as someone being on (`withoutApprovedLeave` in `@eebra/core/staff-requests`), on the Dashboard, the Roster and in Suggest cheapest roster, including last night's shift running into the morning. The shift stays on the roster, marked "Has this day off", and its cost still counts until a manager takes it off. Publishing lists these shifts first. A request on the managers' list carries `rosteredOn`, the days it covers that the person is already rostered for.
- **Costs add up:** a shift's cost includes money that isn't hourly (evening and night amounts, overtime meals, shift allowances: `addedCents` in `@eebra/core/roster-cost`), a weekly amount is `weekOnlyCents`, so shifts plus weekly amounts plus guaranteed hours make the person's week. Reports, the payroll file and the Records download leave a person out of weeks before they started or were added (`addedOnOf`), unless they were rostered or clocked in, and so do the Roster and Clock times (`peopleInWeek`).
- **Who is on now:** `GET /attention` returns `onNow` for a store with a kiosk switched on: who is clocked in, who is on a break, and who hasn't clocked in 5 minutes after their published start (`@eebra/core/on-now`). It uses the same choice between the draft and the published copy as the kiosk. The Dashboard reads it again when someone comes back to the page.

## The kiosk without a connection: kept taps (27 Dec 2026)

A morning with no internet must not lose anyone. The tablet keeps each tap with its own time and sends it later. A manager confirms every one, because the tablet's clock is the only witness.

```mermaid
flowchart LR
  subgraph Tablet[Wall tablet, /kiosk page]
    Pin[Name and PIN] -->|1 no answer| Keep[What are you doing, WallKeep]
    Keep -->|2 PIN locked with the kiosk's public key| Queue[(localStorage, held-queue.ts)]
  end
  Queue -->|3 when /kiosk/me answers, oldest first| Held[POST /kiosk/held]
  Held -->|4 one transaction: HELD item and the clock record| Table[(STORE partition)]
  Held -->|can't be used| Note[Inbox note heldTap]
  Table -->|5 tabletTime waits| Inbox[Inbox, Times are right]
```

- **The PIN is never readable on the tablet.** `GET /kiosk/me` gives `sealKey`, the public half of an RSA 2048 pair made for that kiosk. The tablet locks `tapId|staffId|action|at|pin` with it (RSA-OAEP, SHA-256). The private half stays on the `KIOSK#` item and is never returned. Changing the person, action or time of a kept tap breaks the seal.
- **`POST /kiosk/held`** `{ tapId, staffId, action, at, sealed }` answers 200 `{ received: true }` whatever came of it, so a tablet can't be used to test PINs. 409 means keep it and try later, 400 that it can't be read, 401 that the kiosk is switched off.
- **Once only.** `HELD#<deviceId>#<tapId>` is written in the same transaction as the change, so sending again after a lost answer does nothing. The same action as the person's latest saved tap, within 3 minutes of it, counts as the same tap, which covers a normal tap whose answer never arrived.
- **What can't be used** (wrong PIN, no PIN any more, over 7 days old, ahead of the real time, something later already saved, doesn't fit) becomes a `heldTap` note with who, what and when. At most 100 a day for each tablet.
- **An outage that runs overnight:** Eebra closes a shift with no clock out after 16 hours. A kept break or finish that belongs to it opens it again and that question goes, unless a manager answered or corrected it first (then it is a note).
- **Confirming:** the Inbox sends back `seenAt`, the latest time that was on screen, and gets 409 if more came in since.
- **On the tablet:** kept taps wait while someone is on the PIN pad. Nothing on it says who tapped what, only how many wait and from whom. Taps leave the list only when Eebra says 200. If one person's tap has to wait, their later ones wait too. At most 500 are kept. Names, store and clock offset from last time are kept as well, so with the page files from `kiosk-sw.js` a tablet that restarts with no connection still opens. A tablet without WebCrypto or a seal key says to tell the manager, as before.
- **Slow PIN guessing:** 20 wrong PINs in 24 hours hold a PIN until a new one is set.

## Meal and rest breaks, and setting up a kiosk (24 Dec 2026)

```mermaid
flowchart LR
  subgraph Browser
    Setup["Kiosk page /kiosks [new]"]
    Wall["Wall tablet /kiosk [changed]"]
    Shell["kiosk-sw.js, page files only [new]"]
    Dash["Dashboard card [new]"]
    Times["Clock times, My shifts [changed]"]
  end
  subgraph AWS
    Clock["/kiosk/clock [changed]"]
    Kiosks["/stores/:id/kiosks [built]"]
    Attention["/attention [changed]"]
    Table[(STORE partition)]
  end
  Setup -->|1 turn on, key returned once| Kiosks --> Table
  Setup -->|2 sign out, open| Wall
  Shell -.->|opens the page with no Wi-Fi| Wall
  Wall -->|3 mealStart or restStart| Clock -->|break with its kind| Table
  Table -->|4 meal unpaid, rest paid| Times
  Table -->|5 KIOSK items| Attention -->|hasKiosk false| Dash
```

- Before, a break had no kind and one of 30 minutes or more came off the pay. After, each entry in `breaks` on a `TIME#` record has `kind` `meal` or `rest`, set by the slot tapped. A meal break is unpaid whatever its length, a rest break is paid whatever its length. A break with no kind (saved before) keeps the old rule. At most 3 meal and 4 rest breaks a shift (`BREAK_CEILINGS`).
- A rest break of 30 minutes or more is still paid in full. Clock times flags it for the manager and the kiosk asks the person to say if it was really their meal break. Eebra never changes it by itself. A meal break under 30 minutes or over an hour is flagged the same way (`oddMealBreaks`), since either could leave someone short, and the kiosk warns the person while a long one is still running.
- Ending a shift on a break asks once, then ends both.
- `/attention` adds `hasKiosk` per store (one small Query for `KIOSK#`, true when any is switched on). The Dashboard offers to set one up for a store that has staff and none; Not now is remembered as the tip `dashboardKiosk`.
- Time zone: the Kiosk page says which city's time the kiosk will show, and warns before turning on when the tablet is on a different time from the store's state (`tabletTimeWarning`). A store with no state can't be turned on at all.
- Turning on signs the manager out and replaces the page. If the sign out or saving the key fails, the new kiosk is switched off again. A kiosk the tablet was before is switched off.
- Keeping going: the service worker keeps the page and its own files (never the API, names or times) so it opens after a power cut; no connection shows a notice, keeps taps (section above) and retries every 15 seconds; it looks for a newer Eebra twice an hour while resting and reloads into it (each version at most once in 6 hours); a crash restarts after 10 seconds; Back stays on the kiosk; the sign in page sends a kiosk tablet back to `/kiosk`. A web page can't lock the tablet, so the page explains Guided Access and app pinning.

### Time left on the kiosk (25 Dec 2026)

- Every kiosk answer about an open record adds `breakMinutes` `{ meal, rest }`: the roster's break length for the first meal break, else the award's (`breakLengths` in `@eebra/core/clock-corrections`). The API works it out so the tablet's page never has to load the award data.
- The page counts down with `@eebra/core/kiosk-countdown` on the server's time: time left in the shift (red from 30 minutes) and on a break (red for the last 5 minutes, then "over"). It is guidance only. Nothing is ended or paid from it.

## Kiosk clock in: the inbox, the bell and clock time decisions (Ticket 8 part C, 24 Dec 2026)

Owners and managers get a bell in the header and an Inbox page. Notes are written in the same transaction as the kiosk tap they are about, so a saved punch always has its note and a note never points at a punch that wasn't saved. Overstays are worked out when the inbox is read and never stored. Decisions are their own records, never edited or deleted (changing one adds another, see "Correcting clock times"); the clock record keeps its real times. No new AWS resources: one inbox load is about 4 queries per store plus a BatchGet of open records.

```mermaid
flowchart LR
  subgraph Tablet[Wall tablet]
    Tap[1 clock in or out]
  end
  subgraph Browser[Owner or manager browser]
    Bell[4 bell count on load, focus and changes]
    Inbox[5 Inbox page]
    Dash[Dashboard: N clock in questions to answer]
  end
  Tap -->|2 POST /kiosk/clock| Clock[/kiosk/clock/]
  Clock -->|3 one transaction: TIME record plus NOTE when early, late, no shift, missing clock out| Table[(STORE partition)]
  Bell -->|GET /inbox| InboxRoute[/inbox/]
  Inbox -->|GET /inbox, POST /inbox/read| InboxRoute
  InboxRoute -->|newest 50 notes, waiting notes on gsi1 DECIDE, open records for overstays| Table
  Inbox -->|6 POST /stores/:storeId/times/:date/:staffId/:timeId/decision| Decide[decision route behind the store gate]
  Decide -->|one transaction: DECISION put only if new, TIME still needs it, NOTE settled and taken off gsi1| Table
  Dash -->|GET /attention pendingClockDecisions| Table
```

- Notes `STORE#<storeId>` / `NOTE#<createdAt>#<noteId>`: `kind` (`earlyStart`, `lateFinish`, `unrostered`, `missingClockOut`, `noMealBreak`, `personHeld`, `lateMealBreak`), the person's id and name, the store time zone, the clock record key (`timeSK`, null for a lockout), its in, out and rostered times, minutes early or late, `readBy` (user ids, at most 120), `needsDecision`. A note waiting for a decision carries gsi1 `DECIDE#<storeId>` / `<createdAt>#<noteId>` until decided, so the waiting ones are one small query; deciding removes the index keys and sets `resolvedAt`, `resolvedByEmail`, `resolvedChoice`, `resolvedFinishAt`. The words are worked out on read (`noteWords` in `@eebra/core/clock-inbox`).
- When notes are written: early start and clock in with no shift at clock in; late finish at clock out; missing clock out when a record open 16 hours is closed (next kiosk tap, the inbox read, or the person being deleted); a kiosk lockout when a person is held for a manager after three locks in a day (best effort, outside the lockout write); a late meal break (`lateMealBreak`) at clock out in Restaurant and Hospitality, once a shift and only when it came later than the store's early and late window, never for times a manager typed. It asks nothing and holds minutes and times, never money: `GET /inbox` works out the amount from the person's plain rate (`plainHourlyCents` in `@eebra/core/roster-cost`) each time. Every answer and correction reads it again (`settleLateBreak` in `backend/src/clock-records.ts`): unchanged, the note stays; different, it is closed and a new one written if extra is still owed. Approving a shift or setting a forgotten finish writes it too. A clock in with no shift is noted while the person is still working, so `GET /inbox` looks up when they finished (the newest 40 waiting a store) and says it beside the clock in. The clock record gains `noteKeys` (decision kind to note key) so a decision settles its note with a plain key.
- `GET /inbox` (owners every store, managers their stores, staff 403, no query allowed) returns `notes` (newest 50 a store plus up to 200 waiting a store, newest first), `live` (open records past `rostered.endAt` plus the overstay minutes), `unreadCount`, `waitingCount` (the full count) and `serverTime`. It also closes forgotten clock outs it finds, so a manager hears about one even if the person never taps again.
- `POST /inbox/read` `{ notes: [{ storeId, createdAt, noteId }] }` (1 to 100) adds the caller to `readBy`; notes from stores the caller can't see, other businesses or already read are skipped. Returns `{ marked }`.
- `POST /stores/:storeId/times/:date/:staffId/:timeId/decision` `{ kind, choice, reason?, finishDate?, finishTime? }`: `earlyStart` `clockIn` or `rostered`, `lateFinish` `clockOut` or `rostered`, `unrostered` `approve` or `reject`, `missingClockOut` `setFinish` with the store's own date and time. A reason (up to 200 characters) is needed for `rostered`, `reject` and `setFinish`. A set finish must be after the clock in and every break, within 24 hours and not in the future. 404 for a record not in this store or business, 409 for a kind the record doesn't need (or a finish on a record that has its clock out) and for a second decision (the answer names who decided and what). Saved as `DECISION#<date>#<staffId>#<timeId>#<kind>` with `choice`, `reason`, `finishAt`, `decidedAt`, `decidedByUserId`, `decidedByEmail`.
- `/attention` sends `pendingClockDecisions` per store (gsi1 keys only), shown on the Dashboard as "N clock in questions to answer" linking to `/inbox?store=ID`.
- Deleting a store for good removes its notes and decisions too (see "Removing a store").
- Web: the bell (`InboxBell` in `AppFrame`) counts waiting decisions, new notes that need none and overstays, from one shared answer reused for a minute, asked again on focus, tab return and after any change, never on a timer. The Inbox page (`pages/InboxPage.tsx`) has Waiting and All, a store filter for owners with several stores, a "Still clocked in past their finish" box, and each note's choices inline: a tap opens "Yes, save" with the reason field (and day and time for a missing clock out). Only notes on screen are marked read. First time tip `inboxDecide`.

- A manager who is also on that store's Staff list can't decide their own clock times (403). The owner can decide anyone's.

## Kiosk clock in: clocked hours into wages, and staff see their hours (Ticket 8 part D, 24 Dec 2026)

Nothing about money is stored. The browser reads the week's clock records and decisions and costs them with the same wage engine as the roster (`costClockedWeek` in `@eebra/core/clock-pay`), next to the roster's own estimate. No new AWS resources: the week view is three Queries on the store partition (`TIME#` and `DECISION#` from the day before the week to the day after it, `ROSTER#` from 3 weeks before to the week after), `/my/times` two filtered Queries and three header reads per store the person works at.

```mermaid
flowchart LR
  subgraph Browser[Owner or manager browser]
    Times[1 Clock times page, from the Roster week bar or the drawer]
    Cost[4 costRosterWeek and costClockedWeek in the browser]
  end
  subgraph Phone[Staff phone]
    Mine[5 My shifts: Your clocked hours]
  end
  Times -->|2 GET staff, shift templates| Api[API Lambda]
  Times -->|3 GET /stores/:storeId/times?weekStart=| Api
  Api -->|TIME and DECISION a day either side, ROSTER 3 weeks before to the week after| Table[(STORE partition)]
  Times --> Cost
  Mine -->|6 GET /my/times?today=| Api
  Api -->|own links only: own TIME and DECISION, published copy of the week header| Table
```

**What "rostered" means** (`rosteredSideOfWeek` in `@eebra/core/rostered-side`, read by `readRosteredWeeks` in `packages/backend/src/rostered-weeks.ts`, used by Clock times and Reports): once a week is published or locked, its published copy is the roster and unpublished edits count for nothing; a week never published uses its draft, and both pages say which. Facts about the day are only ever saved on the draft shift, so they are laid over the published copy: a sick call or other absence with its paid flag, the shift of someone covering for a person still away (at the times they cover), someone added since publishing and then marked away, and the ticks ("no school today" and "day off moved" always, "extra hours agreed" only while the published times still match). Other shifts added since publishing are sent apart as `notPublished`: not rostered, but a clock in on one keeps its ticks. Only the two owner and manager routes send any of this. `/my/times` and `/my/roster` read the published copy only.

- `GET /stores/:storeId/times?weekStart=` (owners, managers of the store; staff 403; the week must start on the store's week start day; any other query field 400): `timeZone`, `serverTime`, `rosterWeek` (`weekStart`, `source` published or draft, `publishedAt`, `changesNotCounted`), `shifts` and `notPublished` (3 weeks before to the week after, see above), `records` (date, person, name, in, breaks, out, status, `forgotten` for one open 16 hours, the rostered shift saved at clock in, minutes early and late, `needsDecision`, `overstayMinutesNow`, `workedMinutes`, null without a clock out) `decisions` (kind, choice, reason, finish, who and when) and `approvedLeave` (person and dates only, so a day off reads "Approved day off" and not "No clock in"). Never the kiosk ids on each punch. On `GET /my/times` a person's own shift carries `away: true` instead. Read only: it doesn't close forgotten clock outs.
- `GET /my/times?today=` (anyone with Staff list links, own links only, like `/my/roster`): per store, this week and the two before, the published copy of their own shifts (never the draft) and their own clock records with the hours paid after decisions (`pay.status` paid, stillIn, waitingApproval, notApproved or waitingFinish; paid minutes; whether the start or finish came from the roster or a set finish). No money, no reasons, no names of who decided.
- How clocked times are paid (`recordPay`): the real clock in and out unless a manager chose the rostered start or finish; to the minute in the person's favour (start rounded down, finish up, breaks down); meal breaks come off and rest breaks are paid, whatever their length (a break saved with no kind is paid when under 30 minutes); a clock in with no shift costs nothing until approved (not approved stays $0); a record with no clock out costs nothing until a finish is set (a break still going ends there); someone still clocked in costs nothing yet. In the week's total (`costClockedWeek`) their rostered shift stands in for them until they clock out, unless they already finished part of that shift and came back: then the finished part counts and the rest is added at clock out.
- Into the engine (`clockedShifts`): records of one rostered shift no more than an hour apart are one shift (gaps of 30 minutes or more unpaid), further apart they are separate shifts. Each shift gets the roster's start and finish as saved at clock in, so work outside the roster is overtime where the award says; an approved clock in with no shift is all outside the roster. The roster's ticks (extra hours agreed in writing, no school, day off moved) carry over, and agreed hours in writing are the rostered shift's, never the clocked length. A shift is dated by when it started.
- The week (`costClockedWeek`): today and earlier days use the clock records in place of the roster shift; later days, today's shifts nobody has clocked in for yet, and shifts someone is still clocked in for use the roster. Sick calls cost as on the roster. Weeks around it (rest breaks, the 6th day, roster cycles) stay as rostered. Flags shown on the page: started the day before the rostered day (outside roster overtime not costed), longer than a day, started in the week next door, worked across a daylight saving change.
- Web: `pages/TimesPage.tsx` at `/times` (drawer entry "Clock times", link from the Roster week bar): the estimate card in the cream band ("Estimated wage cost from clocked times", plus super, published or draft roster estimate and the difference), a line saying which roster was used, a waiting decisions line linking to the inbox, then a card per day with each person's rostered shift, clocked times, flags (early, late finish, no shift, no clock in, no clock out, past their finish), decisions with who made them, and paid hours. `components/MyClockedHours.tsx` on My shifts: per week, rostered so far against paid, and each day's rostered shift, clocked times and paid hours.

## Correcting clock times, missing times and missed meal breaks (24 Dec 2026)

What the kiosk saved is never changed. A manager's fix is its own item beside it with who, when, the reason and the times before and after (Fair Work Regulations r.3.44). One function, `inForce` in `@eebra/core/clock-corrections`, works out the times and answers that count, and every reader goes through it on the server (`readClockEntries` in `backend/src/clock-records.ts`): Clock times, My shifts, reports, exports, the inbox and pay. No new AWS resources: a save is one transaction of a few small items.

```mermaid
flowchart LR
  subgraph Browser[Owner or manager browser]
    Times[1 Clock times: Edit times, Mark as not worked, Add missing times, Change to, History]
    Inbox[1 Inbox: No meal break, three choices]
  end
  Times -->|2 POST .../corrections with version and reason| Fix[corrections route, store gate, own item rule]
  Times -->|2 POST /stores/:storeId/times| Add[add a missing record]
  Times -->|2 POST .../decision with replaces| Decide[decision route]
  Inbox -->|2 POST .../decision noMealBreak| Decide
  Fix -->|3 one transaction: CORRECT put only if new, TIME version, TIMEEDIT count, NOTE settled or raised, ACTIVITY| Table[(STORE and ORG partitions)]
  Add -->|3 TIME with addedBy, TIMEEDIT count, NOTE, ACTIVITY| Table
  Decide -->|3 DECISION numbered, or a correction when they had a break| Table
  Table -->|4 TIME, CORRECT and DECISION read together| Now[inForce: the times and answers that count]
  Now --> Readers[5 Clock times, My shifts, Reports, exports, pay]
```

- `POST /stores/:storeId/times/:date/:staffId/:timeId/corrections` `{ version, reason, startDate, startTime, finishDate, finishTime, breaks: [{ kind, startTime, endTime }] }` or `{ version, reason, notWorked: true }`. Store local times; times left as shown keep their exact seconds. 201 `{ correction, needsDecision, version }`. 409 when the record changed since it was loaded, the person is still clocked in, the times run into another of their records, or after 20 corrections. 400 for a finish before the start or in the future, over 24 hours, a break outside the shift, or a start more than a day from the record's day. 403 for a manager's own times without admin access.
- `POST /stores/:storeId/times` `{ staffId, reason, ...times }` adds a record nobody clocked (`addedBy` on the `TIME#` item), matched to the roster as a clock in would be. Up to 7 years back, people on the Staff list only. Paid without another approval.
- `POST .../decision` also takes `replaces` (the number of the answer being changed, reason required) and `{ kind: "noMealBreak", choice: "notGiven" | "declined" }`, or `choice: "hadBreak"` with `breakStart` and `breakEnd`, which is saved as a correction.
- When times are corrected, an answer about a start or finish that moved lapses and the question is asked again (the corrected times are paid meanwhile). Approved hours stay approved; a refusal doesn't carry over to new times. Answers that lapsed or were changed stay in History.
- A shift clocked in two pieces (out for lunch, back in) is judged as one shift: the question is asked once, on one record, and the time off the clock between the pieces counts as the break when it is long enough.
- No meal break: asked when a finished, paid record is long enough for the store's award to need one (the same limits as the roster rules) and no break counts. Restaurant and Hospitality pay 50% extra until it is answered; Retail and Fast Food have no extra. Never asked without an award or of a Retail shiftworker.
- The extra is worked out by the wage engine (`mealBreaks`), shown in words on Clock times, as a line on Reports, as its own "meal break extra" row in the payroll export and its own column in the cost export.
- Working through part of the roster's unpaid break: `clockedShifts` compares the break really taken with the one saved on the clock record and passes the difference to the engine as `workedBreak`. Full and part timers are paid overtime for what took them past their rostered (or agreed) paid hours, casuals normal hours. `workedBreakWords` says so on Clock times and Reports. Nothing new is stored. Readings: `sources.md` "Working through an unpaid break".
- `GET /stores/:storeId/times` records add `version`, `notWorked`, `added`, `addedBy`, `original` and `corrections`; the answer adds `rosterLocked` and `pastDecisions`. A locked roster doesn't stop a correction. `GET /my/times` adds `added` and `changes` (when, and the times before and after), never who or why.
- Web: `components/ClockForms.tsx` holds the inline forms and History, used by `pages/TimesPage.tsx` and `pages/InboxPage.tsx`.

## Wage cost reports and the worked hours export (Ticket 10 steps 1 and 2, 24 Dec 2026)

Nothing about money is stored and no new AWS resources. One new read only route sends the raw data for up to 6 whole roster weeks (a calendar month touches at most 6); the browser costs every week with the same engine as the roster and the Clock times page (`@eebra/core/wage-report`), cuts the weeks to the week or month asked for, and builds the Excel and CSV files in the browser. Three Queries on the store partition per call, plus the existing staff and shift template GETs, so a month is 3 API calls, not one per week (the account Lambda limit is 10 at once).

```mermaid
flowchart LR
  subgraph Browser[Owner or manager browser]
    Reports[1 Reports page, drawer entry]
    Cost[4 costReportWeeks, summarisePeriod, payrollExport in the browser]
    Csv[5 Excel or CSV downloads: wage cost, worked hours for payroll]
  end
  Reports -->|2 GET staff, GET shift templates| Api[API Lambda]
  Reports -->|3 GET /stores/:storeId/reports/costs?from=&weeks=| Api
  Api -->|ROSTER 3 weeks before to the week after, TIME and DECISION a day either side| Table[(STORE partition)]
  Reports --> Cost --> Csv
```

- `GET /stores/:storeId/reports/costs?from=&weeks=` (owners, managers of the store; staff 403; another business 404; `from` on the store's week start day; `weeks` 1 to 6; any other query field 400): `weekStarts`, `timeZone` (null with no state), `serverTime`, `rosterWeeks` (one per week asked for, like `rosterWeek` above), `shifts` and `notPublished` (the rostered side from 3 weeks before `from` to the week after the last week, times, break, ticks and absence reason and paid flag only, never the sick call note), `records` (clock records a day either side, never the kiosk ids or punch list) and `decisions` (kind, choice, finish only: never the reason or who decided).
- Periods: a week is one roster week. A month is every roster week touching it, each costed whole (so the pay period rule and the 6th day still work), then cut to the month's days. Shifts, leave and dated allowances go by their date; weekly allowances and guaranteed hours not rostered go to the period holding the week's last day; super is shared by the share of the week's wages inside the period (overtime carries no super, so a week with overtime on one side of a month boundary shifts a few cents of super between the months; the week's total is right). A week starting before 1 July is costed wholly at the old rates, even its July days.
- Rostered against clocked: the rostered estimate is the published copy once a week is published, the draft until then (`rosterUsedWords` says which on the page and in the files); the clocked one is `costClockedWeek`, only for weeks with clock records ("N of M weeks have clock times"). The difference compares the clocked weeks with the same weeks as rostered, and the headline only says clocked when every week has clock times.
- People Eebra can't cost (missing award, level or type, or an annualised wage) and people removed from the Staff list keep their hours with the reason, never money.
- Worked hours export (`payrollExport`, `payrollCsv`): clock times after decisions only, never roster hours. A week goes in only once it is over in the store's own time, nobody is still clocked in for it and it has clock records; the others are listed as left out with the reason (no clock times, not over yet, store has no state). Each costed shift is split by pay type exactly as the engine paid it (ordinary, each penalty, each overtime rate, public holiday, rostered day off, rest breach, minimum engagement top ups as extra hours), the unpaid break taken off the lowest rate first like the engine, so hours equal paid hours and the estimates add up to the shift's pay. Where the engine takes a break longer than the shift's cheapest part off at that cheapest rate (or higher duties pay sits outside the pieces), the hours rows are each priced at their own rate and the difference goes as an "Adjustment to Eebra's estimate" amount, so every row is hours times its own rate and nothing is lost. A week is held back while anyone is still clocked in on a record of the week or of the day after it. Guaranteed hours not worked is flagged "Check" with no amount when the person missed a rostered shift with no sick call. Allowances go as amounts, paid personal leave and guaranteed hours not worked as hours at the base rate, people Eebra can't cost as plain "Hours worked (not costed)" with the reason. Records waiting on a manager are left out and counted. Columns: store, week starting, date, staff ID, person, pay type, percent of base rate, base rate per hour, hours (4 decimals), allowance amount, Eebra estimate, note. This is the shape a later Xero export sends.
- CSV safety (`csvCell`): text starting with = + - @ (or a tab or return) gets a leading quote so a spreadsheet can't run it; commas, quotes and line breaks are quoted; a byte order mark and Windows line endings for Excel.
- Excel files (`costXlsx`, `payrollXlsx`, written by `writeXlsx` in `@eebra/core/xlsx`, no packages): the main download, for reading and printing; the CSVs are for loading into other software and keep their shape. Real dates and numbers, columns wide enough to read, a bold header that stays put, the person first and the staff ID last, and an "About" sheet with the store, period, roster used and weeks left out. Text is always an inline string, never a formula, and characters XML can't hold are dropped.
- MYOB timesheet file (`myobTimesheets` in `@eebra/core/myob-timesheets`, 26 Dec 2026): the same rows laid out the way MYOB Business's help page asks ("Importing timesheets"): tab separated, `{}` first, headings second, one line per person, day and pay item, decimal hours, DD/MM/YYYY. MYOB finds pay items and people by its own names and employee numbers, so a store matches them once: `GET` and `PUT /stores/:storeId/payroll-match` `{ match: { payItems, people }, expectUpdatedAt }` (owners, managers of the store; 409 when someone saved in between; the change goes on the activity history without the numbers). No file while anything is unmatched. Dollar amounts can't go in a timesheet, so the page lists them to add by hand. People Eebra can't cost are named and left out (a salary would be paid twice). One employee number on two entries is allowed only for the same name, which is someone taken off the Staff list and added again. Not tried in a real MYOB account yet.
- Xero has no timesheet file import that its own pages mention (checked 26 Dec 2026), so it gets a direct connection instead ("Sending hours to Xero" below); QuickBooks and Employment Hero map a file's columns on screen, so the CSV is offered for those.
- Why a person costs what they do: pressing a name lists each shift with its rates in words, clock ins that cost nothing with the reason, and one line for allowances, leave and guaranteed hours (`personLines`). The lines add up to exactly the person's total. Worked out in the browser from what is already loaded, no extra call.

- **Records download** (owner only, `routes/records.ts`, web `/records`): `GET /stores/:storeId/records` gives the store as it is now (staff with level and pay details in words, shifts, availability) and the first and last day it has records for. `GET /stores/:storeId/records/days?from=&to=` gives everything dated in at most 31 days: roster weeks and publishes by the day the week starts, clock times by shift day with every correction and answer, requests by first day, agreements to changes. `GET /stores/:storeId/records/earlier-requests?from=` adds time off that began before the period and runs into it. People deleted from the Staff list are named from the activity history. The browser asks for one span after another (`readRecordsSpans` in `@eebra/core/records-reading`: a span that fails with a 5xx, a 429 or no reply at all, which is how the browser sees an answer too big for the API, is tried once more, then halved down to a week) and `storeRecordsXlsx` in `@eebra/core/store-records` builds one Excel file. It works on a removed store until its delete for good starts (409). No PINs, kiosk keys, kiosk ids or login ids. The file opens on a clickable list of its sheets, then a "7 year checklist" (`@eebra/core/seven-year-records`: the rule in section 535 of the Fair Work Act, each regulation, what is in the file and what the payroll provider has), then a real Excel table per sheet. Wages are Eebra's estimates, worked out in the browser by `recordsWages` in `@eebra/core/records-wages`, one week at a time, with the same code as Reports; so spans start 27 days before the period and end 7 after. A week that isn't finished gets no clocked total, and someone with no start date counts from the day they were added. `writeSmallXlsx` has the browser compress the file (7 years of 26 people: 168 MB down to 8 MB). Nothing is stored. Cost: about 7 small Queries a month of records, a fraction of a cent for years of them.

## Suggest cheapest roster, the optimiser (Ticket 9, 24 Dec 2026)

No new route, no new data and no new AWS resources. The optimiser is a plain search in `@eebra/core/optimiser` (no AI), run in a web worker in the browser on the week the Roster page already loaded. Apply saves through the existing assign (PUT) and clear (DELETE) routes, one change at a time, so a 20 change suggestion is 20 small requests, never more than one at once (the account Lambda limit is 10).

```mermaid
flowchart LR
  subgraph Browser[Owner or manager browser, Roster page]
    Page[1 Suggest cheapest roster]
    Worker[2 Web worker: optimiseRoster]
    Preview[3 Preview: changes, cost before and after, gaps left]
  end
  Page -->|week, staff, shift templates, time off, availability already loaded| Worker
  Worker --> Preview
  Preview -->|4 Apply: GET the week again, stop if it changed| Api[API Lambda]
  Preview -->|5 PUT or DELETE each shift, new shifts first| Api
  Api --> Table[(STORE partition, ROSTER items)]
```

- Steps: (1) part timers' standing shifts (their agreed hours) go into empty boxes; (2) cover gaps are filled one shift at a time, picking the person and shift with the lowest extra wages plus super per person minute of gap covered, priced by `costRosterWeek` one person at a time; (3) shifts cover doesn't need are dropped and shifts are swapped for cheaper ones, only when strictly cheaper and neither the shift's day nor the next is worse covered.
- Never: today or a past day, a locked week, a closed day, a sick call or cover shift, approved or waiting time off (also the next day for a shift past midnight), outside approved availability, a rostered day off, past max weekly hours, over the person's own shift the day before or after, a person Eebra can't cost, or any new must fix roster rule this week or next (warnings compared with their wording, so a rule already broken that gets worse counts as new). A swap never adds a rule to check; a cover pick prefers people who add none.
- Rearrange (off by default): also drops or swaps draft shifts, but never a ticked shift, a part timer's agreed shift, or a shift wholly outside opening hours (stocktake, setting up).
- Deterministic: input sorted, a counted budget of 8000 wage engine runs (not a timer), so the same week always gives the same answer. A 30 person, 10 shift, 7 day store takes about 5,500 runs and under a second in the tests.
- Apply: loads the week again; if any shift changed (signature of date, person, shift, times, sick call, cover and `updatedAt`), the week is locked, or time off or availability now clash, nothing is saved. Otherwise new and changed shifts are saved before any are taken off, and a failure stops with "Saved N of M". On a published week the changes are unpublished changes as usual. Each save is conditional: the PUT carries `expectUpdatedAt` (null: the box must still be empty; a stamp: the shift there must still be that one) and the DELETE `?expectUpdatedAt=<stamp>`, so an edit another manager saves in the same seconds (a sick call, say) is never overwritten; that save answers 409 and Apply stops. Both are optional, so the grid's own picks work as before.

## Removing a store, restoring it and deleting it for good (24 Dec 2026)

Before, a store could only be deleted while it had nothing in it, so a store with any history was stuck forever. No new AWS resources.

```
BROWSER (Stores page, owner)                 AWS
                                             EebraApi Lambda            EebraTable
1 Remove      POST /stores/:id/remove   -->  set removedAt, who     --> STORE item (kept, flagged)   [new]
                                             switch every kiosk off --> KIOSK# items
2 any page    any /stores/:id/... route -->  store gate: 410        --> reads STORE item             [changing]
              lists, /attention, /my, kiosk  live store reader skips it
3 Restore     POST /stores/:id/restore  -->  clear removedAt        --> STORE item                   [new]
4 Delete for good, type the name
              POST /stores/:id/delete   -->  check name, 30 days    --> set deletingSince            [new]
              again until done: true    -->  one step each call:
                                             a staff sign ins   --> Cognito, USER#, staff count
                                             b STORE#<id> items --> batches of 25
                                             c manager storeIds and left over staff links
                                             d the STORE item, last
```

- Every store item is read through `live-stores.ts`, which hides removed stores. `requireStoreAccess` answers 410 and the kiosk guard 401. A test scans the source so no other file reads store items, and a sweep proves every store route refuses a removed store.
- `GET /stores/removed` `{ stores: [{ storeId, name, address, createdAt, removedAt, removedByEmail, hasClockRecords, deletableFrom, canDeleteNow, deletingSince, deletingByEmail }] }`.
- `POST /stores/:storeId/remove` and `/restore` take `{}` and are safe to repeat. Kiosks stay off after a restore. Restore is refused (409) once a delete has started. A store removed again starts a new 30 days.
- `POST /stores/:storeId/delete` `{ confirmName }` returns `{ done, removedCount, waitSeconds }`. A store without clock records can go straight away, one with them 30 days after it was removed, by server time.
- The first 30 seconds after a removal only answer "wait", which is longer than a request can run, so a clock in or sign in already being saved lands before the clock record check and the delete.
- Each call works for about 5 seconds on whatever is left, with no saved position, so a closed tab, a failed call or two tabs at once only mean the next call carries on. The `STORE` item goes last, so an unfinished delete is always still listed under Removed stores.
- Staff sign ins used only at that store are deleted and the staff count goes down; people with another store keep theirs; owners and managers always keep their login. No route deletes an owner's login (`owner-login.test.ts`).

## Closing the account, the terms and the staff notice (29 Dec 2026)

```
BROWSER                                      AWS
                                             EebraApi Lambda              EebraTable
1 any page     GET /me                  -->  terms or notice to see?  --> USER item, META          [changing]
2 owner        POST /me/agreement       -->  version must be today's  --> AGREED# record, USER     [new]
  others       POST /me/notice-seen     -->  version must be today's  --> USER item                [new]
3 Settings     POST /account/close      -->  email typed, tick        --> META closedAt            [new]
                                             tablets off, Xero off    --> KIOSK#, XERO# items
4 within 90 d  POST /account/reopen     -->  clear closedAt           --> META                     [new]
5 every request                         -->  auth guard reads META: closed?                        [changing]

                                             Every night at 3:30am Sydney (EebraClosedAccounts)
                                             closed-accounts-handler  --> finds META by gsi1       [new]
6 after 90 days                              a purgingSince: no way back
                                             b each store, as "delete for good" does
                                             c everyone's sign in     --> Cognito, USER# items
                                             d the rest of ORG#, the owner, then META
                                             e one line with no names --> DELETEDACCOUNTS
```

- **Closed means read only for the owner.** The auth guard reads the business's `META` on every request. Managers and staff get 403 with `accountClosed: true`. The owner can use GET routes, `/account/close` and `/account/reopen`. Tablets are switched off. Once `purgingSince` is set, everyone is refused.
- **The daily delete** (`packages/backend/src/closed-accounts.ts`) keeps no saved position. It works on what is still there, `META` goes last, and a run that is cut off is finished by the next. One business failing never stops the others. Deleting a store also clears its "Who sends for someone" items, which sit outside its partition. Reopening and deleting are both conditional writes on `META`, so only one can win.
- **Closing is a pop-up in two steps** (`CloseAccount`). First "Do you have your 7 year records?": the rule word for word, what to download from Eebra, and what only the payroll provider has (`RecordsToKeep`, shown again on the closed page). Then the tick and the typed email.
- **`AccountGate`** (web) sits around every signed in page: the closed page, the terms pop-up for an owner (never over Records, Reports, Help or Settings, so someone who won't agree can still take their records and leave), the short notice for managers and staff. Staff are told, not asked to agree.
- **The words** live in `packages/core/src/legal` and are shown at `/privacy` and `/terms` without a sign in. `legal-words.test.ts` fails when they change, until someone decides if `TERMS_VERSION` or `NOTICE_VERSION` moves. Moving one asks everyone again.
- **Deleting a person** writes `FORMER#<staffId>` in the same transaction: name, date of birth, job, level, type, start date, usual shifts, pay details, `payInputs` (what the wage estimate needs, so past weeks can still be costed), who removed them and when. Phone, email and PIN go. Only the owner's Records download shows it.

## Billing: the free trial, plans and payments (29 Dec 2026)

Built and switched off. Without `STRIPE_SECRET_KEY`, `STRIPE_MESSAGE_SECRET`, `WEBSITE_ADDRESS` and `TRIAL_NOTE_KEY` (32 bytes, base64), `/billing` answers 404, `/me` has `billing: null`, nobody is asked for a card and no account closes by itself.

```
BROWSER                                    AWS                                       STRIPE
1 /billing    POST /billing/card {abn} --> EebraApi: customer, card page         --> address of its page
2 Stripe's own page: the card is typed there and never reaches Eebra             <-- owner
3 back        POST /billing/card/done  --> reads the finished page               --> card, fingerprint
                                           one transaction: BILLING, META, 3 TRIALUSED notes
                                           a note already there: no trial, a plan only
4 a plan      POST /billing/plan       --> hold, PLANAGREED, then the plan       --> charged now, or at trial end
5 later       POST /billing/stop, keep, pay, portal, refresh                     --> then read back and saved
6             POST /stripe/messages    <-- "something changed", signed           <-- Stripe
                                           Eebra asks Stripe and saves the answer
7 every night at 3:30am                --> EebraClosedAccounts: ask again, email what is due,
                                           close what ran out, then the 90 day deletes
```

- **Stripe is always right.** Nothing in a message is believed. It only makes `refreshBilling` look again, so late, repeated or out of order messages do no harm. `askedStripeAt` stops an older answer replacing a newer one.
- **States** (`billingStateOf` in `@eebra/core/billing`): `needsCard`, `trialUsed`, `trial`, `chosen`, `paying`, `failed`, `stopping`, `over`. Prices live in the same file. The code makes Stripe's prices and its receipts page the first time they are needed.
- **Never charged twice.** The price on the owner's screen is sent back and must match. `planBusyUntil` holds a second tap off for a minute, and a plan whose answer was lost is found at Stripe before another is started.
- **Changing monthly and yearly** takes nothing now. The change waits as `nextKind` and the nightly look makes it at Stripe in the last 3 days (`changePlanIfDue`), so stores that come and go before then are still counted by the day. **A store added** is charged for the days left at once, a store removed is credit on the next bill (`matchStores`, tried again every night).
- **Nothing closes without a warning.** `closesAt` counts 14 days from when the email really went out, and a late email moves the trial's end to the day it names, so with no mailer (`billing/mailer.ts`, until Amazon's email service is on) no trial or failed payment closes an account. A plan the owner stopped closes when its time runs out.
- **Closing the account** stops the payments first. Stripe is asked what is really running, not our own record, and if it doesn't answer the account stays open. A plan that turns up later on a closed account is stopped too (`refreshBilling`). Stripe writes a renewal's bill about an hour before charging it, so stopping in that hour drops the bill. **Deleting a business** deletes the Stripe customer first, and its trial notes lose the business's id and go two years later.
- **One trial for each business:** the ABN, email and Stripe's card fingerprint are scrambled with HMAC and `TRIAL_NOTE_KEY`. Changing that key forgets every past trial.
- **Web:** `AccountGate` sends an owner with no card to `/billing` (Records, Reports, Help and Settings stay open). `BillingReminder` is the line on the Dashboard and the price of one more store. Billing is in the Business menu and the account menu, and the screen after the card has a button to the plans.

## Help (25 Dec 2026)

`/help` is for every role and has no route of its own. The answers live in `packages/web/src/help-topics.ts` as plain data (question, short steps, a link to the page, other words people search with, which roles see it). Rename a button on a screen and its words must change there too. Support goes to `SUPPORT_EMAIL` in `@eebra/core/constants`, the only place the address is written.

## Admin access for managers and the activity history (24 Dec 2026)

Two linked things. The owner can let a manager decide their own time off, availability and clock times and unlock a locked week. And every change an owner or manager makes leaves a permanent record. No new AWS resources: both live in the existing table.

```
BROWSER                                       AWS
                                              EebraApi Lambda                  EebraTable
1 Managers page, owner                                                                          [changing]
  PATCH /managers/:id { adminAccess }   -->   owner only                  --> USER# item: adminAccess, adminAccessSince
                                                                              ACTIVITY# record, same transaction
2 Manager decides a request,                                                                    [changing]
  availability or clock time            -->   authGuard reads USER# fresh
                                              rulingOn(): is it their own?
                                                not theirs, or an owner   --> change + ACTIVITY# record
                                                own, no admin access      --> 403 "The owner decides your own"
                                                own, with admin access    --> change + ACTIVITY# record marked as
                                                                              their own + check access is still on
3 Any other owner or manager change     -->   saveTogether([...])         --> change + ACTIVITY# record             [new]
4 Activity page
  GET /activity?store=&by=&kind=&before= -->  staff 403                   --> owner: ORG#<org> ACTIVITY#...         [new]
                                              managers: own stores only   --> manager: gsi1 ACT#<store>, merged
```

### Admin access

- The rule is one function, `rulingOn` in `@eebra/core/manager-access`, used by the API and by the pages. A person is matched by the Staff entries linked to their login (and by who asked, for requests and availability).
- Access is read from the `USER#` item on every request, never from the token. That read goes through an index that can run a moment behind, so a change allowed only because of admin access also checks the item itself inside its transaction: taking it away stops the very next change.
- It never lets a manager add, remove or delete stores, invite, change or remove managers, or give admin access. It only works at the manager's own stores.
- **Their own pay (27 Dec 2026).** Without admin access a manager can put themselves on the roster and change shifts to come, but can't give themselves paid leave, set the pay ticks, or change their own shift once its day has passed (`ownShiftProblem`). On their own Staff list entry they can change name, position, hour limit and contact details, nothing that decides pay. The link between a manager's login and their entry can only be cut by the owner or a manager with admin access. `backend/test/own-hours.test.ts` tries every way.
- What this can't stop: a manager changing the times of a saved shift that is one of their own usual shifts, since that is everyday work. It shows on the Activity page with the times before and after.
- A manager without it can't enter approved time off or availability for themselves either. No manager, with or without it, can cut their own link to the Staff list (delete their own entry or sign in), since that would get around the rule.
- Known gap: Eebra only knows an entry is a manager's own when it is linked to their login. A manager with an unlinked entry (or a second one in their name) is treated as deciding for someone else. Every step still shows on the Activity page. Owners should link managers who work shifts.
- Own items a manager can't decide are left out of their bell and Dashboard counts. The inbox marks them `ownerDecides`.

### Activity history

- Item: `ORG#<orgId>` / `ACTIVITY#<at>#<id>`, gsi1 `ACT#<storeId>` / `<at>#<id>`. It sits under the org, not the store, so it outlives a store deleted for good, and it keeps the store's name. Records about managers have no store and no gsi1 key, so managers can never read them.
- Nothing edits or deletes a record. Text is plain words with capped lengths. Notes, absence reasons, PINs, dates of birth, contact details and pay are never in it.
- Pages of 50, newest first. `nextBefore` can come with a short or empty page when a filter skipped a lot of records; ask again from there.

**Logging a new action** (for example clock time corrections):

```ts
// core/activity.ts: add the words once
clockCorrected: (staffId: string, name: string, date: string, before: string, after: string): ActivityEvent =>
  ({ kind: "clockTimes", action: "clock.correct", what: `corrected ...`, about: { staffId, name }, before, after }),

// the route: the record goes in the same transaction as the change
const ruling = ownItemRuling(caller, storeId, staffId);
if (!ruling.allowed) { res.status(403).json(OWN_ITEM_REFUSAL); return; }
await saveTogether([
  { Update: { ... } },
  ...(ruling.usesAdminAccess ? [adminAccessCheck(caller)] : []),
  activityPut(caller, store, activityOf.clockCorrected(...), at, ruling),
]);
```

**Cost:** each action writes one more small item (under 1 KB as a rule) and its index entry, and a transaction counts writes twice, so about 4 to 5 extra write units per action. Reading a page is one Query for an owner and one per store for a manager. A fraction of a cent a day for a busy store. Records are kept forever for now (see the record expiry item in the security backlog).

**Where one transaction isn't possible:** filling a week from standing shifts writes many shifts, so its record goes in first with the planned number, and a second record follows if fewer went in. Resending an invite changes nothing in the table, so its record is written after the email goes out. Deleting a store for good takes many calls, so it leaves two records, started and finished. Staff asking for their own time off or availability isn't logged here, since the request keeps its own trail.

## Data model

One DynamoDB table, keys `PK` and `SK`, plus index `gsi1` on `GSI1PK` and `GSI1SK`. IDs are ULIDs.

| Item | PK | SK | Written by |
| --- | --- | --- | --- |
| Org | `ORG#<orgId>` | `META` | post confirmation Lambda. Holds `ownerEmail` and `staffAccountCount`. Optional `closedAt`, `closedByEmail` (gsi1 `CLOSEDACCOUNTS` / `<closedAt>#<orgId>` while closed) and `purgingSince` |
| User | `ORG#<orgId>` | `USER#<userId>` (gsi1 `SUB#<sub>` / `USER`) | post confirmation Lambda (owners), `/managers` (managers), the staff access route (staff). Optional `staffLinks`, `firstSignedInAt`, `inviteSentAt` (an invite is sent again at most once in 5 minutes), `adminAccess`, `seenTips`, `showTips`, `homeStoreId`, `agreedTerms` and `seenNotice` (`version`, `at`) |
| Terms agreement | `ORG#<orgId>` | `AGREED#<version>#<userId>` | `POST /me/agreement`. Who, which version and when. Never changed |
| Billing | `ORG#<orgId>` | `BILLING` (gsi1 `BILLING` / `<orgId>`) | `/billing`, Stripe's messages and the nightly look. ABN, Stripe's customer id, card type with last 4 digits and expiry, plan, trial dates, `failedSince`, which emails went out |
| Plan agreement | `ORG#<orgId>` | `PLANAGREED#<at>` | `POST /billing/plan`. Who said yes, when, and the price they saw. Never changed |
| Trial already used | `TRIALUSED#<abn, email or card>#<scrambled>` | `USED` | saved with the card. Loses `orgId` when the business is deleted and gets gsi1 `TRIALUSED` / the day it goes, two years later |
| Deleted business | `DELETEDACCOUNTS` | `<deletedAt>#<orgId>` | the daily delete. `closedAt` and `deletedAt`, nobody's name |
| Former staff | `STORE#<storeId>` | `FORMER#<staffId>` | staff delete. What an employer must keep for 7 years. Owner's Records download only |
| Activity record | `ORG#<orgId>` | `ACTIVITY#<at>#<id>` (gsi1 `ACT#<storeId>` / `<at>#<id>`, none for managers' records) | every owner and manager change, in the same transaction. Never changed or deleted |
| Store | `ORG#<orgId>` | `STORE#<storeId>` | `/stores`, includes optional `openingHours` and `areas` (`{ areaId, name }`, at most 12). Optional `removedAt`, `removedByUserId`, `removedByEmail` while removed, and `deletingSince`, `deletingByUserId`, `deletingByEmail` once a delete for good has started |
| Staff | `STORE#<storeId>` | `STAFF#<staffId>` | `/stores/:storeId/staff`, includes optional `standingShifts`, `areaIds` (missing means anywhere) and `userId` (the linked login) |
| Shift template | `STORE#<storeId>` | `TEMPLATE#<templateId>` | `/stores/:storeId/shift-templates`, includes optional `areaId` |
| Roster week | `STORE#<storeId>` | `ROSTER#<weekStart>` | `/stores/:storeId/rosters`, created on the first assign or publish. Holds `status`, the `published` copy and `lockedAt` |
| Roster shift | `STORE#<storeId>` | `ROSTER#<weekStart>#SHIFT#<date>#<staffId>` | `/stores/:storeId/rosters`, including the fill |
| Publish history | `STORE#<storeId>` | `PUBLISH#<weekStart>#<at>` | the publish route, one per publish, never changed |
| Change agreement | `STORE#<storeId>` | `AGREE#<weekStart>#<publishAt>#<date>#<staffId>` | `POST /my/roster/agreements`, one per change a person agreed to, with `userId`, `email`, `agreedAt` and a copy of the change, never changed |
| Kiosk device | `STORE#<storeId>` | `KIOSK#<deviceId>` | `/stores/:storeId/kiosks`. `label`, `keyHash` (SHA-256, never returned), `createdByEmail`, `lastSeenAt`, `revokedAt` (never undone), `pinLockout` and `pinLockVersion` (wrong PINs on this kiosk) |
| Kept tap | `STORE#<storeId>` | `HELD#<deviceId>#<tapId>` | `POST /kiosk/held`. One per tap a tablet kept without a connection, so it is only ever used once |
| Kiosk PIN | `STORE#<storeId>` | `PIN#<staffId>` | `/stores/:storeId/pins`, `/my/pins` for your own. `pinHash`, `pinSalt`, `pinScheme` (scrypt, never returned), `setAt`, `setByEmail`, `pinLockout`, `pinLockVersion`. Deleted with the person |
| Xero connection | `STORE#<storeId>` | `XERO#CONNECTION`, `XERO#STATE`, `XERO#LISTS`, `XERO#MATCH` | The sign in (locked with AES 256 GCM, tied to the store), a connect under way (10 minutes, one use), names, ids and pay types read from Xero, and which is which |
| Xero businesses in use | `XERO#APP` | `BUSINESSES` | Which stores use which Xero business, five at most, moved in the same transaction as a connection |
| Hours sent | `STORE#<storeId>` | `SEND#<product>#<accountId>#<from>#<staffId>` | One per person and pay period: `status` waiting, sending, sent, failed or unsure, the hours sent, the reason, who and when. No money |
| Who sends for someone | `SENDTO#<product>#<accountId>` | `<their id>#<from>` | Which store and person sends to that employee for the pay period, claimed before the timesheet goes, so two stores paid from one Xero never send two. Counts only while that store's own Hours sent item says it went, is going or may have |
| MYOB names | `STORE#<storeId>` | `PAYROLL#MYOB` | `/stores/:storeId/payroll-match`. `payItems` (Eebra pay type and percent to MYOB pay item), `people` (staff id to last name, first name, employee number), `updatedAt`, `updatedByEmail`. No money. People removed from Staff stay, as last week's file can still need them |
| Clock record | `STORE#<storeId>` | `TIME#<date>#<staffId>#<timeId>` | `POST /kiosk/clock`. `date` is the matched roster shift's day, else the store's date at clock in. `inAt`, `breaks` (`kind` meal or rest, `startAt`, `endAt`), `outAt`, `status` (`open`, `closed`, `noClockOut`), `punches` (action, time, kiosk), `rostered` (the shift at clock in, with real `startAt` and `endAt`) or null, `earlyStartMinutes`, `lateFinishMinutes`, `needsDecision`, `noteKeys`, the store's window and overstay minutes at clock in, `fullName` at clock in, `version`. Times never rounded or edited |
| Open clock pointer | `STORE#<storeId>` | `OPENTIME#<staffId>` | `POST /kiosk/clock`. `timeSK` of the person's one open record; put at clock in only if missing, deleted at clock out |
| Inbox note | `STORE#<storeId>` | `NOTE#<createdAt>#<noteId>` (gsi1 `DECIDE#<storeId>` / `<createdAt>#<noteId>` while waiting) | the kiosk clock routes, the inbox read and staff delete. `kind`, person, clock record key, times, `readBy`, `resolvedAt` and choice once decided |
| Clock decision | `STORE#<storeId>` | `DECISION#<date>#<staffId>#<timeId>#<kind>` | `POST /stores/:storeId/times/.../decision`. `choice`, `reason`, `finishAt`, who and when, `about` (the times it was about). A changed answer is another item with `#<nn>` on the end and `number`. Never changed |
| Clock correction | `STORE#<storeId>` | `CORRECT#<date>#<staffId>#<timeId>#<nn>` | `POST /stores/:storeId/times/.../corrections`. `number`, `at`, `byEmail`, `reason`, `before`, `after` (null: not worked). At most 20 a record, never changed |
| Clock edit count | `STORE#<storeId>` | `TIMEEDIT#<staffId>` | `count`, moved by every correction and added record, so two managers can't save overlapping times at once |
| Shift offer | `STORE#<storeId>` | `OFFER#<date>#<offerId>` | `/stores/:storeId/open-shifts` and `/my/open-shifts`. `offerId` is the person's staff id for a shift they offered, or a new id for one a manager left open. `kind`, a copy of the `shift`, `owner`, `toStaffId`, `asks`, `status` (`open`, `filled`, `closed`, `withdrawn`), who answered, `version` |
| Asking count | `STORE#<storeId>` | `ASK#<staffId>` | `version`, `day`, `sent`, `lastRequestSK`. Moved by every new time off request and availability change, so a double tap saves one, and a person can send 20 a day at most |
| Invite count | `ORG#<orgId>` | `INVITECOUNT` | `day`, `total`, `addresses` (hashed), `version`. At most 30 invite emails a business a day and 5 to one address |

A roster shift keeps a copy of the template's name, times and break taken at assign time, so editing a template never changes an existing roster. It can also hold two wage ticks, `extraHoursAgreed` and `noSchoolToday` (missing reads as false). A sick call is saved on the shift as `absence` `{ reason, note, paidLeave, recordedAt, recordedByEmail }`, and a replacement shift can carry `coversStaffId`, the person it covers for. Paid hours are calculated with `measureShift` on read.

Templates, roster shifts and published copies can hold `breaks`, a list of `{ kind, minutes, startTime }` (`kind` meal or rest, `startTime` `HH:MM` or null for any time, at most 6). Meal breaks are unpaid and rest breaks are paid, so `unpaidBreakMinutes` is always the sum of the meal breaks. An older record without `breaks` only knows its total, and a time is never made up for it. `PATCH /stores/:storeId/rosters/:weekStart/shifts/:date/:staffId/details` `{ updatedAt, times?, staffNote? }` changes one person's shift on one day, where `times` is `{ startTime, endTime, breaks }` (409 if the shift changed meanwhile). A break that only moves is published to staff without asking them to agree. The rules live in `@eebra/core/shift-breaks`. Planned times never decide pay: before a week is worked the cost uses the meal minutes, and afterwards the clocked breaks.

### One-off shifts and notes (27 Dec 2026)

A roster shift with `templateId: null` was made or changed by hand. It has its own name ("One-off", or the name of the saved shift it came from), so nothing can put a saved shift's times back over it, and the optimiser never moves it. `PUT .../shifts/:date/:staffId` takes exactly one of `{ templateId }`, `{ times }`, or `{ coversStaffId }` alone, which gives the cover person the away person's own times and breaks. `staffNote` is one line of up to 140 characters on the shift and the published copy. The person sees it on My shifts and on the kiosk after their PIN once it is published, never on the wall print, and a clock record never keeps it. A new note is a published change that needs no agreement. The rules live in `@eebra/core/one-off-shift`.

Loading a week is one Query over the key range from three weeks before to the week after, which returns the header, every shift of the week and the nearby shifts the wage estimate needs. There is one shift per staff member per day.

A store can hold `openingHours`, a map keyed `"1"` (Monday) to `"7"` (Sunday). Each day is `null` for closed or `{ open, close, minStaff }` with `HH:MM` times, close after open on the same day (`24:00` allowed for midnight) and `minStaff` from 1 to 20. A store without the field has no hours set, and the cover check is skipped for it.

//wage engine design archetecture
WAGE ENGINE (Ticket 7)
│
├── RETAIL (MA000004) + FAST FOOD (MA000003)
│   │
│   ├── Push 1: Research (16 Dec 2026), two agents per step, results compared
│   │   ├── 1. Decide scope (which awards, which rules, super, no payslips)
│   │   ├── 2. Pay guides:        Agent A vs Agent B → every dollar matched
│   │   ├── 3. Award texts:       Agent A vs Agent B → every %, clause, rule matched
│   │   └── 4. Public holidays:   Agent A vs Agent B → all 8 states, 2026 and 2027, matched
│   │       └── Result written up in sources.md
│   │
│   ├── Push 2: Build the engine (16 to 17 Dec 2026)
│   │   ├── Steps 1-6: data files (rates with dates) + engine code + unit tests
│   │   │   ├── Tests reproduce pay guide figures
│   │   │   ├── First check: 15 shifts hand costed by 2 agents who never saw the code
│   │   │   │   └── Engine within 3 cents of both
│   │   │   └── 3 unclear rules → 2 research agents each vs Fair Work sources
│   │   ├── Step 7: minimum engagement, apprentices, higher duties, recall
│   │   │   ├── 2 research agents on how minimums work → agreed
│   │   │   └── 8 scenarios hand costed by 2 more agents → engine within 1 cent
│   │   └── Step 8: ENGINE AUDIT GATE
│   │       ├── Coverage list: every level, age, type, state, overtime trigger, allowance
│   │       ├── 93 scenarios in 9 slices (A to I), each costed by 2 independent checkers
│   │       ├── Engine compared to both → disagreements checked by hand → fixes + tests
│   │       ├── 5 unclear questions (Q1 to Q5) → 2 research agents each
│   │       ├── 1 code review agent read the engine against the award, clause by clause
│   │       └── All scenarios locked into the tests → ENGINE READY (432 tests)
│   │
│   └── Push 3: Wages in the app (17 to 18 Dec 2026)
│       ├── Part time agreed hours → 2 research agents → agreed
│       ├── Store award and state, staff pay fields (backend, then frontend)
│       └── Costs on the roster grid → 479 tests, your browser check passed
│
└── RESTAURANT (MA000119) + HOSPITALITY (MA000009)   ← Push 3B, in progress
    │
    ├── Research (18 Dec 2026), two agents each, results compared   [DONE]
    │   ├── Coverage (40 business types):  A vs B → same award for every type
    │   ├── Restaurant pay guide:           A vs B → all 255 figures matched
    │   ├── Hospitality pay guide:          A vs B → all 562 figures matched
    │   ├── Restaurant award text:          A vs B → agreed
    │   ├── Hospitality award text:         A vs B → 3 differences settled against the source
    │   ├── Junior rounding: script checked against the guides (96/96, 191/191)
    │   └── Open questions, 3 groups, 2 agents each → all agreed
    │       ├── Group 1: public holiday overtime, Christmas on a weekend, $2.95/$4.42 counting
    │       ├── Group 2: part time extra hours, full time overtime, 8 hour break, daily minimums
    │       └── Group 3: juniors (levels, trade, alcohol, office), missed meal break
    │
    ├── Step 4.1: write both awards into sources.md            [WRITING NOW]
    ├── Step 4.2: agree new data shapes                        [NEXT]
    ├── Step 4.3: data files + engine changes, one commit each [TO DO]
    ├── Step 4.4: FULL AUDIT GATE for each award (same as above) [TO DO]
    └── Step 4.5: part timer features made award dependent     [TO DO]

    Audit gate
├── 1. Coverage list (Claude)
│     every rule and input that changes the pay
├── 2. Scenarios
│     realistic awkward shifts, at least one per coverage item
├── Costing, three answers per shift
│   ├── Agent A: by hand, award text and pay guides only, no code
│   ├── Agent B: same, working alone
│   └── 3. Engine: same shifts run through our code
├── 4. Compare (A vs B vs engine, within 3 cents)
│   ├── all agree → lock in
│   └── disagree → check the clause by hand
│       ├── unclear wording → two research agents, answer in sources.md
│       └── fix the engine or the scenario, compare again
├── 5. Code review agent (runs alongside A and B)
│     reads the engine beside the award, clause by clause
│     └── each finding checked by hand → real bug: fix and add a scenario
└── 6. Lock in
      every agreed shift becomes a permanent test
      final report lists coverage and any gaps
### Availability as built (20 Dec 2026)

- One item per proposed or approved weekly pattern: `STORE#<id>` / `AVAIL#<staffId>#<effectiveFrom>#<availabilityId>`. No new index: a person is `begins_with AVAIL#<staffId>#`, the store is `begins_with AVAIL#`.
- Same status steps and override trail as time off requests (pending, approved, rejected, cancelled). A person has one waiting change at a time, and one active change per start day.
- Nothing on record means free any time. The pattern in force on a day is the latest approved one that has started.
- The roster week answer carries the approved patterns in force that week, and the browser flags shifts outside them (`availabilityConflicts`): amber "check" for most people, red "must fix" for Restaurant and Hospitality part timers (clause 10.7(a)).
- Needs attention counts waiting changes per store. Routes: `/my/availability` (staff) and `/stores/:storeId/availability` (owners and managers).

## Open shifts and giving a shift away (27 Dec 2026)

```mermaid
flowchart LR
  subgraph browser["Browser"]
    my["My shifts<br/>offer my shift, ask for one, say yes or no"]
    page["Open shifts page<br/>who asked, extra cost, rules broken"]
    grid["Roster<br/>Open shifts row on top"]
  end
  subgraph aws["AWS"]
    mine["/my/open-shifts<br/>only the caller's own Staff entries"]
    shop["/stores/:storeId/open-shifts<br/>requireStoreAccess"]
    table[("EebraTable<br/>OFFER#date#offerId")]
  end
  my -- "1. offer or ask" --> mine --> table
  grid -- "or leave a shift open" --> shop
  page -- "2. see who asked" --> shop
  page -- "3. give it to one person" --> shop --> table
  core["@eebra/core/shift-offers<br/>who can take it, what it would cost"]
  page -. "previewOffer, in the browser" .-> core
  shop -. "offerBlock" .-> core
  mine -. "offerBlock" .-> core
```

A manager can leave a shift open for staff to ask for, and a person can offer their own published shift to one person or to everyone who could work it. Nothing on the roster moves until a manager gives the shift to someone.

- **Who can take it:** same store, no shift that day, not on approved leave, inside approved availability, no overlap with the night before or the next morning. The same rules (`offerBlock`) run when it is shown, when someone asks and when a manager approves. Passing the person's own weekly hour limit only warns.
- **Approving** is one transaction: the new roster shift (only if that box is empty), the old one removed (only if unchanged), the offer marked `filled` (only at the version the manager saw), and an activity record. In a published week it also changes just those two boxes in the published copy, adds a `PUBLISH#` record and saves an `AGREE#` record for both people, because both asked for it. Someone's other unpublished changes stay unpublished.
- **Refused** when the shift has started, the week is locked, the shift changed since it was offered, or someone else got it first. A manager without admin access can't approve anything they are part of.
- **Limits:** 200 open at once in a store. Asking and offering count towards the 20 a day a person can send. Staff see names only, never emails or a change nobody published, and nothing further than six weeks ahead. No messages are sent, and the screens say so.
- **To swap two shifts on different days**, each person offers theirs. On the same day a manager changes both on the Roster, since each person has a shift that day already. An open shift can't be edited: close it and make another.

## Where someone works: job areas (27 Dec 2026)

```mermaid
flowchart LR
  store["Store form (owner)<br/>areas: Kitchen, Bar"] --> pick
  person["Staff form<br/>areas this person works in"] --> pick
  saved["Saved shift<br/>optional area"] --> pick
  pick["shiftAreaFor in @eebra/core/job-areas<br/>picked one, else the saved shift's, else the person's only one"] --> shift["Roster shift<br/>copy of areaId and name"]
  shift --> published["Published copy"] --> seen["My shifts, tablet, print"]
```

- **Optional.** A store without areas sees nothing new, and a person with none ticked can work anywhere.
- **A copy, like the times.** A shift keeps the area's id and its name. Renaming an area isn't a change staff are told about, and an area taken off the list stays on shifts that already have it.
- **Warns, never blocks a manager.** They can put anyone in any area and the roster marks it. Fill puts usual shifts in as they were set, Suggest only adds people to their own areas and never moves a shift that has an area, and an open shift in an area is only offered to people who work there.
- **Publishing:** a new area is shown to staff and needs no agreement. It never changes pay.

## Sending hours to Xero (27 Dec 2026)

Built and switched off. Without `XERO_CLIENT_ID`, `XERO_CLIENT_SECRET`, `XERO_RETURN_URL` and `XERO_TOKEN_KEY` (32 bytes, base64) `GET /stores/:storeId/xero` says `{ available: false }`, every other route is a 404, `/me` says `xero: false`, and the web shows nothing of it.

```mermaid
sequenceDiagram
  participant O as Owner or manager
  participant E as Eebra API
  participant T as DynamoDB
  participant X as Xero
  O->>E: Connect (owner only)
  E->>T: State and verifier, 10 minutes, one use
  E-->>O: Address of Xero's sign in
  O->>X: Signs in and says yes
  X-->>O: Back to /xero/return with a code
  O->>E: Code and state
  E->>X: Swap the code for tokens
  E->>T: Tokens, locked, and a place among the five
  O->>E: Send this pay period (what they saw)
  E->>T: Work the hours out again, stop if they changed
  E->>X: Timesheets already there?
  loop each person, 8 a request
    E->>T: "sending", with what is about to go
    E->>X: One draft timesheet, with a repeat key
    E->>T: sent, failed with Xero's reason, or not sure
  end
  O->>E: Asks again until nobody is left
```

- **Whose hours:** worked out on the server (`readWorkedHours`) by the same code as Reports, never taken from the browser. Nothing goes while any clock time in the period waits for a decision, so nobody can send their own unapproved hours.
- **Never twice:** a person's item is claimed with a version check before the call. A lost answer is "unsure" and is looked for in Xero before anything goes again. Any other timesheet of theirs that shares a day stops them. Nothing in Xero is ever changed or replaced.
- **Too many requests:** the pause Xero asks for is saved on the connection, so the whole store waits. The page counts down and carries on; at the day's limit it stops.
- **Tokens:** a refresh token works once, so one request at a time may swap it and the others wait. When Xero says no twice, the store is asked to connect again.
- **What is kept from Xero:** names, ids, pay items and pay calendars. Everything else in its answers is dropped as it is read (`readXeroPeople`).
- **Not sent:** dollar allowances, paid personal leave and people Eebra can't cost. The page lists them.
- **Parts:** `send-records.ts` knows nothing about Xero and is for any later payroll product; `xero/` holds the client, the connection and the sending; `@eebra/core/xero-timesheets` is the pure part. Tests use a pretend Xero (`test/fakes/xero.ts`).

## Click-through tests (27 Dec 2026)

`pnpm --filter @eebra/web journeys` builds the website, starts it beside the real backend on the tests' in memory table (`packages/web/journeys/server.mjs`), and drives a real Chrome through whole jobs: a new business from its first store to its first report, a one-off shift, a server that only answers with errors, an answer lost on the way back, double taps, a wrong PIN, closing an account and opening it again, and which pages a manager and a staff member are kept out of (what the API refuses is in the backend tests). It looks for the words a person would, and fails when a button is missing, greyed out or behind something else. It needs Chrome and no packages, AWS or sign in. The sign ins are made up tokens that only the tests' fake checker accepts, and calls to Amazon are answered inside the browser. GitHub runs it on every push. Add a journey with each new screen.

```mermaid
flowchart LR
  run[run.mjs] -->|starts| server[server.mjs]
  run -->|clicks and types| chrome[Chrome, one per person]
  chrome -->|pages on 5283| server
  chrome -->|API on 5299| server
  server --> app[Real Express app]
  app --> table[(In memory table)]
```

## Deploys to live (31 Dec 2026, not switched on yet)

Live is only ever changed by GitHub, never from a laptop. The job is `deploy-live` in `.github/workflows/ci.yml`.

```mermaid
flowchart LR
  merge[1 Merge into main] --> checks[2 Every check and journey]
  checks --> approve[3 Approve click<br/>GitHub environment live]
  approve --> pass[4 AWS swaps GitHub's signed note<br/>for a pass of up to an hour]
  pass --> deploy[5 sst deploy, stage production]
  subgraph live["Live AWS account"]
    role[Role eebra-live-deploy] --> parts[Table, sign ins, API, nightly job]
  end
  pass --> role
  deploy --> parts
  rule[Rule ProtectLive<br/>from the billing account] -. "can't delete the table, its backups or the sign ins" .-> live
```

- **No AWS key is saved in GitHub.** `infra/live-deploy-role.yaml` makes the role, run once by hand in the live account. It trusts only this repo's `live` environment, by owner and repo number, so a renamed or copied repo gets nothing.
- **Off until switched on.** The job is skipped unless the repo variable `LIVE_DEPLOYS` is `on`. Before turning it on, the GitHub environment `live` must exist with a required reviewer, `main` as its only branch, and the secret `LIVE_DEPLOY_ROLE`. Otherwise GitHub makes the environment itself, with no approval.
- **Only the newest main.** An old approval is refused, so old code can't go over new. To go back a version, revert the commit and approve that.
- **One at a time.** Runs on `main` don't stop each other, and deploys queue. Never press Cancel on a running deploy: it can leave SST's lock behind, and then someone has to run `sst unlock --stage production` with admin access to live.
- **Public logs.** The repo is public, so live returns no outputs and its address, pool and account number are blanked out of the log.
- **Sign ups are closed on live** (`allowAdminCreateUserOnly`), until that line is taken out on launch day.

### The table's speed limit

On both stages the table does at most 1,000 reads and 200 writes a second, and `gsi1` 200 of each. AWS treats these as targets, so a short burst can pass them. Once the AWS SDK has used up its own tries, the API answers 503 (`table-busy.ts`) and the website says "Eebra is temporarily unavailable. Try again in a minute". A tap on the kiosk is kept and sent later, as with any server failure. For that to hold, a route that turns a refused save into a 409 must ask `wasRefused`, never check for `TransactionCanceledException` alone, since a busy table cancels transactions too.

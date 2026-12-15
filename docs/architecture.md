# Eebra architecture

How Eebra fits together today, from the outside in, following the C4 levels: context, containers, components. GitHub renders the Mermaid blocks below.

Everything runs in one AWS account in `ap-southeast-2`, defined in `sst.config.ts` (SST v4).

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
  guard --> attention["/attention<br/>every store the caller can access:<br/>hours, staff, shifts this week and next"]
  guard --> gate["requireStoreAccess<br/>owner or manager, store scope, store in caller org"]
  guard --> staffGate["staff.ts own store check<br/>same rules, to be replaced by requireStoreAccess"]
  guard --> owners["ownersOnly"]
  guard --> managers["/managers<br/>owner only: invite, list, change stores, remove"]
  managers -- "AdminCreateUser, AdminGetUser, AdminDeleteUser" --> pool["Cognito user pool"]

  gate --> templates["/stores/:storeId/shift-templates"]
  gate --> rosters["/stores/:storeId/rosters<br/>load a week, assign and clear a cell,<br/>fill empty cells from standing shifts"]
  staffGate --> staff["/stores/:storeId/staff"]
  guard --> stores["/stores<br/>list: owners every store, managers their storeIds<br/>create, edit, delete: owners only<br/>delete blocked while the STORE# partition has items"]
  owners -. "on create, edit, delete" .-> stores

  core["@eebra/core<br/>types, shift-math, roster-week, cover-check,<br/>standing-shifts, constants"]
  templates -. "measureShift" .-> core
  rosters -. "measureShift, week dates, planStandingFill" .-> core
  staff -. "types" .-> core
  stores -. "types" .-> core
  attention -. "week dates" .-> core

  table[("EebraTable")]
  guard --> table
  gate --> table
  me --> table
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
  dashboard --> client["api-client.ts<br/>callApi, one function per endpoint"]
  storesPage --> client
  picker --> client
  staffPage --> client
  shiftsPage --> client
  rosterPage --> client
  client -- "reads the access token" --> amplify
```

### Needs attention

The Dashboard makes **one** call, `GET /attention?today=YYYY-MM-DD`, instead of three per store. With the account's Lambda concurrency limit of 10, an owner with four stores would otherwise fire twelve calls at once and some would be throttled.

The route returns raw data for each store the caller can access (owners every store in the org, managers their `storeIds`): opening hours, week start day, staff, and every shift from the day before this week to the end of next week. It decides nothing. `collectAttention` in `@eebra/core` turns that into the list in the browser, using the browser's own date, and is unit tested. Nothing is stored.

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

Routes, all owner only: `GET /managers` (status invited or active, read from Cognito), `POST /managers`, `PATCH /managers/:userId` with `{ storeIds }`, and `DELETE /managers/:userId`. Delete removes the Cognito user first and then the `USER#` item, so a retry after a failure still finishes. An email that already has an Eebra account gets a 409, and an org can have up to 10 managers.

The API Lambda has one extra IAM permission for this, `AdminCreateUser`, `AdminGetUser` and `AdminDeleteUser` on this user pool only. No new AWS resources.

### Standing shifts

Each staff member can have a usual week: a shift template for each weekday, or none. A roster week is only filled from it when someone presses "Fill from standing shifts". Loading a week never writes anything.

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
4. The API reads the store's staff, shift templates and the week's existing shifts (three Queries).
5. `planStandingFill` decides what to add. It skips days before today, closed days, cells that already hold a shift and templates that were deleted.
6. The API writes each new shift with a check that the cell is still empty, ten at a time, and returns what was added and what was skipped and why.

No new AWS resources. A fill is one Lambda run with at most one write per person per day.

## Data model

One DynamoDB table, keys `PK` and `SK`, plus index `gsi1` on `GSI1PK` and `GSI1SK`. IDs are ULIDs.

| Item | PK | SK | Written by |
| --- | --- | --- | --- |
| Org | `ORG#<orgId>` | `META` | post confirmation Lambda |
| User | `ORG#<orgId>` | `USER#<userId>` (gsi1 `SUB#<sub>` / `USER`) | post confirmation Lambda (owners), `/managers` (managers) |
| Store | `ORG#<orgId>` | `STORE#<storeId>` | `/stores`, includes optional `openingHours` |
| Staff | `STORE#<storeId>` | `STAFF#<staffId>` | `/stores/:storeId/staff`, includes optional `standingShifts` |
| Shift template | `STORE#<storeId>` | `TEMPLATE#<templateId>` | `/stores/:storeId/shift-templates` |
| Roster week | `STORE#<storeId>` | `ROSTER#<weekStart>` | `/stores/:storeId/rosters`, created on the first assign |
| Roster shift | `STORE#<storeId>` | `ROSTER#<weekStart>#SHIFT#<date>#<staffId>` | `/stores/:storeId/rosters`, including the fill |

A roster shift keeps a copy of the template's name, times and break taken at assign time, so editing a template never changes an existing roster. Paid hours are calculated with `measureShift` on read. Loading a week is one Query on `begins_with(SK, "ROSTER#<weekStart>")`, which returns the header and every shift. There is one shift per staff member per day.

A store can hold `openingHours`, a map keyed `"1"` (Monday) to `"7"` (Sunday). Each day is `null` for closed or `{ open, close, minStaff }` with `HH:MM` times, close after open on the same day (`24:00` allowed for midnight) and `minStaff` from 1 to 20. A store without the field has no hours set, and the cover check is skipped for it.

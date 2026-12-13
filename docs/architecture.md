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

Both Lambdas write logs to CloudWatch with one week retention.

## Level 1: context

```mermaid
flowchart LR
  manager["Store owner or manager<br/>builds stores, staff, shifts and rosters"]
  eebra["Eebra<br/>roster and wage web app"]
  email["Cognito default email sender<br/>verification codes"]

  manager -- "uses in a browser" --> eebra
  eebra -- "sends sign up codes through" --> email
  email -- "verification email" --> manager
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

  gate --> templates["/stores/:storeId/shift-templates"]
  gate --> rosters["/stores/:storeId/rosters<br/>load a week, assign and clear a cell"]
  staffGate --> staff["/stores/:storeId/staff"]
  owners --> stores["/stores<br/>opening hours and minimum staff per weekday<br/>delete blocked while the STORE# partition has items"]

  core["@eebra/core<br/>types, shift-math, roster-week, cover-check, constants"]
  templates -. "measureShift" .-> core
  rosters -. "measureShift, week dates" .-> core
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

## Data model

One DynamoDB table, keys `PK` and `SK`, plus index `gsi1` on `GSI1PK` and `GSI1SK`. IDs are ULIDs.

| Item | PK | SK | Written by |
| --- | --- | --- | --- |
| Org | `ORG#<orgId>` | `META` | post confirmation Lambda |
| User | `ORG#<orgId>` | `USER#<userId>` (gsi1 `SUB#<sub>` / `USER`) | post confirmation Lambda |
| Store | `ORG#<orgId>` | `STORE#<storeId>` | `/stores`, includes optional `openingHours` |
| Staff | `STORE#<storeId>` | `STAFF#<staffId>` | `/stores/:storeId/staff` |
| Shift template | `STORE#<storeId>` | `TEMPLATE#<templateId>` | `/stores/:storeId/shift-templates` |
| Roster week | `STORE#<storeId>` | `ROSTER#<weekStart>` | `/stores/:storeId/rosters`, created on the first assign |
| Roster shift | `STORE#<storeId>` | `ROSTER#<weekStart>#SHIFT#<date>#<staffId>` | `/stores/:storeId/rosters` |

A roster shift keeps a copy of the template's name, times and break taken at assign time, so editing a template never changes an existing roster. Paid hours are calculated with `measureShift` on read. Loading a week is one Query on `begins_with(SK, "ROSTER#<weekStart>")`, which returns the header and every shift. There is one shift per staff member per day.

A store can hold `openingHours`, a map keyed `"1"` (Monday) to `"7"` (Sunday). Each day is `null` for closed or `{ open, close, minStaff }` with `HH:MM` times, close after open on the same day (`24:00` allowed for midnight) and `minStaff` from 1 to 20. A store without the field has no hours set, and the cover check is skipped for it.

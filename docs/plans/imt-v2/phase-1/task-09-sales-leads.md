# Task 1.9: Sales leads (take, schedule, call result, deal, lost reason, later)

**Phase:** 1 · **Depends on:** 1.1 (Sales role), 1.2 (stages and the stage-move helper), 1.3 (the qualified gate), 1.7 (brands, for the plan list), 1.8 (the hand-off record) · **Size:** L (4–5 days)
**Implementer:** Claude for the server (role checks, the take race, money fields); agy for the page and dialogs, reviewed by Claude
**Plan:** [plan.md](../plan.md) §1 step 7, §2 D6, §3.1, §3.2, §3.7, §7 (calling hours)

## Why
Step 7 of the process: once business development gives a company to Sales, one Sales person
takes it, books a call, records what happened and closes it as Won (with the deal), Lost (with a
reason) or Later (with a date). Afterwards Sales works from one page with six tabs, and the
Manager can see how long each new lead has waited against the "answer within 2 working hours"
promise.

## What exists today
- Call log: table `call_logs` (`server/database.ts:137-142`), outcome list widened at boot from
  `callOutcomes` (`shared/calls.ts:10-19`) by `widenCallLog` (`server/crm-schema.ts:53-89`), which
  also adds `next_action_at`. Only CALLBACK and FOLLOW_UP may carry a date
  (`datedCallOutcomes`, `shared/calls.ts:45`).
- The one writer of a call is `recordCall` (`server/calls.ts:41-90`): append-only, never touches
  qualification, stops queued sequences on INTERESTED / MEETING_BOOKED / NOT_INTERESTED
  (`server/calls.ts:29-33`), audits `lead.call_logged` and notifies.
- Routes: `POST /api/projects/:projectId/leads/:leadId/calls` (`server/app.ts:2708-2714`),
  `GET /api/projects/:projectId/calls` and `POST …/leads/:leadId/call-status`
  (`server/calls.ts:122-236`). The Calls page is `src/Calls.tsx`, the lead's call tab
  `src/LeadCalls.tsx`.
- Manual pipeline status: `lead_status_events` (`server/crm-schema.ts:22-31`), current value read
  through `pipelineStatusSql` (`server/crm.ts:23-26`; 1.2 replaces it with `stageSql`), changed with a stale check (409) by
  `PUT …/pipeline-status` (`server/crm.ts:105-135`). Task 1.2 turns this into the stage.
- Lead ownership `leads.assigned_to` is the business-development owner (step 2). It is released
  when an account is removed or loses the project by `releaseAssignments`
  (`server/auth.ts:174-198`, callers at `:543`, `:746`, `:767`, `:813`).
- Settings are key/value rows in `settings` (`server/database.ts:66`), written with
  `INSERT … ON CONFLICT(key) DO UPDATE` (pattern at `server/app.ts:2928`).
- Time zones: `parseTimeZone` (`shared/lead-filters.ts:327`), `calendarDayInTimeZone`
  (`shared/lead-filters.ts:406`), `dayStartIsoInTimeZone` (`shared/lead-filters.ts:422`) and the
  server's `tzSchema` (`server/lead-filters.ts:59`).
- Project deletion finds every table from the schema (`server/project-delete.ts:58-76`), and
  `foreign_keys` is ON (`server/database.ts:62`), so new tables with `project_id` and FKs are
  deleted with the project automatically.
- There are no deals anywhere. `AGENTS.md:11` says "No deals, commissions, orders"; task 0.3
  widens that line before this task starts.
- Mock-up (line numbers as of 13 Dec 04:47; the file is still being edited, so grep the function
  name if they move): `renderSales` (`IMT-prototype.html:9501`), tabs `SALES_TABS` (`:9452`),
  the tab rule `salesStep` (`:9443`), row actions `salesActions` (`:9466`), row `salesRow`
  (`:9480`), `openScheduleCallDialog` (`:9522`), `openCallResultDialog` (`:9565`),
  `openLaterDialog` (`:9606`), the lead-page panel `renderSalesPanel` (`:9629`), and
  `openDealDialog` (`:7669`) with `saveDeal` (`:6056`).

### Contract with earlier tasks (names this task assumes)
- 1.1 ([task-01-sales-role.md](task-01-sales-role.md)): `accounts.role` allows `'sales'`;
  `Role` and `roleLabels` live in `shared/roles.ts`; `salesGuard` (`server/roles.ts`) refuses a
  Sales account on every project route not in its allowlist. Every Sales route below is added to
  that allowlist (1.1 says tasks 1.8 to 1.10 do this).
- 1.2 ([task-02-stages-and-migration.md](task-02-stages-and-migration.md)): stage keys `NEW, ASSIGNED, QUALIFIED, NOT_A_FIT, CONTACTED, REPLIED,
  AUDIT_SENT, CALL_BOOKED, PROPOSAL, WON, LOST, LATER` in `shared/stages.ts` (`shared/crm.ts`
  re-exports), read with `stageSql` / `currentStage` (`server/stages.ts`, replacing
  `pipelineStatusSql`). A person's move is `moveStage(db, { projectId, leadId, to, from, reason,
  user })` (`server/stages.ts`), which writes the `lead_status_events` row (with `cause` and
  `reason`) and the audit event in the caller's transaction; a stale `from` is a 409.
  1.2 refuses a manual move to LATER on `PUT …/pipeline-status` (400 "Use Later in Sales leads,
  with a date."); this task's Later route is the only way in. 1.2 lets Sales set CALL_BOOKED,
  PROPOSAL, WON and LOST by hand on companies at REPLIED or later (see Open question 8).
- 1.3 ([task-03-qualified-gate.md](task-03-qualified-gate.md)): the gate is `assertStageOpen` (`server/gate.ts`); `recordCall` and the contact reveal
  pass for companies at REPLIED or later, which every hand-off is.
- 1.8 ([task-08-give-to-sales.md](task-08-give-to-sales.md)): table `sales_handoffs`, one row
  per lead (unique index `one_handoff_per_lead`), with `note`, `source`, `requested_owner_id`
  (never changes), `owner_id` (who in Sales has it now; NULL = anyone), `given_by_id` (NULL only
  for `BEFORE_V2` rows from the 1.2 migration), `given_by`, `given_at`. This task reuses
  `owner_id` and adds the columns below.

## What changes

### Data
All additive, in a new `server/sales-schema.ts` (`installSalesSchema(db)`, called from
`server/database.ts` after `installCrmSchema` at `:175`).

```sql
-- When Sales took it, and the Later date (D6). owner_id already exists (1.8).
ALTER TABLE sales_handoffs ADD COLUMN taken_at TEXT;          -- ISO, set by Take or first schedule
ALTER TABLE sales_handoffs ADD COLUMN later_on TEXT;          -- YYYY-MM-DD in the working-hours zone
ALTER TABLE sales_handoffs ADD COLUMN updated_at TEXT;        -- stale check for owner changes

CREATE TABLE IF NOT EXISTS sales_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  scheduled_at TEXT NOT NULL,                 -- UTC ISO
  channel TEXT NOT NULL,                      -- PHONE | VIDEO (validated by the API)
  caller_id INTEGER NOT NULL REFERENCES accounts(id),
  status TEXT NOT NULL DEFAULT 'SCHEDULED',   -- SCHEDULED | DONE | MOVED | CANCELLED
  result TEXT,                                -- OFFER | WON | LOST | LATER | NO_ANSWER when DONE
  call_log_id INTEGER,                        -- the call_logs row written for the result; no FK,
                                              -- because widenCallLog rebuilds call_logs
  created_by_id INTEGER NOT NULL REFERENCES accounts(id),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, closed_at TEXT
);
CREATE INDEX IF NOT EXISTS sales_calls_lead ON sales_calls(project_id, lead_id, id DESC);
CREATE INDEX IF NOT EXISTS sales_calls_caller ON sales_calls(caller_id, status, scheduled_at);
-- At most one booked call per company: makes "schedule" race-safe.
CREATE UNIQUE INDEX IF NOT EXISTS sales_calls_one_open
  ON sales_calls(project_id, lead_id) WHERE status = 'SCHEDULED';

CREATE TABLE IF NOT EXISTS deals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL,                      -- WON | LOST
  plan TEXT NOT NULL DEFAULT '',              -- a brand service name (1.7) or free text
  setup_fee INTEGER,                          -- whole currency units, 0..10,000,000
  monthly_value INTEGER,                      -- whole currency units, 0..10,000,000
  minimum_term_months INTEGER,                -- 1..60
  currency TEXT NOT NULL DEFAULT 'USD',       -- ISO 4217, from the workspace list
  lost_reason TEXT NOT NULL DEFAULT '',
  created_by_id INTEGER NOT NULL REFERENCES accounts(id), created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_by TEXT, updated_at TEXT NOT NULL,
  UNIQUE(project_id, lead_id)
);
```

- One deal per company; editing it updates the row and writes an audit event with the old and
  new values (the stage history already records Won → Lost moves).
- Enum columns are validated by the API, not a CHECK, as `server/crm-schema.ts:15-16` does, so a
  new value never needs a rebuild.
- Settings (rows in `settings`, read with defaults when absent):
  - `sales_working_hours` = `{"time_zone":"Asia/Dubai","days":[1,2,3,4,5],"start":"09:00","end":"18:00","answer_within_minutes":120}`
    (ISO weekdays, Monday = 1). Default Monday to Friday, 09:00–18:00 Dubai (see Open questions).
  - `deal_currencies` = `["USD","AED","EUR","GBP"]`, first one is the default.
- Existing rows: none to fill. The reason for a move to Lost is also written to
  `lead_status_events.reason` (`TEXT NOT NULL DEFAULT ''`, added by 1.6 for Not a fit, or by 1.2
  if it lands first), so the 1.2 migration can record "Not interested" for companies it maps from
  NOT_INTERESTED without a `deals` row. The Sales panel shows `deals.lost_reason` when a deal
  exists, else the reason of the latest move to LOST.

### Server
New `server/sales.ts` with `installSales(app, db, getProject, clock)` registered next to
`installCalls` (`server/app.ts:565`), and `shared/sales.ts` for types, labels and the pure rules.

**Pure rules (`shared/sales.ts`), tested without the database:**
- `salesStep(row, today)` returns `'new' | 'schedule' | 'call' | 'offer' | 'later' | 'closed'`:
  1. stage WON or LOST → `closed`
  2. `later_on` set and `later_on > today` → `later`
  3. `owner_id` null → `new` (this includes a Later whose date came and whose owner has left: D6)
  4. stage PROPOSAL → `offer`
  5. an open `sales_calls` row → `call`
  6. otherwise → `schedule` (this includes a Later whose date came, for its owner: D6)
- `workingMinutesBetween(fromIso, toIso, hours)`: minutes inside the working days and hours,
  in `hours.time_zone`. The waiting timer is `workingMinutesBetween(given_at, taken_at ?? now)`.
  `overdue` when it reaches `answer_within_minutes`; `nearly` from 75% (the mock-up warns at
  90 of 120 minutes, `IMT-prototype.html:9487`).
- `inWorkingHours(iso, hours)`: used to refuse a call outside the hours.

**Routes.** All sales routes check the role first (403), then reach the project with
`getProject` (`server/app.ts:195-200`, 404), then find the lead in that project (404), the same
order as the mailbox routes (`AGENTS.md` mailbox invariant). 1.1 has no such
guard for BDAs (Sales is deny-by-default through `salesGuard`), so this task adds `salesOrAdmin`
to `server/roles.ts` (same shape as `adminOnly`, `server/auth.ts:127-129`): it reads only
`req.user.role` and answers 403 for a BDA. Every Sales route below is added to 1.1's Sales
allowlist; 1.1's test 12 walks the router and fails on any project route that is neither
allowed nor refused on purpose. All writes run in one transaction and need CSRF like
every other write.

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/projects/:projectId/sales?who=all\|mine` | Sales, Manager | 200 `SalesLeads`; 403 BDA; 404 project |
| `GET /api/projects/:projectId/leads/:leadId/sales` | any project member | 200 `LeadSales` or `null`; 404 |
| `POST /api/projects/:projectId/leads/:leadId/sales/take` | Sales | 200 `LeadSales`; 403 BDA and Manager; 404; 409 taken / not given / closed |
| `PUT /api/projects/:projectId/leads/:leadId/sales/owner` | Manager | 200; 400 person not Sales in this project; 409 stale |
| `POST /api/projects/:projectId/leads/:leadId/sales/calls` | Sales, Manager | 201 `LeadSales`; 400 time or caller; 403; 404; 409 stage or taken |
| `POST /api/projects/:projectId/leads/:leadId/sales/calls/:callId/result` | Sales, Manager | 200; 400 missing part; 403; 404 call; 409 call not open |
| `PUT /api/projects/:projectId/leads/:leadId/sales/deal` | Sales, Manager | 200; 400 values; 403; 409 stage or stale |
| `POST /api/projects/:projectId/leads/:leadId/sales/later` | Sales, Manager | 200; 400 date; 403; 409 stage |
| `GET /api/settings/working-hours` | signed in | 200 |
| `PUT /api/settings/working-hours` | Manager (`adminOnly`) | 200; 400; 403 |

Callers: `src/SalesLeads.tsx` (list and tabs), `src/SalesDialogs.tsx` (the four dialogs),
`src/LeadSales.tsx` (the Sales panel on the lead page), Today (task 1.10) and the header action
(task 1.11).

**Rules per route:**
- No hand-off row → 409 "Give this company to Sales first." Stage WON or LOST on take, schedule
  or later → 409 "This company is closed. Open the deal to change it."
- Sales acting on a company another Sales person owns → 403 "Omar has this company." (only the
  Manager changes the owner, as `AGENTS.md:402` does for lead ownership).
- **Take** is first come, first served, in one statement:

  ```sql
  UPDATE sales_handoffs SET owner_id = :me, taken_at = :now, updated_at = :now
  WHERE project_id = :projectId AND lead_id = :leadId AND owner_id IS NULL
  ```

  `changes = 0` → read the row: 409 "Hana took this company first." (or the not-given / closed
  409s above). Audit `sales.taken`; `notifyLead` to the person who gave it. A Later row with no
  owner (D6 "goes to New") is taken the same way and its `later_on` is cleared.
- **Owner change** (Manager): body `{ account_id: number | null, updated_at }`; the person must be
  an active `sales` account that `canReach` the project (`server/app.ts:201-210`), else 400. A
  different `updated_at` → 409 "Someone else changed this. Refresh first." Audit
  `sales.owner_changed`.
- **Schedule or move a call**: body `{ scheduled_at, channel: 'PHONE'|'VIDEO', caller_id }`.
  - `scheduled_at` must be at least 5 minutes ahead, at most 60 days ahead, and
    `inWorkingHours`; else 400 "Calls are 09:00 to 18:00, Monday to Friday (Dubai time)." built
    from the setting.
  - Sales may only name themselves as caller (403 otherwise); the Manager may name any active
    Sales account that reaches the project (400 otherwise).
  - If nobody owns the company, the take statement above runs first with the caller as owner;
    it may 409.
  - An open call is set to `MOVED` (with `closed_at`) and a new `SCHEDULED` row inserted; the
    partial unique index turns a double booking into a 409.
  - Allowed from stages REPLIED, AUDIT_SENT, CALL_BOOKED and LATER; else 409. Clears `later_on`.
    Moves the stage to CALL_BOOKED through `moveStage` if it is not already there. Audit
    `sales.call_scheduled` or `sales.call_moved` with the time and channel.
- **Call result**: body
  `{ result, notes, next_slot?, later_on?, deal? }`, notes up to 4000 characters.
  - The call must be this lead's and `SCHEDULED` (404 / 409 "There is no booked call to record.").
  - It is marked `DONE` with the result, and one `call_logs` row is written through
    `recordCall` (`server/calls.ts:41`), so calls stay in one log and the Calls page, the lead's
    Calls tab and team activity count them. Mapping:

    | Result (UI) | `sales_calls.result` | `call_logs.outcome` | Stage after | Also needs |
    |---|---|---|---|---|
    | Send an offer | OFFER | INTERESTED | PROPOSAL | — |
    | Won | WON | INTERESTED | WON | `deal` |
    | Lost | LOST | NOT_INTERESTED | LOST | `deal.lost_reason` |
    | Later | LATER | CALLBACK, `next_action_at = later_on` | LATER | `later_on` |
    | No answer | NO_ANSWER | NO_ANSWER | stays CALL_BOOKED | `next_slot` (a new booked call) |

    A missing part → 400 naming it ("Choose when to try again." / "Write why it was lost.").
- **Deal**: body `{ outcome: 'WON'|'LOST', plan, setup_fee, monthly_value, minimum_term_months,
  currency, lost_reason, updated_at? }`.
  - WON needs a plan and a monthly value; LOST needs a lost reason (1–300 characters).
  - Money is a whole number 0..10,000,000; term 1..60 months; currency must be in
    `deal_currencies`; else 400.
  - Allowed from stages PROPOSAL, WON and LOST (and from CALL_BOOKED through the result route);
    else 409. A move to LOST passes the reason to `moveStage`, which keeps it in
    `lead_status_events.reason`. Editing an existing deal needs its `updated_at`; a different one → 409.
  - Upserts the row, moves the stage to WON or LOST if different, cancels an open call. Audit
    `sales.deal_saved` with outcome, plan, values and currency, never the call notes.
- **Later**: body `{ later_on }`, a calendar day (`calendarDay`, `server/validation.ts:80`) after
  today in the working-hours zone and at most 365 days ahead, else 400. Allowed from REPLIED,
  AUDIT_SENT, CALL_BOOKED and PROPOSAL; else 409. Sets `later_on`, keeps the owner (D6; takes it
  for a Sales caller when unowned), cancels an open call, moves the stage to LATER. Audit
  `sales.later`.
- **D6, owner leaves**: `releaseAssignments` (`server/auth.ts:174`) also runs
  `UPDATE sales_handoffs SET owner_id=NULL, updated_at=? WHERE owner_id=?` (with the same project
  scope) and `UPDATE sales_calls SET status='CANCELLED', closed_at=? WHERE caller_id=? AND
  status='SCHEDULED'` (same scope), in its transaction, with one audit line. Task 1.1 must call it
  when an account's role changes away from `sales` too. No timer: "the date came" is read at
  request time by `salesStep`, so nothing runs in the background.
- **List** (`GET …/sales`): every hand-off row of the project whose lead is not archived, with the
  step, the owner, the waiting minutes (step `new` only), the next booked call, `later_on`, the
  deal summary, the note, who gave it and when, the contact name and phone (the gate of 1.3
  allows them at REPLIED and later), brand (1.7) and score. `who=mine` keeps rows the viewer owns
  plus rows nobody owns (as the mock-up does, `:9504`); default `all`. A Manager may also send
  `who=<accountId>` (that person's "Mine", used by View as, task 1.12); from Sales any other
  value → 400. Order: `new` by waiting
  time, longest first; `call` by call time; `later` by date; others by hand-off time, newest
  first. `closed` is limited to the newest 200. Counts for every tab are returned with the rows.
- `createApp` gets an optional `clock?: () => number` (default `Date.now`) used by the sales
  module only, so tests can fix "now".

### UI
- **Navigation.** New project view `'sales'` in `View` (`shared/project-nav.ts:1-12`) and the
  route list (`src/navigation.ts:16-28`); nav item "Sales leads" in the Outreach group
  (`shared/project-nav.ts:41-48`) with a badge of the `new` count, shown to Manager and Sales
  only (the role filter in `visibleNavGroups`, `shared/project-nav.ts:68`, which 1.1 widens).
  Rendered in `src/App.tsx` next to Calls (`:722`).
- **Sales leads page** (`src/SalesLeads.tsx`, mock-up `renderSales`, `:9501`):
  - Heading "Sales leads" with "N open". Sales also sees the pills "All of Sales" / "Mine".
  - Tabs with counts: New · Call to schedule · Call booked · Offer waiting · Later · Won or lost.
  - Row: chip "Waiting 1h 30m" on New (warning style from 75% of the target, text
    "Over 2 working hours" once overdue), "Call again 15 Jan" on Later, "Won"/"Lost" on closed;
    company name (opens the lead), brand chip, the hand-off note (on Call booked: the call time
    first), "Contact · phone · from <giver>", the owner or "No one yet", and the buttons:

    | Tab | Buttons (mock-up `salesActions`, `:9466`) |
    |---|---|
    | New | Schedule call · **Take** (Sales only) |
    | Call to schedule | Later · **Schedule call** |
    | Call booked | Move call · **Call result** |
    | Offer waiting | Later · Lost · **Won** |
    | Later | Schedule call |
    | Won or lost | Open deal |

  - Empty state "Nothing here now", with "When business development marks a company as
    interested, it shows up here." on New and "Leads move here when you mark them." elsewhere.
  - Take toast: "You have <company>. Next: schedule the call." A 409 shows the server's message
    and reloads the list.
- **Dialogs** (`src/SalesDialogs.tsx`):
  - "Schedule a call with <company>": contact and phone; "When (Dubai time)" with the next five
    free half-hour slots inside working hours as pills plus "Other time" (date and time, read
    in the working-hours zone; the label names that zone); "How": Phone / Video meeting; "Who
    calls" (a select for the Manager, fixed to "You" for Sales). Buttons "Cancel" and
    "Book the call". Toast "Call booked: <slot>".
  - "Result of the call with <company>": "What happened" pills Send an offer · Won · Lost ·
    Later · No answer; "Note" (placeholder "Budget, date, who decides"). No answer adds a
    "Next try" time picker; Later adds the date; Won and Lost turn the same dialog into the deal
    form (one request). Button "Save result". Toasts "Saved. Offer waiting for <company>" and
    "Saved. Next try: <slot>".
  - "Deal — <company>": Plan (the services of the workspace brands from 1.7, plus "Other" with a
    text field), "Setup fee (<currency>)", "Monthly value (<currency>)", "Minimum term
    (months)", Currency, Outcome Won / Lost, "Reason" when Lost (placeholder "e.g. Budget
    freeze, in-house hire, timing"). Buttons "Cancel" and "Save deal". Toasts
    "Deal saved · $1,500/mo" or "Deal marked lost".
  - "Call <company> again later": "When" with pills for 2 weeks, 1 month, 2 months, 3 months
    from today, plus a date field. Button "Save". Toast "<company>: call again 15 Jan".
- **Lead page** (`src/LeadSales.tsx`, mock-up `renderSalesPanel`, `:9629`): a "Sales" panel
  in the overview when a hand-off exists: tab chip, owner or "No one yet", the note,
  "Given by <name>, <date>", the deal summary, and the same buttons as the list for Sales and
  Manager. BDA sees the panel without buttons.
- **Settings → Working hours** (Manager): days, start, end, time zone, "Sales answers within"
  minutes. Wording: "Calls can be booked only inside these hours. The waiting time on Sales leads
  counts only these hours."

### Access rules
- Sales leads, taking, scheduling, results, deals and Later: Sales and Manager only; BDA 403.
  Project reach as everywhere: 404.
- Sales takes only for itself and acts only on companies it owns or nobody owns; only the Manager
  gives a company to a named Sales person or moves it between them.
- A Sales owner or caller must be an active `sales` account that reaches the project; this never
  widens access.
- Invariant to add to `AGENTS.md`: "Sales leads (server/sales.ts, shared/sales.ts): one hand-off
  per company. Take is first come, first served by a conditional UPDATE; at most one booked call
  per company (partial unique index). Only the Manager assigns a Sales owner; Sales takes only for
  itself. A call result is written to call_logs through recordCall and never touches the
  qualification. Calls are booked only inside the working hours setting. A deal is one row per
  company, edited with a stale check and audited; call notes stay out of the audit log. Later
  returns to its owner on its date, read at request time, and to New when the owner has left."

## Tests (write these first)
In `tests/sales-leads.test.ts` unless named; fixture: one Manager, two BDAs, two Sales accounts,
two projects, a lead given to Sales by 1.8's route.

1. BDA member: `GET /sales`, take, schedule, result, deal, later each answer 403; nothing is
   written.
2. Sales account not a member of the project: every route answers 404; Sales member: 200.
3. Manager: `GET /sales` 200; take answers 403 ("Only Sales takes a lead"); owner change 200.
4. Take race: Sales A takes → 200 and `owner_id = A`; Sales B takes the same lead → 409 naming A;
   the row still has A. A lead id from the other project → 404.
5. Take on a lead with no hand-off → 409 "Give this company to Sales first."; on a Won lead → 409.
6. Sales B schedules a call on A's company → 403; Sales A names B as caller → 403; Manager names a
   BDA as caller → 400; Manager names B → 201 and B owns it.
7. Schedule outside working hours (Saturday 10:00 Dubai, Monday 08:30, Monday 18:00) → 400;
   Monday 17:30 → 201; in the past → 400; 61 days ahead → 400.
8. Schedule moves the stage to CALL_BOOKED with a `lead_status_events` row by the person; a
   second schedule marks the first call MOVED and leaves exactly one SCHEDULED row.
9. Result "Send an offer" → stage PROPOSAL, one `call_logs` row with outcome INTERESTED and the
   person's name, call DONE; lead `status`, `score`, `revision` and `reviewed` unchanged.
10. Result No answer without `next_slot` → 400; with it → a new SCHEDULED call, stage CALL_BOOKED.
11. Result Won without `deal` → 400; with a deal → `deals` row, stage WON, call log INTERESTED.
    Result Lost without a reason → 400; with one → stage LOST, call log NOT_INTERESTED.
12. Result Later with today's date → 400; with a future date → stage LATER, `later_on` set,
    call log CALLBACK with that `next_action_at`.
13. Deal validation: negative fee, term 0, term 61, currency "XYZ", WON without plan → 400. Edit
    with an old `updated_at` → 409. Won → Lost edit writes a stage event and an audit row.
14. D6 with a fixed clock: Later on 15 Jan for A → tab `later`; clock on 15 Jan 08:00 Dubai → tab
    `schedule` and owner A; remove A (`DELETE /api/users/:id`) → tab `new`, owner null, A's open
    calls CANCELLED; Sales B can take it.
15. Waiting timer in the list with a fixed clock: given Wednesday 10:00, now Wednesday 11:30 → 90
    minutes, `nearly`; given Friday 17:30, now Monday 09:45 Dubai → 75 minutes; given Saturday
    12:00, now Monday 09:30 → 30; at 120 → `overdue`. After Take the timer stops at `taken_at`.
16. `tests/sales-hours.test.ts`: `workingMinutesBetween` and `inWorkingHours` for the cases above,
    a custom Sunday–Thursday setting, a zone with daylight saving (Europe/London on the change
    day), and from > to → 0.
17. Working hours settings: researcher and Sales PUT → 403; start after end, empty days, unknown
    zone, 10 minutes → 400; GET returns the default when nothing is saved.
18. Audit: each write leaves one `sales.*` event; no event detail contains the call note or the
    hand-off note.
19. Project delete (`tests/project-delete.test.ts`): deleting a project with hand-offs, calls and
    deals removes them and `foreign_key_check` is empty; the other project's rows stay.
20. Archived lead: not listed; take → 409 "This company is archived."

## Acceptance
- [ ] The six tabs show the right companies with counts, for Sales ("All of Sales" / "Mine") and
      the Manager; BDA has no Sales leads item and gets 403 from the API.
- [ ] Two Sales people pressing Take together: one gets it, the other sees who did.
- [ ] A call can be booked only inside working hours, by phone or video, with who calls.
- [ ] Every call result writes one call-log entry and moves the stage as in the table.
- [ ] Won saves a deal (plan, setup fee, monthly value, minimum term, currency); Lost saves a
      reason; Later saves a date and returns to its owner on that date, or to New if they left.
- [ ] The New tab shows the waiting time in working hours and marks it over 2 working hours.
- [ ] Qualification, fit score and lead revision never change through any sales route.
- [ ] `AGENTS.md` scope (after 0.3) and the new invariant are in place.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Giving a company to Sales and the hand-off note: task 1.8.
- Today for Sales and the Manager's Sales table: task 1.10. The header action: task 1.11.
- Calendar invites, video links and reminders by email: not planned.
- The audit stage and "Audit sent": Phase 4 (task 4.3).
- Revenue in the scorecard: task 5.3. Commissions and orders: not planned.

## Open questions
1. Working days: the default here is Monday to Friday, 09:00–18:00 Dubai, because the UAE moved
   the working week to Monday–Friday in 2022. Does Innovista work Sunday to Thursday or Saturday
   at all? It is a setting either way.
2. Is the calling-hours rule (plan §7, "Calls 9 am to 6 pm only") about our hours or the
   recipient's local time? This task checks our working hours only; `shared/schedule.ts`
   (`countryTimezoneOffsetHours`, `:167`) could add the recipient's hours later.
3. May the Manager be the caller, or only Sales accounts? Assumed only Sales.
4. Does business development see deal values on the lead page, or only Won / Lost? Assumed they
   see them (team bookkeeping).
5. Currency list and default (USD, AED, EUR, GBP; USD first, as in the mock-up).
6. Confirm with 1.2 that its migration writes "Not interested" into `lead_status_events.reason`
   (the column 1.6 adds) for companies mapped from NOT_INTERESTED to Lost.
7. Should "Won or lost" show only the last 90 days by default?
8. 1.2 lets Sales set WON or LOST by hand on `PUT …/pipeline-status`, which would close a company
   with no deal and no lost reason. Proposed: once 1.9 lands, `PUT …/pipeline-status` refuses WON
   and LOST for everyone (400 "Record the deal in Sales leads.") and CALL_BOOKED (400 "Book the
   call in Sales leads."), so these moves always carry their data. PROPOSAL by hand stays.

# Task 1.10: Today for each role, and the Manager's per-person table

**Phase:** 1 · **Depends on:** 1.1 (roles), 1.2 (stages), 1.5 (Assign / Assign all), 1.8 (hand-off record), 1.9 (Sales leads and `salesStep`), 1.11 (the next action label, for task rows; can land in either order) · **Size:** M (2–3 days)
**Implementer:** agy for the page and the counting queries, reviewed by Claude (the `person` access rule is reviewed line by line)
**Plan:** [plan.md](../plan.md) §1, §3.2, §3.7 (team activity becomes the Manager's drill-down), §5 Phase 1 gate ("The Manager can see where each one is")

## Why
Each person opens IMT and sees what to do today for their part of the seven steps. The Manager
sees, on one page, which companies have no person, how each BDA and each Sales person is doing
today, and can drill into the existing team activity for any person.

## What exists today
- There is no Today page. A project opens on its overview (`src/App.tsx:593-700`), which shows
  totals (`Stat` cards, `:651-676`), project usage and `ConversionDashboard`
  (`src/ConversionDashboard.tsx`, mounted at `src/App.tsx:681`). The default project view is
  `'overview'` (`src/navigation.ts:50`).
- Team activity: `teamActivity(db, query, nowMs)` (`server/team-activity.ts:72`) returns one
  `TeamActivityRow` per account (`shared/team-activity.ts:3-20`) for a date range in the
  viewer's time zone (`resolveRange`, `server/team-activity.ts:29-50`, commit d8f994e). Calls are
  matched from `call_logs.created_by` and sent emails from `email_messages.created_by` with
  `status='SENT'`, both **by display name** (`server/team-activity.ts:61-70`, `:215-262`). Routes
  `GET /api/admin/team-activity` and `.csv` are `adminOnly` (`server/team-activity.ts:340-343`).
- The team activity UI lives inside Settings (`src/Settings.tsx:476`, component
  `src/TeamActivity.tsx:61`). Its per-person drill-down is a set of links to the lead list
  filtered by creator, owner, status or qualification (`src/TeamActivity.tsx:105-160`, built
  with `leadsFilterLink`, `src/navigation.ts:74`). It has range presets 7, 30, 90 days and
  custom (`src/TeamActivity.tsx:23`), and no URL of its own.
- The viewer's time zone comes from the browser (`browserTimeZone`, `src/TeamActivity.tsx:25-32`)
  and is checked on the server with `tzSchema` (`server/lead-filters.ts:59`).
- Calls due: the Calls queue orders by `call_logs.next_action_at` of the latest call
  (`latestCallSql`, `server/calls.ts:25-26`; queue at `server/calls.ts:131-170`).
- Stage history `lead_status_events` keeps `created_by_id` (`server/crm-schema.ts:22-31`), so
  per-person stage moves can be counted by account id.
- Mock-up (line numbers as of 13 Dec 04:47; grep the function name if they move):
  `renderToday` (`IMT-prototype.html:10002`, layout at `:10404-10411`), Manager panels
  `renderManagerPanels` (`:9730`), the stage strip `renderFlowStrip` (`:9721`), the BDA cells
  `renderMyDay` (`:9664`) and task groups `appendFlowTasks` (`:9710`) with `flowTasks`
  (`:9654`), Sales `renderSalesToday` (`:9769`), the cell `dayCell` (`:9644`), and the
  "Interested companies today" band (`:10145-10150`).

## What changes

### Data
- No new tables.
- Two settings rows in `settings` (`server/database.ts:66`), read with defaults:
  - `today_interested_target` = `3` (plan §1: "2 to 3 interested companies a day").
  - The per-BDA email target is **not** added here; that is task 2.7.
- `TeamActivityRow` (`shared/team-activity.ts:3`) gains two counts, filled by
  `teamActivity` for the same range and project filter, and added to the CSV:
  - `checked`: `lead_status_events` rows with `to_status IN ('QUALIFIED','NOT_A_FIT')` by
    `created_by_id`, in range.
  - `given_to_sales`: `sales_handoffs` rows by `given_by_id`, `given_at` in range (1.8).

### Server
New `server/today.ts` with `installToday(app, db, getProject)` registered next to
`installTeamActivity` in `server/app.ts` (import at `:74`). Shared types in `shared/today.ts`.

**Route:** `GET /api/projects/:projectId/today?tz=<IANA or offset>&person=<accountId>`

| Caller | `person` | Answer |
|---|---|---|
| any role | omitted or own id | 200, the payload for the caller's own role |
| Manager | another account's id | 200, the payload for that person's role (used by "View as", task 1.12, and by the Manager's table links) |
| BDA or Sales | another account's id | 403 "You can only see your own day." |
| Manager | an account that cannot reach this project, removed or unknown | 400 "That person does not work in this project." |
| anyone | project not reachable | 404 (through `getProject`, `server/app.ts:195-200`) |

The role and the right to pass `person` come only from `req.user` (the stored role of the
signed-in account). `tz` falls back to UTC like team activity.

**"Today"** is one calendar day in `tz`: `from = to = calendarDayInTimeZone(now, tz, 0)`
(`shared/lead-filters.ts:406`), bounds from `dayStartIsoInTimeZone`
(`shared/lead-filters.ts:422`), the same as `resolveRange`. This is what makes the Today numbers
and the team activity drill-down agree.

**Payloads** (`shared/today.ts`), with where every number comes from. "Mine" means
`leads.assigned_to = person`; every lead count excludes `archived_at IS NOT NULL` and is limited
to the project; stage is `stageSql` (`server/stages.ts`, task 1.2).

`ManagerToday` (`kind: 'manager'`)

| Field (UI wording) | Source |
|---|---|
| `strip`: count per stage, New to Proposal, plus Won, Lost, Later, Not a fit | `SELECT stage, COUNT(*) FROM (SELECT <stageSql> AS stage FROM leads l WHERE l.project_id=? AND l.archived_at IS NULL) GROUP BY stage` |
| `no_person`: "No person yet" list (first 50, total count) | stage NEW and `assigned_to IS NULL`, newest first |
| `interested_today` / `interested_month` / `interested_target` | `sales_handoffs` with `given_at` in today / this calendar month in `tz`; the setting |
| `bda[]`: one row per active `researcher` who reaches the project | |
| · Emails | `teamActivity(...).emails_sent` for today |
| · Calls | `teamActivity(...).calls` for today |
| · Checked | `teamActivity(...).checked` for today (new field) |
| · To check | mine, stage ASSIGNED (now, not ranged) |
| · Given to Sales | `teamActivity(...).given_to_sales` for today (new field) |
| `sales[]`: one row per active `sales` account that reaches the project | |
| · Calls made | `teamActivity(...).calls` for today |
| · To schedule / Booked / Offers | 1.9 rows with `owner_id = person` and `salesStep` `schedule` / `call` / `offer` |
| · Won | `deals` with `outcome='WON'`, owner = person, `created_at` in this calendar month |
| `sales_waiting` | 1.9 rows with `salesStep = 'new'` |

`teamActivity` is called once with `{ from: today, to: today, tz, project_id }`; the Today rows
are picked from its result by account id, so the two pages can never disagree.

`BdaToday` (`kind: 'bda'`)

| Field (UI wording) | Source |
|---|---|
| Emails today | `teamActivity(...).emails_sent` for the person |
| Calls today, sub "N more due" | `teamActivity(...).calls`; due = mine whose latest call has `next_action_at <= today` |
| Companies checked, sub "N waiting for a check" | `teamActivity(...).checked`; waiting = mine, stage ASSIGNED |
| Ready for first email, sub "Qualified, not contacted" | mine, stage QUALIFIED |
| Task group "Interested: give to Sales" | mine, stage REPLIED or AUDIT_SENT, no `sales_handoffs` row |
| Task group "Check these companies" | mine, stage ASSIGNED, oldest assignment first (first 50) |
| Task group "Ready for first email" | mine, stage QUALIFIED (first 50) |
| `interested_today` / `interested_target` | as for the Manager (team number) |

Each task row carries `lead_id`, `name`, `stage`, `brand` (1.7, when set), `score`, and the
fields 1.11's `nextStep` needs, so the button label is the same as on the company page.

`SalesToday` (`kind: 'sales'`)

| Field (UI wording) | Source |
|---|---|
| New leads, sub "Answer within 2 working hours" | 1.9 rows with `salesStep = 'new'` (all of Sales) |
| Calls to schedule, sub "Pick a time" | mine (owner) with `salesStep = 'schedule'` |
| Calls due today, sub "N calls made so far" | `sales_calls` `SCHEDULED`, `caller_id = person`, `scheduled_at` in today; made = `teamActivity(...).calls` |
| Offers waiting, sub "Mark won, lost or later" | mine with `salesStep = 'offer'` |
| Blocks "New leads: take one", "Calls today", "Calls to schedule", "Offers waiting for an answer" | the same rows, as 1.9 `SalesLeadRow` |

The Sales payload reuses 1.9's list function (`server/sales.ts`), never a second copy of the
step rule.

A Manager who is also expected to work as BDA is out of scope: the payload follows the stored
role.

### UI
- **Route and navigation.** New project view `'today'` in `View` (`shared/project-nav.ts:1-12`),
  `projectScopedViews` and the route list (`src/navigation.ts:16-28`). "Today" is the first item
  above the nav groups (next to the project overview link, `src/App.tsx:342`). A project link
  without a view (`#projects/:id`) opens Today instead of the overview (`src/navigation.ts:50`);
  the overview stays at `#projects/:id/overview`.
- **Page** `src/Today.tsx` (with `src/Today.css`), mounted in `src/App.tsx` like Calls (`:722`):
  - Header: the date in the viewer's zone ("Thursday 12 December"), "Good morning, <name>"
    (afternoon after 12:00, evening after 17:00). Manager action "Add companies" (opens 1.4's
    menu); Sales action "All Sales leads".
  - **Manager**: the stage strip (a button per stage with its count; New highlighted when some
    have no person; a click opens the lead list filtered by that stage); the band
    "Interested companies today" with "Positive replies or booked calls against the daily
    target of 2 to 3." and "N of 3 · M this month"; then three panels:
    - "No person yet", with "Assign all N" (1.5's dialog) and each row's next action, or
      "Every company has a person."
    - "Business development today", sub "Emails: 50 to 60 a day each" only once 2.7 adds the
      target; columns Person · Emails · Calls · Checked · To check · Given to Sales.
    - "Sales today" with the link "N leads waiting" to Sales leads; columns Person ·
      Calls made · To schedule · Booked · Offers · Won (header tooltip "This month").
    - Each person's name links to team activity for that person and today (below). Each number
      links to the matching lead list where one exists: To check → `assignee=<id>` and stage
      ASSIGNED; Given to Sales and Checked → the lead list of that person's stage moves today;
      Sales numbers → Sales leads with that tab and owner.
  - **BDA**: four cells "Emails today" · "Calls today" · "Companies checked" ·
    "Ready for first email" (links: Calls page; lead list `assignee=me&stage=ASSIGNED`;
    `assignee=me&stage=QUALIFIED`); the band; then "My tasks" with the three groups and their
    empty texts "Nothing to check." and "Nobody is ready. Check a company first." Each row's
    button is 1.11's next action ("Give to Sales", "Check the company", "Qualify or not",
    "Send email").
  - **Sales**: four cells "New leads" · "Calls to schedule" · "Calls due today" ·
    "Offers waiting", each opening Sales leads on that tab (Calls due → Calls page); four blocks
    with empty texts "No new leads. Business development sends them here.",
    "No calls left today.", "Nothing to schedule.", "No open offers." Rows are 1.9's sales row
    with its buttons.
  - Not in Phase 1 (left out of the page, not shown empty): the email target bar (2.7), "Replies
    waiting" (2.8), the scorecard and "What changed" columns (3.6, 3.5), "Start today's sending"
    (Phase 2), "Log LinkedIn activity" (not planned).
- **Team activity link.** `TeamActivity` gets a "Today" range preset and reads
  `#settings?activity=today&person=<id>` (the settings route already keeps its query,
  `src/navigation.ts:40-46`): it scrolls to the panel, selects "Today" and highlights that
  person's row. The project filter is preset to the project the link came from. Team activity
  also shows the two new columns "Checked" and "Given to Sales".

### Access rules
- Today needs project access like every project route (404). `GET /today` is added to the Sales
  allowlist of 1.1's `salesGuard` ([task-01-sales-role.md](task-01-sales-role.md)).
- Only the Manager may ask for another person's Today; the role is the stored role of the
  signed-in account, never a header or a browser value.
- Today shows a BDA or Sales person nothing their own pages do not already show them; the
  Manager table uses the same numbers as `/api/admin/team-activity`, which is Manager-only.
- Invariant to add to `AGENTS.md`: "Today (server/today.ts) is read-only. A person sees their own
  day; only an administrator may pass another person's id, and only for someone who reaches that
  project. Its per-person counts are team activity's (teamActivity for one day in the viewer's
  time zone), never a second count."

## Tests (write these first)
In `tests/today.test.ts`, with a fixture of one Manager, two BDAs, two Sales accounts and two
projects; timestamps written directly so "today" is controlled.

1. BDA without `person` → 200 `kind: 'bda'`; Sales → `kind: 'sales'`; Manager → `kind: 'manager'`.
2. BDA with `person=<other BDA>` → 403; Sales with `person=<Manager>` → 403; nothing else leaks
   in the error.
3. Manager with `person=<BDA>` → 200 `kind: 'bda'` with that BDA's numbers; with a person who is
   not a member of the project → 400; with a removed account → 400.
4. BDA on a project they are not assigned to → 404.
5. Day boundary: a call logged at 20:30 UTC counts for the next day with `tz=Asia/Dubai` and for
   the same day with `tz=UTC`; an invalid `tz` falls back to UTC without error.
6. Consistency: for every person, Today's Emails, Calls, Checked and Given to Sales equal
   `GET /api/admin/team-activity?from=<today>&to=<today>&tz=…&project_id=…` for the same fixture.
7. Checked counts only moves to QUALIFIED or NOT_A_FIT by that account; a move to CONTACTED or by
   someone else does not count.
8. To check, Ready for first email and the task groups count only the person's own,
   non-archived leads in this project; an archived lead and a lead in the other project are left
   out.
9. "Interested: give to Sales" lists a REPLIED lead without a hand-off and drops it once 1.8's
   route has given it.
10. Sales: New leads, Calls to schedule, Offers waiting equal the tab counts of
    `GET /api/projects/:id/sales` for the same person; Calls due today counts only that caller's
    SCHEDULED calls inside today.
11. Manager strip: counts per stage add up to the project's non-archived leads.
12. Team activity rows include `checked` and `given_to_sales`, and the CSV has both columns
    (extend `tests/team-activity.test.ts`).
13. `tests/project-nav.test.ts`: `readRoute('#projects/3')` gives view `'today'`;
    `#projects/3/overview` still gives the overview.

## Acceptance
- [ ] The Manager, a BDA and a Sales person each see their own Today, worded as in the mock-up.
- [ ] The Manager's per-person tables match team activity for today, and each name opens team
      activity for that person and today.
- [ ] Every number on the page opens the list it counts (where such a list exists).
- [ ] BDA and Sales cannot load someone else's Today (403).
- [ ] No Phase 2 or 3 panels appear empty on the page.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Email target and progress bar per BDA: task 2.7. Replies waiting with their age: task 2.8.
- Weekly scorecard: task 3.6. "What changed": task 3.5.
- Changing team activity's name-based matching of calls and emails (see Open questions).
- Notifications or reminders for overdue items.

## Open questions
1. Team activity matches calls and emails by display name (`server/team-activity.ts:61-70`), so
   two people with the same name share counts. Today inherits this so the two pages agree. Should
   a follow-up add `created_by_id` to `call_logs` and `email_messages` for both?
2. Funnel (sequence) emails have no sender account (`email_deliveries` has no account column), so
   "Emails today" counts individually sent emails only until Phase 2 gives each mailbox an owner.
   Is that acceptable for Phase 1?
3. "Won" in the Sales table: this month (as proposed) or all time (as the mock-up counts)?
4. Is Today per project (as proposed, because every count is project-scoped and Sales and BDA
   reach only their projects), or one page across all of a person's projects?
5. Should Today replace the project overview as the landing page, or should the overview's
   `ConversionDashboard` move into the Manager's Today?

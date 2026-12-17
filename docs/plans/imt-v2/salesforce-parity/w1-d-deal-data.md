# W1-D: C2 deal data, contacts, tasks, revenue for everyone

Coder: agy. Worktree `SinterIQ-assistant-e`, branch `feat/imt-assistant-e`.
Read [rules-for-coders.md](rules-for-coders.md) first. Report file: given in the start message.
This stream is server and API only. Screens for these fields come in Wave 2 (W2-A). Keep existing screens working.

## Files you own
`server/sales.ts`, `server/sales-schema.ts`, `server/handoff.ts`, `server/handoff-schema.ts`, `server/revenue.ts`,
`server/scorecard.ts`, `server/scorecard-schema.ts`, contact routes and schema (find where `lead_contacts` is defined and
served), new `server/tasks.ts` + `server/tasks-schema.ts`, new `server/deal-fields.ts`, `shared/` types for these,
the revenue line in AGENTS.md, and the tests for these areas. Additive edits to `server/app.ts` and `server/export-projections.ts`.

## 1. Open deal fields (on the Sales hand-off)
Add to the hand-off: expected value (whole number, with currency from the existing currency list), expected close date
(date), confidence (`likely`, `possible`, `long_shot`), and "next step" text (max 200 characters) with `next_step_at` (when it was
last changed) — next step also exists for companies before hand-off, so store it on the lead. Each change is recorded in the
existing field history, with who and when. Routes: PATCH for these fields; owner, Sales in the project and Manager may edit;
BDA may edit next step on companies they own. Validation with Zod; not in View as; not in archived projects.
Count how often the close date was moved later ("pushes").

## 2. Won and lost reasons
When a deal is marked Won or Lost, accept a reason from a list (Lost: Price, Timing, Chose a competitor, No budget, No reply,
Not a fit, Other; Won: Price, Speed, Quality of proof, Relationship, Other), an optional competitor name (max 80) and the existing
free note. Old deals without a reason stay valid. `GET .../sales/reasons-summary` returns counts per reason for a date range.

## 3. Targets
A monthly revenue target per project and currency (Manager sets it), next to the existing weekly scorecard targets.
Expected revenue = sum of open expected values with close date in the month, weighted likely 0.7, possible 0.4, long shot 0.1;
also unweighted. Return both from the scorecard API.

## 4. Contacts added by hand, with buying roles
People can add, edit and remove contacts on a company by hand (name, job title, email, phone, buying role: Decision maker,
Champion, Technical, Finance, Gatekeeper, Other). Scraped contacts get an optional buying role too. Keep every existing rule for
contact data (who can see it, PDPL notes in AGENTS.md, never to AI). Email and phone are validated. Manual contacts are marked
"Added by <person>".

## 5. Tasks
Table `tasks`: project, lead (optional), owner, title (max 160), due date-time (optional), done_at, created_by, timestamps.
Routes: list mine (filters: overdue, today, upcoming, done), list for a company, create, edit, complete, reopen, delete (owner or
Manager). Overdue tasks appear in the existing Start my day items for that person (add a source the brief can read through a
small exported function; W1-C owns the brief itself, so only export `listDueTasks(db, projectId, accountId, now)`).

## 6. Revenue for everyone
The user decided BDAs see revenue. Remove the BDA restriction from revenue and scorecard APIs, update AGENTS.md line about
revenue, and update every test that asserted BDAs could not see it.

## Done when
Every part has tests (access by role, View as, archived project, validation, history entries); lint, your tests, all existing
sales, handoff, scorecard, revenue and export tests, and the build pass. Commit on your branch.

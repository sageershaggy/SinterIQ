# IMT Assistant: API as tools (design, v2)

Date: 21 Dec 2026. Base: `origin/production` at `8bc0046`. Branch: `feat/imt-api-tools`.
v2 incorporates Codex's review of v1. All of its findings were checked against the code.

## Goal

The Assistant can help with nearly all everyday IMT work through chat, using the same rights as the
person using it, and no more. IMT keeps all execution authority. The model only reads trimmed data
and proposes changes. A person confirms every change.

## Decisions (owner, 21 Dec 2026)

1. Use curated **business-task tools**, about 30–60, built on shared server functions. Not one tool per route.
2. Build **all four phases**. Split them into tasks and run them in parallel with Claude and Codex.
3. **Always confirm.** Every write goes through a Confirm card, for every role, Managers included.
4. **Revenue totals only** go to the engines. **Mailbox content never** goes.
5. **Internal only.** The tools are not exposed to external MCP clients.

**Open question for the owner (from review).** Two existing features already send private text to the
AI outside the tool layer:
- Email reply help sends up to 2,000 characters of the customer's reply (`email-help.ts:113`).
- Call and why-now briefs send the last call notes, hand-off notes and deal prices after `omitPrivateText`
  (`company-sources.ts:102–116,159–228`).

**Decided (owner, 21 Dec 2026): (c).** These two features keep their inputs on every route, agy and
Codex included, as written exceptions. The owner accepts sending this text to agy and Codex. The tool
layer still follows decision 4: tools never return mailbox content, and the exceptions don't widen
what tools return.

## Where we start (production code, verified)

- `tools.ts`: 19 tools with `roles`, a zod schema and `execute`. `runTool` checks the skill and role
  and caps arguments at 4,000 characters. `bounded()` caps results at 12,000 characters.
  The ordinary skills already advertise 18 tools each (`skills/start-my-day.md:2`).
- `turn.ts:158`: the tool list is computed **once per turn**. `turn.ts:311–369` allows 8 AI passes,
  12 distinct tool runs and 4 calls per reply.
- `live.ts:205–213,323–332`: tool definitions go to the bridge once, when the session opens.
  `agy-bridge/chat.ts:222–225` rejects names that weren't registered.
- `changes.ts`: the kinds are call, next_step, stage, later, handoff, reopen, sequence, campaign, draft,
  decline and training. Bulk is allowed only for some kinds, and a stale plan is rejected as a whole
  (`changes.ts:128–133,295–297`). Assignment and paid company operations have their own plan types
  (`actions.ts:20–22`), and a whole-queue assignment is silently cut to 50 (`actions.ts:88–117,147`).
- `access.ts`: `liveAccess` rechecks the session, role, membership, archive state and View as.
  Managers are exempt from Assistant membership.
- Rights are finer than routes. The inbox limits BDAs to their assigned companies and excludes Sales
  (`inbox.ts:50–61,158–175`). Tasks can be personal or company tasks (`tasks.ts:322–356,433–450`).
  `roles.ts:342–351` guards **HTTP** requests only, and internal tool calls never pass through it.
- Action kinds and statuses have SQLite CHECK constraints (`schema.ts:65–94`).

## Design

### 1. Shared authorization and queries (new, foundational)

The tools can't rely on HTTP middleware. For every area a tool covers, move the route's
authorization and query logic into a shared function that the HTTP route and the tool both call.
Examples: `inboxScope(db, project, user)`, `visibleTasks(db, project, user, filter)`. A tool may
only read through these functions. A test checks that each tool's area function is the one its routes use.

### 2. Permission catalogue (`server/assistant/catalogue.ts`)

One entry for every `/api` route: area, roles, row rule, sensitivity (`send`, `summary` or `never`),
effect (`read`, `write`, `send`, `delete`, `paid` or `admin`), the covering tool, and exposure
(`enabled`, `disabled` or `forbidden`, default `disabled`).

- A completeness test fails when a registered route has no entry.
- `forbidden` covers: auth and user admin, View as, passwords and reset links, provider keys and mailbox
  credentials, Assistant Confirm and Undo, exports, and project delete. A test checks that no tool covers them.

### 3. Tool discovery: a fixed area dispatcher

`open_area` (as in v1) can't work, because both transports fix the tool list when a session starts. Instead:
- The model gets the current skill's core tools, trimmed to about 8, plus **one fixed tool per area**,
  e.g. `tasks(action, args)`, where `action` is an enum of that area's tools. The tool names never
  change, so the bridge registration stays fixed.
- The dispatcher validates `action` against the role's allowed actions and then validates `args`
  with that action's zod schema. Permission checks run **before** any cache lookup and before execution.
- Skills with no tools (prepare-call, why-now) stay without tools.
- **Change during build (Task 2):** the 19 existing tools stay as direct tools with unchanged names.
  The existing tests and the paid eval set, which approved `gpt-6-sol` for chat, depend on those names.
  Only **new** tools go behind area tools. Trimming the direct list waits for a new eval run.

### 4. Sensitivity

| Class | Engine receives | Examples |
|---|---|---|
| send | the field | company name (`modelName`), stage, city, industry, counts |
| summary | counts and totals only | revenue totals by month and currency, team workload by alias |
| never | a link target only | mailbox subjects and bodies, contacts before qualification, notes, call notes, **task titles and details**, passwords, links, keys |

- The projections list allowed fields. `redact()` is a **backstop only** (emails, phones, token URLs,
  `sk-`/JWT shapes), applied in `turn.ts` to every tool result and to every other engine input.
- Redaction doesn't stop planted instructions; that's covered in section 6.

### 5. Candidate tools (Task 1 finalises them from the catalogue)

**Reads.** Existing: my day, find companies, company, pipeline, scorecard, campaign results, sequence
results and revenue. New:
- tasks: counts, due dates and links only.
- calls: outcomes and dates.
- `list_campaigns` and `list_sequences`.
- inbox summary: counts and links, using `inboxScope`.
- qualification explanation: reuses the evidence in `projections.ts:202–284`.
- team workload (Manager).
- activity timeline: event types and dates.

**Proposals (Confirm cards).** Existing: call, next step, stage, later, hand-off, reopen, sequence,
campaign, assignment, find companies and fill details. New:
- tasks: create a task, mark a task done.
- Sales calls: take, schedule, reschedule and log the booked-call result (`sales.ts:1342,1391,1535`).
- company update: allowed fields only, keeping revision checks and hidden contacts (`app.ts:2585–2606`).
- sequence pause and resume (`funnels.ts:1806,1873`), instead of unenrol.
- email draft, reusing the `draft` kind.

Never tools: sending email, deleting, user and role admin, View as, settings and keys, Confirm and
Undo, exports, generic HTTP or SQL.

### 6. Intent and planted instructions

- **Proposals need the person's own intent.** IMT derives the allowed scope from the person's message
  and the open page, not from tool results. Examples: the open company, ids the person selected or
  typed, or "all unassigned" only if they said it. A proposal that goes beyond that scope is refused.
  This extends the existing `typed()` name check to scope.
- Bulk proposals, paid searches and sequence enrolment need an explicit bulk word or a selection in
  the user's message.
- Deterministic fake-engine tests (free) replay planted instructions from website quotes, email
  replies and notes, and check that no proposal goes beyond the user's intent. The paid evals come later.

### 7. Confirm cards and the execution guard

- IMT writes the card from the plan. It shows each record, the change, the skips with reasons, and any cost.
- **One shared execution guard** is used by tool calls, cached results, Confirm, Undo and paid-job
  checkpoints. It checks `liveAccess`, the kill switches (sec. 8), and that the plan belongs to this
  person and project. Cancel always works. The model can never reach Confirm.
- **Rows:** each row has its own version check. A stale row is skipped and reported, and the others
  are applied in one transaction. This replaces whole-plan rejection only for Assistant plans.
- **Bulk:** at most 50 records per card. A queue bigger than 50 is **refused** with a count, not cut short.

### 8. Limits and kill switches

- **Per reply:** the existing limits stay (8 passes, 12 tool runs), and **1 proposal per reply** is added.
- **Per person per day:** 300 tool runs, counted atomically against the project's time zone day
  (cache hits included) and changeable per project by a Manager.
- **Kill switches:**
  - Per person: Assistant membership. **Managers included**: a Manager can be turned off too, and the
    guard checks a new `assistant_blocked` flag.
  - Per project: an "Assistant tools off" setting.
  - Workspace: `ASSISTANT_TOOLS=off`.
  - All three apply to open cards, Undo and paid checkpoints through the guard.
- **Engine lock:** start-up self-check of the bridge CLI config, failing closed.

### 9. Audit

- A turn id is allocated **at the start of the turn**, so refused and failed turns are logged too.
- Table `assistant_tool_events`: time, turn id, account, project, tool and action, a keyed fingerprint
  of the arguments (HMAC), outcome, a fixed refusal code, rows returned, and plan id.
  It holds no payloads and no names. Confirm, cancel and undo are separate events.
- Rows are kept for 180 days and left out of exports (`export-projections.ts:175–188`).
- Manager view with filters, and an alert for 5 or more refusals or 3 or more budget hits per person per hour.

### 10. Undo (only where it's safe)

- Undo is allowed for next step, stage (except moves that set off other effects), task create and done,
  assignment, and company update.
- It is **not** allowed for later, because it cancels bookings and can take over ownership
  (`sales.ts:1843–1882`). Sends, paid jobs and sequence enrolment can't be undone either.
- Undo runs a **compensating operation** through the guard. It applies only if the record is still at
  the version this change created, and only within 10 minutes of the confirm. It is logged as its own event.

### 11. Tests

- Catalogue completeness and forbidden tests, and a test that each tool uses the same area function as its routes.
- Tool access matrix: every action under every role, plus outsider, archived, View as, revoked
  membership, blocked Manager and each kill switch, including open cards.
- Redaction tests. The existing expectations in `tests/assistant-turn.test.ts:160,1126` stay, because those
  inputs are owner-approved exceptions.
- Fake-engine planted-instruction tests (sec. 6). The paid evals need cost approval.
- Bump `testVersion` (`settings.ts:30–31`).

## Tasks, ownership and dependencies

| # | Task | Owner | Depends on | Owns these files |
|---|---|---|---|---|
| 1 | Catalogue and its tests | Codex | none | `server/assistant/catalogue.ts`, `tests/assistant-catalogue.test.ts` |
| 2 | Area dispatcher, registry, `redact()`, intent scope | Claude | none | `tools.ts`, `server/assistant/tools/registry.ts`, `redact.ts`, `intent.ts`, `turn.ts`, `live.ts`, `agy-bridge/chat.ts`, `skills.ts`, `skills/*.md` |
| 3 | Schema (audit table, flags, new action kinds and statuses), execution guard, limits, kill switches, audit API | Codex | none | `schema.ts`, `guard.ts`, `limits.ts`, `audit.ts`, `settings.ts`, `access.ts`, audit routes in `routes.ts` |
| 4 | Shared area functions and read tools | Codex (inbox, tasks) and agy (calls, campaigns, team, activity) when quota returns, otherwise Codex | 1, 2 | `server/assistant/tools/{area}.ts` (one file per area), `inbox.ts`, `tasks.ts` extractions, `projections.ts` |
| 5 | New proposal kinds, row-level apply, bulk refusal, undo, cards | Claude | 1, 2, 3 | `changes.ts`, `actions.ts`, Confirm and Undo in `routes.ts`, `src/assistant/*Card*` |
| 6 | Manager audit view, kill switch and budget UI, page help | agy or Codex | 3 | `src/AssistantSettings.tsx`, `src/assistant/Audit*.tsx` |
| 7 | Tool matrix, redaction and fake-engine injection tests | Codex | 3, 4, 5 | `tests/assistant-tools-matrix.test.ts`, `tests/assistant-injection.test.ts` |
| 8 | Paid evals (needs cost approval) | Claude | 7 | `tests/assistant-evals/*` |
| 9 | Fresh full reviews by Codex and Claude, fixes, sandbox, production, guide | all | 1–8 | none |

- Only Task 3 edits `schema.ts`.
- `routes.ts` is split between tasks: audit routes go to Task 3, Confirm and Undo to Task 5. Task 5
  rebases after Task 3 merges.
- Mounting in `server/app.ts:993–999` is done in Task 3.
- Tasks 1, 2 and 3 start now in parallel.

## Out of scope

External MCP access, Managers skipping Confirm, sending revenue lines or mailbox content to engines,
and any change that widens who may do what.

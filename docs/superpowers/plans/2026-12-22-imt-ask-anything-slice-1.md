# Ask anything — first slice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the first working slice of the "Ask anything" design: a next-best-action box on Today, company and Sales lead pages; safe filtered bulk changes and new company, Sales-call and task cards; and sequence/campaign drafts plus a send card from plain English.

**Architecture:** Three independent tracks in separate worktrees off `feat/imt-api-tools` (A: `feat/imt-nba`, B: `feat/imt-nl-writes`, C: `feat/imt-nl-builders`). Every change remains a `propose_*` tool that goes through `proposal()` → `planChange` → saved card → `applyChange` at Confirm, so the existing intent, scope, guard, limit, audit and Undo machinery applies unchanged. Next best action = rule candidates in code + optional engine ordering, stored per viewer.

**Tech Stack:** Express + better-sqlite3 + React/TypeScript; tests with `node:test` via `npx tsx --import ./tests/env.ts --test`.

**Spec:** `docs/superpowers/specs/2026-12-22-imt-ask-anything-design.md` (v2, §3, §4, §5, §8, §10, §11).

## Global Constraints

- Every change is a confirm card; nothing changes from chat alone (spec §3.1).
- Rules decide what is allowed; the engine only orders candidate ids and names fact keys; the server writes reason text from verified facts (§10.3).
- Builders create `DRAFT` records only (`funnels.status='DRAFT'`, `campaigns.status='DRAFT'`); publishing stays in the editor (§3.3).
- Send card (D3): full email shown; queued with send time ≥ Confirm + 10 minutes so Undo = cancel; opt-out, suppression, bounce, mailbox limit and working hours re-checked at Confirm and at send; ≤ 50 recipients per card; behind a Manager switch, default **off** (§3.4).
- Engine inputs: ids, counts, dates, aliases and fact keys only; never contact values, task titles, private notes or individual deal values (§3.6). Mailbox text (D2) is out of this slice.
- Client projects: NBA ranking only on the client's own key when Assistant is on; otherwise rules; never the shared agy/Codex route (D5).
- Bulk: ≤ 50 companies per card; filtered selections are frozen to exact ids + revisions on the card (§10.2).
- Archive cards say "This cannot be undone. Active sequences for this company stop." and offer no Undo (§10.2).
- One test-version bump for the whole slice, done at merge (Task M1), not per track.
- Delegates never commit; Claude reviews every diff (team rules).

## Review Focus

1. A filter word the engine drops ("unassigned **Germany** companies" → all unassigned) — the card must refuse unless every typed filter value is in the frozen selection's filter (Task B1 test `filter words the person typed must all be applied`).
2. Overdue appears with no database change (task due yesterday, nothing written since) — the NBA box must show it on view (Task A1 test `time rules fire on view without a change`).
3. A saved ranking shown to someone who lost access (owner reassigned, View as, archived) — must be re-checked and dropped (Task A3 test `saved ranking is re-checked for the viewer`).
4. Undo after the send card's email already left (10-minute window passed or the queue sent early) — Undo must refuse with a clear message and never claim it unsent (Task C3 test `undo after the email left is refused`).
5. A draft builder request that names a live sequence ("change step 2 of Germany pumps") — must create a new draft copy, never edit the live one (Task C1 test `live sequence edits become a new draft`).

---

## Track A — Next best action (`feat/imt-nba`)

### Task A1: Candidate rules for company, Sales lead and Today

**Files:**
- Create: `shared/nba.ts`, `server/nba/candidates.ts`
- Modify: `server/assistant/suggestions.ts` (record branch reuses candidates)
- Test: `tests/nba-candidates.test.ts`

**Interfaces:**
- Produces:
  - `type NbaRecord = { type: 'company' | 'sales_lead'; id: number } | { type: 'page'; view: 'today' }`
  - `type FactKey = 'stage' | 'owner' | 'check_age_days' | 'check_missing' | 'missing_fields' | 'contact_found' | 'outreach_status' | 'in_sequence' | 'last_touch_days' | 'replies_waiting' | 'overdue_tasks' | 'call_due' | 'later_due' | 'deal_next_step_days' | 'deal_stage'`
  - `interface NbaCandidate { id: string; title: string; urgency: 'overdue' | 'due' | 'blocked' | 'opportunity'; facts: Partial<Record<FactKey, string | number | boolean>>; action: { kind: 'link'; href: string } | { kind: 'ask'; prompt: string } }`
  - `candidatesFor(db: DB, project: Project, viewer: Viewer, record: NbaRecord, now: number, zone?: string): NbaCandidate[]` — ordered by urgency (overdue > due > blocked > opportunity), then rule order.

- [ ] **Step 1: Write failing tests** in `tests/nba-candidates.test.ts`:
  - `qualified company with contact and no outreach offers add-to-sequence and draft-first-email` — candidate ids include `'sequence'` and `'draft'`, urgency `'opportunity'`.
  - `assigned company with a 40-day-old check offers re-check first` — first id `'check'`, `facts.check_age_days === 40`.
  - `time rules fire on view without a change` — a task due yesterday (no other write) → a candidate with urgency `'overdue'` ranked first.
  - `sales lead with proposal idle 14 days offers next step` — id `'next_step'`, `facts.deal_next_step_days === 14`.
  - `sales role never gets research candidates` — no `'check'`, `'details'`, `'contact'` for a Sales viewer.
  - `readSuggestions record output is unchanged for existing stages` — today's record items for stages NEW, ASSIGNED, QUALIFIED, REPLIED, CALL_BOOKED equal the current output.
- [ ] **Step 2: Run** `npx tsx --import ./tests/env.ts --test tests/nba-candidates.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement `candidatesFor`** by moving the record rules out of `readSuggestions` (lines ~240–405) into `server/nba/candidates.ts`, adding facts and urgency per rule; `readSuggestions` maps candidates back to `Suggestion` items so its output is unchanged.
- [ ] **Step 4: Run** the new tests plus `tests/assistant-suggestions*.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(nba): candidate rules with facts and urgency for company, sales lead and today`.

### Task A2: Store, change queue and budget

**Files:**
- Create: `server/nba/schema.ts`, `server/nba/queue.ts`
- Modify: `server/app.ts` (install schema)
- Test: `tests/nba-queue.test.ts`

**Interfaces:**
- Produces:
  - Tables: `nba_queue(project_id, record_type, record_id, queued_at, PRIMARY KEY(project_id, record_type, record_id))`; `nba_rankings(project_id, account_id, record_type, record_id, version INTEGER, order_json, facts_json, engine TEXT, created_at, PRIMARY KEY(project_id, account_id, record_type, record_id))`; `nba_dismissed(project_id, account_id, record_type, record_id, candidate_id, until)`; `nba_usage(project_id, day, used, PRIMARY KEY(project_id, day))`.
  - SQLite triggers insert-or-ignore into `nba_queue` on: `leads` update of stage/assigned_to/revision/archived_at; insert into `tasks`, `call_logs`, `email_messages`, `funnel_enrollments`, `lead_status_events`; update of `sales_handoffs`.
  - `nextBatch(db: DB, limit: number): Array<{ project_id: number; record_type: 'company'; record_id: number }>` (oldest first, round-robin across projects).
  - `reserveRanking(db: DB, projectId: number, day: string, limit: number): boolean` (atomic).
  - Project setting `nba_daily_limit`, default **200**, range 0–5000 (0 = rules only).

- [ ] **Step 1: Write failing tests:** `a stage change queues the company once` (two updates → one row); `round robin takes from every project` (3 projects × 10 rows, `nextBatch(db, 6)` returns 2 per project); `reserve stops at the daily limit` (limit 2 → true, true, false); `limit 0 means rules only` (reserve false).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** schema with idempotent `CREATE ... IF NOT EXISTS` and triggers; `reserveRanking` as one `UPDATE ... WHERE used < ?` inside an immediate transaction.
- [ ] **Step 4: Run** — PASS; also `tests/assistant-schema*.test.ts` to confirm migrations on a populated DB.
- [ ] **Step 5: Commit** `feat(nba): change queue, per-viewer ranking store and daily budget`.

### Task A3: Ranker on agy/Codex (in-house) or the client key

**Files:**
- Create: `server/nba/rank.ts`, `server/nba/worker.ts`
- Modify: `server/app.ts` (start worker when `runJobs`)
- Test: `tests/nba-rank.test.ts`

**Interfaces:**
- Consumes: `candidatesFor` (A1); `nextBatch`, `reserveRanking` (A2); engine send via the existing project route (`agyJob` / Codex fallback for in-house projects, `getConfig` for client projects with Assistant on).
- Produces:
  - `rankFor(deps: NbaDeps, project: Project, viewer: Viewer, record: NbaRecord, candidates: NbaCandidate[]): Promise<{ order: string[]; facts: Record<string, FactKey[]> } | null>`
  - Engine reply schema (zod): `{ order: string[] (1–4 ids, each in candidates), facts: Record<id, FactKey[]> }`; anything else → `null` (rules order used).
  - `readRanking(db, project, viewer, record, now): { next: NbaCandidate | null; also: NbaCandidate[]; source: 'ai' | 'rules'; ranked_at: string | null }` — recomputes candidates on read, applies saved order only to ids still present, drops dismissed, keeps overdue/due ahead of AI order.
  - Viewers ranked per change: the record's owner, plus each Manager who opened it in the last 7 days.

- [ ] **Step 1: Write failing tests:**
  - `engine input has ids facts and aliases only` — serialized request contains no contact email, task title, note text or deal amount from the fixture.
  - `invented candidate id is dropped` — engine returns `['x','check']` → saved order `['check']`.
  - `overdue stays first even if the engine ranks it last`.
  - `saved ranking is re-checked for the viewer` — owner reassigned after ranking → `readRanking` for the old owner returns `source: 'rules'` with that person's own candidates.
  - `client project without Assistant gets rules and never calls the engine`.
  - `late result is discarded` — ranking finished with version 3 while row is at version 4 → not saved.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** `rankFor` (prompt: candidate list with ids, urgency and facts; ask for order + fact keys as JSON) and `worker.ts` (every 120 s, batch of 20, reserve per ranking, version check before save). Reason text is built server-side from `title` + the chosen fact keys (e.g. "Check is 40 days old").
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(nba): rank on change with agy/Codex or the client key, rules fallback`.

### Task A4: API and Next/Also box

**Files:**
- Create: `server/nba/routes.ts`, `src/assistant/NextAction.tsx`, `src/assistant/NextAction.css`
- Modify: `server/app.ts`, the company profile, Sales lead and Today pages (mount `<NextAction />`), `server/assistant/catalogue.ts` (new routes, never engine-exposed), the page-help entries
- Test: `tests/nba-routes.test.ts`, `tests/nba-ui.test.ts`

**Interfaces:**
- Produces: `GET /api/projects/:projectId/nba?type=company|sales_lead|page&id=<n>&view=today` → `readRanking` result; `POST /api/projects/:projectId/nba/dismiss {type,id,candidate_id}` → hides for this viewer 7 days.
- UI copy: heading `Next`, button `Do it`, secondary `Not now`, list label `Also`, rules badge `Suggested (rules)`, info icon text `IMT picks this from the record's current state. Do it opens the card or page; nothing changes until you confirm.`

- [ ] **Step 1: Write failing tests:** route returns 404 for a company the viewer cannot open; View as is read-only (dismiss → 403); dismiss hides only for that viewer; UI renders `Next` with reason and `Do it`; rules badge when `source==='rules'`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** routes with `getProject` + lead access checks; the component fetches on page open and after any card confirm event.
- [ ] **Step 4: Run** tests and `npm run build -- --configLoader runner` — PASS.
- [ ] **Step 5: Commit** `feat(nba): next action box on today, company and sales lead pages`.

---

## Track B — Ask-anything writes (`feat/imt-nl-writes`)

### Task B1: Frozen filtered selections

**Files:**
- Create: `server/assistant/selection.ts`
- Modify: `server/assistant/tools.ts` (`propose_assignment`, `propose_stage`, `propose_later` accept `filter`), `server/assistant/intent.ts`
- Test: `tests/assistant-selection.test.ts`

**Interfaces:**
- Produces:
  - `type SelectionFilter = { stage?: Stage; assigned?: 'none' | 'me'; country?: string; industry?: string; score_below?: number; check_older_than_days?: number }`
  - `resolveSelection(ctx: ToolContext, filter: SelectionFilter): { ids: number[]; revisions: Record<number, number>; total: number; truncated: boolean }` (cap 50, ordered by id).
  - `filterRefusal(text: string, filter: SelectionFilter): string | null` — every `country`/`industry` value must appear in the text; every country, industry or stage word in the text must be in the filter.
  - Card shows the filter in words, the total, and the exact companies; Confirm applies only the frozen ids whose revision is unchanged (row-level skips, as assignment does now).

- [ ] **Step 1: Write failing tests:** `filter words the person typed must all be applied` ("Give all unassigned Germany companies to Priya" with filter lacking country → refusal); `selection is frozen at plan time` (a company added after planning is not changed); `more than 50 reports the total and truncates`; `whole-queue intent honours filters` (filtered set only).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** with parameterised SQL over `leads` (project-scoped, not archived, viewer access).
- [ ] **Step 4: Run** plus `tests/assistant-*.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(assistant): frozen filtered selections for bulk cards`.

### Task B2: Company create, comment, archive and restore cards

**Files:**
- Modify: `server/assistant/tools.ts`, `server/assistant/changes.ts` (kinds), `server/assistant/intent.ts` (operations), `server/crm.ts`, `server/archive.ts`, `server/app.ts` (extract shared functions from the four routes), `src/assistant/ChangeCard.tsx`
- Test: `tests/assistant-company-cards.test.ts`

**Interfaces:**
- Produces tools: `propose_company_create { name, website?, country?, industry?, size? }` (roles admin, researcher, sales); `propose_comment { company_id?, text ≤ 2000 }` (all roles); `propose_archive { company_ids ≤ 50 }` and `propose_restore { company_ids ≤ 50 }` (admin, researcher).
- Command kinds: `company_create`, `comment`, `archive`, `restore`. Archive card copy fixed: `This cannot be undone. Active sequences for this company stop.`; no Undo.
- Operation verbs: create needs `add|create|new` + `company`; comment needs `comment|note`; archive needs `archive|remove from (the )?list`; restore needs `restore|unarchive|bring back`.

- [ ] **Step 1: Write failing tests:** create skips an existing duplicate name/domain with a reason; comment text is stored exactly and the tool result to the engine is only `{ok:true}`-style counts; archive card has no Undo and stops enrollments at Confirm; restore refuses a company the viewer could not open; "Summarise Acme" cannot produce any of the four cards.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** by extracting `createLead`, `addComment`, `archiveLead`, `restoreLead` from the routes (routes call them; behaviour unchanged) and wiring kinds in `planChange`/`applyChange`.
- [ ] **Step 4: Run** plus the route tests for leads, comments and archive — PASS.
- [ ] **Step 5: Commit** `feat(assistant): company create, comment, archive and restore cards`.

### Task B3: Sales call cards (deferred finding 8)

**Files:**
- Modify: `server/sales.ts` (extract `takeLead`, `bookCall`, `recordCallResult`), `server/assistant/tools.ts`, `server/assistant/changes.ts`, `server/assistant/catalogue.ts` (enable the three routes), `server/assistant/undo.ts`
- Test: `tests/assistant-sales-cards.test.ts`

**Interfaces:**
- Produces tools (roles sales, admin): `propose_sales_take { company_id? }`; `propose_sales_call { company_id?, starts_at (ISO with zone), call_id? }` (call_id = reschedule); `propose_sales_call_result { company_id?, call_id, result: <existing result enum>, note? }`.
- Undo: take (release) and book/reschedule (restore previous time) within 10 minutes; result: no Undo.

- [ ] **Step 1: Write failing tests:** a BDA cannot use any of the three; a call in the past is refused; reschedule keeps the call id; Undo of a take restores the previous owner; "When is my call?" produces no card.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** via the extracted functions.
- [ ] **Step 4: Run** plus `tests/sales*.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(assistant): sales take, book or reschedule and call result cards`.

### Task B4: Task edit, reopen and delete cards

**Files:**
- Modify: `server/tasks.ts` (extract `updateTask`, `reopenTask`, `deleteTask`), `server/assistant/tools.ts`, `server/assistant/changes.ts`, `server/assistant/intent.ts`
- Test: `tests/assistant-task-cards.test.ts`

**Interfaces:**
- Produces: `propose_task_update { task_id | task_ids ≤ 50, due_at?, title? }`, `propose_task_reopen { task_id }`, `propose_task_delete { task_id }`; single-task cards need the typed task number (`taskRefusal`). "Move my overdue tasks to Monday" resolves the person's overdue tasks server-side and freezes them.
- Undo for update and reopen; delete has no Undo and says so.

- [ ] **Step 1: Write failing tests:** `only the owner can edit their task`; `move overdue tasks freezes the list`; `delete has no undo`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** via the extracted functions.
- [ ] **Step 4: Run** plus `tests/tasks*.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(assistant): task edit, reopen and delete cards`.

---

## Track C — Builders and send card (`feat/imt-nl-builders`)

### Task C1: Sequence drafts from plain English

**Files:**
- Modify: `server/funnels.ts` (extract `generateFunnelDraft`, `createFunnel`, `duplicateFunnel`), `server/assistant/tools.ts`, `server/assistant/changes.ts`, `src/assistant/ChangeCard.tsx`
- Test: `tests/assistant-sequence-draft.test.ts`

**Interfaces:**
- Produces: `propose_sequence_draft { name, audience?, steps: Array<{ channel: 'email' | 'call' | 'task'; wait_days: 0..60; brief ≤ 300 }> (1–8), based_on_sequence_id? }` (admin only).
- Confirm creates a `funnels` row with `status='DRAFT'` (or duplicates `based_on_sequence_id` into a new draft); the result links to `#projects/<id>/funnels/<new id>`. Email text is generated by the existing sequence generator at Confirm (shown on the card as "Uses AI").

- [ ] **Step 1: Write failing tests:** `confirm creates a DRAFT and never ACTIVE`; `live sequence edits become a new draft` ("change step 2 of Germany pumps to 5 days" with `based_on_sequence_id` of an ACTIVE funnel → new DRAFT copy, original unchanged); `BDA cannot draft sequences`; `more than 8 steps is refused`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** plus `tests/funnels*.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(assistant): sequence drafts from plain English`.

### Task C2: Campaign drafts from plain English

**Files:**
- Modify: `server/campaigns.ts` (extract `createCampaign`), `server/assistant/tools.ts`, `server/assistant/changes.ts`
- Test: `tests/assistant-campaign-draft.test.ts`

**Interfaces:**
- Produces: `propose_campaign_draft { name, lane: <existing lane enum>, channel?, brand_id? }` (admin). Confirm creates `campaigns.status='DRAFT'`. Adding an audience by filter waits for B1's `resolveSelection` at merge (M1).

- [ ] **Step 1: Write failing tests:** `confirm creates a DRAFT campaign`; `unknown brand is refused`; `name collision gets a clear error`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** via the extracted function.
- [ ] **Step 4: Run** plus `tests/campaigns*.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(assistant): campaign drafts from plain English`.

### Task C3: Send card with 10-minute Undo

**Files:**
- Modify: `server/send-later.ts` (extract `scheduleEmail`, `cancelScheduled`), `server/assistant/tools.ts`, `server/assistant/changes.ts`, `server/assistant/undo.ts`, `server/assistant/guard.ts` (Manager switch), `src/assistant/AuditSettings.tsx` (switch UI), `src/assistant/ChangeCard.tsx`
- Test: `tests/assistant-send-card.test.ts`

**Interfaces:**
- Produces: `propose_email_send { company_id?, subject ≤ 200, body ≤ 10000, send_at? (ISO) }` (admin, researcher). Card shows To, From mailbox, brand, subject, full body, send time.
- Confirm calls `scheduleEmail` with `send_at = max(now + 10 min, send_at, next working-hours slot)`; Undo = `cancelScheduled` while still queued.
- Setting `assistant_send_enabled` per project, default `false`; when false the tool is not offered and Confirm returns 403 `Sending from Ask IMT is switched off for this project.`

- [ ] **Step 1: Write failing tests:** `switch off hides the tool and blocks confirm`; `opted-out recipient is refused at confirm`; `send time is at least ten minutes after confirm`; `undo before sending cancels`; `undo after the email left is refused` (message `This email has already been sent.`); `bulk over 50 is refused`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** reusing the existing schedule path (it already re-checks opt-outs, suppressions and limits at send time).
- [ ] **Step 4: Run** plus `tests/send-later*.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(assistant): send card with ten-minute undo behind a manager switch`.

---

## Merge, evaluation and release

### Task M1: Merge, version bump, eval and release

**Files:**
- Modify: `server/assistant/settings.ts` (`testVersion` 11 → 12), `tests/a7-assistant-quality.test.ts`, `scripts/assistant-eval.ts` (new questions), `tests/assistant-tools-matrix.test.ts` (every new tool × role × switch), `tests/assistant-injection.test.ts` (planted instructions cannot produce any new card), guide book `docs/guides/assistant/*`

- [ ] **Step 1:** Merge A, B, C into `feat/imt-ask-anything-1`; resolve `tools.ts`/`changes.ts` conflicts by keeping all kinds; wire C2's audience filter to B1.
- [ ] **Step 2:** Add eval questions (one per new card, each with a refusal twin), e.g. "Give all unassigned Germany companies to Priya", "Add Acme Pumps, acme-pumps.de", "Make a 3-step sequence for distributors", "Book a call with company 501 tomorrow 15:00", "Send company 501 this email: …" (switch on).
- [ ] **Step 3:** Run `npx tsc --noEmit -p .`, the full suite, `npm run build -- --configLoader runner` — all PASS.
- [ ] **Step 4:** Fresh Codex review of the merged branch plus a Claude review; fix real findings.
- [ ] **Step 5:** Sandbox deploy; Codex engine eval with `EVAL_TRACE=1` until a full pass; production with `IMT_ASSISTANT_TESTED=codex-chat:gpt-6-sol:12`; guide pages and test checks for every new card and the Next box.

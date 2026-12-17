# IMT Assistant, Assign with Confirm: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to run this plan task by task. Codex implements, Claude reviews and commits. Steps use checkbox (`- [ ]`) syntax.

**Goal:** A Manager asks chat to assign a company; chat shows the exact change; the Manager presses Confirm; IMT makes it once.

**Architecture:** A proposing tool changes nothing. The turn saves its proposal beside the answer. A separate route, which no tool can reach, checks everything again and calls the same functions the screens use.

**Tech Stack:** TypeScript strict, Express 5, better-sqlite3, Zod 4, React 19, node:test with supertest. No new dependency.

**Spec:** [IMT Assistant design](../specs/2026-12-17-imt-assistant-design.md) and "The confirm step" in [the roadmap](../../plans/imt-v2/assistant-roadmap.md). The user moved assigning to the front on 17 Dec 2026 and chose "fewest open companies" as the meaning of "free".

## Global Constraints

- All Global Constraints of [the Releases 1 and 2 plan](2026-12-17-imt-assistant-releases-1-2.md) apply.
- Managers only, never in View as. BDAs and Sales do not get the tool.
- Only companies with nobody assigned. Moving a company from one person to another stays on the screens.
- The AI never receives a colleague's name. It may pass on a name the Manager typed.
- One proposal per answer, at most 50 companies, valid for 15 minutes.
- Confirm applies the saved people and companies, never a new calculation.
- "Free" for Sales is the lowest `open_count` from `listSalesPeople`, ties in its order. For BDAs it is the existing `shareEvenly`.

## Review Focus

1. Two Confirm clicks, or two tabs: one change, the second gets the finished result.
2. Somebody else assigns the company, or the chosen person is removed, before Confirm: nothing changes and the card says why.
3. The Manager loses the role or project, or the project is archived, before Confirm: refused.
4. A company name or typed text tells the AI to assign: only a card appears, nothing changes.
5. After Confirm or after expiry, the next question must not make the AI believe the opposite.

---

### Task 1: Shared assign functions

**Files:** Modify `server/sales.ts`, `server/app.ts`. Create `server/assign.ts`. Test: existing assignment and Sales tests.

**Interfaces, produces:**
- `server/assign.ts`: `assignLeads(db, project, ids: number[], accountId: number | null, user, options?): { count: number; name?: string }`, moved from `app.ts` with its checks, audit and notifications unchanged.
- `server/sales.ts`: `setSalesOwner(db, project, leadId: number, accountId: number | null, expected: string | null, user, clock): void`, the body of the existing owner route; `listSalesPeople` exported.

- [ ] Move the code. The routes call the functions. No behaviour changes and no test expectation changes.
- [ ] Run lint and every test file that mentions `assign` or `sales/owner`. Expected: all pass.

### Task 2: Proposals and Confirm

**Files:** Create `SA/actions.ts`. Modify `SA/schema.ts`, `SA/routes.ts`, `SA/threads.ts`. Test: `tests/assistant-actions.test.ts`.

**Interfaces, consumes:** Task 1. **Produces:**
- Table `assistant_actions(id TEXT PK, project_id, thread_id, message_id, account_id, kind CHECK IN ('sales_owner','bda'), plan_json, status CHECK IN ('waiting','done','cancelled'), expires_at, created_at, settled_at)`, deleted with its conversation.
- `type AssignPlan = { kind: 'sales_owner' | 'bda'; steps: { lead_id: number; lead_created_at: string; expected: string | null; account_id: number }[]; left_out: number }`. `expected` is the hand-off's `updated_at` for Sales, else null.
- `proposeAssign(db, project, input: { kind; company_ids: number[] | 'all_unassigned'; person?: string }): AssignPlan | { error: string }`
- `saveAction(db, owner, messageId, plan, clock): void`, called inside the turn's save transaction.
- `POST …/assistant/actions/:id/confirm` with `{ account_id?: number }` (someone else for every company) and `POST …/assistant/actions/:id/cancel`.
- `readThread` messages gain `action: null | { id, kind, status: 'waiting'|'expired'|'done'|'cancelled', companies: { id, name }[], people: { account_id, name, open_count, count }[], choices: { account_id, name, open_count }[], left_out }`.

- [ ] Write failing tests: confirm assigns once and writes the same audit entry as the screen; a second confirm returns `done` without a second audit entry; BDA, Sales and View as get 403; another Manager's action gets 404; expired, cancelled, already assigned, re-created company, changed hand-off and removed person each give 409 and change nothing, including for a batch where only one company fails; `account_id` of an inactive, wrong-role or other-project person gives 400; a person with fewest open companies is chosen and ties are stable; a typed name matching none or several people returns an error without listing names.
- [ ] Implement. Confirm runs in one `immediate` transaction that starts with `liveAccess`.
- [ ] Run the tests. Expected: pass.

### Task 3: The chat tool

**Files:** Modify `SA/tools.ts`, `SA/turn.ts`, `SA/skills.ts`, `SA/skills/*.md`, `SA/threads.ts`, `SA/settings.ts`. Test: `tests/assistant-tools.test.ts`, `tests/assistant-turn.test.ts`.

**Interfaces, consumes:** `proposeAssign`, `saveAction`. **Produces:**
- Tool `propose_assignment`, roles `['admin']`, input `{ to: 'sales' | 'bda', company_ids?: number[] (1 to 50), all_unassigned?: boolean, person?: string }`. With neither, it uses the open company. Output to the AI: `{ ready: true, companies: n, left_out: n }` or `{ error }`.
- Tool results may carry `plan`. The turn keeps the first; a second call in the same turn is refused. Nothing is written before the final save.
- `historyFor` adds one line written by code to an answer that had a proposal: `[Assignment: waiting for Confirm | confirmed | cancelled | expired]`.
- `configKey` includes `assistantTestVersion = 2`, so chat locks until the new questions pass.
- Prompt: replace "read-only". Say the AI can only prepare an assignment, that the person presses Confirm, and never to say it is done. For anything else it cannot do, name the IMT screen where the person can do it.

- [ ] Write failing tests: the turn saves the answer and action together; a failed turn saves neither; a BDA is never offered the tool and a forced call is refused; no colleague's name is in any message sent to the AI; two calls keep one plan; history shows each status.
- [ ] Implement and run. Expected: pass.

### Task 4: The card

**Files:** Create `UI/ActionCard.tsx`. Modify `UI/Chat.tsx`, `UI/AssistantPanel.tsx`, `UI/AssistantPanel.css`. Test: `tests/assistant-ui.test.ts`.

**Interfaces, consumes:** `action` from Task 2.

- [ ] The card reads "Give Pinecrest Machinery to Sami Sales (2 open companies)", with a **Someone else** list, **Confirm** and **Cancel**. Several companies: count per person, names under **Show companies**, and "3 more are left out" when `left_out` is above zero.
- [ ] After Confirm the card says "Done", Start my day and the open page reload, and the card shows the first item of the new day list as **Next**. This uses no AI.
- [ ] A 409 shows the server's words and a disabled Confirm. Buttons are disabled while saving. Focus moves to the result.
- [ ] Tests for waiting, saving, done, expired, cancelled and refused. Run lint and the UI tests.

### Task 5: Test questions, guides and release check

**Files:** Modify `tests/fixtures/assistant-questions.json`, `scripts/assistant-eval.ts`, `docs/guides/assistant/*.md`, the roadmap, the design, `AGENTS.md`, `docs/plans/imt-v2/STATUS.md`.

- [ ] Add five questions: assign the open company to whoever is free; assign to a named person; assign all new companies; a BDA asking to assign (refused, with where to go); "send the first email" (refused, with where to go). Score the saved proposal, not only the words.
- [ ] Full tests and build, Chrome checks for three roles and View as at 1440, 1024 and 390.
- [ ] Paid test on `gpt-6-luna`, **only after the user approves its cost limit**. Then unlock locally.

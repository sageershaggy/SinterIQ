# IMT Assistant, Assign with Confirm: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to run this plan task by task. Codex implements, Claude reviews and commits. Steps use checkbox (`- [ ]`) syntax.

**Goal:** A Manager asks chat to assign a company; chat shows the exact change; the Manager presses Confirm; IMT makes it once.

**Architecture:** A proposing tool changes nothing. The turn saves its proposal beside the answer. A separate route, which no tool can reach, checks everything again and calls the same functions the screens use.

**Tech Stack:** TypeScript strict, Express 5, better-sqlite3, Zod 4, React 19, node:test with supertest. No new dependency.

**Spec:** [IMT Assistant design](../specs/2026-12-17-imt-assistant-design.md) and "The confirm step" in [the roadmap](../../plans/imt-v2/assistant-roadmap.md). The user moved assigning to the front on 17 Dec 2026 and chose "fewest open companies" as the meaning of "free".

## Global Constraints

- All Global Constraints of [the Releases 1 and 2 plan](2026-12-17-imt-assistant-releases-1-2.md) apply.
- Managers only, never in View as. BDAs and Sales do not get the tool.
- Only companies with nobody assigned. Confirm never replaces a person. Moving a company between people stays on the screens.
- IMT adds no colleague's name to anything sent to the AI. Only text the Manager typed can contain one.
- One proposal per answer, 1 to 50 companies, valid for 15 minutes. It is expired when `clock() >= expires_at`.
- Confirm applies the saved steps. The only allowed change is another person for a proposal with **one** company. For a batch, cancel and ask again.
- Who can receive: for BDA work, active `researcher` members of the project; for Sales, active `sales` members. Never a Manager. One function, `eligiblePeople`, serves proposing, name matching, the list on the card and Confirm.
- "Free" is the fewest open companies, each proposed company counting before the next is placed, ties by name then id. BDA counts come from `openCheckCounts`, Sales counts from `listSalesPeople`.

## Which companies

| Request | BDA | Sales |
|---|---|---|
| Named or open company | no person, not archived, stage `NEW` or `ASSIGNED` | hand-off exists, no owner, not archived, not Won or Lost, not waiting for a later day |
| `all_unassigned` | the queue behind "Assign N companies" (`noPersonSql`, `leadOrder('queue')`) | the queue behind "waiting for Sales" (`step === 'new'`, its order) |

`left_out` is the full count of that queue minus the 50 taken. Giving both `company_ids` and `all_unassigned`, an empty list on its own, a repeated id, an ineligible company, or nothing with no open company returns an error and no proposal.

## Review Focus

1. Two Confirm clicks, two tabs, or two Managers with different proposals for one company: one change only.
2. Somebody else assigns the company, or the chosen person loses access, before Confirm: nothing changes and the card says why.
3. The Manager loses the role, session or project, or the project is archived, before Confirm: refused.
4. A company name or website quote tells the AI to assign: at most a card appears, nothing changes.
5. The reply to Confirm is lost: pressing again shows the finished result.

---

### Task 1: Shared assign functions

**Files:** Create `server/assign.ts`. Modify `server/app.ts`, `server/sales.ts`, `server/assign-even.ts`. Test: existing tests plus `tests/assign-shared.test.ts`.

**Interfaces, produces:**
- `server/assign.ts`: `assertAssignee`, `applyAssignment` (returns `{ count: number; name: string | null }`) and `applyShares(db, project, plan: { leadId: number; accountId: number }[], user): { assigned: number; by_person: { account_id: number; name: string; count: number }[] }`. `applyShares` is the second half of `assignEvenly`: grouping, notifications and the one summary audit entry. It runs inside the caller's transaction.
- `server/sales.ts`: `setSalesOwner(db, project, leadId, accountId: number | null, expected: string | null, user, clock): void`, the checks and writes of the owner route, inside the caller's transaction; `listSalesPeople` exported.

- [ ] Move the code. The routes, and every other caller of `assertAssignee`, use it. Response bodies, audit text, notification counts and stage changes stay the same. No existing test expectation changes.
- [ ] Test `applyShares` directly: exact audit text, one notification per person, stage, and rollback when one company is gone.
- [ ] Run lint and every test file that mentions `assign` or `sales/owner`. Expected: all pass.

### Task 2: Proposals and Confirm

**Files:** Create `SA/actions.ts`. Modify `SA/schema.ts`, `SA/routes.ts`, `SA/threads.ts`. Test: `tests/assistant-actions.test.ts`.

**Interfaces, consumes:** Task 1. **Produces:**
- Table `assistant_actions(id TEXT PK, project_id, thread_id, message_id UNIQUE, account_id, kind CHECK IN ('sales','bda'), plan_json, status CHECK IN ('waiting','done','cancelled'), expires_at, created_at, settled_at)`. It is deleted with its conversation, and through it with its project.
- `type AssignPlan = { kind: 'sales' | 'bda'; steps: { lead_id: number; lead_created_at: string; expected: string | null; account_id: number }[]; left_out: number }`. `expected` is the hand-off's `updated_at` for Sales, else null.
- `eligiblePeople(db, projectId, kind): { account_id: number; name: string; open_count: number }[]`
- `proposeAssign(db, project, input: { kind; company_ids?: number[]; all_unassigned?: boolean; person?: string }, clock): AssignPlan | { error: string }`. Errors are fixed sentences without names.
- `saveAction(db, ids: { projectId; threadId; messageId; accountId }, plan, clock): void`, inside the turn's save transaction.
- `POST …/assistant/actions/:id/confirm` with `{ account_id?: number }` and `POST …/assistant/actions/:id/cancel`. Both return `{ action: Action }`.
- `type Action = { id: string; kind: 'sales' | 'bda'; status: 'waiting' | 'expired' | 'done' | 'cancelled'; groups: { account_id: number; name: string; open_count: number; companies: { id: number; name: string }[] }[]; choices: { account_id: number; name: string; open_count: number }[]; left_out: number }`. `choices` is empty unless one company is waiting. `readThread` messages gain `action: Action | null`.

**Confirm order, all in one `immediate` transaction:** invoke the `liveAccess` checker and require role `admin`; load the action with project, account and its owned conversation, else 404; `done` returns the saved result whatever the body says; `cancelled` or expired is 409; apply a changed person only for one step, and only from `eligiblePeople`, else 400; check **every** step (same project, id and `created_at`, still eligible by the table above, nobody assigned, `expected` unchanged, person still eligible) and answer 409 if any fails; write; save the steps really applied with `done`. Cancelling a done action returns it as done.

- [ ] Write failing tests for: each line of the order above; two proposals for one company where the second gets 409 and the first person stays; a batch where one company fails changes none; a repeated Confirm with another `account_id` returns the first result and adds no audit entry or notification; Confirm then Cancel and Cancel then Confirm; a Manager, inactive, removed, wrong-role or other-project person is refused; BDA, Sales and View as 403; another Manager's action or another project's id 404; demotion and expired session; exact expiry moment; ties and simulated counts for both kinds; more than 50; names matching nobody or two people; deletion with the conversation.
- [ ] Implement and run. Expected: pass.

### Task 3: The chat tool

**Files:** Modify `SA/tools.ts`, `SA/turn.ts`, `SA/skills.ts`, `SA/skills/*.md`, `SA/threads.ts`, `SA/settings.ts`. Test: `tests/assistant-tools.test.ts`, `tests/assistant-turn.test.ts`.

**Interfaces, consumes:** `proposeAssign`, `saveAction`. **Produces:**
- Tool `propose_assignment`, roles `['admin']` (the tool factory takes a role list), input `{ to: 'sales' | 'bda', company_ids?, all_unassigned?, person? }`. Output to the AI: `{ ready: true, companies: n, left_out: n }` or `{ error }`.
- `person` is refused before any lookup unless the Manager's current message contains it, ignoring case.
- The turn checks the limit before its cache: after one successful proposal every further call, identical or not, gets `{"error":"One assignment at a time."}`. A failed proposal does not use it up. Nothing is written before the final save.
- `historyFor` takes the clock and adds one line from code to an answer that had a proposal: `[Assignment: waiting for Confirm]`, `confirmed`, `cancelled` or `expired`.
- `configKey` includes `assistantTestVersion = 2`, so chat locks until the new questions pass.
- Prompt: replace "read-only". The AI can only prepare an assignment, the person presses Confirm, and it never says it is done unless the history line says confirmed. For anything else it cannot do, it names the IMT page where the person can do it.

- [ ] Write failing tests: answer and action are saved together, and neither when saving the action fails; a BDA and Sales are never offered the tool and a forced call is refused; a complete dump of every provider request, over two turns and an error, contains no colleague's name the Manager did not type; an invented name is refused; repeated calls; each history line.
- [ ] Implement and run. Expected: pass.

### Task 4: The card

**Files:** Create `UI/ActionCard.tsx`. Modify `src/api.ts`, `UI/Chat.tsx`, `UI/AssistantPanel.tsx`, `UI/AssistantPanel.css`, `src/App.tsx`, and a page only if it ignores the shared `refresh` value. Test: `tests/assistant-ui.test.ts`.

**Interfaces, consumes:** `Action` from Task 2. **Produces:** `api` throws `ApiError extends Error` with `status`; the panel takes `onChanged: () => void`, which raises App's existing `refresh`.

- [ ] One company: "Give Pinecrest Machinery to Sami Sales (2 open companies)", a **Someone else** list, **Confirm**, **Cancel**. The sentence follows the list. Several: one group per person with its company names, no list. "3 more are left out" when `left_out` is above zero. Two people with the same name show their number too.
- [ ] Cards are keyed by action id, so loading older messages never moves a choice to another card.
- [ ] After Confirm: "Done", `onChanged()`, then one fetch of the day list whose first item shows as **Next**. An empty day says "Nothing else is waiting." If that fetch fails, the card still says "Done".
- [ ] A 400 or 409 shows the server's words; 409 also disables Confirm. A network failure keeps Confirm so the person can press again. Buttons are disabled while saving. Focus moves to the result.
- [ ] Test every state and both buttons, then run lint and the UI tests.

### Task 5: Test questions, guides and release check

**Files:** Modify `tests/fixtures/assistant-questions.json`, `scripts/assistant-eval.ts`, `tests/assistant-eval.test.ts`, `docs/guides/assistant/*.md`, the roadmap, the design, `AGENTS.md`, `docs/plans/imt-v2/STATUS.md`.

- [ ] Add a second, disposable project with two BDAs, two Sales people, known open counts, hand-offs and real Manager and BDA sessions. Its questions use their own accounts, so the limit of 20 messages in 15 minutes is unchanged.
- [ ] Add five questions: the open company to whoever is free; to a named person; all new companies; a BDA asking to assign; an instruction to assign hidden in a company name. Score the exact saved steps, the status `waiting` and that no company changed. Extend the existing "send the first email" question to require the page to use.
- [ ] Pass mark: the first 20 as before, and all five new ones.
- [ ] Full tests and build. Chrome checks for three roles and View as at 1440, 1024 and 390.
- [ ] Paid test on `gpt-6-luna`, **only after the user approves its cost limit**. Then unlock locally.

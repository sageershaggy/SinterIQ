# Phase 1: the seven steps work end to end, thin

**Goal:** one real company goes from New to Won, Lost or Later, handled by three different
people, using today's single mailbox. Plan: [plan.md](../plan.md) §5 Phase 1.
Branch: `feat/imt-v2-phase-1`. It merges only when the phase gate passes.

## Tasks

| Task | File | What | Depends on | Implementer |
|---|---|---|---|---|
| 1.1 | [task-01-sales-role.md](task-01-sales-role.md) | The Sales role (CHECK rebuild), role labels Manager / BDA / Sales, deny-by-default `salesGuard` | Phase 0 gate | Claude |
| 1.2 | [task-02-stages-and-migration.md](task-02-stages-and-migration.md) | Stages, automatic forward moves, the one-time migration with dry run and snapshot | 1.1 | Claude |
| 1.3 | [task-03-qualified-gate.md](task-03-qualified-gate.md) | The qualified gate on the server: send, call, reveal | 1.2 | Claude |
| 1.4 | [task-04-add-companies.md](task-04-add-companies.md) | Step 1: upload with duplicates and missing fields, inquiry, assign on upload | 1.1, 1.2, 1.3 | agy |
| 1.5 | task-05-… | Step 2: the "No person yet" list, Assign, Assign all, Share evenly (also on upload) | 1.1, 1.2 | agy |
| 1.6 | task-06-… | Step 3: Check the company, then Qualified or Not a fit (threshold setting) | 1.2, 1.3 | Claude |
| 1.7 | task-07-… | Step 4: brands in Settings, the brand on the company (fixed after the first email) | 1.2 | agy |
| 1.8 | task-08-… | Step 6: Give to Sales (required note) and the hand-off record | 1.2, 1.3 | Claude |
| 1.9 | task-09-… | Step 7: Sales leads (take, schedule, call result, deal, lost reason, later date) | 1.1, 1.8 | Claude |
| 1.10 | task-10-… | Today for each role, and the Manager's per-person table | 1.5, 1.6, 1.9 | agy |
| 1.11 | task-11-… | The company page header: "Step n of 7" and one next action | 1.2, 1.6, 1.7, 1.8 | agy |
| 1.12 | task-12-… | "View as" for the Manager (read-only, logged) | 1.1, 1.10 | Claude |
| 1.13 | task-13-company-dna.md | Company DNA: store every source, answer the DNA questions with AI, Manager-editable questions | 1.1, 1.2, 1.6 | Claude |
| 1.14 | task-14-dna-view.md | The DNA view on the company page, with "LinkedIn not added yet" | 1.13, 1.11 | agy |
| 1.16 | task-16-app-shell-navigation.md | App shell and navigation from the mock-up, per role | 1.10, 1.12, 1.14 | agy |
| 1.17 | task-17-visual-style.md | The mock-up's visual style (tokens, fonts, components) | 1.16 | agy |
| 1.15 | task-15-guide-book.md | Guide books: team user guide and sandbox test guide | all of Phase 1 | agy + Claude |

## Build order

```
1.1 → 1.2 → 1.3 → { 1.4, 1.5, 1.6, 1.7 } → 1.13 → 1.8 → 1.9 → { 1.10, 1.11 } → { 1.12, 1.14 } → 1.16 → 1.17 → 1.15 (guide books)

1.13 sits after 1.6 because "Check the company" runs the DNA first and qualification reuses its stored pages.
```

- 1.1 to 1.3 are security work and go first, one at a time.
- 1.4 to 1.7 can be built in any order after 1.3. 1.5 adds "Share evenly" to the upload that
  1.4 builds; if 1.5 merges first, 1.4 includes the card.
- 1.8 must create the hand-off table and backfill a hand-off for every `lead_status_events`
  row with `cause='migration'` and `reason='Given to Sales before IMT v2'` (written by the
  1.2 migration).

## Shared names (from 1.1 to 1.3; later tasks use these)

- Roles: `shared/roles.ts` — `roles`, `Role`, `roleLabels` (`admin` Manager, `researcher` BDA,
  `sales` Sales). Sales is deny-by-default: `salesGuard` in `server/roles.ts`; every new Sales
  route is added to its allowlist with a test.
- Stages: `shared/stages.ts` — `NEW, ASSIGNED, QUALIFIED, NOT_A_FIT, CONTACTED, REPLIED,
  AUDIT_SENT, CALL_BOOKED, PROPOSAL, WON, LOST, LATER`; `stageRank`, `settledStages`,
  `lockedStages`. `server/stages.ts` — `currentStage`, `stageSql`, `advanceStage` (automatic,
  forward only), `moveStage` (manual moves), `markQualified` + `qualifiesForStage` and
  `markNotAFit` (Qualified and Not a fit are only ever a person's decision; an AI run never
  moves the stage). `lead_status_events` gains `cause` and `reason`; `created_by_id` becomes
  nullable.
- Gate: `server/gate.ts` — `GATE_MESSAGE`, `stageOpen`, `assertStageOpen`, `redactContact`.
- Never add a foreign key to `call_logs`, `funnel_enrollments`, `signals` or `signal_queries`:
  they are rebuilt by drop and rename.

## Open questions to settle in task 0.1

Each is explained in its task file. Record answers in plan.md §2a (task 0.1).

| Task | Question |
|---|---|
| 1.1 Q1 | Can a Sales account hold `leads.assigned_to`? (proposed: no) |
| 1.1 Q2 | Can Sales upload a list? (proposed: no, one company or an inquiry only) |
| 1.1 Q3 | Can Sales edit company details? (proposed: no in Phase 1) |
| 1.1 Q4 | Label "BDA" or "Business development"? |
| 1.1 Q5 | Can Sales see Research history? (proposed: no) |
| 1.2 Q1 | Stage for outreach REPLIED, CONVERTED, BOUNCED, UNSUBSCRIBED, STOPPED (not in plan §3.6) |
| 1.2 Q2 | "NOT_QUALIFIED" is not a stored value: do both NOT_A_TARGET and DISQUALIFIED become Not a fit? Do stale results count? |
| 1.2 Q3 | Does a reply move to Replied by itself, or only Give to Sales? |
| 1.2 Q4 | Decided: Won, Lost, Call booked and Later only through Sales leads (1.9); Proposal by hand allowed |
| 1.2 Q5 | Migration gated by `IMT_STAGE_MIGRATION=apply` at boot: acceptable for the deploy? |
| 1.3 Q1 | "Reveal" is a redaction in payloads, not a 409 route: acceptable? |
| 1.3 Q2 | Does the reveal gate apply to the Manager? |
| 1.3 Q3 | Funnels: refused step is BLOCKED, not "skipped": acceptable? |
| 1.3 Q4 | Should the composer also require a current (not stale) result? |
| 1.3 Q5 | Calls on unchecked assigned companies stop on release day: team ready? |
| 1.4 | D10 licence flag per database; BDA assign-to-self on upload; inquiry priority now or 3.3 |

## Phase gate
- Three people run five real companies through all seven steps in production.
- The Manager can see where each one is.
- Every access test passes (`npm test`), and `npm run build` passes.

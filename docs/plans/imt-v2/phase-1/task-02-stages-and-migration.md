# Task 1.2: Stages, automatic moves and the one-time migration

**Phase:** 1 · **Depends on:** 1.1 (roles, `server/snapshot.ts`) · **Size:** L (4–5 days)
**Implementer:** Claude (migration of live data)
**Plan:** [plan.md](../plan.md) §3.1, §3.6, §4

## Why
Every step of the process is saved as a stage (plan.md §1). Today a lead has three status
fields and people do not know which one to read. After this task each company has **one**
stage that people see and filter on; the qualification and outreach fields feed it; and every
existing company is placed in the right stage once, with a dry run Sageer reviews first.

## What exists today
- **The manual pipeline status.** `shared/crm.ts:6-28`: `pipelineStatuses` = `NEW, CONTACTED,
  INTERESTED, MEETING_BOOKED, PROPOSAL_SENT, WON, LOST, NOT_INTERESTED`; `defaultPipelineStatus
  = 'NEW'` (no row means New).
- **Its history.** `server/crm-schema.ts:22-31`, table `lead_status_events`: append-only; the
  current status is the newest row (`server/crm.ts:23-26` `pipelineStatusSql`,
  `server/crm.ts:59-66` `currentStatus`). Values are validated by the API, not a CHECK
  (`server/crm-schema.ts:15-17`).
  **`created_by_id INTEGER NOT NULL REFERENCES accounts(id)`** (`server/crm-schema.ts:27`).
  There is no way to record "the system" as the actor without changing this column.
- **The manual move.** `PUT /api/projects/:projectId/leads/:leadId/pipeline-status`
  (`server/crm.ts:105-134`): any project member; refuses a stale `from` (409); writes one row
  and an audit line.
- **Qualification** (`leads.status`): stored values are `UNREVIEWED`, `QUALIFIED`,
  `NOT_A_TARGET`, `NEEDS_REVIEW` (AI, `shared/types.ts:1`) and `DISQUALIFIED` (a person,
  `shared/types.ts:10-12`). **There is no stored value `NOT_QUALIFIED`**: that is the name of a
  list filter (`shared/lead-filters.ts:20-26`) meaning "Not a target on the current training".
  Writes: the run save `server/app.ts:2370-2390`, a review `server/app.ts:2500-2502`, the
  by-hand decision `server/app.ts:2671-2673`.
- **Outreach** (`leads.outreach_status`, default `NOT_CONTACTED`,
  `server/outreach-schema.ts:52-53`): `CONTACTED` on a send (`server/outreach.ts:318-321`),
  `REPLIED` on a matched reply (`server/mailbox.ts:237-241`), `REPLIED/INTERESTED/CONVERTED/
  STOPPED/UNSUBSCRIBED` by a person (`server/funnels.ts:701-717`, route `:1541`), `BOUNCED`
  (`server/bounces.ts:149`), `UNSUBSCRIBED` (`server/outreach.ts:66`).
- **Assignment** writes: `server/app.ts:2586-2591` (single and bulk), import
  `server/lead-import.ts:553-555`, release `server/auth.ts:186`.
- **Calls:** `recordCall` (`server/calls.ts:40-…`), the one place a call is written.
- **Readers of the pipeline status:** the lead list "Lead status" facet
  (`shared/lead-filters.ts:150-152`, `server/lead-filters.ts:186`), analytics
  (`server/analytics.ts:164,231`), team activity (`server/team-activity.ts:170-188` owned by
  status; `:264-282` status changes counted **by `created_by_id`, every row**), the UI
  (`src/LeadStatus.tsx`, `src/TeamActivity.tsx:137,286,333`).
- **Snapshots:** `VACUUM INTO` before a project delete (`server/project-delete.ts:192-224`);
  task 1.1 moves it into `server/snapshot.ts`.
- Mock-up: stages `IMT-prototype.html:3902-3903`; "nobody skips the check" `:8376-8384`
  (`moveProblem`); history rows `:3969-3974`.

## What changes

### Data

**1. Stage keys** — `shared/stages.ts` (new). Fixed keys; the server gives them meaning.
```ts
export const stages = ['NEW','ASSIGNED','QUALIFIED','NOT_A_FIT','CONTACTED','REPLIED',
  'AUDIT_SENT','CALL_BOOKED','PROPOSAL','WON','LOST','LATER'] as const;
export type Stage = (typeof stages)[number];
export const stageLabels: Record<Stage, string> = { NEW: 'New', ASSIGNED: 'Assigned',
  QUALIFIED: 'Qualified', NOT_A_FIT: 'Not a fit', CONTACTED: 'Contacted', REPLIED: 'Replied',
  AUDIT_SENT: 'Audit sent', CALL_BOOKED: 'Call booked', PROPOSAL: 'Proposal', WON: 'Won',
  LOST: 'Lost', LATER: 'Later' };
/** Forward order for automatic moves. NOT_A_FIT and LATER are side states: no rank. */
export const stageRank: Partial<Record<Stage, number>> = { NEW: 0, ASSIGNED: 1, QUALIFIED: 2,
  CONTACTED: 3, REPLIED: 4, AUDIT_SENT: 5, CALL_BOOKED: 6, PROPOSAL: 7, WON: 8, LOST: 8 };
/** Automatic moves never leave these. */
export const settledStages: Stage[] = ['NOT_A_FIT', 'WON', 'LOST', 'LATER'];
/** Before the check: no send, no call, no reveal (task 1.3). */
export const lockedStages: Stage[] = ['NEW', 'ASSIGNED', 'NOT_A_FIT'];
/** Values written before IMT v2; kept so old history rows still read. */
export const legacyStatusLabels = { INTERESTED: 'Interested', MEETING_BOOKED: 'Meeting booked',
  PROPOSAL_SENT: 'Proposal sent', NOT_INTERESTED: 'Not interested' } as const;
```
`shared/crm.ts` keeps exporting `pipelineStatuses`, `pipelineStatusLabels` and
`defaultPipelineStatus` as aliases of `stages`, `stageLabels` and `'NEW'`, so the readers listed
above keep compiling; then rename them one by one in this task.

**2. `lead_status_events` rebuild** (`installStageSchema(db)` in `server/crm-schema.ts`, run
after `installCrmSchema`). Only when `pragma_table_info('lead_status_events')` shows
`created_by_id` with `notnull=1`. `lead_status_events` is a child table (nothing references
it), so a plain rebuild with foreign keys ON is safe, as in `widenCallLog`.
```sql
-- in one db.transaction
DROP TABLE IF EXISTS lead_status_events_new;
CREATE TABLE lead_status_events_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  from_status TEXT NOT NULL, to_status TEXT NOT NULL,
  created_by_id INTEGER REFERENCES accounts(id),   -- NULL for 'system' and 'migration'
  created_by TEXT NOT NULL, created_at TEXT NOT NULL,
  cause TEXT NOT NULL DEFAULT 'person',            -- 'person' | 'system' | 'migration' (API-validated)
  reason TEXT NOT NULL DEFAULT ''                  -- e.g. 'Not interested'; never personal data
);
INSERT INTO lead_status_events_new
  (id, project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at)
  SELECT id, project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at
  FROM lead_status_events;
DROP TABLE lead_status_events;
ALTER TABLE lead_status_events_new RENAME TO lead_status_events;
CREATE INDEX IF NOT EXISTS lead_status_events_lead ON lead_status_events(project_id, lead_id, id DESC);
```
Check the row count before and after; throw (boot stops) if they differ. Fresh installs get
the new shape directly from `installCrmSchema` (`server/crm-schema.ts:22-31` updated).
Existing rows keep `cause='person'`. History rows are never updated or deleted.

**3. The one-time migration** — `server/stage-migration.ts` (new), guarded by meta key
`imt_stages_v1`.

`planStageMigration(db)` reads only (works on a read-only connection) and returns, for every
lead in every project (archived leads included), `{ projectId, leadId, from, to, rule, reason }`
where `from` is the current value (`pipelineStatusSql`, `'NEW'` if no row). The **first rule
that matches wins**, so the most advanced fact decides:

| # | Rule (inputs today) | Stage | `reason` | plan.md §3.6 row |
|---|---|---|---|---|
| R1 | pipeline `WON` | WON | | WON |
| R2 | pipeline `LOST` | LOST | | LOST |
| R3 | pipeline `NOT_INTERESTED` | LOST | `Not interested` | NOT_INTERESTED |
| R4 | pipeline `PROPOSAL_SENT` | PROPOSAL | | PROPOSAL_SENT |
| R5 | pipeline `MEETING_BOOKED` | CALL_BOOKED | | MEETING_BOOKED |
| R6 | pipeline `INTERESTED` **or** outreach `INTERESTED` | REPLIED | `Given to Sales before IMT v2` | INTERESTED |
| R7 | outreach `CONVERTED` | REPLIED | `Given to Sales before IMT v2` | *not in plan — Q1* |
| R8 | outreach `REPLIED` | REPLIED | | *not in plan — Q1* |
| R9 | pipeline `CONTACTED` **or** outreach in `CONTACTED, BOUNCED, UNSUBSCRIBED, STOPPED` | CONTACTED | | CONTACTED (BOUNCED etc.: Q1) |
| R10 | `leads.status` in `NOT_A_TARGET, DISQUALIFIED` | NOT_A_FIT | | "NOT_QUALIFIED" — Q2 |
| R11 | `leads.status = 'QUALIFIED'` | QUALIFIED | | Qualified, nothing sent yet |
| R12 | `assigned_to IS NOT NULL` | ASSIGNED | | No status, assigned |
| R13 | otherwise | NEW | | No status, not assigned |

`applyStageMigration(db, plan)` runs in **one** transaction: for each row whose `to` differs
from `from`, insert one `lead_status_events` row with `from_status=from`, `to_status=to`,
`created_by_id=NULL`, `created_by='IMT migration'`, `cause='migration'`, `reason`. Rows where
`to === from` (for example `NEW`, `CONTACTED`, `WON`, `LOST` that already match) write nothing.
Then it sets `meta.imt_stages_v1` to a JSON of the counts. If anything throws, nothing is
written.

The Sales hand-off record for R6/R7 is **not** created here: that table belongs to task 1.8,
which backfills a hand-off for every event with `cause='migration'` and
`reason='Given to Sales before IMT v2'`. (Write that line into task 1.8.)

**When it runs** (`openDatabase`, after `installStageSchema`):
- `meta.imt_stages_v1` set → nothing.
- No leads at all (fresh install, tests) → set the meta key with zero counts. No snapshot.
- Leads exist and environment variable `IMT_STAGE_MIGRATION` is not `apply` → **throw**:
  "The stage migration has not run. Run `npm run stages:dry-run` and review the counts, then
  start once with IMT_STAGE_MIGRATION=apply." The boot stops; nothing changes.
- Leads exist and `IMT_STAGE_MIGRATION=apply` → `snapshotDatabase(db, dataDir,
  'before-stage-migration')` (throws if it cannot be written and read back), then apply, then
  log one line with the counts per rule (counts only; no company names).

**Dry run** — `scripts/stage-migration.ts`, npm script `stages:dry-run`:
`tsx scripts/stage-migration.ts <path-to-innovista.db>`. Opens the file with
`new Database(path, { readonly: true, fileMustExist: true })` (never through `openDatabase`,
which would run installers), calls `planStageMigration`, prints a table: rule, stage, count;
then a second table per project: stage, count; then the total and how many rows would be
written. It writes nothing. Run it on a copy of the production database, and send the output
to Sageer before deploying (plan.md §7).

### Server

**`server/stages.ts` (new)**
- `currentStage(db, projectId, leadId): Stage` (replaces `currentStatus`, `server/crm.ts:59-66`).
- `stageSql` (replaces `pipelineStatusSql`; same SQL).
- `advanceStage(db, { projectId, leadId, to, reason? })`: the **only** automatic move. Called
  inside the caller's transaction. It does nothing when the current stage is settled
  (`NOT_A_FIT, WON, LOST, LATER`) or when `stageRank[to] <= stageRank[current]`. Otherwise it
  inserts a row with `cause='system'`, `created_by_id=NULL`, `created_by='IMT'`. It never
  touches `leads` (no status, score, revision or review change; `AGENTS.md:42` stays true).

**Automatic moves (inputs → stage)** — each call goes in the same transaction as the write
that triggers it:

| Trigger | Where | Move to |
|---|---|---|
| A lead gets an owner | `server/app.ts:2586-2591`, `server/lead-import.ts:553-555` | ASSIGNED |
| An email is recorded as sent | `server/outreach.ts:318-321` (composer and funnels both pass here) | CONTACTED |
| A call is logged | `recordCall`, `server/calls.ts:40` | CONTACTED |
| A matched reply, or a person records REPLIED / INTERESTED | `server/mailbox.ts:237-241`, `server/funnels.ts:701-717` | REPLIED (Q3) |

Nothing moves a stage backward automatically. Losing an owner (`server/auth.ts:186`) does
**not** move ASSIGNED back to NEW; the "No person yet" list (task 1.5) reads
`assigned_to IS NULL`, not the stage.

**Qualified is a person's decision, never automatic** (team-lead decision; process PDF "the
BDA marks the company as qualified or not a fit"; mock-up "Mark as qualified"). An AI run that
saves `QUALIFIED` (`server/app.ts:2370-2390`) **does not move the stage**: it only shows the
score and enables the button. The stage moves to QUALIFIED when a person marks it:
- the by-hand review (`server/app.ts:2500-2502`) or decision (`server/app.ts:2671-2673`)
  when the person sets `QUALIFIED`, and
- task 1.6's check-decision route.
Each of these calls `markQualified(db, { projectId, leadId, user })` in `server/stages.ts`
(new), in the same transaction. It checks `qualifiesForStage(lead)`, the one definition
shared with task 1.6: **a current check exists (`latest_run_id` set, not stale) and the stage
is NEW or ASSIGNED**. It does not look at the AI's verdict: a person may overrule the AI
("Qualify anyway"). Each person route records the person's QUALIFIED decision on
`leads.status` first, then calls `markQualified`. The D3 threshold and "Qualify anyway" live
only in 1.6's check-decision route.
It refuses from a settled stage, does nothing when the stage is already ranked at or above
QUALIFIED, and otherwise writes a row with `cause='person'` and the person's id and name (it is
their decision, so team activity counts it). It never touches `leads`.

**Where the person-only guarantee comes from.** An AI run also leaves `status='QUALIFIED'` with
a current check, so the predicate alone would pass after a run. The guarantee is that
`markQualified` (and `moveStage` to `QUALIFIED`) is called **only** from routes where a person
decides: the review route, the by-hand decision route, 1.6's check-decision route, and the
manual stage route. Qualification runs (`server/app.ts:2099-2410` path, `qualifyLead`),
qualification jobs (`server/qualification-jobs.ts`), quick decisions
(`server/quick-decision.ts`), research (`server/lead-research.ts`), import screening
(`server/import-screen.ts`) and discovery never call them.

**Not a fit is also a person's decision, symmetric with Qualified.** `markNotAFit(db,
{ projectId, leadId, user, reason })` in `server/stages.ts`, called in the same transaction by:
- the by-hand decision route (`server/app.ts:2671-2673`) when the person sets `DISQUALIFIED`;
- the by-hand review route (`server/app.ts:2500-2502`) when the person's verdict is
  `NOT_A_TARGET`. **Note:** this route cannot set `DISQUALIFIED`; its schema is
  `decisionSchema = z.enum(['QUALIFIED','NOT_A_TARGET','NEEDS_REVIEW'])`
  (`server/validation.ts:124`), so a person's rejection there is stored as `NOT_A_TARGET`
  with `reviewed=1`;
- task 1.6's check-decision route.
It moves the stage to `NOT_A_FIT` from NEW, ASSIGNED or QUALIFIED. From a stage past
Qualified, or from a settled stage, it does nothing. It writes a row with `cause='person'`,
the person's id and name, and `reason` = the person's notes (first 200 characters; the review
route's `notes`), or "Not a fit" when empty. It never touches `leads`. An **AI** verdict of
`NOT_A_TARGET` (a run, `reviewed=0`) moves no stage.

**Manual moves** — exported as `moveStage(db, { projectId, leadId, to, from, reason, user })`
in `server/stages.ts` (used by tasks 1.5–1.9; it applies rules 1–8 below and must be called
inside the caller's transaction). `PUT …/pipeline-status` (`server/crm.ts:105-134`) becomes a
thin route over it.
Body: `{ status: Stage, from: Stage, reason?: string (≤200) }`. Rules, checked in the
transaction against the fresh current stage:
1. `from` is not the current stage → 409 (unchanged).
2. Same stage → 400 (unchanged).
3. From a locked stage (`NEW, ASSIGNED, NOT_A_FIT`) to anything ranked above QUALIFIED, or
   to WON/LOST/LATER → **409 "Check and qualify this company first."**
4. To `QUALIFIED` while `leads.status` is not `QUALIFIED` → 409 "Run the check first." (the
   mock-up's `moveProblem`, `IMT-prototype.html:8381`).
5. To `ASSIGNED` with no owner → 409 "Choose a person first."
6. Stages owned by Sales leads (task 1.9) are never set on this route, for **every** role,
   the Manager included (decided by the team lead, Q4):
   - to `WON` or `LOST` → 409 "Record the deal in Sales leads.";
   - to `CALL_BOOKED` → 409 "Book the call in Sales leads.";
   - to `LATER` → 409 "Use Later in Sales leads, with a date.".
   Until task 1.9 merges, these stages cannot be set by hand at all; this is intended (the
   phase merges as a whole). Moving a company **back** from one of these stages is still
   allowed under rule 8.
7. To `PROPOSAL` by hand stays allowed. Sales (role `sales`) may use this route only for a
   company at REPLIED or later, and only to `PROPOSAL`; anything else → 403.
8. Otherwise insert a row with `cause='person'`, the person's id and name, and `reason`;
   audit `lead.stage_changed` "<name>: <from> → <to>" (no reason text in the audit, it may be
   long). Moving back is allowed and is recorded the same way.

**Readers**
- Lead list facet "Stage" (`shared/lead-filters.ts:150-152`, `server/lead-filters.ts:186`):
  values from `stages`; the URL keeps the same parameter name so old links still work, and a
  legacy value in a link (`INTERESTED` etc.) maps to its new stage.
- Team activity (`server/team-activity.ts:170-188`): owned by stage, with the 12 stages.
  **`:264-282` counts only `cause='person'` rows** (system and migration rows have no person).
- Analytics `server/analytics.ts:231`: unchanged (`WON` still exists).
- CSV export and the lead detail carry `stage` and `stage_changes`; keep `pipeline_status` and
  `pipeline_changes` in the JSON for one release as aliases.

### UI
- `src/LeadStatus.tsx`: the header control shows the stage with its label. The select lists only
  the moves rule 3–7 allow for this person (the server still decides). Moving back asks
  "Move <company> back to <stage>?" with an optional reason. History rows show the actor:
  a person's name, "IMT (automatic)" for `system`, "Moved to IMT stages" for `migration`,
  and the reason when there is one. Legacy values use `legacyStatusLabels`.
- `src/LeadFilters.tsx`: "Lead status" becomes "Stage".
- `src/TeamActivity.tsx:137,286,333`: stage columns.
- Mock-up: the stage chip and stepper on the company page (`IMT-prototype.html:3903`,
  `stageIndex` `:3996-4000`). The "Step n of 7" header is task 1.11.

### Access rules
- The stage is bookkeeping: changing it never changes the qualification, score, decision,
  review or lead revision (unchanged invariant, `AGENTS.md:42`).
- Automatic moves are forward only and recorded with `cause='system'`; a person's move back is
  recorded with their name.
- History rows are append-only; the migration only adds rows.
- Replace `AGENTS.md:42` with the stage invariant (outline in task 0.3, item 4) and add:
  "The stage migration runs once (meta key imt_stages_v1), only with IMT_STAGE_MIGRATION=apply
  when leads exist, after a snapshot, in one transaction."

## Tests (write these first)
New file `tests/stages.test.ts`:

**Schema**
1. An old-shape `lead_status_events` (with `created_by_id NOT NULL`) and 3 rows is rebuilt:
   same ids and values, `created_by_id` accepts NULL, `cause` is `person`, the index exists,
   `PRAGMA foreign_key_check` is empty. A second boot does nothing.

**Migration (one fixture, one lead per case; assert exact counts)**
2. Build leads for: pipeline WON; LOST; NOT_INTERESTED; PROPOSAL_SENT; MEETING_BOOKED;
   INTERESTED; outreach INTERESTED; outreach CONVERTED; outreach REPLIED; pipeline CONTACTED;
   outreach CONTACTED; outreach BOUNCED; NOT_A_TARGET; DISQUALIFIED; QUALIFIED not sent;
   QUALIFIED and outreach CONTACTED (→ CONTACTED, R9 before R11); NEEDS_REVIEW assigned;
   UNREVIEWED assigned; UNREVIEWED not assigned; an archived QUALIFIED lead; a NOT_A_TARGET
   lead with pipeline CONTACTED (→ CONTACTED). `planStageMigration` returns exactly the
   expected stage and rule for each.
3. `applyStageMigration` writes one row per changed lead, with `cause='migration'`,
   `created_by_id IS NULL`, the reasons for R3/R6/R7; no row for unchanged leads; every
   earlier history row is byte-identical; `leads` is byte-identical (status, score, revision,
   outreach_status, assigned_to).
4. Failure halfway (inject a throwing insert on the 5th row) → no rows written, meta key not set.
5. Boot with leads and no `IMT_STAGE_MIGRATION` → `createApp` throws the message; nothing written.
6. Boot with `IMT_STAGE_MIGRATION=apply` → a `backups/before-stage-migration-*.db` exists and
   opens; the migration is applied; a second boot does nothing (no second snapshot).
7. Snapshot failure (make `<dataDir>/backups` a file) → boot throws; nothing applied.
8. Fresh install (no leads) → meta key set with zero counts, no snapshot, no env needed.
9. The dry-run script on a copy prints the per-rule counts and leaves the file unchanged
   (same size and `meta` row count; open it read-only).

**Automatic moves**
10. Assign → ASSIGNED (`cause='system'`); import with `assign_to` → ASSIGNED for each new lead.
11. An AI run saves QUALIFIED → stage unchanged (still NEW or ASSIGNED, gate still closed);
    a run saves NOT_A_TARGET → stage unchanged. A qualification job over several leads moves
    no stage.
11a. A BDA's review or by-hand decision setting QUALIFIED → stage QUALIFIED, row with
    `cause='person'` and the BDA's id; team activity counts it for that BDA.
11e. **No AI or job path can qualify.** A source scan: `server/qualification-jobs.ts`,
    `server/quick-decision.ts`, `server/lead-research.ts`, `server/import-screen.ts`,
    `server/discovery.ts`, `server/ai.ts`, `server/jev.ts` and the `qualifyLead` function body
    in `server/app.ts` contain no reference to `markQualified`, and no `moveStage` call with
    `to: 'QUALIFIED'`. A behaviour check: run a qualification job over three leads whose fake
    AI says QUALIFIED; the stage of all three is unchanged, while `leads.status` is
    `QUALIFIED`.
11b. A BDA's by-hand decision of DISQUALIFIED on an ASSIGNED lead → stage NOT_A_FIT, row with
    `cause='person'`, the BDA's id and `reason='Not a fit'`. A review with verdict
    NOT_A_TARGET and notes "Too small, 3 people" → NOT_A_FIT with that reason. The same on a
    CONTACTED lead → stage unchanged. An AI run that saves NOT_A_TARGET → stage unchanged.
11c. `markQualified` on an ASSIGNED lead whose current run said NOT_A_TARGET, after a person
    records QUALIFIED ("Qualify anyway") → allowed, stage QUALIFIED with `cause='person'`; on a
    lead with no run, or a stale run → refused, nothing written; on a CONTACTED lead → nothing
    written (already past Qualified); on NOT_A_FIT → refused.
11d. Migration still maps an existing lead with `leads.status='QUALIFIED'` and nothing sent to
    QUALIFIED (R11), with `cause='migration'`.
12. A send (composer, with the gate open) → CONTACTED; a funnel delivery → CONTACTED.
13. A call logged on a QUALIFIED company → CONTACTED; on a REPLIED company → unchanged.
14. A matched reply → REPLIED; a person recording INTERESTED → REPLIED.
15. Never backward: a CONTACTED company that is re-qualified stays CONTACTED; releasing the
    owner leaves ASSIGNED.
16. Settled: NOT_A_FIT, WON, LOST, LATER do not move on a send, reply, call or assignment.
17. None of the above changes `leads.status`, `score`, `revision`, `reviewed`.

**Manual moves**
18. ASSIGNED → CONTACTED by hand → 409 "Check and qualify this company first."
19. → QUALIFIED with `leads.status` UNREVIEWED → 409; with QUALIFIED → 200.
20. → ASSIGNED with no owner → 409.
21. For each of BDA, Manager and Sales, on a REPLIED company: → WON and → LOST answer 409
    "Record the deal in Sales leads."; → CALL_BOOKED answers 409 "Book the call in Sales
    leads."; → LATER answers 409 "Use Later in Sales leads, with a date."; no row is written.
22. CONTACTED → QUALIFIED (back) → 200, row with `cause='person'` and the reason. A WON
    company moved back to PROPOSAL by a Manager → 200, recorded with their name.
23. Stale `from` → 409 (existing test in `tests/calls-crm.test.ts` keeps passing).
24. Sales: REPLIED → PROPOSAL 200; QUALIFIED → CONTACTED 403; REPLIED → QUALIFIED 403.
    BDA: REPLIED → PROPOSAL 200.
24a. The migration still writes WON and LOST for existing data (R1–R3), with
    `reason='Not interested'` on R3 in `lead_status_events.reason`; rule 6 applies only to the
    route, not to `applyStageMigration`.
25. Team activity counts the person's moves only; migration and system rows are not counted.
26. The lead list filters by stage and the facet counts match `planStageMigration`'s counts
    after apply.
27. Deleting a project still removes its events (`tests/project-delete.test.ts` passes).

## Acceptance
- [ ] Every company has exactly one stage, read from the newest `lead_status_events` row.
- [ ] The dry run prints counts per rule and changes nothing; Sageer has reviewed it on a copy
      of production (name and date in the PR).
- [ ] Production boot applied it once, after a snapshot, in one transaction; the snapshot file
      name is in the PR.
- [ ] Automatic moves are forward only, from the four triggers above, recorded as IMT.
- [ ] Qualified is reached only by a person marking it (review, decision, or 1.6), recorded
      with their name; an AI run alone never opens the gate.
- [ ] Manual moves cannot skip the check; moving back is recorded with the person's name.
- [ ] No old history row, and no `leads` column, was changed by the migration.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- The gate on send, call and reveal: task 1.3.
- Not a fit as a decision with reasons, and the threshold: task 1.6.
- Give to Sales and the hand-off record (including the backfill for R6/R7): task 1.8.
- Later with a date, lost reasons list, deals: task 1.9.
- Stage labels as a workspace setting, and turning "Audit sent" off: task 6.1. Phase 1 ships
  fixed labels in `shared/stages.ts`.
- Mapping call outcomes (for example MEETING_BOOKED) to Call booked: task 1.9.

## Open questions
- **Q1. Outreach values the plan does not map.** `REPLIED` (R8), `CONVERTED` (R7) and
  `BOUNCED / UNSUBSCRIBED / STOPPED` (R9) are not in plan.md §3.6. Proposed above: REPLIED →
  Replied without a hand-off; CONVERTED → Replied with a hand-off (no deal value is known, so
  not Won); bounced, unsubscribed or stopped → Contacted.
- **Q2. "NOT_QUALIFIED" in plan.md §3.6 is not a stored value.** The stored values are
  `NOT_A_TARGET` (the AI) and `DISQUALIFIED` (a person). Proposed: both → Not a fit. But D5
  says a BDA decides "not a fit"; mapping every AI Not a target hides companies nobody looked
  at. Alternative: only `DISQUALIFIED` → Not a fit, and `NOT_A_TARGET` → New/Assigned. Also:
  should a **stale** result (training or record changed since) still count? Proposed: yes for
  both QUALIFIED and Not a fit, because the team has been working from those results.
- **Q3. Does a reply move the company to Replied by itself?** Plan.md §1 saves "Replied" at
  step 6 (Give to Sales), but §3.1 says outreach events move the stage. Proposed: a matched
  reply moves to Replied; Give to Sales (1.8) records the hand-off on a Replied company. If the
  answer is "only Give to Sales", remove the reply trigger and R8.
- **Q4. Who may set which stage by hand? — Decided (team lead, follows task 1.9 Q8).**
  Nobody sets Won, Lost, Call booked or Later on the general stage route; those go through
  Sales leads (task 1.9). Proposal by hand stays allowed. Implemented in manual-move rules 6
  and 7 and tests 21–24a.
- **Q5. Running the migration at boot with an environment flag.** This file stops the boot
  until `IMT_STAGE_MIGRATION=apply` is set, so it cannot run before the dry run is reviewed.
  Jenkins (`Jenkinsfile`) and `docker-compose.prod.yml` need that variable for the one deploy;
  remove it afterwards. Confirm this is acceptable for the deploy process.

# Task 5.2: Approve rules in batches, publish once, requalify older results

**Phase:** 5 · **Depends on:** 5.1 · **Size:** M (2–3 days)
**Implementer:** Claude (changes the publish path's permissions and reads the job runner)
**Plan:** [plan.md](../plan.md) §5 Phase 5, task 5.2

## Why
After reviewing the suggestions, the Manager approves several at once, sees how many companies
will need their result refreshed and what that costs, publishes one version, and starts the
requalification. Afterwards the rubric holds the approved rules, version N+1 is live, and older
results are re-run without any company moving backwards in the pipeline.

## What exists today
- **Rubric save and publish** are two routes: `PUT /api/projects/:projectId/training/rubric`
  (`server/app.ts:1291-1308`) and `POST .../training/publish` (`server/app.ts:1347-1388`). Both
  check the project revision with `assertRevision` (`server/app.ts:237`), run the rubric through
  `rubricSchema` (`server/validation.ts:39-60`, max 20 criteria, 20 exclusions), and publish refuses
  open `questions` (`:1363-1367`) and a project with no website source and document or note
  (`:1349-1362`). **Neither route has a role check**: any project member can edit and publish.
- **"Requalification needed" is derived, not stored**: `staleSql` (`server/lead-filters.ts:105-118`)
  is true when `training_version` is not the active version, `qualified_revision` is not the lead's
  `revision`, **or the project has unpublished changes** (`project.revision !== project.trained_revision`
  adds `OR 1`). So the moment a rule is saved as a draft, every lead already shows "Requalification
  needed", before any publish. The mock-up says publishing marks them
  (`IMT-prototype.html:14400`, "Publishing marks 124 qualified results for requalification"); in
  the code the marking happens at draft time and publishing only decides which version they are
  re-run against.
- **The job runner**: `POST /api/projects/:projectId/qualification-jobs`
  (`server/qualification-jobs.ts:797-801`) with scope `stale` re-runs the out-of-date leads, one at a
  time, stops itself when training changes (`:~466`), and requires published, current training
  (`:252-253`, "Publish the current project training before qualifying leads."). Project-wide scopes
  are `admin` only (`:246`). `GET .../qualification-jobs/current` (`:792`) returns the counts the
  start dialog offers.
- **Token numbers for an estimate**: `qualification_runs.input_tokens` / `output_tokens`
  (`server/ai-usage-schema.ts:7-10`); prices from 4.5 (`ai_price_table` setting) if present.
- **Stage rule** (1.2): nothing moves a stage backward automatically. A requalification result that
  turns a Qualified company into Not a target must not move a company that is Contacted or later.
- Mock-up Training header: "Publish version N" and "Approve a suggestion to draft version N" (`:14399-14421`).

## What changes

### Data
- `rule_suggestions.approved_revision` already exists (5.1). New column on `training_versions`?
  **No**: `training_versions` is not extended. Instead, additive table to remember what a version came from:
  ```sql
  CREATE TABLE IF NOT EXISTS training_version_rules (
    project_id INTEGER NOT NULL REFERENCES projects(id),
    version INTEGER NOT NULL,
    suggestion_id INTEGER NOT NULL REFERENCES rule_suggestions(id),
    kind TEXT NOT NULL, rule_text TEXT NOT NULL,
    PRIMARY KEY (project_id, version, suggestion_id)
  );
  ```
  Filled by the publish route (below) for every `APPROVED` suggestion with `approved_revision` not
  yet attached to a version. It lets the Manager see "Version 4 added 5 rules from suggestions".
  Installer in `server/rule-suggestions-schema.ts` (5.1).

### Server
- **Batch approval** `POST /api/projects/:projectId/training/suggestions/approve`, `adminOnly`.
  Body `{ ids: number[] (1..20), revision: number }`. In one `db.transaction`:
  1. `assertRevision(project.revision, revision)` (409 "This record changed in another session.").
  2. Load the ids with `project_id = ?` and `status='PENDING'`; any id missing, in another project or
     not pending → 404 for the whole batch (nothing changes).
  3. Append each `rule_text` to `criteria` or `exclusions` (skip an exact normalised duplicate and
     report it in `skipped`); if the result would exceed 20 of either list → 409 "The rubric can hold 20
     criteria. Remove 3 before approving these." (nothing changes).
  4. Parse the new rubric with `rubricSchema`; `UPDATE projects SET rubric_json=?, revision=revision+1`
     (same as `server/app.ts:1296-1300` and `changed`, `:232`); mark the suggestions `APPROVED` with
     `decided_by`, `decided_at`, `approved_revision` = the new revision.
  5. Audit `training.suggestions_approved: 5 rules (4 criteria, 1 exclusion)`; the rule text is not
     in the audit detail.
  Answers 200 `{ project, approved: n, skipped: [...] }`. **It does not publish.**
- **Impact** `GET /api/projects/:projectId/training/impact`, `adminOnly`. Returns, for non-archived,
  non-`DISQUALIFIED` leads of the project with a run (`latest_run_id IS NOT NULL`):
  ```sql
  SELECT
    SUM(CASE WHEN l.training_version IS ? AND l.qualified_revision IS l.revision THEN 1 ELSE 0 END) AS will_become_out_of_date,
    SUM(CASE WHEN NOT (l.training_version IS ? AND l.qualified_revision IS l.revision) THEN 1 ELSE 0 END) AS already_out_of_date,
    SUM(CASE WHEN <stageSql> IN ('CONTACTED','REPLIED','AUDIT_SENT','CALL_BOOKED','PROPOSAL','WON','LATER')
             THEN 1 ELSE 0 END) AS past_qualified
  FROM leads l
  WHERE l.project_id = ? AND l.archived_at IS NULL AND l.status <> 'DISQUALIFIED' AND l.latest_run_id IS NOT NULL;
  ```
  (the two `?` are `project.active_version`; the version and revision test deliberately ignores the
  "unpublished changes" flag so the number means "results that were current under version N".)
  Also: `rules_added: { criteria, exclusions }`, `criteria_before` and `criteria_after` (a new criterion
  changes every score because the score is met / all), and `estimate: { runs, input_tokens,
  output_tokens, cost_usd | null }` = `runs` × the average tokens of the last 50 runs with counts
  (`null` cost when no price, as 4.5). 404 unreachable project, 403 non-admin.
- **Publish** (existing route): add `adminOnly` (decision: Open question 1) and, inside its
  transaction after `UPDATE projects SET active_version...` (`server/app.ts:1371-1378`), write
  `training_version_rules` for every `APPROVED` suggestion of the project with
  `approved_revision <= project.revision` and no row yet. Response and checks are unchanged.
  `PUT .../training/rubric` is left open to members for now (a BDA may still edit drafts); only the
  publish step is Manager-only.
- **Requalify**: no new route. The UI calls `POST .../qualification-jobs` with `{ scope: 'stale' }`
  (admin), after publish. If the project has unpublished changes it already answers 409 with the
  existing message; the UI shows it.
- **Stage safety.** After a requalification result is saved (`server/app.ts:~2348-2365`, the
  qualification save), the stage logic from 1.2/1.6 must not move a company whose stage is
  `CONTACTED` or later, and for a company at `QUALIFIED` a new decision of Not a target **does not
  change the stage either**; it sets a visible flag "Result changed after retraining" that the BDA or
  Manager resolves. This task adds that flag as a boolean read from the lead's runs
  (`latest run decision` differs from the decision at the time the stage became QUALIFIED); no new
  column: computed in `serializeLead`. (Open question 2.)

### UI
`src/Training.tsx`:
- Suggested rules: checkboxes and "Approve selected (n)" for the Manager. After approving, the header
  button "Publish version N+1" lights up (mock-up `:14399`).
- The publish dialog is built from `/impact`: "Publishing makes **124** results out of date. **18** of
  these companies are already past Qualified and stay where they are. Adding 5 criteria changes
  every score (it is criteria met out of 12, not out of 7). Requalifying all of them uses about
  **490,000 input and 96,000 output tokens** (about $1.40)." Wording without the price when none is set.
- After publish: "Version 5 is live. Requalify 124 results now?" with the existing start dialog
  (`src/QualificationJob.tsx`, scope stale). Not automatic: the Manager chooses.
- "Version history" lists the rules each version added (`training_version_rules`).

### Access rules
- Manager only for approve, impact, publish and starting the project-wide job. BDA sees the page read-only.
- Invariant for `AGENTS.md`: "Publishing a training version is an administrator action. Approved
  suggestions join the rubric as one revision and are published as one version, and requalifying never
  moves a company backwards in its stage."

## Tests (write these first)
In `tests/rule-approval.test.ts`:
1. Approve 3 pending suggestions: rubric gains the 3 sentences, `projects.revision` rises by exactly 1,
   the 3 rows are `APPROVED` with `approved_revision` equal to the new revision, `active_version` is unchanged.
2. A stale `revision` → 409 and nothing changes; a batch containing an id of another project → 404 and
   **no** suggestion in the batch is approved.
3. A batch that would make 21 criteria → 409 and nothing changes.
4. A duplicate of an existing criterion is listed in `skipped` and added once.
5. Roles: researcher and sales 403 on approve, impact and publish; admin 200; a researcher not on the
   project 404.
6. Impact numbers: seed 10 leads (6 on the active version and revision, 3 on an old version, 1 raw, 1
   archived, 1 disqualified): `will_become_out_of_date=6`, `already_out_of_date=3`, raw and archived and
   disqualified are not counted.
7. Impact with unpublished draft rules gives the same `will_become_out_of_date` as before approving
   (the draft flag is ignored).
8. Estimate: with 4 runs of known tokens the average is exact; with no tokens recorded `estimate` has
   `runs` and null tokens and null cost; with a price entry the cost matches the hand calculation.
9. `criteria_before`/`criteria_after` equal the rubric counts.
10. Publish after approving: a `training_versions` row, `training_version_rules` rows for exactly the
    approved suggestions, none repeated on the next publish.
11. Requalify: after publish, `POST qualification-jobs {scope:'stale'}` as admin covers exactly
    `will_become_out_of_date + already_out_of_date` leads (job `total`); as researcher 403.
12. A Contacted company whose requalification says Not a target keeps its stage and shows the flag; a
    New company is unaffected.
13. Approving never writes to `qualification_runs`, `reviews` or a lead's status (compare table counts).
14. Project deletion removes `training_version_rules` and `rule_suggestions`; `foreign_key_check` is clean.

## Acceptance
- [ ] Five suggestions can be approved in one click and published as one version.
- [ ] The dialog's numbers equal the job's total.
- [ ] A researcher cannot publish; the existing publish tests still pass when run as admin.
- [ ] No company changes stage because of a requalification.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Automatic requalification after publish. Weights on rules. Editing the rubric text of existing rules
  (the Training editor already does that). Changing the draft-time "out of date" behaviour.

## Open questions
1. Make publish administrator-only (this task)? It changes today's behaviour: any member can publish.
   If Sageer wants BDAs to keep that right, drop the `adminOnly` and keep everything else.
2. A requalified company that now fails: flag only (this task), or send it back to a Manager list?
3. Because unpublished edits already mark every result "Requalification needed" (`server/lead-filters.ts:113-117`),
   the list looks alarming while the Manager is still choosing rules. Hide that flag for drafts?
   Not changed here.

# Phase 5: rules that learn (weeks 10 to 13)

**Plan:** [plan.md](../plan.md) §5 Phase 5 · **Branch:** `feat/imt-v2-phase-5` · **Gate:** none is written
in the plan for this phase. Proposed: the Manager approves a first batch of suggestions from real
outcomes, publishes one version, and the requalification of older results finishes without error.

**Goal.** The system proposes qualification rules from what actually happened (companies that
replied, won, were lost or were judged "not a fit"), each with the count of companies behind it. The
Manager approves several at once, publishes one training version, and requalifies older results.
Revenue added and lost shows in the weekly scorecard.

## Tasks, in build order

| Order | Task | What | Size | Implementer |
|---|---|---|---|---|
| 1 | [5.1](task-01-suggested-rules.md) | Suggested rules from outcomes, with evidence counts | L | Claude for the counting rules; agy for the UI |
| 2 | [5.2](task-02-batch-approval-requalify.md) | Approve in batches, see the impact, publish once, requalify older results | M | Claude (touches the training publish path and the jobs) |
| 3 | [5.3](task-03-revenue-scorecard.md) | Revenue added and lost in the scorecard, from deals | M | agy, Claude reviews the money maths |

5.3 does not depend on 5.1 or 5.2 and can run first or in parallel; it only needs Phase 1 deals and
the Phase 3 scorecard.

## What the code does today (read before building)

- Rules live in the **project**: `projects.rubric_json` (`server/database.ts:76-82`) holds `criteria`,
  `exclusions`, `questions` and `categories`; `PUT /api/projects/:projectId/training/rubric`
  (`server/app.ts:1291`) saves it and bumps `projects.revision`; `POST .../training/publish`
  (`server/app.ts:1347`) writes `training_versions` and sets `active_version` and `trained_revision`.
  So suggestions are **per project**, not per workspace. The mock-up's Training page
  (`renderTraining`, `IMT-prototype.html:14334`) shows one list; the real page is per project.
- **There are no rule weights.** The fit score is criteria met divided by all criteria
  (`AGENTS.md` line 72). The mock-up gives each approved rule `weight: 15` (`:4211`, `:14489`); that
  has no meaning in the code and this phase does not add weights.
- **Publishing already marks older results.** A lead is "Requalification needed" when its
  `training_version` is not the active one, its `qualified_revision` is not its `revision`, or the
  project has unpublished changes (`staleSql`, `server/lead-filters.ts:105-118`;
  `qualificationStateSql`, `:121-143`). So publishing needs no new "mark" step; what is missing is the
  **count before publishing** and a clear path to **requalify**, which already exists as
  `POST /api/projects/:projectId/qualification-jobs` with scope `stale`
  (`server/qualification-jobs.ts:790-805`, project-wide scopes are administrator-only, `:246`).
- **A rubric allows at most 20 criteria and 20 exclusions** (`server/validation.ts:42-43`), and
  publishing refuses while `questions` is non-empty (`server/app.ts:~1362`). A batch must respect both.
- **Rubric and publish are open to every project member today** (`server/app.ts:1291`, `:1347` have
  no role check), and so are the feedback routes. With a BDA and a Sales role that is too wide for
  "the Manager approves". See the contradictions list in the reply to the plan author; 5.2 makes the
  new batch route administrator-only and flags the old routes.
- **Existing learning input is feedback**: `lead_feedback` (`server/database.ts:129-135`), folded
  into the next snapshot (`trainingSnapshot`, `server/app.ts:216-231`). Suggestions complement it.

## Assumptions from earlier phases

| Needed | Built by | Name used here |
|---|---|---|
| Stage keys; the current stage as SQL; the stage history | 1.2 | `shared/stages.ts` (`WON`, `LOST`, `NOT_A_FIT`, `REPLIED`, ...), `stageSql` (replaces `pipelineStatusSql`, `server/crm.ts:23`), `lead_status_events.to_status` holding stage keys |
| Deals | 1.9 | table `deals` as written in [phase-1/task-09](../phase-1/task-09-sales-leads.md): `outcome` WON or LOST, `setup_fee`, `monthly_value` (whole currency units, nullable), `currency`, `lost_reason`, one row per company (`UNIQUE(project_id, lead_id)`) |
| Roles | 1.1 | `adminOnly` (Manager); `requireRole(...)` |
| Weekly scorecard | 3.6 | `server/scorecard.ts`, `GET /api/projects/:projectId/scorecard` |
| Workspace time zone | 1.9 / 4.3 | `sales_working_hours.time_zone` (1.9) is the only zone setting that exists; 4.3 adds `workspace_time_zone` and 5.3 reads that, falling back to the 1.9 value |

## Honest limit on data volume

At about two interested companies in a hundred (`gap plan §0b`) the number of **wins** stays small
for months. 5.1 therefore runs two comparisons: Won against Lost, and Replied-or-later against
Not a fit. It shows "Not enough outcomes yet" with the counts until each side has enough, and never
invents a suggestion from a handful of companies.

## AGENTS.md lines this phase adds

- A suggested rule is a proposal. It changes no rubric, score, decision or result until a Manager
  approves it and publishes a version (extends line 38).
- Suggestions are computed on the server from stored outcomes and company details; they hold company
  ids and counts, never contact data, and are never sent to an AI provider.
- Requalifying after a publish never moves a company backwards in its stage.

## Gate checklist

- [ ] On a copy of production data, `refresh` returns either suggestions with counts or
      "Not enough outcomes yet" with the counts.
- [ ] A batch of 5 approved rules publishes as one version and the impact numbers match the number of
      leads the requalification job covers.
- [ ] The scorecard revenue equals the sum of the monthly values of the deals won that month.
- [ ] `npm test` and `npm run build` pass.

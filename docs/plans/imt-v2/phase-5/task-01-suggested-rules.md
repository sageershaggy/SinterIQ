# Task 5.1: Suggested rules from outcomes, with evidence counts

**Phase:** 5 · **Depends on:** 1.2 (stages), 1.9 (deals) · **Size:** L (4–5 days)
**Implementer:** Claude for `server/rule-suggestions.ts` (the counting rules decide what the team is told to believe); agy for the Training UI
**Plan:** [plan.md](../plan.md) §5 Phase 5, task 5.1; gap plan §5 Phase 5

## Why
The Manager should not have to guess which kinds of company win. The system compares the
companies that replied or were won with those that were lost or judged "not a fit", and proposes a
rule only when enough companies back it, showing the counts ("7 of 8 won companies; 1 of 12 lost").
Nothing changes until a Manager approves (5.2).

## What exists today
- Rules are `rubric.criteria` and `rubric.exclusions` strings in `projects.rubric_json`
  (`server/database.ts:76-82`, `shared/types.ts:47-57`); the fit score is criteria met / all criteria
  (`AGENTS.md:72`). Max 20 of each (`server/validation.ts:42-43`).
- Feedback on single leads exists (`lead_feedback`, `server/database.ts:129-135`; route
  `server/app.ts:2514-2555`). It corrects one result; it does not look across companies.
- Per-lead facts a comparison can use, all stored: `leads.country`, `industry`, `employee_count` (free
  text), `service_fit` (JSON of GOOD/POSSIBLE categories, `server/service-fit-schema.ts:16-17`), and,
  only when site health is enabled, `site_health` evidence lines in `qualification_runs.evidence_json`
  (`server/site-health.ts:69-89`).
- Outcomes after Phase 1: the current stage by `stageSql` (1.2) and `deals.outcome` (1.9). Stage
  history is in `lead_status_events` (`server/crm-schema.ts:22-30`).
- The mock-up's "Suggested rules" panel (`renderTraining`, `IMT-prototype.html:14334`; panel at
  "Suggested rules", `:14468`) shows a rule sentence, an evidence line, Approve and Dismiss.
- Training page for the project is `src/Training.tsx`.

## What changes

### Data
```sql
CREATE TABLE IF NOT EXISTS rule_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL,                  -- CRITERION | EXCLUSION (validated by the API)
  basis TEXT NOT NULL,                 -- WON_VS_LOST | REPLIED_VS_NOT_A_FIT
  feature_key TEXT NOT NULL,           -- 'country:united arab emirates', 'industry:dental clinic',
                                       -- 'band:11-50', 'service:website development', 'health:<text without digits>'
  rule_text TEXT NOT NULL,             -- the sentence that would be added; max 800 chars
  with_positive INTEGER NOT NULL, total_positive INTEGER NOT NULL,
  with_negative INTEGER NOT NULL, total_negative INTEGER NOT NULL,
  lead_ids_json TEXT NOT NULL,         -- {"positive":[ids up to 20],"negative":[ids up to 20]}, ids only
  status TEXT NOT NULL DEFAULT 'PENDING',   -- PENDING | APPROVED | DISMISSED | STALE
  project_revision INTEGER NOT NULL,   -- projects.revision when computed
  computed_at TEXT NOT NULL,
  decided_by TEXT, decided_at TEXT,
  approved_revision INTEGER,           -- set by 5.2
  dismissed_total INTEGER              -- total_positive + total_negative when dismissed
);
CREATE UNIQUE INDEX IF NOT EXISTS rule_suggestions_one_pending
  ON rule_suggestions(project_id, basis, kind, feature_key) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS rule_suggestions_project ON rule_suggestions(project_id, status);
```
New `server/rule-suggestions-schema.ts`, installed after `installServiceFitSchema`
(`server/database.ts:182`). Enum columns are validated by the API, not CHECK (the 1.9 convention).
`project_id` is present, so project deletion (`server/project-delete.ts`) removes the rows with no
change; the table holds company ids and counts only, no names and no contact data.

### Server
New `server/rule-suggestions.ts` and `shared/rule-suggestions.ts` (constants, pure scoring, types).

**1. Groups, per basis.** Selection SQL (stage expression from 1.2; archived companies are included
because their outcome is known):
```sql
-- WON_VS_LOST
SELECT l.id, l.country, l.industry, l.employee_count, l.service_fit,
       CASE WHEN <stageSql> = 'WON' THEN 'P' ELSE 'N' END AS grp
FROM leads l WHERE l.project_id = ? AND <stageSql> IN ('WON','LOST');

-- REPLIED_VS_NOT_A_FIT
SELECT l.id, l.country, l.industry, l.employee_count, l.service_fit,
       CASE WHEN <stageSql> = 'NOT_A_FIT' THEN 'N' ELSE 'P' END AS grp
FROM leads l WHERE l.project_id = ?
  AND (<stageSql> = 'NOT_A_FIT'
       OR EXISTS (SELECT 1 FROM lead_status_events s
                  WHERE s.project_id = l.project_id AND s.lead_id = l.id AND s.to_status = 'REPLIED'));
```
(a company that ever reached Replied stays positive even if it later became Lost or Won.)

**2. Features per company** (pure function `featuresOf(row, healthLines)`): `country` (trimmed,
lower case), `industry` (trimmed, lower case, 3 to 60 characters), `band` (first integer in
`employee_count` with commas removed: 1–10, 11–50, 51–200, 201–1000, 1000+; none if no number),
`service` (each category in `service_fit`, lower case), `health` (each site-health line with digits
removed; read only for leads that have such evidence). A company's features are a set.

**3. Thresholds** (constants in `shared/rule-suggestions.ts`, not settings yet):
`MIN_PER_SIDE = 5` (each of the two groups needs 5 companies, else the basis is "not ready"),
`MIN_WITH = 4` (companies in both groups that have the feature), `CRITERION_SHARE = 0.7` (of the
companies with the feature, at least 70% positive) and `LIFT = 2` (positive rate at least twice the
negative rate), `EXCLUSION_SHARE = 0.85` with at least 6 negatives that have it and a positive rate
of at most 0.1. At most 10 suggestions per basis, ordered by companies-with-feature, then lift.
Rule sentences are fixed templates: `The company is based in {Country}.`, `The company works in the
{industry} industry.`, `The company has {band} employees.`, `The company is a good fit for
{category}.`, `The company's website shows: {line}.` Exclusions use the same sentences (the rubric
already phrases an exclusion as the thing that rules a company out). **No AI call; no company or
contact detail leaves the server.** AI phrasing is out of scope.

**4. Refresh behaviour** (`refreshSuggestions(db, project)` in one transaction):
- Skip a candidate whose normalised text already equals a rubric criterion or exclusion, or whose
  `feature_key` was approved before.
- Update counts of an existing `PENDING` row; insert new ones; mark `PENDING` rows that no longer
  pass `STALE`.
- A `DISMISSED` row comes back as a new `PENDING` only if `total_positive + total_negative` grew by
  at least 50% since `dismissed_total`.
- Set `project_revision = project.revision`.

**5. Routes** (`getProject` first; Sales has no Training, 403; an unreachable project is 404):

| Method and path | Who | Answers |
|---|---|---|
| `GET /api/projects/:projectId/training/suggestions` | Manager, BDA (project members) | 200 `{ bases: [{ basis, positive, negative, ready, need_per_side }], items: [{ id, kind, basis, rule_text, with_positive, total_positive, with_negative, total_negative, companies: { positive:[{id,name}], negative:[{id,name}] }, status }] }`; names are read with `project_id` at request time; 404, 403 |
| `POST /api/projects/:projectId/training/suggestions/refresh` | `adminOnly`; limit 10 per 15 minutes per account | 200 same body; 404 |
| `PUT /api/projects/:projectId/training/suggestions/:id` | `adminOnly` | body `{ rule_text }` (1 to 800 chars, no line breaks); 200; 404 other project's id; 409 when not `PENDING` |
| `POST /api/projects/:projectId/training/suggestions/:id/dismiss` | `adminOnly` | 200; 404; 409 when not `PENDING`; audited `training.suggestion_dismissed` |

  Approving is task 5.2. Every query repeats `project_id`; a suggestion id is never read alone.
- Audit events: `training.suggestions_refreshed` (counts only), `training.suggestion_dismissed`.

### UI
`src/Training.tsx`: a "Suggested rules" panel as in the mock-up. Each card: the rule sentence, then
"Won 7 of 8 · Lost 1 of 12" (wording follows the basis: "Replied 9 of 14 · Not a fit 1 of 20"), a
"Show companies" list, Edit, Approve (5.2) and Dismiss. When a basis is not ready: "Not enough
outcomes yet: 3 won and 12 lost. Each side needs 5." A line under the panel for the second basis:
"Learned from your own checks. Confirm before approving" (the not-a-fit side comes from rules the
team already applied). A "Refresh suggestions" button for the Manager only. BDA sees the cards
without buttons.

### Access rules
- Manager refreshes, edits and dismisses; BDA reads; Sales has no access (403).
- Invariant: see the phase README (suggestions are proposals, ids and counts only, never sent to an AI).

## Tests (write these first)
In `tests/rule-suggestions.test.ts` (direct inserts into a disposable database; `generate` throws):
1. 8 WON and 12 LOST leads, 7 of 8 WON with industry `dental clinic`, 1 of 12 LOST: one PENDING
   `CRITERION` `industry:dental clinic` with counts 7/8 and 1/12 and sentence "The company works in the
   dental clinic industry."
2. A feature on 3 companies in all (below `MIN_WITH`) yields nothing.
3. 4 WON and 20 LOST: `bases[0].ready=false`, `items=[]`, counts shown.
4. An exclusion: a feature with 6 of 12 negatives and 0 of 8 positives yields an `EXCLUSION`; with 1 of
   8 positives (0.125) it does not.
5. Band parsing: `"50-100"` → 11–50 uses the first number 50; `"1,200+"` → 1000+; `"n/a"` → none.
6. `REPLIED_VS_NOT_A_FIT`: a company that reached Replied and later LOST is still positive; a
   `NOT_A_FIT` company is negative; a company only `CONTACTED` is in neither group.
7. A rule already in the rubric (same text, different case and spacing) is not suggested; an approved
   `feature_key` is not suggested again.
8. Refresh twice with the same data adds no rows (partial unique index); with changed data it updates
   counts; a pending row that no longer passes becomes STALE.
9. Dismissed with 20 companies; refresh at 25 keeps it dismissed; at 30 reopens it as PENDING.
10. Access: researcher 403 on refresh, PUT and dismiss, 200 on GET; sales 403 on everything; a researcher
    not on the project 404 on all; a suggestion id of project 2 used under project 1 is 404.
11. `GET` names come only from this project's leads; an id of a deleted lead is omitted.
12. Project deletion removes the rows and `foreign_key_check` is clean.
13. No AI: the test's `generate` is never called; the module has no import of `server/ai`.
14. `PUT` with a 900-character or multi-line text is 400.

## Acceptance
- [ ] With too few outcomes the panel says so with the counts and proposes nothing.
- [ ] Every suggestion shows both counts and the list of companies behind it.
- [ ] No suggestion edits the rubric or any result.
- [ ] `npm test` and `npm run build` pass.

## Out of scope
- Approving, publishing, requalifying: 5.2. Combined features ("clinics with no online booking"): later,
  once single features prove useful. AI phrasing of rules. Lost-reason mining.

## Open questions
1. Is a company that reached Replied a good enough "positive" while wins are rare (the default here),
   or should the Manager wait for wins only?
2. The thresholds (5 per side, 70% share, lift 2): fixed in code for now. Make them settings?
3. Combined rules like the mock-up's "clinics with no online booking" need a pairing pass and more data;
   leave for after the first batch?

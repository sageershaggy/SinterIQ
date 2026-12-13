# Task 3.5: Scheduled DNA refresh and "What changed", with AI cost caps

> Owner decision, 13 Dec 2026. Scheduled refresh starts disabled. The initial limits are 25 refreshes per day and 2,000,000 tokens per month, from 22:00 to 06:00 Dubai time. For a material change, suggest requalification to the owner. Only an explicit click by an authorised person may start a new check. Never queue or run automatic requalification. This supersedes the earlier automatic requalification design and tests below.

**Phase:** 3 · **Depends on:** 3.4 (the Profile tab shows the result) · **Size:** L (4–5 days)
**Implementer:** Claude (it spends AI money on a timer, so the caps are the task)
**Plan:** [plan.md](../plan.md) §5 Phase 3 row 3.5; gap plan §2 ("weekly for scores of 80+, monthly
for 50–79") and §7 ("Data volume … check the AI and search caps"); decision P3-7

## Why
A company's DNA goes stale. The best companies (score 80 or more) are re-read every week, the
middling ones (50 to 79) every month, and the team is told what changed ("Added a Tuesday evening
session without online booking") so a call or an email can start from it. It must never run up a
bill the Manager did not choose.

## What exists today
- No scheduler for companies. The only timers are the funnel and mailbox tick in `server.ts:53-74`
  (every 60 seconds, runs `mailbox.syncAll()` then `funnels.tick()`), `qualificationJobs.resume()`
  and `signalPulls.resume()` (`server/app.ts:3149-3150`; the pull timer is `setInterval(…, 60_000)`
  at `server/signal-pulls.ts:688`, unref'd, with tests stepping `runDuePulls`).
- One evaluation path: `qualifyLead(project, leadId, actor)` (`server/app.ts:2116-2409`). It is
  also what jobs call (`:2415-2424`). It researches blank fields first (at most once per lead
  revision, `AGENTS.md`), reads up to seven site pages (`server/crawl.ts:149`, `readSite`), makes
  up to six model calls, and stores `input_tokens` and `output_tokens` on the run
  (`:2347-2364`, columns from `server/ai-usage-schema.ts`). It refuses with 409 when the training is
  not published (`:2118`).
- Concurrency: the shared pool `single` allows three at once and answers 429 when full
  (`server/app.ts:962-967`, `pool` at `:894`). A refresh must not take the slots a person needs.
- Spend caps that exist: monthly caps for **search providers only**, Tavily, Places and OpenRouter
  web search (`server/api-usage.ts:19-23`, `canSpendWithinCap` `:130`, `assertWithinMonthlyCap`
  `:115`). `api_usage_events.action` is CHECKed to `discovery, lead_research, signals, test`
  (`:56`). **There is no AI-token cap anywhere.** The project usage route
  (`GET /api/projects/:projectId/usage`, `server/app.ts:1032`) only sums `qualification_runs`.
- Page text: `WebsitePage` (`server/network.ts:208`) has `url` and `content`. Every public fetch
  goes through `server/network.ts` (`AGENTS.md`).
- Personal data: contacts may be kept only with a cited quote; research drops text matching
  `personalDetail` (`server/enrich.ts:649`).
- Field history rows with origin and time: `lead_field_history` (`server/field-history-schema.ts`).
- Notifications: `notifyLead` (`server/workspace.ts:86`) and `notifyProject`
  (`server/notifications.ts:22`).
- Mock-up: the "What changed" card with the footnote and "Refreshes weekly while the score is 80
  or more. Next on 16 Dec" and the button "Refresh now" (`IMT-prototype.html:11265-11287`,
  `:11350-11357`); the Today panel "What changed" (`:10235-10264`) lists company, text, source
  and date; sample data `whatChanged` (`:5416-5422`).

## What changes

### Data
New file `server/dna-schema.ts`, installed from `server/database.ts` (after line 195). Additive,
idempotent, every table carries `project_id`.

```sql
-- Hashes of the sentences on each page the last time it was read. No page text is kept
-- (a page can name people; AGENTS.md allows a contact only with its cited quote).
CREATE TABLE IF NOT EXISTS company_page_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  category TEXT NOT NULL,                  -- home, about, services, … (shared/research.ts crawlCategories)
  sentence_hashes TEXT NOT NULL,           -- JSON array of 16-hex strings, at most 400
  content_hash TEXT NOT NULL,              -- SHA-256 of the normalised page text
  fetched_at TEXT NOT NULL,
  UNIQUE(project_id, lead_id, url)
);

CREATE TABLE IF NOT EXISTS dna_refresh_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  trigger TEXT NOT NULL CHECK(trigger IN ('SCHEDULE','MANUAL')),
  band TEXT NOT NULL CHECK(band IN ('WEEKLY','MONTHLY')),
  status TEXT NOT NULL CHECK(status IN ('RUNNING','BASELINE','NO_CHANGE','CHANGED','SKIPPED','FAILED')),
  skip_reason TEXT NOT NULL DEFAULT '',    -- fixed words, never a provider's own text
  pages_read INTEGER NOT NULL DEFAULT 0,
  pages_changed INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0, -- the change-note call only
  output_tokens INTEGER NOT NULL DEFAULT 0,
  material INTEGER NOT NULL DEFAULT 0,     -- 1 when a note says the picture changed materially
  requalify_pending INTEGER NOT NULL DEFAULT 0,
  requalified_run_id INTEGER,              -- qualification_runs.id when a requalification ran
  score_before INTEGER, score_after INTEGER,
  started_at TEXT NOT NULL, finished_at TEXT,
  created_by TEXT NOT NULL                 -- 'DNA refresh' or the person who pressed the button
);
CREATE UNIQUE INDEX IF NOT EXISTS dna_refresh_one_running
  ON dna_refresh_runs(project_id, lead_id) WHERE status='RUNNING';
CREATE INDEX IF NOT EXISTS dna_refresh_lead
  ON dna_refresh_runs(project_id, lead_id, id DESC);
CREATE INDEX IF NOT EXISTS dna_refresh_started ON dna_refresh_runs(started_at);

CREATE TABLE IF NOT EXISTS company_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  refresh_id INTEGER REFERENCES dna_refresh_runs(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK(kind IN ('PAGE','REDESIGN','SCORE')),
  text TEXT NOT NULL,                      -- one plain sentence, at most 160 characters
  quote TEXT NOT NULL DEFAULT '',          -- the sentence now on the page, at most 400
  source_url TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  detected_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS company_changes_lead
  ON company_changes(project_id, lead_id, id DESC);
CREATE INDEX IF NOT EXISTS company_changes_recent
  ON company_changes(project_id, detected_at DESC);
```

Settings keys (`settings` table, defaults used when a key is missing). Read and written through
`getDnaSettings` / `setDnaSettings` in `server/dna-refresh.ts`, validated by Zod `.strict()`:

| Key | Default | Range | Meaning |
|---|---|---|---|
| `dna_refresh_enabled` | `1` | 0/1 | Master switch. Off means no scheduled run. |
| `dna_weekly_min_score` | 80 | 1–100 | At or above: refresh every `dna_weekly_days` |
| `dna_monthly_min_score` | 50 | 1–100, ≤ weekly | At or above (and below weekly): every `dna_monthly_days` |
| `dna_weekly_days` / `dna_monthly_days` | 7 / 30 | 1–60 / 7–120 | |
| `dna_daily_max` | 25 | 0–500 | Refreshes started per UTC day, workspace-wide |
| `dna_monthly_token_cap` | 2000000 | 0–50,000,000 | Tokens (input + output) per UTC month; 0 = stop all |
| `dna_note_input_chars` | 8000 | 2000–20000 | The most text sent to the model in one change-note call |
| `dna_requalify_min_days` | 7 | 1–60 | At most one scheduled requalification per company in this many days |
| `dna_window_start` / `dna_window_end` | 22 / 6 | 0–23 | Off-peak hours in Dubai time (Asia/Dubai); equal = always |
| `dna_batch` | 3 | 1–10 | Companies handled per tick |

Baseline: when a company is qualified (the save in `qualifyLead`, inside the transaction at
`server/app.ts:2317`) the pages that evaluation read are stored as snapshots by
`saveSnapshot(db, projectId, leadId, pages)`. This costs no AI and makes "what changed" mean
"changed since the team judged it". A company without snapshots gets a `BASELINE` run the first
time it is due: it stores the snapshots and writes **no** change notes.

### Server
New file `server/dna-refresh.ts`:
`createDnaRefresh({ db, getProject, qualifyLead, generate, getAiConfig, fetchPage, now? })`
returns `{ install, resume, runDue(nowMs), refreshOne(project, leadId, actor, trigger) }`. It is
created in `server/app.ts` after `qualifyLead` (line 2409), and `resume()` is called next to
`signalPulls.resume()` (line 3150), only when `options.runJobs !== false`. The timer is
`setInterval(tick, 5 * 60_000)` with `.unref()`, cleared when `db.open` is false (the pattern at
`server/signal-pulls.ts:685-690`); tests call `runDue(nowMs)` and never start the timer.

**Who is due** (one query per tick, `LIMIT :dna_batch`, highest score first, then the one waited
longest):

```sql
SELECT l.id, l.project_id, l.score,
  CASE WHEN l.score >= :weekly_min THEN 'WEEKLY' ELSE 'MONTHLY' END AS band,
  (SELECT MAX(r.finished_at) FROM dna_refresh_runs r
     WHERE r.project_id=l.project_id AND r.lead_id=l.id
       AND r.status IN ('BASELINE','NO_CHANGE','CHANGED')) AS last_refresh
FROM leads l
JOIN projects p ON p.id = l.project_id
WHERE l.archived_at IS NULL
  AND l.website <> ''
  AND l.score >= :monthly_min
  AND l.latest_run_id IS NOT NULL
  AND l.training_version = p.active_version
  AND l.qualified_revision = l.revision            -- a current qualification
  AND p.revision = p.trained_revision              -- the training is published
  AND (<stage of l>) NOT IN (:not_a_fit, :lost, :won)   -- stage codes from task 1.2
  AND NOT EXISTS (SELECT 1 FROM dna_refresh_runs r
      WHERE r.project_id=l.project_id AND r.lead_id=l.id AND r.status='RUNNING')
  AND ( last_refresh IS NULL
     OR (l.score >= :weekly_min AND last_refresh <= :weekly_cutoff)
     OR (l.score <  :weekly_min AND last_refresh <= :monthly_cutoff) )
ORDER BY l.score DESC, COALESCE(last_refresh,'') ASC, l.id ASC
LIMIT :batch;
```
`:weekly_cutoff` is `now - dna_weekly_days` as an ISO string, and `:monthly_cutoff` likewise.
Companies with `requalify_pending` (below) are handled first by a second small query.

**Caps, checked before every company, in this order.** The first that fails stops the tick (no
row per company; one audit line and one project notification per cause per day):
1. `dna_refresh_enabled = 1`.
2. Inside the Dubai window (skipped for a manual refresh).
3. An AI provider is configured (`getAiConfig(...).api_key`), else stop with no spend.
4. Daily count: `SELECT COUNT(*) FROM dna_refresh_runs WHERE started_at >= :utc_day_start AND status <> 'SKIPPED'` is below `dna_daily_max`.
5. Monthly tokens:
   ```sql
   SELECT
     (SELECT COALESCE(SUM(input_tokens+output_tokens),0) FROM dna_refresh_runs
        WHERE started_at >= :month_start)
   + (SELECT COALESCE(SUM(COALESCE(input_tokens,0)+COALESCE(output_tokens,0)),0)
        FROM qualification_runs WHERE created_by='DNA refresh' AND created_at >= :month_start)
   AS spent;
   ```
   must be below `dna_monthly_token_cap`. Qualification runs are counted by their actor name
   `DNA refresh`, which is why the scheduled requalification passes that exact actor.
6. Pool room: the refresh runs one company at a time and never takes the last free analysis slot:
   before a requalification it asks the pool for its count of busy keys; with two or more busy it
   defers (`requalify_pending = 1`) instead of calling `single`. (Add a read-only `busy()` count to
   `pool` in `server/app.ts:894`.)
Reaching 4 or 5 writes `audit(db, null, 'DNA refresh', 'dna.refresh_paused', 'daily limit' |
'monthly token cap')` and `notifyProject(db, projectId, 'dna_refresh_paused', …)` once per cause
per day, never twice. Raising a cap resumes on the next tick.

**One refresh** (`refreshOne`), for a company the caller has already scoped to its project:
1. Insert a `RUNNING` row (the partial unique index makes two refreshes of one company impossible).
2. Read the site: `readSite(lead.website, fetchPage, { limit: crawlLimit })` (`server/crawl.ts:149`),
   through `server/network.ts` only. **No web search, no domain discovery, no Tavily or Places
   call, ever.** The refresh reads the website already on the record; with none, it is not due.
   If the home page fails, finish `FAILED` with `skip_reason` "The website could not be read" and
   change nothing.
3. For each page: normalise text (lower-case, collapse spaces), split into sentences, keep those of
   25–400 characters, drop boilerplate (copyright, cookie, privacy, "all rights reserved",
   "subscribe", "©"), hash each (`sha256(sentence).slice(0,16)`), keep at most 400 per page.
4. Compare with `company_page_snapshots`: a page whose `content_hash` is equal is unchanged and
   costs nothing. **If no page changed: write the new `fetched_at`, finish `NO_CHANGE`. No AI.**
5. If more than 60% of the sentences of the home page are new, the site was rebuilt: write one
   `REDESIGN` note "The website was rebuilt, so this company's pages read differently now." and
   skip the model call (cheap, and avoids a flood of notes).
6. Otherwise take the **new sentences** (hash not in the old set), drop any that match
   `personalDetail` (`server/enrich.ts:649`), rank pages News, Careers, Services/Products,
   Case studies, About, Home, take up to 12 sentences totalling at most `dna_note_input_chars`.
7. **One** model call (`generate(config, system, { company, candidates }, { temperature: 0, onUsage })`)
   asks which candidates show something a seller should know (a launch, a hire, a new service, a
   new location, a problem) and for one plain sentence of at most 160 characters each, plus a
   `material` flag. The system prompt forbids inventing, forbids personal details and forbids
   any candidate id not supplied. The prompt contains no contact name, email or phone.
8. **Check every note** (the same rule as research, `AGENTS.md` "quote is really on the page"):
   the `id` must be one supplied; the stored `quote` is **our own candidate sentence**, never
   model text, so it is on the fetched page and was absent before by construction; the model's
   sentence is kept only if at least 60% of its significant words occur in the quote and it
   matches no `personalDetail`, otherwise the note's text is the quote shortened to 160
   characters. At most three notes are kept. An invalid answer from the model keeps the
   deterministic fallback (quotes as notes) and still finishes `CHANGED`.
9. In one transaction: update the snapshots, insert the `company_changes` rows, set the run's
   tokens (`onUsage`), `pages_changed`, `material`, status `CHANGED`, `finished_at`, and write
   `notifyLead(db, projectId, leadId, 'change', '<company>: <first note text>')`.
10. **Requalify only when needed:** if a note is `material`, the band is eligible, the company has
    not been requalified by a refresh within `dna_requalify_min_days`, and the caps above still
    pass, call `qualifyLead(project, leadId, 'DNA refresh')` through the pool (a 429 or 409 means
    "defer": set `requalify_pending = 1`, finish normally). On success store
    `requalified_run_id`, `score_before`, `score_after`; if the score moved by 5 or more, or the
    decision changed, insert a `SCORE` note "Score moved from 82 to 71." A requalification that
    fails changes nothing (a failed qualification "saves nothing over the previous result",
    `AGENTS.md`).
11. Every exit path (an exception included) finishes the `RUNNING` row, so a crash never blocks the
    company; on boot, any `RUNNING` row older than 30 minutes is set `FAILED`.
12. Never log page text, a prompt or a provider's error. `skip_reason` and audit text use fixed
    words.

Routes:

| Method and path | Who | Answers |
|---|---|---|
| `POST /api/projects/:projectId/leads/:leadId/dna/refresh` | Manager or BDA; **not Sales** (Sales cannot run checks) | 202 `{ run_id }` (the work runs in the background); 403; 404; 409 "Configure an AI provider in Settings first." / "A refresh is already running for this company." / "Refreshed less than 6 hours ago." / the caps' words; 429 expensive-limit |
| `GET /api/projects/:projectId/leads/:leadId/dna/changes` | any member | 200 newest-first notes `{ id, text, quote, source_url, category, detected_at, kind }` and `{ last_refreshed_at, next_due_at, band }`; 404 |
| `GET /api/projects/:projectId/changes?days=7&mine=1` | any member | 200 notes across the project's companies in the last `days` (1–30), with the company id and name; `mine=1` keeps companies the caller owns (assigned, or Sales owner per 1.8); a non-owner BDA sees only their own, the Manager sees all; 404 non-member |
| `GET /api/settings/dna-refresh` | Manager | 200 settings, this month's tokens used, today's refreshes, paused state |
| `PUT /api/settings/dna-refresh` | Manager | 200; 400 out of range or unknown key; 403 |

The manual button follows the caps 1, 3, 4 and 5 (not the window) and has a six-hour per-company
cooldown (`SELECT … FROM dna_refresh_runs WHERE … started_at > now-6h`).

`GET …/dna` (task 3.4) now fills "What changed" from `company_changes`.

### UI
Files: `src/CompanyProfile.tsx` (the card and the footnote), `src/Today*.tsx` (task 1.10's Today:
add the panel), `src/Settings.tsx` (a "Company refresh" panel). Mock-up lines above.
- Profile, card "What changed": the newest four notes, each with "source · date" and the quote on
  hover or focus. Footnote: "Refreshes weekly while the score is 80 or more. Next on 16 Dec" (or
  "monthly … 50 to 79", or "Not refreshed: score below 50"). Button "Refresh now" (BDA and
  Manager), disabled with the reason when a cap or the cooldown applies. Toast: "Refresh started.
  We will tell you if something changed."
- Today, panel "What changed": the last seven days, one row per note: company, sentence, source,
  date, link to the Profile tab. A BDA sees their companies; the Manager sees all.
- Settings (Manager): "Company refresh": the switch, the two score thresholds, the two intervals,
  the daily and token limits with "used this month", the off-peak hours. Wording: "Spend limit
  for refreshes (tokens a month)". When paused: a banner "Refresh is paused: monthly limit
  reached. Raise it or wait for the 1st."

### Access rules
- Sales cannot start a refresh; every member can read notes of companies they reach.
- A scheduled run acts as the system (`DNA refresh`); it never changes a person's data, a status,
  an owner or a review. The only company data it writes is the new run from the existing
  qualification path.
- Invariant to add to `AGENTS.md`: "Scheduled refresh (server/dna-refresh.ts) re-reads only the
  website already on a company that has a current qualification with a score of 50 or more,
  weekly from 80 and monthly from 50. It never searches or discovers a website. It keeps sentence
  hashes, not page text. A change note's quote is a sentence really on the page and absent from
  the earlier reading; contact details never enter a note. AI is called only when a page changed
  (one small call), and a requalification only for a material change, at most once a week per
  company, through qualifyLead as the actor 'DNA refresh'. A daily count, a monthly token cap, an
  off-peak window and one spare pool slot bound the spend; at a cap it stops, says so once, and
  resumes when the cap is raised."

## Tests (write these first)
`tests/dna-refresh.test.ts`. Fixture: `createApp({ runJobs: false, generate: stub, fetchPage:
fixture })` (the `runJobs` option, `server/app.ts:395`); the stub counts calls and returns
tokens through `onUsage`; a fixture `fetchPage` serves a controllable site; a company qualified at
scores 90, 65, 40 and null; time is passed to `runDue(nowMs)`.
1. Schema twice is a no-op; every new table has `project_id`; project deletion removes them
   (`tests/project-delete.test.ts` pattern).
2. Due selection: 90 is due when its last refresh is 8 days old and not at 6; 65 is due at 31
   days and not at 29; 40 and null are never due; archived, no website, stale qualification, an
   unpublished training, stage Not a fit, Lost or Won are never due; ordered by score then wait;
   `LIMIT` respected.
3. Baseline: a company with no snapshots gets a `BASELINE` run, snapshots stored, **zero** change
   notes, **zero** model calls. Qualification itself stores snapshots (test through the qualify
   route).
4. No change: same pages give `NO_CHANGE`, `fetched_at` moved, model calls 0, tokens 0.
5. Changed page: one model call; notes are the candidate sentences' summaries; each stored quote
   is a sentence present on the new page and absent from the old hashes; a model answer citing an
   id that was not supplied is dropped; an answer with 20% of its words in the quote falls back to
   the quote; a candidate containing an email or phone is never sent and never stored (inspect the
   prompt the stub received).
6. Redesign: more than 60% new home-page sentences gives one `REDESIGN` note and zero model calls.
7. Notes capped at three; the input to the model never exceeds `dna_note_input_chars`; at most 12
   candidates.
8. Page text is never stored: no column of any new table contains a sentence from the fixture
   site (scan every text column).
9. No search ever: with a throwing `tavilySearch`, `googlePlacesSearch`, `webSearch` and no
   `fetchWebsite` for another host, a refresh of a company with a website still works; a company
   without one is not due and a manual refresh answers 409.
10. Caps: with `dna_daily_max=2`, the third due company is not started, one audit line and one
    project notification are written, and a second tick the same day writes no more; with
    `dna_monthly_token_cap` just above what two runs used, the next tick stops; raising the cap
    resumes; the next UTC day or month resets; the sum includes `qualification_runs` made by
    `DNA refresh` and excludes those made by a person.
11. Window: a scheduled tick at 14:00 Dubai time does nothing; at 23:00 it runs; a manual refresh
    at 14:00 runs.
12. Requalify: only for a `material` note; not twice within `dna_requalify_min_days`; with two
    pool slots busy it defers (`requalify_pending=1`) and a later tick with a free pool completes
    it; the run is created by actor `DNA refresh`; a score move of 7 writes a `SCORE` note, a
    move of 2 does not; a failing `qualifyLead` leaves the earlier run and score untouched.
13. Manual route: Manager and BDA 202; Sales 403; non-member 404; another project's lead 404;
    second press within 6 hours 409; with no AI key 409; two presses at once give one `RUNNING`
    row (409 for the second).
14. Crash safety: an exception in the middle finishes the row `FAILED`; a `RUNNING` row older than
    30 minutes at boot becomes `FAILED` and the company is due again.
15. Reads: `…/dna/changes` and the project `changes` route are 200 for members, 404 for
    non-members; `mine=1` returns only the caller's companies; a BDA cannot read another BDA's
    notes through `mine=0` unless they reach the project (members see project notes; state the
    rule in the test name).
16. Settings: Manager can read and write; researcher and sales 403; out-of-range and unknown keys
    400; `weekly_min < monthly_min` 400; the reading shows tokens used this month.
17. Notifications: a changed company notifies the project members once per run, and the text
    carries only the company name and the note.
18. Timer: `resume()` creates an unref'd timer, not started when `runJobs:false`, and does not
    keep the process open (the same test shape as `tests/signals.test.ts` for pulls).

## Acceptance
- [ ] Companies at 80+ are refreshed weekly and 50–79 monthly, inside the off-peak window.
- [ ] Nothing is searched, discovered or sent to a provider except one small change-note call.
- [ ] A change note is a quote that is really on the page; no personal detail enters one.
- [ ] A daily count and a monthly token cap stop the work, say so once, and resume on raise.
- [ ] A scheduled requalification never starves a person of an analysis slot.
- [ ] "What changed" shows on the Profile tab and on Today.
- [ ] Tests 1 to 18 pass; `npm test` and `npm run build` pass.
- [ ] The `AGENTS.md` invariant above is added.

## Out of scope
A per-project token cap (workspace-wide for now). Refreshing signals (Signals has its own pulls).
Email alerts for changes. A requalification job screen. Image and video from the DNA (Phase 4).

## Open questions
1. **Defaults for the spend limit.** 2,000,000 tokens a month and 25 refreshes a day are guesses.
   What does one qualification cost today? Read it from the project usage panel
   (`GET /api/projects/:projectId/usage`) for two weeks, then set the default.
2. A "material" change triggers a requalification costing about six model calls. Is that wanted
   automatically, or should it only suggest "Requalify?" to the owner? This task requalifies,
   within its caps.
3. The Dubai off-peak window (22:00 to 06:00) is a guess. The servers run in UTC; is the team
   in one time zone?
4. Who sees "What changed" on Today for a company in Sales hands (task 1.8): the BDA who gave it,
   the Sales owner, or both? This task uses the assigned owner and the Sales owner.
5. `api_usage_events.action` is CHECKed to four values (`server/api-usage.ts:56`). Refresh makes
   no search call so it records nothing there. If a later change lets it search, that table
   needs one more action (a table rebuild like `widenCallLog`, `server/crm-schema.ts:48`).

# Phase 3: more ways in, and the company DNA

**Plan:** [plan.md](../plan.md) §5, Phase 3 (weeks 6 to 9) · **Branch:** `feat/imt-v2-phase-3`
**Gate:** an email reply rate of 4% or more (strategy, week 6). Scorecard task 3.6 is what measures it.

## What this phase delivers

A company can now arrive by itself (an online campaign form), is put ahead of the queue, and is
read on one page. The team can see every week how many companies were reached, replied, booked a
call and won, by lane, brand and channel.

## Tasks, in build order

| Task | File | Size | Implementer | Depends on |
|---|---|---|---|---|
| 3.1 Campaigns table and page (also adds lane and channel on a company) | [task-01](task-01-campaigns-table-and-page.md) | M | Claude (migration) | 1.2, 1.5, 1.7 |
| 3.2 Public campaign form (security-critical) | [task-02](task-02-public-campaign-form.md) | L | Claude (public endpoint) | 3.1, 1.2, 1.3 |
| 3.3 "They came to us" priority in the queues | [task-03](task-03-they-came-to-us-priority.md) | S | agy, Claude reviews | 3.2, 1.4, 1.5, 1.6 |
| 3.4 Company page tabs: Profile, Outreach, Qualification, Activity | [task-04](task-04-company-page-tabs.md) | L | agy, Claude reviews | 1.11 |
| 3.5 Scheduled DNA refresh and "What changed", with AI cost caps | [task-05](task-05-scheduled-dna-refresh.md) | L | Claude (cost caps) | 3.4 |
| 3.6 Weekly scorecard by lane, brand and channel | [task-06](task-06-weekly-scorecard.md) | M | agy, Claude reviews the SQL | 3.1, 1.2, 1.7, 1.8 |

Tasks 3.4 and 3.5 do not depend on 3.1 to 3.3, so two people can work in parallel: one on 3.1 to
3.3 then 3.6, one on 3.4 then 3.5. Merge to the phase branch in the order above.

## Decisions made in these task files (Sageer: tick or change)

These are not in `plan.md` §2. Each is also listed under "Open questions" in the task it affects.

| # | Decision | Proposed answer | Task |
|---|---|---|---|
| P3-1 | Where does a campaign live? | Inside a project (`campaigns.project_id`). Every lead is project-scoped (`AGENTS.md`, first invariant), so the form's company lands in that project. | 3.1 |
| P3-2 | Lanes and channels | Two workspace lists in `settings`. Lanes start as Partner Tech, UAE SMEs, US/UK agencies. Channels start as Database, LinkedIn ad, Instagram and Facebook ad, Google Search ad, Phone inquiry, Email inquiry, Referral, Upwork, Event, Online search, Other. | 3.1, 3.6 |
| P3-3 | Is the form hosted by IMT only? | Yes. A link people click from an ad. No embedding in other websites and no cross-site posting in Phase 3. | 3.2 |
| P3-4 | Consent wording | The Manager writes it per campaign, from a workspace default. The exact text is stored with each submission. A lawyer or the advisor approves the default before the first live campaign (PDPL, UK and EU). | 3.2 |
| P3-5 | A form submission is an inquiry | It gets "They came to us" priority, the same as a phone or typed-in inquiry. | 3.3 |
| P3-6 | What is a DNA page made of? | Only data already stored (facts with sources, quote-checked evidence, gaps, site health, service fit, signals). No new AI step in 3.4. Prose sentences like the mock-up's would need a new checked AI step: a later task. | 3.4 |
| P3-7 | Refresh cost | A refresh reads pages without AI. AI runs only when a page changed. A full requalification runs only for a material change, at most once a week for a company. Monthly token cap, daily count cap and an off-peak window are workspace settings. | 3.5 |
| P3-8 | Who sees the scorecard? | Every member of the project (same as Pipeline). The per-person split stays in the Manager's Team activity. | 3.6 |

## New tables and columns (all additive)

| Name | Added by | Purpose |
|---|---|---|
| `campaigns` | 3.1 | One row per online campaign |
| `leads.campaign_id`, `leads.lane`, `leads.channel` | 3.1 | Where the company came from, for the scorecard |
| `campaign_submissions` | 3.2 | Each form submission, with its consent text |
| `campaign_form_stats` | 3.2 | Daily counts of accepted, duplicate, spam and refused posts (no personal data) |
| `leads.came_to_us_at`, `lead_intake` | 3.3 | The priority mark and the "Where it came from" panel |
| `company_page_snapshots`, `company_changes`, `dna_refresh_runs` | 3.5 | Sentence hashes, "What changed" notes and refresh runs |
| `settings` keys (`imt_lanes`, `imt_channels`, `campaign_consent_default`, `dna_refresh_*`) | 3.1, 3.5 | Workspace configuration |

Every new table carries `project_id` so project deletion (`server/project-delete.ts`, found from
the schema itself) removes it with no change to that file. Each task has a test for this.

## Invariants to add to `AGENTS.md` at the end of the phase

Each task lists its own wording. In short: (1) campaigns are Manager-only to create, and every
member of the project can read them; (2) the public form is the third public route, it only ever
creates a New company and returns nothing about any company; (3) a scheduled refresh never
searches, never discovers a website, and stops at its caps; (4) the scorecard reads stage events,
never the cumulative funnel.

## Where this phase disagrees with `plan.md` or the code

See the end of each task's "What exists today" and the list in the author's hand-off message.
The ones that change the design:

- `server/app.ts:477-503` makes every `/api` write need the `X-Requested-With` header and a
  matching `Origin`. A public form cannot live under `/api`, so it is served at `/c/:token`
  beside `/unsubscribe/:token` and `/e/o/:file`.
- `server/app.ts:466,473` forbids framing. "Embedding policy" therefore means: not embeddable.
- `plan.md` §5 has no task that puts a lane or a channel on a company, yet 3.6 needs both. Task
  3.1 adds them.
- `server/lead-filters.ts:352,484` calls every lead with `created_by IS NULL` "Before tracking".
  Public-form leads have no creator and would be labelled that way. Task 3.2 fixes the label.
- `server/api-usage.ts:56` limits `api_usage_events.action` to four values and has no AI-token cap.
  Task 3.5 adds its own cap rather than rebuilding that table.
